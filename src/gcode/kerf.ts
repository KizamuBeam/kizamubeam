// Kerf offset, offset fill regions and holding tabs.
import ClipperLib from 'clipper-lib';
import { FillOrder, Pt, TabSettings } from '../model';
import { type OffsetRing, spaceOffsetRings } from '../offsetSpacing';
import { boxesOf, containsStrict } from '../polyTopology';
import { FLATTEN_TOL, type Poly, markHoles, signedArea } from './geometry';
import { startAt } from './order';

// ---------- Kerf und Haltestege ----------

/** Clipper rechnet mit Ganzzahlen: 1 Einheit = 0,1 µm */
const KSCALE = 10000;

/**
 * Kerf-Versatz der geschlossenen Konturen eines Objekts: Fläche nach Gerade-Ungerade-Regel bilden,
 * dann um d versetzen. Positiv vergrößert Außenkonturen und verkleinert Löcher, sodass ausgeschnittene
 * Teile die gezeichneten Maße behalten. Runde Ecken entsprechen dem runden Laserfleck.
 *
 * Vertrag (Issue #220): nur geschlossene Konturen mit >= 3 Punkten werden versetzt. Offene Konturen
 * laufen ohne Kerf durch (werden gezählt, siehe buildJob), degenerierte (< 3 Punkte) entfallen,
 * berührende Flächen werden per Union zusammengefasst (merged-Zähler), vollständig aufgelöste
 * Flächen (z. B. Loch kleiner als der Versatz) entfallen (vanished). Reihenfolge im Job ist immer
 * Kerf → Tabs → Perforation → Reihenfolge → Anschnitt (Tabs werden auf der kompensierten Kontur neu
 * verteilt); bei Füllen wirkt Kerf auf die Hüll-Geometrie vor der Schraffur, Bilder ignorieren Kerf.
 */
export interface KerfReport {
  polys: Poly[];
  /** geschlossene Eingänge mit >= 3 Punkten */
  valid: number;
  /** degenerierte geschlossene Eingänge (< 3 Punkte), entfallen */
  degenerate: number;
  /** per Union zusammengefasste Konturen (valid - Ausgabe, soweit Ausgabe nicht leer) */
  merged: number;
  /** true, wenn trotz gültiger Eingänge nichts übrig blieb (z. B. Loch vom Versatz verschluckt) */
  vanished: boolean;
}

export function kerfOffsetReport(polys: Poly[], d: number): KerfReport {
  const closed = polys.filter((p) => p.closed);
  const degenerate = closed.length - closed.filter((p) => p.pts.length > 2).length;
  const validSrc = closed.filter((p) => p.pts.length > 2);
  if (!validSrc.length || !d) return { polys, valid: validSrc.length, degenerate, merged: 0, vanished: false };
  const { Clipper, ClipperOffset, ClipType, PolyType, PolyFillType, JoinType, EndType } = ClipperLib;
  const paths = validSrc.map((p) => p.pts.map((q) => ({ X: Math.round(q.x * KSCALE), Y: Math.round(q.y * KSCALE) })));
  const c = new Clipper();
  c.AddPaths(paths, PolyType.ptSubject, true);
  const area: ClipperLib.Paths = [];
  c.Execute(ClipType.ctUnion, area, PolyFillType.pftEvenOdd, PolyFillType.pftEvenOdd);
  const co = new ClipperOffset(2, 0.002 * KSCALE);
  co.AddPaths(area, JoinType.jtRound, EndType.etClosedPolygon);
  const out: ClipperLib.Paths = [];
  co.Execute(out, d * KSCALE);
  const res: Poly[] = out.filter((p) => p.length > 2).map((p) => ({ pts: p.map((q) => ({ x: q.X / KSCALE, y: q.Y / KSCALE })), closed: true }));
  const kept = keepStarts(validSrc, res);
  const vanished = kept.length === 0;
  const merged = vanished ? 0 : Math.max(0, validSrc.length - kept.length);
  return { polys: kept, valid: validSrc.length, degenerate, merged, vanished };
}

export function kerfOffset(polys: Poly[], d: number): Poly[] {
  return kerfOffsetReport(polys, d).polys;
}

/**
 * Carry user-set start points over to offset contours (Clipper starts them anywhere): the contour nearest to the
 * original start begins at its nearest point and runs in the original direction.
 */
function keepStarts(src: Poly[], res: Poly[]): Poly[] {
  for (const p of src) {
    if (!p.fixed || !p.closed || !p.pts.length) continue;
    const s = p.pts[0];
    let bi = -1,
      bj = 0,
      bd = Infinity;
    res.forEach((r, i) => {
      if (r.fixed) return;
      r.pts.forEach((q, j) => {
        const dd = (q.x - s.x) ** 2 + (q.y - s.y) ** 2;
        if (dd < bd) [bd, bi, bj] = [dd, i, j];
      });
    });
    if (bi < 0) continue;
    let q = startAt(res[bi], bj);
    if (Math.sign(signedArea(q.pts)) !== Math.sign(signedArea(p.pts))) q = { ...q, pts: [q.pts[0], ...q.pts.slice(1).reverse()] };
    res[bi] = { ...q, fixed: true };
  }
  return res;
}

/** Höchstzahl der Ringe je Insel, falls Abstand und Fläche nicht zusammenpassen */
const MAX_RINGS = 20000;

/** Ringe mit weniger als dieser Netto-Fläche sind Verschleißspuren, keine Gravur */
const MIN_RING_AREA = 0.01; // mm²

/**
 * Vereinigung aller geschlossenen Polys (Gerade-Ungerade) als Inseln: je Insel Außenkontur plus Löcher
 * (Clipper-Koordinaten). Inseln in Löchern sind eigene Inseln. Geteilt von Offset- und Zeilenfüllung.
 */
export function unionIslands(polys: Poly[]): ClipperLib.Paths[] {
  const closed = polys.filter((p) => p.closed);
  if (!closed.length) return [];
  const { Clipper, ClipType, PolyType, PolyFillType, PolyTree } = ClipperLib;
  const c = new Clipper();
  c.AddPaths(closed.map((p) => p.pts.map((q) => ({ X: Math.round(q.x * KSCALE), Y: Math.round(q.y * KSCALE) }))), PolyType.ptSubject, true);
  const tree = new PolyTree();
  c.Execute(ClipType.ctUnion, tree, PolyFillType.pftEvenOdd, PolyFillType.pftEvenOdd);
  const islands: ClipperLib.Paths[] = [];
  const walk = (outers: ClipperLib.PolyNode[]) => {
    for (const o of outers) {
      islands.push([o.Contour(), ...o.Childs().map((h) => h.Contour())]);
      for (const h of o.Childs()) walk(h.Childs());
    }
  };
  walk(tree.Childs());
  return islands;
}

/** Clipper-Insel zurück in mm-Polys (Außenkontur zuerst, dann Löcher) */
export function islandPolys(island: ClipperLib.Paths): Poly[] {
  return island.map((path) => ({ pts: path.map((q) => ({ x: q.X / KSCALE, y: q.Y / KSCALE })), closed: true }));
}

/**
 * Füllbereiche fürs Zeilenfüllen (nur 'scan'; 'offset' füllt immer Insel für Insel).
 * 'shape': jede Insel (Außenkontur samt Löchern) für sich. 'group': je oberster Gruppe ein Bereich,
 * alles Ungruppierte gemeinsam in einem. Lochmarkierung wird hier gesetzt (Linie markiert nur mit Anschnitt).
 */
export function fillRegions(polys: Poly[], order: FillOrder): Poly[][] {
  if (order === 'all') return [polys];
  markHoles(polys);
  if (order === 'shape') return unionIslands(polys).map(islandPolys);
  const buckets = new Map<string | number, Poly[]>();
  const ungrouped: Poly[] = [];
  for (const p of polys) {
    if (!p.closed) continue;
    if (p.grp === undefined) ungrouped.push(p);
    else {
      let b = buckets.get(p.grp);
      if (!b) buckets.set(p.grp, (b = []));
      b.push(p);
    }
  }
  const out: Poly[][] = [];
  if (ungrouped.length) out.push(unionIslands(ungrouped).flatMap(islandPolys));
  for (const b of buckets.values()) {
    const isls = unionIslands(b).flatMap(islandPolys);
    if (isls.length) out.push(isls);
  }
  return out.filter((r) => r.length);
}

/**
 * Konturfolgende Füllung (Offset Fill): die Fläche (Gerade-Ungerade) wird in Ringen abgetragen, die der Kontur
 * nach innen folgen. Der erste Ring liegt einen halben Abstand innerhalb, damit die Gravur die gezeichneten Maße
 * behält. Jede zusammenhängende Fläche (Insel samt Löchern) wird vollständig von außen nach innen gefüllt,
 * bevor es zur nächstgelegenen weitergeht; jeder Ring beginnt am Punkt, der dem vorigen Ende am nächsten liegt.
 */
export function offsetFillRings(polys: Poly[], step: number, from: Pt, maxRings = 0): Poly[] {
  const closed = polys.filter((p) => p.closed);
  if (!closed.length || !(step > 0)) return [];
  const { Clipper, ClipperOffset, JoinType, EndType } = ClipperLib;
  // Inseln: Außenkontur mit ihren Löchern; Inseln in Löchern sind eigene Inseln
  const islands = unionIslands(polys);
  const limit = maxRings > 0 ? Math.min(Math.round(maxRings), MAX_RINGS) : MAX_RINGS;
  const signedAreaK = (p: ClipperLib.Path): number => {
    let a = 0;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j].X * p[i].Y - p[i].X * p[j].Y);
    return a / 2;
  };
  // Ring j = Material-Umriss in Tiefe (j + 0.5) * step: Außenkante und Lochkanten in einem
  // gemeinsamen Versatz von der Original-Insel aus, damit keine Fehlerkumulation entsteht.
  // Der zusammengeführte Ergebnis-Ring ist das tatsächliche Material nach der Versetzung.
  const ringsOf = (island: ClipperLib.Paths): Poly[] => {
    const outer = island[0];
    const holes = island.slice(1);
    const out: OffsetRing[] = [];
    for (let k = 0; k < limit; k++) {
      const d = (k + 0.5) * step;
      const co = new ClipperOffset(2, FLATTEN_TOL * KSCALE);
      co.AddPaths([outer, ...holes], JoinType.jtRound, EndType.etClosedPolygon);
      const next: ClipperLib.Paths = [];
      co.Execute(next, -d * KSCALE);
      const paths = Clipper.CleanPolygons(next, FLATTEN_TOL * KSCALE).filter((p) => p.length > 2);
      const net = paths.reduce((s, p) => s + signedAreaK(p), 0) / (KSCALE * KSCALE);
      // Material ist aufgebraucht oder das Loch hat es überdeckt: keine Ringe mehr ausgeben
      if (net <= MIN_RING_AREA) break;
      for (const p of paths) out.push({ pts: p.map((q) => ({ x: q.X / KSCALE, y: q.Y / KSCALE })), stage: k });
    }
    return spaceOffsetRings(out, step, islandPolys(island).map(p => p.pts));
  };
  const groups = islands.map(ringsOf).filter((g) => g.length);
  const dist2 = (a: Pt, b: Pt) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
  const nearest = (p: Poly, cur: Pt) => {
    if (!p.closed) {
      const last = p.pts.length - 1;
      return dist2(p.pts[0], cur) <= dist2(p.pts[last], cur) ? 0 : last;
    }
    let best = 0;
    for (let j = 1; j < p.pts.length; j++) if (dist2(p.pts[j], cur) < dist2(p.pts[best], cur)) best = j;
    return best;
  };
  const out: Poly[] = [];
  let cur = from;
  const done = new Uint8Array(groups.length);
  for (let k = 0; k < groups.length; k++) {
    // nächste Insel nach ihrem äußersten Ring
    let gi = -1,
      gd = Infinity;
    for (let i = 0; i < groups.length; i++) {
      if (done[i]) continue;
      const d = dist2(groups[i][0].pts[nearest(groups[i][0], cur)], cur);
      if (d < gd) [gd, gi] = [d, i];
    }
    done[gi] = 1;
    for (const r of groups[gi]) {
      const k = nearest(r, cur);
      const q = r.closed ? startAt(r, k) : k ? { ...r, pts: r.pts.slice().reverse() } : r;
      out.push(q);
      cur = q.closed ? q.pts[0] : q.pts.at(-1)!;
    }
  }
  return out;
}

/** Haltestege gleichmäßig über den Umfang einer geschlossenen Form verteilen */
export function addTabs(p: Poly, T: TabSettings): Poly {
  const P = p.pts,
    n = P.length;
  if (!p.closed || n < 3 || !(T.size > 0)) return p;
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = P[i],
      b = P[(i + 1) % n];
    cum[i + 1] = cum[i] + Math.hypot(b.x - a.x, b.y - a.y);
  }
  const total = cum[n];
  let k = T.useCount ? Math.round(T.count) : Math.max(1, Math.round(total / Math.max(0.1, T.spacing)));
  // Optionale Begrenzung: Deckel zuerst, Boden danach; die Passform-Regel unten gewinnt immer.
  // Zählwerte deckeln, damit die Passform-Schleife immer terminiert (Import-/API-Daten sind nicht UI-begrenzt).
  if (T.maxTabs > 0) k = Math.min(k, Math.round(T.maxTabs));
  if (T.minTabs > 1) k = Math.max(k, Math.round(T.minTabs));
  if (!Number.isFinite(k)) return p;
  if (k > 100000) k = 100000;
  // Stege dürfen höchstens die Hälfte des Umfangs ausmachen
  while (k > 0 && T.size >= (total / k) * 0.5) k--;
  if (k < 1) return p;
  const step = total / k,
    half = T.size / 2;
  const cuts: number[] = [];
  for (let j = 0; j < k; j++) cuts.push(step * (j + 0.5) - half, step * (j + 0.5) + half);
  const inTab = (d: number) => Math.abs(d - step * (Math.floor(d / step) + 0.5)) < half;
  const pts: Pt[] = [],
    off: number[] = [];
  let b = 0;
  for (let i = 0; i < n; i++) {
    const a = P[i],
      e = P[(i + 1) % n];
    const d0 = cum[i],
      d1 = cum[i + 1],
      l = d1 - d0;
    pts.push(a);
    let last = d0;
    while (b < cuts.length && cuts[b] <= d0) b++;
    while (l > 1e-9 && b < cuts.length && cuts[b] < d1) {
      const t = (cuts[b] - d0) / l;
      // Steg = 2 (ggf. reduzierte Leistung), sonst 0; 1 bleibt der Perforation vorbehalten
      off.push(inTab((last + cuts[b]) / 2) ? 2 : 0);
      pts.push({ x: a.x + (e.x - a.x) * t, y: a.y + (e.y - a.y) * t });
      last = cuts[b++];
    }
    off.push(inTab((last + d1) / 2) ? 2 : 0);
  }
  return { pts, closed: true, off: Uint8Array.from(off), fixed: p.fixed, hole: p.hole, grp: p.grp };
}

/** Haltestege für alle geschlossenen Formen eines Layers; innere Formen auf Wunsch auslassen */
export function withTabs(polys: Poly[], T: TabSettings): Poly[] {
  const boxes = boxesOf(polys);
  // Haltesteg-Ausschluss für Innenformen nach derselben Regel wie die Schnittreihenfolge (Issue #219):
  // erster Punkt oder Rahmenmitte im Container, identische Rahmen einseitig gezählt.
  const inner = (i: number) => polys.some((_, j) => containsStrict(polys, boxes, i, j));
  return polys.map((p, i) => (p.closed && !(T.skipInner && inner(i)) ? addTabs(p, T) : p));
}
