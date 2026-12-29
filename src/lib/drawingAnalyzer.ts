import type { Vec2 } from '../types';

export interface DrawingAnalysis {
  valid: boolean;
  reason: 'empty' | 'too_small' | 'single_line' | 'ok';
  hasWeapon: boolean;
  hasShield: boolean;
  strokeCount: number;
  width: number;
  height: number;
  totalLength: number;
  complexity: number; // 0..1
  /** Normalized viewport coordinate of the detected weapon tip / front emitter */
  muzzlePoint: Vec2;
  /** Compact 1-2 word trait tags for UI readout */
  traits: string[];
  stats: {
    maxHp: number;
    maxShield: number;
    speed: number;
    fireRate: number;
    damage: number;
    range: number;
    projectileSpeed: number;
  };
}

function dist(a: Vec2, b: Vec2) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Measures maximum perpendicular distance of any point from the chord (start -> end). */
function maxDeviationFromChord(stroke: Vec2[]): number {
  if (stroke.length < 3) return 0;
  const a = stroke[0];
  const b = stroke[stroke.length - 1];
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len = Math.hypot(abx, aby);
  if (len < 1e-5) {
    // Closed loop / circle check: measure max dist from first point
    let maxD = 0;
    for (const p of stroke) maxD = Math.max(maxD, dist(a, p));
    return maxD;
  }
  let maxDev = 0;
  for (let i = 1; i < stroke.length - 1; i++) {
    const p = stroke[i];
    const cross = Math.abs((p.x - a.x) * aby - (p.y - a.y) * abx);
    const d = cross / len;
    if (d > maxDev) maxDev = d;
  }
  return maxDev;
}

/**
 * Pure geometric analyzer for user-drawn Air Fight combatants.
 * - Rejects dots, tiny scribbles, or plain single straight dashes/lines.
 * - Recognizes weapon/gun protrusions and shield/barrier arcs strictly from
 *   the user's own strokes WITHOUT ever modifying or redrawing anything.
 */
export function analyzeCombatDrawing(strokes: Vec2[][], side: 'A' | 'B'): DrawingAnalysis {
  const validStrokes = strokes.filter((s) => s.length >= 2);
  if (validStrokes.length === 0) {
    return makeEmptyResult('empty');
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let totalLength = 0;
  let pointCount = 0;

  for (const s of validStrokes) {
    pointCount += s.length;
    for (let i = 0; i < s.length; i++) {
      const p = s[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      if (i > 0) totalLength += dist(s[i - 1], p);
    }
  }

  const width = Math.max(0, maxX - minX);
  const height = Math.max(0, maxY - minY);
  const areaSpan = Math.min(width, height);
  const maxSpan = Math.max(width, height);
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;

  // Reject dots or tiny taps
  if (totalLength < 0.16 || maxSpan < 0.085 || pointCount < 7) {
    return {
      ...makeEmptyResult('too_small'),
      strokeCount: validStrokes.length,
      width,
      height,
      totalLength,
    };
  }

  // Reject single straight line / plain dash ("শুধু ডারি বা ডট দিলে যেন ফাইট না হয়")
  const maxDevAll = validStrokes.reduce((m, s) => Math.max(m, maxDeviationFromChord(s)), 0);
  const isFlatSingleLine =
    (validStrokes.length === 1 && (areaSpan < 0.055 || maxDevAll < 0.028)) ||
    (areaSpan < 0.042 && totalLength < 0.45);

  if (isFlatSingleLine) {
    return {
      ...makeEmptyResult('single_line'),
      strokeCount: validStrokes.length,
      width,
      height,
      totalLength,
    };
  }

  // Also ensure multi-stroke drawings aren't just 2 tiny dots
  if (areaSpan < 0.045 || totalLength < 0.24) {
    return {
      ...makeEmptyResult('too_small'),
      strokeCount: validStrokes.length,
      width,
      height,
      totalLength,
    };
  }

  // Detect Weapon / Gun / Spear / Sword protrusion toward opponent
  const isA = side === 'A';
  let hasWeapon = false;
  let extremePt: Vec2 = { x: isA ? maxX : minX, y: cy };
  let bestProtrusion = 0;

  for (const s of validStrokes) {
    const start = s[0];
    const end = s[s.length - 1];
    const sDx = Math.abs(end.x - start.x);
    const sDy = Math.abs(end.y - start.y);
    const sLen = dist(start, end);
    const dev = maxDeviationFromChord(s);

    // Check protruding horizontal/diagonal straight-ish barrel/blade pointing toward opponent
    const frontX = isA ? Math.max(start.x, end.x) : Math.min(start.x, end.x);
    const frontPt = (isA ? end.x >= start.x : end.x <= start.x) ? end : start;
    const protrudeAmount = isA ? frontX - cx : cx - frontX;

    if (sLen > 0.04 && sDx >= sDy * 0.75 && dev < sLen * 0.35 && protrudeAmount > width * 0.36) {
      hasWeapon = true;
      if (protrudeAmount > bestProtrusion) {
        bestProtrusion = protrudeAmount;
        extremePt = frontPt;
      }
    }

    // Track most-forward point overall as fallback muzzle
    for (const p of s) {
      if ((isA && p.x > extremePt.x) || (!isA && p.x < extremePt.x)) {
        if (!hasWeapon) extremePt = p;
      }
    }
  }

  // Also infer weapon if silhouette itself stretches strongly out toward opponent on one side
  if (!hasWeapon && width > height * 0.65 && validStrokes.length >= 2) {
    const upperFront = Math.abs(extremePt.y - cy) < height * 0.36;
    if (upperFront) hasWeapon = true;
  }

  // Detect Shield / Barrier (closed loop, oval, or vertical curved arc near the facing side)
  let hasShield = false;
  for (const s of validStrokes) {
    if (s.length < 6) continue;
    let sMinX = Infinity, sMaxX = -Infinity, sMinY = Infinity, sMaxY = -Infinity;
    for (const p of s) {
      if (p.x < sMinX) sMinX = p.x;
      if (p.x > sMaxX) sMaxX = p.x;
      if (p.y < sMinY) sMinY = p.y;
      if (p.y > sMaxY) sMaxY = p.y;
    }
    const sW = sMaxX - sMinX;
    const sH = sMaxY - sMinY;
    const sCenterX = (sMinX + sMaxX) * 0.5;
    const isOnFrontSide = isA ? sCenterX > cx + width * 0.08 : sCenterX < cx - width * 0.08;
    const isClosedLoop = dist(s[0], s[s.length - 1]) < Math.max(sW, sH) * 0.42;
    const isCurvedArc = maxDeviationFromChord(s) > 0.022 && sH > sW * 1.15;

    if ((isOnFrontSide && (isCurvedArc || isClosedLoop) && sH > height * 0.32) || (isClosedLoop && sH > height * 0.55 && validStrokes.length >= 2)) {
      hasShield = true;
      break;
    }
  }

  const complexity = Math.min(1, totalLength / 1.45 + (validStrokes.length - 1) * 0.14);
  const traits: string[] = [];
  if (hasWeapon) traits.push('Weapon');
  if (hasShield) traits.push('Shield');
  if (traits.length === 0) traits.push('Fighter');

  const stats = {
    maxHp: Math.round(95 + complexity * 55 + (hasShield ? 18 : 0)),
    maxShield: hasShield ? Math.round(58 + complexity * 28) : Math.round(18 + complexity * 14),
    speed: 3.1 + (1 - Math.min(1, complexity)) * 1.0,
    fireRate: hasWeapon ? 1.85 : 1.2,
    damage: hasWeapon ? Math.round(15 + complexity * 5) : Math.round(9 + complexity * 4),
    range: 14,
    projectileSpeed: hasWeapon ? 21 : 17,
  };

  return {
    valid: true,
    reason: 'ok',
    hasWeapon,
    hasShield,
    strokeCount: validStrokes.length,
    width,
    height,
    totalLength,
    complexity,
    muzzlePoint: extremePt,
    traits,
    stats,
  };
}

function makeEmptyResult(reason: 'empty' | 'too_small' | 'single_line'): DrawingAnalysis {
  return {
    valid: false,
    reason,
    hasWeapon: false,
    hasShield: false,
    strokeCount: 0,
    width: 0,
    height: 0,
    totalLength: 0,
    complexity: 0,
    muzzlePoint: { x: 0.5, y: 0.5 },
    traits: [],
    stats: {
      maxHp: 100,
      maxShield: 0,
      speed: 3,
      fireRate: 1,
      damage: 10,
      range: 12,
      projectileSpeed: 18,
    },
  };
}
