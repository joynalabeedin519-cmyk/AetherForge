import React, { useEffect, useRef } from 'react';
import type { HandFrame } from '../types';
import { HAND_CONNECTIONS } from '../lib/handTracker';
import { audioEngine } from '../lib/audio';

export interface AirCursorState {
  hoveringUi: boolean;
  target: HTMLElement | null;
  x: number; // normalized [0..1]
  y: number; // normalized [0..1]
  progress: number; // 0..1 dwell progress
}

interface HandOverlayCanvasProps {
  handsRef: React.MutableRefObject<HandFrame[]>;
  airCursorRef: React.MutableRefObject<AirCursorState>;
  onDetectFrame?: (now: number) => void;
  active: boolean;
}

const DWELL_MS = 460;
const CLICK_COOLDOWN_MS = 600;
const UI_FINGER_TIPS = [8, 12, 16, 20, 4];
const INNER_JOINTS = [1, 2, 3, 6, 7, 10, 11, 14, 15, 18, 19];
const KNUCKLES = [5, 9, 13, 17];
const OTHER_TIPS = [12, 16, 20];
const TWO_PI = Math.PI * 2;

/**
 * Zero-latency batched emerald hand-tracking overlay + zone-culled hands-free air button selector.
 */
export const HandOverlayCanvas: React.FC<HandOverlayCanvasProps> = ({
  handsRef,
  airCursorRef,
  onDetectFrame,
  active,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    // Request low-latency desynchronized buffer on supported mobile browsers (Chrome Android, etc.)
    const ctx =
      canvas.getContext('2d', { desynchronized: true }) || canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let hoveredBtn: HTMLButtonElement | null = null;
    let hoverStartMs = 0;
    let lastClickMs = 0;
    let prevPointerPinch = false;
    let lastHitTestMs = 0;
    let lastZoneCacheMs = -1000;
    let cachedZones: DOMRect[] = [];
    let scrollEl: HTMLElement | null = null;
    let isDraggingScroll = false;
    let lastScrollX = 0;
    let lastScrollY = 0;
    let lastFrameMs = performance.now();
    let activeCursorHand: HandFrame | null = null;
    let activeCursorTipIdx = 8;
    let cursorX = 0;
    let cursorY = 0;
    let viewW = window.innerWidth;
    let viewH = window.innerHeight;

    const clearBtnHighlight = (btn: HTMLButtonElement | null) => {
      if (!btn) return;
      btn.style.removeProperty('box-shadow');
      btn.style.removeProperty('transform');
    };

    const refreshUiZones = () => {
      const nodes = document.querySelectorAll('button, [data-air-scroll]');
      const rects: DOMRect[] = [];
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i] as HTMLElement;
        if (el.offsetParent === null) continue;
        if (el.tagName === 'BUTTON' && (el as HTMLButtonElement).disabled) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) rects.push(r);
      }
      cachedZones = rects;
    };

    const isInsideAnyUiZone = (px: number, py: number): boolean => {
      const pad = 10;
      for (let i = 0; i < cachedZones.length; i++) {
        const r = cachedZones[i];
        if (
          px >= r.left - pad &&
          px <= r.right + pad &&
          py >= r.top - pad &&
          py <= r.bottom + pad
        ) {
          return true;
        }
      }
      return false;
    };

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
      lastZoneCacheMs = -1000;
    };
    resize();
    window.addEventListener('resize', resize, { passive: true });

    const findTargetsAt = (
      px: number,
      py: number
    ): { btn: HTMLButtonElement | null; scroller: HTMLElement | null } => {
      const els = document.elementsFromPoint(px, py);
      let btn: HTMLButtonElement | null = null;
      let scroller: HTMLElement | null = null;
      for (let i = 0; i < els.length; i++) {
        const htmlEl = els[i] as HTMLElement;
        if (!btn) {
          const b = htmlEl.closest?.('button') as HTMLButtonElement | null;
          if (b && !b.disabled && b.offsetParent !== null) {
            btn = b;
          }
        }
        if (!scroller) {
          const sc = htmlEl.closest?.('[data-air-scroll]') as HTMLElement | null;
          if (sc && sc.offsetParent !== null) {
            scroller = sc;
          }
        }
        if (btn && scroller) break;
      }
      return { btn, scroller };
    };

    const render = (now: number) => {
      rafId = requestAnimationFrame(render);
      // Run detection synchronously right before drawing -> ZERO frame lag between camera & skeleton!
      if (onDetectFrame) onDetectFrame(now);

      const dt = Math.min(0.05, Math.max(0.006, (now - lastFrameMs) / 1000));
      lastFrameMs = now;
      const w = viewW;
      const h = viewH;
      ctx.clearRect(0, 0, w, h);

      const hands = handsRef.current;
      let validCount = 0;
      for (let i = 0; i < hands.length; i++) {
        if (!hands[i].isDemo && hands[i].landmarks.length >= 21) validCount++;
      }

      let dwellProgress = 0;

      if (validCount > 0) {
        if (now - lastZoneCacheMs >= 180) {
          lastZoneCacheMs = now;
          refreshUiZones();
        }

        // Zone-culled hit-testing (~30Hz): skips expensive elementsFromPoint when hands are in open air!
        if (now - lastHitTestMs >= 32) {
          lastHitTestMs = now;
          let matchedBtn: HTMLButtonElement | null = null;
          let matchedScroll: HTMLElement | null = null;
          let matchedHand: HandFrame | null = null;
          let matchedTip = 8;

          for (let i = 0; i < hands.length && !matchedBtn; i++) {
            const hf = hands[i];
            if (hf.isDemo || hf.landmarks.length < 21) continue;
            for (let t = 0; t < UI_FINGER_TIPS.length; t++) {
              const tipIdx = UI_FINGER_TIPS[t];
              const pt = hf.landmarks[tipIdx];
              const px = pt.x * w;
              const py = pt.y * h;
              if (!isInsideAnyUiZone(px, py)) continue;

              const found = findTargetsAt(px, py);
              if (found.btn) {
                matchedBtn = found.btn;
                matchedScroll = found.scroller;
                matchedHand = hf;
                matchedTip = tipIdx;
                break;
              }
              if (found.scroller && !matchedScroll) {
                matchedScroll = found.scroller;
                matchedHand = hf;
                matchedTip = tipIdx;
              }
            }
          }

          scrollEl = matchedScroll;
          activeCursorHand = matchedHand;
          activeCursorTipIdx = matchedTip;

          if (matchedBtn !== hoveredBtn) {
            clearBtnHighlight(hoveredBtn);
            hoveredBtn = matchedBtn;
            hoverStartMs = matchedBtn ? now : 0;
            if (hoveredBtn) {
              hoveredBtn.style.boxShadow =
                '0 0 0 2px rgba(52, 211, 153, 0.92), 0 0 16px rgba(16, 185, 129, 0.45)';
              hoveredBtn.style.transform = 'scale(1.05)';
            }
          }
        }

        // Update exact live screen coordinates of whichever finger on EITHER hand is touching UI
        let pointerHand: HandFrame | null = null;
        if (activeCursorHand) {
          for (let i = 0; i < hands.length; i++) {
            const hf = hands[i];
            if (hf.handedness === activeCursorHand.handedness && hf.landmarks.length >= 21) {
              pointerHand = hf;
              break;
            }
          }
        }
        if (!pointerHand) {
          for (let i = 0; i < hands.length; i++) {
            const hf = hands[i];
            if (!hf.isDemo && hf.landmarks.length >= 21) {
              pointerHand = hf;
              break;
            }
          }
        }

        if (pointerHand) {
          const tipPt = pointerHand.landmarks[activeCursorTipIdx] || pointerHand.indexTip;
          cursorX = tipPt.x * w;
          cursorY = tipPt.y * h;

          // Hands-free Air Finger Scrolling inside any [data-air-scroll] dock or vertical drawer
          let scrollingActive = false;
          if (scrollEl) {
            const axis = scrollEl.dataset.airScroll || 'x';
            const rect = scrollEl.getBoundingClientRect();

            if (pointerHand.isPinching) {
              if (!isDraggingScroll) {
                isDraggingScroll = true;
                lastScrollX = cursorX;
                lastScrollY = cursorY;
              } else {
                const dx = cursorX - lastScrollX;
                const dy = cursorY - lastScrollY;
                if (dx * dx + dy * dy > 16) {
                  if (axis === 'x' || axis === 'both') scrollEl.scrollLeft -= dx * 1.45;
                  if (axis === 'y' || axis === 'both') scrollEl.scrollTop -= dy * 1.55;
                  scrollingActive = true;
                  hoverStartMs = now;
                  lastScrollX = cursorX;
                  lastScrollY = cursorY;
                }
              }
            } else {
              isDraggingScroll = false;
              if ((axis === 'x' || axis === 'both') && scrollEl.scrollWidth > scrollEl.clientWidth + 4) {
                const edgeW = Math.min(48, rect.width * 0.16);
                if (cursorX < rect.left + edgeW) scrollEl.scrollLeft -= 280 * dt;
                else if (cursorX > rect.right - edgeW) scrollEl.scrollLeft += 280 * dt;
              }
              if ((axis === 'y' || axis === 'both') && scrollEl.scrollHeight > scrollEl.clientHeight + 4) {
                const edgeH = Math.min(44, rect.height * 0.2);
                if (cursorY < rect.top + edgeH) scrollEl.scrollTop -= 240 * dt;
                else if (cursorY > rect.bottom - edgeH) scrollEl.scrollTop += 240 * dt;
              }
            }
          } else {
            isDraggingScroll = false;
          }

          if (hoveredBtn && hoverStartMs > 0 && !scrollingActive) {
            const elapsed = now - hoverStartMs;
            dwellProgress = Math.max(0, Math.min(1, elapsed / DWELL_MS));
            const pinchTap = pointerHand.isPinching && !prevPointerPinch && !scrollEl;
            const dwellReady = dwellProgress >= 1;

            if ((dwellReady || pinchTap) && now - lastClickMs > CLICK_COOLDOWN_MS) {
              lastClickMs = now;
              hoverStartMs = now + 260;
              dwellProgress = 0;
              lastZoneCacheMs = -1000;
              audioEngine.unlock();
              audioEngine.playDrawBlip(0.85, true);
              hoveredBtn.click();
            }
          }
          prevPointerPinch = pointerHand.isPinching;
        }
      } else {
        clearBtnHighlight(hoveredBtn);
        hoveredBtn = null;
        scrollEl = null;
        activeCursorHand = null;
        isDraggingScroll = false;
        hoverStartMs = 0;
        prevPointerPinch = false;
      }

      airCursorRef.current.hoveringUi = Boolean(hoveredBtn || scrollEl);
      airCursorRef.current.target = hoveredBtn || scrollEl;
      airCursorRef.current.x = cursorX / Math.max(1, w);
      airCursorRef.current.y = cursorY / Math.max(1, h);
      airCursorRef.current.progress = dwellProgress;

      if (validCount === 0) return;

      // Ultra-fast BATCHED Canvas 2D hand rendering (zero shadowBlur, ~18 draw calls total for both hands!)
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Pass 1: Translucent palm silhouette fill for both hands
      ctx.beginPath();
      for (let i = 0; i < hands.length; i++) {
        const lm = hands[i].landmarks;
        if (lm.length < 21) continue;
        ctx.moveTo(lm[0].x * w, lm[0].y * h);
        ctx.lineTo(lm[1].x * w, lm[1].y * h);
        ctx.lineTo(lm[2].x * w, lm[2].y * h);
        ctx.lineTo(lm[5].x * w, lm[5].y * h);
        ctx.lineTo(lm[9].x * w, lm[9].y * h);
        ctx.lineTo(lm[13].x * w, lm[13].y * h);
        ctx.lineTo(lm[17].x * w, lm[17].y * h);
        ctx.closePath();
      }
      ctx.fillStyle = 'rgba(16, 185, 129, 0.11)';
      ctx.fill();

      // Pass 2: Dual-pass bold skeleton bones (all hands batched in 2 strokes!)
      ctx.beginPath();
      for (let i = 0; i < hands.length; i++) {
        const lm = hands[i].landmarks;
        if (lm.length < 21) continue;
        for (let c = 0; c < HAND_CONNECTIONS.length; c++) {
          const pair = HAND_CONNECTIONS[c];
          ctx.moveTo(lm[pair[0]].x * w, lm[pair[0]].y * h);
          ctx.lineTo(lm[pair[1]].x * w, lm[pair[1]].y * h);
        }
      }
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.74)';
      ctx.lineWidth = 4.0;
      ctx.stroke();

      ctx.strokeStyle = 'rgba(167, 243, 208, 0.92)';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Pass 3: Dark backing circles for wrist + knuckles + inner joints + tips
      ctx.beginPath();
      for (let i = 0; i < hands.length; i++) {
        const hand = hands[i];
        const lm = hand.landmarks;
        if (lm.length < 21) continue;
        // Wrist
        const wx = lm[0].x * w;
        const wy = lm[0].y * h;
        ctx.moveTo(wx + 7.0, wy);
        ctx.arc(wx, wy, 7.0, 0, TWO_PI);
        // Inner joints
        for (let j = 0; j < INNER_JOINTS.length; j++) {
          const p = lm[INNER_JOINTS[j]];
          const px = p.x * w;
          const py = p.y * h;
          ctx.moveTo(px + 4.2, py);
          ctx.arc(px, py, 4.2, 0, TWO_PI);
        }
        // Knuckles
        for (let j = 0; j < KNUCKLES.length; j++) {
          const p = lm[KNUCKLES[j]];
          const px = p.x * w;
          const py = p.y * h;
          ctx.moveTo(px + 5.2, py);
          ctx.arc(px, py, 5.2, 0, TWO_PI);
        }
        // Middle, Ring, Pinky tips
        for (let j = 0; j < OTHER_TIPS.length; j++) {
          const p = lm[OTHER_TIPS[j]];
          const px = p.x * w;
          const py = p.y * h;
          ctx.moveTo(px + 7.6, py);
          ctx.arc(px, py, 7.6, 0, TWO_PI);
        }
        // Thumb & Index active tips
        const tr = hand.isPinching ? 10.5 : 8.8;
        const tx = lm[4].x * w;
        const ty = lm[4].y * h;
        ctx.moveTo(tx + tr, ty);
        ctx.arc(tx, ty, tr, 0, TWO_PI);

        const ir = hand.isPinching ? 11.2 : 9.4;
        const ix = lm[8].x * w;
        const iy = lm[8].y * h;
        ctx.moveTo(ix + ir, iy);
        ctx.arc(ix, iy, ir, 0, TWO_PI);
      }
      ctx.fillStyle = 'rgba(9, 9, 11, 0.80)';
      ctx.fill();

      // Pass 4: Emerald rings for wrist + inner joints + other tips
      ctx.beginPath();
      for (let i = 0; i < hands.length; i++) {
        const lm = hands[i].landmarks;
        if (lm.length < 21) continue;
        const wx = lm[0].x * w;
        const wy = lm[0].y * h;
        ctx.moveTo(wx + 7.0, wy);
        ctx.arc(wx, wy, 7.0, 0, TWO_PI);
        for (let j = 0; j < INNER_JOINTS.length; j++) {
          const p = lm[INNER_JOINTS[j]];
          const px = p.x * w;
          const py = p.y * h;
          ctx.moveTo(px + 4.2, py);
          ctx.arc(px, py, 4.2, 0, TWO_PI);
        }
        for (let j = 0; j < OTHER_TIPS.length; j++) {
          const p = lm[OTHER_TIPS[j]];
          const px = p.x * w;
          const py = p.y * h;
          ctx.moveTo(px + 7.6, py);
          ctx.arc(px, py, 7.6, 0, TWO_PI);
        }
      }
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 2.3;
      ctx.stroke();

      // Pass 5: Bright mint knuckle rings
      ctx.beginPath();
      for (let i = 0; i < hands.length; i++) {
        const lm = hands[i].landmarks;
        if (lm.length < 21) continue;
        for (let j = 0; j < KNUCKLES.length; j++) {
          const p = lm[KNUCKLES[j]];
          const px = p.x * w;
          const py = p.y * h;
          ctx.moveTo(px + 5.2, py);
          ctx.arc(px, py, 5.2, 0, TWO_PI);
        }
      }
      ctx.strokeStyle = '#6ee7b7';
      ctx.lineWidth = 2.2;
      ctx.stroke();

      // Pass 6: Bright inner joint & fingertip core dots
      ctx.beginPath();
      for (let i = 0; i < hands.length; i++) {
        const lm = hands[i].landmarks;
        if (lm.length < 21) continue;
        for (let j = 0; j < INNER_JOINTS.length; j++) {
          const p = lm[INNER_JOINTS[j]];
          const px = p.x * w;
          const py = p.y * h;
          ctx.moveTo(px + 1.9, py);
          ctx.arc(px, py, 1.9, 0, TWO_PI);
        }
        for (let j = 0; j < KNUCKLES.length; j++) {
          const p = lm[KNUCKLES[j]];
          const px = p.x * w;
          const py = p.y * h;
          ctx.moveTo(px + 2.3, py);
          ctx.arc(px, py, 2.3, 0, TWO_PI);
        }
        for (let j = 0; j < OTHER_TIPS.length; j++) {
          const p = lm[OTHER_TIPS[j]];
          const px = p.x * w;
          const py = p.y * h;
          ctx.moveTo(px + 4.2, py);
          ctx.arc(px, py, 4.2, 0, TWO_PI);
        }
      }
      ctx.fillStyle = '#a7f3d0';
      ctx.fill();

      // Pass 7: Active working fingers (Thumb 4 & Index 8) extra-bold highlight & pinch bridge
      ctx.beginPath();
      for (let i = 0; i < hands.length; i++) {
        const hand = hands[i];
        const lm = hand.landmarks;
        if (lm.length < 21) continue;
        const tr = hand.isPinching ? 10.5 : 8.8;
        const tx = lm[4].x * w;
        const ty = lm[4].y * h;
        ctx.moveTo(tx + tr, ty);
        ctx.arc(tx, ty, tr, 0, TWO_PI);

        const ir = hand.isPinching ? 11.2 : 9.4;
        const ix = lm[8].x * w;
        const iy = lm[8].y * h;
        ctx.moveTo(ix + ir, iy);
        ctx.arc(ix, iy, ir, 0, TWO_PI);
      }
      ctx.strokeStyle = '#ecfdf5';
      ctx.lineWidth = 2.8;
      ctx.stroke();

      ctx.beginPath();
      for (let i = 0; i < hands.length; i++) {
        const lm = hands[i].landmarks;
        if (lm.length < 21) continue;
        const wx = lm[0].x * w;
        const wy = lm[0].y * h;
        ctx.moveTo(wx + 3.4, wy);
        ctx.arc(wx, wy, 3.4, 0, TWO_PI);

        const tx = lm[4].x * w;
        const ty = lm[4].y * h;
        ctx.moveTo(tx + 4.8, ty);
        ctx.arc(tx, ty, 4.8, 0, TWO_PI);

        const ix = lm[8].x * w;
        const iy = lm[8].y * h;
        ctx.moveTo(ix + 5.2, iy);
        ctx.arc(ix, iy, 5.2, 0, TWO_PI);
      }
      ctx.fillStyle = '#ecfdf5';
      ctx.fill();

      // Pinch contact glow bridge
      for (let i = 0; i < hands.length; i++) {
        const hand = hands[i];
        const lm = hand.landmarks;
        if (!hand.isPinching || lm.length < 21) continue;
        const tx = lm[4].x * w;
        const ty = lm[4].y * h;
        const ix = lm[8].x * w;
        const iy = lm[8].y * h;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(ix, iy);
        ctx.strokeStyle = 'rgba(236, 253, 245, 0.98)';
        ctx.lineWidth = 3.6;
        ctx.stroke();

        const mx = (tx + ix) * 0.5;
        const my = (ty + iy) * 0.5;
        ctx.beginPath();
        ctx.arc(mx, my, 13.5, 0, TWO_PI);
        ctx.fillStyle = 'rgba(52, 211, 153, 0.45)';
        ctx.fill();
        ctx.strokeStyle = '#ecfdf5';
        ctx.lineWidth = 2.0;
        ctx.stroke();
      }

      // Dashed emerald bridge whenever BOTH hands pinch (zoom/rotate!)
      if (hands.length >= 2) {
        const lHand = hands[0];
        const rHand = hands[1];
        if (
          lHand.landmarks.length >= 21 &&
          rHand.landmarks.length >= 21 &&
          lHand.isPinching &&
          rHand.isPinching
        ) {
          const lx = (lHand.thumbTip.x + lHand.indexTip.x) * 0.5 * w;
          const ly = (lHand.thumbTip.y + lHand.indexTip.y) * 0.5 * h;
          const rx = (rHand.thumbTip.x + rHand.indexTip.x) * 0.5 * w;
          const ry = (rHand.thumbTip.y + rHand.indexTip.y) * 0.5 * h;
          ctx.setLineDash([6, 6]);
          ctx.beginPath();
          ctx.moveTo(lx, ly);
          ctx.lineTo(rx, ry);
          ctx.strokeStyle = 'rgba(110, 231, 183, 0.72)';
          ctx.lineWidth = 2.2;
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // Crisp circular Dwell-Click progress ring around active fingertip when pointing at any button
      if (hoveredBtn && dwellProgress > 0.04) {
        ctx.beginPath();
        ctx.arc(cursorX, cursorY, 18, 0, TWO_PI);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
        ctx.lineWidth = 2.6;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(
          cursorX,
          cursorY,
          18,
          -Math.PI / 2,
          -Math.PI / 2 + dwellProgress * TWO_PI
        );
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 3.2;
        ctx.stroke();
      }
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      clearBtnHighlight(hoveredBtn);
    };
  }, [handsRef, airCursorRef, onDetectFrame, active]);

  return (
    <canvas
      ref={canvasRef}
      className="fixed inset-0 z-50 pointer-events-none will-change-transform [transform:translateZ(0)]"
      aria-hidden="true"
    />
  );
};
