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
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

interface CoverTransform {
  mirror: boolean;
  scaleX: number;
  cropX: number;
  scaleY: number;
  cropY: number;
}

function computeCoverTransform(
  videoW: number,
  videoH: number,
  viewW: number,
  viewH: number,
  mirror: boolean
): CoverTransform {
  if (videoW <= 0 || videoH <= 0 || viewW <= 0 || viewH <= 0) {
    return { mirror, scaleX: 1, cropX: 0, scaleY: 1, cropY: 0 };
  }
  const videoAspect = videoW / videoH;
  const viewAspect = viewW / viewH;
  if (viewAspect > videoAspect) {
    const visibleH = videoAspect / viewAspect;
    return {
      mirror,
      scaleX: 1,
      cropX: 0,
      scaleY: 1 / visibleH,
      cropY: (1 - visibleH) * 0.5,
    };
  }
  const visibleW = viewAspect / videoAspect;
  return {
    mirror,
    scaleX: 1 / visibleW,
    cropX: (1 - visibleW) * 0.5,
    scaleY: 1,
    cropY: 0,
  };
}

interface SmoothedHandState {
  landmarks: LandmarkPoint[]; // Output landmarks (0-lag mapped + tiny velocity lead on fast flicks)
  rawMapped: LandmarkPoint[]; // Exact un-predicted viewport landmarks so prediction never compounds
  isPinching: boolean;
  isMiddlePinching: boolean;
  prevPinchDist: number;
  prevIndexX: number;
  prevIndexY: number;
  lastTimestamp: number;
  missedFrames: number;
  frame: HandFrame;
}

function createZeroLandmarks(): LandmarkPoint[] {
  const arr: LandmarkPoint[] = new Array(21);
  for (let i = 0; i < 21; i++) {
    arr[i] = { x: 0, y: 0, z: 0 };
  }
  return arr;
}

function createHandState(stateKey: 'Left' | 'Right'): SmoothedHandState {
  const landmarks = createZeroLandmarks();
  const rawMapped = createZeroLandmarks();
  return {
    landmarks,
    rawMapped,
    isPinching: false,
    isMiddlePinching: false,
    prevPinchDist: 1,
    prevIndexX: 0,
    prevIndexY: 0,
    lastTimestamp: 0,
    missedFrames: 0,
    frame: {
      id: stateKey === 'Left' ? 0 : 1,
      handedness: stateKey,
      landmarks,
      indexTip: { x: 0, y: 0 },
      thumbTip: { x: 0, y: 0 },
      middleTip: { x: 0, y: 0 },
      wrist: { x: 0, y: 0 },
      palmCenter: { x: 0, y: 0 },
      pinchDist: 1,
      middlePinchDist: 1,
      isPinching: false,
      isMiddlePinching: false,
      isOpenPalm: false,
      isFist: false,
      pinchVelocity: 0,
      indexVelocity: { x: 0, y: 0 },
    },
  };
}

export class SharedHandTracker {
  private landmarker: HandLandmarker | null = null;
  private initPromise: Promise<boolean> | null = null;
  private smoothStates = new Map<string, SmoothedHandState>(); // keyed by 'Left' / 'Right' so hands NEVER swap
  private lastVideoTime = -1;
  private lastVideoSeq = -1;
  private lastDetectMs = 0;
  private isReady = false;
  private failed = false;
  private delegate: 'GPU' | 'CPU' = 'GPU';
  private cachedFrames: HandFrame[] = [];
  private outFrames: HandFrame[] = [];
  private seenKeys = new Set<string>();
  private cachedViewW = 0;
  private cachedViewH = 0;

  // Lightweight reusable downscale canvas for high-res mobile cameras or CPU fallback
  private inputCanvas: HTMLCanvasElement | null = null;
  private inputCtx: CanvasRenderingContext2D | null = null;

  public async init(): Promise<boolean> {
    if (this.isReady) return true;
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
              // Tuned for instant first-frame lock and resilient fast-motion tracking on mobile browsers
              minHandDetectionConfidence: 0.35,
              minHandPresenceConfidence: 0.3,
              minTrackingConfidence: 0.26,
            });
            this.delegate = delegate;
            this.isReady = true;
            this.failed = false;
            return true;
          } catch {
            // Try next delegate / wasm version gracefully
          }
        }
      }
      this.failed = true;
      this.initPromise = null;
      return false;
    })();

    return this.initPromise;
  }

  public getDelegate(): 'GPU' | 'CPU' {
    return this.delegate;
  }

  public resetFrameCache() {
    this.lastVideoTime = -1;
    this.lastVideoSeq = -1;
    this.smoothStates.clear();
    this.cachedFrames = [];
    this.outFrames.length = 0;
  }

  public setViewportSize(w: number, h: number) {
    this.cachedViewW = w;
    this.cachedViewH = h;
  }

  private getInferenceSource(
    video: HTMLVideoElement,
    videoW: number,
    videoH: number
  ): HTMLVideoElement | HTMLCanvasElement {
    // Downscale only when camera feed is larger than needed (or CPU fallback), matching MediaPipe's internal net size
    const maxW = this.delegate === 'CPU' ? 256 : 384;
    if (videoW <= maxW || videoW <= 0 || videoH <= 0) {
      return video;
    }

    const targetW = maxW;
    const targetH = Math.max(1, Math.round((videoH / videoW) * targetW));
    if (!this.inputCanvas) {
      this.inputCanvas = document.createElement('canvas');
      this.inputCtx = this.inputCanvas.getContext('2d', {
        alpha: false,
        desynchronized: true,
      });
    }
    if (!this.inputCtx) return video;

    if (this.inputCanvas.width !== targetW || this.inputCanvas.height !== targetH) {
      this.inputCanvas.width = targetW;
      this.inputCanvas.height = targetH;
    }
    this.inputCtx.drawImage(video, 0, 0, targetW, targetH);
    return this.inputCanvas;
  }

  public detect(
    video: HTMLVideoElement,
    nowMs: number,
    mirror: boolean,
    smoothing: number,
    videoSeq?: number
  ): HandFrame[] {
    if (!this.landmarker || !this.isReady || video.readyState < 2) return this.cachedFrames;

    // Detect strictly on every brand-new hardware camera frame with ZERO duplicate inference
    const hasSeq = typeof videoSeq === 'number' && videoSeq >= 0;
    if (hasSeq) {
      if (videoSeq === this.lastVideoSeq) return this.cachedFrames;
      this.lastVideoSeq = videoSeq;
      this.lastVideoTime = video.currentTime;
    } else {
      if (video.currentTime === this.lastVideoTime) return this.cachedFrames;
      this.lastVideoTime = video.currentTime;
    }

    // Guarantee strictly increasing timestamp for MediaPipe VIDEO mode on mobile WebViews
    const detectTs = nowMs > this.lastDetectMs ? nowMs : this.lastDetectMs + 0.1;
    this.lastDetectMs = detectTs;

    const videoW = video.videoWidth || 384;
    const videoH = video.videoHeight || 288;
    const source = this.getInferenceSource(video, videoW, videoH);

    let result;
    try {
      result = this.landmarker.detectForVideo(source, detectTs);
    } catch {
      return this.cachedFrames;
    }

    const viewW = this.cachedViewW || window.innerWidth;
    const viewH = this.cachedViewH || window.innerHeight;
    const xform = computeCoverTransform(videoW, videoH, viewW, viewH, mirror);

    // Zero-lag lock: default (smoothing <= 0.12) snaps 1:1 with light predictive lead on fast flicks
    const rawMode = smoothing <= 0.12;
    const baseAlpha = rawMode ? 1.0 : Math.max(0.55, Math.min(0.95, 0.96 - smoothing * 0.42));

    const rawHands: NormalizedLandmark[][] = result.landmarks || [];
    const seenKeys = this.seenKeys;
    seenKeys.clear();
    const out = this.outFrames;
    out.length = 0;

    for (let i = 0; i < rawHands.length; i++) {
      const raw = rawHands[i];
      if (!raw || raw.length < 21) continue;

      const rawLabel = result.handednesses?.[i]?.[0]?.categoryName === 'Left' ? 'Left' : 'Right';
      const visualHand: 'Left' | 'Right' = mirror
        ? rawLabel === 'Left'
          ? 'Right'
          : 'Left'
        : rawLabel;

      // Guarantee unique key if detector momentarily assigns same handedness to both hands
      let stateKey: 'Left' | 'Right' = visualHand;
      if (seenKeys.has(stateKey)) {
        stateKey = visualHand === 'Left' ? 'Right' : 'Left';
      }
      if (seenKeys.has(stateKey)) continue;
      seenKeys.add(stateKey);

      let state = this.smoothStates.get(stateKey);
      const isFresh = !state;
      if (!state) {
        state = createHandState(stateKey);
        this.smoothStates.set(stateKey, state);
      }

      const smoothed = state.landmarks;
      const rawMapped = state.rawMapped;
      const dt = isFresh
        ? 0.016
        : Math.max(0.008, Math.min(0.06, (detectTs - state.lastTimestamp) / 1000));

      for (let idx = 0; idx < 21; idx++) {
        const pt = raw[idx];
        const vx = xform.mirror ? 1 - pt.x : pt.x;
        const sx = (vx - xform.cropX) * xform.scaleX;
        const sy = (pt.y - xform.cropY) * xform.scaleY;
        const sz = pt.z;

        const rPt = rawMapped[idx];
        const outPt = smoothed[idx];

        if (isFresh) {
          rPt.x = sx;
          rPt.y = sy;
          rPt.z = sz;
          outPt.x = sx;
          outPt.y = sy;
          outPt.z = sz;
          continue;
        }

        const dx = sx - rPt.x;
        const dy = sy - rPt.y;
        const moveDist = Math.sqrt(dx * dx + dy * dy);

        // Save exact un-predicted raw coordinate before updating output
        rPt.x = sx;
        rPt.y = sy;
        rPt.z = sz;

        if (rawMode) {
          // Tiny deadzone ONLY when stationary; instant 1:1 snap + velocity lead on real motion!
          if (moveDist < 0.00075) {
            outPt.z = sz;
            continue;
          }
          const speed = moveDist / dt;
          if (speed > 0.28) {
            // Cancel ~14ms mobile camera/display pipeline lag without overshoot
            const leadScale = Math.min(0.32, (speed - 0.28) * 0.14);
            let lx = dx * leadScale;
            let ly = dy * leadScale;
            const leadLen = Math.sqrt(lx * lx + ly * ly);
            if (leadLen > 0.014) {
              const clamp = 0.014 / leadLen;
              lx *= clamp;
              ly *= clamp;
            }
            outPt.x = sx + lx;
            outPt.y = sy + ly;
          } else {
            outPt.x = sx;
            outPt.y = sy;
          }
          outPt.z = sz;
        } else {
          const speedNorm = Math.min(1, (moveDist / dt) / 0.3);
          const alpha = baseAlpha + (1 - baseAlpha) * speedNorm;
          outPt.x += (sx - outPt.x) * alpha;
          outPt.y += (sy - outPt.y) * alpha;
          outPt.z += (sz - outPt.z) * alpha;
        }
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

      const handScale = Math.max(0.055, dist2D(wrist, middleMcp));
      const pinchDist = dist2D(thumbTip, indexTip) / handScale;
      const middlePinchDist = dist2D(indexTip, middleTip) / handScale;

      // Ultra-tight true fingertip contact hysteresis so even a small gap NEVER starts drawing!
      const isPinching = !isFresh && state.isPinching ? pinchDist < 0.25 : pinchDist < 0.165;
      const isMiddlePinching =
        !isFresh && state.isMiddlePinching ? middlePinchDist < 0.45 : middlePinchDist < 0.32;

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

      const prevPinchDist = isFresh ? pinchDist : state.prevPinchDist;
      const prevIdxX = isFresh ? indexTip.x : state.prevIndexX;
      const prevIdxY = isFresh ? indexTip.y : state.prevIndexY;

      state.isPinching = isPinching;
      state.isMiddlePinching = isMiddlePinching;
      state.prevPinchDist = pinchDist;
      state.prevIndexX = indexTip.x;
      state.prevIndexY = indexTip.y;
      state.lastTimestamp = detectTs;
      state.missedFrames = 0;

      // Update pre-allocated HandFrame in-place (ZERO per-frame object allocation!)
      const f = state.frame;
      f.indexTip.x = indexTip.x;
      f.indexTip.y = indexTip.y;
      f.thumbTip.x = thumbTip.x;
      f.thumbTip.y = thumbTip.y;
      f.middleTip.x = middleTip.x;
      f.middleTip.y = middleTip.y;
      f.wrist.x = wrist.x;
      f.wrist.y = wrist.y;
      f.palmCenter.x = (wrist.x + indexMcp.x + middleMcp.x + pinkyMcp.x) * 0.25;
      f.palmCenter.y = (wrist.y + indexMcp.y + middleMcp.y + pinkyMcp.y) * 0.25;
      f.pinchDist = pinchDist;
      f.middlePinchDist = middlePinchDist;
      f.isPinching = isPinching;
      f.isMiddlePinching = isMiddlePinching;
      f.isOpenPalm = isOpenPalm;
      f.isFist = isFist;
      f.pinchVelocity = (prevPinchDist - pinchDist) / dt;
      f.indexVelocity.x = (indexTip.x - prevIdxX) / dt;
      f.indexVelocity.y = (indexTip.y - prevIdxY) / dt;

      out.push(f);
    }

    // Short grace period (1 frame) avoids flicker without holding stale ghost hands
    for (const [key, state] of this.smoothStates.entries()) {
      if (!seenKeys.has(key)) {
        state.missedFrames += 1;
        if (state.missedFrames > 1) {
          this.smoothStates.delete(key);
        }
      }
    }

    this.cachedFrames = out;
    return out;
  }

  public dispose() {
    this.landmarker?.close();
    this.landmarker = null;
    this.isReady = false;
    this.initPromise = null;
    this.smoothStates.clear();
    this.cachedFrames = [];
    this.outFrames.length = 0;
    this.inputCanvas = null;
    this.inputCtx = null;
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
