import React, { useEffect, useRef } from 'react';
import { Crosshair, Eraser, Navigation, Shield, Square } from 'lucide-react';
import type { UnitConfig, UnitPreset, Vec2 } from '../types';

interface UnitSketchCardProps {
  config: UnitConfig;
  disabled?: boolean;
  onChange: (next: UnitConfig) => void;
}

const PRESETS: { id: UnitPreset; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'tank', label: 'Tank', icon: Square },
  { id: 'mech', label: 'Mech', icon: Shield },
  { id: 'turret', label: 'Turret', icon: Crosshair },
  { id: 'drone', label: 'Drone', icon: Navigation },
];

export const UnitSketchCard: React.FC<UnitSketchCardProps> = ({ config, disabled, onChange }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const activeStrokeRef = useRef<Vec2[]>([]);
  const strokesRef = useRef<Vec2[][]>(config.sketchStrokes);

  const isA = config.side === 'A';
  const accent = isA ? '#34d399' : '#38bdf8';

  useEffect(() => {
    strokesRef.current = config.sketchStrokes;
    redraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.sketchStrokes, config.preset]);

  const redraw = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Subtle micro-grid
    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.lineWidth = 1;
    for (let x = 20; x < w; x += 20) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 20; y < h; y += 20) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const strokes = strokesRef.current;
    if (!strokes || strokes.length === 0) return;

    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.shadowColor = accent;
    ctx.shadowBlur = 8;
    for (const s of strokes) {
      if (s.length < 2) continue;
      ctx.beginPath();
      s.forEach((p, idx) => {
        const px = p.x * w;
        const py = p.y * h;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
    ctx.shadowBlur = 0;
  };

  const getNormPoint = (e: React.PointerEvent<HTMLCanvasElement>): Vec2 => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0.04, Math.min(0.96, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0.04, Math.min(0.96, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    const pt = getNormPoint(e);
    activeStrokeRef.current = [pt];
    strokesRef.current = [...strokesRef.current, activeStrokeRef.current];
    redraw();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || disabled) return;
    e.stopPropagation();
    const pt = getNormPoint(e);
    const last = activeStrokeRef.current[activeStrokeRef.current.length - 1];
    if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > 0.025) {
      activeStrokeRef.current.push(pt);
      redraw();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    e.stopPropagation();
    drawingRef.current = false;
    onChange({
      ...config,
      sketchStrokes: [...strokesRef.current],
    });
  };

  const clearSketch = () => {
    strokesRef.current = [];
    redraw();
    onChange({
      ...config,
      sketchStrokes: [],
    });
  };

  const hasSketch = config.sketchStrokes.length > 0;

  return (
    <div
      className={`studio-surface rounded-xl p-2.5 w-[156px] sm:w-[172px] transition-opacity duration-200 ${
        disabled ? 'opacity-50 pointer-events-none' : 'opacity-100'
      }`}
    >
      <div className="flex items-center justify-between mb-2 px-0.5">
        <div className="flex items-center gap-2">
          <span
            className="text-xs font-mono font-semibold tracking-wider"
            style={{ color: accent }}
          >
            {config.side}
          </span>
          <span className="text-[11px] text-zinc-400 capitalize whitespace-nowrap">
            {hasSketch ? 'Sketch' : config.preset}
          </span>
        </div>
        {hasSketch && (
          <button
            type="button"
            onClick={clearSketch}
            title="Clear sketch"
            className="p-1 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-white/5 transition-colors cursor-pointer"
          >
            <Eraser className="w-3 h-3" />
          </button>
        )}
      </div>

      <canvas
        ref={canvasRef}
        width={160}
        height={88}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="w-full h-[76px] rounded-lg bg-[#050608] border border-white/8 cursor-crosshair block"
      />

      <div className="grid grid-cols-4 gap-1 mt-2">
        {PRESETS.map((p) => {
          const Icon = p.icon;
          const active = !hasSketch && config.preset === p.id;
          return (
            <button
              key={p.id}
              type="button"
              title={p.label}
              onClick={() =>
                onChange({
                  ...config,
                  preset: p.id,
                  sketchStrokes: [],
                })
              }
              className={`flex items-center justify-center h-7 rounded-md border transition-colors cursor-pointer ${
                active
                  ? isA
                    ? 'bg-emerald-500/18 border-emerald-500/45 text-emerald-300'
                    : 'bg-sky-500/16 border-sky-400/45 text-sky-200'
                  : 'bg-white/[0.02] border-white/6 text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
            </button>
          );
        })}
      </div>
    </div>
  );
};
