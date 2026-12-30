import React, { useEffect, useRef, useState } from 'react';
import { Trash2, Undo2 } from 'lucide-react';
import type { ActiveNoteBadge, HandFrame, ScaleMode } from '../types';
import type { AirCursorState } from './HandOverlayCanvas';
import { audioEngine, quantizeFrequency } from '../lib/audio';

interface GuitarString {
  id: string;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  amplitude: number;
  phase: number;
  lastPluckAt: number;
  glow: number;
}

interface AirGuitarViewProps {
  handsRef: React.MutableRefObject<HandFrame[]>;
  airCursorRef: React.MutableRefObject<AirCursorState>;
  onDetectFrame?: (now: number) => void;
  resetSignal: number;
}

const SCALE_OPTIONS: { id: ScaleMode; label: string }[] = [
  { id: 'pentatonic', label: 'Pentatonic' },
  { id: 'major', label: 'Major' },
  { id: 'minor', label: 'Minor' },
  { id: 'free', label: 'Free Hz' },
];

function segmentsIntersect(
  p1x: number, p1y: number, p2x: number, p2y: number,
  q1x: number, q1y: number, q2x: number, q2y: number
): boolean {
  const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx;
  const rx = p2x - p1x;
  const ry = p2y - p1y;
  const sx = q2x - q1x;
  const sy = q2y - q1y;
  const denom = cross(rx, ry, sx, sy);
  if (Math.abs(denom) < 1e-8) return false;
  const t = cross(q1x - p1x, q1y - p1y, sx, sy) / denom;
  const u = cross(q1x - p1x, q1y - p1y, rx, ry) / denom;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

function pointToSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-6) return { dist: Math.hypot(px - ax, py - ay), t: 0 };
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return { dist: Math.hypot(px - (ax + abx * t), py - (ay + aby * t)), t };
}

export const AirGuitarView: React.FC<AirGuitarViewProps> = ({
  handsRef,
  airCursorRef,
  onDetectFrame,
  resetSignal,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Start completely EMPTY — zero pre-set strings! User stretches every string themselves with BOTH hands!
  const stringsRef = useRef<GuitarString[]>([]);
  const draftStringRef = useRef<GuitarString | null>(null);
  const prevTipsRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const sparksRef = useRef<{ x: number; y: number; vx: number; vy: number; life: number }[]>([]);
  const badgeRef = useRef<ActiveNoteBadge | null>(null);

  const [scale, setScale] = useState<ScaleMode>('pentatonic');
  const [noteBadge, setNoteBadge] = useState<ActiveNoteBadge | null>(null);
  const [stringCount, setStringCount] = useState(0);

  const scaleRef = useRef<ScaleMode>(scale);
  useEffect(() => {
    scaleRef.current = scale;
  }, [scale]);

  useEffect(() => {
    if (resetSignal > 0) {
      stringsRef.current = [];
      draftStringRef.current = null;
      setStringCount(0);
      setNoteBadge(null);
    }
  }, [resetSignal]);

  const computeStringPitch = (s: { ax: number; ay: number; bx: number; by: number }) => {
    const len = Math.hypot(s.bx - s.ax, s.by - s.ay);
    // Shorter string = higher/brighter frequency; longer string = deeper/warmer bass
    const lengthNorm = Math.max(0.08, Math.min(1, (len - 0.14) / 0.68));
    const avgY = (s.ay + s.by) * 0.5;
    const rawFreq = 620 * Math.pow(0.2, lengthNorm) * (1.22 - avgY * 0.44);
    const { freq, note } = quantizeFrequency(rawFreq, scaleRef.current);
    return { freq, note, lengthNorm };
  };

  const triggerPluck = (
    s: GuitarString,
    px: number,
    py: number,
    speed: number,
    w: number,
    h: number
  ) => {
    const now = performance.now();
    if (now - s.lastPluckAt < 95) return;
    s.lastPluckAt = now;

    const { freq, note, lengthNorm } = computeStringPitch(s);
    const vel = Math.max(0.3, Math.min(1.0, speed * 0.58));
    audioEngine.pluckString(freq, vel, lengthNorm);

    s.amplitude = Math.max(s.amplitude, 14 + vel * 24);
    s.glow = 1.0;

    const bx = Math.max(54, Math.min(w - 54, px * w));
    const by = Math.max(76, Math.min(h - 110, py * h - 22));
    const nextBadge: ActiveNoteBadge = { note, freq, x: bx, y: by, timestamp: now };
    badgeRef.current = nextBadge;
    setNoteBadge(nextBadge);

    const count = 8 + Math.floor(vel * 6);
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 45 + Math.random() * 140 * vel;
      sparksRef.current.push({
        x: px * w,
        y: py * h,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.4 + Math.random() * 0.25,
      });
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx =
      canvas.getContext('2d', { desynchronized: true }) || canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastTime = performance.now();
    let viewW = window.innerWidth;
    let viewH = window.innerHeight;

    const resize = () => {
      viewW = window.innerWidth;
      viewH = window.innerHeight;
      const maxDpr = viewW < 900 ? 1.35 : 1.75;
      const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
      canvas.width = Math.floor(viewW * dpr);
      canvas.height = Math.floor(viewH * dpr);
      canvas.style.width = `${viewW}px`;
      canvas.style.height = `${viewH}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize, { passive: true });

    const drawSingleString = (
      s: GuitarString,
      w: number,
      h: number,
      dt: number,
      isDraft: boolean
    ) => {
      const ax = s.ax * w;
      const ay = s.ay * h;
      const bx = s.bx * w;
      const by = s.by * h;
      const dx = bx - ax;
      const dy = by - ay;
      const lenPx = Math.max(1, Math.hypot(dx, dy));
      const nx = -dy / lenPx;
      const ny = dx / lenPx;

      const lenNorm = Math.max(0.08, Math.min(1, (Math.hypot(s.bx - s.ax, s.by - s.ay) - 0.14) / 0.68));
      const omega = 28 + (1 - lenNorm) * 46;
      s.phase += omega * dt;
      s.amplitude *= Math.exp(-3.1 * dt);
      s.glow *= Math.exp(-2.4 * dt);
      if (s.amplitude < 0.08) s.amplitude = 0;

      ctx.save();
      const thickness = 1.4 + lenNorm * 1.9;
      ctx.lineCap = 'round';
      ctx.beginPath();
      const steps = 32;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const env = Math.sin(t * Math.PI);
        const wave = Math.sin(s.phase + t * Math.PI) * s.amplitude * env;
        const x = ax + dx * t + nx * wave;
        const y = ay + dy * t + ny * wave;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      if (isDraft) {
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.44)';
        ctx.lineWidth = thickness + 8;
        ctx.stroke();
        ctx.strokeStyle = '#fef3c7';
        ctx.lineWidth = thickness + 0.8;
        ctx.stroke();
      } else {
        ctx.strokeStyle = `rgba(245, 158, 11, ${0.28 + s.glow * 0.48})`;
        ctx.lineWidth = thickness + 6 + s.glow * 8;
        ctx.stroke();

        ctx.strokeStyle =
          s.glow > 0.2 ? `rgba(254, 243, 199, ${0.88 + s.glow * 0.12})` : 'rgba(251, 191, 36, 0.92)';
        ctx.lineWidth = thickness + 0.3;
        ctx.stroke();
      }

      // Clean precision anchor nodes at both ends
      for (const [px, py] of [
        [ax, ay],
        [bx, by],
      ]) {
        ctx.beginPath();
        ctx.arc(px, py, isDraft ? 6.5 : 4.8, 0, Math.PI * 2);
        ctx.fillStyle = isDraft ? '#fbbf24' : '#09090b';
        ctx.fill();
        ctx.strokeStyle = isDraft ? '#fef3c7' : '#fbbf24';
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }
      ctx.restore();
    };

    const loop = (now: number) => {
      rafId = requestAnimationFrame(loop);
      if (onDetectFrame) onDetectFrame(now);
      const dt = Math.min(0.04, Math.max(0.004, (now - lastTime) / 1000));
      lastTime = now;

      const w = viewW;
      const h = viewH;
      ctx.clearRect(0, 0, w, h);

      const hands = handsRef.current.filter((hf) => !hf.isDemo);
      const hoveringUi = airCursorRef.current.hoveringUi;

      // STRICT TWO-HAND TRUE-CONTACT PINCH:
      // Thumb (4) and Index (8) tips MUST truly touch together on BOTH hands to create a string!
      const hasTwoRealHands =
        !hoveringUi &&
        hands.length === 2 &&
        hands[0].landmarks.length >= 21 &&
        hands[1].landmarks.length >= 21;
      const isStarting = draftStringRef.current === null;
      const maxContactDist = isStarting ? 0.165 : 0.25;
      const bothHandsPinching =
        hasTwoRealHands &&
        hands[0].isPinching &&
        hands[1].isPinching &&
        hands[0].pinchDist < maxContactDist &&
        hands[1].pinchDist < maxContactDist;

      if (bothHandsPinching) {
        const p0x = (hands[0].thumbTip.x + hands[0].indexTip.x) * 0.5;
        const p0y = (hands[0].thumbTip.y + hands[0].indexTip.y) * 0.5;
        const p1x = (hands[1].thumbTip.x + hands[1].indexTip.x) * 0.5;
        const p1y = (hands[1].thumbTip.y + hands[1].indexTip.y) * 0.5;

        if (!draftStringRef.current) {
          draftStringRef.current = {
            id: `str-${Date.now()}`,
            ax: p0x,
            ay: p0y,
            bx: p1x,
            by: p1y,
            amplitude: 0,
            phase: 0,
            lastPluckAt: 0,
            glow: 0.9,
          };
          audioEngine.playDrawBlip(0.5, false);
        } else {
          draftStringRef.current.ax = p0x;
          draftStringRef.current.ay = p0y;
          draftStringRef.current.bx = p1x;
          draftStringRef.current.by = p1y;
          draftStringRef.current.glow = 0.9;
        }

        // Live pitch preview near center of the stretched string (throttled to prevent mobile React lag)
        const d = draftStringRef.current;
        const len = Math.hypot(d.bx - d.ax, d.by - d.ay);
        if (len > 0.08 && (!badgeRef.current || now - badgeRef.current.timestamp > 75)) {
          const { freq, note } = computeStringPitch(d);
          const mx = ((d.ax + d.bx) * 0.5) * w;
          const my = Math.max(76, ((d.ay + d.by) * 0.5) * h - 22);
          badgeRef.current = { note, freq, x: mx, y: my, timestamp: now };
          setNoteBadge(badgeRef.current);
        }
      } else if (draftStringRef.current) {
        // Releasing either hand locks the pulled string right in mid-air!
        const finished = draftStringRef.current;
        draftStringRef.current = null;
        const len = Math.hypot(finished.bx - finished.ax, finished.by - finished.ay);
        if (len >= 0.08) {
          stringsRef.current.push(finished);
          setStringCount(stringsRef.current.length);
          triggerPluck(
            finished,
            (finished.ax + finished.bx) * 0.5,
            (finished.ay + finished.by) * 0.5,
            0.75,
            w,
            h
          );
        }
      }

      // Check fingertip strums / plucks across anchored strings (only when NOT hovering UI or stretching)
      if (!bothHandsPinching && !hoveringUi) {
        const seenKeys = new Set<string>();
        for (const hand of hands) {
          const tip = { key: `h${hand.handedness}`, x: hand.indexTip.x, y: hand.indexTip.y };
          seenKeys.add(tip.key);
          const prev = prevTipsRef.current.get(tip.key);
          if (prev && !hand.isPinching) {
            const segLen = Math.hypot(tip.x - prev.x, tip.y - prev.y);
            if (segLen > 0.003 && segLen < 0.28) {
              const speed = segLen / dt;
              for (const s of stringsRef.current) {
                const hit = segmentsIntersect(prev.x, prev.y, tip.x, tip.y, s.ax, s.ay, s.bx, s.by);
                const near = pointToSegDist(tip.x, tip.y, s.ax, s.ay, s.bx, s.by);
                if (hit || (near.dist < 0.015 && speed > 0.35)) {
                  triggerPluck(s, tip.x, tip.y, speed, w, h);
                }
              }
            }
          }
          prevTipsRef.current.set(tip.key, { x: tip.x, y: tip.y });
        }
        for (const k of prevTipsRef.current.keys()) {
          if (!seenKeys.has(k)) prevTipsRef.current.delete(k);
        }
      }

      // Draw anchored strings
      for (const s of stringsRef.current) {
        drawSingleString(s, w, h, dt, false);
      }

      // Draw live elastic two-hand string being pulled right now
      if (draftStringRef.current) {
        drawSingleString(draftStringRef.current, w, h, dt, true);
      }

      // Sparks
      for (let i = sparksRef.current.length - 1; i >= 0; i--) {
        const sp = sparksRef.current[i];
        sp.life -= dt;
        if (sp.life <= 0) {
          sparksRef.current.splice(i, 1);
          continue;
        }
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.vx *= 0.94;
        sp.vy *= 0.94;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 2.2 * (sp.life * 2), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(253, 230, 138, ${Math.min(1, sp.life * 2.2)})`;
        ctx.fill();
      }

      if (badgeRef.current && !draftStringRef.current && now - badgeRef.current.timestamp > 1150) {
        badgeRef.current = null;
        setNoteBadge(null);
      }
    };

    rafId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handsRef, airCursorRef]);

  return (
    <div className="fixed inset-0 z-10 pointer-events-none">
      <canvas ref={canvasRef} className="w-full h-full block" />

      {/* Tiny floating note badge near active plucked/stretched string */}
      {noteBadge && (
        <div
          className="fixed z-30 pointer-events-none -translate-x-1/2 -translate-y-full px-2.5 py-1 rounded-full studio-surface-emerald flex items-center gap-1.5"
          style={{ left: noteBadge.x, top: noteBadge.y }}
        >
          <span className="text-xs font-mono font-semibold text-emerald-300 tabular-nums">
            {noteBadge.note}
          </span>
          <span className="text-[10px] font-mono text-zinc-300 tabular-nums">
            {Math.round(noteBadge.freq)} Hz
          </span>
        </div>
      )}

      {/* Raised Bottom Dock — Scale Quantizer + Undo / Clear (comfortable hand zone on mobile!) */}
      <div className="fixed bottom-24 sm:bottom-10 left-1/2 -translate-x-1/2 z-40 pointer-events-auto flex items-center gap-2 flex-nowrap max-w-[95vw]">
        <div className="studio-surface rounded-full p-1 flex items-center gap-0.5">
          {SCALE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                audioEngine.unlock();
                setScale(opt.id);
              }}
              className={`px-3 py-2 rounded-full text-xs font-medium whitespace-nowrap transition-all cursor-pointer ${
                scale === opt.id
                  ? 'bg-emerald-500/24 text-emerald-300'
                  : 'text-zinc-300 hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="studio-surface rounded-full p-1 flex items-center gap-0.5">
          <button
            type="button"
            title="Undo string"
            disabled={stringCount === 0}
            onClick={() => {
              stringsRef.current.pop();
              setStringCount(stringsRef.current.length);
            }}
            className="w-9 h-9 rounded-full flex items-center justify-center text-zinc-300 hover:text-white disabled:opacity-35 transition-all cursor-pointer"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            title="Clear strings"
            disabled={stringCount === 0}
            onClick={() => {
              stringsRef.current = [];
              draftStringRef.current = null;
              setStringCount(0);
              setNoteBadge(null);
            }}
            className="w-9 h-9 rounded-full flex items-center justify-center text-zinc-300 hover:text-white disabled:opacity-35 transition-all cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
