// OpenCascade (occt-wasm) STEP B-Rep & XCAF exporter.
// Runs identically inside the browser Web Worker (stepWorker.ts) and directly in Node tests.
import ClipperLib from 'clipper-lib';
import type { OcctKernel, ShapeHandle, Color3 } from 'occt-wasm';
import type { Pt } from '../model';
import { cross, dot, Pose, V3 } from '../generators/pose';
import type { ExportPart } from './collect';
import { contourToCurves, CurveSeg2D, ExactIsland, mirrorContourY } from './curves';
import { Export3dUnit, StepSchema, uniqueFileNames } from './options';

type Paths = ClipperLib.Paths;
const SCALE = 1000;

export interface StepExportRequest {
  parts: ExportPart[];
  rootName: string;
  unit: Export3dUnit;
  schema: StepSchema;
  includeColors: boolean;
  perPart: boolean;
}

export interface StepExportResult {
  files: { name: string; bytes: Uint8Array }[];
  notes: string[];
}

export type StepProgressStage = 'loading' | 'building' | 'writing';
export type StepProgressCallback = (stage: StepProgressStage, current: number, total: number) => void;

const EPS_PT = 1e-5;

function hexToColor3(hex?: string): Color3 | undefined {
  if (!hex) return undefined;
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return undefined;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function cleanRing(raw: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const q of raw) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(q.x - last.x, q.y - last.y) > EPS_PT) out.push(q);
  }
  while (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= EPS_PT) out.pop();
  return out;
}

function ringSignedArea(ring: Pt[]): number {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j].x * ring[i].y - ring[i].x * ring[j].y;
  return s / 2;
}

/** Decompose local 2D polygons into clean outer + holes islands via Clipper even-odd PolyTree */
function polyIslands(polys: Pt[][], mirrorY: boolean): { outer: Pt[]; holes: Pt[][] }[] {
  const paths: Paths = [];
  for (const p of polys) {
    const mapped = mirrorY ? p.map((q) => ({ x: q.x, y: -q.y })) : p;
    const cleaned = cleanRing(mapped);
    if (cleaned.length < 3) continue;
    paths.push(cleaned.map((q) => ({ X: Math.round(q.x * SCALE), Y: Math.round(q.y * SCALE) })));
  }
  if (!paths.length) return [];

  const c = new ClipperLib.Clipper();
  c.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
  const tree = new ClipperLib.PolyTree();
  c.Execute(ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftEvenOdd, ClipperLib.PolyFillType.pftEvenOdd);

  const out: { outer: Pt[]; holes: Pt[][] }[] = [];
  const toRing = (path: ClipperLib.IntPoint[], wantCcw: boolean): Pt[] => {
    const ring = cleanRing(path.map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE })));
    if (ring.length < 3) return [];
    const a = ringSignedArea(ring);
    if (Math.abs(a) < 1e-8) return [];
    if ((a > 0) !== wantCcw) ring.reverse();
    return ring;
  };
  const walk = (node: ClipperLib.PolyNode) => {
    for (const ch of node.Childs()) {
      if (ch.IsHole()) continue;
      const outer = toRing(ch.Contour(), true);
      if (outer.length >= 3) {
        const holes = ch
          .Childs()
          .map((h) => toRing(h.Contour(), false))
          .filter((h) => h.length >= 3);
        out.push({ outer, holes });
      }
      for (const hole of ch.Childs()) walk(hole);
    }
  };
  walk(tree);
  return out;
}

function norm3(v: V3): V3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
}

/**
 * Convert a Pose into a strictly right-handed orthonormal 3×4 row-major matrix for OCCT `transform`.
 * When the original Pose is left-handed (`det([u, v, n]) < 0`, true for Y-down canvas poses like `flatPose`),
 * returns `mirrorY = true` and negates `v` so `o + x·u + (-y)·(-v) + z·n` yields the exact same 3D world point
 * while `det([u, -v, n]) = +1` (a pure rigid rotation that OCCT `gp_Trsf` accepts without inverting faces).
 */
function rigidPoseMatrix(pose: Pose): { matrix: number[]; mirrorY: boolean } {
  const u = norm3(pose.u);
  const rawV = norm3(pose.v);
  const n = norm3(pose.n);
  const mirrorY = dot(cross(u, rawV), n) < 0;
  // Re-orthogonalize v = n × u to eliminate tiny floating-point drift from repeated 3D view rotations
  const v = norm3(cross(n, u));
  const o = pose.o;
  const matrix = [
    u[0], v[0], n[0], o[0],
    u[1], v[1], n[1], o[1],
    u[2], v[2], n[2], o[2],
  ];
  return { matrix, mirrorY };
}

function buildEdge(kernel: OcctKernel, seg: CurveSeg2D): ShapeHandle {
  switch (seg.kind) {
    case 'line':
      return kernel.makeLineEdge({ x: seg.a.x, y: seg.a.y, z: 0 }, { x: seg.b.x, y: seg.b.y, z: 0 });
    case 'circle':
      return kernel.makeCircleEdge({ x: seg.c.x, y: seg.c.y, z: 0 }, { x: 0, y: 0, z: seg.ccw ? 1 : -1 }, seg.r);
    case 'ellipse': {
      let edge = kernel.makeEllipseEdge({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: seg.ccw ? 1 : -1 }, seg.rx, seg.ry);
      if (Math.abs(seg.angle) > 1e-9) {
        edge = kernel.rotate(edge, { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } }, seg.angle);
      }
      if (Math.abs(seg.c.x) > 1e-9 || Math.abs(seg.c.y) > 1e-9) {
        edge = kernel.translate(edge, seg.c.x, seg.c.y, 0);
      }
      return edge;
    }
    case 'arc':
      return kernel.makeArcEdge(
        { x: seg.a.x, y: seg.a.y, z: 0 },
        { x: seg.mid.x, y: seg.mid.y, z: 0 },
        { x: seg.b.x, y: seg.b.y, z: 0 },
      );
    case 'bezier':
      return kernel.makeBezierEdge([
        { x: seg.p0.x, y: seg.p0.y, z: 0 },
        { x: seg.p1.x, y: seg.p1.y, z: 0 },
        { x: seg.p2.x, y: seg.p2.y, z: 0 },
        { x: seg.p3.x, y: seg.p3.y, z: 0 },
      ]);
  }
}

function buildWireFromCurves(kernel: OcctKernel, segs: CurveSeg2D[]): ShapeHandle {
  if (!segs.length) throw new Error('Empty curve wire');
  const edges = segs.map((s) => buildEdge(kernel, s));
  return kernel.makeWire(edges);
}

function buildWireFromRing(kernel: OcctKernel, ring: Pt[]): ShapeHandle {
  if (ring.length < 3) throw new Error('Polygon ring needs at least 3 vertices');
  const edges: ShapeHandle[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (Math.hypot(b.x - a.x, b.y - a.y) <= EPS_PT) continue;
    edges.push(kernel.makeLineEdge({ x: a.x, y: a.y, z: 0 }, { x: b.x, y: b.y, z: 0 }));
  }
  if (edges.length < 3) throw new Error('Degenerate polygon wire');
  return kernel.makeWire(edges);
}

function validateAndHealSolid(kernel: OcctKernel, shape: ShapeHandle): ShapeHandle {
  const solids = kernel.isSolid(shape) ? [shape] : kernel.getSubShapes(shape, 'solid');
  if (!solids.length) throw new Error('Extrusion did not produce a solid');
  let s = solids[0];
  let vol = kernel.getVolume(s);
  if (!Number.isFinite(vol) || vol <= 1e-6) {
    s = kernel.healSolid(s);
    vol = kernel.getVolume(s);
    if (!Number.isFinite(vol) || vol <= 1e-6) throw new Error('Solid has non-positive volume');
  }
  return s;
}

function extrudeExactIslands(kernel: OcctKernel, islands: ExactIsland[], th: number, mirrorY: boolean): ShapeHandle[] {
  const out: ShapeHandle[] = [];
  for (const isl of islands) {
    const outerC = mirrorY ? mirrorContourY(isl.outer) : isl.outer;
    const outerSegs = contourToCurves(outerC, true);
    const outerWire = buildWireFromCurves(kernel, outerSegs);
    let face = kernel.makeFace(outerWire);
    if (isl.holes.length) {
      const holeWires = isl.holes.map((h) => {
        const hc = mirrorY ? mirrorContourY(h) : h;
        const hSegs = contourToCurves(hc, false);
        return buildWireFromCurves(kernel, hSegs);
      });
      face = kernel.addHolesInFace(face, holeWires);
    }
    const solid = validateAndHealSolid(kernel, kernel.extrude(face, 0, 0, th));
    out.push(solid);
  }
  return out;
}

function extrudePolyIslands(kernel: OcctKernel, polys: Pt[][], th: number, mirrorY: boolean): ShapeHandle[] {
  const islands = polyIslands(polys, mirrorY);
  const out: ShapeHandle[] = [];
  for (const { outer, holes } of islands) {
    const outerWire = buildWireFromRing(kernel, outer);
    let face = kernel.makeFace(outerWire);
    if (holes.length) {
      const holeWires = holes.map((h) => buildWireFromRing(kernel, h));
      face = kernel.addHolesInFace(face, holeWires);
    }
    const solid = validateAndHealSolid(kernel, kernel.extrude(face, 0, 0, th));
    out.push(solid);
  }
  return out;
}

function buildPartShape(kernel: OcctKernel, part: ExportPart): { shape: ShapeHandle | null; fellBack: boolean } {
  if (part.th <= 0) return { shape: null, fellBack: false };
  const { matrix, mirrorY } = rigidPoseMatrix(part.pose);
  let solids: ShapeHandle[] = [];
  let fellBack = false;

  if (part.exactIslands?.length) {
    try {
      solids = extrudeExactIslands(kernel, part.exactIslands, part.th, mirrorY);
    } catch {
      solids = [];
      fellBack = true;
    }
  }
  if (!solids.length) {
    try {
      solids = extrudePolyIslands(kernel, part.polys, part.th, mirrorY);
    } catch {
      return { shape: null, fellBack };
    }
  }
  if (!solids.length) return { shape: null, fellBack };

  const localShape = solids.length === 1 ? solids[0] : kernel.makeCompound(solids);
  const placed = kernel.transform(localShape, matrix);
  return { shape: placed, fellBack };
}

interface LogicalPartBuilt {
  partKey: string;
  name: string;
  assemblyId: string | null;
  assemblyName: string | null;
  color?: Color3;
  shape: ShapeHandle;
}

/**
 * Export parts as STEP using an initialized OcctKernel.
 * Returns one combined STEP file or one STEP file per logical part, plus any non-fatal notes.
 */
export function exportStepWithKernel(
  kernel: OcctKernel,
  req: StepExportRequest,
  onProgress?: StepProgressCallback,
): StepExportResult {
  const mark = kernel.checkpoint();
  const notes: string[] = [];
  const encoder = new TextEncoder();

  try {
    // Group ExportParts by logical partKey so bent strips become one named part
    const grouped = new Map<string, ExportPart[]>();
    for (const p of req.parts) {
      const list = grouped.get(p.partKey);
      if (list) list.push(p);
      else grouped.set(p.partKey, [p]);
    }
    const logicalEntries = [...grouped.values()];
    const total = logicalEntries.length;
    const built: LogicalPartBuilt[] = [];

    for (let i = 0; i < total; i++) {
      onProgress?.('building', i + 1, total);
      const pieces = logicalEntries[i];
      const first = pieces[0];
      const shapes: ShapeHandle[] = [];
      let anyFallback = false;
      for (const piece of pieces) {
        const res = buildPartShape(kernel, piece);
        if (res.fellBack) anyFallback = true;
        if (res.shape !== null) shapes.push(res.shape);
      }
      if (anyFallback) notes.push(`polygon-fallback:${first.name}`);
      if (!shapes.length) {
        notes.push(`skipped:${first.name}`);
        continue;
      }
      const shape = shapes.length === 1 ? shapes[0] : kernel.makeCompound(shapes);
      built.push({
        partKey: first.partKey,
        name: first.name,
        assemblyId: first.assemblyId,
        assemblyName: first.assemblyName,
        color: req.includeColors ? hexToColor3(first.color) : undefined,
        shape,
      });
    }

    if (!built.length) {
      throw new Error('Keine exportierbaren 3D-Körper erzeugt.');
    }

    onProgress?.('writing', 1, req.perPart ? built.length : 1);

    if (req.perPart) {
      const fileNames = uniqueFileNames(
        built.map((b) => b.name),
        'step',
      );
      const files: { name: string; bytes: Uint8Array }[] = [];
      for (let i = 0; i < built.length; i++) {
        onProgress?.('writing', i + 1, built.length);
        const b = built[i];
        const doc = kernel.createXCAFDocument();
        try {
          doc.addShape(b.shape, { name: b.name, ...(b.color ? { color: b.color } : {}) });
          const stepText = doc.exportSTEP({ unit: req.unit, schema: req.schema });
          files.push({ name: fileNames[i], bytes: encoder.encode(stepText) });
        } finally {
          doc.close();
        }
      }
      return { files, notes };
    }

    // Single STEP file with XCAF assembly tree (named parts, optional colors, sub-assemblies if multiple)
    const doc = kernel.createXCAFDocument();
    try {
      if (built.length === 1) {
        const only = built[0];
        doc.addShape(only.shape, { name: only.name, ...(only.color ? { color: only.color } : {}) });
      } else {
        // Check whether parts span multiple assemblies (or assemblies + standalone parts)
        const asmGroups = new Map<string, LogicalPartBuilt[]>();
        for (const b of built) {
          const gid = b.assemblyId ?? '__loose__';
          const list = asmGroups.get(gid);
          if (list) list.push(b);
          else asmGroups.set(gid, [b]);
        }

        if (asmGroups.size === 1) {
          // Single assembly (or only loose parts): flat assembly with named root + named part children
          const first = built[0];
          const root = doc.addShape(first.shape, { name: first.name, ...(first.color ? { color: first.color } : {}) });
          for (let i = 1; i < built.length; i++) {
            const b = built[i];
            doc.addChild(root, b.shape, { name: b.name, ...(b.color ? { color: b.color } : {}) });
          }
          doc.setName(root, first.assemblyName || req.rootName || 'KizamuBeam');
        } else {
          // Multiple assemblies / mixed: each assembly becomes a top-level named assembly in the XCAF doc
          for (const [gid, members] of asmGroups) {
            if (gid === '__loose__') {
              for (const b of members) {
                doc.addShape(b.shape, { name: b.name, ...(b.color ? { color: b.color } : {}) });
              }
            } else if (members.length === 1) {
              const b = members[0];
              doc.addShape(b.shape, { name: b.name, ...(b.color ? { color: b.color } : {}) });
            } else {
              const first = members[0];
              const subRoot = doc.addShape(first.shape, { name: first.name, ...(first.color ? { color: first.color } : {}) });
              for (let i = 1; i < members.length; i++) {
                const b = members[i];
                doc.addChild(subRoot, b.shape, { name: b.name, ...(b.color ? { color: b.color } : {}) });
              }
              doc.setName(subRoot, first.assemblyName || req.rootName || 'Baugruppe');
            }
          }
        }
      }

      const stepText = doc.exportSTEP({ unit: req.unit, schema: req.schema });
      const fileName = uniqueFileNames([req.rootName || 'export'], 'step')[0];
      return { files: [{ name: fileName, bytes: encoder.encode(stepText) }], notes };
    } finally {
      doc.close();
    }
  } finally {
    kernel.releaseSince(mark);
  }
}
