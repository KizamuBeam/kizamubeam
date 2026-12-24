// Polygon helpers for job building.
import { Mat, Pt, SubPath, apply } from '../model';
import { bezierPt, segments } from '../geom';
import { buildContainment } from '../polyTopology';
import { type Box } from './moves';

// ---------- Geometrie ----------

export interface Poly {
  pts: Pt[];
  closed: boolean;
  /** Haltestege: off[i] = 1 heißt Strecke ohne Laser (Perfo-Lücke), 2 = Haltesteg (ggf. reduzierte Leistung) */
  off?: Uint8Array;
  /** Startpunkt und Richtung vom Nutzer gesetzt: die Optimierung beginnt hier und kehrt nicht um */
  fixed?: boolean;
  /** Loch (liegt in einer ungeraden Zahl anderer Formen): Anschnitt und Auslauf liegen innen */
  hole?: boolean;
  /** Top-Level-Objekt (Gruppen-ID für „Gruppen zusammenhalten“, Issue #222) */
  grp?: string | number;
}

export const FLATTEN_TOL = 0.01;

export function flatten(sp: SubPath, m: Mat): Poly {
  const pts: Pt[] = [];
  const push = (p: Pt) => {
    const q = apply(m, p.x, p.y);
    const l = pts[pts.length - 1];
    if (!l || Math.abs(l.x - q.x) > 1e-6 || Math.abs(l.y - q.y) > 1e-6) pts.push(q);
  };
  if (sp.nodes.length) push(sp.nodes[0]);
  for (const s of segments(sp)) {
    if (!s.curve) {
      push(s.b);
      continue;
    }
    const w = [s.a, s.c1, s.c2, s.b].map((p) => apply(m, p.x, p.y));
    const len = Math.hypot(w[1].x - w[0].x, w[1].y - w[0].y) + Math.hypot(w[2].x - w[1].x, w[2].y - w[1].y) + Math.hypot(w[3].x - w[2].x, w[3].y - w[2].y);
    const n = Math.max(2, Math.min(4096, Math.ceil(Math.sqrt(len / FLATTEN_TOL) * 0.6)));
    for (let i = 1; i <= n; i++) push(bezierPt(s.a, s.c1, s.c2, s.b, i / n));
  }
  if (sp.closed && pts.length > 2) {
    const a = pts[0],
      b = pts[pts.length - 1];
    if (Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6) pts.pop();
  }
  return { pts, closed: sp.closed && pts.length > 2, ...(sp.start ? { fixed: true } : {}) };
}

export const finite = (b: Box) => (isFinite(b.x0) ? b : null);

/** Konvexe Hülle (monotone Kette) */
export function convexHull(pts: Pt[]): Pt[] {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [],
    upper: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** Ankerpunkt des Job-Ursprungs (0 … 8, oben links bis unten rechts) in einem Rahmen mit y nach oben */
export function anchorOf(b: Box, k: number): Pt {
  const col = k % 3,
    row = Math.floor(k / 3);
  return { x: b.x0 + ((b.x1 - b.x0) * col) / 2, y: b.y1 - ((b.y1 - b.y0) * row) / 2 };
}


/** Doppelter Flächeninhalt mit Vorzeichen (positiv = gegen den Uhrzeigersinn bei y nach oben) */
export function signedArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j].x - pts[i].x) * (pts[j].y + pts[i].y);
  return a;
}

/** Formen, die in einer ungeraden Zahl anderer geschlossener Formen liegen, als Loch markieren */
export function markHoles(polys: Poly[]) {
  const { depth } = buildContainment(polys);
  for (let i = 0; i < polys.length; i++) {
    if (!polys[i].closed) continue;
    polys[i].hole = depth[i] % 2 === 1;
  }
}
