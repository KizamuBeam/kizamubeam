// Pure 2D geometry utilities for flat-part 3D import (zero DOM, zero i18n imports so it stays tiny inside the OCCT worker):
// - Convex hull & rotating-calipers minimum-area bounding box rotation
// - Clipper silhouette union from projected 2D triangles -> outer + hole SubPaths
// - SubPath normalization, rotation, bounding box and translation helpers
import ClipperLib from 'clipper-lib';
import type { Node, Pt, SubPath } from '../model';
import { fitPolyline } from '../fit';
import type { Vec3Tuple } from './types';

const SCALE = 1000;

export const v3Sub = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const v3Dot = (a: Vec3Tuple, b: Vec3Tuple) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const v3Cross = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const v3Len = (a: Vec3Tuple) => Math.hypot(a[0], a[1], a[2]);
export function v3Norm(a: Vec3Tuple): Vec3Tuple {
  const l = v3Len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
}

/** Build a right-handed orthonormal frame (u, v, n) given plate normal `n` */
export function buildOrthonormalFrame(nRaw: Vec3Tuple): { u: Vec3Tuple; v: Vec3Tuple; n: Vec3Tuple } {
  const n = v3Norm(nRaw);
  // Pick a reference vector aligned with world X/Y/Z that is not parallel to n so axis-aligned plates stay axis-aligned
  const ref: Vec3Tuple = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const uRaw = v3Cross(v3Cross(n, ref), n);
  // Ensure deterministic sign matching ref
  const u0 = v3Norm(uRaw);
  const u: Vec3Tuple = v3Dot(u0, ref) >= 0 ? u0 : [-u0[0], -u0[1], -u0[2]];
  const v = v3Norm(v3Cross(n, u));
  return { u, v, n };
}

/** Sample a SubPath into dense 2D points for bounding-box / convex-hull calculations */
export function sampleSubPath(sp: SubPath, stepsPerCurve = 8): Pt[] {
  const pts: Pt[] = [];
  const ns = sp.nodes;
  const n = ns.length;
  if (!n) return pts;
  const count = sp.closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const a = ns[i];
    const b = ns[(i + 1) % n];
    if (!a.cout && !b.cin) {
      pts.push({ x: a.x, y: a.y });
    } else {
      const c1 = a.cout ?? a;
      const c2 = b.cin ?? b;
      for (let k = 0; k < stepsPerCurve; k++) {
        const t = k / stepsPerCurve;
        const u = 1 - t;
        pts.push({
          x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
          y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y,
        });
      }
    }
  }
  return pts;
}

export function subsTightBounds(subs: SubPath[]): { minX: number; minY: number; maxX: number; maxY: number; w: number; h: number } {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const sp of subs) {
    for (const p of sampleSubPath(sp, 12)) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0, w: 0, h: 0 };
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

/** Translate all nodes and Bézier handles of a SubPath list by (dx, dy) */
export function translateSubs(subs: SubPath[], dx: number, dy: number): SubPath[] {
  return subs.map((sp) => ({
    closed: sp.closed,
    nodes: sp.nodes.map((n): Node => ({
      x: n.x + dx,
      y: n.y + dy,
      ...(n.cin ? { cin: { x: n.cin.x + dx, y: n.cin.y + dy } } : {}),
      ...(n.cout ? { cout: { x: n.cout.x + dx, y: n.cout.y + dy } } : {}),
      ...(n.smooth ? { smooth: true } : {}),
    })),
  }));
}

/** Rotate all nodes and Bézier handles of a SubPath list around the origin by `rad` and re-zero min corner to (0, 0) */
export function rotateSubsNormalized(subs: SubPath[], rad: number): SubPath[] {
  if (Math.abs(rad) < 1e-9) {
    const b = subsTightBounds(subs);
    return translateSubs(subs, -b.minX, -b.minY);
  }
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rot = (p: Pt): Pt => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c });
  const rotated = subs.map((sp) => ({
    closed: sp.closed,
    nodes: sp.nodes.map((n): Node => {
      const p = rot(n);
      return {
        x: p.x,
        y: p.y,
        ...(n.cin ? { cin: rot(n.cin) } : {}),
        ...(n.cout ? { cout: rot(n.cout) } : {}),
        ...(n.smooth ? { smooth: true } : {}),
      };
    }),
  }));
  const b = subsTightBounds(rotated);
  return translateSubs(rotated, -b.minX, -b.minY);
}

/** 2D convex hull (Andrew's monotone chain) */
function convexHull(pts: Pt[]): Pt[] {
  if (pts.length < 3) return pts;
  const sorted = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross2 = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/**
 * Compute rotation angle (radians) that minimizes axis-aligned bounding-box area (and prefers landscape width >= height).
 * Keeps 0° when it is already within 0.5% of the optimal area so orthogonal parts stay crisp.
 */
export function computeMinBboxAngle(subs: SubPath[]): number {
  const pts = subs.flatMap((sp) => sampleSubPath(sp, 6));
  const hull = convexHull(pts);
  if (hull.length < 3) return 0;

  const evalAngle = (ang: number) => {
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const p of hull) {
      const x = p.x * c - p.y * s;
      const y = p.x * s + p.y * c;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const w = maxX - minX;
    const h = maxY - minY;
    return { area: w * h, w, h };
  };

  const zero = evalAngle(0);
  let bestAng = 0;
  let bestArea = zero.area;

  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const edgeAng = -Math.atan2(b.y - a.y, b.x - a.x);
    const r = evalAngle(edgeAng);
    if (r.area < bestArea - 1e-6) {
      bestArea = r.area;
      bestAng = edgeAng;
    }
  }

  // Keep 0° if already within 0.5% of optimal area (avoids tiny floating-point tilts on axis-aligned rectangles)
  if (zero.area <= bestArea * 1.005) {
    bestAng = 0;
  }

  // Normalize angle to [-PI/2, PI/2)
  while (bestAng >= Math.PI / 2) bestAng -= Math.PI;
  while (bestAng < -Math.PI / 2) bestAng += Math.PI;
  // Snap within 0.1° of 0° or ±90°
  if (Math.abs(bestAng) < 0.002) bestAng = 0;
  return bestAng;
}

/**
 * Union a set of 2D triangles (projected from a 3D mesh onto a plate plane) via Clipper into clean outer + hole SubPaths.
 * Used for STL flat-part import and non-flat STEP silhouette fallback.
 */
export function unionTrianglesToSubs(tris2d: [Pt, Pt, Pt][], fitTol = 0.03): SubPath[] {
  const paths: ClipperLib.Paths = [];
  for (const [a, b, c] of tris2d) {
    const area2 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (Math.abs(area2) < 1e-7) continue;
    // Ensure positive winding for pftPositive / pftNonZero union
    const ring = area2 > 0 ? [a, b, c] : [a, c, b];
    paths.push(ring.map((q) => ({ X: Math.round(q.x * SCALE), Y: Math.round(q.y * SCALE) })));
  }
  if (!paths.length) return [];

  const clipper = new ClipperLib.Clipper();
  clipper.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
  const tree = new ClipperLib.PolyTree();
  clipper.Execute(ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);

  const out: SubPath[] = [];
  const toSub = (contour: ClipperLib.IntPoint[]): SubPath | null => {
    if (contour.length < 3) return null;
    const pts = contour.map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE }));
    const area = Math.abs(
      pts.reduce((sum, p, i) => {
        const q = pts[(i + 1) % pts.length];
        return sum + p.x * q.y - q.x * p.y;
      }, 0) / 2,
    );
    if (area < 0.01) return null;
    return fitPolyline(pts, true, fitTol);
  };

  const walk = (node: ClipperLib.PolyNode) => {
    for (const ch of node.Childs()) {
      if (ch.IsHole()) continue;
      const outer = toSub(ch.Contour());
      if (outer) {
        out.push(outer);
        for (const hole of ch.Childs()) {
          const hs = toSub(hole.Contour());
          if (hs) out.push(hs);
          walk(hole);
        }
      }
    }
  };
  walk(tree);
  return out;
}

/** Detect dominant common board thickness across flat parts (within ±0.15 mm) */
export function detectCommonThickness(parts: { isFlat: boolean; thickness: number }[]): { thickness: number | null; count: number } {
  const flat = parts.filter((p) => p.isFlat && p.thickness > 0.05);
  if (!flat.length) return { thickness: null, count: 0 };

  const TOL = 0.15;
  let bestCluster: number[] = [];
  for (const seed of flat) {
    const cluster = flat.filter((p) => Math.abs(p.thickness - seed.thickness) <= TOL).map((p) => p.thickness);
    if (cluster.length > bestCluster.length) bestCluster = cluster;
  }
  if (!bestCluster.length) return { thickness: null, count: 0 };
  const avg = bestCluster.reduce((s, v) => s + v, 0) / bestCluster.length;
  // Round to 0.01 mm for clean UI display
  return { thickness: Math.round(avg * 100) / 100, count: bestCluster.length };
}
