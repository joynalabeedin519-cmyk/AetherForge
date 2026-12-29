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

/**
 * Clean, uncluttered emerald hand-tracking overlay + global hands-free air button selector.
 * Hovering an index finger over ANY button fills a sleek circular ring and clicks it automatically
 * (or tap quickly with thumb+index pinch) — zero touching the phone screen needed!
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
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let hoveredBtn: HTMLButtonElement | null = null;
    let hoverStartMs = 0;
    let lastClickMs = 0;
    let prevPointerPinch = false;
    let lastHitTestMs = 0;
    let scrollEl: HTMLElement | null = null;
    let isDraggingScroll = false;
    let lastScrollX = 0;
    let lastScrollY = 0;
    let lastFrameMs = performance.now();
    let activeCursorHand: HandFrame | null = null;
    let activeCursorTipIdx = 8;
    let cursorX = 0;
    let cursorY = 0;

    const clearBtnHighlight = (btn: HTMLButtonElement | null) => {
      if (!btn) return;
      btn.style.removeProperty('box-shadow');
      btn.style.removeProperty('transform');
    };

    const resize = () => {
      const maxDpr = window.innerWidth < 900 ? 1.35 : 1.75;
      const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
      canvas.style.width = `${window.innerWidth}px`;
      canvas.style.height = `${window.innerHeight}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const findTargetsAt = (
      px: number,
      py: number
    ): { btn: HTMLButtonElement | null; scroller: HTMLElement | null } => {
      const els = document.elementsFromPoint(px, py);
      let btn: HTMLButtonElement | null = null;
      let scroller: HTMLElement | null = null;
      for (const el of els) {
        const htmlEl = el as HTMLElement;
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
      const w = window.innerWidth;
      const h = window.innerHeight;
      ctx.clearRect(0, 0, w, h);

      const hands = handsRef.current;
      let validCount = 0;
      for (let i = 0; i < hands.length; i++) {
        if (!hands[i].isDemo && hands[i].landmarks.length >= 21) validCount++;
      }

      let dwellProgress = 0;

      if (validCount > 0) {
        // Throttle DOM hit-testing (~30Hz) while checking ALL fingertips on BOTH hands!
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
        const pointerHand =
          (activeCursorHand &&
            hands.find((hf) => hf.handedness === activeCursorHand!.handedness && hf.landmarks.length >= 21)) ||
          hands.find((hf) => !hf.isDemo && hf.landmarks.length >= 21) ||
          null;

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
                if (Math.hypot(dx, dy) > 4) {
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

      // Draw bold, crisp, unmistakable emerald hand anatomy on both hands (zero shadowBlur for fast mobile FPS!)
      for (const hand of hands) {
        const lm = hand.landmarks;
        if (lm.length < 21) continue;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Subtle translucent palm silhouette so the hand shape reads instantly over any background
        ctx.beginPath();
        ctx.moveTo(lm[0].x * w, lm[0].y * h);
        ctx.lineTo(lm[1].x * w, lm[1].y * h);
        ctx.lineTo(lm[2].x * w, lm[2].y * h);
        ctx.lineTo(lm[5].x * w, lm[5].y * h);
        ctx.lineTo(lm[9].x * w, lm[9].y * h);
        ctx.lineTo(lm[13].x * w, lm[13].y * h);
        ctx.lineTo(lm[17].x * w, lm[17].y * h);
        ctx.closePath();
        ctx.fillStyle = 'rgba(16, 185, 129, 0.11)';
        ctx.fill();

        // Dual-pass bold luminous skeleton bones (outer emerald + crisp inner highlight)
        ctx.beginPath();
        for (const [a, b] of HAND_CONNECTIONS) {
          ctx.moveTo(lm[a].x * w, lm[a].y * h);
          ctx.lineTo(lm[b].x * w, lm[b].y * h);
        }
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.72)';
        ctx.lineWidth = 4.0;
        ctx.stroke();

        ctx.strokeStyle = 'rgba(167, 243, 208, 0.90)';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Bold high-contrast wrist marker
        const wx = lm[0].x * w;
        const wy = lm[0].y * h;
        ctx.beginPath();
        ctx.arc(wx, wy, 7.0, 0, Math.PI * 2);
        ctx.fillStyle = '#09090b';
        ctx.fill();
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(wx, wy, 3.4, 0, Math.PI * 2);
        ctx.fillStyle = '#ecfdf5';
        ctx.fill();

        // Bold crisp joint & knuckle dots on all remaining inner landmarks
        for (const jIdx of [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15, 17, 18, 19]) {
          const jx = lm[jIdx].x * w;
          const jy = lm[jIdx].y * h;
          const isKnuckle = jIdx === 5 || jIdx === 9 || jIdx === 13 || jIdx === 17;
          const r = isKnuckle ? 5.2 : 4.2;
          ctx.beginPath();
          ctx.arc(jx, jy, r, 0, Math.PI * 2);
          ctx.fillStyle = '#09090b';
          ctx.fill();
          ctx.strokeStyle = isKnuckle ? '#6ee7b7' : '#34d399';
          ctx.lineWidth = 2.0;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(jx, jy, r * 0.45, 0, Math.PI * 2);
          ctx.fillStyle = '#d1fae5';
          ctx.fill();
        }

        // Bold visible markers for Middle (12), Ring (16), Pinky (20) fingertips
        for (const tipIdx of [12, 16, 20]) {
          const tx = lm[tipIdx].x * w;
          const ty = lm[tipIdx].y * h;
          ctx.beginPath();
          ctx.arc(tx, ty, 7.6, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(9, 9, 11, 0.72)';
          ctx.fill();
          ctx.strokeStyle = '#34d399';
          ctx.lineWidth = 2.5;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(tx, ty, 4.2, 0, Math.PI * 2);
          ctx.fillStyle = '#a7f3d0';
          ctx.fill();
        }

        // Active working fingers: Thumb (4) and Index (8)
        const thumbX = lm[4].x * w;
        const thumbY = lm[4].y * h;
        const indexX = lm[8].x * w;
        const indexY = lm[8].y * h;

        // Thumb tip extra-bold active marker
        ctx.beginPath();
        ctx.arc(thumbX, thumbY, hand.isPinching ? 10.5 : 8.8, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(9, 9, 11, 0.72)';
        ctx.fill();
        ctx.strokeStyle = '#ecfdf5';
        ctx.lineWidth = 2.8;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(thumbX, thumbY, 4.8, 0, Math.PI * 2);
        ctx.fillStyle = '#ecfdf5';
        ctx.fill();

        // Index tip extra-bold active marker
        ctx.beginPath();
        ctx.arc(indexX, indexY, hand.isPinching ? 11.2 : 9.4, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(9, 9, 11, 0.72)';
        ctx.fill();
        ctx.strokeStyle = hand.isPinching ? '#ecfdf5' : '#6ee7b7';
        ctx.lineWidth = 3.0;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(indexX, indexY, 5.2, 0, Math.PI * 2);
        ctx.fillStyle = '#ecfdf5';
        ctx.fill();

        // Bold glowing pinch contact bridge when Thumb + Index meet
        if (hand.isPinching) {
          ctx.beginPath();
          ctx.moveTo(thumbX, thumbY);
          ctx.lineTo(indexX, indexY);
          ctx.strokeStyle = 'rgba(236, 253, 245, 0.98)';
          ctx.lineWidth = 3.6;
          ctx.stroke();

          const mx = (thumbX + indexX) * 0.5;
          const my = (thumbY + indexY) * 0.5;
          ctx.beginPath();
          ctx.arc(mx, my, 13.5, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(52, 211, 153, 0.45)';
          ctx.fill();
          ctx.strokeStyle = '#ecfdf5';
          ctx.lineWidth = 2.0;
          ctx.stroke();
        }
        ctx.restore();
      }

      // Draw crisp dashed emerald bridge whenever BOTH hands pinch (zoom/rotate!)
      if (hands.length >= 2) {
        const lHand = hands[0];
        const rHand = hands[1];
        if (lHand.landmarks.length >= 21 && rHand.landmarks.length >= 21) {
          if (lHand.isPinching && rHand.isPinching) {
            const lx = ((lHand.thumbTip.x + lHand.indexTip.x) * 0.5) * w;
            const ly = ((lHand.thumbTip.y + lHand.indexTip.y) * 0.5) * h;
            const rx = ((rHand.thumbTip.x + rHand.indexTip.x) * 0.5) * w;
            const ry = ((rHand.thumbTip.y + rHand.indexTip.y) * 0.5) * h;
            ctx.save();
            ctx.setLineDash([6, 6]);
            ctx.beginPath();
            ctx.moveTo(lx, ly);
            ctx.lineTo(rx, ry);
            ctx.strokeStyle = 'rgba(110, 231, 183, 0.72)';
            ctx.lineWidth = 2.2;
            ctx.stroke();
            ctx.restore();
          }
        }
      }

      // Draw crisp circular Dwell-Click progress ring around index tip when pointing at any button!
      if (hoveredBtn && dwellProgress > 0.04) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(cursorX, cursorY, 18, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
        ctx.lineWidth = 2.6;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(
          cursorX,
          cursorY,
          18,
          -Math.PI / 2,
          -Math.PI / 2 + dwellProgress * Math.PI * 2
        );
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 3.2;
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.restore();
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
      className="fixed inset-0 z-50 pointer-events-none"
      aria-hidden="true"
    />
  );
};
