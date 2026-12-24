// Pass-through mode ("run in sections"): lasering a design that is longer than the work area on a machine with a
// pass-through opening. The job is computed once for the whole design, then cut into sections along the feed axis.
// Each section is moved into the same window on the bed; between sections the material is pushed on by exactly
// the section length. Optional registration crosses near the trailing edge of each section let the next section
// be re-aligned (offset and rotation) after the push.
// Core without DOM; the dialog lives in passThroughDialog.ts.
import { convexHull, Job, Moves, MOVE_TRAVEL } from './gcode';
import { apply, IDENT, Mat, mul, translate } from './mat';
import { newId, Obj, Pt } from './model';

/** Feed axis in design coordinates (y points down on the canvas, i.e. towards the front of the machine) */
export type FeedAxis = 'x' | 'y';
/** +1: section 2 follows section 1 in +axis direction (right or front), the material is pushed the other way */
export type FeedDir = 1 | -1;

export interface PassSettings {
  axis: FeedAxis;
  dir: FeedDir;
  /** Section length = feed distance between two sections (mm) */
  length: number;
  /** Engrave registration crosses near the trailing edge of each section (except the last) */
  marks: boolean;
  /** Arm length of a cross (mm) */
  markSize: number;
  /** Distance of the crosses from the trailing edge, inside the section (mm) */
  markInset: number;
  /** Gap between the design and the crosses across the feed axis (mm) */
  markGap: number;
  /** Layer the crosses are lasered with (its own settings apply, it should be a line layer with low power) */
  markLayer: number;
}

export const DEFAULT_PASS: PassSettings = { axis: 'y', dir: 1, length: 0, marks: true, markSize: 6, markInset: 6, markGap: 5, markLayer: 0 };

/** Box in design coordinates */
export interface DBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PassPlan {
  axis: FeedAxis;
  dir: FeedDir;
  length: number;
  /** Extent of the laser paths along the feed axis (design coordinates) */
  b0: number;
  b1: number;
  /** Extent across the feed axis */
  a0: number;
  a1: number;
  /** Number of sections */
  n: number;
  /** Problems that prevent running (text keys are resolved by the dialog) */
  problems: PassProblem[];
}

export type PassProblem =
  | { kind: 'length' }
  | { kind: 'window'; need: number; bed: number }
  | { kind: 'across'; need: number; bed: number }
  | { kind: 'start'; at: number }
  | { kind: 'markRoom'; need: number }
  | { kind: 'markLength' };

/** Bed length along the feed axis and across it */
export const bedAlong = (axis: FeedAxis, bed: { w: number; h: number }) => (axis === 'x' ? bed.w : bed.h);
export const bedAcross = (axis: FeedAxis, bed: { w: number; h: number }) => (axis === 'x' ? bed.h : bed.w);

/** Unit vector of the feed direction in design coordinates */
export const feedVec = (s: Pick<PassSettings, 'axis' | 'dir'>): Pt => (s.axis === 'x' ? { x: s.dir, y: 0 } : { x: 0, y: s.dir });

/** Design box of the laser paths of a job (job.bounds is in bed coordinates, y up; absolute start only) */
export function jobDesignBox(job: Job, bedH: number): DBox | null {
  const b = job.bounds;
  if (!b || !isFinite(b.x0)) return null;
  return { x: b.x0 - job.offset.x, y: bedH - (b.y1 - job.offset.y), w: b.x1 - b.x0, h: b.y1 - b.y0 };
}

/** Largest sensible section length: from the start of the design to the end of the bed */
export function maxLength(box: DBox, s: Pick<PassSettings, 'axis' | 'dir'>, bed: { w: number; h: number }): number {
  const len = bedAlong(s.axis, bed);
  const lo = s.axis === 'x' ? box.x : box.y;
  const hi = lo + (s.axis === 'x' ? box.w : box.h);
  return Math.max(0, Math.min(len, s.dir > 0 ? len - lo : hi));
}

/** Split a design box into sections and check that each section fits the window on the bed */
export function planSections(box: DBox, s: PassSettings, bed: { w: number; h: number }): PassPlan {
  const along = s.axis === 'x' ? [box.x, box.x + box.w] : [box.y, box.y + box.h];
  const across = s.axis === 'x' ? [box.y, box.y + box.h] : [box.x, box.x + box.w];
  const [b0, b1] = along;
  const L = s.length;
  const problems: PassProblem[] = [];
  const n = L > 0 ? Math.max(1, Math.ceil((b1 - b0) / L - 1e-6)) : 1;
  if (!(L > 0)) problems.push({ kind: 'length' });
  const bl = bedAlong(s.axis, bed);
  const e = 0.01;
  // Window on the bed: where every section lands
  const w0 = s.dir > 0 ? b0 : b1 - Math.min(L, b1 - b0);
  const w1 = s.dir > 0 ? b0 + Math.min(L, b1 - b0) : b1;
  if (w0 < -e) problems.push({ kind: 'start', at: w0 });
  if (w1 > bl + e) problems.push({ kind: 'window', need: w1, bed: bl });
  const ba = bedAcross(s.axis, bed);
  if (across[0] < -e || across[1] > ba + e) problems.push({ kind: 'across', need: across[1] - across[0], bed: ba });
  if (s.marks && n > 1) {
    if (s.markInset + s.markSize / 2 >= L) problems.push({ kind: 'markLength' });
    // After the push the crosses sit markInset before the window, which must still be on the bed
    const room = s.dir > 0 ? b0 : bl - b1;
    const need = s.markInset + s.markSize / 2;
    if (room < need - e) problems.push({ kind: 'markRoom', need });
  }
  return { axis: s.axis, dir: s.dir, length: L, b0, b1, a0: across[0], a1: across[1], n, problems };
}

/** Range of section k along the feed axis (design coordinates); the first and last are open to the outside */
export function sectionRange(p: PassPlan, k: number): [number, number] {
  const first = k === 0,
    last = k === p.n - 1;
  if (p.dir > 0) return [first ? -Infinity : p.b0 + k * p.length, last ? Infinity : p.b0 + (k + 1) * p.length];
  return [last ? -Infinity : p.b1 - (k + 1) * p.length, first ? Infinity : p.b1 - k * p.length];
}

/** Which section a feed coordinate belongs to: each point exactly one (half-open), clamped to the first/last */
export function sectionOf(p: PassPlan, c: number): number {
  const raw = p.dir > 0 ? Math.floor((c - p.b0) / p.length) : Math.ceil((p.b1 - c) / p.length) - 1;
  return Math.max(0, Math.min(p.n - 1, raw));
}

/** Shift (design coordinates) that brings section k into the window of section 1 */
export function sectionShift(p: PassPlan, k: number): Pt {
  const d = -p.dir * k * p.length;
  return p.axis === 'x' ? { x: d, y: 0 } : { x: 0, y: d };
}

/** Centres of the registration crosses of section k (design coordinates, before the shift); none for the last */
export function markCenters(p: PassPlan, s: PassSettings, k: number, bed: { w: number; h: number }): Pt[] {
  if (!s.marks || k >= p.n - 1) return [];
  const edge = p.dir > 0 ? p.b0 + (k + 1) * p.length : p.b1 - (k + 1) * p.length;
  const c = edge - p.dir * s.markInset;
  const half = s.markSize / 2;
  const ba = bedAcross(p.axis, bed);
  const clamp = (v: number) => Math.min(ba - half, Math.max(half, v));
  const off = s.markGap + half;
  const across = [clamp(p.a0 - off), clamp(p.a1 + off)];
  return across.map((a) => (p.axis === 'x' ? { x: c, y: a } : { x: a, y: c }));
}

/** Do the crosses lie inside the design across the feed axis (no room beside it on the bed)? */
export function marksInDesign(p: PassPlan, s: PassSettings, bed: { w: number; h: number }): boolean {
  const ms = markCenters(p, s, 0, bed);
  const half = s.markSize / 2;
  return ms.some((m) => {
    const a = p.axis === 'x' ? m.y : m.x;
    return a + half > p.a0 && a - half < p.a1;
  });
}

/** A registration cross as an object on the given layer (two open lines, lasered with the layer's settings) */
export function crossObj(c: Pt, size: number, layer: number, name: string): Obj {
  const r = size / 2;
  return {
    id: newId(),
    m: [1, 0, 0, 1, c.x, c.y],
    layer,
    name,
    shape: {
      kind: 'path',
      subs: [
        { nodes: [{ x: -r, y: 0 }, { x: r, y: 0 }], closed: false },
        { nodes: [{ x: 0, y: -r }, { x: 0, y: r }], closed: false },
      ],
    },
  };
}

/**
 * Where the crosses of section k should be found before section k + 1 is run: where they were lasered
 * (after the shift into the window and the correction of section k), moved on by one section length.
 */
export function expectedMarks(p: PassPlan, s: PassSettings, k: number, corr: Mat, bed: { w: number; h: number }): Pt[] {
  const sh = sectionShift(p, k);
  const push = sectionShift(p, 1);
  return markCenters(p, s, k, bed).map((m) => {
    const q = apply(corr, m.x + sh.x, m.y + sh.y);
    return { x: q.x + push.x, y: q.y + push.y };
  });
}

/** y flip between design (y down) and bed/machine coordinates (y up) */
const flip = (h: number): Mat => [1, 0, 0, -1, 0, h];

/**
 * Matrix from the moves of the whole job (bed coordinates, y up) to the moves of section k:
 * into the design, shift into the window, apply the correction (design coordinates), back to the bed.
 */
export function sectionMatrix(p: PassPlan, k: number, corr: Mat, bedH: number): Mat {
  const sh = sectionShift(p, k);
  return mul(flip(bedH), mul(corr, mul(translate(sh.x, sh.y), flip(bedH))));
}

/**
 * Moves of section k: every lasered piece of the job whose middle lies in the section, clipped exactly at the
 * section borders (nothing is lasered twice, nothing is left out), transformed by m (see sectionMatrix).
 * Rapids are replaced by one rapid to the start of each piece. bedH converts the y of the moves into design y.
 */
export function sectionMoves(mv: Moves, p: PassPlan, k: number, m: Mat, bedH: number): Moves {
  const out = new Moves(mv.x0, mv.y0);
  const feed = (x: number, y: number) => (p.axis === 'x' ? x : bedH - y);
  const [lo, hi] = sectionRange(p, k);
  let px = mv.x0,
    py = mv.y0;
  let penX = NaN,
    penY = NaN;
  let pending: string[] = [];
  let lastFeed = -1;
  for (let i = 0; i < mv.n; i++) if (mv.f[i] > 0) lastFeed = i;
  let endsAtJobEnd = false;
  for (let i = 0; i < mv.n; i++) {
    const qx = mv.x[i],
      qy = mv.y[i];
    const code = mv.code.get(i);
    if (code) pending.push(...code);
    if (mv.f[i] > 0) {
      const ca = feed(px, py),
        cb = feed(qx, qy);
      let t0 = 0,
        t1 = 1;
      if (Math.abs(cb - ca) < 1e-12) {
        if (sectionOf(p, ca) !== k) t1 = -1;
      } else {
        const u0 = (lo - ca) / (cb - ca),
          u1 = (hi - ca) / (cb - ca);
        t0 = Math.max(0, Math.min(u0, u1));
        t1 = Math.min(1, Math.max(u0, u1));
        if (t1 - t0 > 1e-12 && sectionOf(p, ca + ((t0 + t1) / 2) * (cb - ca)) !== k) t1 = -1;
      }
      if (t1 - t0 > 1e-12) {
        const ax = px + (qx - px) * t0,
          ay = py + (qy - py) * t0;
        const bx = px + (qx - px) * t1,
          by = py + (qy - py) * t1;
        out.zCur = mv.z[i];
        if (!(Math.abs(ax - penX) <= 1e-9 && Math.abs(ay - penY) <= 1e-9)) {
          const a = apply(m, ax, ay);
          out.push(a.x, a.y, 0, 0, mv.layer[i], MOVE_TRAVEL, mv.sub[i]);
        }
        if (pending.length) {
          out.code.set(out.n, [...(out.code.get(out.n) ?? []), ...pending]);
          pending = [];
        }
        const b = apply(m, bx, by);
        out.push(b.x, b.y, mv.f[i], mv.s[i], mv.layer[i], mv.cls[i], mv.sub[i]);
        if (t0 === 0) {
          out.dwell[out.n - 1] = mv.dwell[i];
          out.dwellS[out.n - 1] = mv.dwellS[i];
          out.dwellOutgoing[out.n - 1] = mv.dwellOutgoing[i];
        }
        penX = bx;
        penY = by;
        endsAtJobEnd = i === lastFeed && t1 === 1;
      }
    }
    px = qx;
    py = qy;
  }
  out.dwellTrailing = endsAtJobEnd ? mv.dwellTrailing : null;
  out.codeEnd = [...pending, ...mv.codeEnd];
  return out;
}

/** The job of section k: moves as in sectionMoves, bounds, travel and hull recomputed */
export function sectionJob(job: Job, p: PassPlan, k: number, corr: Mat, bedH: number): Job {
  const m = sectionMatrix(p, k, corr, bedH);
  const mv = sectionMoves(job.moves, p, k, m, bedH);
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const tr = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const add = (bx: typeof b, x: number, y: number) => {
    bx.x0 = Math.min(bx.x0, x);
    bx.y0 = Math.min(bx.y0, y);
    bx.x1 = Math.max(bx.x1, x);
    bx.y1 = Math.max(bx.y1, y);
  };
  const burnPts: Pt[] = [];
  for (let i = 0; i < mv.n; i++) {
    add(tr, mv.x[i], mv.y[i]);
    if (mv.f[i] > 0 && mv.s[i] > 0) {
      const sx = i ? mv.x[i - 1] : mv.x0,
        sy = i ? mv.y[i - 1] : mv.y0;
      add(b, sx, sy);
      add(b, mv.x[i], mv.y[i]);
      burnPts.push({ x: sx, y: sy }, { x: mv.x[i], y: mv.y[i] });
    }
  }
  const fin = (bx: typeof b) => (isFinite(bx.x0) ? bx : null);
  return { ...job, moves: mv, bounds: fin(b), travel: fin(tr), hull: convexHull(burnPts), dedup: undefined, steps: undefined };
}

/** Nothing lasered in this section? (e.g. a gap in the design) */
export function emptySection(job: Job): boolean {
  return !job.bounds;
}

/** Identity correction */
export const NO_CORR: Mat = IDENT;
