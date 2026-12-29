import { FilesetResolver, HandLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { HandFrame, LandmarkPoint } from '../types';

// Full anatomical hand skeleton connections (wrist ribs + palm web + knuckle arch + 5 finger chains)
export const HAND_CONNECTIONS: [number, number][] = [
  // Thumb chain & thumb webbing to palm
  [0, 1], [1, 2], [2, 3], [3, 4], [1, 5], [2, 5],
  // Radial palm ribs from wrist to every knuckle
  [0, 5], [0, 9], [0, 13], [0, 17],
  // Knuckle arch & palm base bridge
  [5, 9], [9, 13], [13, 17], [5, 17],
  // Index finger
  [5, 6], [6, 7], [7, 8],
  // Middle finger
  [9, 10], [10, 11], [11, 12],
  // Ring finger
  [13, 14], [14, 15], [15, 16],
  // Pinky finger
  [17, 18], [18, 19], [19, 20],
];

export const FINGER_TIPS = [4, 8, 12, 16, 20];

function dist2D(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Exact `object-cover` mapping from normalized video coordinates [0..1]
 * to normalized viewport coordinates [0..1] so tracked dots lock 100% accurately
 * onto real fingers on BOTH tall phones (9:16) and wide desktops (16:9).
 */
function mapVideoToViewport(
  pt: NormalizedLandmark,
  videoW: number,
  videoH: number,
  viewW: number,
  viewH: number,
  mirror: boolean
): LandmarkPoint {
  const vx = mirror ? 1 - pt.x : pt.x;
  const vy = pt.y;

  if (videoW <= 0 || videoH <= 0 || viewW <= 0 || viewH <= 0) {
    return { x: vx, y: vy, z: pt.z };
  }

  const videoAspect = videoW / videoH;
  const viewAspect = viewW / viewH;

  let sx = vx;
  let sy = vy;

  if (viewAspect > videoAspect) {
    // Viewport is wider than video -> top & bottom of video are cropped
    const visibleHeightRatio = videoAspect / viewAspect;
    const cropY = (1 - visibleHeightRatio) * 0.5;
    sy = (vy - cropY) / visibleHeightRatio;
  } else {
    // Viewport is taller than video (typical mobile phone!) -> left & right are cropped
    const visibleWidthRatio = viewAspect / videoAspect;
    const cropX = (1 - visibleWidthRatio) * 0.5;
    sx = (vx - cropX) / visibleWidthRatio;
  }

  return {
    x: sx,
    y: sy,
    z: pt.z,
  };
}

interface SmoothedHandState {
  landmarks: LandmarkPoint[];
  isPinching: boolean;
  isMiddlePinching: boolean;
  prevPinchDist: number;
  prevIndexTip: { x: number; y: number };
  lastTimestamp: number;
  missedFrames: number;
}

export class SharedHandTracker {
  private landmarker: HandLandmarker | null = null;
  private initPromise: Promise<boolean> | null = null;
  private smoothStates = new Map<string, SmoothedHandState>(); // keyed by 'Left' / 'Right' so hands NEVER swap!
  private lastVideoTime = -1;
  private lastDetectMs = 0;
  private isReady = false;
  private failed = false;
  private cachedFrames: HandFrame[] = [];
  private seenKeys = new Set<string>();

  public async init(): Promise<boolean> {
    if (this.isReady) return true;
    if (this.failed) return false;
    if (this.initPromise) return this.initPromise;

    const wasmUrls = [
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm',
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/wasm',
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision/wasm',
    ];
    const modelUrl =
      'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

    this.initPromise = (async () => {
      for (const wasmUrl of wasmUrls) {
        for (const delegate of ['GPU', 'CPU'] as const) {
          try {
            const vision = await FilesetResolver.forVisionTasks(wasmUrl);
            this.landmarker = await HandLandmarker.createFromOptions(vision, {
              baseOptions: {
                modelAssetPath: modelUrl,
                delegate,
              },
              runningMode: 'VIDEO',
              numHands: 2,
              minHandDetectionConfidence: 0.42,
              minHandPresenceConfidence: 0.38,
              minTrackingConfidence: 0.35,
            });
            this.isReady = true;
            return true;
          } catch {
            // Try next delegate / wasm version gracefully
          }
        }
      }
      this.failed = true;
      return false;
    })();

    return this.initPromise;
  }

  public detect(
    video: HTMLVideoElement,
    nowMs: number,
    mirror: boolean,
    smoothing: number
  ): HandFrame[] {
    if (!this.landmarker || !this.isReady || video.readyState < 2) return [];

    // Detect strictly on every brand-new camera frame with ZERO artificial wait delay
    if (video.currentTime === this.lastVideoTime) {
      return this.cachedFrames;
    }
    this.lastVideoTime = video.currentTime;
    // Guarantee strictly increasing timestamp for MediaPipe VIDEO mode on mobile WebViews
    const detectTs = nowMs > this.lastDetectMs ? nowMs : this.lastDetectMs + 0.1;
    this.lastDetectMs = detectTs;

    let result;
    try {
      result = this.landmarker.detectForVideo(video, detectTs);
    } catch {
      return this.cachedFrames;
    }

    const viewW = window.innerWidth;
    const viewH = window.innerHeight;
    const videoW = video.videoWidth || 480;
    const videoH = video.videoHeight || 360;

    // Zero-lag lock: when smoothing is low (default), landmarks snap 1:1 instantly to real hand movement!
    const rawMode = smoothing <= 0.12;
    const minAlpha = rawMode ? 0.88 : Math.max(0.45, Math.min(0.85, 0.86 - smoothing * 0.45));
    const maxAlpha = rawMode ? 1.0 : Math.max(0.92, Math.min(1.0, 1.02 - smoothing * 0.08));

    const rawHands: NormalizedLandmark[][] = result.landmarks || [];
    const seenKeys = this.seenKeys;
    seenKeys.clear();
    const frames: HandFrame[] = [];

    for (let i = 0; i < rawHands.length; i++) {
      const raw = rawHands[i];
      if (!raw || raw.length < 21) continue;

      const rawLabel = result.handednesses?.[i]?.[0]?.categoryName === 'Left' ? 'Left' : 'Right';
      const visualHand: 'Left' | 'Right' = mirror
        ? rawLabel === 'Left' ? 'Right' : 'Left'
        : rawLabel;

      // Guarantee unique key if detector momentarily gives same handedness to both hands
      let stateKey = visualHand;
      if (seenKeys.has(stateKey)) {
        stateKey = visualHand === 'Left' ? 'Right' : 'Left';
      }
      if (seenKeys.has(stateKey)) continue;
      seenKeys.add(stateKey);

      const prev = this.smoothStates.get(stateKey);
      let smoothed: LandmarkPoint[];
      let dt = 0.016;

      if (prev && prev.landmarks.length === 21) {
        dt = Math.max(0.008, Math.min(0.08, (detectTs - prev.lastTimestamp) / 1000));
        // Reuse landmark array & objects in-place to prevent mobile GC pauses
        smoothed = prev.landmarks;
        for (let idx = 0; idx < 21; idx++) {
          const mp = mapVideoToViewport(raw[idx], videoW, videoH, viewW, viewH, mirror);
          const prevPt = smoothed[idx];
          const dx = mp.x - prevPt.x;
          const dy = mp.y - prevPt.y;
          const dist = Math.hypot(dx, dy);
          // Micro-jitter deadzone only; any real hand movement locks instantaneously!
          if (dist < 0.0012) {
            prevPt.z += (mp.z - prevPt.z) * 0.7;
            continue;
          }
          const speedNorm = Math.min(1, (dist / dt) / 0.35);
          const alpha = minAlpha + (maxAlpha - minAlpha) * speedNorm;
          prevPt.x += dx * alpha;
          prevPt.y += dy * alpha;
          prevPt.z += (mp.z - prevPt.z) * alpha;
        }
      } else {
        smoothed = raw.map((pt) => mapVideoToViewport(pt, videoW, videoH, viewW, viewH, mirror));
      }

      const wrist = smoothed[0];
      const thumbTip = smoothed[4];
      const indexTip = smoothed[8];
      const middleTip = smoothed[12];
      const ringTip = smoothed[16];
      const pinkyTip = smoothed[20];
      const indexMcp = smoothed[5];
      const middleMcp = smoothed[9];
      const ringMcp = smoothed[13];
      const pinkyMcp = smoothed[17];

      const palmCenter = {
        x: (wrist.x + indexMcp.x + middleMcp.x + pinkyMcp.x) / 4,
        y: (wrist.y + indexMcp.y + middleMcp.y + pinkyMcp.y) / 4,
      };
      const handScale = Math.max(0.055, dist2D(wrist, middleMcp));

      const pinchDist = dist2D(thumbTip, indexTip) / handScale;
      const middlePinchDist = dist2D(indexTip, middleTip) / handScale;

      // Ultra-tight true fingertip contact hysteresis so even a small gap NEVER starts drawing!
      const wasPinching = prev ? prev.isPinching : false;
      const isPinching = wasPinching ? pinchDist < 0.25 : pinchDist < 0.165;

      const wasMidPinching = prev ? prev.isMiddlePinching : false;
      const isMiddlePinching = wasMidPinching ? middlePinchDist < 0.45 : middlePinchDist < 0.32;

      const avgTipDist =
        (dist2D(indexTip, wrist) +
          dist2D(middleTip, wrist) +
          dist2D(ringTip, wrist) +
          dist2D(pinkyTip, wrist)) /
        (4 * handScale);

      const isOpenPalm = avgTipDist > 1.7 && !isPinching;
      const isFist =
        dist2D(indexTip, indexMcp) / handScale < 0.72 &&
        dist2D(middleTip, middleMcp) / handScale < 0.72 &&
        dist2D(ringTip, ringMcp) / handScale < 0.72 &&
        dist2D(pinkyTip, pinkyMcp) / handScale < 0.72;

      const prevPinchDist = prev ? prev.prevPinchDist : pinchDist;
      const pinchVelocity = (prevPinchDist - pinchDist) / dt;
      const prevIdx = prev ? prev.prevIndexTip : indexTip;
      const indexVelocity = {
        x: (indexTip.x - prevIdx.x) / dt,
        y: (indexTip.y - prevIdx.y) / dt,
      };

      this.smoothStates.set(stateKey, {
        landmarks: smoothed,
        isPinching,
        isMiddlePinching,
        prevPinchDist: pinchDist,
        prevIndexTip: { x: indexTip.x, y: indexTip.y },
        lastTimestamp: detectTs,
        missedFrames: 0,
      });

      frames.push({
        id: stateKey === 'Left' ? 0 : 1,
        handedness: stateKey === 'Left' ? 'Left' : 'Right',
        landmarks: smoothed,
        indexTip: { x: indexTip.x, y: indexTip.y },
        thumbTip: { x: thumbTip.x, y: thumbTip.y },
        middleTip: { x: middleTip.x, y: middleTip.y },
        wrist: { x: wrist.x, y: wrist.y },
        palmCenter,
        pinchDist,
        middlePinchDist,
        isPinching,
        isMiddlePinching,
        isOpenPalm,
        isFist,
        pinchVelocity,
        indexVelocity,
      });
    }

    // Short grace period (2 frames) prevents disappearing blink on quick occlusions
    for (const [key, state] of this.smoothStates.entries()) {
      if (!seenKeys.has(key)) {
        state.missedFrames += 1;
        if (state.missedFrames > 2) {
          this.smoothStates.delete(key);
        }
      }
    }

    this.cachedFrames = frames;
    return frames;
  }

  public dispose() {
    this.landmarker?.close();
    this.landmarker = null;
    this.isReady = false;
    this.smoothStates.clear();
    this.cachedFrames = [];
  }
}

export function createDemoHandFrame(
  x: number,
  y: number,
  isDown: boolean,
  prevX: number,
  prevY: number,
  dt: number
): HandFrame {
  const vx = dt > 0 ? (x - prevX) / dt : 0;
  const vy = dt > 0 ? (y - prevY) / dt : 0;
  return {
    id: 0,
    handedness: 'Right',
    landmarks: [],
    indexTip: { x, y },
    thumbTip: { x: x - (isDown ? 0.005 : 0.024), y: y + (isDown ? 0.005 : 0.024) },
    middleTip: { x: x + 0.018, y: y - 0.008 },
    wrist: { x: x + 0.01, y: y + 0.09 },
    palmCenter: { x: x + 0.01, y: y + 0.05 },
    pinchDist: isDown ? 0.12 : 0.72,
    middlePinchDist: 0.6,
    isPinching: isDown,
    isMiddlePinching: false,
    isOpenPalm: !isDown,
    isFist: false,
    pinchVelocity: isDown ? 2.0 : 0,
    indexVelocity: { x: vx, y: vy },
    isDemo: true,
  };
}
