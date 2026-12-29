import * as THREE from 'three';
import type { Vec2 } from '../types';
import type { DrawingAnalysis } from './drawingAnalyzer';

export interface ExactDrawnCombatUnit {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  pulseMaterials: THREE.MeshStandardMaterial[];
  muzzleOffset: THREE.Vector3;
  baseRadius: number;
  hasShield: boolean;
  hasWeapon: boolean;
  stats: DrawingAnalysis['stats'];
}

/**
 * Turns the user's EXACT freehand strokes directly into a glowing 3D floating combatant.
 * Zero pre-built parts, zero fake shield cages — strictly the exact lines the user drew!
 */
export function buildExactDrawnCombatUnit(
  strokes: Vec2[][],
  side: 'A' | 'B',
  analysis: DrawingAnalysis,
  aspectRatio = 16 / 9
): ExactDrawnCombatUnit {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  const isA = side === 'A';
  const mainColor = isA ? 0xfbbf24 : 0x38bdf8;
  const coreColor = isA ? 0xfef3c7 : 0xe0f2fe;
  const haloColor = isA ? 0xd97706 : 0x0284c7;

  const validStrokes = strokes.filter((s) => s.length >= 2);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const s of validStrokes) {
    for (const p of s) {
      const px = p.x * aspectRatio;
      const py = 1 - p.y;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const rawW = Math.max(0.05, maxX - minX);
  const rawH = Math.max(0.05, maxY - minY);
  const scale = 2.55 / Math.max(rawW, rawH);

  const tubeMat = new THREE.MeshStandardMaterial({
    color: mainColor,
    emissive: mainColor,
    emissiveIntensity: 1.05,
    roughness: 0.2,
    metalness: 0.25,
  });

  const haloMat = new THREE.MeshBasicMaterial({
    color: haloColor,
    transparent: true,
    opacity: 0.26,
  });

  const coreLineMat = new THREE.LineBasicMaterial({
    color: coreColor,
    transparent: true,
    opacity: 0.98,
  });

  for (const stroke of validStrokes) {
    const vecs = stroke.map(
      (p) =>
        new THREE.Vector3(
          (p.x * aspectRatio - cx) * scale,
          (1 - p.y - cy) * scale,
          0
        )
    );
    if (vecs.length < 2) continue;

    const curve = new THREE.CatmullRomCurve3(vecs);
    const segs = Math.min(96, Math.max(12, vecs.length * 3));

    // Exact user stroke glowing tube
    const tubeGeo = new THREE.TubeGeometry(curve, segs, 0.044, 8, false);
    bodyPivot.add(new THREE.Mesh(tubeGeo, tubeMat));

    // Soft ambient halo matching exact stroke only
    const haloGeo = new THREE.TubeGeometry(curve, segs, 0.088, 6, false);
    bodyPivot.add(new THREE.Mesh(haloGeo, haloMat));

    // Crisp bright inner core
    const lineGeo = new THREE.BufferGeometry().setFromPoints(curve.getPoints(segs));
    bodyPivot.add(new THREE.Line(lineGeo, coreLineMat));
  }

  // Compute exact muzzle offset strictly from the detected tip of the user's drawn weapon/front edge
  const muzzleOffset = new THREE.Vector3(
    (analysis.muzzlePoint.x * aspectRatio - cx) * scale,
    (1 - analysis.muzzlePoint.y - cy) * scale,
    0.06
  );

  const halfW = rawW * scale * 0.5;
  const halfH = rawH * scale * 0.5;
  const baseRadius = Math.max(0.75, Math.min(1.65, Math.max(halfW, halfH) * 0.85));

  return {
    root,
    bodyPivot,
    pulseMaterials: [tubeMat],
    muzzleOffset,
    baseRadius,
    hasShield: analysis.hasShield,
    hasWeapon: analysis.hasWeapon,
    stats: analysis.stats,
  };
}
