// Convert exact 2D contours (SubPaths + optional ellipse primitives) into typed analytic curve segments
// for OpenCascade STEP export: circles, ellipses, circular arcs, cubic Béziers, and straight lines.
// Pure TypeScript without DOM or OCCT imports, so it can be unit-tested independently.
import type { Pt, SubPath } from '../model';
import { bezierPt, segments } from '../curves';
import { findArcs } from '../arcs';

export interface ExactEllipse {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** Major axis rotation angle in radians */
  angle: number;
}

export interface ExactContour {
  sub: SubPath;
  /** Present when the contour came from an uncut ellipse/circle shape */
  ellipse?: ExactEllipse;
}

export interface ExactIsland {
  outer: ExactContour;
  holes: ExactContour[];
}

export type CurveSeg2D =
  | { kind: 'line'; a: Pt; b: Pt }
  | { kind: 'circle'; c: Pt; r: number; ccw: boolean }
  | { kind: 'ellipse'; c: Pt; rx: number; ry: number; angle: number; ccw: boolean }
  | { kind: 'arc'; a: Pt; mid: Pt; b: Pt }
  | { kind: 'bezier'; p0: Pt; p1: Pt; p2: Pt; p3: Pt };

const EPS_LEN = 1e-5;
const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);

/** Signed area of a closed SubPath (approximated via curve sampling) to determine winding direction */
export function subPathSignedArea(sp: SubPath): number {
  const segs = segments(sp);
  if (!segs.length) return 0;
  const pts: Pt[] = [];
  for (const s of segs) {
    if (!s.curve) {
      pts.push(s.a);
    } else {
      for (let i = 0; i < 8; i++) pts.push(bezierPt(s.a, s.c1, s.c2, s.b, i / 8));
    }
  }
  let area = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    area += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
  }
  return area / 2;
}

/** Reverse a closed SubPath in-place-free copy so its orientation flips */
export function reverseSubPath(sp: SubPath): SubPath {
  const nodes = [...sp.nodes].reverse().map((n) => ({
    x: n.x,
    y: n.y,
    ...(n.cout ? { cin: { ...n.cout } } : {}),
    ...(n.cin ? { cout: { ...n.cin } } : {}),
    ...(n.smooth ? { smooth: true } : {}),
  }));
  return { closed: sp.closed, nodes };
}

/** Mirror a 2D point across the X axis (y -> -y) */
const mirrorPt = (p: Pt): Pt => ({ x: p.x, y: -p.y });

/** Mirror an ExactContour across the X axis (y -> -y), used when converting a left-handed Pose to right-handed */
export function mirrorContourY(c: ExactContour): ExactContour {
  const sub: SubPath = {
    closed: c.sub.closed,
    nodes: c.sub.nodes.map((n) => ({
      x: n.x,
      y: -n.y,
      ...(n.cin ? { cin: mirrorPt(n.cin) } : {}),
      ...(n.cout ? { cout: mirrorPt(n.cout) } : {}),
      ...(n.smooth ? { smooth: true } : {}),
    })),
  };
  const ellipse = c.ellipse
    ? { cx: c.ellipse.cx, cy: -c.ellipse.cy, rx: c.ellipse.rx, ry: c.ellipse.ry, angle: -c.ellipse.angle }
    : undefined;
  return { sub, ellipse };
}

/**
 * Convert one closed ExactContour into analytic CurveSeg2D segments oriented either CCW (`wantCcw = true`, outer)
 * or CW (`wantCcw = false`, hole). Consecutive segments meet at exact shared endpoints.
 */
export function contourToCurves(contour: ExactContour, wantCcw: boolean): CurveSeg2D[] {
  // Exact ellipse / circle primitive (uncut ellipse shape)
  if (contour.ellipse) {
    const e = contour.ellipse;
    if (e.rx > EPS_LEN && e.ry > EPS_LEN) {
      if (Math.abs(e.rx - e.ry) <= Math.max(1e-6, e.rx * 1e-6)) {
        return [{ kind: 'circle', c: { x: e.cx, y: e.cy }, r: (e.rx + e.ry) / 2, ccw: wantCcw }];
      }
      // Ensure rx >= ry (major >= minor) by rotating 90° if needed
      const swap = e.ry > e.rx;
      return [
        {
          kind: 'ellipse',
          c: { x: e.cx, y: e.cy },
          rx: swap ? e.ry : e.rx,
          ry: swap ? e.rx : e.ry,
          angle: swap ? e.angle + Math.PI / 2 : e.angle,
          ccw: wantCcw,
        },
      ];
    }
  }

  let sp = contour.sub;
  if (!sp.closed || sp.nodes.length < 2) return [];
  const signed = subPathSignedArea(sp);
  if (Math.abs(signed) < 1e-9) return [];
  if ((signed > 0) !== wantCcw) sp = reverseSubPath(sp);

  const segs = segments(sp);
  const n = segs.length;
  if (!n) return [];

  // Detect full circles and circular arcs via KizamuBeam's arc recognizer
  const arcs = findArcs([sp]);

  // Full circle: single closed analytic circle edge
  if (arcs.length === 1 && arcs[0].full && arcs[0].r > EPS_LEN) {
    return [{ kind: 'circle', c: arcs[0].c, r: arcs[0].r, ccw: wantCcw }];
  }

  // Map starting segment index -> ArcInfo for non-full arcs
  // Verify endpoints lie closely on the fitted circle and the arc doesn't wrap degenerate-close to 360°
  const arcAt = new Map<number, { count: number; c: Pt; r: number; a0: number; sweep: number }>();
  const covered = new Set<number>();
  for (const arc of arcs) {
    if (arc.full || arc.count <= 0 || arc.count >= n) continue;
    // Only merge arcs made of Bézier curve segments (avoid replacing deliberate polygonal shapes)
    let allCurve = true;
    for (let k = 0; k < arc.count; k++) {
      if (!segs[(arc.seg + k) % n].curve) {
        allCurve = false;
        break;
      }
    }
    if (!allCurve) continue;
    const startPt = segs[arc.seg].a;
    const endPt = segs[(arc.seg + arc.count - 1) % n].b;
    const rTol = Math.max(0.015, arc.r * 1e-3);
    if (Math.abs(dist(startPt, arc.c) - arc.r) > rTol || Math.abs(dist(endPt, arc.c) - arc.r) > rTol) continue;
    if (dist(startPt, endPt) < EPS_LEN && Math.abs(arc.sweep) < Math.PI) continue;
    let overlap = false;
    for (let k = 0; k < arc.count; k++) {
      if (covered.has((arc.seg + k) % n)) overlap = true;
    }
    if (overlap) continue;
    for (let k = 0; k < arc.count; k++) covered.add((arc.seg + k) % n);
    arcAt.set(arc.seg, { count: arc.count, c: arc.c, r: arc.r, a0: arc.a0, sweep: arc.sweep });
  }

  // Walk segments starting from a segment that is NOT in the interior of a merged arc
  let startIdx = 0;
  for (let i = 0; i < n; i++) {
    if (!covered.has(i) || arcAt.has(i)) {
      startIdx = i;
      break;
    }
  }

  const out: CurveSeg2D[] = [];
  let walked = 0;
  while (walked < n) {
    const idx = (startIdx + walked) % n;
    const arc = arcAt.get(idx);
    if (arc) {
      const a = segs[idx].a;
      const b = segs[(idx + arc.count - 1) % n].b;
      // Split large arcs (> 240°) into two 3-point arcs so endpoints are never nearly coincident
      if (Math.abs(arc.sweep) > (4 * Math.PI) / 3) {
        const midAng = arc.a0 + arc.sweep * 0.5;
        const midPt: Pt = { x: arc.c.x + Math.cos(midAng) * arc.r, y: arc.c.y + Math.sin(midAng) * arc.r };
        const q1Ang = arc.a0 + arc.sweep * 0.25;
        const q3Ang = arc.a0 + arc.sweep * 0.75;
        const q1: Pt = { x: arc.c.x + Math.cos(q1Ang) * arc.r, y: arc.c.y + Math.sin(q1Ang) * arc.r };
        const q3: Pt = { x: arc.c.x + Math.cos(q3Ang) * arc.r, y: arc.c.y + Math.sin(q3Ang) * arc.r };
        out.push({ kind: 'arc', a, mid: q1, b: midPt });
        out.push({ kind: 'arc', a: midPt, mid: q3, b });
      } else {
        const midAng = arc.a0 + arc.sweep * 0.5;
        const mid: Pt = { x: arc.c.x + Math.cos(midAng) * arc.r, y: arc.c.y + Math.sin(midAng) * arc.r };
        if (dist(a, b) > EPS_LEN && dist(a, mid) > EPS_LEN && dist(mid, b) > EPS_LEN) {
          out.push({ kind: 'arc', a, mid, b });
        } else if (dist(a, b) > EPS_LEN) {
          out.push({ kind: 'line', a, b });
        }
      }
      walked += arc.count;
      continue;
    }

    const s = segs[idx];
    if (!s.curve) {
      if (dist(s.a, s.b) > EPS_LEN) out.push({ kind: 'line', a: s.a, b: s.b });
    } else {
      const chord = dist(s.a, s.b);
      const ctrlSpan = dist(s.a, s.c1) + dist(s.c1, s.c2) + dist(s.c2, s.b);
      if (ctrlSpan > EPS_LEN) {
        // Nearly straight cubic Bézier -> plain line edge avoids degenerate B-spline issues in CAD
        const mid = bezierPt(s.a, s.c1, s.c2, s.b, 0.5);
        const sag = chord > EPS_LEN ? Math.abs((s.b.x - s.a.x) * (mid.y - s.a.y) - (s.b.y - s.a.y) * (mid.x - s.a.x)) / chord : ctrlSpan;
        if (chord > EPS_LEN && sag < 1e-5 && ctrlSpan - chord < 1e-4) {
          out.push({ kind: 'line', a: s.a, b: s.b });
        } else {
          out.push({ kind: 'bezier', p0: s.a, p1: s.c1, p2: s.c2, p3: s.b });
        }
      }
    }
    walked++;
  }

  return out;
}
