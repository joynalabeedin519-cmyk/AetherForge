import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  Box,
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  Download,
  Layers,
  Minus,
  Move3d,
  PenTool,
  RotateCcw,
  Square,
  Trash2,
  Triangle,
  Undo2,
  Waves,
} from 'lucide-react';
import type { DrawShapeItem, DrawTool, HandFrame, ShaderMode } from '../types';
import {
  buildShapeGroup,
  detectSoftwareWebGL,
  disposeObject3D,
} from '../lib/drawBuilder';
import type { AirCursorState } from './HandOverlayCanvas';
import { audioEngine } from '../lib/audio';

interface JarvisDrawViewProps {
  handsRef: React.MutableRefObject<HandFrame[]>;
  airCursorRef: React.MutableRefObject<AirCursorState>;
  onDetectFrame?: (now: number) => void;
  resetSignal: number;
  cameraActive: boolean;
}

const TOOL_ITEMS: { id: DrawTool; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'ribbon', label: 'Freehand', icon: Waves },
  { id: 'line', label: 'Line', icon: Minus },
  { id: 'rect', label: 'Rect', icon: Square },
  { id: 'circle', label: 'Circle', icon: Circle },
  { id: 'triangle', label: 'Triangle', icon: Triangle },
  { id: 'box', label: 'Box', icon: Box },
  { id: 'tower', label: 'Tower', icon: Building2 },
];

const SHADER_ITEMS: { id: ShaderMode; label: string }[] = [
  { id: 'wire', label: 'Wire' },
  { id: 'solid', label: 'Solid' },
  { id: 'glass', label: 'Glass' },
];

const _plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const _raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _hit = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _negCamDir = new THREE.Vector3();
const _origin = new THREE.Vector3(0, 0, 0);

export const JarvisDrawView: React.FC<JarvisDrawViewProps> = ({
  handsRef,
  airCursorRef,
  onDetectFrame,
  resetSignal,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  // Start completely EMPTY — user draws freely with their own fingers right over their selfie camera!
  const shapesRef = useRef<DrawShapeItem[]>([]);
  const shapesGroupRef = useRef<THREE.Group | null>(null);
  const previewGroupRef = useRef<THREE.Group | null>(null);
  const dockScrollRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const isSoftwareGlRef = useRef<boolean>(false);

  const [tool, setTool] = useState<DrawTool>('ribbon');
  const [shaderMode, setShaderMode] = useState<ShaderMode>('wire');
  const [interaction, setInteraction] = useState<'draw' | 'orbit'>('draw');
  const [extrudeDepth, setExtrudeDepth] = useState<number>(0.6);
  const [shapeCount, setShapeCount] = useState<number>(0);
  const [optionsOpen, setOptionsOpen] = useState<boolean>(false);

  const toolRef = useRef(tool);
  const shaderRef = useRef(shaderMode);
  const interactionRef = useRef(interaction);
  const extrudeRef = useRef(extrudeDepth);

  useEffect(() => {
    toolRef.current = tool;
  }, [tool]);
  useEffect(() => {
    interactionRef.current = interaction;
    if (controlsRef.current) {
      controlsRef.current.enabled = interaction === 'orbit';
    }
  }, [interaction]);
  useEffect(() => {
    extrudeRef.current = extrudeDepth;
  }, [extrudeDepth]);

  const rebuildAllShapes = (mode: ShaderMode) => {
    const grp = shapesGroupRef.current;
    if (!grp) return;
    while (grp.children.length > 0) {
      const child = grp.children[0];
      grp.remove(child);
      disposeObject3D(child);
    }
    for (const item of shapesRef.current) {
      grp.add(buildShapeGroup(item, mode, isSoftwareGlRef.current));
    }
    setShapeCount(shapesRef.current.length);
  };

  useEffect(() => {
    shaderRef.current = shaderMode;
    rebuildAllShapes(shaderMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shaderMode]);

  useEffect(() => {
    if (resetSignal > 0) {
      shapesRef.current = [];
      rebuildAllShapes(shaderRef.current);
      resetCameraView();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetSignal]);

  const resetCameraView = () => {
    if (cameraRef.current && controlsRef.current) {
      cameraRef.current.position.set(0, 0.2, 8.2);
      controlsRef.current.target.set(0, 0, 0);
      controlsRef.current.update();
    }
    if (shapesGroupRef.current) {
      shapesGroupRef.current.rotation.set(0, 0, 0);
      shapesGroupRef.current.position.set(0, 0, 0);
      shapesGroupRef.current.scale.setScalar(1);
    }
  };

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const isSoftwareGl = detectSoftwareWebGL();
    isSoftwareGlRef.current = isSoftwareGl;

    const scene = new THREE.Scene();
    // Transparent scene so live selfie camera video shines straight through!
    scene.background = null;
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.1, 120);
    camera.position.set(0, 0.2, 8.2);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      alpha: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, window.innerWidth < 900 ? 1.3 : 1.75)
    );
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setClearColor(0x000000, 0);
    rendererRef.current = renderer;

    mount.innerHTML = '';
    mount.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => e.preventDefault();
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const hemi = new THREE.HemisphereLight(0xd1fae5, 0x09090b, 1.0);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 1.9);
    key.position.set(6, 10, 8);
    scene.add(key);

    const rim = new THREE.DirectionalLight(0x10b981, 1.8);
    rim.position.set(-7, 5, -6);
    scene.add(rim);

    // Container for user-drawn 3D shapes & live stroke previews
    const shapesGroup = new THREE.Group();
    shapesGroupRef.current = shapesGroup;
    scene.add(shapesGroup);

    const previewGroup = new THREE.Group();
    previewGroupRef.current = previewGroup;
    scene.add(previewGroup);

    rebuildAllShapes(shaderRef.current);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.target.set(0, 0, 0);
    controls.minDistance = 2.6;
    controls.maxDistance = 24;
    controls.enabled = interactionRef.current === 'orbit';
    controls.update();
    controlsRef.current = controls;

    // Multi-finger live drafts keyed by hand+finger id
    const pointerDrafts = new Map<string, DrawShapeItem>();
    const handDrafts = new Map<string, DrawShapeItem>();
    let prevSpreadDist: number | null = null;
    let prevMidX: number | null = null;
    let prevMidY: number | null = null;

    const projectScreenToWorkPlane = (nx: number, ny: number, zDepth: number, out: THREE.Vector3) => {
      camera.getWorldDirection(_camDir);
      _negCamDir.copy(_camDir).negate();
      _plane.setFromNormalAndCoplanarPoint(_negCamDir, _origin);
      _ndc.set(nx * 2 - 1, -(ny * 2 - 1));
      _raycaster.setFromCamera(_ndc, camera);
      const ok = _raycaster.ray.intersectPlane(_plane, out);
      if (!ok) {
        out.set((nx - 0.5) * 8, (0.5 - ny) * 5, 0);
      }
      // Subtle Z-depth relief from landmark Z or finger spread
      out.addScaledVector(_camDir, zDepth);
      out.x = THREE.MathUtils.clamp(out.x, -8, 8);
      out.y = THREE.MathUtils.clamp(out.y, -5.5, 5.5);
      out.z = THREE.MathUtils.clamp(out.z, -5.5, 5.5);
    };

    // Ultra-fast lightweight preview line in crisp Electric Cyan (distinct from emerald hands!)
    const previewMat = new THREE.LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.96,
    });
    const refreshPreviews = () => {
      while (previewGroup.children.length > 0) {
        const c = previewGroup.children[0];
        previewGroup.remove(c);
        if ((c as THREE.Line).geometry) (c as THREE.Line).geometry.dispose();
      }
      const addFastPreview = (d: DrawShapeItem) => {
        if (d.points.length < 2) return;
        const p0 = d.points[0];
        const p1 = d.points[d.points.length - 1];
        let pts: THREE.Vector3[];

        if (d.tool === 'ribbon' || d.tool === 'line') {
          pts =
            d.tool === 'line'
              ? [new THREE.Vector3(p0.x, p0.y, p0.z), new THREE.Vector3(p1.x, p1.y, p1.z)]
              : d.points.map((p) => new THREE.Vector3(p.x, p.y, p.z));
        } else if (d.tool === 'circle') {
          const cx = (p0.x + p1.x) * 0.5;
          const cy = (p0.y + p1.y) * 0.5;
          const r = Math.max(0.08, Math.hypot(p1.x - p0.x, p1.y - p0.y) * 0.5);
          pts = [];
          for (let i = 0; i <= 32; i++) {
            const ang = (i / 32) * Math.PI * 2;
            pts.push(new THREE.Vector3(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, p0.z));
          }
        } else if (d.tool === 'triangle') {
          const minX = Math.min(p0.x, p1.x);
          const maxX = Math.max(p0.x, p1.x);
          const minY = Math.min(p0.y, p1.y);
          const maxY = Math.max(p0.y, p1.y);
          const midX = (minX + maxX) * 0.5;
          pts = [
            new THREE.Vector3(midX, maxY, p0.z),
            new THREE.Vector3(minX, minY, p0.z),
            new THREE.Vector3(maxX, minY, p0.z),
            new THREE.Vector3(midX, maxY, p0.z),
          ];
        } else {
          const minX = Math.min(p0.x, p1.x);
          const maxX = Math.max(p0.x, p1.x);
          const minY = Math.min(p0.y, p1.y);
          const maxY = Math.max(p0.y, p1.y);
          pts = [
            new THREE.Vector3(minX, minY, p0.z),
            new THREE.Vector3(maxX, minY, p0.z),
            new THREE.Vector3(maxX, maxY, p0.z),
            new THREE.Vector3(minX, maxY, p0.z),
            new THREE.Vector3(minX, minY, p0.z),
          ];
        }

        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        previewGroup.add(new THREE.Line(geo, previewMat));
      };
      for (const d of pointerDrafts.values()) addFastPreview(d);
      for (const d of handDrafts.values()) addFastPreview(d);
    };

    const commitDraftMap = (map: Map<string, DrawShapeItem>) => {
      let added = false;
      for (const d of map.values()) {
        if (d.points.length >= 2) {
          // Convert world points into shapesGroup local space so rotation stays intuitive
          const inv = new THREE.Matrix4().copy(shapesGroup.matrixWorld).invert();
          const localPts = d.points.map((p) => {
            const v = new THREE.Vector3(p.x, p.y, p.z).applyMatrix4(inv);
            return { x: v.x, y: v.y, z: v.z };
          });
          const item: DrawShapeItem = { ...d, points: localPts };
          shapesRef.current = [...shapesRef.current, item];
          shapesGroup.add(buildShapeGroup(item, shaderRef.current, isSoftwareGl));
          added = true;
        }
      }
      map.clear();
      if (added) {
        setShapeCount(shapesRef.current.length);
        audioEngine.playDrawBlip(0.75, true);
      }
      refreshPreviews();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || interactionRef.current !== 'draw') return;
      audioEngine.unlock();
      const nx = e.clientX / window.innerWidth;
      const ny = e.clientY / window.innerHeight;
      projectScreenToWorkPlane(nx, ny, 0, _hit);
      pointerDrafts.set('p-0', {
        id: `shape-${Date.now()}-0`,
        tool: toolRef.current,
        points: [{ x: _hit.x, y: _hit.y, z: _hit.z }],
        extrude: extrudeRef.current,
      });
      audioEngine.playDrawBlip(0.35, false);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (pointerDrafts.size === 0) return;
      const nx = e.clientX / window.innerWidth;
      const ny = e.clientY / window.innerHeight;
      const count = pointerDrafts.size;
      let i = 0;
      for (const draft of pointerDrafts.values()) {
        const offset = (i - (count - 1) * 0.5) * 0.028;
        projectScreenToWorkPlane(nx + offset, ny - offset * 0.45, i * 0.08, _hit);
        if (draft.tool === 'ribbon') {
          const last = draft.points[draft.points.length - 1];
          if (!last || Math.hypot(_hit.x - last.x, _hit.y - last.y, _hit.z - last.z) > 0.09) {
            draft.points.push({ x: _hit.x, y: _hit.y, z: _hit.z });
          }
        } else {
          draft.points = [draft.points[0], { x: _hit.x, y: _hit.y, z: _hit.z }];
        }
        i++;
      }
      refreshPreviews();
    };

    const onPointerUp = () => {
      if (pointerDrafts.size > 0) commitDraftMap(pointerDrafts);
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);

    const onResize = () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    };
    window.addEventListener('resize', onResize);

    let frameId = 0;
    let disposed = false;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 70);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const tick = (now = performance.now()) => {
      if (disposed) return;
      if (onDetectFrame) onDetectFrame(now);

      const hands = handsRef.current.filter((h) => !h.isDemo);
      const hoveringUi = airCursorRef.current.hoveringUi;

      const isPinchActive = (h: HandFrame, holding: boolean) =>
        h.isPinching && h.landmarks.length >= 21 && h.pinchDist < (holding ? 0.25 : 0.165);

      const wasZooming = prevSpreadDist !== null;
      const bothHandsPinching =
        !hoveringUi &&
        hands.length === 2 &&
        isPinchActive(hands[0], wasZooming) &&
        isPinchActive(hands[1], wasZooming);

      if (bothHandsPinching) {
        // TWO HANDS PINCHING (2+2 fingers truly touching): zoom IN / OUT & rotate X/Y smoothly!
        if (handDrafts.size > 0) commitDraftMap(handDrafts);
        const lH = hands[0];
        const rH = hands[1];
        const lx = (lH.thumbTip.x + lH.indexTip.x) * 0.5;
        const ly = (lH.thumbTip.y + lH.indexTip.y) * 0.5;
        const rx = (rH.thumbTip.x + rH.indexTip.x) * 0.5;
        const ry = (rH.thumbTip.y + rH.indexTip.y) * 0.5;
        const spread = Math.hypot(lx - rx, ly - ry);
        const midX = (lx + rx) * 0.5;
        const midY = (ly + ry) * 0.5;

        if (prevSpreadDist !== null && prevMidX !== null && prevMidY !== null) {
          const scaleDelta = (spread - prevSpreadDist) * 2.8;
          const s = THREE.MathUtils.clamp(shapesGroup.scale.x + scaleDelta, 0.3, 3.6);
          shapesGroup.scale.setScalar(s);
          shapesGroup.rotation.y += (midX - prevMidX) * 4.6;
          shapesGroup.rotation.x += (midY - prevMidY) * 3.4;
        }
        prevSpreadDist = spread;
        prevMidX = midX;
        prevMidY = midY;
      } else {
        prevSpreadDist = null;
        prevMidX = null;
        prevMidY = null;

        // ONE HAND PINCHING (2 fingers TRULY touching — zero gap!): DRAW freely at the pinch point!
        const pinchingHand =
          !hoveringUi && interactionRef.current === 'draw'
            ? hands.find((h) => isPinchActive(h, handDrafts.has(`pinch-${h.handedness}`))) || null
            : null;

        if (pinchingHand) {
          const px = (pinchingHand.thumbTip.x + pinchingHand.indexTip.x) * 0.5;
          const py = (pinchingHand.thumbTip.y + pinchingHand.indexTip.y) * 0.5;
          const pz = -(pinchingHand.landmarks[8]?.z || 0) * 3.8;
          projectScreenToWorkPlane(px, py, pz, _hit);

          const keyId = `pinch-${pinchingHand.handedness}`;
          // Commit if user switched hands abruptly
          if (handDrafts.size > 0 && !handDrafts.has(keyId)) {
            commitDraftMap(handDrafts);
          }

          const existing = handDrafts.get(keyId);
          let dirty = false;
          if (!existing) {
            handDrafts.set(keyId, {
              id: `hshape-${Date.now()}`,
              tool: toolRef.current,
              points: [{ x: _hit.x, y: _hit.y, z: _hit.z }],
              extrude: extrudeRef.current,
            });
            audioEngine.playDrawBlip(0.45, false);
            dirty = true;
          } else if (existing.tool === 'ribbon') {
            const last = existing.points[existing.points.length - 1];
            if (!last || Math.hypot(_hit.x - last.x, _hit.y - last.y, _hit.z - last.z) > 0.085) {
              existing.points.push({ x: _hit.x, y: _hit.y, z: _hit.z });
              dirty = true;
            }
          } else {
            existing.points = [existing.points[0], { x: _hit.x, y: _hit.y, z: _hit.z }];
            dirty = true;
          }
          if (dirty) refreshPreviews();
        } else if (handDrafts.size > 0) {
          commitDraftMap(handDrafts);
        }
      }

      if (controls.enabled) controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    };

    if (!isSoftwareGl) renderer.compile(scene, camera);
    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('resize', onResize);
      controls.dispose();
      previewMat.dispose();
      disposeObject3D(scene);
      renderer.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleExtrude = () => {
    audioEngine.unlock();
    const nextDepth = extrudeDepth >= 2.4 ? 0.5 : Number((extrudeDepth + 0.45).toFixed(2));
    setExtrudeDepth(nextDepth);
    if (shapesRef.current.length > 0) {
      const updated = [...shapesRef.current];
      const last = updated[updated.length - 1];
      updated[updated.length - 1] = { ...last, extrude: nextDepth };
      shapesRef.current = updated;
      rebuildAllShapes(shaderMode);
      audioEngine.playDrawBlip(0.8, true);
    }
  };

  const handleUndo = () => {
    if (shapesRef.current.length === 0) return;
    shapesRef.current = shapesRef.current.slice(0, -1);
    rebuildAllShapes(shaderMode);
  };

  const handleClear = () => {
    shapesRef.current = [];
    rebuildAllShapes(shaderMode);
  };

  const handleExport = () => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    if (!renderer || !scene || !camera) return;
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `aetherforge-3d-${Date.now()}.png`;
    a.click();
  };

  return (
    <div className="fixed inset-0 z-10">
      <div
        ref={mountRef}
        className={`w-full h-full ${interaction === 'draw' ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'}`}
      />

      {/* Scrollable Vertical Options Drawer (open with finger, scroll up/down with hand or touch!) */}
      {optionsOpen && (
        <div
          data-air-scroll="y"
          className="fixed bottom-40 sm:bottom-24 left-1/2 -translate-x-1/2 z-30 w-[86vw] max-w-[300px] max-h-[38vh] overflow-y-auto studio-surface rounded-3xl p-3 flex flex-col gap-3 scroll-smooth"
        >
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setInteraction('draw')}
              className={`h-10 rounded-2xl flex items-center justify-center gap-2 text-xs font-medium cursor-pointer transition-colors ${
                interaction === 'draw' ? 'bg-emerald-500/24 text-emerald-300' : 'bg-white/5 text-zinc-300'
              }`}
            >
              <PenTool className="w-4 h-4" /> Draw
            </button>
            <button
              type="button"
              onClick={() => setInteraction('orbit')}
              className={`h-10 rounded-2xl flex items-center justify-center gap-2 text-xs font-medium cursor-pointer transition-colors ${
                interaction === 'orbit' ? 'bg-emerald-500/24 text-emerald-300' : 'bg-white/5 text-zinc-300'
              }`}
            >
              <Move3d className="w-4 h-4" /> Orbit
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {TOOL_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = tool === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    audioEngine.unlock();
                    setTool(item.id);
                    setInteraction('draw');
                  }}
                  className={`h-10 rounded-2xl flex items-center justify-center gap-2 text-xs font-medium cursor-pointer transition-colors ${
                    active ? 'bg-emerald-500/24 text-emerald-300' : 'bg-white/5 text-zinc-300'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {SHADER_ITEMS.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setShaderMode(s.id)}
                className={`h-9 rounded-2xl text-xs font-medium cursor-pointer transition-colors ${
                  shaderMode === s.id ? 'bg-emerald-500/24 text-emerald-300' : 'bg-white/5 text-zinc-300'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={handleExtrude}
              className="h-9 rounded-2xl bg-white/5 text-zinc-200 flex items-center justify-center gap-1.5 text-xs cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5 text-emerald-300" />
              Depth {extrudeDepth.toFixed(1)}
            </button>
            <button
              type="button"
              onClick={resetCameraView}
              className="h-9 rounded-2xl bg-white/5 text-zinc-200 flex items-center justify-center gap-1.5 text-xs cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset View
            </button>
            <button
              type="button"
              disabled={shapeCount === 0}
              onClick={handleUndo}
              className="h-9 rounded-2xl bg-white/5 text-zinc-200 disabled:opacity-35 flex items-center justify-center gap-1.5 text-xs cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" />
              Undo
            </button>
            <button
              type="button"
              disabled={shapeCount === 0}
              onClick={handleClear}
              className="h-9 rounded-2xl bg-white/5 text-zinc-200 disabled:opacity-35 flex items-center justify-center gap-1.5 text-xs cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear
            </button>
          </div>

          <button
            type="button"
            onClick={handleExport}
            className="h-10 rounded-2xl bg-emerald-500/20 text-emerald-200 flex items-center justify-center gap-2 text-xs font-medium cursor-pointer"
          >
            <Download className="w-4 h-4" />
            Export PNG
          </button>
        </div>
      )}

      {/* Raised Bottom Scrollable Icon Dock with hand-clickable scroll arrows & finger air-scroll */}
      <div className="fixed bottom-24 sm:bottom-10 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 max-w-[96vw]">
        <button
          type="button"
          title="Scroll options left"
          onClick={() => dockScrollRef.current?.scrollBy({ left: -120, behavior: 'smooth' })}
          className="studio-surface w-8 h-9 rounded-full flex items-center justify-center text-zinc-300 hover:text-emerald-300 shrink-0 cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        <div
          ref={dockScrollRef}
          data-air-scroll="x"
          className="flex items-center gap-2 flex-nowrap overflow-x-auto max-w-[66vw] sm:max-w-[78vw] px-1 py-0.5 scroll-smooth"
        >
          {/* Draw / Orbit toggle */}
          <div className="studio-surface rounded-full p-1 flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              title="Draw (pinch 2 fingers on one hand)"
              onClick={() => setInteraction('draw')}
              className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                interaction === 'draw' ? 'bg-emerald-500/24 text-emerald-300' : 'text-zinc-300 hover:text-white'
              }`}
            >
              <PenTool className="w-4 h-4" />
            </button>
            <button
              type="button"
              title="Orbit / View 3D"
              onClick={() => setInteraction('orbit')}
              className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                interaction === 'orbit' ? 'bg-emerald-500/24 text-emerald-300' : 'text-zinc-300 hover:text-white'
              }`}
            >
              <Move3d className="w-4 h-4" />
            </button>
          </div>

          {/* Shape Primitives */}
          <div className="studio-surface rounded-full p-1 flex items-center gap-0.5 shrink-0">
            {TOOL_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = tool === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => {
                    audioEngine.unlock();
                    setTool(item.id);
                    setInteraction('draw');
                  }}
                  className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                    active
                      ? 'bg-emerald-500/22 text-emerald-300'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/5'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </button>
              );
            })}
            <button
              type="button"
              title={`Extrude (${extrudeDepth.toFixed(1)})`}
              onClick={handleExtrude}
              className="w-9 h-9 rounded-full flex items-center justify-center text-zinc-400 hover:text-emerald-300 hover:bg-white/5 transition-colors cursor-pointer"
            >
              <Layers className="w-4 h-4" />
            </button>
          </div>

          {/* Shader Toggle */}
          <div className="studio-surface rounded-full p-1 flex items-center gap-0.5 shrink-0">
            {SHADER_ITEMS.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setShaderMode(s.id)}
                className={`px-3 py-1.5 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  shaderMode === s.id ? 'bg-emerald-500/22 text-emerald-300' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          {/* Undo / Clear / Reset / Export */}
          <div className="studio-surface rounded-full p-1 flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              title="Undo"
              disabled={shapeCount === 0}
              onClick={handleUndo}
              className="w-9 h-9 rounded-full flex items-center justify-center text-zinc-400 hover:text-zinc-100 disabled:opacity-35 hover:bg-white/5 transition-colors cursor-pointer"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              title="Clear"
              disabled={shapeCount === 0}
              onClick={handleClear}
              className="w-9 h-9 rounded-full flex items-center justify-center text-zinc-400 hover:text-zinc-100 disabled:opacity-35 hover:bg-white/5 transition-colors cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              title="Reset view"
              onClick={resetCameraView}
              className="w-9 h-9 rounded-full flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/5 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              type="button"
              title="Export PNG"
              onClick={handleExport}
              className="w-9 h-9 rounded-full flex items-center justify-center text-zinc-400 hover:text-emerald-300 hover:bg-white/5 transition-colors cursor-pointer"
            >
              <Download className="w-4 h-4" />
            </button>
          </div>
        </div>

        <button
          type="button"
          title="Scroll options right"
          onClick={() => dockScrollRef.current?.scrollBy({ left: 120, behavior: 'smooth' })}
          className="studio-surface w-8 h-9 rounded-full flex items-center justify-center text-zinc-300 hover:text-emerald-300 shrink-0 cursor-pointer"
        >
          <ChevronRight className="w-4 h-4" />
        </button>

        <button
          type="button"
          title={optionsOpen ? 'Close options list' : 'Open scrollable options'}
          onClick={() => setOptionsOpen((v) => !v)}
          className={`studio-surface w-9 h-9 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
            optionsOpen ? 'text-emerald-300 bg-emerald-500/20' : 'text-zinc-300 hover:text-emerald-300'
          }`}
        >
          {optionsOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
        </button>
      </div>
    </div>
  );
};
