// Cut paths: perforation, lead-in/out and power ramps.
import { CutSettings, LeadSettings, Mat, PerfSettings, Pt, RampSettings, SubPath } from '../model';
import { type Poly, flatten, markHoles, signedArea } from './geometry';
import { withTabs, kerfOffset } from './kerf';
import { startAt } from './order';

export type LineEntry = Pick<CutSettings, 'mode' | 'kerf' | 'tabs' | 'perf' | 'lead'>;

/**
 * Cut contours of a line entry in output form: holes marked for the lead side, then tabs and perforation.
 * Shared by the job (emitEntry) and the canvas lead overlay (leadMarks), so both show the same geometry.
 */
export function lineCuts(polys: Poly[], e: Pick<LineEntry, 'tabs' | 'perf' | 'lead'>): { cuts: Poly[]; lead: LeadSettings | null } {
  const lead = e.lead.leadIn || e.lead.leadOut || e.lead.overcut > 0 ? e.lead : null;
  if (lead) markHoles(polys);
  let cuts = e.tabs.enabled ? withTabs(polys, e.tabs) : polys;
  if (e.perf.enabled) cuts = cuts.map((p) => perforate(p, e.perf));
  return { cuts, lead };
}

/** Cut path of one contour as it is emitted: never start inside a tab (the laser would first run it unpowered) */
export function contourPath(poly: Poly, lead: LeadSettings | null, keepPoweredTabs = false): CutPath {
  if (poly.off?.[0]) poly = startAt(poly, Math.max(0, poly.off.indexOf(0)));
  return cutPath(poly, lead, keepPoweredTabs);
}

/** Lead-in or lead-out of one contour for the canvas: pts runs in cutting direction and touches the contour */
export interface LeadMark {
  pts: Pt[];
  out: boolean;
  /** Start point set by the user; otherwise path optimization may still move it */
  fixed: boolean;
}

/**
 * Lead-ins and lead-outs of a line entry, computed exactly like the job (kerf per object, holes, tabs,
 * perforation, cutPath). objs = flattened contours per object in document coordinates (y down), bedH = bed
 * height: the work runs in bed coordinates like the job, because Clipper picks the start of kerf contours there.
 * The start used is the contour's own start; with path optimization and no fixed start point the job may begin
 * elsewhere. Also meant for the CAM overlay (#151).
 */
export function leadMarks(objs: Poly[][], e: LineEntry, bedH: number): LeadMark[] {
  if (e.mode !== 'line' || !(e.lead.leadIn || e.lead.leadOut) || e.lead.length <= 0) return [];
  const flip = (pts: Pt[]) => pts.map((q) => ({ x: q.x, y: bedH - q.y }));
  const list: Poly[] = [];
  for (const own0 of objs) {
    const own = own0.map((p) => ({ ...p, pts: flip(p.pts) }));
    if (!e.kerf) {
      list.push(...own);
      continue;
    }
    list.push(...own.filter((p) => !p.closed), ...kerfOffset(own.filter((p) => p.closed), e.kerf));
  }
  const { cuts, lead } = lineCuts(list, e);
  const out: LeadMark[] = [];
  for (const poly of cuts) {
    if (!poly.closed) continue;
    const path = contourPath(poly, lead, (e.tabs.tabPower ?? 0) > 0);
    const fixed = !!poly.fixed;
    if (path.nIn) out.push({ pts: flip(path.pts.slice(0, path.nIn + 1)), out: false, fixed });
    if (path.nOut) out.push({ pts: flip(path.pts.slice(path.pts.length - path.nOut - 1)), out: true, fixed });
  }
  return out;
}

/** Flatten a sub-path into a polyline with matrix m (same tolerance as the job) */
export const flattenSub = (sp: SubPath, m: Mat): Poly => flatten(sp, m);

/** Schnittweg einer Form als Punktfolge: off[k] = 1 heißt Strecke k ohne Laser, 2 = Haltesteg (ggf. reduzierte Leistung) */
interface CutPath {
  pts: Pt[];
  off: number[];
  /** Points added in front as lead-in / at the end as lead-out */
  nIn?: number;
  nOut?: number;
}



/**
 * Perforation: entlang der Form abwechselnd on mm schneiden und off mm ohne Laser fahren.
 * Vorhandene Haltestege bleiben erhalten (ggf. mit reduzierter Leistung).
 */
export function perforate(p: Poly, P: PerfSettings): Poly {
  const on = Math.max(0.01, P.on),
    gap = Math.max(0, P.off);
  if (!gap) return p;
  const src = p.pts,
    n = src.length,
    segs = p.closed ? n : n - 1;
  const pts: Pt[] = [],
    off: number[] = [];
  let state = 0,
    rem = on;
  for (let i = 0; i < segs; i++) {
    const a = src[i],
      b = src[(i + 1) % n];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    const base = p.off?.[i] ?? 0;
    pts.push(a);
    let u = 0;
    for (;;) {
      if (rem >= l - u - 1e-9) {
        // Perforationslücke (state 1) bleibt immer laserlos — auch über einem Steg
        off.push(state === 1 ? 1 : base || state);
        rem -= l - u;
        break;
      }
      u += rem;
      off.push(state === 1 ? 1 : base || state);
      pts.push({ x: a.x + ((b.x - a.x) * u) / l, y: a.y + ((b.y - a.y) * u) / l });
      state ^= 1;
      rem = state ? gap : on;
    }
  }
  if (!p.closed) pts.push(src[n - 1]);
  return { pts, closed: p.closed, off: Uint8Array.from(off), fixed: p.fixed, hole: p.hole, grp: p.grp };
}

/**
 * Schnittweg einer Form mit Überschnitt, Anschnitt (Lead-In) und Auslauf (Lead-Out). Beides nur bei geschlossenen
 * Formen und immer auf der Abfallseite: bei Außenkonturen außen, bei Löchern innen. Strecken ohne Laser am Ende
 * (Haltesteg, Perforation) fallen weg.
 */
export function cutPath(p: Poly, lead: LeadSettings | null, keepPoweredTabs = false): CutPath {
  const n = p.pts.length;
  const pts = p.pts.slice();
  const off: number[] = [];
  for (let i = 0; i < n - 1; i++) off.push(p.off?.[i] ?? 0);
  if (p.closed) {
    pts.push(p.pts[0]);
    off.push(p.off?.[n - 1] ?? 0);
  }
  const trim = () => {
    // Nur echte laserlose Enden (Perfo-Lücke) fallen weg; ein bestromter Steg (2) bleibt
    // stehen, ein stromloser (Legacy) wird wie bisher gekappt
    while (off.length && (off[off.length - 1] === 1 || (off[off.length - 1] === 2 && !keepPoweredTabs))) (off.pop(), pts.pop());
  };
  if (!p.closed || !lead || n < 3) {
    trim();
    return { pts, off };
  }
  // Überschnitt: der Kontur über den Anfang hinaus folgen (höchstens eine Runde)
  let rest = lead.overcut;
  for (let i = 0; i < n && rest > 1e-9; i++) {
    const a = pts[i],
      b = pts[i + 1];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l >= rest) {
      pts.push({ x: a.x + ((b.x - a.x) * rest) / l, y: a.y + ((b.y - a.y) * rest) / l });
      off.push(off[i]);
      rest = 0;
    } else {
      pts.push(b);
      off.push(off[i]);
      rest -= l;
    }
  }
  trim();
  if (pts.length < 2) return { pts, off };
  const ccw = signedArea(p.pts) > 0;
  // Abfallseite: rechts der Fahrtrichtung bei gegen den Uhrzeigersinn umlaufenden Außenkonturen
  const side = (t: Pt): Pt => {
    const k = (ccw ? 1 : -1) * (p.hole ? -1 : 1);
    return { x: t.y * k, y: -t.x * k };
  };
  const dir = (a: Pt, b: Pt): Pt | null => {
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    return l > 1e-9 ? { x: (b.x - a.x) / l, y: (b.y - a.y) / l } : null;
  };
  const L = Math.max(0, lead.length);
  let nIn = 0,
    nOut = 0;
  if (lead.leadIn && L > 0 && !off[0]) {
    let t: Pt | null = null;
    for (let i = 1; i < pts.length && !t; i++) t = dir(pts[0], pts[i]);
    if (t) {
      const q = leadPts(pts[0], t, side(t), L, lead, true);
      pts.unshift(...q);
      off.unshift(...q.map(() => 0));
      nIn = q.length;
    }
  }
  if (lead.leadOut && L > 0 && !off[off.length - 1]) {
    const e = pts[pts.length - 1];
    let t: Pt | null = null;
    for (let i = pts.length - 2; i >= 0 && !t; i--) t = dir(pts[i], e);
    if (t) {
      const q = leadPts(e, t, side(t), L, lead, false);
      pts.push(...q);
      off.push(...q.map(() => 0));
      nOut = q.length;
    }
  }
  return { pts, off, nIn, nOut };
}

/**
 * Punkte von Anschnitt (bis vor p) oder Auslauf (nach p). t = Fahrtrichtung der Kontur an p, w = Richtung zur
 * Abfallseite. Gerade: Länge L im Winkel zur Kontur. Bogen: tangential an die Kontur, Bogenwinkel = angle.
 */
function leadPts(p: Pt, t: Pt, w: Pt, L: number, lead: LeadSettings, isIn: boolean): Pt[] {
  const sg = isIn ? -1 : 1;
  // Vorzeichen des Winkels wählt die Seite: + Abfallseite (Standard), − Gegenseite (Material)
  const ww = lead.angle < 0 ? { x: -w.x, y: -w.y } : w;
  if (!lead.arc) {
    const a = (Math.min(90, Math.max(0, Math.abs(lead.angle))) * Math.PI) / 180;
    return [{ x: p.x + ww.x * L * Math.sin(a) + sg * t.x * L * Math.cos(a), y: p.y + ww.y * L * Math.sin(a) + sg * t.y * L * Math.cos(a) }];
  }
  const th = (Math.min(180, Math.max(1, lead.angle)) * Math.PI) / 180;
  const r = L / th;
  const c = { x: p.x + ww.x * r, y: p.y + ww.y * r };
  const m = Math.max(4, Math.ceil(th / (Math.PI / 24)));
  const at = (phi: number): Pt => ({
    x: c.x + r * (-ww.x * Math.cos(phi) + sg * t.x * Math.sin(phi)),
    y: c.y + r * (-ww.y * Math.cos(phi) + sg * t.y * Math.sin(phi)),
  });
  const out: Pt[] = [];
  if (isIn) for (let k = m; k >= 1; k--) out.push(at((th * k) / m));
  else for (let k = 1; k <= m; k++) out.push(at((th * k) / m));
  return out;
}

/**
 * Leistungsrampe: an Ecken (Richtungswechsel ab R.angle) und auf Wunsch an Anfang und Ende sinkt die Leistung auf
 * sMin und steigt über R.length mm linear wieder auf s. Strecken in Reichweite einer Ecke werden dafür unterteilt.
 * Ergebnis: Punkte und Leistung je Strecke.
 */
export function rampPath(path: CutPath, s: number, sMin: number, R: RampSettings): { pts: Pt[]; s: number[] } {
  const { pts, off } = path;
  const m = pts.length;
  const cum = new Float64Array(m);
  for (let i = 1; i < m; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  const total = cum[m - 1];
  const limit = Math.cos((Math.min(179, Math.max(1, R.angle)) * Math.PI) / 180);
  // Richtung der Strecke k (null bei Länge 0)
  const dir = (k: number): Pt | null => {
    const l = cum[k + 1] - cum[k];
    return l > 1e-9 ? { x: (pts[k + 1].x - pts[k].x) / l, y: (pts[k + 1].y - pts[k].y) / l } : null;
  };
  const corner = (a: Pt | null, b: Pt | null) => !!a && !!b && a.x * b.x + a.y * b.y <= limit;
  const ramps: number[] = [];
  if (R.ends) ramps.push(0);
  let prev: Pt | null = null;
  let first: Pt | null = null;
  for (let k = 0; k < m - 1; k++) {
    const d = dir(k);
    if (!d) continue;
    if (!first) first = d;
    if (corner(prev, d)) ramps.push(cum[k]);
    prev = d;
  }
  const loop = m > 2 && Math.hypot(pts[0].x - pts[m - 1].x, pts[0].y - pts[m - 1].y) < 1e-6;
  if (!R.ends && loop && corner(prev, first)) ramps.unshift(0), ramps.push(total);
  if (R.ends) ramps.push(total);
  const Lr = R.length;
  const near = (d: number) => {
    // Abstand zur nächsten Rampenstelle (ramps ist aufsteigend)
    let lo = 0,
      hi = ramps.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ramps[mid] < d) lo = mid + 1;
      else hi = mid;
    }
    let best = Infinity;
    if (lo < ramps.length) best = ramps[lo] - d;
    if (lo > 0) best = Math.min(best, d - ramps[lo - 1]);
    return best;
  };
  const power = (d: number) => sMin + (s - sMin) * Math.min(1, near(d) / Lr);
  const outPts: Pt[] = [pts[0]],
    outS: number[] = [];
  const step = Math.max(0.05, Lr / 8);
  for (let k = 0; k < m - 1; k++) {
    const a = pts[k],
      b = pts[k + 1],
      c0 = cum[k],
      c1 = cum[k + 1],
      l = c1 - c0;
    if (off[k] || !ramps.length || l < 1e-9 || Math.min(near(c0), near(c1), near((c0 + c1) / 2)) >= Lr) {
      outPts.push(b);
      // Stegmarkierung (−1) übersteht die Rampe; die Leistung löst die Emission auf
      outS.push(off[k] === 2 ? -1 : off[k] ? 0 : s);
      continue;
    }
    const n = Math.min(400, Math.max(1, Math.ceil(l / step)));
    for (let j = 1; j <= n; j++) {
      const u = j / n;
      outPts.push(j === n ? b : { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u });
      outS.push(power(c0 + l * (u - 0.5 / n)));
    }
  }
  return { pts: outPts, s: outS };
}

/** Aus dem Dokument einen Job berechnen. Texte werden mit ihren Schriftkonturen gelasert. */
/** Validate edited images before parking can omit a whole group. Geometry is shared with the editor. */
