// Pure data types for flat-part 3D import (STEP assemblies & single flat STL parts).
// JSON-serializable across Web Worker boundaries; zero DOM dependencies.
import type { SubPath } from '../model';

export type Vec3Tuple = [number, number, number];

export interface PlateFrame3D {
  /** Origin on the bottom planar face (z = 0) in 3D model coordinates (mm) */
  o: Vec3Tuple;
  /** Local X axis in the plate plane (unit vector) */
  u: Vec3Tuple;
  /** Local Y axis in the plate plane (unit vector, maps to -y on 2D canvas) */
  v: Vec3Tuple;
  /** Plate normal from bottom (z = 0) to top (z = thickness), right-handed u × v = n */
  n: Vec3Tuple;
}

export type NonFlatReason = 'steps_or_pockets' | 'curved_or_sloped';

export interface AnalyzedFlatPart {
  id: string;
  /** CAD solid / component name from STEP XCAF (or filename for single STL) */
  name: string;
  /** Closed 2D cut contours (outer + inner holes) in local mm (y down, shifted so min x = 0, min y = 0) */
  subs: SubPath[];
  /** Local offset of subs origin relative to frame3d.o in (u, v) coordinates (mm), needed for 3D joint mapping */
  localOffset: [number, number];
  /** Detected plate thickness along frame3d.n (mm) */
  thickness: number;
  /** 2D bounding box width in local frame (mm) */
  width: number;
  /** 2D bounding box height in local frame (mm) */
  height: number;
  /** Rotation angle (radians) yielding the smallest axis-aligned bounding box (0 or PI/2 preferred on ties) */
  autoRotateRad: number;
  /** True when all faces belong to a constant-thickness flat plate */
  isFlat: boolean;
  /** True when the extracted contour is a top-view silhouette of a non-flat solid */
  silhouetteOnly: boolean;
  /** Reasons for non-flat classification */
  nonFlatReasons: NonFlatReason[];
  /** Original 3D plate frame in the imported model (used for Stage-3 joint recognition) */
  frame3d: PlateFrame3D;
  /** Optional sRGB color from STEP XCAF (#rrggbb) */
  color?: string;
}

export interface ImportedFlatModel {
  sourceName: string;
  format: 'step' | 'stl';
  parts: AnalyzedFlatPart[];
  /** Dominant common plate thickness (mm) shared by flat parts within ±0.15 mm, or null */
  commonThickness: number | null;
  /** Number of flat parts matching commonThickness */
  commonThicknessCount: number;
  /** Non-fatal import notes (e.g. skipped empty solids) */
  notes: string[];
}

export type Import3dLayout = 'packed' | 'nest';
export type ThicknessRefMode = 'outer' | 'center';

export interface Import3dOptions {
  /** Arrangement on canvas: compact rows ('packed') or polygon nesting ('nest') */
  layout: Import3dLayout;
  /** Spacing between parts in mm */
  gap: number;
  /** Rotate each part to its minimum-area bounding box before laying out */
  autoRotate: boolean;
  /** Apply detected/target thickness to the 3D view fallback thickness */
  applyView3dThickness: boolean;
  /** Stage 3: adjust orthogonal wood joints for a new target thickness */
  adaptThickness: boolean;
  /** Stage 3: target board thickness in mm (only used when adaptThickness is true) */
  targetThickness: number;
  /** Stage 3: play/clearance in mm added to slots and notches */
  clearance: number;
  /** Stage 3: preserve outer assembly dimensions ('outer') or plate mid-planes ('center') */
  referenceMode: ThicknessRefMode;
}

export interface PartAdaptReport {
  partId: string;
  adjustedFeatures: number;
  warnings: string[];
  subs: SubPath[];
}
