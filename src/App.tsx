import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  ShieldCheck,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { HandFrame, StudioMode, StudioSettings } from './types';
import { audioEngine } from './lib/audio';
import { SharedHandTracker } from './lib/handTracker';
import { HandOverlayCanvas, type AirCursorState } from './components/HandOverlayCanvas';
import { AirGuitarView } from './components/AirGuitarView';
import { JarvisDrawView } from './components/JarvisDrawView';
import { AirFightView } from './components/AirFightView';

const NAV_MODES: { id: StudioMode; label: string }[] = [
  { id: 'guitar', label: 'Air Guitar' },
  { id: 'draw', label: 'JARVIS 3D Draw' },
  { id: 'fight', label: 'Air Fight Arena' },
];

export default function App() {
  const [mode, setMode] = useState<StudioMode>('guitar');
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [resetSignal] = useState(0);
  const [cameraBusy, setCameraBusy] = useState(false);

  const [settings, setSettings] = useState<StudioSettings>({
    cameraEnabled: false,
    audioEnabled: true,
    mirror: true,
    smoothing: 0,
    demoMode: false,
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackerRef = useRef<SharedHandTracker | null>(null);
  const videoSeqRef = useRef<number>(-1);
  const rvfcIdRef = useRef<number | null>(null);
  const handsRef = useRef<HandFrame[]>([]);
  const airCursorRef = useRef<AirCursorState>({
    hoveringUi: false,
    target: null,
    x: 0,
    y: 0,
    progress: 0,
  });
  const settingsRef = useRef<StudioSettings>(settings);

  useEffect(() => {
    settingsRef.current = settings;
    audioEngine.setEnabled(settings.audioEnabled);
  }, [settings]);

  // First-gesture Web Audio unlock
  useEffect(() => {
    const unlock = () => {
      audioEngine.unlock();
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const cancelVideoFrameLoop = useCallback(() => {
    const vid = videoRef.current as (HTMLVideoElement & {
      cancelVideoFrameCallback?: (id: number) => void;
    }) | null;
    if (rvfcIdRef.current !== null && vid?.cancelVideoFrameCallback) {
      vid.cancelVideoFrameCallback(rvfcIdRef.current);
    }
    rvfcIdRef.current = null;
    videoSeqRef.current = -1;
  }, []);

  const stopCamera = useCallback(() => {
    cancelVideoFrameLoop();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    trackerRef.current?.resetFrameCache();
    handsRef.current = [];
  }, [cancelVideoFrameLoop]);

  const startCamera = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setSettings((prev) => ({ ...prev, cameraEnabled: false }));
      return;
    }

    setCameraBusy(true);
    try {
      // Warm up MediaPipe WASM/model IN PARALLEL with camera permission & stream startup!
      if (!trackerRef.current) {
        trackerRef.current = new SharedHandTracker();
      }
      trackerRef.current.setViewportSize(window.innerWidth, window.innerHeight);
      const initPromise = trackerRef.current.init();

      const isMobile =
        /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth < 900;
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: isMobile ? 384 : 640, max: isMobile ? 640 : 1280 },
          height: { ideal: isMobile ? 288 : 480, max: isMobile ? 480 : 720 },
          frameRate: { ideal: 60, min: 24 },
        },
        audio: false,
      });
      streamRef.current = stream;

      // Hint continuous autofocus / auto-exposure / white-balance on supported mobile cameras
      const track = stream.getVideoTracks()[0];
      if (track && typeof track.getCapabilities === 'function') {
        try {
          const caps = track.getCapabilities() as MediaTrackCapabilities & {
            focusMode?: string[];
            exposureMode?: string[];
            whiteBalanceMode?: string[];
          };
          const advanced: Record<string, string> = {};
          if (caps.focusMode?.includes('continuous')) advanced.focusMode = 'continuous';
          if (caps.exposureMode?.includes('continuous')) advanced.exposureMode = 'continuous';
          if (caps.whiteBalanceMode?.includes('continuous')) advanced.whiteBalanceMode = 'continuous';
          if (Object.keys(advanced).length > 0) {
            await track.applyConstraints({
              advanced: [advanced as MediaTrackConstraintSet],
            });
          }
        } catch {
          // Ignore unsupported camera constraints gracefully
        }
      }

      const vid = videoRef.current as (HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: (now: number, metadata: { presentedFrames?: number }) => void) => number;
      }) | null;
      if (vid) {
        vid.srcObject = stream;
        await vid.play();
        if (typeof vid.requestVideoFrameCallback === 'function') {
          let seq = 0;
          const onVideoFrame = () => {
            seq += 1;
            videoSeqRef.current = seq;
            rvfcIdRef.current = vid.requestVideoFrameCallback!(onVideoFrame);
          };
          rvfcIdRef.current = vid.requestVideoFrameCallback(onVideoFrame);
        } else {
          videoSeqRef.current = -1;
        }
      }

      await initPromise;
      trackerRef.current.resetFrameCache();
      setSettings((prev) => ({ ...prev, cameraEnabled: true }));
    } catch {
      stopCamera();
      setSettings((prev) => ({ ...prev, cameraEnabled: false }));
    } finally {
      setCameraBusy(false);
    }
  }, [stopCamera]);

  const toggleCamera = useCallback(async () => {
    audioEngine.unlock();
    if (settingsRef.current.cameraEnabled) {
      stopCamera();
      setSettings((prev) => ({ ...prev, cameraEnabled: false }));
      return;
    }
    await startCamera();
  }, [startCamera, stopCamera]);

  // Keep tracker viewport transform size cached (no per-frame innerWidth/innerHeight reads)
  useEffect(() => {
    const onResize = () => {
      trackerRef.current?.setViewportSize(window.innerWidth, window.innerHeight);
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Auto-request selfie camera on load so face & both hands appear directly in AR
  useEffect(() => {
    startCamera();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Idempotent synchronous detection callable from ANY view's rAF tick (ZERO 1-frame lag across views!)
  const detectHandsFrame = useCallback((now: number) => {
    const s = settingsRef.current;
    if (s.cameraEnabled && trackerRef.current && videoRef.current) {
      handsRef.current = trackerRef.current.detect(
        videoRef.current,
        now,
        s.mirror,
        s.smoothing,
        videoSeqRef.current >= 0 ? videoSeqRef.current : undefined
      );
    } else {
      handsRef.current = [];
    }
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
      trackerRef.current?.dispose();
    };
  }, [stopCamera]);

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#09090b]">
      {/* Pure, natural, full-color mirrored selfie camera video (NO studio backdrop, NO filters) */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={`fixed inset-0 w-full h-full object-cover pointer-events-none will-change-transform [transform:translateZ(0)] transition-opacity duration-200 ${
          settings.cameraEnabled ? 'opacity-100' : 'opacity-0'
        } ${settings.mirror ? '-scale-x-100' : ''}`}
      />

      {/* Camera Required Gate — cannot interact without real selfie camera enabled */}
      {!settings.cameraEnabled && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#09090b]">
          <button
            type="button"
            disabled={cameraBusy}
            onClick={toggleCamera}
            className="emerald-cta h-12 px-7 rounded-full flex items-center gap-2.5 text-sm font-semibold text-zinc-950 transition-transform active:scale-95 cursor-pointer disabled:opacity-60"
          >
            <Camera className="w-4 h-4" />
            {cameraBusy ? 'Starting Camera…' : 'Enable Camera'}
          </button>
        </div>
      )}

      {/* Active AR Mode floating purely over the live selfie video */}
      {settings.cameraEnabled && (
        <main className="fixed inset-0 w-full h-full">
          {mode === 'guitar' && (
            <AirGuitarView
              handsRef={handsRef}
              airCursorRef={airCursorRef}
              onDetectFrame={detectHandsFrame}
              resetSignal={resetSignal}
            />
          )}
          {mode === 'draw' && (
            <JarvisDrawView
              handsRef={handsRef}
              airCursorRef={airCursorRef}
              onDetectFrame={detectHandsFrame}
              resetSignal={resetSignal}
              cameraActive={settings.cameraEnabled}
            />
          )}
          {mode === 'fight' && (
            <AirFightView
              handsRef={handsRef}
              airCursorRef={airCursorRef}
              onDetectFrame={detectHandsFrame}
              resetSignal={resetSignal}
              cameraActive={settings.cameraEnabled}
            />
          )}
        </main>
      )}

      {/* Clean two-hand tracking overlay + hands-free air button clicking (detects & draws same frame!) */}
      {settings.cameraEnabled && (
        <HandOverlayCanvas
          handsRef={handsRef}
          airCursorRef={airCursorRef}
          onDetectFrame={detectHandsFrame}
          active={true}
        />
      )}

      {/* Top-Left Minimal Wordmark */}
      <div className="fixed top-4 left-5 z-40 pointer-events-none hidden md:flex items-center">
        <span className="text-[15px] font-medium tracking-tight text-white drop-shadow-[0_1px_6px_rgba(0,0,0,0.85)] whitespace-nowrap">
          AetherForge Studio
        </span>
      </div>

      {/* Top-Center Floating Pill Navigation (3 Main Modes) */}
      <nav
        aria-label="Studio modes"
        className="fixed top-4 left-1/2 -translate-x-1/2 z-40 studio-surface rounded-full p-1 flex items-center gap-0.5 max-w-[92vw]"
      >
        {NAV_MODES.map((item) => {
          const active = mode === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                audioEngine.unlock();
                setMode(item.id);
              }}
              className={`px-3.5 sm:px-4 py-1.5 rounded-full text-xs sm:text-[13px] font-medium whitespace-nowrap transition-all duration-150 cursor-pointer ${
                active
                  ? 'bg-emerald-500/24 text-emerald-300 shadow-[inset_0_0_0_1px_rgba(16,185,129,0.45)]'
                  : 'text-zinc-300 hover:text-white'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* Top-Right Compact Corner Icon Cluster */}
      <div className="fixed top-4 right-5 z-40 flex items-center gap-1.5">
        <div className="studio-surface rounded-full p-1 flex items-center gap-0.5">
          <button
            type="button"
            disabled={cameraBusy}
            title={settings.cameraEnabled ? 'Turn off camera' : 'Enable camera'}
            onClick={toggleCamera}
            className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              settings.cameraEnabled
                ? 'bg-emerald-500/24 text-emerald-300'
                : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/5'
            } ${cameraBusy ? 'opacity-50' : ''}`}
          >
            {settings.cameraEnabled ? <Camera className="w-4 h-4" /> : <CameraOff className="w-4 h-4" />}
          </button>

          <button
            type="button"
            title={settings.audioEnabled ? 'Mute audio' : 'Enable audio'}
            onClick={() => {
              audioEngine.unlock();
              setSettings((prev) => ({ ...prev, audioEnabled: !prev.audioEnabled }));
            }}
            className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              settings.audioEnabled
                ? 'text-zinc-200 hover:text-emerald-300 hover:bg-white/5'
                : 'text-zinc-500 hover:text-zinc-200 hover:bg-white/5'
            }`}
          >
            {settings.audioEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>

          <button
            type="button"
            title="Privacy Policy"
            aria-label="Privacy Policy"
            onClick={() => setPrivacyOpen((v) => !v)}
            className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              privacyOpen
                ? 'bg-emerald-500/24 text-emerald-300'
                : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/5'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
          </button>
        </div>

        {/* Clean Privacy Policy Popover */}
        {privacyOpen && (
          <div
            data-air-scroll="y"
            className="fixed top-15 right-5 z-50 studio-surface rounded-2xl p-4 w-72 max-w-[90vw] max-h-[70vh] overflow-y-auto flex flex-col gap-3 text-left"
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/10">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-300 shrink-0" />
                <span className="text-sm font-medium text-white">Privacy Policy</span>
              </div>
              <button
                type="button"
                aria-label="Close Privacy Policy"
                onClick={() => setPrivacyOpen(false)}
                className="w-6 h-6 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex flex-col gap-2.5 text-[12px] leading-relaxed text-zinc-300">
              <div>
                <p className="text-zinc-100 font-medium mb-0.5">1. Local Camera Processing</p>
                <p>
                  Your selfie camera feed is processed strictly on your device in real time for hand
                  tracking. It never leaves your browser.
                </p>
              </div>
              <div>
                <p className="text-zinc-100 font-medium mb-0.5">2. No Recording or Storage</p>
                <p>
                  AetherForge Studio does not record, save, or upload any video, photos, audio, or
                  3D drawings to any server or database.
                </p>
              </div>
              <div>
                <p className="text-zinc-100 font-medium mb-0.5">3. Audio & Permissions</p>
                <p>
                  Audio is generated locally using your browser&apos;s Web Audio engine. Microphone
                  access is never requested.
                </p>
              </div>
              <div>
                <p className="text-zinc-100 font-medium mb-0.5">4. Full Control</p>
                <p>
                  You can pause or disable the camera and mute audio anytime using the top-right
                  controls. Closing this tab immediately ends all processing.
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
