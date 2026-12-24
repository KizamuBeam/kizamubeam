import { ConType, SkCon, SkEnt, Sketch, addCon, classifyDistancePlacement, cloneSketch, deleteIds, entOf, entPoints, isDim, measureCon, pointPair, ptOf, sketchJson, toggleRoundDim } from '../../sketch/model';
import { type Editor } from '../../editor';
import { Pt } from '../../model';
import { type SketchLineType, setSketchLineType, sketchWorldBounds } from '../../sketch/sidepanel';
import { dimParamScope } from '../params';
import { dimensionOffset } from '../../sketch/dimensionPlacement';
import { lostConditions } from '../../sketch/references';
import { sketchSlots } from '../../sketch/slot';
import { solveSketch } from '../../sketch/solver';
import { t } from '../../i18n';
import { CON_BUTTONS, CON_LABELS, conFromSel, dimTitle, sketchDimensionTitle, validRoundDimension } from './helpers';
import { type SkHit, type SketchRelationAction } from './types';

/** Sketch mode: dimensions, relations, line types and deleting. */
export class EditorSketchDims {
  /** Ausstehende runde Wahl (Kreis/Bogen): eingestellter Typ nach Zweitklick/Taste-Umschaltung */
  dimRoundType(this: Editor): ConType | null {
    const s = this.sketchEdit;
    const e = s?.dimPick.length === 1 && s.dimPick[0]?.kind === 'ent' ? entOf(s.sk, s.dimPick[0].id) : undefined;
    if (e?.t !== 'circle' && e?.t !== 'arc') return null;
    const def: ConType = e.t === 'circle' ? 'diameter' : 'radius';
    return s!.dimRoundFlip ? (toggleRoundDim(def) ?? def) : def;
  }

  /** Hinweis zur ausstehenden runden Wahl (dokumentiert die Umschaltung) */
  dimRoundHint(this: Editor) {
    const cur = this.dimRoundType();
    if (!cur) return;
    const other = toggleRoundDim(cur) ?? cur;
    this.hint = t('Bemaßen: {what} — Zweitklick oder U schaltet auf {other} um, Klick ins Leere übernimmt.', { what: CON_LABELS[cur], other: CON_LABELS[other] });
    this.emit('tool');
  }

  /** Element für das Bemaßungs-Werkzeug wählen; legt die Bemaßung an, sobald die Wahl eindeutig ist */
  sketchDimPick(this: Editor, h: SkHit) {
    const s = this.sketchEdit!;
    if (s.valueEdit) return;
    const sk = s.sk;
    const ent = (x: SkHit) => (x?.kind === 'ent' ? entOf(sk, x.id) : undefined);
    const round = (e: SkEnt | undefined) => (e?.t === 'circle' || e?.t === 'arc' ? e : undefined);
    // Klick ins Leere oder auf ein Maß: ausstehende Wahl bestätigen (Kreis/Bogen mit eingestelltem Typ, Linie als Länge)
    if (!h || h.kind === 'con') {
      const first = s.dimPick.length === 1 ? ent(s.dimPick[0]) : undefined;
      const pending = this.dimRoundType();
      s.dimPick = [];
      s.dimRoundFlip = undefined;
      if (pending && first) void this.addSketchDim(pending, [first.id]);
      else if (first?.t === 'line') void this.addSketchDim('distance', [first.id]);
      this.sketchHint();
      return;
    }
    // Zweiter Klick auf denselben Kreis/Bogen: zwischen Durchmesser/Radius umschalten und anlegen
    if (s.dimPick.length === 1 && h.kind === 'ent') {
      const first = ent(s.dimPick[0]);
      if (first && round(first) && first.id === h.id) {
        const flipped = toggleRoundDim(this.dimRoundType() ?? (first.t === 'circle' ? 'diameter' : 'radius')) ?? 'radius';
        s.dimPick = [];
        s.dimRoundFlip = undefined;
        this.sketchHint();
        void this.addSketchDim(flipped, [first.id]);
        return;
      }
    }
    s.dimPick.push(h);
    const picks = s.dimPick;
    let make: { t: ConType; r: number[] } | null = null;
    if (picks.length === 1) {
      const e = ent(picks[0]);
      if (round(e)) {
        s.dimPick = [];
        void this.addSketchDim(e!.t === 'circle' ? 'diameter' : 'radius', [e!.id]);
        return;
      } else if (e?.t === 'line') {
        s.dimPick = [];
        void this.addSketchDim('distance', [e.id]);
        return;
      }
    } else if (picks.length === 2) {
      const [a, b] = picks;
      const ea = ent(a), eb = ent(b);
      const arcEnd = (arc: SkEnt | undefined, p: SkHit) =>
        arc?.t === 'arc' && p?.kind === 'pt' && (p.id === arc.s || p.id === arc.e);
      if (a?.kind === 'pt' && b?.kind === 'pt') make = { t: 'distance', r: [a.id, b.id] };
      else if (a?.kind === 'pt' && ent(b)?.t === 'line') make = { t: 'distance', r: [a.id, b!.id] };
      else if (b?.kind === 'pt' && ent(a)?.t === 'line') make = { t: 'distance', r: [b.id, a!.id] };
      else if (ent(a)?.t === 'line' && ent(b)?.t === 'line' && a!.id !== b!.id) make = { t: 'angle', r: [a!.id, b!.id] };
      else if (ent(a)?.t === 'line' && a!.id === b!.id) make = { t: 'distance', r: [a!.id] };
      // Bogen + einer seiner Endpunkte: Bogenlänge
      else if (arcEnd(ea, b)) make = { t: 'arcLength', r: [a!.id] };
      else if (arcEnd(eb, a)) make = { t: 'arcLength', r: [b!.id] };
      // Kante-zu-Kante: Linie↔Kreis, Punkt↔Kreis, Kreis↔Kreis (Lücke senkrecht/radial/entlang Zentrumsachse)
      else if (ea?.t === 'line' && eb?.t === 'circle') make = { t: 'distance', r: [a!.id, b!.id] };
      else if (eb?.t === 'line' && ea?.t === 'circle') make = { t: 'distance', r: [b!.id, a!.id] };
      else if (a?.kind === 'pt' && eb?.t === 'circle') make = { t: 'distance', r: [a.id, b!.id] };
      else if (b?.kind === 'pt' && ea?.t === 'circle') make = { t: 'distance', r: [b.id, a!.id] };
      else if (ea?.t === 'circle' && eb?.t === 'circle' && a!.id !== b!.id) make = { t: 'distance', r: [a!.id, b!.id] };
      // Kreis + sein Mittelpunkt-Pick: Mittenabstand wie bisher (beides Punktwahlen)
    }
    if (!make) {
      if (picks.length >= 2) { s.dimPick = []; s.dimRoundFlip = undefined; }
      return;
    }
    const m = make;
    s.dimPick = [];
    s.dimRoundFlip = undefined;
    this.sketchHint();
    void this.addSketchDim(m.t, m.r);
  }

  /** Neue Bemaßung: Wert erfragen (Vorschlag: aktueller Wert) und setzen */
  async addSketchDim(this: Editor, type: ConType, r: number[], opts: { place?: Pt } = {}) {
    const s = this.sketchEdit;
    if (!s || s.valueEdit) return;
    const edit = { controller: new AbortController(), draft: undefined as SkCon | undefined };
    s.valueEdit = edit;
    const json = s.json, position = this.history.position;
    try {
    // Ablage-bestimmt-Typ: explizite Ablage (Inline-Wertbox) entscheidet frei/hdistance/vdistance
    const toSketch = (p: Pt) => this.skFromWorld(this.toWorld(p.x, p.y));
    const twoPts = () => r.length === 2 && r.every((id) => !!ptOf(s.sk, id));
    const baseType = type;
    const classify = (at: Pt) => {
      const pp = baseType === 'distance' ? pointPair(s.sk, r) : null;
      if (pp && twoPts()) type = classifyDistancePlacement(pp[0], pp[1], at);
    };
    if (opts.place) classify(toSketch(opts.place));
    let axis = type === 'hdistance' || type === 'vdistance';
    const validAxisPair = (sk: Sketch) => r.length === 2 && r[0] !== r[1] && r.every((id) => !!ptOf(sk, id));
    if (axis && !validAxisPair(s.sk)) return;
    let probe: SkCon = { id: 0, t: type, r };
    const cur = measureCon(s.sk, probe);
    if (cur === null) return;
    const draftAt = (drop?: Pt) => dimensionOffset(s.sk, { id: -1, t: type, r }, drop);
    let previewPlace = opts.place;
    const preview = (place = previewPlace) => {
      previewPlace = place;
      const drop = place ? toSketch(place) : undefined;
      if (drop) classify(drop);
      probe = { id: -1, t: type, r: [...r] };
      const v = measureCon(s.sk, probe) ?? cur;
      edit.draft = { ...probe, v, at: draftAt(drop) };
      this.redraw();
      return v;
    };
    preview(opts.place);
    const ans = this.onSketchValue ? await this.onSketchValue(dimTitle(type, r), cur, type === 'angle' ? '°' : 'mm', undefined, {
      signal: edit.controller.signal,
      placement: preview,
      label: () => dimTitle(type, r),
      cycle: r.length === 1 && entOf(s.sk, r[0])?.t !== 'line' ? () => {
        const e = entOf(s.sk, r[0]);
        if (r.length === 1 && e && e.t !== 'line') type = type === 'radius' ? 'diameter' : type === 'diameter' && e.t === 'arc' ? 'arcLength' : 'radius';
        return preview();
      } : undefined,
    }) : { v: cur };
    if (!ans || edit.controller.signal.aborted || this.sketchEdit !== s || s.json !== json || this.history.position !== position) return;
    // Bewusste Ablage beim Setzen (Cursor bewegt): Typ nachträglich nach der Ablage bestimmen
    if (ans.place) {
      const at = toSketch(ans.place);
      const before = type;
      classify(at);
      if (type !== before) {
        axis = type === 'hdistance' || type === 'vdistance';
        if (axis && !validAxisPair(s.sk)) return;
        probe = { id: 0, t: type, r };
      }
    }
    axis = type === 'hdistance' || type === 'vdistance';
    const place = ans.place ?? opts.place;
    const drop = place ? toSketch(place) : undefined;
    if (axis && !(ans.v > 0)) {
      this.hint = t('Der Wert muss größer als 0 sein.');
      this.emit('tool');
      return;
    }
    if (!ans.expr && !validRoundDimension(s.sk, probe, ans.v)) {
      this.hint = t('Das Kreismaß ist nicht darstellbar. Gib ein größeres positives Maß ein.');
      s.rejectedDiagnostics = [{ kind: 'geometry', ids: [], message: this.hint }];
      this.emit('tool'); this.redraw();
      return;
    }
    // Maßlinie anfangs bei der Ablage, sonst 5 mm neben der Strecke (wie in der Anzeige ohne eigene Lage)
    const at = draftAt(drop);
    const extra: Partial<SkCon> = { v: ans.v, ...(ans.expr ? { expr: ans.expr } : {}), ...(at ? { at } : {}) };
    // Überbestimmt, aber lösbar: Referenzmaß (driven) statt Ablehnung; unlösbar: echte Ablehnung
    let driven = false;
    {
      const trial = cloneSketch(s.sk);
      const added = addCon(trial, type, r, { ...extra });
      const errs = this.sketchResolveExprs(trial, dimParamScope(this, ans.pendingParam));
      const res = errs.length ? null : solveSketch(trial);
      if (!res || !res.ok) {
        this.hint = t('Das Maß ist geometrisch unmöglich.');
        s.rejectedDiagnostics = [{ kind: 'geometry', ids: [], message: this.hint }];
        this.emit('tool'); this.redraw();
        return;
      }
      const prev = new Set(s.status?.redundant ?? []);
      if (res.redundant.includes(added.id) || res.redundant.some((id) => !prev.has(id))) driven = true;
    }
    this.sketchChange(t('Skizze: Bemaßung'), (sk) => {
      if (axis && !validAxisPair(sk)) return false;
      addCon(sk, type, r, { ...extra, ...(driven ? { driven: true } : {}) });
    }, { pendingParam: ans.pendingParam });
    if (driven) {
      this.hint = t('Referenzmaß: Das Maß war bereits bestimmt und misst nur mit (in Klammern).');
      this.emit('tool');
    }
    } finally {
      if (s.valueEdit === edit) s.valueEdit = undefined;
      this.redraw();
    }
  }

  /** Wert einer Bemaßung ändern (Referenzmaße sind readonly und zeigen nur mit) */
  async editSketchDim(this: Editor, id: number) {
    const s = this.sketchEdit;
    const c = s?.sk.cons.find((x) => x.id === id);
    if (!s || s.valueEdit || !c || !isDim(c.t)) return;
    if (c.driven) {
      this.hint = t('Referenzmaß: Das Maß misst nur mit und lässt sich nicht ändern. Lösche es oder mache es treibend, um den Wert zu setzen.');
      this.emit('tool');
      return;
    }
    const position = this.history.position;
    const edit = { controller: new AbortController() };
    s.valueEdit = edit;
    try {
    const ans = this.onSketchValue ? await this.onSketchValue(sketchDimensionTitle(c, sketchSlots(s.sk)), c.v ?? measureCon(s.sk, c) ?? 0, c.t === 'angle' ? '°' : 'mm', c.expr, { signal: edit.controller.signal }) : null;
    this.syncSketch();
    if (!ans || edit.controller.signal.aborted || this.sketchEdit !== s || this.history.position !== position || !s.sk.cons.includes(c)) return;
    if (!ans.expr && (c.min !== undefined && !(ans.v >= c.min) || !validRoundDimension(s.sk, c, ans.v))) {
      this.hint = c.min !== undefined && !(ans.v >= c.min) ? t('Das Maß ist zu klein. Gib einen größeren positiven Wert ein.')
        : t('Das Kreismaß ist nicht darstellbar. Gib ein größeres positives Maß ein.');
      s.rejectedDiagnostics = [{ kind: 'geometry', ids: [id], message: this.hint }];
      this.emit('tool'); this.redraw();
      return;
    }
    this.sketchChange(t('Skizze: Maß ändern'), (sk) => {
      const cc = sk.cons.find((x) => x.id === id);
      if (!cc) return false;
      cc.v = ans.v;
      if (ans.expr) cc.expr = ans.expr;
      else delete cc.expr;
    }, { pendingParam: ans.pendingParam });
    } finally {
      if (s.valueEdit === edit) s.valueEdit = undefined;
    }
  }

  // ---------- Beziehungen aus der Auswahl ----------

  /** Welche Beziehungen passen zur Auswahl? (für die Knöpfe) */
  sketchConOptions(this: Editor): SketchRelationAction[] {
    const s = this.sketchEdit;
    if (!s) return [];
    return CON_BUTTONS.filter((t) => conFromSel(s.sk, [...s.sel], t) !== null);
  }

  startSketchRelation(this: Editor, type: SketchRelationAction) {
    this.syncSketch();
    const s = this.sketchEdit;
    if (!s) return;
    if (!s.relationPick && conFromSel(s.sk, [...s.sel], type)) { this.sketchConstrain(type); return; }
    const previous = s.relationPick?.previous ?? new Set(s.sel);
    if (s.relationPick?.type === type) { this.setSketchTool('select'); return; }
    this.setSketchTool('select');
    s.relationPick = { type, previous };
    s.sel = new Set();
    s.hover = null;
    this.hint = t('{relation}: Wähle die Bezugselemente. Esc bricht ab.', { relation: CON_LABELS[type] });
    this.canvas.focus({ preventScroll: true });
    this.emit('tool'); this.redraw();
  }

  sketchRelationClick(this: Editor, hit: SkHit) {
    const s = this.sketchEdit, pending = s?.relationPick;
    if (!s || !pending || !hit || hit.kind === 'con') return;
    if (s.sel.has(hit.id)) s.sel.delete(hit.id);
    else s.sel.add(hit.id);
    if (conFromSel(s.sk, [...s.sel], pending.type)) {
      s.relationPick = undefined;
      this.sketchConstrain(pending.type);
    }
    this.emit('tool'); this.redraw();
  }

  /** Beziehung aus der Auswahl setzen */
  sketchConstrain(this: Editor, type: SketchRelationAction, selection?: readonly number[]) {
    const s = this.sketchEdit;
    if (!s) return;
    this.syncSketch();
    const sel = [...(selection ?? s.sel)];
    const list = conFromSel(s.sk, sel, type);
    if (!list) {
      this.hint = t('Diese Beziehung passt nicht zur Auswahl.');
      this.emit('tool');
      return;
    }
    const ok = this.sketchChange(t('Skizze: {name}', { name: CON_LABELS[type] }), (sk) => {
      for (const c of list) addCon(sk, c.t, c.r, c.t === 'fixed' ? { x: ptOf(sk, c.r[0])!.x, y: ptOf(sk, c.r[0])!.y } : {});
    });
    if (ok) s.sel.clear();
    else if (type === 'equal' && this.sketchEqualizeWithDriven(list)) return;
    this.redraw();
  }

  /**
   * Gleich trotz Maßkonflikt: Widerspricht Gleich nur treibenden Maßen an den
   * Folge-Objekten, werden diese zu Referenzmaßen (driven) und Gleich erneut gesetzt.
   * Master ist das erste gewählte Objekt — dessen Maß bleibt treibend. Gilt für alle
   * Gleich-fähigen Typen (Linien, Kreise, Bögen); Maße am Master oder außerhalb der
   * gleichgesetzten Objekte sowie Nicht-Maß-Konflikte bleiben Ablehnung wie bisher.
   */
  sketchEqualizeWithDriven(this: Editor, list: { t: ConType; r: number[] }[]): boolean {
    const s = this.sketchEdit;
    if (!s) return false;
    const conflicts = new Set((s.rejectedDiagnostics ?? []).filter((d) => d.kind === 'conflict').flatMap((d) => d.ids));
    const master = list[0]?.r[0];
    const members = new Set(list.flatMap((c) => c.r));
    if (master === undefined || !members.has(master)) return false;
    // Refs, die zu gleichgesetzten Folge-Objekten gehören (Entität selbst oder einer ihrer Punkte,
    // sofern der Punkt kein Master-Objekt mitbestimmt). Fremdrefs schließen Umwandlung aus.
    const ownedByFollowers = (id: number): boolean => {
      if (members.has(id)) return id !== master;
      if (!ptOf(s.sk, id)) return false;
      const owners = s.sk.ents.filter((e) => entPoints(e).includes(id));
      return owners.length > 0 && owners.every((e) => members.has(e.id) && e.id !== master);
    };
    const convertible = [...conflicts].filter((id) => {
      const c = s.sk.cons.find((x) => x.id === id);
      return !!c && isDim(c.t) && !c.driven && c.r.length > 0 && c.r.every(ownedByFollowers);
    });
    if (!convertible.length) {
      // Manche Löserläufe nennen keine blockierenden Maße (z. B. Linien-Längen): dann alle
      // treibenden Größenmaße der Folge-Objekte als Kandidaten — der Retry in einem einzigen
      // sketchChange entscheidet, ein Fehlschlag rollt alles zurück (kein Teilschnitt).
      const isSizeDim = (t: ConType, r: readonly number[]) =>
        (t === 'radius' || t === 'diameter' || t === 'distance' || t === 'arcLength') && r.length === 1;
      convertible.push(...s.sk.cons.filter((c) =>
        isDim(c.t) && !c.driven && isSizeDim(c.t, c.r) && c.r.every(ownedByFollowers)).map((c) => c.id));
    }
    if (!convertible.length) return false;
    const ok = this.sketchChange(t('Skizze: {name}', { name: CON_LABELS.equal }), (sk) => {
      for (const id of convertible) {
        const c = sk.cons.find((x) => x.id === id);
        if (c) c.driven = true;
      }
      for (const c of list) addCon(sk, c.t, c.r);
    });
    if (ok) {
      s.sel.clear();
      this.hint = t('Gleich gesetzt; widersprechende Maße als Referenz übernommen.');
      this.emit('tool');
      this.redraw();
    }
    return ok;
  }

  /** Gewählte Elemente zu Hilfsgeometrie machen (bzw. zurück) */
  sketchToggleAux(this: Editor) {
    const s = this.sketchEdit;
    if (!s) return;
    const ents = s.sk.ents.filter((e) => s.sel.has(e.id));
    if (!ents.length) return;
    const on = !ents.every((e) => e.aux);
    this.sketchChange(t('Skizze: Hilfsgeometrie'), (sk) => {
      for (const e of sk.ents) if (s.sel.has(e.id)) {
        if (on) e.aux = true;
        else delete e.aux;
      }
    }, { keepOnFail: true });
  }

  /** Konstruktions-Modus umschalten: neue Elemente werden Hilfsgeometrie (Auswahl-Toggle bleibt) */
  sketchToggleDrawAux(this: Editor) {
    const s = this.sketchEdit;
    if (!s) return;
    s.drawAux = !s.drawAux;
    if (s.drawAux) s.drawLine = 'normal';
    this.hint = s.drawAux
      ? t('Konstruktions-Modus ein: neue Elemente werden Hilfsgeometrie.')
      : t('Konstruktions-Modus aus.');
    this.emit('tool');
    this.redraw();
  }

  /** Linientyp des Seitenmenüs: mit Auswahl auf Auswahl anwenden, sonst Zeichenmodus. */
  sketchApplyLineType(this: Editor, type: SketchLineType) {
    const s = this.sketchEdit;
    if (!s) return;
    const ids = [...s.sel].filter((id) => entOf(s.sk, id));
    if (!ids.length) {
      // Zeichenmodus: Konstruktion läuft weiter über den G-Toggle (drawAux).
      if (type === 'construction') { if (!s.drawAux) this.sketchToggleDrawAux(); }
      else { s.drawAux = false; s.drawLine = type; this.emit('tool'); this.redraw(); }
      return;
    }
    const apply = (sk: Sketch) => {
      const fresh = [...s.sel].filter((id) => entOf(sk, id));
      const r = setSketchLineType(sk, fresh, type);
      if (!r.applied.length) return false;
      if (r.skipped.length) {
        this.hint = t('Mittellinie und Unendlich brauchen Linien: {n} übersprungen.', { n: r.skipped.length });
        this.emit('tool');
      }
    };
    this.sketchChange(t('Skizze: Linientyp'), apply, { keepOnFail: true });
  }

  /** 2D-„Skizze einpassen": Ansicht auf die Skizzen-BBox legen (Welt, mit Matrix). */
  sketchFitView(this: Editor): boolean {
    const s = this.sketchEdit;
    if (!s) return false;
    const box = sketchWorldBounds(s.sk, s.m);
    if (!box) {
      this.hint = t('Noch keine Geometrie');
      this.emit('tool');
      return false;
    }
    this.zoomBox(box, 60);
    this.redraw();
    return true;
  }

  async sketchDeleteSel(this: Editor) {
    this.syncSketch();
    const s = this.sketchEdit;
    if (!s || !s.sel.size || s.trimPending || s.splitInsetPending) return;
    const ids = new Set(s.sel);
    const trial = cloneSketch(s.sk);
    deleteIds(trial, ids);
    const removed = lostConditions(s.sk, trial);
    const approvedLosses = new Set(removed.map((c) => c.id));
    if (!this.sketchCheckReferences(s.sk, trial, approvedLosses)) { this.emit('tool'); this.redraw(); return; }
    const losses = removed.filter((c) => !ids.has(c.id));
    if (losses.length) {
      const before = sketchJson(s.sk), position = this.history.position;
      s.trimPending = true;
      try {
        if (!(await this.onSketchTrimLosses?.(losses, true))) return;
      } finally {
        s.trimPending = false;
      }
      this.syncSketch();
      if (this.sketchEdit !== s || this.history.position !== position || sketchJson(s.sk) !== before
        || s.sel.size !== ids.size || [...ids].some((id) => !s.sel.has(id))) return;
    }
    if (this.sketchChange(t('Skizze: Löschen'), (sk) => { Object.assign(sk, trial); }, { keepOnFail: true, approvedLosses })) {
      s.sel.clear();
      this.setSketchTool(s.tool);
    }
    this.redraw();
  }

}
