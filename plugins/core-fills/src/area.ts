// Shared helpers of the built-in fill patterns: an island as rows of inside spans, a point test, a seeded random
// generator and rough clipping. The app clips every answer exactly, so the patterns only need to stay close.

/** An island: its rings as polygons in mm and their bounds */
export interface Island {
  rings: number[][];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function island(rings: number[][]): Island {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rings)
    for (let i = 0; i < r.length; i += 2) {
      x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]);
      y0 = Math.min(y0, r[i + 1]); y1 = Math.max(y1, r[i + 1]);
    }
  return { rings, x0, y0, x1, y1 };
}

/** Bounds of several islands */
export function boundsOf(list: Island[]) {
  return {
    x0: Math.min(...list.map((i) => i.x0)), y0: Math.min(...list.map((i) => i.y0)),
    x1: Math.max(...list.map((i) => i.x1)), y1: Math.max(...list.map((i) => i.y1)),
  };
}

/** Sorted x positions where the horizontal line at y crosses the rings (inside between pairs, even-odd) */
export function spans(isl: Island, y: number): number[] {
  const xs: number[] = [];
  for (const r of isl.rings) {
    const n = r.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ay = r[2 * i + 1], by = r[2 * j + 1];
      if (ay > y !== by > y) xs.push(r[2 * i] + ((y - ay) * (r[2 * j] - r[2 * i])) / (by - ay));
    }
  }
  return xs.sort((a, b) => a - b);
}

/** Is [a, b] inside one span of the row? */
export function spanHolds(xs: number[], a: number, b: number): boolean {
  for (let k = 0; k + 1 < xs.length; k += 2) if (a >= xs[k] && b <= xs[k + 1]) return true;
  return false;
}

/**
 * Point test for an island, fast for many points: the edges are sorted into horizontal bands.
 */
export function insideTest(isl: Island): (x: number, y: number) => boolean {
  const edges: number[] = [];
  for (const r of isl.rings) {
    const n = r.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      edges.push(r[2 * i], r[2 * i + 1], r[2 * j], r[2 * j + 1]);
    }
  }
  const bands = Math.max(1, Math.min(512, Math.ceil(edges.length / 16)));
  const h = Math.max((isl.y1 - isl.y0) / bands, 1e-9);
  const rows: number[][] = Array.from({ length: bands }, () => []);
  const band = (y: number) => Math.min(bands - 1, Math.max(0, Math.floor((y - isl.y0) / h)));
  for (let k = 0; k < edges.length / 4; k++) {
    const a = band(Math.min(edges[4 * k + 1], edges[4 * k + 3])), b = band(Math.max(edges[4 * k + 1], edges[4 * k + 3]));
    for (let j = a; j <= b; j++) rows[j].push(k);
  }
  return (x, y) => {
    if (x < isl.x0 || x > isl.x1 || y < isl.y0 || y > isl.y1) return false;
    let c = false;
    for (const k of rows[band(y)]) {
      const ax = edges[4 * k], ay = edges[4 * k + 1], bx = edges[4 * k + 2], by = edges[4 * k + 3];
      if (ay > y !== by > y && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) c = !c;
    }
    return c;
  };
}

/** Split a polyline [x0, y0, …] where it leaves the area (tested every `step` mm); keeps a little over the edge */
export function roughClip(pts: number[], inside: (x: number, y: number) => boolean, step: number): number[][] {
  const out: number[][] = [];
  let cur: number[] = [];
  const end = () => {
    if (cur.length >= 4) out.push(cur);
    cur = [];
  };
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i], ay = pts[i + 1], bx = pts[i + 2], by = pts[i + 3];
    const k = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let j = 0; j < k; j++) {
      const x = ax + ((bx - ax) * (j + 0.5)) / k, y = ay + ((by - ay) * (j + 0.5)) / k;
      const p0x = ax + ((bx - ax) * j) / k, p0y = ay + ((by - ay) * j) / k;
      const p1x = ax + ((bx - ax) * (j + 1)) / k, p1y = ay + ((by - ay) * (j + 1)) / k;
      if (inside(x, y) || inside(p0x, p0y) || inside(p1x, p1y)) {
        if (!cur.length) cur.push(p0x, p0y);
        cur.push(p1x, p1y);
      } else end();
    }
  }
  end();
  return out.map(dropCollinear);
}

/** Drop points that lie on the line between their neighbours (keeps answers small) */
export function dropCollinear(p: number[]): number[] {
  if (p.length <= 4) return p;
  const out = [p[0], p[1]];
  for (let i = 2; i + 2 < p.length; i += 2) {
    const ax = out[out.length - 2], ay = out[out.length - 1];
    const cross = (p[i] - ax) * (p[i + 3] - ay) - (p[i + 1] - ay) * (p[i + 2] - ax);
    if (Math.abs(cross) > 1e-9) out.push(p[i], p[i + 1]);
  }
  out.push(p[p.length - 2], p[p.length - 1]);
  return out;
}

/** Seeded random numbers 0 … 1 (mulberry32): the same seed gives the same pattern */
export function random(seed: number): () => number {
  let a = (seed | 0) ^ 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Points the answer may hold; finer settings get an error instead of a stalled job */
export const MAX_POINTS = 900_000;

/** Chaikin corner cutting of a closed loop (first point = last point) */
export function smoothLoop(p: number[], iterations = 2): number[] {
  let pts = p.slice(0, -2);
  for (let it = 0; it < iterations; it++) {
    const n = pts.length / 2;
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = pts[2 * i], ay = pts[2 * i + 1], bx = pts[2 * j], by = pts[2 * j + 1];
      out.push(0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by, 0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by);
    }
    pts = out;
  }
  return [...pts, pts[0], pts[1]];
}
