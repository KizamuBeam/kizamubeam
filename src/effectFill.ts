// Effect fill (#639): a fill layer follows the path of a fill pattern (a plugin of type "fill": maze, Hilbert curve,
// spiral, …) instead of scanning line by line, optionally with the power varied along the path. This module holds
// the geometry the job needs around the plugin answer: clipping the paths to the areas (plugins may draw over the
// edge), ordering them, and the power along them. No DOM, no editor: the job and the Node tests use it as it is.
import type { EffectFill, Pt } from './model';

/** A path of a fill pattern: points [x0, y0, x1, y1, …] in mm, optional power weight 0 … 1 per point */
export interface FillPath {
  pts: number[];
  w?: number[];
}

/** What a pattern gets: islands (outline and holes, each [x0, y0, …] in mm), interval in mm, seed */
export interface FillRequest {
  areas: number[][][];
  interval: number;
  seed: number;
}

/** Computes a pattern: its paths, or an error message in the interface language */
export type EffectFillSource = (pattern: string, params: EffectFill['params'], req: FillRequest) => Promise<{ paths: FillPath[] } | { error: string }>;

let source: EffectFillSource | null = null;
/** The app (src/plugins/fills.ts) and tests set where patterns are computed; without one, effect fills fall back */
export const setEffectFillSource = (s: EffectFillSource | null) => void (source = s);
export const effectFillSource = () => source;

/** A clipped path ready for output: points and the pattern's weight per point */
export interface WeightedPath {
  pts: Pt[];
  w: number[];
}

const EPS = 1e-9;

/**
 * Clip paths to the area of the rings (even-odd over all rings; the islands of one fill do not overlap). Pieces
 * outside are dropped, weights are interpolated at the cuts. Patterns may draw over the bounding box and leave
 * the clipping to the app.
 */
export function clipFillPaths(paths: FillPath[], rings: Pt[][], minLen = 0.02): WeightedPath[] {
  // Edges and a grid over them for the crossings, bands of rows for the inside test
  const ex: number[] = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length];
      if (a.x === b.x && a.y === b.y) continue;
      ex.push(a.x, a.y, b.x, b.y);
      x0 = Math.min(x0, a.x); y0 = Math.min(y0, a.y); x1 = Math.max(x1, a.x); y1 = Math.max(y1, a.y);
    }
  }
  const n = ex.length / 4;
  if (!n) return [];
  const g = Math.max(8, Math.min(256, Math.ceil(Math.sqrt(n))));
  const cw = Math.max((x1 - x0) / g, 1e-6), chh = Math.max((y1 - y0) / g, 1e-6);
  const cells: number[][] = Array.from({ length: g * g }, () => []);
  const rows: number[][] = Array.from({ length: g }, () => []);
  const cx = (x: number) => Math.min(g - 1, Math.max(0, Math.floor((x - x0) / cw)));
  const cy = (y: number) => Math.min(g - 1, Math.max(0, Math.floor((y - y0) / chh)));
  for (let k = 0; k < n; k++) {
    const ax = ex[4 * k], ay = ex[4 * k + 1], bx = ex[4 * k + 2], by = ex[4 * k + 3];
    const i0 = cx(Math.min(ax, bx)), i1 = cx(Math.max(ax, bx)), j0 = cy(Math.min(ay, by)), j1 = cy(Math.max(ay, by));
    for (let j = j0; j <= j1; j++) {
      rows[j].push(k);
      for (let i = i0; i <= i1; i++) cells[j * g + i].push(k);
    }
  }
  const inside = (px: number, py: number) => {
    if (px < x0 || px > x1 || py < y0 || py > y1) return false;
    let c = false;
    for (const k of rows[cy(py)]) {
      const ax = ex[4 * k], ay = ex[4 * k + 1], bx = ex[4 * k + 2], by = ex[4 * k + 3];
      if (ay > py !== by > py && px < ax + ((py - ay) * (bx - ax)) / (by - ay)) c = !c;
    }
    return c;
  };
  const stamp = new Int32Array(n).fill(-1);
  let tick = 0;
  /** Parameters t in (0, 1) where the segment crosses an edge */
  const cuts = (ax: number, ay: number, bx: number, by: number): number[] => {
    const out: number[] = [];
    if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1 || Math.max(ay, by) < y0 || Math.min(ay, by) > y1) return out;
    tick++;
    const dx = bx - ax, dy = by - ay;
    const i0 = cx(Math.min(ax, bx)), i1 = cx(Math.max(ax, bx)), j0 = cy(Math.min(ay, by)), j1 = cy(Math.max(ay, by));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++)
        for (const k of cells[j * g + i]) {
          if (stamp[k] === tick) continue;
          stamp[k] = tick;
          const px = ex[4 * k], py = ex[4 * k + 1], qx = ex[4 * k + 2] - px, qy = ex[4 * k + 3] - py;
          const den = dx * qy - dy * qx;
          if (Math.abs(den) < EPS) continue;
          const t = ((px - ax) * qy - (py - ay) * qx) / den;
          const u = ((px - ax) * dy - (py - ay) * dx) / den;
          if (t > EPS && t < 1 - EPS && u >= -EPS && u <= 1 + EPS) out.push(t);
        }
    return out.sort((a, b) => a - b);
  };
  const out: WeightedPath[] = [];
  for (const p of paths) {
    const m = p.pts.length / 2;
    let cur: WeightedPath | null = null;
    const flush = () => {
      if (cur && cur.pts.length > 1) {
        let len = 0;
        for (let i = 1; i < cur.pts.length; i++) len += Math.hypot(cur.pts[i].x - cur.pts[i - 1].x, cur.pts[i].y - cur.pts[i - 1].y);
        if (len >= minLen) out.push(cur);
      }
      cur = null;
    };
    for (let i = 0; i + 1 < m; i++) {
      const ax = p.pts[2 * i], ay = p.pts[2 * i + 1], bx = p.pts[2 * i + 2], by = p.pts[2 * i + 3];
      const wa = p.w?.[i] ?? 1, wb = p.w?.[i + 1] ?? 1;
      if (ax === bx && ay === by) continue;
      const ts = [0, ...cuts(ax, ay, bx, by), 1];
      for (let k = 0; k + 1 < ts.length; k++) {
        const ta = ts[k], tb = ts[k + 1];
        if (tb - ta < EPS) continue;
        const tm = (ta + tb) / 2;
        if (!inside(ax + (bx - ax) * tm, ay + (by - ay) * tm)) {
          flush();
          continue;
        }
        const at = (t: number) => ({ x: ax + (bx - ax) * t, y: ay + (by - ay) * t });
        if (!cur) cur = { pts: [at(ta)], w: [wa + (wb - wa) * ta] };
        cur.pts.push(at(tb));
        cur.w.push(wa + (wb - wa) * tb);
      }
    }
    flush();
  }
  return out;
}

/**
 * Order the pieces: always the nearest next (start or end, an open piece may run backwards), starting at `from`.
 * Greedy, for up to a few thousand pieces; beyond that the pattern's own order stays.
 */
export function orderFillPaths(list: WeightedPath[], from: Pt): WeightedPath[] {
  if (list.length < 2 || list.length > 5000) return list;
  const done = new Uint8Array(list.length);
  const out: WeightedPath[] = [];
  let cur = from;
  for (let k = 0; k < list.length; k++) {
    let bi = -1, bd = Infinity, rev = false;
    for (let i = 0; i < list.length; i++) {
      if (done[i]) continue;
      const p = list[i].pts;
      const a = (p[0].x - cur.x) ** 2 + (p[0].y - cur.y) ** 2;
      const b = (p[p.length - 1].x - cur.x) ** 2 + (p[p.length - 1].y - cur.y) ** 2;
      if (a < bd) [bd, bi, rev] = [a, i, false];
      if (b < bd) [bd, bi, rev] = [b, i, true];
    }
    done[bi] = 1;
    const p = rev ? { pts: [...list[bi].pts].reverse(), w: [...list[bi].w].reverse() } : list[bi];
    out.push(p);
    cur = p.pts[p.pts.length - 1];
  }
  return out;
}

/** Smooth value noise 0 … 1 on a grid of cells, from the seed */
function valueNoise(seed: number) {
  const hash = (i: number, j: number) => {
    let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967295;
  };
  const s = (t: number) => t * t * (3 - 2 * t);
  const one = (x: number, y: number) => {
    const i = Math.floor(x), j = Math.floor(y);
    const fx = s(x - i), fy = s(y - j);
    const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
  // Two octaves, stretched to use most of 0 … 1
  return (x: number, y: number) => Math.min(1, Math.max(0, ((one(x, y) * 2 + one(x * 2.13 + 17.1, y * 2.13 + 3.7)) / 3 - 0.5) * 1.6 + 0.5));
}

/** Bounds of points */
export function boundsOfRings(rings: Pt[][]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rings) for (const p of r) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return { x0, y0, x1, y1 };
}

/**
 * Modulation 0 … 1 at a point (x, y) after `len` mm of lasered path, or null without modulation.
 * bounds: the area of the fill (centre for rings, extent for the gradient).
 */
export function effectModulation(ef: Pick<EffectFill, 'mod' | 'modSize' | 'modAngle' | 'seed'>, bounds: { x0: number; y0: number; x1: number; y1: number }): ((x: number, y: number, len: number) => number) | null {
  const size = Math.max(0.1, ef.modSize);
  switch (ef.mod) {
    case 'noise': {
      const nz = valueNoise(ef.seed);
      return (x, y) => nz(x / size, y / size);
    }
    case 'pulse':
      return (_x, _y, len) => 0.5 - 0.5 * Math.cos((2 * Math.PI * len) / size);
    case 'radial': {
      const mx = (bounds.x0 + bounds.x1) / 2, my = (bounds.y0 + bounds.y1) / 2;
      return (x, y) => 0.5 + 0.5 * Math.cos((2 * Math.PI * Math.hypot(x - mx, y - my)) / size);
    }
    case 'gradient': {
      const a = (ef.modAngle * Math.PI) / 180, ux = Math.cos(a), uy = Math.sin(a);
      const ds = [bounds.x0 * ux + bounds.y0 * uy, bounds.x1 * ux + bounds.y0 * uy, bounds.x0 * ux + bounds.y1 * uy, bounds.x1 * ux + bounds.y1 * uy];
      const lo = Math.min(...ds), hi = Math.max(...ds);
      return (x, y) => (hi - lo > EPS ? (x * ux + y * uy - lo) / (hi - lo) : 1);
    }
  }
  return null;
}

/** Spacing of the points along a path that carries a varying power */
export const modStep = (ef: Pick<EffectFill, 'mod' | 'modSize'>, bounds: { x0: number; y0: number; x1: number; y1: number }) =>
  ef.mod === 'gradient' ? Math.min(2, Math.max(0.2, Math.max(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0) / 100)) : Math.min(2, Math.max(0.1, ef.modSize / 12));

/**
 * The points and the power of every segment of a path (s[i] = power from pts[i] to pts[i + 1], 0 … 1): pattern
 * weight times modulation between min and max power, in 1 % steps. Long segments are split so the power can
 * change along them; neighbouring segments in one line with the same power are joined again.
 * `len` carries the lasered length over all paths (pulse runs on from path to path).
 */
export function powerAlong(path: WeightedPath, sMin: number, sMax: number, mod: ((x: number, y: number, len: number) => number) | null, step: number, len: { v: number }): { pts: Pt[]; s: number[] } {
  const varying = !!mod || path.w.some((w) => w !== 1);
  if (!varying) {
    for (let i = 1; i < path.pts.length; i++) len.v += Math.hypot(path.pts[i].x - path.pts[i - 1].x, path.pts[i].y - path.pts[i - 1].y);
    return { pts: path.pts, s: path.pts.slice(1).map(() => sMax) };
  }
  const pts: Pt[] = [path.pts[0]];
  const s: number[] = [];
  const q = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
  for (let i = 1; i < path.pts.length; i++) {
    const a = path.pts[i - 1], b = path.pts[i];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const k = mod ? Math.max(1, Math.ceil(d / step)) : 1;
    for (let j = 1; j <= k; j++) {
      const t0 = (j - 1) / k, t1 = j / k, tm = (t0 + t1) / 2;
      const x = a.x + (b.x - a.x) * tm, y = a.y + (b.y - a.y) * tm;
      const w = path.w[i - 1] + (path.w[i] - path.w[i - 1]) * tm;
      const m = (mod ? mod(x, y, len.v + (d * tm)) : 1) * w;
      const sv = q(sMin + (sMax - sMin) * m);
      const p = { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1 };
      // Join with the previous segment when it has the same power and runs on in the same direction
      const n = pts.length;
      if (j > 1 && s.length && s[s.length - 1] === sv && n >= 2) {
        pts[n - 1] = p;
      } else {
        pts.push(p);
        s.push(sv);
      }
    }
    len.v += d;
  }
  return { pts, s };
}
