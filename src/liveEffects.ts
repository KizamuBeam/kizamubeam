// Live effects: changes an effect object carries without its source being altered. They are applied in order
// to the source outline every time the source or a setting changes, so they can be tweaked, switched off,
// reordered or removed at any time, then applied for good („Anwenden“) when final.
//
// Effect set and default settings follow EtchRay (crates/er-doc/src/effects.rs, © Walter Senekal,
// https://github.com/waltersenekal/EtchRay, GPL-3.0-or-later), written anew in TypeScript on top of
// KizamuBeam's own geometry (Clipper offset, corner tool, warp, curve fitting).
//
// Pure geometry without DOM access: all outlines in mm of the effect object's frame.
import ClipperLib from 'clipper-lib';
import type { CornerMode, FxWarpKind, LiveEffect, LiveEffectType, Node, Obj, Pt, SubPath } from './model';
import { apply, IDENT, type Mat } from './mat';
import { execute, FLATTEN_TOL, flattenSub, Paths, pathsToSubs, SCALE } from './clip';
import { fitPolyline } from './fit';
import { cornerSub, isCorner } from './corners';
import { subsBox, warpFn, warpSubs, WARP_KINDS } from './warp';
import { t } from './i18n';

const { ClipType, PolyFillType, ClipperOffset, JoinType, EndType } = ClipperLib;

export const FX_TYPES: LiveEffectType[] = ['offset', 'corners', 'warp', 'simplify', 'smooth', 'radial', 'envelope', 'blend'];
/** Effects that can be added to a single object (blend needs a second outline, see addLiveEffect) */
export const FX_ADDABLE: LiveEffectType[] = ['offset', 'corners', 'warp', 'simplify', 'smooth', 'radial', 'envelope'];
/** At most this many effects per object */
export const FX_MAX = 32;
export const FX_LIMITS = {
  dist: 500,
  radius: 500,
  tol: 50,
  copies: 360,
  steps: 200,
  grid: 8,
};

export function fxLabel(type: LiveEffectType): string {
  switch (type) {
    case 'offset': return t('Offset|Effekt');
    case 'corners': return t('Ecken');
    case 'warp': return t('Verformen');
    case 'simplify': return t('Vereinfachen');
    case 'smooth': return t('Glätten');
    case 'radial': return t('Radiale Wiederholung');
    case 'envelope': return t('Hülle');
    case 'blend': return t('Überblenden');
  }
}

/** A new effect with its starting settings (blend: end outline given by the caller) */
export function defaultLiveEffect(type: LiveEffectType, end: SubPath[] = []): LiveEffect {
  switch (type) {
    case 'offset': return { type, d: 1, join: 'round' };
    case 'corners': return { type, r: 2, mode: 'round' };
    case 'warp': return { type, kind: 'arc', amount: 30, vertical: false };
    case 'simplify': return { type, tol: 0.1 };
    case 'smooth': return { type, tol: 0.2, corners: true };
    case 'radial': return { type, copies: 8, radius: 20, weld: false };
    case 'envelope': return envelopeEffect(2, 2);
    case 'blend': return { type, steps: 5, end };
  }
}

/** An envelope with every handle in its place */
export function envelopeEffect(cols: number, rows: number): LiveEffect & { type: 'envelope' } {
  return { type: 'envelope', cols, rows, moves: Array.from({ length: (cols + 1) * (rows + 1) }, () => [0, 0] as [number, number]) };
}

// ---------- reading stored effects ----------

const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const int = (v: unknown, d: number, lo: number, hi: number) => Math.round(num(v, d, lo, hi));
const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d);
const CORNER_MODES: CornerMode[] = ['round', 'inverse', 'chamfer'];
const JOINS = ['round', 'miter', 'square'] as const;

function cleanSubs(v: unknown, maxNodes = 200000): SubPath[] {
  if (!Array.isArray(v)) return [];
  const out: SubPath[] = [];
  let count = 0;
  const pt = (p: unknown): Pt | undefined => {
    const q = p as Pt | undefined;
    return q && Number.isFinite(q.x) && Number.isFinite(q.y) && Math.abs(q.x) < 1e6 && Math.abs(q.y) < 1e6 ? { x: q.x, y: q.y } : undefined;
  };
  for (const s of v) {
    if (!s || !Array.isArray(s.nodes)) continue;
    const nodes: Node[] = [];
    for (const n of s.nodes) {
      if (++count > maxNodes) return out;
      const p = pt(n);
      if (!p) continue;
      const node: Node = p;
      const ci = pt(n.cin), co = pt(n.cout);
      if (ci) node.cin = ci;
      if (co) node.cout = co;
      if (n.smooth === true) node.smooth = true;
      nodes.push(node);
    }
    if (nodes.length) out.push({ closed: s.closed === true, nodes });
  }
  return out;
}

/**
 * Effect list from a file: known effects with their values in range, unknown ones (from a newer version) kept as
 * they are so saving again doesn't lose them (they are skipped when applying).
 */
export function cleanLiveEffects(v: unknown): LiveEffect[] {
  if (!Array.isArray(v)) return [];
  const out: LiveEffect[] = [];
  for (const raw of v.slice(0, FX_MAX)) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const off = r.off === true ? { off: true } : {};
    const L = FX_LIMITS;
    switch (r.type) {
      case 'offset': out.push({ type: 'offset', d: num(r.d, 1, -L.dist, L.dist), join: oneOf(r.join, JOINS, 'round'), ...off }); break;
      case 'corners': out.push({ type: 'corners', r: num(r.r, 2, 0, L.radius), mode: oneOf(r.mode, CORNER_MODES, 'round'), ...off }); break;
      case 'warp': out.push({ type: 'warp', kind: oneOf(r.kind, WARP_KINDS as FxWarpKind[], 'arc'), amount: num(r.amount, 30, -100, 100), vertical: r.vertical === true, ...off }); break;
      case 'simplify': out.push({ type: 'simplify', tol: num(r.tol, 0.1, 0.001, L.tol), ...off }); break;
      case 'smooth': out.push({ type: 'smooth', tol: num(r.tol, 0.2, 0.001, L.tol), corners: r.corners !== false, ...off }); break;
      case 'radial': out.push({ type: 'radial', copies: int(r.copies, 8, 2, L.copies), radius: num(r.radius, 20, -L.radius * 10, L.radius * 10), weld: r.weld === true, ...off }); break;
      case 'envelope': {
        const cols = int(r.cols, 2, 1, L.grid), rows = int(r.rows, 2, 1, L.grid);
        const e = envelopeEffect(cols, rows);
        if (Array.isArray(r.moves)) r.moves.slice(0, e.moves.length).forEach((m, i) => {
          if (Array.isArray(m)) e.moves[i] = [num(m[0], 0, -10, 10), num(m[1], 0, -10, 10)];
        });
        out.push({ ...e, ...off });
        break;
      }
      case 'blend': out.push({ type: 'blend', steps: int(r.steps, 5, 1, L.steps), end: cleanSubs(r.end), ...off }); break;
      default:
        if (typeof r.type === 'string') out.push(structuredClone(r) as unknown as LiveEffect);
    }
  }
  return out;
}

/**
 * Effect object from a file: effects in range; a missing or broken source leaves an ordinary path with the stored
 * result (nothing is lost, the effects just can't be changed any more).
 */
export function cleanFxShape(o: Obj): void {
  const s = o.shape as unknown as Record<string, unknown>;
  const subs = cleanSubs(s.subs);
  const src = s.src as Obj | undefined;
  if (!src || typeof src !== 'object' || !src.shape || typeof src.shape !== 'object' || !Array.isArray(src.m) || src.m.length !== 6) {
    o.shape = { kind: 'path', subs };
    return;
  }
  o.shape = { kind: 'fx', src, fx: cleanLiveEffects(s.fx), subs };
}

// ---------- helpers ----------

/** Outline transformed by m (nodes and handles) */
export function mapSubs(subs: SubPath[], m: Mat): SubPath[] {
  const q = (p: Pt) => apply(m, p.x, p.y);
  return subs.map((sp) => ({
    ...sp,
    nodes: sp.nodes.map((n) => {
      const r: Node = q(n);
      if (n.cin) r.cin = q(n.cin);
      if (n.cout) r.cout = q(n.cout);
      if (n.smooth !== undefined) r.smooth = n.smooth;
      return r;
    }),
  }));
}

const toPts = (p: ClipperLib.Path): Pt[] => p.map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE }));
const flatPts = (sp: SubPath): Pt[] => toPts(flattenSub(sp, IDENT));
const polySub = (pts: Pt[], closed: boolean): SubPath => ({ closed, nodes: pts.map((p) => ({ x: p.x, y: p.y })) });
const closedOf = (subs: SubPath[]) => subs.filter((sp) => sp.closed && sp.nodes.length > 1);
const openOf = (subs: SubPath[]) => subs.filter((sp) => !sp.closed && sp.nodes.length > 1);

function inflate(paths: Paths, delta: number, join: ClipperLib.JoinType, end: ClipperLib.EndType): Paths {
  const co = new ClipperOffset(4, (FLATTEN_TOL / 4) * SCALE);
  co.AddPaths(paths, join, end);
  const out: Paths = [];
  co.Execute(out, delta);
  return out;
}

/** Area of closed outlines: even-odd within (holes like in letters) */
const area = (subs: SubPath[]): Paths => execute(ClipType.ctUnion, closedOf(subs).map((sp) => flattenSub(sp, IDENT)), [], PolyFillType.pftEvenOdd);

// ---------- the effects ----------

function offset(subs: SubPath[], d: number, join: 'round' | 'miter' | 'square'): SubPath[] | null {
  if (Math.abs(d) < 1e-6) return null;
  const jt = join === 'round' ? JoinType.jtRound : join === 'miter' ? JoinType.jtMiter : JoinType.jtSquare;
  const closed = area(subs);
  const out: Paths = closed.length ? inflate(closed, d * SCALE, jt, EndType.etClosedPolygon) : [];
  const open = openOf(subs);
  // Open lines grow into a closed outline round the line; shrinking leaves them as they are
  if (open.length && d > 0) out.push(...inflate(open.map((sp) => flattenSub(sp, IDENT)), d * SCALE, jt, join === 'round' ? EndType.etOpenRound : EndType.etOpenButt));
  const res = pathsToSubs(execute(ClipType.ctUnion, out, [], PolyFillType.pftNonZero));
  if (!res.length) return null;
  return d < 0 ? [...res, ...open] : res;
}

function corners(subs: SubPath[], r: number, mode: CornerMode): SubPath[] | null {
  if (!(r > 0)) return null;
  return subs.map((sp) => {
    const idxs = sp.nodes.map((_, i) => i).filter((i) => isCorner(sp, i));
    return idxs.length ? cornerSub(sp, idxs, mode, r).sub : sp;
  });
}

function warp(subs: SubPath[], kind: FxWarpKind, amount: number, vertical: boolean): SubPath[] | null {
  const box = subsBox(subs);
  if (!box || !amount) return null;
  return warpSubs(subs, warpFn({ kind, amount, vertical }, box), box);
}

/** Douglas–Peucker on a polyline (end points kept) */
function rdp(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const A = pts[a], B = pts[b];
    const dx = B.x - A.x, dy = B.y - A.y, L = Math.hypot(dx, dy);
    let best = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const P = pts[i];
      const d = L < 1e-12 ? Math.hypot(P.x - A.x, P.y - A.y) : Math.abs(dx * (A.y - P.y) - dy * (A.x - P.x)) / L;
      if (d > best) { best = d; idx = i; }
    }
    if (best > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

function simplify(subs: SubPath[], tol: number): SubPath[] {
  return subs.map((sp) => {
    const pts = flatPts(sp);
    if (pts.length < 3) return sp;
    if (!sp.closed) return polySub(rdp(pts, tol), false);
    // Closed: split at the point farthest from the start so both halves keep their shape
    let far = 0, fd = -1;
    pts.forEach((p, i) => { const d = Math.hypot(p.x - pts[0].x, p.y - pts[0].y); if (d > fd) { fd = d; far = i; } });
    const a = rdp(pts.slice(0, far + 1), tol), b = rdp([...pts.slice(far), pts[0]], tol);
    const ring = [...a, ...b.slice(1, -1)];
    return ring.length >= 3 ? polySub(ring, true) : sp;
  });
}

function smooth(subs: SubPath[], tol: number, keepCorners: boolean): SubPath[] {
  return subs.map((sp) => {
    const pts = flatPts(sp);
    if (pts.length < 3) return sp;
    return fitPolyline(pts, sp.closed, tol, keepCorners ? { lineMin: 1e9 } : { cornerDeg: 179, lineMin: 1e9 });
  });
}

function rotateAbout(subs: SubPath[], a: number, c: Pt): SubPath[] {
  const cs = Math.cos(a), sn = Math.sin(a);
  return mapSubs(subs, [cs, sn, -sn, cs, c.x - cs * c.x + sn * c.y, c.y - sn * c.x - cs * c.y]);
}

function radial(subs: SubPath[], copies: number, radius: number, weld: boolean): SubPath[] | null {
  const box = subsBox(subs);
  if (!box || copies < 2) return null;
  // Centre below the middle of the outline (y points down), like the petals of a flower round its heart
  const c = { x: box.x + box.w / 2, y: box.y + box.h / 2 + radius };
  const all: SubPath[][] = [];
  for (let i = 0; i < copies; i++) all.push(i ? rotateAbout(subs, (i * 2 * Math.PI) / copies, c) : subs);
  if (!weld) return all.flat();
  const parts: Paths = all.flatMap((s) => area(s));
  const welded = pathsToSubs(execute(ClipType.ctUnion, parts, [], PolyFillType.pftNonZero));
  return [...welded, ...all.flatMap(openOf)];
}

/** Bilinear map of the envelope grid over box */
export function envelopeFn(e: { cols: number; rows: number; moves: [number, number][] }, box: { x: number; y: number; w: number; h: number }): (p: Pt) => Pt {
  const { cols, rows } = e, w = box.w || 1, h = box.h || 1;
  const P = (i: number, j: number): Pt => {
    const m = e.moves[j * (cols + 1) + i] ?? [0, 0];
    return { x: box.x + (i / cols) * w + m[0] * w, y: box.y + (j / rows) * h + m[1] * h };
  };
  return (p) => {
    const u = ((p.x - box.x) / w) * cols, v = ((p.y - box.y) / h) * rows;
    const i = Math.min(cols - 1, Math.max(0, Math.floor(u))), j = Math.min(rows - 1, Math.max(0, Math.floor(v)));
    const fu = u - i, fv = v - j;
    const a = P(i, j), b = P(i + 1, j), c = P(i, j + 1), d = P(i + 1, j + 1);
    return {
      x: (1 - fv) * ((1 - fu) * a.x + fu * b.x) + fv * ((1 - fu) * c.x + fu * d.x),
      y: (1 - fv) * ((1 - fu) * a.y + fu * b.y) + fv * ((1 - fu) * c.y + fu * d.y),
    };
  };
}

function envelope(subs: SubPath[], e: { cols: number; rows: number; moves: [number, number][] }): SubPath[] | null {
  const box = subsBox(subs);
  if (!box || box.w <= 0 || box.h <= 0 || e.moves.every(([x, y]) => !x && !y)) return null;
  return warpSubs(subs, envelopeFn(e, box), box);
}

/** Polyline resampled to n points evenly along its length (closed: n points round the loop) */
function resample(pts: Pt[], closed: boolean, n: number): Pt[] {
  const ring = closed ? [...pts, pts[0]] : pts;
  const cum = [0];
  for (let i = 1; i < ring.length; i++) cum.push(cum[i - 1] + Math.hypot(ring[i].x - ring[i - 1].x, ring[i].y - ring[i - 1].y));
  const total = cum[cum.length - 1];
  if (total <= 0) return Array.from({ length: n }, () => ({ ...pts[0] }));
  const out: Pt[] = [];
  let k = 1;
  const count = closed ? n : n - 1;
  for (let i = 0; i < n; i++) {
    const s = (i / count) * total;
    while (k < ring.length - 1 && cum[k] < s) k++;
    const seg = cum[k] - cum[k - 1] || 1, f = Math.min(1, Math.max(0, (s - cum[k - 1]) / seg));
    out.push({ x: ring[k - 1].x + (ring[k].x - ring[k - 1].x) * f, y: ring[k - 1].y + (ring[k].y - ring[k - 1].y) * f });
  }
  return out;
}

const signedArea = (p: Pt[]) => p.reduce((a, v, i) => a + v.x * p[(i + 1) % p.length].y - p[(i + 1) % p.length].x * v.y, 0) / 2;
const polyLen = (p: Pt[], closed: boolean) => p.reduce((a, v, i) => (i || closed ? a + Math.hypot(v.x - p[(i || p.length) - 1].x, v.y - p[(i || p.length) - 1].y) : a), 0);

/** Point lists of a and b in matching order, so that point i of a moves to point i of b */
function matchPair(a: SubPath, b: SubPath): { A: Pt[]; B: Pt[]; closed: boolean } {
  const closed = a.closed && b.closed;
  const pa = flatPts(a), pb = flatPts(b);
  const n = Math.max(32, Math.min(400, Math.round(Math.max(polyLen(pa, closed), polyLen(pb, closed)) / 0.5)));
  const A = resample(pa, closed, n);
  let B = resample(pb, closed, n);
  if (closed) {
    if (Math.sign(signedArea(A)) !== Math.sign(signedArea(B))) B = [B[0], ...B.slice(1).reverse()];
    // Start where the two loops lie closest overall
    let best = Infinity, shift = 0;
    for (let s = 0; s < n; s++) {
      let sum = 0;
      for (let i = 0; i < n && sum < best; i += 2) {
        const q = B[(i + s) % n];
        sum += (A[i].x - q.x) ** 2 + (A[i].y - q.y) ** 2;
      }
      if (sum < best) { best = sum; shift = s; }
    }
    B = B.map((_, i) => B[(i + shift) % n]);
  } else {
    const d = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y);
    if (d(A[0], B[0]) + d(A[n - 1], B[n - 1]) > d(A[0], B[n - 1]) + d(A[n - 1], B[0])) B = B.reverse();
  }
  return { A, B, closed };
}

function blend(subs: SubPath[], steps: number, end: SubPath[]): SubPath[] | null {
  const from = subs.filter((sp) => sp.nodes.length > 1), to = end.filter((sp) => sp.nodes.length > 1);
  const pairs = Math.min(from.length, to.length);
  if (!pairs || steps < 1) return null;
  const matched = Array.from({ length: pairs }, (_, k) => matchPair(from[k], to[k]));
  const out: SubPath[] = [...subs];
  for (let s = 1; s <= steps; s++) {
    const f = s / (steps + 1);
    for (const { A, B, closed } of matched) {
      const pts = A.map((p, i) => ({ x: p.x + (B[i].x - p.x) * f, y: p.y + (B[i].y - p.y) * f }));
      out.push(fitPolyline(pts, closed, 0.02));
    }
  }
  out.push(...end);
  return out;
}

/** One effect applied to subs. Anything that would leave nothing passes the outline through unchanged. */
export function applyLiveEffect(subs: SubPath[], e: LiveEffect): SubPath[] {
  let out: SubPath[] | null = null;
  try {
    switch (e.type) {
      case 'offset': out = offset(subs, e.d, e.join); break;
      case 'corners': out = corners(subs, e.r, e.mode); break;
      case 'warp': out = warp(subs, e.kind, e.amount, e.vertical); break;
      case 'simplify': out = simplify(subs, Math.max(0.001, e.tol)); break;
      case 'smooth': out = smooth(subs, Math.max(0.001, e.tol), e.corners); break;
      case 'radial': out = radial(subs, Math.round(e.copies), e.radius, e.weld); break;
      case 'envelope': out = envelope(subs, e); break;
      case 'blend': out = blend(subs, Math.round(e.steps), e.end); break;
      default: out = null; // unknown effect from a newer version
    }
  } catch {
    out = null;
  }
  return out && out.some((sp) => sp.nodes.length) ? out : subs;
}

/** Effects applied in order; switched-off ones are skipped */
export function applyLiveEffects(subs: SubPath[], list: LiveEffect[]): SubPath[] {
  return list.reduce((s, e) => (e.off ? s : applyLiveEffect(s, e)), subs);
}

/**
 * Split m's linear part into a rotation/reflection R and a stretch S (polar decomposition L = R·S).
 * Returns null when m has no stretch (only turns, mirrors and moves) or is degenerate.
 */
export function splitStretch(m: Mat): { rigid: Mat; stretch: Mat } | null {
  const [a, b, c, d] = m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  // M = Lᵀ·L (symmetric, positive), S = sqrt(M) = (M + √det(M)·I) / √(tr M + 2√det(M))
  const m11 = a * a + b * b, m12 = a * c + b * d, m22 = c * c + d * d;
  const sq = Math.sqrt(Math.max(0, m11 * m22 - m12 * m12));
  const k = Math.sqrt(m11 + m22 + 2 * sq);
  const s11 = (m11 + sq) / k, s12 = m12 / k, s22 = (m22 + sq) / k;
  if (Math.abs(s11 - 1) < 1e-9 && Math.abs(s22 - 1) < 1e-9 && Math.abs(s12) < 1e-9) return null;
  // R = L·S⁻¹
  const sdet = s11 * s22 - s12 * s12;
  const i11 = s22 / sdet, i12 = -s12 / sdet, i22 = s11 / sdet;
  // Mat columns: (a,b) and (c,d)
  const rigid: Mat = [a * i11 + c * i12, b * i11 + d * i12, a * i12 + c * i22, b * i12 + d * i22, m[4], m[5]];
  return { rigid, stretch: [s11, s12, s12, s22, 0, 0] };
}
