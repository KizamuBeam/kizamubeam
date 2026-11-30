// OpenCascade (occt-wasm) B-Rep analyzer for flat STEP parts and STEP assemblies (Issue #449).
// Runs inside the shared OCCT Web Worker (src/occt/worker.ts) and directly in Node tests.
// Keeps zero i18n/DOM imports so the worker bundle stays lean.
import type { OcctKernel, ShapeHandle, Vec3 } from 'occt-wasm';
import type { Node, Pt, SubPath } from '../model';
import {
  buildOrthonormalFrame,
  computeMinBboxAngle,
  detectCommonThickness,
  subsTightBounds,
  translateSubs,
  unionTrianglesToSubs,
  v3Cross,
  v3Dot,
  v3Norm,
  v3Sub,
} from './geom2d';
import type { AnalyzedFlatPart, ImportedFlatModel, NonFlatReason, PlateFrame3D, Vec3Tuple } from './types';

export type StepImportProgressStage = 'loading' | 'parsing' | 'analyzing';
export type StepImportProgressCallback = (stage: StepImportProgressStage, current: number, total: number) => void;

const toV3 = (v: Vec3): Vec3Tuple => [v.x, v.y, v.z];

function compose3x4(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 4 + c] = a[r * 4 + 0] * b[0 * 4 + c] + a[r * 4 + 1] * b[1 * 4 + c] + a[r * 4 + 2] * b[2 * 4 + c];
    }
    out[r * 4 + 3] = a[r * 4 + 0] * b[3] + a[r * 4 + 1] * b[7] + a[r * 4 + 2] * b[11] + a[r * 4 + 3];
  }
  return out;
}

const IDENT_3X4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

function color3ToHex(rgb: readonly [number, number, number]): string {
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${ch(rgb[0])}${ch(rgb[1])}${ch(rgb[2])}`;
}

interface RawSolidItem {
  shape: ShapeHandle;
  name: string;
  color?: string;
}

/** Extract all placed solids with CAD names and optional colors from an XCAF STEP document */
function extractSolidsFromStep(kernel: OcctKernel, stepText: string): RawSolidItem[] {
  const out: RawSolidItem[] = [];
  let fallbackIndex = 1;

  try {
    const doc = kernel.importXCAFFromSTEP(stepText);
    try {
      const walk = (label: ReturnType<typeof doc.getRoots>[number], parentMat: number[], inheritedColor?: string) => {
        const info = doc.getLabelInfo(label);
        const loc = doc.getLocation(label);
        const mat = loc.length === 12 ? compose3x4(parentMat, loc) : parentMat;
        const proto = doc.getReferredLabel(label) ?? label;
        const protoInfo = proto === label ? info : doc.getLabelInfo(proto);
        const color = info.hasColor
          ? color3ToHex(info.color)
          : protoInfo.hasColor
            ? color3ToHex(protoInfo.color)
            : inheritedColor;
        const children = doc.getChildren(proto);

        if (children.length > 0) {
          for (const ch of children) walk(ch, mat, color);
        } else if (protoInfo.shapeHandle !== null) {
          const isIdentity = mat.every((v, i) => Math.abs(v - IDENT_3X4[i]) < 1e-12);
          const placed = isIdentity ? protoInfo.shapeHandle : kernel.transform(protoInfo.shapeHandle, mat);
          const solids = kernel.isSolid(placed) ? [placed] : kernel.getSubShapes(placed, 'solid');
          const baseName = (info.name || protoInfo.name || '').trim() || `Teil ${fallbackIndex++}`;
          solids.forEach((s, idx) => {
            const name = solids.length > 1 ? `${baseName} ${idx + 1}` : baseName;
            out.push({ shape: s, name, color });
          });
        }
      };

      for (const root of doc.getRoots()) walk(root, IDENT_3X4);
    } finally {
      doc.close();
    }
  } catch {
    // Fall through to plain STEP import below
  }

  if (!out.length) {
    const shape = kernel.importStep(stepText);
    const solids = kernel.isSolid(shape) ? [shape] : kernel.getSubShapes(shape, 'solid');
    solids.forEach((s, i) => out.push({ shape: s, name: `Teil ${i + 1}` }));
  }

  return out;
}

interface FaceClassification {
  face: ShapeHandle;
  area: number;
  planar: boolean;
  /** Unit normal when planar (or sample normals when non-planar) */
  normal?: Vec3Tuple;
  origin?: Vec3Tuple;
  sampleNormals: Vec3Tuple[];
  surfaceKind: string;
}

/**
 * Inspect one B-Rep face: detects both analytic planes AND planar B-spline/NURBS faces
 * (e.g. Rhino 8 exports even flat plate faces as B-spline surfaces).
 */
function classifyFace(kernel: OcctKernel, face: ShapeHandle): FaceClassification | null {
  let area = 0;
  try {
    area = kernel.getSurfaceArea(face);
  } catch {
    return null;
  }
  if (!Number.isFinite(area) || area < 1e-4) return null;

  const surfaceKind = kernel.surfaceType(face);
  if (surfaceKind === 'plane') {
    const sd = kernel.surfaceData(face);
    if (sd.kind === 'plane') {
      const n = v3Norm(toV3(sd.normal));
      const o = toV3(sd.location);
      return { face, area, planar: true, normal: n, origin: o, sampleNormals: [n], surfaceKind };
    }
  }

  // Sample a 3×3 UV grid to test whether a non-analytic face (e.g. Rhino B-spline) is actually planar,
  // and to collect face normals for vertical-wall vs. sloped/curved classification.
  const sampleNormals: Vec3Tuple[] = [];
  const samplePoints: Vec3Tuple[] = [];
  try {
    const uv = kernel.uvBounds(face);
    if (
      Number.isFinite(uv.uMin) &&
      Number.isFinite(uv.uMax) &&
      Number.isFinite(uv.vMin) &&
      Number.isFinite(uv.vMax) &&
      uv.uMax > uv.uMin &&
      uv.vMax > uv.vMin
    ) {
      for (const fu of [0.15, 0.5, 0.85]) {
        const u = uv.uMin + (uv.uMax - uv.uMin) * fu;
        for (const fv of [0.15, 0.5, 0.85]) {
          const v = uv.vMin + (uv.vMax - uv.vMin) * fv;
          try {
            const p = toV3(kernel.pointOnSurface(face, u, v));
            const n = v3Norm(toV3(kernel.surfaceNormal(face, u, v)));
            if (p.every(Number.isFinite) && n.every(Number.isFinite)) {
              samplePoints.push(p);
              sampleNormals.push(n);
            }
          } catch {
            /* skip singular boundary UV */
          }
        }
      }
    }
  } catch {
    /* ignore UV failure */
  }

  if (surfaceKind === 'cylinder') {
    // Cylinders are curved (never planar), keep sample normals for verticality check
    return { face, area, planar: false, sampleNormals, surfaceKind };
  }

  if (sampleNormals.length >= 4) {
    const n0 = sampleNormals[0];
    const p0 = samplePoints[0];
    const normalsAligned = sampleNormals.every((n) => Math.abs(v3Dot(n, n0)) > 0.9998);
    if (normalsAligned) {
      const coplanar = samplePoints.every((p) => Math.abs(v3Dot(v3Sub(p, p0), n0)) <= 0.02);
      if (coplanar) {
        return { face, area, planar: true, normal: n0, origin: p0, sampleNormals: [n0], surfaceKind };
      }
    }
  }

  return { face, area, planar: false, sampleNormals, surfaceKind };
}

/** Pick the dominant plate normal (largest opposing planar face pair) */
function findPlateNormal(faces: FaceClassification[], fallbackAxis: Vec3Tuple): { n: Vec3Tuple; hasPlanar: boolean } {
  const planar = faces.filter((f) => f.planar && f.normal && f.origin);
  if (!planar.length) return { n: fallbackAxis, hasPlanar: false };

  // Cluster planar faces by unsigned normal direction (within ~1.8°)
  const clusters: { n: Vec3Tuple; faces: FaceClassification[] }[] = [];
  for (const f of planar) {
    const fn = f.normal!;
    const hit = clusters.find((c) => Math.abs(v3Dot(c.n, fn)) > 0.9995);
    if (hit) hit.faces.push(f);
    else clusters.push({ n: fn, faces: [f] });
  }

  let bestScore = -1;
  let bestNormal: Vec3Tuple = clusters[0].n;

  for (const cl of clusters) {
    // Group coplanar faces along cl.n (within 0.05 mm)
    const layers: { z: number; area: number }[] = [];
    for (const f of cl.faces) {
      const z = v3Dot(f.origin!, cl.n);
      const hit = layers.find((l) => Math.abs(l.z - z) <= 0.05);
      if (hit) hit.area += f.area;
      else layers.push({ z, area: f.area });
    }
    layers.sort((a, b) => b.area - a.area);
    const largest = layers[0]?.area ?? 0;
    const second = layers[1]?.area ?? 0;
    const score = largest + second;
    if (score > bestScore + 1e-6) {
      bestScore = score;
      // Orient normal from the largest layer toward the second layer (largest planar face rests on z = 0)
      if (layers.length >= 2 && layers[1].z < layers[0].z) {
        bestNormal = [-cl.n[0], -cl.n[1], -cl.n[2]];
      } else {
        bestNormal = cl.n;
      }
    }
  }

  return { n: v3Norm(bestNormal), hasPlanar: true };
}

// ---------- Exact B-Rep Wire -> SubPath conversion ----------

interface Seg2D {
  a: Pt;
  b: Pt;
  c1?: Pt;
  c2?: Pt;
}

const ptDist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);

function reverseSegs(segs: Seg2D[]): Seg2D[] {
  return segs
    .slice()
    .reverse()
    .map((s) => ({
      a: s.b,
      b: s.a,
      ...(s.c1 || s.c2 ? { c1: s.c2 ?? s.b, c2: s.c1 ?? s.a } : {}),
    }));
}

/** Convert an elliptic/circular arc in 3D (lying in the XY plane, projected to canvas (x, -y)) into cubic Bézier segments ≤ 90° */
function conicArcToSegs(
  evalPt: (ang: number) => Pt,
  evalDeriv: (ang: number) => Pt,
  a0: number,
  a1: number,
): Seg2D[] {
  const sweep = a1 - a0;
  if (Math.abs(sweep) < 1e-7) return [];
  const pieces = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2 + 1e-6)));
  const d = sweep / pieces;
  const k = (4 / 3) * Math.tan(d / 4);
  const out: Seg2D[] = [];
  for (let i = 0; i < pieces; i++) {
    const t0 = a0 + i * d;
    const t1 = t0 + d;
    const p0 = evalPt(t0);
    const p1 = evalPt(t1);
    const d0 = evalDeriv(t0);
    const d1 = evalDeriv(t1);
    out.push({
      a: p0,
      b: p1,
      c1: { x: p0.x + k * d0.x, y: p0.y + k * d0.y },
      c2: { x: p1.x - k * d1.x, y: p1.y - k * d1.y },
    });
  }
  return out;
}

/** Convert a local-frame 3D B-Rep edge (lying on z = 0) into 2D canvas segments (x = X, y = -Y) */
function edgeToSegs2D(kernel: OcctKernel, edge: ShapeHandle): Seg2D[] {
  const to2D = (p: Vec3): Pt => ({ x: p.x, y: -p.y });
  const cd = kernel.curveData(edge);
  const t0 = cd.first;
  const t1 = cd.last;
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || Math.abs(t1 - t0) < 1e-9) return [];

  if (cd.kind === 'line') {
    const a = to2D(kernel.curvePointAtParam(edge, t0));
    const b = to2D(kernel.curvePointAtParam(edge, t1));
    return ptDist(a, b) > 1e-5 ? [{ a, b }] : [];
  }

  if (cd.kind === 'circle') {
    const c = toV3(cd.center);
    const ax = v3Norm(toV3(cd.axis));
    const xd = v3Norm(toV3(cd.xDirection));
    const yd = v3Norm(v3Cross(ax, xd));
    const r = cd.radius;
    if (r < 1e-5) return [];
    const evalPt = (ang: number): Pt => {
      const ca = Math.cos(ang),
        sa = Math.sin(ang);
      return {
        x: c[0] + r * (ca * xd[0] + sa * yd[0]),
        y: -(c[1] + r * (ca * xd[1] + sa * yd[1])),
      };
    };
    const evalDeriv = (ang: number): Pt => {
      const ca = Math.cos(ang),
        sa = Math.sin(ang);
      return {
        x: r * (-sa * xd[0] + ca * yd[0]),
        y: -(r * (-sa * xd[1] + ca * yd[1])),
      };
    };
    return conicArcToSegs(evalPt, evalDeriv, t0, t1);
  }

  if (cd.kind === 'ellipse') {
    const c = toV3(cd.center);
    const ax = v3Norm(toV3(cd.axis));
    const xd = v3Norm(toV3(cd.majorDirection));
    const yd = v3Norm(v3Cross(ax, xd));
    const rx = cd.majorRadius;
    const ry = cd.minorRadius;
    if (rx < 1e-5 || ry < 1e-5) return [];
    const evalPt = (ang: number): Pt => {
      const ca = Math.cos(ang),
        sa = Math.sin(ang);
      return {
        x: c[0] + rx * ca * xd[0] + ry * sa * yd[0],
        y: -(c[1] + rx * ca * xd[1] + ry * sa * yd[1]),
      };
    };
    const evalDeriv = (ang: number): Pt => {
      const ca = Math.cos(ang),
        sa = Math.sin(ang);
      return {
        x: -rx * sa * xd[0] + ry * ca * yd[0],
        y: -(-rx * sa * xd[1] + ry * ca * yd[1]),
      };
    };
    return conicArcToSegs(evalPt, evalDeriv, t0, t1);
  }

  // General curves (B-spline, Bézier, etc.): adaptive cubic Hermite subdivision using exact curvePointAtParam + curveTangent
  const out: Seg2D[] = [];
  const evalSpan = (a: number, b: number, depth: number) => {
    const pa = to2D(kernel.curvePointAtParam(edge, a));
    const pb = to2D(kernel.curvePointAtParam(edge, b));
    const taRaw = kernel.curveTangent(edge, a);
    const tbRaw = kernel.curveTangent(edge, b);
    const span = b - a;
    // Scale unit tangents by chord/3 when raw tangent magnitude isn't parameterized by arc length, or evaluate midpoint accuracy
    const chord = ptDist(pa, pb);
    if (chord < 1e-5 && depth > 0) return;
    // Measure actual parameter-speed via finite difference for true Hermite derivative dx/dt
    const eps = span * 1e-3;
    const paNext = to2D(kernel.curvePointAtParam(edge, a + eps));
    const pbPrev = to2D(kernel.curvePointAtParam(edge, b - eps));
    const speedA = ptDist(pa, paNext) / Math.max(1e-12, eps);
    const speedB = ptDist(pbPrev, pb) / Math.max(1e-12, eps);
    const taLen = Math.hypot(taRaw.x, taRaw.y) || 1;
    const tbLen = Math.hypot(tbRaw.x, tbRaw.y) || 1;
    const c1: Pt = { x: pa.x + (taRaw.x / taLen) * speedA * (span / 3), y: pa.y + (-taRaw.y / taLen) * speedA * (span / 3) };
    const c2: Pt = { x: pb.x - (tbRaw.x / tbLen) * speedB * (span / 3), y: pb.y - (-tbRaw.y / tbLen) * speedB * (span / 3) };

    const mid = (a + b) / 2;
    const actualMid = to2D(kernel.curvePointAtParam(edge, mid));
    const bezMid: Pt = {
      x: 0.125 * pa.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * pb.x,
      y: 0.125 * pa.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * pb.y,
    };
    const err = ptDist(actualMid, bezMid);
    if (err > 0.01 && depth < 6) {
      evalSpan(a, mid, depth + 1);
      evalSpan(mid, b, depth + 1);
      return;
    }
    // Check if essentially straight
    const lineMid: Pt = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
    if (ptDist(actualMid, lineMid) < 1e-4 && ptDist(c1, { x: pa.x + (pb.x - pa.x) / 3, y: pa.y + (pb.y - pa.y) / 3 }) < 1e-3) {
      out.push({ a: pa, b: pb });
    } else {
      out.push({ a: pa, b: pb, c1, c2 });
    }
  };

  evalSpan(t0, t1, 0);
  return out;
}

/** Chain unordered edge segment runs of one closed wire into a single closed SubPath */
function wireToSubPath(kernel: OcctKernel, wire: ShapeHandle): SubPath | null {
  const edges = kernel.getSubShapes(wire, 'edge');
  const runs: Seg2D[][] = [];
  for (const e of edges) {
    try {
      const segs = edgeToSegs2D(kernel, e);
      if (segs.length) runs.push(segs);
    } catch {
      return null;
    }
  }
  if (!runs.length) return null;

  const chain: Seg2D[] = [...runs[0]];
  const used = new Set<number>([0]);
  const JOIN_TOL = 0.05;

  while (used.size < runs.length) {
    const tail = chain[chain.length - 1].b;
    let bestIdx = -1;
    let bestRev = false;
    let bestDist = Infinity;
    for (let i = 0; i < runs.length; i++) {
      if (used.has(i)) continue;
      const r = runs[i];
      const dStart = ptDist(tail, r[0].a);
      if (dStart < bestDist) {
        bestDist = dStart;
        bestIdx = i;
        bestRev = false;
      }
      const dEnd = ptDist(tail, r[r.length - 1].b);
      if (dEnd < bestDist) {
        bestDist = dEnd;
        bestIdx = i;
        bestRev = true;
      }
    }
    if (bestIdx < 0 || bestDist > JOIN_TOL) return null;
    used.add(bestIdx);
    const next = bestRev ? reverseSegs(runs[bestIdx]) : runs[bestIdx];
    // Snap shared vertex cleanly to avoid sub-micron gaps
    next[0] = { ...next[0], a: tail };
    chain.push(...next);
  }

  // Verify closure
  if (ptDist(chain[chain.length - 1].b, chain[0].a) > JOIN_TOL) return null;
  chain[chain.length - 1] = { ...chain[chain.length - 1], b: chain[0].a };

  // Build SubPath nodes from chained segments
  const nodes: Node[] = chain.map((seg, i) => {
    const prev = chain[(i - 1 + chain.length) % chain.length];
    return {
      x: seg.a.x,
      y: seg.a.y,
      ...(prev.c2 ? { cin: prev.c2 } : {}),
      ...(seg.c1 ? { cout: seg.c1 } : {}),
    };
  });

  if (nodes.length < 2) return null;
  return { closed: true, nodes };
}

/** Extract exact B-Rep contours from a single flat planar bottom face (outer wire first, then holes) */
function extractExactFaceSubs(kernel: OcctKernel, bottomFaces: ShapeHandle[]): SubPath[] | null {
  if (bottomFaces.length !== 1) return null;
  const face = bottomFaces[0];
  const outer = kernel.outerWire(face);
  const allWires = kernel.getSubShapes(face, 'wire');
  if (!allWires.length) return null;

  const outerSub = wireToSubPath(kernel, outer);
  if (!outerSub) return null;

  // Identify outer wire among allWires by bounding-box / area match so we don't duplicate it
  const outerBounds = subsTightBounds([outerSub]);
  const subs: SubPath[] = [outerSub];
  let matchedOuter = false;

  for (const w of allWires) {
    const sub = wireToSubPath(kernel, w);
    if (!sub) return null;
    const b = subsTightBounds([sub]);
    const sameAsOuter =
      !matchedOuter &&
      Math.abs(b.minX - outerBounds.minX) < 0.02 &&
      Math.abs(b.minY - outerBounds.minY) < 0.02 &&
      Math.abs(b.maxX - outerBounds.maxX) < 0.02 &&
      Math.abs(b.maxY - outerBounds.maxY) < 0.02;
    if (sameAsOuter) {
      matchedOuter = true;
      continue;
    }
    subs.push(sub);
  }

  return subs;
}

/** Fallback / non-flat silhouette extraction via OCCT tessellation + Clipper union */
function extractSilhouetteSubs(kernel: OcctKernel, localSolid: ShapeHandle): SubPath[] {
  const mesh = kernel.tessellate(localSolid, { linearDeflection: 0.05, angularDeflection: 0.25 });
  const pos = mesh.positions;
  const idx = mesh.indices;
  const tris2d: [Pt, Pt, Pt][] = [];
  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i] * 3;
    const i1 = idx[i + 1] * 3;
    const i2 = idx[i + 2] * 3;
    tris2d.push([
      { x: pos[i0], y: -pos[i0 + 1] },
      { x: pos[i1], y: -pos[i1 + 1] },
      { x: pos[i2], y: -pos[i2 + 1] },
    ]);
  }
  return unionTrianglesToSubs(tris2d, 0.03);
}

/** Analyze a single placed OCCT solid into an AnalyzedFlatPart */
function analyzeOneSolid(kernel: OcctKernel, item: RawSolidItem, index: number): AnalyzedFlatPart | null {
  const rawFaces = kernel.getSubShapes(item.shape, 'face');
  if (!rawFaces.length) return null;

  const classified = rawFaces.map((f) => classifyFace(kernel, f)).filter((x): x is FaceClassification => x !== null);
  if (!classified.length) return null;

  // Fallback axis: thinnest world bounding-box axis
  const wb = kernel.getBoundingBox(item.shape);
  const wDims: [number, Vec3Tuple][] = [
    [wb.xmax - wb.xmin, [1, 0, 0]],
    [wb.ymax - wb.ymin, [0, 1, 0]],
    [wb.zmax - wb.zmin, [0, 0, 1]],
  ];
  wDims.sort((a, b) => a[0] - b[0]);

  const { n, hasPlanar } = findPlateNormal(classified, wDims[0][1]);
  const { u, v } = buildOrthonormalFrame(n);

  // First transform with origin at world (0,0,0) to measure exact [zMin, zMax] along n
  const rotOnly = [
    u[0], u[1], u[2], 0,
    v[0], v[1], v[2], 0,
    n[0], n[1], n[2], 0,
  ];
  const rotated = kernel.transform(item.shape, rotOnly);
  const lb = kernel.getBoundingBox(rotated);
  const thickness = lb.zmax - lb.zmin;
  if (!Number.isFinite(thickness) || thickness < 0.02) return null;

  // Shift Z so bottom lies exactly at z = 0
  const localSolid = Math.abs(lb.zmin) > 1e-9 ? kernel.translate(rotated, 0, 0, -lb.zmin) : rotated;
  const frame3d: PlateFrame3D = {
    o: [n[0] * lb.zmin, n[1] * lb.zmin, n[2] * lb.zmin],
    u,
    v,
    n,
  };

  // Re-classify faces on the aligned localSolid to check flatness & collect bottom planar faces at z ≈ 0
  const localFaces = kernel
    .getSubShapes(localSolid, 'face')
    .map((f) => classifyFace(kernel, f))
    .filter((x): x is FaceClassification => x !== null);

  const Z_TOL = Math.max(0.05, Math.min(0.2, thickness * 0.04));
  const reasons = new Set<NonFlatReason>();
  const bottomFaces: ShapeHandle[] = [];
  let bottomArea = 0;
  let topArea = 0;

  if (!hasPlanar) reasons.add('curved_or_sloped');

  for (const f of localFaces) {
    if (f.planar && f.normal && f.origin) {
      const nz = Math.abs(f.normal[2]);
      if (nz > 0.995) {
        const z = f.origin[2];
        if (Math.abs(z) <= Z_TOL) {
          bottomFaces.push(f.face);
          bottomArea += f.area;
        } else if (Math.abs(z - thickness) <= Z_TOL) {
          topArea += f.area;
        } else {
          reasons.add('steps_or_pockets');
        }
      } else if (nz >= 0.03) {
        reasons.add('curved_or_sloped');
      }
    } else {
      // Non-planar face: acceptable on a flat plate ONLY if every sampled normal is perpendicular to Z (vertical wall/hole/fillet)
      const verticalWall = f.sampleNormals.length > 0 && f.sampleNormals.every((sn) => Math.abs(sn[2]) < 0.035);
      if (!verticalWall) reasons.add('curved_or_sloped');
    }
  }

  if (bottomArea < 1e-3 || topArea < 1e-3) {
    reasons.add('steps_or_pockets');
  } else if (Math.abs(topArea - bottomArea) > Math.max(0.5, Math.max(topArea, bottomArea) * 0.03)) {
    reasons.add('steps_or_pockets');
  }

  const isFlat = reasons.size === 0;
  let subs: SubPath[] | null = null;

  if (isFlat && bottomFaces.length === 1) {
    subs = extractExactFaceSubs(kernel, bottomFaces);
  }
  if (!subs || !subs.length) {
    subs = extractSilhouetteSubs(kernel, localSolid);
  }
  if (!subs.length) return null;

  // Shift local 2D subs so min corner is (0, 0), preserving exact offset relative to frame3d.o
  const bounds = subsTightBounds(subs);
  if (bounds.w < 1e-3 || bounds.h < 1e-3) return null;
  const normalizedSubs = translateSubs(subs, -bounds.minX, -bounds.minY);
  const autoRotateRad = computeMinBboxAngle(normalizedSubs);

  return {
    id: `step-${index + 1}`,
    name: item.name,
    subs: normalizedSubs,
    localOffset: [bounds.minX, bounds.minY],
    thickness: Math.round(thickness * 1000) / 1000,
    width: Math.round(bounds.w * 1000) / 1000,
    height: Math.round(bounds.h * 1000) / 1000,
    autoRotateRad,
    isFlat,
    silhouetteOnly: !isFlat,
    nonFlatReasons: [...reasons],
    frame3d,
    color: item.color,
  };
}

/**
 * Parse a STEP file via an initialized OcctKernel and extract all flat parts / top-view silhouettes.
 */
export function analyzeStepWithKernel(
  kernel: OcctKernel,
  stepText: string,
  sourceName: string,
  onProgress?: StepImportProgressCallback,
): ImportedFlatModel {
  const mark = kernel.checkpoint();
  const notes: string[] = [];
  try {
    onProgress?.('parsing', 0, 1);
    const solids = extractSolidsFromStep(kernel, stepText);
    if (!solids.length) {
      throw new Error('Die STEP-Datei enthält keine Volumenkörper.');
    }

    const parts: AnalyzedFlatPart[] = [];
    for (let i = 0; i < solids.length; i++) {
      onProgress?.('analyzing', i + 1, solids.length);
      const partMark = kernel.checkpoint();
      try {
        const part = analyzeOneSolid(kernel, solids[i], i);
        if (part) parts.push(part);
        else notes.push(`skipped:${solids[i].name}`);
      } catch {
        notes.push(`skipped:${solids[i].name}`);
      } finally {
        kernel.releaseSince(partMark);
      }
    }

    if (!parts.length) {
      throw new Error('Aus den Körpern der STEP-Datei ließen sich keine 2D-Konturen erzeugen.');
    }

    const common = detectCommonThickness(parts);
    return {
      sourceName,
      format: 'step',
      parts,
      commonThickness: common.thickness,
      commonThicknessCount: common.count,
      notes,
    };
  } finally {
    kernel.releaseSince(mark);
  }
}
