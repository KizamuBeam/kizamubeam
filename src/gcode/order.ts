// Cut order: optimized travel, direction, inner before outer, manual order.
import { type OrderPreset } from '../jobGraph';
import { Pt } from '../model';
import { boxesOf, containsStrict } from '../polyTopology';
import { type Device, FIRMWARES } from './device';
import { type Poly } from './geometry';
import { type Box } from './moves';

// ---------- Reihenfolge der Linien ----------

/**
 * Optimierte Reihenfolge: Innere Formen vor den umgebenden, sonst immer die nächstgelegene Form.
 * Geschlossene Formen beginnen am nächsten Knoten, offene am näheren Ende.
 */
/** Unabhängige Richtungs-Rangfolge der Schnittreihenfolge (Bed-Space, Y-up): ltr = links nach rechts,
 * rtl = rechts nach links, ttb = oben nach unten (größtes cy zuerst), btt = unten nach oben; none = aus */
export type DirOrder = 'none' | 'ltr' | 'rtl' | 'ttb' | 'btt';

/** Schritte der Schnittreihenfolge (Issue #222); der Leerweg-Schritt ist der Haken für manuelle Reihenfolge (#153) */
export interface OrderOpts {
  /** innere Formen zuerst (Containment-Gatter); aus = Dokumentreihenfolge ohne Vorfahrtsregel */
  innerFirst: boolean;
  /** kurze Leerwege (Nearest-Neighbor + Startknoten-Wahl/Umkehr); aus = keine Umsortierung, kein Umdrehen */
  travel: boolean;
  /** Formen desselben Top-Level-Objekts bevorzugt nacheinander (Tie-Break, Containment schlägt Kohäsion) */
  group: boolean;
  /** Geschlossene Konturen an der schärfsten Ecke beginnen (keine Umsortierung: zählt nicht als Optimierung für die manuelle Reihenfolge) */
  cornerStart: boolean;
  /** unabhängige Richtungs-Rangfolge; 'none' = aus */
  dirOrder: DirOrder;
  /** Startknoten ohne Umsortierung: geschlossene Kontur beginnt am nächsten Knoten */
  bestStart: boolean;
  /** offene Konturen: näherer Endpunkt zuerst (keine Umsortierung) */
  bestDirection: boolean;
  /** Richtungswechsel reduzieren (Heading-Bonus); nur mit travel, sortiert um */
  lessTurns: boolean;
}

/** Job-Override der Schnittreihenfolge (V3, #153): null/undefined folgt dem Geräte-Preset, sitzungsweit, nicht gespeichert */
export interface OrderOverride { innerFirst?: boolean | null; travel?: boolean | null; group?: boolean | null; cornerStart?: boolean | null; dirOrder?: DirOrder | null; bestStart?: boolean | null; bestDirection?: boolean | null; lessTurns?: boolean | null }
/** Effektive Schalter: Override oder Preset — eine Stelle für Job, Prüfung (manualOrder) und Anzeige */
export const effOrderOf = (device: Device, o: OrderOverride): OrderOpts => ({
  innerFirst: o.innerFirst ?? device.optInnerFirst,
  travel: o.travel ?? device.optTravel,
  group: o.group ?? device.optGroup,
  cornerStart: o.cornerStart ?? device.optCornerStart,
  dirOrder: o.dirOrder ?? device.optDirOrder,
  bestStart: o.bestStart ?? device.optBestStart,
  bestDirection: o.bestDirection ?? device.optBestDirection,
  lessTurns: o.lessTurns ?? device.optLessTurns,
});
/** Manuell ist die Reihenfolge nur, wenn kein Optimierer umsortiert (Ecke-Start rotiert nur den Anfangspunkt, dann warnt die Prüfung weiter) */
/** Path order of a job graph order node (#551); 'device' keeps the job's order */
export function orderOfPreset(p: OrderPreset, base: OrderOpts): OrderOpts {
  const off: OrderOpts = { ...base, innerFirst: false, travel: false, group: false, dirOrder: 'none', lessTurns: false };
  switch (p) {
    case 'device':
      return base;
    case 'shortest':
      return { ...off, travel: true, bestStart: true, bestDirection: true };
    case 'innerFirst':
      return { ...off, innerFirst: true, travel: true, bestStart: true, bestDirection: true };
    case 'manual':
      return { ...off, cornerStart: false, bestStart: false, bestDirection: false };
    default:
      return { ...off, dirOrder: p, bestStart: true, bestDirection: true };
  }
}

/** Plain ASCII for a G-code comment (controllers choke on other bytes) */
export const asciiComment = (s: string) => s.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/[;()]/g, ' ').trim().slice(0, 60);

/**
 * Job graph pause: laser off, the message as a comment (on Marlin on the display), wait for the user (resume with
 * the Start/Resume button), then the firmware's laser mode again so the next cut writes its power.
 */
export function pauseLines(d: Device, message: string): string[] {
  const msg = asciiComment(message);
  const fw = FIRMWARES[d.fw];
  if (d.fw === 'marlin') return ['M5', msg ? `M0 ${msg}` : 'M0', ...fw.laserOn];
  return ['M5', ...(msg ? [`; ${msg}`] : []), 'M0', ...fw.laserOn];
}

export const isManualOrder = (o: OrderOpts): boolean => !o.innerFirst && !o.travel && !o.group && o.dirOrder === 'none' && !o.lessTurns;

/** Kosinus-Grenze für Ecke-Start (#153): nur Richtungswechsel ab 30° gelten als Ecke —
 * feine Tessellierung glatter Kurven behält ihren gespeicherten Anfang */
const CORNER_MIN_COS = Math.cos(Math.PI / 6);
/** Schärfste Ecke einer geschlossenen Kontur (Ecke-Start, #153): Index mit maximalem Richtungswechsel
 * (Gleichstand: erste Ecke in Punktreihenfolge); -1 bei offener Kontur, zu wenigen Punkten oder ohne
 * echte Ecke (z. B. Kreis: dort ist jeder Tessellierungspunkt gleich „scharf“) */
export function sharpestCorner(p: Poly): number {
  const n = p.pts.length;
  if (!p.closed || n < 3) return -1;
  let best = -1,
    bestCos = CORNER_MIN_COS;
  for (let j = 0; j < n; j++) {
    const a = p.pts[(j + n - 1) % n],
      b = p.pts[j],
      c = p.pts[(j + 1) % n];
    const ix = b.x - a.x,
      iy = b.y - a.y,
      ox = c.x - b.x,
      oy = c.y - b.y;
    const li = Math.hypot(ix, iy),
      lo = Math.hypot(ox, oy);
    if (li < 1e-9 || lo < 1e-9) continue;
    const cos = (ix * ox + iy * oy) / (li * lo);
    if (cos < bestCos) [bestCos, best] = [cos, j];
  }
  return best;
}

/** Kosinus-Grenze und quadrierter Distanzfaktor für lessTurns: Anfahrt im 30°-Kegel um den bisherigen
 * Kurs kostet nur 85 % Distanz (0,85² auf den quadrierten Vergleichswert, mit dem orderTravel rechnet).
 * Begründung: Wer die Richtung hält, spart Abbremsen/Beschleunigen an Richtungswechseln; der Bonus ist
 * klein genug, dass Containment-Gatter und Gruppen-Vorfahrt ungebrochen bleiben. */
const LESS_TURNS_COS = Math.cos(Math.PI / 6);
const LESS_TURNS_D2 = 0.85 * 0.85;

/** Leerweg-Schritt der Reihenfolge (Nearest-Neighbor); separater Haken für manuelle Reihenfolge (#153) */
function orderTravel(polys: Poly[], from: Pt, avail: (i: number) => boolean, lastGrp: string | number | undefined, corner: boolean, heading?: Pt): { idx: number; at: number; rev: boolean } {
  const n = polys.length;
  const boxes = orderBoxes.get(polys) ?? [];
  let best = -1,
    bestD = Infinity,
    bestIdx = 0,
    bestRev = false,
    bestSame = false;
  // Richtungsbonus (lessTurns): Eintrittspunkt im Kurskegel vergünstigt werten
  const disc = (ex: number, ey: number, d: number): number => {
    if (!heading) return d;
    const hx = heading.x,
      hy = heading.y,
      ax = ex - from.x,
      ay = ey - from.y;
    const lh = Math.hypot(hx, hy),
      la = Math.hypot(ax, ay);
    if (lh < 1e-9 || la < 1e-9) return d;
    return (hx * ax + hy * ay) / (lh * la) >= LESS_TURNS_COS ? d * LESS_TURNS_D2 : d;
  };
  for (let i = 0; i < n; i++) {
    if (!avail(i)) continue;
    const p = polys[i];
    const same = lastGrp !== undefined && p.grp !== undefined && p.grp === lastGrp;
    if (best >= 0 && bestSame && !same) continue;
    const b = boxes[i];
    // Untergrenze über den Rahmen: weiter entfernte Formen gar nicht erst durchsuchen
    // (mit Heading um den Maximalbonus gelockert, sonst würde der Kegel falsch beschnitten)
    const dx = Math.max(b.x0 - from.x, 0, from.x - b.x1),
      dy = Math.max(b.y0 - from.y, 0, from.y - b.y1);
    if (same === bestSame && dx * dx + dy * dy >= (heading ? bestD / LESS_TURNS_D2 : bestD)) continue;
    if (p.fixed) {
      // gesetzter Startpunkt: nur dort beginnen, Richtung bleibt
      const d = disc(p.pts[0].x, p.pts[0].y, (p.pts[0].x - from.x) ** 2 + (p.pts[0].y - from.y) ** 2);
      if (same !== bestSame || d < bestD) [bestD, best, bestIdx, bestRev, bestSame] = [d, i, 0, false, same];
    } else if (p.closed) {
      // Ecke-Start (#153): nur die schärfste Ecke ist Kandidat (fixierte sind hier nie: obiger Zweig)
      const only = corner ? sharpestCorner(p) : -1;
      if (only >= 0) {
        const d = disc(p.pts[only].x, p.pts[only].y, (p.pts[only].x - from.x) ** 2 + (p.pts[only].y - from.y) ** 2);
        if (same !== bestSame || d < bestD) [bestD, best, bestIdx, bestRev, bestSame] = [d, i, only, false, same];
      } else {
        for (let j = 0; j < p.pts.length; j++) {
          const d = disc(p.pts[j].x, p.pts[j].y, (p.pts[j].x - from.x) ** 2 + (p.pts[j].y - from.y) ** 2);
          if (same !== bestSame || d < bestD) [bestD, best, bestIdx, bestRev, bestSame] = [d, i, j, false, same];
        }
      }
    } else {
      const a = p.pts[0],
        e = p.pts[p.pts.length - 1];
      const da = disc(a.x, a.y, (a.x - from.x) ** 2 + (a.y - from.y) ** 2),
        de = disc(e.x, e.y, (e.x - from.x) ** 2 + (e.y - from.y) ** 2);
      if (same !== bestSame || da < bestD) [bestD, best, bestIdx, bestRev, bestSame] = [da, i, 0, false, same];
      if (same !== bestSame || de < bestD) [bestD, best, bestIdx, bestRev, bestSame] = [de, i, 0, true, same];
    }
  }
  return { idx: best, at: bestIdx, rev: bestRev };
}

// Rahmen je Poly-Array für den Leerweg-Schritt (pro Aufruf einmal berechnet)
const orderBoxes = new WeakMap<readonly Poly[], Box[]>();

/** Richtungs-Rangfolge (dirOrder): Kontur mit extremem Rahmenmittelpunkt zuerst
 * (ltr: kleinstes cx, rtl: größtes cx, ttb: größtes cy [Y-up, Bed-Space], btt: kleinstes cy);
 * Gleichstand → niedrigster Index. Gruppen-Tie-Break wie im Leerweg-Schritt: gibt es eine
 * verfügbare Kontur derselben Gruppe, zählen nur diese. Das Containment-Gatter läuft über avail(). */
function orderDirection(polys: Poly[], boxes: Box[], avail: (i: number) => boolean, dir: DirOrder, lastGrp: string | number | undefined): number {
  let sameAny = false;
  if (lastGrp !== undefined) {
    for (let i = 0; i < polys.length; i++)
      if (avail(i) && polys[i].grp !== undefined && polys[i].grp === lastGrp) {
        sameAny = true;
        break;
      }
  }
  let pick = -1,
    best = Infinity;
  for (let i = 0; i < polys.length; i++) {
    if (!avail(i)) continue;
    if (sameAny && polys[i].grp !== lastGrp) continue;
    const b = boxes[i];
    const cx = (b.x0 + b.x1) / 2,
      cy = (b.y0 + b.y1) / 2;
    const v = dir === 'ltr' ? cx : dir === 'rtl' ? -cx : dir === 'ttb' ? -cy : cy;
    if (v < best) {
      best = v;
      pick = i;
    }
  }
  return pick;
}

export function orderPolys(polys: Poly[], from: Pt, o: OrderOpts): Poly[] {
  const n = polys.length;

  if (!o.innerFirst && !o.travel && !o.group && !o.cornerStart && o.dirOrder === 'none' && !o.bestStart && !o.bestDirection && !o.lessTurns) return polys;

  const boxes = boxesOf(polys);
  orderBoxes.set(polys, boxes);

  // Für jede Form: wie viele noch ungeschnittene Formen liegen in ihr?
  const pending = new Int32Array(n);
  const containers: number[][] = polys.map(() => []);

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (!containsStrict(polys, boxes, i, j)) continue;
      containers[i].push(j);
      pending[j]++;
    }
  }
  
  const done = new Uint8Array(n);
  const out: Poly[] = [];
  let cur = from;
  let prev: Pt | undefined;
  let lastGrp: string | number | undefined;
  // Start/Orientierung nach der Auswahl: fixiert → Anfang, geschlossen → Ecke (vorrangig) oder
  // bestStart-Nächstknoten, offen → näherer Endpunkt (nur wenn bestDirection oder travel umsortiert)
  const orientFor = (p: Poly, at: Pt, corner: boolean): { at: number; rev: boolean } => {
    if (p.fixed) return { at: 0, rev: false };
    if (p.closed) {
      const only = corner ? sharpestCorner(p) : -1;
      if (only >= 0) return { at: only, rev: false };
      if (o.bestStart) {
        let bi = 0,
          bd = Infinity;
        for (let j = 0; j < p.pts.length; j++) {
          const d = (p.pts[j].x - at.x) ** 2 + (p.pts[j].y - at.y) ** 2;
          if (d < bd) {
            bd = d;
            bi = j;
          }
        }
        return { at: bi, rev: false };
      }
      return { at: 0, rev: false };
    }
    if (o.bestDirection || o.travel) {
      const a = p.pts[0],
        e = p.pts[p.pts.length - 1];
      return { at: 0, rev: (e.x - at.x) ** 2 + (e.y - at.y) ** 2 < (a.x - at.x) ** 2 + (a.y - at.y) ** 2 };
    }
    return { at: 0, rev: false };
  };
  for (let k = 0; k < n; k++) {
    const avail = (i: number) => !done[i] && (!o.innerFirst || pending[i] <= 0);
    let pick: number, at: number, rev: boolean;
    if (o.dirOrder !== 'none') {
      pick = orderDirection(polys, boxes, avail, o.dirOrder, o.group ? lastGrp : undefined);
      if (pick >= 0 && o.travel) ({ at, rev } = orientFor(polys[pick], cur, o.cornerStart));
      else [at, rev] = [0, false];
    } else if (o.travel) {
      const heading = o.lessTurns && prev ? { x: cur.x - prev.x, y: cur.y - prev.y } : undefined;
      ({ idx: pick, at, rev } = orderTravel(polys, cur, avail, o.group ? lastGrp : undefined, o.cornerStart, heading));
    } else if (o.group && lastGrp !== undefined) {
      // ohne Leerweg-Optik: Dokumentreihenfolge, bevorzugt aus derselben Gruppe
      pick = -1;
      at = 0;
      rev = false;
      for (let i = 0; i < n; i++) if (avail(i)) { pick = i; break; }
      for (let i = 0; i < n; i++)
        if (avail(i) && polys[i].grp !== undefined && polys[i].grp === lastGrp) { pick = i; break; }
    } else {
      pick = -1;
      at = 0;
      rev = false;
      for (let i = 0; i < n; i++) if (avail(i)) { pick = i; break; }
    }
    if (pick! < 0) {
      // Zyklus (sollte nicht vorkommen): Rest in Dokumentreihenfolge
      for (let i = 0; i < n; i++) if (!done[i]) ((done[i] = 1), out.push(polys[i]));
      break;
    }
    done[pick!] = 1;
    for (const c of containers[pick!]) pending[c]--;
    const p = polys[pick!];
    let q = o.travel && p.closed && at ? startAt(p, at) : p;
    // Ecke-Start ohne Leerweg-Optik (#153): geschlossene Kontur an der schärfsten Ecke beginnen
    if (!o.travel && o.cornerStart && p.closed && !p.fixed) {
      const c = sharpestCorner(p);
      if (c > 0) q = startAt(p, c);
    } else if (!o.travel && (o.bestStart || o.bestDirection)) {
      // Startknoten/Richtung ohne Umsortierung: Ecke-Start bleibt vorrangig (obiger Zweig)
      const bo = orientFor(p, cur, false);
      if (p.closed && bo.at) q = startAt(p, bo.at);
      else if (!p.closed && bo.rev) q = { pts: [...q.pts].reverse(), closed: false, grp: q.grp, ...(q.off ? { off: q.off.slice().reverse() } : {}) };
    }
    if (o.travel && rev) q = { pts: [...q.pts].reverse(), closed: false, grp: q.grp, ...(q.off ? { off: q.off.slice().reverse() } : {}) };
    out.push(q);
    lastGrp = q.grp;
    const pts = q.pts;
    const last = p.closed ? pts[0] : pts[pts.length - 1];
    prev = cur;
    cur = last;
  }
  return out;
}
/** Geschlossene Form ab Punkt k beginnen lassen (Haltestege wandern mit) */
export function startAt(p: Poly, k: number): Poly {
  const pts = p.pts.slice(k).concat(p.pts.slice(0, k));
  if (!p.off) return { pts, closed: p.closed, fixed: p.fixed, hole: p.hole, grp: p.grp };
  const off = new Uint8Array(p.off.length);
  off.set(p.off.subarray(k));
  off.set(p.off.subarray(0, k), p.off.length - k);
  return { pts, closed: p.closed, off, fixed: p.fixed, hole: p.hole, grp: p.grp };
}
