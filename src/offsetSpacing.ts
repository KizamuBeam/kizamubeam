import type { Poly } from './gcode/geometry';
import type { Pt } from './model';

export interface OffsetRing {
  pts: Pt[];
  stage: number;
}

interface Span {
  lo: number;
  hi: number;
}

interface Edit extends Span {
  // Segmentparameter in Laufrichtung. Ohne Punkte wird dieses Stück ausgelassen,
  // mit Punkten durch den (ggf. mehrteiligen) Ersatzpfad verbunden.
  points?: Pt[];
}

interface Edge {
  a: Pt;
  b: Pt;
  dir: Pt;
  id: number;
  edits: Edit[];
}

interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface EdgeIndex {
  bounds: Bounds;
  edges?: Edge[];
  children?: [EdgeIndex, EdgeIndex];
}

interface Axes {
  origin: Pt;
  tangent: Pt;
  normal: Pt;
}

interface ProjectedEdge {
  edge: Edge;
  a: Pt;
  b: Pt;
}

interface Profile {
  low: ProjectedEdge;
  high: ProjectedEdge;
  span: Span;
  inner?: Profile;
}

// Clipper rundet die Offset-Koordinaten auf 0,1 µm.
const TOL = 0.0002;
const EPS = 1e-9;
const OPPOSING = Math.cos(2 * Math.PI / 180);
const FOLLOWING = Math.cos(10 * Math.PI / 180);
// Länge der weichen Ein-/Ausläufe versetzter Bahnen, in Zeilenabständen: volle
// Verschiebung nur im Engstellen-Kern, davor und dahinter kosinusförmig einblenden,
// damit keine Knicke und keine Mikro-Eilfahrten entstehen.
const FEATHER = 2.5;
const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y;
const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const coincident = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y) <= EPS;
/** Kosinus-Rampe 0 → 1 mit waagrechten Tangenten an beiden Enden (ruckfreier Übergang). */
const ease = (t: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, t)));

function boundsOf(points: Pt[], pad = 0): Bounds {
  return {
    x0: Math.min(...points.map(p => p.x)) - pad, y0: Math.min(...points.map(p => p.y)) - pad,
    x1: Math.max(...points.map(p => p.x)) + pad, y1: Math.max(...points.map(p => p.y)) + pad,
  };
}

/** Kleine AABB-Hierarchie je Stufe: auch lange Kanten müssen nur einmal gespeichert werden. */
function indexEdges(edges: Edge[]): EdgeIndex {
  const bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const { a, b } of edges) {
    bounds.x0 = Math.min(bounds.x0, a.x, b.x);
    bounds.y0 = Math.min(bounds.y0, a.y, b.y);
    bounds.x1 = Math.max(bounds.x1, a.x, b.x);
    bounds.y1 = Math.max(bounds.y1, a.y, b.y);
  }
  if (edges.length <= 8) return { bounds, edges };
  const axis = bounds.x1 - bounds.x0 >= bounds.y1 - bounds.y0 ? 'x' : 'y';
  edges.sort((a, b) => a.a[axis] + b.a[axis] - b.a[axis] - b.b[axis]);
  const mid = edges.length >> 1;
  return { bounds, children: [indexEdges(edges.slice(0, mid)), indexEdges(edges.slice(mid))] };
}

function nearby(index: EdgeIndex, box: Bounds, out: Edge[] = []): Edge[] {
  const b = index.bounds;
  if (b.x0 > box.x1 || b.x1 < box.x0 || b.y0 > box.y1 || b.y1 < box.y0) return out;
  if (index.edges) {
    for (const e of index.edges) {
      if (Math.min(e.a.x, e.b.x) <= box.x1 && Math.max(e.a.x, e.b.x) >= box.x0 &&
          Math.min(e.a.y, e.b.y) <= box.y1 && Math.max(e.a.y, e.b.y) >= box.y0) out.push(e);
    }
  } else for (const child of index.children!) nearby(child, box, out);
  return out;
}

function axesOf(low: Edge, high: Edge): Axes {
  const d = sub(low.dir, high.dir);
  const len = Math.hypot(d.x, d.y);
  const tangent = { x: d.x / len, y: d.y / len };
  return { origin: low.a, tangent, normal: { x: -tangent.y, y: tangent.x } };
}

function project(edge: Edge, axes: Axes): ProjectedEdge {
  const point = (p: Pt) => {
    const d = sub(p, axes.origin);
    return { x: dot(d, axes.tangent), y: dot(d, axes.normal) };
  };
  return { edge, a: point(edge.a), b: point(edge.b) };
}

const parameterAt = (e: ProjectedEdge, x: number) => (x - e.a.x) / (e.b.x - e.a.x);
const heightAt = (e: ProjectedEdge, x: number) => e.a.y + (e.b.y - e.a.y) * parameterAt(e, x);
const extent = (e: ProjectedEdge): Span => ({ lo: Math.min(e.a.x, e.b.x), hi: Math.max(e.a.x, e.b.x) });
const intersect = (a: Span, b: Span): Span => ({ lo: Math.max(a.lo, b.lo), hi: Math.min(a.hi, b.hi) });
const hasLength = (s: Span) => s.hi - s.lo > TOL;

function world(axes: Axes, x: number, y: number): Pt {
  return {
    x: axes.origin.x + x * axes.tangent.x + y * axes.normal.x,
    y: axes.origin.y + x * axes.tangent.y + y * axes.normal.y,
  };
}

/** Nur den Teil behalten, auf dem der Querabstand im gewünschten Intervall liegt. */
function clipGap(low: ProjectedEdge, high: ProjectedEdge, span: Span, min: number, max: number): Span | null {
  if (!hasLength(span)) return null;
  const g0 = heightAt(high, span.lo) - heightAt(low, span.lo);
  const g1 = heightAt(high, span.hi) - heightAt(low, span.hi);
  if (Math.abs(g0 - g1) < EPS) return g0 >= min && g0 <= max ? span : null;
  const t0 = (min - g0) / (g1 - g0);
  const t1 = (max - g0) / (g1 - g0);
  const length = span.hi - span.lo;
  const clipped = { lo: span.lo + Math.max(0, Math.min(t0, t1)) * length, hi: span.lo + Math.min(1, Math.max(t0, t1)) * length };
  return hasLength(clipped) ? clipped : null;
}

function outward(index: EdgeIndex, side: ProjectedEdge, span: Span, axes: Axes, sign: -1 | 1, step: number) {
  // Die Nachbarstufe ist um genau step versetzt; an Kurven sind deren Segmente nur näherungsweise parallel.
  const min = step * 0.75;
  const max = step * 1.25;
  const search = boundsOf([span.lo, span.hi].flatMap(x => [min, max].map(d => world(axes, x, heightAt(side, x) + sign * d))), TOL);
  const matches: { edge: ProjectedEdge; span: Span }[] = [];
  for (const edge of nearby(index, search)) {
    if (dot(edge.dir, side.edge.dir) < FOLLOWING || dot(edge.dir, axes.tangent) * -sign < FOLLOWING) continue;
    const candidate = project(edge, axes);
    const common = intersect(span, extent(candidate));
    const range = sign < 0 ? clipGap(candidate, side, common, min, max) : clipGap(side, candidate, common, min, max);
    if (range) matches.push({ edge: candidate, span: range });
  }
  return matches;
}

/** Ersatzpfad mit weichen Ein-/Ausläufen: im Kern volle Verschiebung aufs Sollraster,
 * davor und dahinter kosinusförmig (je bis FEATHER * step) zurück auf die Originalbahn. */
function featheredEdit(e: ProjectedEdge, span: Span, axes: Axes, slot: number, locate: (x: number, slot: number) => number, step: number): Edit {
  const range = extent(e);
  const reach = FEATHER * step;
  const flo = Math.max(range.lo, span.lo - reach);
  const fhi = Math.min(range.hi, span.hi + reach);
  const leadIn = span.lo - flo, leadOut = fhi - span.hi;
  const xs: number[] = [flo];
  const ds = step / 4;
  for (let d = leadIn - ds; d > 0; d -= ds) xs.push(span.lo - d);
  xs.push(Math.max(span.lo, flo));
  if (span.hi - span.lo > ds * 2) {
    const mid = Math.ceil((span.hi - span.lo) / ds);
    for (let k = 1; k < mid; k++) xs.push(span.lo + (span.hi - span.lo) * k / mid);
  }
  xs.push(Math.min(span.hi, fhi));
  for (let d = ds; d < leadOut; d += ds) xs.push(span.hi + d);
  xs.push(fhi);
  const points: Pt[] = [];
  for (const x of xs) {
    const base = heightAt(e, x);
    const w = x <= span.lo ? (leadIn <= EPS ? 1 : ease(1 - (span.lo - x) / leadIn))
      : x >= span.hi ? (leadOut <= EPS ? 1 : ease(1 - (x - span.hi) / leadOut)) : 1;
    const y = base + (locate(x, slot) - base) * w;
    const q = world(axes, x, y);
    if (!points.length || !coincident(points.at(-1)!, q)) points.push(q);
  }
  if (e.a.x > e.b.x) points.reverse();
  const a = parameterAt(e, flo), b = parameterAt(e, fhi);
  return { lo: Math.max(0, Math.min(a, b)), hi: Math.min(1, Math.max(a, b)), points };
}

/** Die Anker müssen im selben Materialstreifen liegen; dazwischen darf keine Insel- oder Lochkante liegen. */
function crossesBoundary(index: EdgeIndex, low: ProjectedEdge, high: ProjectedEdge, span: Span, axes: Axes): boolean {
  const { lo, hi } = span;
  const corners = [
    world(axes, lo, heightAt(low, lo)), world(axes, hi, heightAt(low, hi)),
    world(axes, hi, heightAt(high, hi)), world(axes, lo, heightAt(high, lo)),
  ];
  return nearby(index, boundsOf(corners)).some(({ a, b }) => {
    let start = 0, end = 1;
    for (const [i, corner] of corners.entries()) {
      const side = sub(corners[(i + 1) % corners.length], corner);
      if (Math.hypot(side.x, side.y) <= EPS) continue;
      const normal = { x: -side.y, y: side.x };
      const da = dot(normal, sub(a, corner)), db = dot(normal, sub(b, corner));
      if (da < 0 && db < 0) return false;
      if (da < 0) start = Math.max(start, da / (da - db));
      if (db < 0) end = Math.min(end, da / (da - db));
      if (start > end) return false;
    }
    return true;
  });
}

/** Eine Korrektur immer für den ganzen Querschnitt reservieren, damit überlappende Kandidaten keine Spuren doppeln. */
function applyProfile(outer: Profile, span: Span, axes: Axes, step: number, merge: boolean, boundary: EdgeIndex): void {
  if (crossesBoundary(boundary, outer.low, outer.high, span, axes)) return;
  const left: ProjectedEdge[] = [];
  const right: ProjectedEdge[] = [];
  for (let p: Profile | undefined = outer; p; p = p.inner) {
    left.push(p.low);
    right.push(p.high);
  }
  right.reverse();
  const n = left.length;
  const ordered = left.concat(right);
  // Reservierung mit den weichen Ausläufen: benachbarte Korrekturen derselben Kante
  // dürfen sich auch in den Rampen nicht berühren.
  const reach = FEATHER * step;
  const reserved: Edit[] = ordered.map((e) => {
    const range = extent(e);
    const flo = Math.max(range.lo, span.lo - reach), fhi = Math.min(range.hi, span.hi + reach);
    const a = parameterAt(e, flo), b = parameterAt(e, fhi);
    return { lo: Math.max(0, Math.min(a, b)), hi: Math.min(1, Math.max(a, b)) };
  });
  if (ordered.some(({ edge }, i) => edge.edits.some(edit => {
    const shared = intersect(edit, reserved[i]);
    return shared.hi - shared.lo > EPS;
  }))) return;
  const first = ordered[0], last = ordered.at(-1)!;
  const gaps = ordered.length - 1 - +merge;
  const locate = (x: number, slot: number) => {
    const a = heightAt(first, x), b = heightAt(last, x);
    return gaps ? a + (b - a) * slot / gaps : (a + b) / 2;
  };
  const changes: { edge: Edge; edit: Edit }[] = [];
  for (const [i, e] of ordered.entries()) {
    // Beim Zusammenlegen trägt eine der beiden Mittelspuren die Mitte weiter (weich
    // ein-/auslaufend, Ring bleibt ein Stück); die andere entfällt dort ersatzlos.
    const deleted = merge && i === n;
    if (deleted) {
      changes.push({ edge: e.edge, edit: reserved[i] });
      continue;
    }
    const slot = merge ? (i > n ? i - 1 : i) : i;
    const y0 = locate(span.lo, slot), y1 = locate(span.hi, slot);
    const d0 = y0 - heightAt(e, span.lo), d1 = y1 - heightAt(e, span.hi);
    // Verschobene Bahnen bleiben im ursprünglichen Material (erster Offset: step/2).
    if (Math.max(Math.abs(d0), Math.abs(d1)) > step / 2 + TOL) return;
    if (!merge && (i < n ? Math.max(d0, d1) > TOL : Math.min(d0, d1) < -TOL)) return;
    if (Math.max(Math.abs(d0), Math.abs(d1)) <= EPS) continue;
    changes.push({ edge: e.edge, edit: featheredEdit(e, span, axes, slot, locate, step) });
  }
  for (const { edge, edit } of changes) edge.edits.push(edit);
}

function correctStrip(inner: Profile, indices: EdgeIndex[], stage: number, axes: Axes, step: number, boundary: EdgeIndex): void {
  let profiles = [inner];
  for (let i = stage - 1; i >= 0 && profiles.length; i--) {
    const next: Profile[] = [];
    for (const p of profiles) {
      const lows = outward(indices[i], p.low, p.span, axes, -1, step);
      const highs = outward(indices[i], p.high, p.span, axes, 1, step);
      for (const low of lows) for (const high of highs) {
        const span = intersect(low.span, high.span);
        if (span.hi - span.lo >= step - TOL) next.push({ low: low.edge, high: high.edge, span, inner: p });
      }
    }
    profiles = next;
  }
  // Die beiden Sollfehler sind gleich, wenn der Mittelwert der zwei möglichen Rasterabstände step ist.
  // Bei nur einem Ring zählt der halbe Abstand zur Materialkante; dann ist die Grenze step/2.
  const k = 2 * stage + 1;
  const switchSpan = stage ? 2 * k * (k - 1) * step / (2 * k - 1) : step / 2;
  for (const p of profiles) {
    const merged = clipGap(p.low, p.high, p.span, 0, switchSpan);
    if (merged) applyProfile(p, merged, axes, step, true, boundary);
    if (!stage || (merged?.lo === p.span.lo && merged.hi === p.span.hi)) continue;
    const redistributed = clipGap(p.low, p.high, p.span, switchSpan, Infinity);
    if (redistributed) applyProfile(p, redistributed, axes, step, false, boundary);
  }
}

function rebuildRing(ring: OffsetRing, edges: Edge[], step: number): Poly[] {
  if (!edges.some(e => e.edits.length)) return [{ pts: ring.pts, closed: true }];
  for (const e of edges) e.edits.sort((a, b) => a.lo - b.lo);
  const pieces: Pt[][] = [];
  let pts: Pt[] = [];
  const piece = (a: Pt, b: Pt) => {
    if (coincident(a, b)) return;
    if (!pts.length || !coincident(pts.at(-1)!, a)) {
      pts = [a];
      pieces.push(pts);
    }
    pts.push(b);
  };
  for (const [i, edge] of edges.entries()) {
    const { a, b, edits } = edge;
    if (!edits.length && Math.hypot(b.x - a.x, b.y - a.y) <= step + TOL) {
      const prev = edges[(i + edges.length - 1) % edges.length].edits.at(-1);
      const next = edges[(i + 1) % edges.length].edits[0];
      if (prev && prev.hi >= 1 - EPS && next && next.lo <= EPS) {
        // Kurze Stirnseite zwischen zwei bearbeiteten Flanken: mitverschieben bzw. mitentfernen.
        if (prev.points?.length && next.points?.length) {
          piece(prev.points.at(-1)!, next.points[0]);
          continue;
        }
        if (!prev.points && !next.points && Math.hypot(b.x - a.x, b.y - a.y) <= step / 2 + TOL) continue;
      }
    }
    let pos = 0;
    for (const edit of edits) {
      if (edit.lo > pos + EPS) piece(lerp(a, b, pos), lerp(a, b, edit.lo));
      if (edit.points) {
        let cur = lerp(a, b, edit.lo);
        for (const q of edit.points) {
          piece(cur, q);
          cur = q;
        }
      } else pts = [];
      pos = edit.hi;
    }
    if (pos < 1 - EPS) piece(lerp(a, b, pos), b);
  }
  // Mikro-Lücken aus abgeschnittenen Auslauframpen verbunden gravieren statt als Eilfahrt:
  // Lösch-Lücken sind mindestens einen Zeilenabstand lang, alles darunter ist ein Trenn-Artefakt.
  const JOIN = Math.min(0.03, step / 2);
  const near = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y) <= JOIN;
  for (let i = pieces.length - 1; i > 0; i--) {
    if (near(pieces[i - 1].at(-1)!, pieces[i][0])) {
      pieces[i - 1].push(...pieces[i]);
      pieces.splice(i, 1);
    }
  }
  const first = pieces[0], last = pieces.at(-1);
  if (last && last !== first && near(last.at(-1)!, first[0])) {
    if (!coincident(last.at(-1)!, first[0])) last.push(first[0]);
    pieces[0] = last.concat(first.slice(1));
    pieces.pop();
  }
  return pieces.map(pts => {
    const closed = coincident(pts[0], pts.at(-1)!);
    return { pts: closed ? pts.slice(0, -1) : pts, closed };
  });
}

/** Gegenüberliegende Offset-Bahnen derselben Insel lokal umstaffeln oder zur Mitte zusammenführen. */
export function spaceOffsetRings(rings: OffsetRing[], step: number, outline: Pt[][]): Poly[] {
  if (!rings.length) return [];
  let id = 0;
  const edgesOf = (pts: Pt[]) => {
    const edges: Edge[] = [];
    for (const [i, a] of pts.entries()) {
      const b = pts[(i + 1) % pts.length];
      const d = sub(b, a), len = Math.hypot(d.x, d.y);
      if (len <= EPS) continue;
      edges.push({ a, b, dir: { x: d.x / len, y: d.y / len }, id: id++, edits: [] });
    }
    return edges;
  };
  const boundary = indexEdges(outline.flatMap(edgesOf));
  const stages: Edge[][] = [];
  const ringEdges = rings.map(({ pts, stage }) => {
    const edges = edgesOf(pts);
    const atStage = (stages[stage] ??= []);
    for (const edge of edges) atStage.push(edge);
    return edges;
  });
  const indices = stages.map(edges => indexEdges(edges.slice()));
  for (let stage = stages.length - 1; stage >= 0; stage--) {
    for (const a of stages[stage]) {
      for (const b of nearby(indices[stage], boundsOf([a.a, a.b], step))) {
        if (b.id <= a.id || dot(a.dir, b.dir) > -OPPOSING) continue;
        // Clipper orientiert Außen- und Lochkonturen so, dass Material links der Laufrichtung liegt.
        const axes = axesOf(a, b);
        const low = project(a, axes), high = project(b, axes);
        const span = clipGap(low, high, intersect(extent(low), extent(high)), 0, step - TOL);
        // Ein punktuelles Annähern an einer Rundung ist noch keine parallele Doppelspur.
        if (span && span.hi - span.lo >= step - TOL) correctStrip({ low, high, span }, indices, stage, axes, step, boundary);
      }
    }
  }
  const out: Poly[] = [];
  for (const [i, ring] of rings.entries()) out.push(...rebuildRing(ring, ringEdges[i], step));
  return out;
}
