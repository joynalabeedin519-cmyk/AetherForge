export type StudioMode = 'guitar' | 'draw' | 'fight';

export type ScaleMode = 'pentatonic' | 'major' | 'minor' | 'free';

export type DrawTool = 'ribbon' | 'line' | 'rect' | 'circle' | 'triangle' | 'box' | 'tower';

export type ShaderMode = 'wire' | 'solid' | 'glass';

export type UnitPreset = 'tank' | 'mech' | 'turret' | 'drone';

export interface Vec2 {
  x: number;
  y: number;
}

export interface LandmarkPoint {
  x: number; // normalized [0..1] in viewport space (already mirrored if enabled)
  y: number; // normalized [0..1] in viewport space
  z: number;
}

export interface HandFrame {
  id: number; // 0 or 1
  handedness: 'Left' | 'Right';
  landmarks: LandmarkPoint[]; // 21 landmarks
  indexTip: Vec2;
  thumbTip: Vec2;
  middleTip: Vec2;
  wrist: Vec2;
  palmCenter: Vec2;
  pinchDist: number; // thumb-to-index distance (normalized)
  middlePinchDist: number; // index-to-middle distance
  isPinching: boolean;
  isMiddlePinching: boolean;
  isOpenPalm: boolean;
  isFist: boolean;
  pinchVelocity: number;
  indexVelocity: Vec2;
  isDemo?: boolean;
}

export interface StudioSettings {
  cameraEnabled: boolean;
  audioEnabled: boolean;
  mirror: boolean;
  smoothing: number; // 0.1 (snappy) to 0.9 (silky)
  demoMode: boolean;
}

export interface DrawShapeItem {
  id: string;
  tool: DrawTool;
  points: { x: number; y: number; z: number }[];
  extrude: number;
  color?: string;
}

export interface UnitConfig {
  side: 'A' | 'B';
  preset: UnitPreset;
  sketchPoints: Vec2[] | null; // normalized [0..1] custom sketch strokes
  sketchStrokes: Vec2[][];
}

export interface ArenaHudUnit {
  side: 'A' | 'B';
  label: string;
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
  screenX: number;
  screenY: number;
  visible: boolean;
}

export interface ActiveNoteBadge {
  note: string;
  freq: number;
  x: number;
  y: number;
  timestamp: number;
}
