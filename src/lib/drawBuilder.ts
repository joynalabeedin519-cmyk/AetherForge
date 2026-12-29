import * as THREE from 'three';
import type { DrawShapeItem, ShaderMode } from '../types';

export function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export function createStudioMaterialSet(mode: ShaderMode, isSoftwareGl: boolean) {
  if (mode === 'wire') {
    return {
      primary: new THREE.MeshBasicMaterial({
        color: 0x0ea5e9,
        wireframe: true,
        transparent: true,
        opacity: 0.36,
      }),
      solidFill: new THREE.MeshStandardMaterial({
        color: 0x082f49,
        emissive: 0x0284c7,
        emissiveIntensity: 0.26,
        roughness: 0.4,
        metalness: 0.3,
        transparent: true,
        opacity: 0.24,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      edge: new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.94,
      }),
      accent: new THREE.MeshBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.88,
      }),
    };
  }

  if (mode === 'solid') {
    return {
      primary: new THREE.MeshStandardMaterial({
        color: 0x13202e,
        roughness: 0.32,
        metalness: 0.78,
        emissive: 0x0c4a6e,
        emissiveIntensity: 0.22,
      }),
      solidFill: new THREE.MeshStandardMaterial({
        color: 0x0c1722,
        roughness: 0.52,
        metalness: 0.58,
      }),
      edge: new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.65,
      }),
      accent: new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0ea5e9,
        emissiveIntensity: 0.92,
        roughness: 0.2,
        metalness: 0.4,
      }),
    };
  }

  // glass holographic cyan shader mode
  return {
    primary: new THREE.MeshPhysicalMaterial({
      color: 0x06b6d4,
      roughness: 0.08,
      metalness: 0.1,
      transmission: isSoftwareGl ? 0 : 0.78,
      transparent: true,
      opacity: isSoftwareGl ? 0.46 : 0.9,
      ior: 1.52,
      thickness: 0.8,
      attenuationColor: new THREE.Color(0x0369a1),
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
      emissive: 0x0284c7,
      emissiveIntensity: 0.3,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    solidFill: new THREE.MeshPhysicalMaterial({
      color: 0x38bdf8,
      roughness: 0.14,
      metalness: 0.15,
      transparent: true,
      opacity: 0.18,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    edge: new THREE.LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.9,
    }),
    accent: new THREE.MeshBasicMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.82,
    }),
  };
}

export function disposeObject3D(obj: THREE.Object3D) {
  obj.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.LineSegments) {
      child.geometry?.dispose();
      const mat = child.material;
      if (Array.isArray(mat)) {
        mat.forEach((m) => m.dispose());
      } else if (mat) {
        mat.dispose();
      }
    }
  });
}

function addWithEdges(
  group: THREE.Group,
  geom: THREE.BufferGeometry,
  mats: ReturnType<typeof createStudioMaterialSet>,
  edgeThreshold = 20,
  useSolid = false
) {
  const mesh = new THREE.Mesh(geom, useSolid ? mats.solidFill : mats.primary);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);

  const edgeGeom = new THREE.EdgesGeometry(geom, edgeThreshold);
  const lines = new THREE.LineSegments(edgeGeom, mats.edge);
  group.add(lines);
  return mesh;
}

export function buildShapeGroup(
  item: DrawShapeItem,
  shaderMode: ShaderMode,
  isSoftwareGl: boolean
): THREE.Group {
  const group = new THREE.Group();
  group.name = item.id;
  const mats = createStudioMaterialSet(shaderMode, isSoftwareGl);

  if (item.tool === 'ribbon') {
    if (item.points.length < 2) return group;
    const vectors = item.points.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    // Pure single smooth glowing line (NO boxes, NO wireframe triangle clutter!)
    const curve = new THREE.CatmullRomCurve3(vectors);
    const tubularSegments = Math.min(200, Math.max(16, vectors.length * 4));
    const corePoints = curve.getPoints(tubularSegments);

    const tubeRadius = shaderMode === 'wire' ? 0.022 : Math.max(0.032, Math.min(0.14, 0.032 + item.extrude * 0.03));
    const tubeGeom = new THREE.TubeGeometry(curve, tubularSegments, tubeRadius, 8, false);
    const lineMat =
      shaderMode === 'glass'
        ? mats.primary
        : shaderMode === 'solid'
        ? mats.accent
        : new THREE.MeshBasicMaterial({
            color: 0x38bdf8,
            transparent: true,
            opacity: 0.94,
          });
    const mesh = new THREE.Mesh(tubeGeom, lineMat);
    group.add(mesh);

    // Subtle crisp ice-cyan core laser line
    const lineGeom = new THREE.BufferGeometry().setFromPoints(corePoints);
    const coreLine = new THREE.Line(
      lineGeom,
      new THREE.LineBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.98 })
    );
    group.add(coreLine);
    return group;
  }

  const p0 = item.points[0] ?? { x: -1, y: 0, z: -1 };
  const p1 = item.points[item.points.length - 1] ?? { x: 1, y: 0, z: 1 };
  const minX = Math.min(p0.x, p1.x);
  const maxX = Math.max(p0.x, p1.x);
  const minY = Math.min(p0.y, p1.y);
  const maxY = Math.max(p0.y, p1.y);
  const width = Math.max(0.45, maxX - minX);
  const height = Math.max(0.45, maxY - minY);
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const depth = Math.max(0.18, item.extrude);

  if (item.tool === 'line') {
    const start = new THREE.Vector3(p0.x, p0.y, p0.z);
    const end = new THREE.Vector3(p1.x, p1.y, p1.z);
    if (start.distanceTo(end) < 0.04) return group;
    const curve = new THREE.LineCurve3(start, end);
    const tubeRadius = shaderMode === 'wire' ? 0.024 : Math.max(0.032, Math.min(0.14, 0.032 + item.extrude * 0.03));
    const tubeGeom = new THREE.TubeGeometry(curve, 1, tubeRadius, 8, false);
    const lineMat =
      shaderMode === 'glass'
        ? mats.primary
        : shaderMode === 'solid'
        ? mats.accent
        : new THREE.MeshBasicMaterial({
            color: 0x38bdf8,
            transparent: true,
            opacity: 0.94,
          });
    group.add(new THREE.Mesh(tubeGeom, lineMat));
    const coreGeom = new THREE.BufferGeometry().setFromPoints([start, end]);
    group.add(
      new THREE.Line(
        coreGeom,
        new THREE.LineBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.98 })
      )
    );
    return group;
  }

  if (item.tool === 'circle') {
    const radius = Math.max(0.28, Math.hypot(p1.x - p0.x, p1.y - p0.y) * 0.5);
    const midX = (p0.x + p1.x) * 0.5;
    const midY = (p0.y + p1.y) * 0.5;
    const shape = new THREE.Shape();
    shape.absarc(0, 0, radius, 0, Math.PI * 2, false);
    const extrudeGeom = new THREE.ExtrudeGeometry(shape, {
      depth,
      curveSegments: 32,
      bevelEnabled: true,
      bevelThickness: Math.min(0.06, depth * 0.14),
      bevelSize: 0.035,
      bevelSegments: 2,
    });
    extrudeGeom.translate(0, 0, -depth * 0.5);
    const mesh = addWithEdges(group, extrudeGeom, mats, 18);
    mesh.position.set(midX, midY, p0.z);
    group.children.forEach((c) => {
      if (c instanceof THREE.LineSegments) c.position.set(midX, midY, p0.z);
    });
    return group;
  }

  if (item.tool === 'triangle') {
    const shape = new THREE.Shape();
    shape.moveTo(0, height * 0.5);
    shape.lineTo(-width * 0.5, -height * 0.5);
    shape.lineTo(width * 0.5, -height * 0.5);
    shape.closePath();

    const extrudeGeom = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: true,
      bevelThickness: Math.min(0.06, depth * 0.14),
      bevelSize: 0.04,
      bevelSegments: 2,
    });
    extrudeGeom.translate(0, 0, -depth * 0.5);
    const mesh = addWithEdges(group, extrudeGeom, mats, 18);
    mesh.position.set(cx, cy, p0.z);
    group.children.forEach((c) => {
      if (c instanceof THREE.LineSegments) c.position.set(cx, cy, p0.z);
    });
    return group;
  }

  if (item.tool === 'rect') {
    const shape = new THREE.Shape();
    shape.moveTo(-width * 0.5, -height * 0.5);
    shape.lineTo(width * 0.5, -height * 0.5);
    shape.lineTo(width * 0.5, height * 0.5);
    shape.lineTo(-width * 0.5, height * 0.5);
    shape.closePath();

    const extrudeGeom = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: true,
      bevelThickness: Math.min(0.06, depth * 0.14),
      bevelSize: 0.04,
      bevelSegments: 2,
    });
    extrudeGeom.translate(0, 0, -depth * 0.5);
    const mesh = addWithEdges(group, extrudeGeom, mats, 18);
    mesh.position.set(cx, cy, p0.z);
    group.children.forEach((c) => {
      if (c instanceof THREE.LineSegments) c.position.set(cx, cy, p0.z);
    });
    return group;
  }

  if (item.tool === 'box') {
    const boxHeight = Math.max(0.55, Math.min(3.8, depth * 1.15 + height * 0.25));
    const geom = new THREE.BoxGeometry(width, boxHeight, Math.max(width * 0.72, height * 0.72));
    geom.translate(cx, Math.max(0, cy - height * 0.5) + boxHeight * 0.5, p0.z);
    addWithEdges(group, geom, mats, 15);

    // Subtle corner nodes
    const nodeGeom = new THREE.BoxGeometry(0.08, 0.08, 0.08);
    const hw = width * 0.5;
    const hd = Math.max(width * 0.72, height * 0.72) * 0.5;
    const baseY = Math.max(0, cy - height * 0.5);
    const corners = [
      [cx - hw, baseY, p0.z - hd],
      [cx + hw, baseY, p0.z - hd],
      [cx - hw, baseY, p0.z + hd],
      [cx + hw, baseY, p0.z + hd],
      [cx - hw, baseY + boxHeight, p0.z - hd],
      [cx + hw, baseY + boxHeight, p0.z - hd],
      [cx - hw, baseY + boxHeight, p0.z + hd],
      [cx + hw, baseY + boxHeight, p0.z + hd],
    ];
    for (const [nx, ny, nz] of corners) {
      const m = new THREE.Mesh(nodeGeom, mats.accent);
      m.position.set(nx, ny, nz);
      group.add(m);
    }
    return group;
  }

  // 'tower': Architectural extruded multi-floor building with floor slabs, window grid, and spire
  const baseW = Math.max(0.95, width);
  const baseD = Math.max(0.95, width * 0.86);
  const totalH = Math.max(2.2, Math.min(6.4, height * 1.65 + depth * 1.4));
  const floorCount = Math.max(4, Math.min(12, Math.round(totalH / 0.45)));
  const floorH = totalH / floorCount;
  const bz = p0.z;

  // Ground plinth
  const plinthGeom = new THREE.BoxGeometry(baseW * 1.18, 0.16, baseD * 1.18);
  plinthGeom.translate(cx, 0.08, bz);
  addWithEdges(group, plinthGeom, mats, 18, true);

  // Main core shaft
  const coreGeom = new THREE.BoxGeometry(baseW, totalH, baseD);
  coreGeom.translate(cx, 0.16 + totalH * 0.5, bz);
  addWithEdges(group, coreGeom, mats, 25);

  // Architectural floor plates (wireframe horizontal ribbons)
  const slabLinePts: THREE.Vector3[] = [];
  const hw = baseW * 0.506;
  const hd = baseD * 0.506;
  for (let f = 1; f < floorCount; f++) {
    const y = 0.16 + f * floorH;
    slabLinePts.push(
      new THREE.Vector3(cx - hw, y, bz - hd),
      new THREE.Vector3(cx + hw, y, bz - hd),
      new THREE.Vector3(cx + hw, y, bz - hd),
      new THREE.Vector3(cx + hw, y, bz + hd),
      new THREE.Vector3(cx + hw, y, bz + hd),
      new THREE.Vector3(cx - hw, y, bz + hd),
      new THREE.Vector3(cx - hw, y, bz + hd),
      new THREE.Vector3(cx - hw, y, bz - hd)
    );
  }
  // Vertical window mullions
  const mullions = 3;
  for (let m = 1; m <= mullions; m++) {
    const t = -0.5 + m / (mullions + 1);
    const mx = cx + t * baseW;
    const mz = bz + t * baseD;
    slabLinePts.push(
      new THREE.Vector3(mx, 0.16, bz - hd), new THREE.Vector3(mx, 0.16 + totalH, bz - hd),
      new THREE.Vector3(mx, 0.16, bz + hd), new THREE.Vector3(mx, 0.16 + totalH, bz + hd),
      new THREE.Vector3(cx - hw, 0.16, mz), new THREE.Vector3(cx - hw, 0.16 + totalH, mz),
      new THREE.Vector3(cx + hw, 0.16, mz), new THREE.Vector3(cx + hw, 0.16 + totalH, mz)
    );
  }
  const mullionGeom = new THREE.BufferGeometry().setFromPoints(slabLinePts);
  group.add(new THREE.LineSegments(mullionGeom, mats.edge));

  // Upper setback crown tier
  const crownW = baseW * 0.68;
  const crownD = baseD * 0.68;
  const crownH = 0.58;
  const crownGeom = new THREE.BoxGeometry(crownW, crownH, crownD);
  crownGeom.translate(cx, 0.16 + totalH + crownH * 0.5, bz);
  addWithEdges(group, crownGeom, mats, 18);

  // Spire mast
  const spireGeom = new THREE.CylinderGeometry(0.015, 0.055, 1.1, 6);
  spireGeom.translate(cx, 0.16 + totalH + crownH + 0.55, bz);
  addWithEdges(group, spireGeom, mats, 30);

  // Beacon tip
  const beaconGeom = new THREE.OctahedronGeometry(0.085, 0);
  const beacon = new THREE.Mesh(beaconGeom, mats.accent);
  beacon.position.set(cx, 0.16 + totalH + crownH + 1.16, bz);
  group.add(beacon);

  return group;
}

export function buildPresetArchitecturalDemo(shaderMode: ShaderMode, isSoftwareGl: boolean): DrawShapeItem[] {
  void shaderMode;
  void isSoftwareGl;
  return [
    {
      id: 'preset-tower-center',
      tool: 'tower',
      points: [{ x: -0.75, y: 0, z: 0 }, { x: 0.75, y: 2.2, z: 0 }],
      extrude: 1.4,
    },
    {
      id: 'preset-wing-left',
      tool: 'box',
      points: [{ x: -2.4, y: 0, z: 0.35 }, { x: -1.0, y: 1.1, z: 0.35 }],
      extrude: 1.1,
    },
    {
      id: 'preset-wing-right',
      tool: 'rect',
      points: [{ x: 1.05, y: 0.85, z: -0.25 }, { x: 2.45, y: 2.0, z: -0.25 }],
      extrude: 0.42,
    },
  ];
}
