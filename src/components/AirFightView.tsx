import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Circle, Minus, RotateCcw, Square, Swords, Trash2, Triangle, Undo2, Waves } from 'lucide-react';
import type { ArenaHudUnit, HandFrame, Vec2 } from '../types';
import { analyzeCombatDrawing, type DrawingAnalysis } from '../lib/drawingAnalyzer';
import { buildExactDrawnCombatUnit, type ExactDrawnCombatUnit } from '../lib/unitBuilder';
import { detectSoftwareWebGL, disposeObject3D } from '../lib/drawBuilder';
import type { AirCursorState } from './HandOverlayCanvas';
import { audioEngine } from '../lib/audio';

interface AirFightViewProps {
  handsRef: React.MutableRefObject<HandFrame[]>;
  airCursorRef: React.MutableRefObject<AirCursorState>;
  onDetectFrame?: (now: number) => void;
  resetSignal: number;
  cameraActive: boolean;
}

interface ActiveUnitState {
  side: 'A' | 'B';
  built: ExactDrawnCombatUnit;
  pos: THREE.Vector3;
  hp: number;
  shield: number;
  cooldown: number;
  recoil: number;
  hitFlash: number;
  shieldFlash: number;
  strafeSign: number;
  strafeTimer: number;
  bobPhase: number;
  alive: boolean;
}

interface Projectile {
  mesh: THREE.Mesh;
  side: 'A' | 'B';
  vel: THREE.Vector3;
  damage: number;
  life: number;
}

interface SparkParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
}

interface ShockRing {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
}

type FighterTool = 'free' | 'line' | 'rect' | 'circle' | 'triangle';

const FIGHT_TOOLS: { id: FighterTool; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'free', label: 'Freehand', icon: Waves },
  { id: 'line', label: 'Straight Line', icon: Minus },
  { id: 'rect', label: 'Rectangle', icon: Square },
  { id: 'circle', label: 'Circle', icon: Circle },
  { id: 'triangle', label: 'Triangle', icon: Triangle },
];

function buildShapeStroke2D(tool: Exclude<FighterTool, 'free'>, p0: Vec2, p1: Vec2): Vec2[] {
  if (tool === 'line') {
    return [p0, p1];
  }
  const minX = Math.min(p0.x, p1.x);
  const maxX = Math.max(p0.x, p1.x);
  const minY = Math.min(p0.y, p1.y);
  const maxY = Math.max(p0.y, p1.y);

  if (tool === 'rect') {
    return [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
      { x: minX, y: minY },
    ];
  }
  if (tool === 'triangle') {
    const midX = (minX + maxX) * 0.5;
    return [
      { x: midX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
      { x: midX, y: minY },
    ];
  }
  // circle
  const cx = (p0.x + p1.x) * 0.5;
  const cy = (p0.y + p1.y) * 0.5;
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  const ry = Math.max(0.015, Math.hypot((p1.x - p0.x) * aspect, p1.y - p0.y) * 0.5);
  const rx = ry / aspect;
  const pts: Vec2[] = [];
  for (let i = 0; i <= 32; i++) {
    const ang = (i / 32) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(ang) * rx, y: cy + Math.sin(ang) * ry });
  }
  return pts;
}

const _projVec = new THREE.Vector3();

const EMPTY_ANALYSIS = analyzeCombatDrawing([], 'A');

export const AirFightView: React.FC<AirFightViewProps> = ({
  handsRef,
  airCursorRef,
  onDetectFrame,
  resetSignal,
}) => {
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const threeMountRef = useRef<HTMLDivElement | null>(null);

  const unitGroupRef = useRef<THREE.Group | null>(null);
  const fxGroupRef = useRef<THREE.Group | null>(null);
  const arenaPivotRef = useRef<THREE.Group | null>(null);
  const unitsRef = useRef<{ A: ActiveUnitState | null; B: ActiveUnitState | null }>({ A: null, B: null });
  const projectilesRef = useRef<Projectile[]>([]);
  const sparksRef = useRef<SparkParticle[]>([]);
  const ringsRef = useRef<ShockRing[]>([]);
  const shakeRef = useRef<number>(0);

  // Exact freehand strokes drawn straight on top of the real selfie video with joined two-hand fingers
  const strokesARef = useRef<Vec2[][]>([]);
  const strokesBRef = useRef<Vec2[][]>([]);
  const activeJoinedStrokeRef = useRef<Vec2[] | null>(null);
  const shapeStartPtRef = useRef<Vec2 | null>(null);

  const [drawSide, setDrawSide] = useState<'A' | 'B'>('A');
  const [fightTool, setFightTool] = useState<FighterTool>('free');
  const [analysisA, setAnalysisA] = useState<DrawingAnalysis>(EMPTY_ANALYSIS);
  const [analysisB, setAnalysisB] = useState<DrawingAnalysis>(EMPTY_ANALYSIS);
  const [phase, setPhase] = useState<'draw' | 'fighting' | 'victory'>('draw');
  const [winner, setWinner] = useState<'A' | 'B' | null>(null);
  const [hudUnits, setHudUnits] = useState<ArenaHudUnit[]>([]);

  const phaseRef = useRef(phase);
  const drawSideRef = useRef(drawSide);
  const fightToolRef = useRef<FighterTool>(fightTool);
  const analysisARef = useRef(analysisA);
  const analysisBRef = useRef(analysisB);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  useEffect(() => {
    drawSideRef.current = drawSide;
  }, [drawSide]);
  useEffect(() => {
    fightToolRef.current = fightTool;
  }, [fightTool]);
  useEffect(() => {
    analysisARef.current = analysisA;
  }, [analysisA]);
  useEffect(() => {
    analysisBRef.current = analysisB;
  }, [analysisB]);

  const recomputeAnalysis = () => {
    const a = analyzeCombatDrawing(strokesARef.current, 'A');
    const b = analyzeCombatDrawing(strokesBRef.current, 'B');
    setAnalysisA(a);
    setAnalysisB(b);
  };

  const clearFx = () => {
    const fx = fxGroupRef.current;
    if (!fx) return;
    while (fx.children.length > 0) {
      const c = fx.children[0];
      fx.remove(c);
      disposeObject3D(c);
    }
    projectilesRef.current = [];
    sparksRef.current = [];
    ringsRef.current = [];
  };

  const clearArena3D = () => {
    const ug = unitGroupRef.current;
    if (ug) {
      while (ug.children.length > 0) {
        const c = ug.children[0];
        ug.remove(c);
        disposeObject3D(c);
      }
    }
    clearFx();
    unitsRef.current = { A: null, B: null };
    setHudUnits([]);
  };

  const spawnExactFighters = () => {
    const ug = unitGroupRef.current;
    if (!ug) return;
    clearArena3D();

    const a = analysisARef.current;
    const b = analysisBRef.current;
    if (!a.valid || !b.valid) return;

    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const builtA = buildExactDrawnCombatUnit(strokesARef.current, 'A', a, aspect);
    builtA.root.position.set(-4.2, 0.2, 0);
    ug.add(builtA.root);

    const builtB = buildExactDrawnCombatUnit(strokesBRef.current, 'B', b, aspect);
    builtB.root.position.set(4.2, 0.2, 0);
    ug.add(builtB.root);

    unitsRef.current = {
      A: {
        side: 'A',
        built: builtA,
        pos: new THREE.Vector3(-4.2, 0.2, 0),
        hp: builtA.stats.maxHp,
        shield: builtA.stats.maxShield,
        cooldown: 0.45,
        recoil: 0,
        hitFlash: 0,
        shieldFlash: 0,
        strafeSign: 1,
        strafeTimer: 1.8,
        bobPhase: 0,
        alive: true,
      },
      B: {
        side: 'B',
        built: builtB,
        pos: new THREE.Vector3(4.2, 0.2, 0),
        hp: builtB.stats.maxHp,
        shield: builtB.stats.maxShield,
        cooldown: 0.6,
        recoil: 0,
        hitFlash: 0,
        shieldFlash: 0,
        strafeSign: -1,
        strafeTimer: 2.1,
        bobPhase: Math.PI,
        alive: true,
      },
    };
  };

  const canFight = analysisA.valid && analysisB.valid;

  const handleFight = () => {
    if (!canFight) return;
    audioEngine.unlock();
    audioEngine.playFightStart();
    setWinner(null);
    spawnExactFighters();
    setPhase('fighting');
  };

  const handleRematch = () => {
    if (!canFight) return;
    audioEngine.unlock();
    audioEngine.playFightStart();
    setWinner(null);
    spawnExactFighters();
    setPhase('fighting');
  };

  const handleUndo = () => {
    const target = drawSide === 'A' ? strokesARef.current : strokesBRef.current;
    if (target.length > 0) {
      target.pop();
      recomputeAnalysis();
    }
  };

  const handleClear = () => {
    clearArena3D();
    if (arenaPivotRef.current) {
      arenaPivotRef.current.rotation.set(0, 0, 0);
      arenaPivotRef.current.scale.setScalar(1);
    }
    strokesARef.current = [];
    strokesBRef.current = [];
    activeJoinedStrokeRef.current = null;
    shapeStartPtRef.current = null;
    setAnalysisA(EMPTY_ANALYSIS);
    setAnalysisB(EMPTY_ANALYSIS);
    setWinner(null);
    setDrawSide('A');
    setPhase('draw');
  };

  useEffect(() => {
    if (resetSignal > 0) handleClear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetSignal]);

  // 2D exact freehand drawing canvas overlaid strictly on the live selfie camera feed
  useEffect(() => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx =
      canvas.getContext('2d', { desynchronized: true }) || canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let viewW = window.innerWidth;
    let viewH = window.innerHeight;

    const resize = () => {
      viewW = window.innerWidth;
      viewH = window.innerHeight;
      const maxDpr = viewW < 900 ? 1.3 : 1.75;
      const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
      canvas.width = Math.floor(viewW * dpr);
      canvas.height = Math.floor(viewH * dpr);
      canvas.style.width = `${viewW}px`;
      canvas.style.height = `${viewH}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize, { passive: true });

    const drawStrokeList = (strokes: Vec2[][], color: string, core: string, w: number, h: number) => {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let k = 0; k < strokes.length; k++) {
        const s = strokes[k];
        if (s.length < 2) continue;
        ctx.beginPath();
        for (let i = 0; i < s.length; i++) {
          const px = s[i].x * w;
          const py = s[i].y * h;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = 8.5;
        ctx.globalAlpha = 0.24;
        ctx.stroke();

        ctx.globalAlpha = 0.96;
        ctx.strokeStyle = color;
        ctx.lineWidth = 3.6;
        ctx.stroke();

        ctx.strokeStyle = core;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };

    const loop = (now: number) => {
      rafId = requestAnimationFrame(loop);
      if (onDetectFrame) onDetectFrame(now);
      const w = viewW;
      const h = viewH;
      ctx.clearRect(0, 0, w, h);

      if (phaseRef.current !== 'draw') return;

      // Exact same JARVIS 3D Draw system:
      // ONE hand pinching 2 fingers (Thumb + Index) draws freely at the pinch midpoint!
      // BOTH hands pinching (2+2 fingers) lifts the pen cleanly.
      const hands = handsRef.current.filter((hf) => !hf.isDemo);
      const hoveringUi = airCursorRef.current.hoveringUi;
      let changed = false;

      const isPinchActive = (hf: HandFrame, holding: boolean) =>
        hf.isPinching && hf.landmarks.length >= 21 && hf.pinchDist < (holding ? 0.25 : 0.165);

      const hasActiveStroke = activeJoinedStrokeRef.current !== null;
      const bothHandsPinching =
        !hoveringUi &&
        hands.length === 2 &&
        isPinchActive(hands[0], false) &&
        isPinchActive(hands[1], false);

      const pinchingHand =
        !hoveringUi && !bothHandsPinching
          ? hands.find((hf) => isPinchActive(hf, hasActiveStroke)) || null
          : null;

      if (pinchingHand) {
        const pt = {
          x: (pinchingHand.thumbTip.x + pinchingHand.indexTip.x) * 0.5,
          y: (pinchingHand.thumbTip.y + pinchingHand.indexTip.y) * 0.5,
        };
        const currentTool = fightToolRef.current;
        const targetList = drawSideRef.current === 'A' ? strokesARef.current : strokesBRef.current;
        let stroke = activeJoinedStrokeRef.current;
        if (!stroke) {
          shapeStartPtRef.current = pt;
          stroke = currentTool === 'free' ? [pt] : [pt, pt];
          activeJoinedStrokeRef.current = stroke;
          targetList.push(stroke);
          audioEngine.playDrawBlip(0.45, false);
          changed = true;
        } else if (currentTool === 'free') {
          const last = stroke[stroke.length - 1];
          if (Math.hypot(pt.x - last.x, pt.y - last.y) > 0.008) {
            stroke.push(pt);
          }
        } else if (shapeStartPtRef.current) {
          const updated = buildShapeStroke2D(currentTool, shapeStartPtRef.current, pt);
          const idx = targetList.indexOf(stroke);
          if (idx !== -1) targetList[idx] = updated;
          activeJoinedStrokeRef.current = updated;
        }
      } else if (activeJoinedStrokeRef.current) {
        activeJoinedStrokeRef.current = null;
        shapeStartPtRef.current = null;
        audioEngine.playDrawBlip(0.75, true);
        changed = true;
      }

      if (changed) recomputeAnalysis();

      // Solar Gold vs Electric Cyan — sharply distinct from emerald green hand skeleton!
      drawStrokeList(strokesARef.current, '#f59e0b', '#fef3c7', w, h);
      drawStrokeList(strokesBRef.current, '#38bdf8', '#e0f2fe', w, h);
    };

    rafId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handsRef]);

  // Transparent Three.js 3D combat loop floating directly over the live selfie video
  useEffect(() => {
    const mount = threeMountRef.current;
    if (!mount) return;
    const isSoftwareGl = detectSoftwareWebGL();

    const scene = new THREE.Scene();
    scene.background = null;

    const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.1, 120);
    camera.position.set(0, 0.25, 11.8);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.2;
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, window.innerWidth < 900 ? 1.3 : 1.75)
    );
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setClearColor(0x000000, 0);
    mount.innerHTML = '';
    mount.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    scene.add(new THREE.HemisphereLight(0xffffff, 0x09090b, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.8);
    key.position.set(6, 10, 10);
    scene.add(key);

    // Shared pivot so two-hand pinch-apart rotates X/Y & zooms IN/OUT the whole 3D arena!
    const arenaPivot = new THREE.Group();
    arenaPivotRef.current = arenaPivot;
    scene.add(arenaPivot);

    const unitGroup = new THREE.Group();
    unitGroupRef.current = unitGroup;
    arenaPivot.add(unitGroup);

    const fxGroup = new THREE.Group();
    fxGroupRef.current = fxGroup;
    arenaPivot.add(fxGroup);

    const sparkGeo = new THREE.BoxGeometry(0.11, 0.11, 0.11);
    const projGeo = new THREE.CapsuleGeometry(0.08, 0.52, 4, 8);
    projGeo.rotateX(Math.PI / 2);
    const ringGeo = new THREE.RingGeometry(0.18, 0.36, 24);

    const spawnBurst = (pos: THREE.Vector3, colorHex: number, count: number, heavy = false) => {
      for (let i = 0; i < count; i++) {
        const mat = new THREE.MeshBasicMaterial({
          color: i % 3 === 0 ? 0xffffff : colorHex,
          transparent: true,
          opacity: 1,
        });
        const m = new THREE.Mesh(sparkGeo, mat);
        m.position.copy(pos);
        const speed = (heavy ? 5.5 : 3.2) + Math.random() * (heavy ? 8.5 : 4.5);
        const ang = Math.random() * Math.PI * 2;
        const elev = (Math.random() - 0.35) * Math.PI;
        const vel = new THREE.Vector3(
          Math.cos(ang) * Math.cos(elev) * speed,
          Math.sin(elev) * speed,
          Math.sin(ang) * Math.cos(elev) * speed * 0.45
        );
        fxGroup.add(m);
        const life = (heavy ? 0.65 : 0.34) + Math.random() * 0.28;
        sparksRef.current.push({ mesh: m, vel, life, maxLife: life });
      }

      const rMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
      });
      const rMesh = new THREE.Mesh(ringGeo, rMat);
      rMesh.position.copy(pos);
      fxGroup.add(rMesh);
      const rLife = heavy ? 0.55 : 0.28;
      ringsRef.current.push({ mesh: rMesh, life: rLife, maxLife: rLife });
    };

    const clock = new THREE.Clock();
    let frameId = 0;
    let disposed = false;
    let hudTimer = 0;
    let prevSpreadDist: number | null = null;
    let prevMidX: number | null = null;
    let prevMidY: number | null = null;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) frameId = window.setTimeout(poll, 5);
        else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 70);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const tick = (now = performance.now()) => {
      if (disposed) return;
      if (onDetectFrame) onDetectFrame(now);
      const dt = Math.min(0.05, Math.max(0.004, clock.getDelta()));
      const elapsed = clock.elapsedTime;
      const uA = unitsRef.current.A;
      const uB = unitsRef.current.B;

      // Exact same JARVIS 3D Draw two-hand pinch (2+2 fingers) to zoom IN/OUT & rotate X/Y the 3D arena!
      const hands = handsRef.current.filter((hf) => !hf.isDemo);
      if (!airCursorRef.current.hoveringUi && hands.length === 2 && phaseRef.current !== 'draw') {
        const lH = hands[0];
        const rH = hands[1];
        const wasZooming = prevSpreadDist !== null;
        const contactMax = wasZooming ? 0.25 : 0.165;
        if (
          lH.isPinching &&
          rH.isPinching &&
          lH.pinchDist < contactMax &&
          rH.pinchDist < contactMax
        ) {
          const lx = (lH.thumbTip.x + lH.indexTip.x) * 0.5;
          const ly = (lH.thumbTip.y + lH.indexTip.y) * 0.5;
          const rx = (rH.thumbTip.x + rH.indexTip.x) * 0.5;
          const ry = (rH.thumbTip.y + rH.indexTip.y) * 0.5;
          const spread = Math.hypot(lx - rx, ly - ry);
          const midX = (lx + rx) * 0.5;
          const midY = (ly + ry) * 0.5;
          if (prevSpreadDist !== null && prevMidX !== null && prevMidY !== null) {
            const s = THREE.MathUtils.clamp(
              arenaPivot.scale.x + (spread - prevSpreadDist) * 2.8,
              0.4,
              2.6
            );
            arenaPivot.scale.setScalar(s);
            arenaPivot.rotation.y += (midX - prevMidX) * 4.5;
            arenaPivot.rotation.x += (midY - prevMidY) * 3.4;
          }
          prevSpreadDist = spread;
          prevMidX = midX;
          prevMidY = midY;
        } else {
          prevSpreadDist = null;
          prevMidX = null;
          prevMidY = null;
        }
      } else {
        prevSpreadDist = null;
        prevMidX = null;
        prevMidY = null;
      }

      if (phaseRef.current === 'fighting' && uA && uB) {
        for (const [me, enemy] of [[uA, uB], [uB, uA]] as [ActiveUnitState, ActiveUnitState][]) {
          if (!me.alive || !enemy.alive) continue;

          const toEnemy = new THREE.Vector3().subVectors(enemy.pos, me.pos);
          const dist = Math.max(0.01, toEnemy.length());
          const dirN = toEnemy.clone().divideScalar(dist);

          me.strafeTimer -= dt;
          if (me.strafeTimer <= 0) {
            me.strafeTimer = 1.2 + Math.random() * 1.4;
            me.strafeSign *= -1;
          }

          let forward = 0;
          if (dist > 6.6) forward = 1;
          else if (dist < 4.2) forward = -0.8;

          const verticalStrafe = new THREE.Vector3(0, me.strafeSign * 0.85, Math.sin(elapsed * 2 + me.bobPhase) * 0.35);
          const moveVec = dirN.clone().multiplyScalar(forward * 0.9).add(verticalStrafe);
          moveVec.normalize().multiplyScalar(me.built.stats.speed * dt);
          me.pos.add(moveVec);

          me.pos.x = THREE.MathUtils.clamp(me.pos.x, -6.4, 6.4);
          me.pos.y = THREE.MathUtils.clamp(me.pos.y, -2.1, 2.4);
          me.pos.z = THREE.MathUtils.clamp(me.pos.z, -1.6, 1.4);

          me.recoil *= Math.exp(-11 * dt);
          const recoilOffset = me.side === 'A' ? -me.recoil * 0.38 : me.recoil * 0.38;

          me.built.root.position.set(
            me.pos.x + recoilOffset,
            me.pos.y + Math.sin(elapsed * 3.8 + me.bobPhase) * 0.14,
            me.pos.z
          );
          me.built.bodyPivot.rotation.y = Math.sin(elapsed * 2.1 + me.bobPhase) * 0.28;
          me.built.bodyPivot.rotation.z = me.strafeSign * 0.08;

          // Pulse ONLY the user's own drawn lines on shield block / hit (NO fake bubble cage!)
          if (me.shieldFlash > 0 || me.hitFlash > 0) {
            me.shieldFlash = Math.max(0, me.shieldFlash - dt * 3.5);
            me.hitFlash = Math.max(0, me.hitFlash - dt * 4.2);
            const boost = 1.05 + me.shieldFlash * 2.4 + me.hitFlash * 1.8;
            for (const m of me.built.pulseMaterials) {
              m.emissiveIntensity = boost;
            }
          }

          me.cooldown -= dt;
          if (me.cooldown <= 0) {
            me.cooldown = 1 / me.built.stats.fireRate;
            me.recoil = 1.0;

            // Fire strictly from the actual weapon tip / front point of the user's drawing!
            const origin = me.pos.clone().add(me.built.muzzleOffset);
            const aim = enemy.pos.clone().sub(origin).normalize();
            const projMat = new THREE.MeshBasicMaterial({
              color: me.side === 'A' ? 0xfbbf24 : 0x38bdf8,
            });
            const pMesh = new THREE.Mesh(projGeo, projMat);
            pMesh.position.copy(origin);
            pMesh.lookAt(origin.clone().add(aim));
            fxGroup.add(pMesh);

            projectilesRef.current.push({
              mesh: pMesh,
              side: me.side,
              vel: aim.multiplyScalar(me.built.stats.projectileSpeed),
              damage: me.built.stats.damage,
              life: 2.0,
            });

            if (me.built.hasWeapon) audioEngine.playCannon();
            else audioEngine.playLaser(me.side);
          }
        }

        // Projectiles & hits
        for (let i = projectilesRef.current.length - 1; i >= 0; i--) {
          const p = projectilesRef.current[i];
          p.life -= dt;
          p.mesh.position.addScaledVector(p.vel, dt);

          const target = p.side === 'A' ? uB : uA;
          const hit = target.alive && p.mesh.position.distanceTo(target.pos) < target.built.baseRadius * 0.92;
          if (hit || p.life <= 0) {
            if (hit) {
              const colorHex = p.side === 'A' ? 0xfbbf24 : 0x38bdf8;
              let dmg = p.damage;
              if (target.shield > 0) {
                const abs = Math.min(target.shield, dmg);
                target.shield -= abs;
                dmg -= abs;
                target.shieldFlash = 1.0;
              } else {
                target.hitFlash = 1.0;
              }
              target.hp = Math.max(0, target.hp - dmg);
              spawnBurst(p.mesh.position, colorHex, 12, false);
              shakeRef.current = Math.max(shakeRef.current, 0.14);
              audioEngine.playImpact(false);

              if (target.hp <= 0) {
                target.alive = false;
                spawnBurst(target.pos, target.side === 'A' ? 0xf59e0b : 0x38bdf8, 38, true);
                target.built.root.visible = false;
                shakeRef.current = 0.42;
                audioEngine.playImpact(true);
                audioEngine.playVictory();
                setWinner(p.side);
                setPhase('victory');
              }
            }
            fxGroup.remove(p.mesh);
            (p.mesh.material as THREE.Material).dispose();
            projectilesRef.current.splice(i, 1);
          }
        }
      }

      // Sparks
      for (let i = sparksRef.current.length - 1; i >= 0; i--) {
        const sp = sparksRef.current[i];
        sp.life -= dt;
        if (sp.life <= 0) {
          fxGroup.remove(sp.mesh);
          (sp.mesh.material as THREE.Material).dispose();
          sparksRef.current.splice(i, 1);
          continue;
        }
        sp.vel.y -= 8.0 * dt;
        sp.mesh.position.addScaledVector(sp.vel, dt);
        const s = Math.max(0.01, sp.life / sp.maxLife);
        sp.mesh.scale.setScalar(s);
        (sp.mesh.material as THREE.MeshBasicMaterial).opacity = s;
      }

      // Rings
      for (let i = ringsRef.current.length - 1; i >= 0; i--) {
        const r = ringsRef.current[i];
        r.life -= dt;
        if (r.life <= 0) {
          fxGroup.remove(r.mesh);
          (r.mesh.material as THREE.Material).dispose();
          ringsRef.current.splice(i, 1);
          continue;
        }
        const t = 1 - r.life / r.maxLife;
        r.mesh.scale.setScalar(1 + t * 5.6);
        (r.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.78;
      }

      if (shakeRef.current > 0.005) {
        camera.position.set(
          (Math.random() - 0.5) * shakeRef.current,
          0.25 + (Math.random() - 0.5) * shakeRef.current * 0.7,
          11.8
        );
        shakeRef.current *= Math.exp(-9 * dt);
      } else {
        camera.position.set(0, 0.25, 11.8);
      }

      renderer.render(scene, camera);

      hudTimer += dt;
      if (hudTimer >= 0.032) {
        hudTimer = 0;
        const list: ArenaHudUnit[] = [];
        for (const u of [uA, uB]) {
          if (!u) continue;
          _projVec.copy(u.pos);
          _projVec.y += u.built.baseRadius + 0.45;
          _projVec.applyMatrix4(arenaPivot.matrixWorld);
          _projVec.project(camera);
          list.push({
            side: u.side,
            label: u.side,
            hp: u.hp,
            maxHp: u.built.stats.maxHp,
            shield: u.shield,
            maxShield: u.built.stats.maxShield,
            screenX: (_projVec.x * 0.5 + 0.5) * window.innerWidth,
            screenY: (-_projVec.y * 0.5 + 0.5) * window.innerHeight,
            visible: u.alive && _projVec.z < 1,
          });
        }
        setHudUnits(list);
      }

      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    };

    const onResize = () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    };
    window.addEventListener('resize', onResize);

    if (!isSoftwareGl) renderer.compile(scene, camera);
    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', onResize);
      disposeObject3D(scene);
      sparkGeo.dispose();
      projGeo.dispose();
      ringGeo.dispose();
      renderer.dispose();
    };
  }, []);

  const activeAnalysis = drawSide === 'A' ? analysisA : analysisB;
  const statusText =
    activeAnalysis.valid
      ? activeAnalysis.traits.join(' · ')
      : activeAnalysis.reason === 'single_line'
      ? 'Draw full fighter'
      : activeAnalysis.reason === 'too_small'
      ? 'Too small'
      : '';

  return (
    <div className="fixed inset-0 z-10">
      {/* Pure transparent 3D combat overlay over real selfie video */}
      <div ref={threeMountRef} className="fixed inset-0 w-full h-full pointer-events-none" />

      {/* Exact freehand hand-drawing canvas over real selfie video */}
      <canvas ref={drawCanvasRef} className="fixed inset-0 w-full h-full pointer-events-none" />

      {/* Slim HP & Shield bars projected above the exact user-drawn fighters */}
      {hudUnits.map(
        (u) =>
          u.visible && (
            <div
              key={u.side}
              className="fixed z-20 pointer-events-none -translate-x-1/2 -translate-y-full flex flex-col items-center gap-1"
              style={{ left: u.screenX, top: u.screenY }}
            >
              <span
                className="text-[11px] font-mono font-semibold tracking-wider drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]"
                style={{ color: u.side === 'A' ? '#fbbf24' : '#38bdf8' }}
              >
                {u.label}
              </span>
              <div className="w-16 h-1.5 rounded-full bg-zinc-950/90 overflow-hidden border border-white/15">
                <div
                  className="h-full transition-all duration-100"
                  style={{
                    width: `${Math.max(0, (u.hp / u.maxHp) * 100)}%`,
                    backgroundColor: u.side === 'A' ? '#f59e0b' : '#38bdf8',
                  }}
                />
              </div>
              {u.shield > 0 && (
                <div className="w-12 h-0.5 rounded-full bg-zinc-950/80 overflow-hidden">
                  <div
                    className="h-full bg-white/80 transition-all duration-100"
                    style={{ width: `${Math.max(0, (u.shield / u.maxShield) * 100)}%` }}
                  />
                </div>
              )}
            </div>
          )
      )}

      {/* Tiny 1-line trait/validation readout just above raised bottom pill */}
      {phase === 'draw' && statusText && (
        <div className="fixed bottom-40 sm:bottom-24 left-1/2 -translate-x-1/2 z-30 pointer-events-none px-3 py-1 rounded-full studio-surface text-[11px] font-mono text-zinc-200 whitespace-nowrap">
          <span style={{ color: drawSide === 'A' ? '#fbbf24' : '#38bdf8' }}>{drawSide}</span>
          <span className="mx-1.5 text-zinc-500">·</span>
          <span className={activeAnalysis.valid ? 'text-amber-200' : 'text-rose-300'}>
            {statusText}
          </span>
        </div>
      )}

      {/* Raised Bottom Controls: Draw A · Draw B · FIGHT · Undo · Clear */}
      <div
        data-air-scroll="x"
        className="fixed bottom-24 sm:bottom-10 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 max-w-[96vw] overflow-x-auto"
      >
        {phase === 'draw' && (
          <>
            <div className="studio-surface rounded-full p-1 flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setDrawSide('A')}
                className={`px-3.5 py-1.5 rounded-full text-xs font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  drawSide === 'A'
                    ? 'bg-amber-500/28 text-amber-200 shadow-[inset_0_0_0_1px_rgba(251,191,36,0.65)]'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                A{analysisA.valid ? ' ✓' : ''}
              </button>
              <button
                type="button"
                onClick={() => setDrawSide('B')}
                className={`px-3.5 py-1.5 rounded-full text-xs font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  drawSide === 'B'
                    ? 'bg-sky-500/26 text-sky-200 shadow-[inset_0_0_0_1px_rgba(56,189,248,0.6)]'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                B{analysisB.valid ? ' ✓' : ''}
              </button>
            </div>

            <div className="studio-surface rounded-full p-1 flex items-center gap-0.5 shrink-0">
              {FIGHT_TOOLS.map((t) => {
                const Icon = t.icon;
                const active = fightTool === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    title={t.label}
                    onClick={() => setFightTool(t.id)}
                    className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                      active
                        ? drawSide === 'A'
                          ? 'bg-amber-500/24 text-amber-200'
                          : 'bg-sky-500/24 text-sky-200'
                        : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/5'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </button>
                );
              })}
            </div>

            <div className="studio-surface rounded-full p-1 flex items-center gap-1 shrink-0">
              <button
                type="button"
                title="Undo stroke"
                onClick={handleUndo}
                className="w-8 h-8 rounded-full flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/5 transition-colors cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Clear"
                onClick={handleClear}
                className="w-8 h-8 rounded-full flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/5 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              type="button"
              disabled={!canFight}
              onClick={handleFight}
              className={`h-10 px-6 rounded-full flex items-center gap-2 text-xs font-semibold tracking-wider transition-all whitespace-nowrap shrink-0 ${
                canFight
                  ? 'emerald-cta text-zinc-950 active:scale-95 cursor-pointer'
                  : 'studio-surface text-zinc-500 cursor-not-allowed opacity-55'
              }`}
            >
              <Swords className="w-4 h-4" />
              FIGHT
            </button>
          </>
        )}

        {phase === 'fighting' && (
          <button
            type="button"
            onClick={handleClear}
            className="studio-surface h-9 px-4 rounded-full flex items-center gap-1.5 text-xs text-zinc-200 hover:text-emerald-300 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Stop
          </button>
        )}

        {phase === 'victory' && winner && (
          <div className="studio-surface-emerald rounded-full p-1.5 pl-4 flex items-center gap-2.5">
            <span
              className="text-sm font-mono font-semibold tracking-wider whitespace-nowrap"
              style={{ color: winner === 'A' ? '#fbbf24' : '#38bdf8' }}
            >
              {winner} WINS
            </span>
            <button
              type="button"
              onClick={handleRematch}
              className="emerald-cta h-8 px-3.5 rounded-full flex items-center gap-1.5 text-xs font-semibold text-zinc-950 active:scale-95 cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Rematch
            </button>
            <button
              type="button"
              onClick={handleClear}
              className="h-8 px-3 rounded-full bg-white/8 hover:bg-white/14 text-xs text-zinc-200 transition-colors cursor-pointer whitespace-nowrap"
            >
              New
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
