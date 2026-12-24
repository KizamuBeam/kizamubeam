// Sketch mode: pattern draft model, validation, preview and spacing arrows.
import { type Editor } from '../../editor';
import { type PatternExpressionKey, type SketchPattern, validPatternExpression, asWholeCount, MAX_PATTERN_COPIES, MAX_PATTERN_ANGLE } from '../../sketch/pattern';
import { Pt, type SubPath, Obj } from '../../model';
import { Sketch, cloneSketch, entOf, entPoints, ptOf, sketchSubs, sketchJson, parseSketch } from '../../sketch/model';
import { type UpdatePatternParams, patternContainingCopy, updatePattern, mirrorEntities, buildCircularPattern, patternChildren, buildRectangularPattern } from '../../sketch/patternBuild';
import { evalExpr } from '../../dom';
import { isSketchObj } from './helpers';
import { usesName, renameInExpr } from '../../params';

// ---------- Muster-Fenster (Phase 2) ----------

export type PatternToolKind = 'mirror' | 'circular' | 'rectangular';
export type PatternDraftSpot = 'entities' | 'line' | 'center' | 'direction' | 'direction2';

export interface PatternDraft {
  kind: PatternToolKind;
  /** Gesetzte Muster-ID: Edit-Modus (OK → updatePattern, kein Übernehmen-Button). */
  editPatternId?: string;
  entities: number[];
  line?: number;
  center?: number;
  direction?: number;
  direction2?: number;
  /** Vorgemerkter Freiraum-Punkt (erst bei OK materialisiert, nie ein Bildschirm-Artefakt). */
  freeCenter?: Pt;
  active: PatternDraftSpot;
  countText: string;
  count2Text: string;
  spacingText: string;
  spacing2Text: string;
  angleText: string;
  reversed: boolean;
  reversed2: boolean;
  centered: boolean;
  centered2: boolean;
  error: string;
}

/** Einzel-Eingaben je Werkzeug (zentraler Dispatch statt if/else-Duplikat). */
export const PATTERN_SINGLES: Record<PatternToolKind, Array<'line' | 'center' | 'direction' | 'direction2'>> = {
  mirror: ['line'],
  circular: ['center'],
  rectangular: ['direction', 'direction2'],
};

export const PATTERN_TITLES: Record<PatternToolKind, string> = {
  mirror: 'Spiegeln',
  circular: 'Kreismuster',
  rectangular: 'Rechteckmuster',
};

type PatternRefresh = () => void;
const patternRefreshers = new WeakMap<Editor, PatternRefresh>();

/** Fenster-Seite (sketchPanel) meldet Live-Auffrischung an; null löst. */
export function setPatternDialogRefresh(ed: Editor, fn: PatternRefresh | null) {
  if (fn) patternRefreshers.set(ed, fn);
  else patternRefreshers.delete(ed);
}

export function notifyPatternDialog(ed: Editor) {
  patternRefreshers.get(ed)?.();
}

/** Edit-Öffner der Fenster-Seite (sketchPanel): Doppelklick/Kontextmenü → Edit-Fenster. */
type PatternEditOpener = (patternId: string) => void;
const patternEditOpeners = new WeakMap<Editor, PatternEditOpener>();

/** Fenster-Seite meldet den Edit-Öffner an; null löst (Fallback: reiner Entwurf ohne Fenster). */
export function setPatternEditOpener(ed: Editor, fn: PatternEditOpener | null) {
  if (fn) patternEditOpeners.set(ed, fn);
  else patternEditOpeners.delete(ed);
}

/** Edit-Einstieg (Badge, Kopie-Doppelklick, Kontextmenü): Fenster, sonst reiner Entwurf. */
export function openPatternEdit(ed: Editor, patternId: string): boolean {
  const opener = patternEditOpeners.get(ed);
  if (opener) { opener(patternId); return true; }
  return !!ed.startPatternEditDraft(patternId);
}

/** Kontextmenü-Aktion: Auswahl → genau ein Muster → Edit-Einstieg. */
export function openPatternEditForSelection(ed: Editor): boolean {
  const s = ed.sketchEdit;
  if (!s) return false;
  const hit = patternHitOfSelection(s.sk, s.sel);
  if (!hit) return false;
  return openPatternEdit(ed, hit.id);
}

export type SingleSlot = 'line' | 'center' | 'direction' | 'direction2';

export const singleEmpty = (d: PatternDraft, k: SingleSlot): boolean =>
  k === 'center' ? d.center === undefined && !d.freeCenter : d[k] === undefined;

export function advancePatternSingle(d: PatternDraft) {
  d.active = PATTERN_SINGLES[d.kind].find((k) => singleEmpty(d, k)) ?? 'entities';
}

export function setPatternSingle(d: PatternDraft, k: PatternDraftSpot, id: number) {
  if (k === 'line') d.line = id;
  else if (k === 'center') { d.center = id; d.freeCenter = undefined; }
  else if (k === 'direction') d.direction = id;
  else if (k === 'direction2') d.direction2 = id;
}

type ValidPattern =
  | { kind: 'mirror'; entities: number[]; line: number }
  | { kind: 'circular'; entities: number[]; center: number | Pt; count: number; angle: number; centered: boolean; reversed: boolean; expressions?: Partial<Record<PatternExpressionKey, string>> }
  | { kind: 'rectangular'; entities: number[]; count: number; spacing: number; count2: number; spacing2: number;
      direction?: number; direction2?: number; centered: boolean; centered2: boolean; reversed: boolean; reversed2: boolean; expressions?: Partial<Record<PatternExpressionKey, string>> };

export type PatternParamResolver = (name: string) => number | null;

/** Projekt-Parameter als Resolver (nur endliche Zahlen; Unbekanntes → null). */
export const patternParamResolver = (params: { name: string; value: unknown }[] | undefined): PatternParamResolver =>
  (name) => {
    const v = params?.find((p) => p.name === name)?.value;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };

/** Erster unbekannter Bezeichner eines Ausdruckstexts (Einheiten ausgenommen), sonst null. */
function missingPatternParam(text: string, resolve: PatternParamResolver): string | null {
  const re = /[A-Za-z_äöüÄÖÜß][\wäöüÄÖÜß]*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const word = m[0];
    if (/^(mm|cm|m|in)$/i.test(word)) continue;
    if (resolve(word) === null) return word;
  }
  return null;
}

const PATTERN_PARAM_LABEL: Record<PatternExpressionKey, string> = {
  count: 'Die Anzahl', count2: 'Die Anzahl (Richtung 2)',
  spacing: 'Der Abstand (Richtung 1)', spacing2: 'Der Abstand (Richtung 2)', angle: 'Der Winkel',
};

export interface PatternParamUpdate { id: string; params: UpdatePatternParams; }

/** Einzel-Belegung eines Entwurfs lesen (Spiegellinie per Klick abwählbar). */
export function patternSingleOf(d: PatternDraft, k: PatternDraftSpot): number | undefined {
  if (k === 'line') return d.line;
  if (k === 'center') return d.center;
  if (k === 'direction') return d.direction;
  if (k === 'direction2') return d.direction2;
  return undefined;
}

/** Einzel-Belegung löschen (Entwurf bleibt offen, nichts wird committet). */
export function clearPatternSingle(d: PatternDraft, k: PatternDraftSpot) {
  if (k === 'line') d.line = undefined;
  else if (k === 'center') { d.center = undefined; d.freeCenter = undefined; }
  else if (k === 'direction') d.direction = undefined;
  else if (k === 'direction2') d.direction2 = undefined;
}

/**
 * Badge-Anker eines Musters (reine Funktion, kein Input-Mut): Quellenschwerpunkt
 * (Mittel aller Quellpunkte); ohne Schwerpunkt → Kreismittelpunkt, sonst erster Quellpunkt.
 */
export function patternBadgeAnchor(sk: Sketch, pattern: SketchPattern): Pt | null {
  const c = patternSourceCentroid(sk, pattern.entities);
  if (c) return c;
  if (pattern.kind.type === 'circular') {
    const p = ptOf(sk, pattern.kind.center);
    if (p) return { x: p.x, y: p.y };
  }
  for (const id of pattern.entities) {
    const p = ptOf(sk, id);
    if (p) return { x: p.x, y: p.y };
    const e = entOf(sk, id);
    const first = e ? entPoints(e)[0] : undefined;
    const q = first === undefined ? undefined : ptOf(sk, first);
    if (q) return { x: q.x, y: q.y };
  }
  return null;
}

/** Muster, das die id als Quelle oder Kopie enthält (Quelle schlägt Kopie). */
export function patternOwnerOfId(sk: Sketch, id: number): SketchPattern | null {
  return (sk.patterns ?? []).find((p) => p.entities.includes(id)) ?? patternContainingCopy(sk, id) ?? null;
}

/**
 * Auswahl → genau ein Muster (Quelle oder Kopie): jede gewählte id muss zum selben
 * Muster gehören, sonst null (Kontextmenü bleibt dann disabled).
 */
export function patternHitOfSelection(sk: Sketch, sel: Iterable<number>): SketchPattern | null {
  let found: SketchPattern | null = null, any = false;
  for (const id of sel) {
    any = true;
    const owner = patternOwnerOfId(sk, id);
    if (!owner) return null;
    if (!found) found = owner;
    else if (found.id !== owner.id) return null;
  }
  return any ? found : null;
}

/**
 * Param-Nachführung planen (Phase 4, rein lesend bis auf den Probe-Klon): alle Muster mit
 * Ausdrücken gegen die Projekt-Parameter auflösen und auf einem Klon vorab anwenden.
 * Erster Fehler bricht ab und nennt Muster-ID + Parametername; nichts wird mutiert.
 */
export function planPatternParamRefresh(sk: Sketch, resolve: PatternParamResolver): { updates: PatternParamUpdate[] } | { error: string } {
  const updates: PatternParamUpdate[] = [];
  for (const p of sk.patterns ?? []) {
    const expr = p.expressions;
    if (!expr || !Object.keys(expr).length) continue;
    const values = {} as Record<PatternExpressionKey, number>;
    for (const [key, text] of Object.entries(expr)) {
      const k = key as PatternExpressionKey;
      const missing = missingPatternParam(text, resolve);
      if (missing) return { error: `Muster ${p.id}: Parameter „${missing}“ ist unbekannt (Ausdruck „${text}“ prüfen).` };
      const split = splitPatternNumber(text, PATTERN_PARAM_LABEL[k] ?? 'Der Wert', k, resolve);
      if ('error' in split) return { error: `Muster ${p.id}: ${split.error}` };
      values[k] = split.value;
    }
    const params: UpdatePatternParams = p.kind.type === 'circular'
      ? {
        type: 'circular',
        ...(values.count !== undefined ? { count: values.count } : {}),
        ...(values.angle !== undefined ? { angle: values.angle } : {}),
        expressions: expr,
      }
      : {
        type: 'rectangular',
        ...(values.count !== undefined ? { count: values.count } : {}),
        ...(values.count2 !== undefined ? { count2: values.count2 } : {}),
        ...(values.spacing !== undefined ? { spacing: values.spacing } : {}),
        ...(values.spacing2 !== undefined ? { spacing2: values.spacing2 } : {}),
        expressions: expr,
      };
    updates.push({ id: p.id, params });
  }
  if (!updates.length) return { updates };
  const trial = cloneSketch(sk);
  for (const u of updates) {
    const r = updatePattern(trial, u.id, u.params);
    if ('error' in r) return { error: `Muster ${u.id}: ${r.error}` };
  }
  return { updates };
}

/**
 * Zahl oder verlinkter Ausdruck: reine Zahlen (mit Einheit) → { value };
 * Text mit Bezeichnern → gegen Projekt-Parameter auflösen, { value, expr } merken.
 * Unauflösbar → Fehler (nie still 0, nie still Zahl).
 */
function splitPatternNumber(raw: string, label: string, key: PatternExpressionKey, resolve?: PatternParamResolver): { value: number; expr?: string } | { error: string } {
  const text = raw.trim();
  if (!text) return { error: `${label} muss eine Zahl oder ein gültiger Ausdruck sein.` };
  const direct = evalExpr(text);
  const bare = text.replace(/\s*(mm|cm|m|in|")\s*$/i, '').replace(/,/g, '.');
  const plain = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(bare);
  if (direct !== null && plain) return { value: direct };
  if (!resolve) return { error: `${label} muss eine Zahl sein (Ausdrücke brauchen Projekt-Parameter).` };
  let substituted: string;
  try {
    substituted = text.replace(/[A-Za-z_äöüÄÖÜß][\wäöüÄÖÜß]*/g, (m) => {
      if (/^(mm|cm|m|in)$/i.test(m)) return m;
      const v = resolve(m);
      if (v === null) throw new Error(m);
      return `(${v})`;
    });
  } catch {
    return { error: `${label} „${text}“ ist unbekannt (Projekt-Parameter prüfen).` };
  }
  const v = evalExpr(substituted);
  if (v === null || !Number.isFinite(v)) return { error: `${label} muss eine Zahl oder ein gültiger Ausdruck sein.` };
  if (!validPatternExpression(key, text)) return { error: `${label}-Ausdruck ist ungültig (1…4096 Zeichen).` };
  return { value: v, expr: text };
}

function parsePatternCount(text: string, label: string, min: number, max: number, key: PatternExpressionKey, resolve?: PatternParamResolver): { value: number; expr?: string } | { error: string } {
  const split = splitPatternNumber(text, label, key, resolve);
  if ('error' in split) return split;
  const n = asWholeCount(split.value);
  if (n === null) return { error: `${label} muss ganzzahlig sein.` };
  if (n < min || n > max) return { error: `${label} muss zwischen ${min} und ${max} liegen (Original eingeschlossen).` };
  return split.expr ? { value: n, expr: split.expr } : { value: n };
}

function parsePatternMeasure(text: string, label: string, fallback: number, key: PatternExpressionKey, resolve?: PatternParamResolver): { value: number; expr?: string } | { error: string } {
  const raw = text.trim();
  if (!raw) return { value: fallback };
  const split = splitPatternNumber(raw, label, key, resolve);
  if ('error' in split) return split;
  if (Math.abs(split.value) > 1e6) return { error: `${label} muss endlich sein (höchstens 1e6 mm).` };
  return split;
}

/** Stepper-Maximum der zweiten Rechteck-Anzahl: floor(500/erste Anzahl), mind. 1 (rein). */
export function patternCount2Max(countText: string): number {
  const n = Number.parseInt(countText.trim(), 10);
  const c = Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
  return Math.max(1, Math.floor(MAX_PATTERN_COPIES / c));
}

/** Entwurf gegen Belegung und Caps prüfen (ohne Mutation); Fehler im Stil „Zuerst …“ / „… muss …“. */
export function validatePatternDraft(sk: Sketch, d: PatternDraft, resolve?: PatternParamResolver): ValidPattern | { error: string } {
  if (!d.entities.length) return { error: 'Zuerst Elemente auswählen.' };
  const entities = [...d.entities];
  if (d.kind === 'mirror') {
    if (d.line === undefined) return { error: 'Zuerst Spiegellinie auswählen.' };
    const e = entOf(sk, d.line);
    if (!e || e.t !== 'line') return { error: 'Die Spiegellinie muss eine gerade Linie sein.' };
    return { kind: 'mirror', entities, line: d.line };
  }
  if (d.kind === 'circular') {
    const center: number | Pt | undefined = d.center ?? d.freeCenter;
    if (center === undefined) return { error: 'Zuerst Mittelpunkt auswählen.' };
    if (typeof center === 'number' && !ptOf(sk, center)) {
      return { error: 'Der Mittelpunkt ist unbekannt oder gelöscht: zuerst einen Mittelpunkt wählen.' };
    }
    const count = parsePatternCount(d.countText, 'Die Anzahl', 2, MAX_PATTERN_COPIES, 'count', resolve);
    if ('error' in count) return count;
    const angle = parsePatternMeasure(d.angleText, 'Der Winkel', 360, 'angle', resolve);
    if ('error' in angle) return angle;
    if (!(Math.abs(angle.value) > 0) || Math.abs(angle.value) > MAX_PATTERN_ANGLE) {
      return { error: 'Der Winkel muss ungleich 0° und höchstens 360° sein.' };
    }
    const expressions: Partial<Record<PatternExpressionKey, string>> = {};
    if (count.expr) expressions.count = count.expr;
    if (angle.expr) expressions.angle = angle.expr;
    return { kind: 'circular', entities, center, count: count.value, angle: angle.value, centered: d.centered, reversed: d.reversed,
      ...(Object.keys(expressions).length ? { expressions } : {}) };
  }
  const count = parsePatternCount(d.countText, 'Die Anzahl (Richtung 1)', 1, MAX_PATTERN_COPIES, 'count', resolve);
  if ('error' in count) return count;
  const count2 = parsePatternCount(d.count2Text.trim() ? d.count2Text : '1', 'Die Anzahl (Richtung 2)', 1, MAX_PATTERN_COPIES, 'count2', resolve);
  if ('error' in count2) return count2;
  if (count.value * count2.value > MAX_PATTERN_COPIES) {
    return { error: 'Die Anzahlen müssen zusammen höchstens 500 ergeben (Anzahl 1 × Anzahl 2 ≤ 500).' };
  }
  const spacing = parsePatternMeasure(d.spacingText, 'Der Abstand (Richtung 1)', 20, 'spacing', resolve);
  if ('error' in spacing) return spacing;
  if (count.value > 1 && spacing.value === 0) {
    return { error: 'Der Abstand (Richtung 1) muss ungleich 0 sein, wenn Anzahl größer als 1 ist.' };
  }
  const spacing2 = parsePatternMeasure(d.spacing2Text.trim() ? d.spacing2Text : String(spacing.value), 'Der Abstand (Richtung 2)', spacing.value, 'spacing2', resolve);
  if ('error' in spacing2) return spacing2;
  if (count2.value > 1 && spacing2.value === 0) {
    return { error: 'Der Abstand (Richtung 2) muss ungleich 0 sein, wenn Anzahl größer als 1 ist.' };
  }
  for (const [id, label] of [[d.direction, 'Richtung 1'], [d.direction2, 'Richtung 2']] as const) {
    if (id !== undefined) {
      const e = entOf(sk, id);
      if (!e || e.t !== 'line') return { error: `Die ${label} muss eine gerade Linie sein.` };
    }
  }
  const rectExpressions: Partial<Record<PatternExpressionKey, string>> = {};
  if (count.expr) rectExpressions.count = count.expr;
  if (count2.expr) rectExpressions.count2 = count2.expr;
  if (spacing.expr) rectExpressions.spacing = spacing.expr;
  if (spacing2.expr) rectExpressions.spacing2 = spacing2.expr;
  return {
    kind: 'rectangular', entities, count: count.value, spacing: spacing.value, count2: count2.value, spacing2: spacing2.value,
    ...(d.direction !== undefined ? { direction: d.direction } : {}),
    ...(d.direction2 !== undefined ? { direction2: d.direction2 } : {}),
    centered: d.centered, centered2: d.centered2, reversed: d.reversed, reversed2: d.reversed2,
    ...(Object.keys(rectExpressions).length ? { expressions: rectExpressions } : {}),
  };
}

/**
 * Vorschau-Geometrie auf geklontem Sketch (Dokument unberührt): Kopie-Subs und Kopie-Punkte,
 * oder null bei ungültiger Belegung. Rendert nie, mutiert nie den Input.
 */
export function patternPreviewGeom(sk: Sketch, d: PatternDraft, resolve?: PatternParamResolver): { subs: SubPath[]; points: Pt[] } | null {
  const v = validatePatternDraft(sk, d, resolve);
  if ('error' in v) return null;
  const clone = cloneSketch(sk);
  let curves: number[] = [], points: number[] = [];
  if (v.kind === 'mirror') {
    const r = mirrorEntities(clone, { entities: v.entities, line: v.line });
    if ('error' in r) return null;
    curves = r.curves;
    points = r.points;
  } else if (v.kind === 'circular') {
    const r = buildCircularPattern(clone, {
      entities: v.entities, center: v.center, count: v.count, angle: v.angle,
      alignment: v.centered ? 'center' : 'right', reversed: v.reversed,
    });
    if ('error' in r) return null;
    ({ curves, points } = patternChildren(r.pattern));
  } else {
    const r = buildRectangularPattern(clone, {
      entities: v.entities, count: v.count, spacing: v.spacing, count2: v.count2, spacing2: v.spacing2,
      ...(v.direction !== undefined ? { direction: v.direction } : {}),
      ...(v.direction2 !== undefined ? { direction2: v.direction2 } : {}),
      alignment: v.centered ? 'center' : 'right', alignment2: v.centered2 ? 'center' : 'right',
      reversed: v.reversed, reversed2: v.reversed2,
    });
    if ('error' in r) return null;
    ({ curves, points } = patternChildren(r.pattern));
  }
  const keep = new Set(curves);
  const subs = sketchSubs({ ...clone, ents: clone.ents.filter((e) => keep.has(e.id)) });
  const pts: Pt[] = [];
  for (const id of points) {
    const p = ptOf(clone, id);
    if (p) pts.push({ x: p.x, y: p.y });
  }
  return { subs, points: pts };
}

// ---------- Muster-Fenster (Phase 3): Abstands-Pfeile, Ziehen, Budget-Guard ----------

/**
 * Harte Zeichen-Cap der Muster-Vorschau: höchstens so viele Kopie-Subs werden gezeichnet,
 * damit 500 Kopien nicht ruckeln. Der Geometrie-Bau bleibt vollständig (stabile Slots/IDs),
 * nur das Overlay zeichnet die ersten N Subs.
 */
export const PATTERN_PREVIEW_SUB_CAP = 200;

/** Belegungsrelevante Entwurfsfelder (ohne aktive Eingabe/Fehlertext) als Cache-Signatur. */
export function patternDraftSignature(d: PatternDraft): string {
  return JSON.stringify({
    kind: d.kind, entities: d.entities, line: d.line, center: d.center, freeCenter: d.freeCenter,
    direction: d.direction, direction2: d.direction2,
    countText: d.countText, count2Text: d.count2Text, spacingText: d.spacingText,
    spacing2Text: d.spacing2Text, angleText: d.angleText,
    reversed: d.reversed, reversed2: d.reversed2, centered: d.centered, centered2: d.centered2,
  });
}

/**
 * Vorschau-Geometrie mit Budget-Guard: pro Entwurf höchstens einmal je Belegungs-Signatur
 * neu aufgebaut (sketchJson der Skizze steckt in der Signatur — Quell-Verschiebungen bauen neu).
 * Gleiche Signatur → dieselbe Referenz (kein Neubau). Render pfade mutieren nie den Input.
 */
const patternPreviewCache = new WeakMap<PatternDraft, { sig: string; geom: { subs: SubPath[]; points: Pt[] } | null }>();

export function cachedPatternPreviewGeom(sk: Sketch, d: PatternDraft, resolve?: PatternParamResolver): { subs: SubPath[]; points: Pt[] } | null {
  const sig = `${patternDraftSignature(d)}|${sketchJson(sk)}`;
  const hit = patternPreviewCache.get(d);
  if (hit && hit.sig === sig) return hit.geom;
  const geom = patternPreviewGeom(sk, d, resolve);
  patternPreviewCache.set(d, { sig, geom });
  return geom;
}

/** Ein Abstands-Pfeil: Start, effektiver Einheitsvektor (Flip eingerechnet), Abstand, Anzahl. */
export interface PatternSpacingArrow {
  dir: 0 | 1;
  origin: Pt;
  /** normiert; zeigt bei Flip in die Gegenrichtung */
  vec: Pt;
  /** vorzeichenbehaftet (Ziehen über den Start kippt das Vorzeichen) */
  spacing: number;
  count: number;
}

/** Richtungsvektor einer gepickten Linie (normiert), sonst der Default. Spiegelt patternBuild. */
function patternArrowBaseVec(sk: Sketch, ref: number | undefined, fallback: Pt): Pt | null {
  if (ref === undefined) return fallback;
  const e = entOf(sk, ref);
  const a = e?.t === 'line' ? ptOf(sk, e.a) : undefined;
  const b = e?.t === 'line' ? ptOf(sk, e.b) : undefined;
  if (!e || e.t !== 'line' || !a || !b) return null;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(len > 1e-9) || !Number.isFinite(len)) return null;
  return { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
}

/** Quellenschwerpunkt der belegten Elemente (Mittel aller referenzierten Punkte), sonst null. */
function patternSourceCentroid(sk: Sketch, entities: number[]): Pt | null {
  const pts: Pt[] = [];
  for (const id of entities) {
    const p = ptOf(sk, id);
    if (p) { pts.push({ x: p.x, y: p.y }); continue; }
    const e = entOf(sk, id);
    if (!e) continue;
    for (const pid of entPoints(e)) {
      const q = ptOf(sk, pid);
      if (q) pts.push({ x: q.x, y: q.y });
    }
  }
  if (!pts.length) return null;
  return { x: pts.reduce((n, p) => n + p.x, 0) / pts.length, y: pts.reduce((n, p) => n + p.y, 0) / pts.length };
}

/**
 * Abstands-Pfeile des Rechteckmusters (reine Funktion, kein Editor nötig):
 * je Richtung ein Pfeil ab dem Quellenschwerpunkt, Länge = Abstand, Richtung = ggf. gepickte
 * Linie (sonst Skizzen-X bzw. deren Senkrechte), Flip invertiert den Vektor.
 * Null bei ungültiger Belegung oder Kreis/Spiegel (dort: kein Pfeil, nur Overlay).
 * Richtungen mit Betrag < 1e-9 entfallen (degenerierter Pfeil).
 */
export function patternSpacingArrows(sk: Sketch, d: PatternDraft, resolve?: PatternParamResolver): PatternSpacingArrow[] | null {
  if (d.kind !== 'rectangular') return null;
  const v = validatePatternDraft(sk, d, resolve);
  if ('error' in v || v.kind !== 'rectangular') return null;
  const v1 = patternArrowBaseVec(sk, v.direction, { x: 1, y: 0 });
  if (!v1) return null;
  const perp: Pt = { x: -v1.y, y: v1.x };
  const v2 = patternArrowBaseVec(sk, v.direction2, perp);
  if (!v2) return null;
  const origin = patternSourceCentroid(sk, v.entities);
  if (!origin) return null;
  const eff = (u: Pt, flip: boolean): Pt => (flip ? { x: -u.x, y: -u.y } : u);
  const out: PatternSpacingArrow[] = [];
  const defs = [
    { dir: 0 as const, vec: eff(v1, v.reversed), spacing: v.spacing, count: v.count },
    { dir: 1 as const, vec: eff(v2, v.reversed2), spacing: v.spacing2, count: v.count2 },
  ];
  for (const a of defs) {
    if (!(Math.abs(a.spacing) >= 1e-9)) continue;
    out.push({ ...a, origin: { ...origin } });
  }
  return out;
}

/**
 * Zieh-Mapping (rein): Cursor-Projektion auf die Pfeilachse (Weltkoordinaten) → neuer Abstand.
 * Das Vorzeichen folgt der Achse — Ziehen über den Startpunkt kippt es (Flip).
 */
export function projectPatternSpacing(origin: Pt, vec: Pt, cursor: Pt): number {
  return (cursor.x - origin.x) * vec.x + (cursor.y - origin.y) * vec.y;
}

/** Zahl für den Entwurfstext: auf 0,01 mm gerundet (Ausdruckstext wird dabei ersetzt). */
export function formatPatternSpacing(v: number): string {
  return String(Math.round(v * 100) / 100);
}

/** Benutzt eine Skizze den Parameter name in einer Maß-Formel? */
export function sketchUsesParam(o: Obj, name: string): boolean {
  return isSketchObj(o) && parseSketch(o.shape.params.sketch).cons.some((c) => !!c.expr && usesName(c.expr, name, false));
}

/** Parameter in den Maß-Formeln einer Skizze umbenennen */
export function renameSketchParam(o: Obj, from: string, to: string) {
  if (!isSketchObj(o)) return;
  const sk = parseSketch(o.shape.params.sketch);
  if (!sk.cons.some((c) => c.expr)) return;
  for (const c of sk.cons) if (c.expr) c.expr = renameInExpr(c.expr, from, to);
  o.shape.params = { ...o.shape.params, sketch: sketchJson(sk) };
}
