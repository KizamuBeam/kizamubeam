// Sketch mode: shared helpers, relation buttons and labels.
import { ConType, SkCon, SkEnt, Sketch, addCon, coincidentRoots, entOf, ptOf, validCircleDiameter } from '../../sketch/model';
import { type GenShape, Obj, Pt } from '../../model';
import { type SketchConstrMode } from '../../sketch/constrLines';
import { isConstructionGeometry } from '../../sketch/sidepanel';
import { sketchSlots } from '../../sketch/slot';
import { t } from '../../i18n';
import { type SkHit, type SketchRelationAction } from './types';

/** Toleranz für automatische Beziehungen beim Zeichnen (Grad) */
const AUTO_DEG = 3;

/** Hinweis des Konstruktionslinien-Werkzeugs je Modus (Werkzeug-Button). */
export function constrTip(mode: SketchConstrMode): string {
  switch (mode) {
    case 'horizontal': return t('Konstruktionslinie: einen Punkt anklicken — waagrechte unendliche Linie.');
    case 'vertical': return t('Konstruktionslinie: einen Punkt anklicken — senkrechte unendliche Linie.');
    case 'angle': return t('Konstruktionslinie: Ankerpunkt und dann Richtung anklicken — Winkellinie.');
    case 'parallel': return t('Konstruktionslinie: eine Linie und dann einen Punkt anklicken — parallele unendliche Linie.');
    case 'perpendicular': return t('Konstruktionslinie: eine Linie und dann einen Punkt anklicken — senkrechte unendliche Linie.');
    case 'externalTangent': return t('Konstruktionslinie: einen Kreis oder Bogen und dann einen Punkt anklicken — Tangente von außen.');
    case 'pointTangent': return t('Konstruktionslinie: eine Kurve und dann einen Punkt darauf anklicken — Tangente am Punkt.');
    case 'twoTangent': return t('Konstruktionslinie: zwei Kreise oder Bögen anklicken — gemeinsame Tangente, nächst zum Zeiger.');
    case 'bisector': return t('Konstruktionslinie: zwei Linien anklicken — Winkelhalbierende, nächst zum Zeiger.');
    default: return t('Konstruktionslinie: zwei Punkte anklicken — die Linie ist unendlich und bleibt Konstruktion.');
  }
}

export const isSketchObj = (o: Obj | null | undefined): o is Obj & { shape: GenShape } => !!o && o.shape.kind === 'gen' && o.shape.gen === 'sketch';

export function validRoundDimension(sk: Sketch, c: Pick<SkCon, 't' | 'r'>, value: number): boolean {
  if (c.t !== 'diameter' && c.t !== 'radius') return true;
  const e = entOf(sk, c.r[0]);
  const center = e && (e.t === 'circle' || e.t === 'arc') ? ptOf(sk, e.c) : undefined;
  return !center || validCircleDiameter(center, c.t === 'radius' ? 2 * value : value);
}


// ---------- Hilfen ----------

export function segDist(x: number, y: number, a: Pt, b: Pt): number {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const tt = l2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
  return Math.hypot(a.x + dx * tt - x, a.y + dy * tt - y);
}

/** Automatische Beziehung für eine neu gezeichnete Linie: fast waagrecht/senkrecht */
export function autoConstrain(sk: Sketch, l: SkEnt) {
  if (l.t !== 'line') return;
  const a = ptOf(sk, l.a)!,
    b = ptOf(sk, l.b)!;
  const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  const off = (v: number) => Math.min(Math.abs(v), Math.abs(180 - Math.abs(v)));
  if (off(ang) < AUTO_DEG) addCon(sk, 'horizontal', [l.id]);
  else if (Math.abs(Math.abs(ang) - 90) < AUTO_DEG) addCon(sk, 'vertical', [l.id]);
}

export const CON_BUTTONS = ['coincident', 'joinEnds', 'horizontal', 'vertical', 'parallel', 'collinear', 'perpendicular', 'equal', 'tangent', 'concentric', 'midpoint', 'symmetric', 'fixed'] as const satisfies readonly SketchRelationAction[];

export const CON_LABELS: Record<SketchRelationAction, string> = {
  coincident: t('Deckungsgleich'),
  joinEnds: t('Endpunkte verbinden'),
  horizontal: t('Horizontal|Beziehung'),
  vertical: t('Vertikal|Beziehung'),
  parallel: t('Parallel'),
  collinear: t('Auf derselben Geraden'),
  perpendicular: t('Senkrecht|Beziehung'),
  equal: t('Gleich|Beziehung'),
  fixed: t('Fest|Beziehung'),
  pointOnLine: t('Punkt auf Linie'),
  pointOnCircle: t('Punkt auf Kreis'),
  intersection: t('Schnittpunkt'),
  midpoint: t('Mittelpunkt|Beziehung'),
  segmentFraction: t('Anteil der Strecke'),
  arcSpan: t('Anteil des Kreisbogens'),
  symmetric: t('Symmetrisch'),
  tangent: t('Tangential'),
  concentric: t('Konzentrisch'),
  distance: t('Abstand'),
  hdistance: t('Waagrechter Abstand'),
  vdistance: t('Senkrechter Abstand'),
  angle: t('Winkel'),
  radius: t('Radius'),
  diameter: t('Durchmesser'),
  radialOffset: t('Kreisversatz'),
  arcLength: t('Bogenlänge'),
};

/** Kurzzeichen der Beziehungen an der Geometrie */
export const CON_GLYPHS: Partial<Record<SketchRelationAction, string>> = {
  horizontal: 'H', vertical: 'V', parallel: '∥', perpendicular: '⊥', equal: '=', fixed: '⚓', pointOnLine: '⋯', pointOnCircle: '◌', intersection: '×',
  midpoint: 'M', symmetric: '⇹', tangent: 'T', concentric: '◎', coincident: '•', collinear: '━ ━',
};

export const dimTitle = (type: ConType, r: number[]) => (type === 'distance' && r.length === 1 ? t('Länge') : CON_LABELS[type]);

export function sketchDimensionTitle(c: SkCon, slots: ReturnType<typeof sketchSlots>) {
  if (slots.some((slot) => slot.width.id === c.id)) return t('Langlochbreite');
  if (slots.some((slot) => slot.distance?.id === c.id)) return t('Langloch-Mittelpunktsabstand');
  return dimTitle(c.t, c.r);
}

/**
 * Beziehungen, die sich aus der Auswahl für eine Art ergeben (null = passt nicht).
 * Mehrere gleichartige Elemente bekommen die Beziehung paarweise zum ersten (z. B. drei Linien gleich lang).
 */
export function sketchOpenEnds(sk: Sketch): Map<number, number> {
  const root = coincidentRoots(sk), incident = new Map<number, number[]>();
  for (const e of sk.ents) {
    if (isConstructionGeometry(e) || e.t === 'circle' || e.t === 'ellipse' || e.t === 'point') continue;
    for (const p of e.t === 'line' ? [e.a, e.b] : [e.s, e.e]) {
      const id = root(p);
      const list = incident.get(id) ?? [];
      list.push(e.id);
      incident.set(id, list);
    }
  }
  const result = new Map<number, number>();
  for (const p of sk.pts) {
    const list = incident.get(root(p.id));
    if (list?.length === 1) result.set(p.id, list[0]);
  }
  return result;
}

export function canPickRelationPart(sk: Sketch, sel: ReadonlySet<number>, hit: NonNullable<SkHit>, type: SketchRelationAction) {
  if (type === 'symmetric') {
    const points = [...sel].filter((id) => ptOf(sk, id)).length;
    return hit.kind === 'pt' ? points < 2 : sel.size === points && entOf(sk, hit.id)?.t === 'line';
  }
  if (sel.size) return false;
  if (type === 'fixed') return hit.kind === 'pt';
  if (type === 'coincident' || type === 'concentric' || type === 'midpoint') {
    return hit.kind === 'pt' || (type === 'coincident' || (entOf(sk, hit.id)?.t === 'line') === (type === 'midpoint'));
  }
  if (hit.kind === 'pt') return type === 'horizontal' || type === 'vertical';
  return type === 'tangent' || type === 'equal' || entOf(sk, hit.id)?.t === 'line';
}

export function conFromSel(sk: Sketch, sel: number[], type: SketchRelationAction): { t: ConType; r: number[] }[] | null {
  const pts = sel.filter((id) => ptOf(sk, id));
  const ents = sel.map((id) => entOf(sk, id)).filter((e): e is SkEnt => !!e);
  // Punkt-Elemente tragen keine Beziehungen (Bezugspunkte schon) — sie nehmen nicht an Profilen teil.
  if (ents.some((e) => e.t === 'point')) return null;
  const lines = ents.filter((e) => e.t === 'line');
  const rounds = ents.filter((e) => e.t === 'circle' || e.t === 'arc');
  if (pts.length + ents.length !== sel.length || !sel.length || new Set(sel).size !== sel.length) return null;
  const pairs = (list: SkEnt[], tt: ConType) => list.slice(1).map((e) => ({ t: tt, r: [list[0].id, e.id] }));
  switch (type) {
    case 'joinEnds': {
      if (pts.length !== 2 || sel.length !== 2) return null;
      const ends = sketchOpenEnds(sk);
      const [a, b] = pts.map((id) => ends.get(id));
      if (a === undefined || b === undefined || a === b) return null;
      return [{ t: 'coincident', r: pts }];
    }
    case 'coincident':
      if (pts.length === 2 && !ents.length) return [{ t: 'coincident', r: pts }];
      if (pts.length === 1 && lines.length === 1 && !rounds.length) return [{ t: 'pointOnLine', r: [pts[0], lines[0].id] }];
      if (pts.length === 1 && rounds.length === 1 && !lines.length) return [{ t: 'pointOnCircle', r: [pts[0], rounds[0].id] }];
      if (lines.length === 2 && sel.length === 2) {
        const [a, b] = lines;
        const candidates = [a.a, a.b].flatMap((p) => [b.a, b.b].map((q) => {
          const u = ptOf(sk, p)!, v = ptOf(sk, q)!;
          return { p, q, distance: Math.hypot(u.x - v.x, u.y - v.y) };
        })).sort((u, v) => u.distance - v.distance || u.p - v.p || u.q - v.q);
        const { p, q } = candidates[0];
        const root = coincidentRoots(sk);
        return root(p) === root(q) ? null : [{ t: 'coincident', r: [p, q] }];
      }
      return null;
    case 'horizontal':
    case 'vertical':
      if (lines.length && !pts.length && !rounds.length) return lines.map((l) => ({ t: type, r: [l.id] }));
      if (pts.length === 2 && !ents.length) return [{ t: type, r: pts }];
      return null;
    case 'parallel':
    case 'perpendicular':
      if (lines.length >= 2 && lines.length === sel.length && (type === 'parallel' || lines.length === 2)) return pairs(lines, type);
      return null;
    case 'collinear': {
      if (lines.length !== 2 || sel.length !== 2 || lines[0].id === lines[1].id) return null;
      const [a, b] = lines;
      const root = coincidentRoots(sk);
      const has = (t: ConType, ...r: number[]) => sk.cons.some((c) => c.t === t && c.r.length === r.length && r.every((id) => c.r.includes(id)));
      const on = (p: number, l: typeof a) => [l.a, l.b].some((q) => root(p) === root(q))
        || sk.cons.some((c) => c.t === 'pointOnLine' && c.r[1] === l.id && root(c.r[0]) === root(p));
      const aOnB = [a.a, a.b].filter((p) => on(p, b));
      const bOnA = [b.a, b.b].filter((p) => on(p, a));
      if (aOnB.length === 2 || bOnA.length === 2) return null;
      const axial = (dir: 'horizontal' | 'vertical', l: typeof a) => has(dir, l.id) || sk.cons.some((c) =>
        c.t === dir && c.r.length === 2 && [l.a, l.b].every((p) => c.r.some((q) => root(p) === root(q))));
      const parallel = has('parallel', a.id, b.id)
        || (['horizontal', 'vertical'] as const).some((dir) => axial(dir, a) && axial(dir, b));
      const onLine = aOnB.length || bOnA.length;
      const result: { t: ConType; r: number[] }[] = [];
      if (!parallel) result.push({ t: 'parallel', r: [a.id, b.id] });
      if (!onLine) result.push({ t: 'pointOnLine', r: [b.a, a.id] });
      return result.length ? result : null;
    }
    case 'equal':
      if (lines.length >= 2 && lines.length === sel.length) return pairs(lines, 'equal');
      if (rounds.length >= 2 && rounds.length === sel.length) return pairs(rounds, 'equal');
      return null;
    case 'tangent':
      // Ellipsen ausgenommen (Paket D: kein Solver-Primitiv, keine Tangenten-Bindung).
      if (ents.length === 2 && !pts.length && rounds.length >= 1 && ents.every((e) => e.t !== 'ellipse')) return [{ t: 'tangent', r: [ents[0].id, ents[1].id] }];
      return null;
    case 'concentric':
      if (rounds.length >= 2 && rounds.length === sel.length) return pairs(rounds, 'concentric');
      if (pts.length === 1 && rounds.length === 1) {
        const center = rounds[0].c;
        const root = coincidentRoots(sk);
        if (root(center) !== root(pts[0])) return [{ t: 'coincident', r: [center, pts[0]] }];
      }
      return null;
    case 'midpoint':
      if (pts.length === 1 && lines.length === 1 && sel.length === 2) return [{ t: 'midpoint', r: [pts[0], lines[0].id] }];
      return null;
    case 'symmetric':
      if (pts.length === 2 && lines.length === 1 && sel.length === 3) return [{ t: 'symmetric', r: [pts[0], pts[1], lines[0].id] }];
      return null;
    case 'fixed':
      if (pts.length && !ents.length) return pts.map((p) => ({ t: 'fixed', r: [p] }));
      return null;
    default:
      return null;
  }
}
