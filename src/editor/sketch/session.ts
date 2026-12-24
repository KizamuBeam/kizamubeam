// Sketch mode: open, close, solve, write back, hints and tool choice.
import { type Editor } from '../../editor';
import { type GenShape, Mat, Obj, newId, translate, visibleLeaves } from '../../model';
import { type Issue } from '../../generators';
import { Scope, evaluate, scopeOf } from '../../params';
import { SkCon, Sketch, cloneSketch, emptySketch, entOf, entPoints, parseSketch, ptOf, sketchJson, sketchPointLinked, sketchSubs } from '../../sketch/model';
import { SolveResult, loadSolver, solveSketch, solverReady } from '../../sketch/solver';
import { brokenFeatureReferences, changedPlacement, featureReferences, lostConditions } from '../../sketch/references';
import { diagnosticTitle, solveDiagnostics } from '../../sketch/diagnostics';
import { dimParamScope, materializeDimParam } from '../params';
import { syncPatternDirections, updatePattern } from '../../sketch/patternBuild';
import { t } from '../../i18n';
import { constrTip, isSketchObj, validRoundDimension } from './helpers';
import { patternParamResolver, planPatternParamRefresh } from './patternDraft';
import { type SkHit, type SkTool, isSketchCircleTool, isSketchShapePlacement } from './types';

export class EditorSketch {
  /** Neue, leere Skizze in der Mitte der Ansicht anlegen und öffnen */
  async newSketch(this: Editor) {
    const c = this.toWorld(this.w / 2, this.h / 2);
    const shape: GenShape = { kind: 'gen', gen: 'sketch', v: 1, params: { sketch: sketchJson(emptySketch()) }, subs: [] };
    const o: Obj = { id: newId(), m: translate(Math.round(c.x), Math.round(c.y)), layer: this.currentLayer, shape };
    this.snapshot(t('Neue Skizze'));
    this.doc.objs.push(o);
    this.setSel([o]);
    this.emit('doc');
    await this.editSketch(o, 'line');
  }

  /** Skizze öffnen (Doppelklick) */
  async editSketch(this: Editor, o: Obj, tool: SkTool = 'select') {
    if (!isSketchObj(o)) return;
    this.hint = t('Löser wird geladen …');
    this.emit('tool');
    try {
      await loadSolver();
    } catch (e) {
      this.hint = t('Der Löser für Skizzen ließ sich nicht laden: {msg}', { msg: String(e) });
      this.emit('tool');
      return;
    }
    let m: Mat = o.m;
    for (const [leaf, lm] of visibleLeaves(this.doc.objs)) if (leaf === o) m = lm;
    const sk = parseSketch(o.shape.params.sketch);
    const json = sketchJson(sk);
    this.setTool('sketch');
    this.sketchEdit = {
      obj: o, m, sk, json, orig: json, tool, sel: new Set(), hover: null, draft: [], draftIds: [], dimPick: [], status: null, drag: null, labels: [],
      drawAux: false, drawLine: 'normal',
      showRelations: true, showDims: true, showPoints: true, showConstruction: true, sketchSnap: true, startDof: null,
    };
    this.sketchSolve(false);
    if (this.sketchEdit) this.sketchEdit.startDof = this.sketchEdit.status ? this.sketchEdit.status.dof : null;
    this.sketchSolve(false);
    this.sketchHint();
    this.emit('tool');
    this.redraw();
  }

  /** Skizzenmodus beenden; cancel stellt den Stand beim Öffnen wieder her */
  closeSketch(this: Editor, cancel = false) {
    const s = this.sketchEdit;
    if (!s) return;
    if (s.patternDraft) this.cancelPatternDraft();
    s.valueEdit?.controller.abort();
    s.valueEdit = undefined;
    this.syncSketch();
    if (cancel && s.json !== s.orig) {
      this.snapshot(t('Skizze: Abbrechen'));
      s.sk = parseSketch(s.orig);
      this.writeSketch();
    }
    const o = s.obj;
    this.sketchEdit = null;
    this.clearTrack();
    // leere Skizzen nicht stehen lassen
    if (!s.sk.ents.length && this.doc.objs.includes(o)) {
      this.doc.objs = this.doc.objs.filter((x) => x !== o);
      this.setSel([]);
      this.emit('doc');
    } else if (this.doc.objs.includes(o)) this.setSel([o]);
    this.setTool('select');
  }

  /** Nach Undo/Redo: Sitzung auf das (neu geladene) Objekt und seine Skizze setzen */
  syncSketch(this: Editor) {
    const s = this.sketchEdit;
    if (!s) return;
    let o: Obj | undefined = s.obj;
    let m = s.m;
    let found = false;
    for (const [leaf, lm] of visibleLeaves(this.doc.objs))
      if (leaf === s.obj || leaf.id === s.obj.id) {
        o = leaf;
        m = lm;
        found = true;
        break;
      }
    if (!found || !isSketchObj(o)) {
      s.valueEdit?.controller.abort();
      s.valueEdit = undefined;
      this.sketchEdit = null;
      this.setTool('select');
      return;
    }
    s.obj = o;
    s.m = m;
    const json = String(o.shape.params.sketch);
    if (json !== s.json) {
      s.valueEdit?.controller.abort();
      s.valueEdit = undefined;
      s.trimPreview = s.trimPointer = undefined;
      s.trimPressed = undefined;
      if (s.tool === 'centerRect' || isSketchShapePlacement(s.tool) || isSketchCircleTool(s.tool) || s.draft.some(sketchPointLinked)) {
        s.draft = [];
        s.draftIds = [];
      }
      s.centerRectPress = undefined;
      s.frame = s.frameKeys = undefined;
      s.polyline = undefined;
      s.polylinePointer = undefined;
      s.sk = parseSketch(json);
      s.json = sketchJson(s.sk);
      s.sel.clear();
      this.sketchSolve(false);
    }
  }

  /** Skizze in das Objekt schreiben (Parameter und Umriss) */
  writeSketch(this: Editor) {
    const s = this.sketchEdit!;
    s.trimPreview = s.trimPointer = undefined;
    s.trimPressed = undefined;
    const shape = s.obj.shape as GenShape;
    s.json = sketchJson(s.sk);
    shape.params = { ...shape.params, sketch: s.json };
    shape.subs = sketchSubs(s.sk);
    this.touch(shape);
    this.emit('doc');
  }

  /** Formeln der Bemaßungen auswerten (Projekt-Parameter); liefert Fehlermeldungen ungültiger Formeln */
  sketchResolveExprs(this: Editor, sk: Sketch, scope?: Scope): NonNullable<SolveResult['inputIssues']> {
    const errs: NonNullable<SolveResult['inputIssues']> = [];
    const values: [SkCon, number][] = [];
    for (const c of sk.cons) {
      if (!c.expr) continue;
      try {
        const v = evaluate(c.expr, scope);
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          errs.push({ kind: 'formula', id: c.id, message: t('„{expr}“ ergibt keine Zahl.', { expr: c.expr }) });
          continue;
        }
        if (c.min !== undefined && v < c.min) {
          errs.push({ kind: 'geometry', id: c.id, message: t('„{expr}“ ergibt ein zu kleines Maß. Ändere die Formel oder den Projektparameter.', { expr: c.expr }) });
          continue;
        }
        if (!validRoundDimension(sk, c, v)) {
          errs.push({ kind: 'geometry', id: c.id, message: t('„{expr}“ ergibt kein darstellbares Kreismaß. Ändere die Formel oder den Projektparameter.', { expr: c.expr }) });
          continue;
        }
        values.push([c, v]);
      } catch (e) {
        errs.push({ kind: 'formula', id: c.id, message: `${c.expr}: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
    if (!errs.length) for (const [c, v] of values) c.v = v;
    return errs;
  }

  /**
   * Nach Änderung der Projekt-Parameter: Maße mit Formel neu auswerten und die Skizze neu lösen.
   * Ist der Löser noch nicht geladen, wird er geladen und die Parameter danach noch einmal angewendet.
   */
  refreshSketchParams(this: Editor, o: Obj, scope: Scope): Issue[] {
    if (!isSketchObj(o)) return [];
    // Phase 4: verlinkte Muster-Ausdrücke zuerst planen (validiert vor Mutation, Fehler nennt
    // Muster-ID und Parametername), dann in EINEM Undo-Schritt anwenden.
    if (this.sketchEdit?.obj === o) {
      const s = this.sketchEdit;
      const plan = planPatternParamRefresh(s.sk, patternParamResolver(this.paramList()));
      if ('error' in plan) return [{ level: 'error', msg: plan.error }];
      if (plan.updates.length) {
        let failed: string | null = null;
        const ok = this.sketchChange(t('Skizze: Muster'), (sk) => {
          for (const u of plan.updates) {
            const r = updatePattern(sk, u.id, u.params);
            if ('error' in r) { failed = `Muster ${u.id}: ${r.error}`; return false; }
          }
        });
        if (!ok) return [{ level: 'error', msg: failed ?? t('Die Muster ließen sich mit den neuen Maßen nicht nachführen.') }];
      }
      const r = this.sketchSolve(true);
      if (this.syncPatternsAfterSolve() > 0) this.writeSketch();
      this.emit('tool');
      return solveDiagnostics(r).map(({ kind, message }) => ({ level: 'error', msg: message ?? diagnosticTitle(kind) }));
    }
    const sk = parseSketch(o.shape.params.sketch);
    const plan = planPatternParamRefresh(sk, patternParamResolver(this.paramList()));
    if ('error' in plan) return [{ level: 'error', msg: plan.error }];
    if (!sk.cons.some((c) => c.expr) && !plan.updates.length) return [];
    if (!solverReady()) {
      loadSolver().then(() => this.applyParams(), () => {});
      return [];
    }
    if (plan.updates.length) {
      for (const u of plan.updates) {
        const r = updatePattern(sk, u.id, u.params);
        if ('error' in r) return [{ level: 'error', msg: `Muster ${u.id}: ${r.error}` }];
      }
    }
    const before = sk.cons.map((c) => c.v);
    const issues: Issue[] = this.sketchResolveExprs(sk, scope).map(({ message }) => ({ level: 'error', msg: message }));
    if (sk.cons.every((c, i) => c.v === before[i])) return issues;
    const r = solveSketch(sk);
    if (!r.ok) {
      issues.push({ level: 'error', msg: t('Die Skizze lässt sich mit den neuen Maßen nicht lösen.') });
      return issues;
    }
    const shape = o.shape as GenShape;
    shape.params = { ...shape.params, sketch: sketchJson(sk) };
    shape.subs = sketchSubs(sk);
    this.touch(shape);
    return issues;
  }

  /** Lösen; bei Erfolg (oder write=false) Status merken. Liefert das Ergebnis. */
  sketchSolve(this: Editor, write = true, drag?: { pt: number; x: number; y: number }, scope = scopeOf(this.paramList())): SolveResult {
    const s = this.sketchEdit!;
    s.rejectedDiagnostics = undefined;
    const lastValues = s.sk.cons.filter((c) => c.expr).map((c) => [c, c.v] as const);
    const issues = this.sketchResolveExprs(s.sk, scope);
    const r: SolveResult = issues.length
      ? { ok: false, dof: s.status?.dof ?? 0, conflicting: [], redundant: [], inputIssues: issues }
      : solveSketch(s.sk, drag ? { drag } : { definition: true });
    if (drag && r.ok && s.status?.definition) {
      r.definition = s.status.definition;
      r.dof = s.status.dof; // The temporary mouse lock is not part of the sketch definition.
    }
    if (!r.ok) for (const [c, v] of lastValues) c.v = v;
    if (r.ok || !drag) s.status = r;
    if (r.ok && write) this.writeSketch();
    return r;
  }

  /**
   * Lebende Muster-Richtungen nach dem Solve nachführen (F1): nur wenn ein Rechteckmuster
   * mit direction/direction2-Referenz existiert; Teil des laufenden Edits, kein eigener
   * Undo-Schritt; ohne Richtungsänderung kein Neubau. Der Aufrufer schreibt danach.
   */
  syncPatternsAfterSolve(this: Editor): number {
    const s = this.sketchEdit;
    if (!s || !(s.sk.patterns ?? []).some((p) => p.kind.type === 'rectangular' && (p.kind.direction !== undefined || p.kind.direction2 !== undefined))) return 0;
    return syncPatternDirections(s.sk).synced;
  }

  /**
   * Änderung an der Skizze als Undo-Schritt: fn ändert s.sk; schlägt das Lösen danach fehl, wird die Änderung
   * zurückgenommen (bei Beziehungen) bzw. trotzdem behalten, wenn keep gesetzt ist.
   */
  sketchChange(this: Editor, label: string, fn: (sk: Sketch) => void | false, opts: { keepOnFail?: boolean; preservePlacement?: ReadonlySet<number>; approvedLosses?: ReadonlySet<number>; pendingParam?: { name: string; value: number } } = {}): boolean {
    const s = this.sketchEdit;
    if (!s) return false;
    this.syncSketch();
    const before = cloneSketch(s.sk);
    const beforeStatus = s.status;
    const previousRedundant = new Set(s.status?.redundant);
    if (fn(s.sk) === false) { s.sk = before; return false; }
    const expected = opts.preservePlacement && cloneSketch(s.sk);
    const approvedLosses = opts.approvedLosses;
    if (!this.sketchCheckReferences(before, s.sk, approvedLosses)) {
      s.sk = before;
      this.emit('tool');
      this.redraw();
      return false;
    }
    const r = this.sketchSolve(false, undefined, dimParamScope(this, opts.pendingParam));
    const redundant = r.redundant.some((id) => id > 0 && !previousRedundant.has(id));
    const moved = r.ok && expected && changedPlacement(expected, s.sk, opts.preservePlacement!);
    if (moved && moved.size || r.inputIssues?.length || r.invalidGeometry || redundant || (!r.ok && !opts.keepOnFail)) {
      s.sk = before;
      s.status = beforeStatus;
      const existing = new Set(before.cons.map((c) => c.id));
      s.rejectedDiagnostics = solveDiagnostics(r).map((issue) => ({ ...issue, ids: issue.ids.filter((id) => existing.has(id)) }));
      if (moved && moved.size) {
        const refs = new Set(moved);
        for (const e of before.ents) if (moved.has(e.id) || entPoints(e).some((id) => moved.has(id))) {
          refs.add(e.id);
          for (const id of featureReferences(e)) refs.add(id);
        }
        s.rejectedDiagnostics.push({ kind: 'reference', ids: before.cons.filter((c) => refs.has(c.id) || c.r.some((id) => refs.has(id))).map((c) => c.id),
          message: t('Die vorhandenen Bedingungen lassen die gewünschte Lage nicht zu.') });
      }
      this.hint = s.rejectedDiagnostics.map(({ kind }) => diagnosticTitle(kind)).join(' · ');
      this.emit('tool');
      this.redraw();
      return false;
    }
    this.syncPatternsAfterSolve();
    this.snapshot(label);
    if (opts.pendingParam) materializeDimParam(this, opts.pendingParam);
    this.writeSketch();
    this.sketchHint();
    return true;
  }

  sketchCheckReferences(this: Editor, before: Sketch, after: Sketch, approvedLosses?: ReadonlySet<number>) {
    const broken = brokenFeatureReferences(before, after);
    const unapproved = lostConditions(before, after).filter((c) => !approvedLosses?.has(c.id));
    if (!broken.length && !unapproved.length) return true;
    this.hint = broken.length ? t('Diese Änderung würde Referenzen einer bestehenden Geometrie lösen: {refs}', {
      refs: broken.map(({ feature, id }) => `#${feature} → #${id}`).join(', '),
    }) : t('Diese Änderung würde Maße oder Beziehungen ohne Bestätigung entfernen.');
    this.sketchEdit!.rejectedDiagnostics = [{ kind: 'reference', message: this.hint, ids: [...broken.map(({ id }) => id), ...unapproved.map(({ id }) => id)] }];
    return false;
  }

  sketchHint(this: Editor) {
    const s = this.sketchEdit;
    if (!s) return;
    const tips: Record<SkTool, string> = {
      select: t('Skizze: Elemente anklicken (Shift ergänzt), Punkte ziehen, Beziehungen oben wählen. Doppelklick auf ein Maß ändert es. Entf löscht. Enter oder „Fertig“ beendet.'),
      line: t('Linie: Punkte anklicken, ein bestehender Punkt wird verbunden. Shift rastet den Winkel auf 45° ein. Punkt kurz halten merkt ihn für Lot- und Winkellinien, Esc vergisst. Doppelklick, Enter oder Esc beendet den Linienzug.'),
      constr: constrTip(s.constrMode ?? 'free'),
      polyline: s.polylineArc
        ? (s.polyline?.through ? t('Bogen: Endpunkt anklicken. A wechselt zur Geraden.') : t('Polylinie: A wechselt das Segment. Für einen Bogen erst einen Punkt auf dem Bogen, dann den Endpunkt anklicken.'))
        : t('Polylinie: Punkte anklicken oder Pfeiltasten und Einfg nutzen. Shift rastet auf 45° ein. A wechselt zum Bogen, Enter übernimmt, Esc verwirft. Am Startpunkt schließen. Punkt kurz halten merkt ihn für Lot- und Winkellinien.'),
      rect: (s.rectMode ?? 'corners') === 'threePoint'
        ? t('Rechteck: zwei Punkte einer Kante und einen Punkt für die Tiefe anklicken.')
        : (s.rectMode ?? 'corners') === 'centerCorner'
          ? t('Rechteck: Anker (Mitte) und eine Ecke anklicken.')
          : t('Rechteck: zwei gegenüberliegende Ecken anklicken.'),
      trim: t('Trimmen: Zeige auf die Kontur und klicke auf den Abschnitt, den du entfernen willst. Per Tastatur: Pfeiltasten und Enter.'),
      extend: t('Verlängern: Zeige auf ein Linienende und klicke, um es bis zur nächsten Kontur zu verlängern. Per Tastatur: Pfeiltasten und Enter.'),
      slot: (s.slotMode ?? 'centerToCenter') === 'overall'
        ? t('Langloch: Setze zwei Enden für die Gesamtlänge und dann die Breite. Per Tastatur: Pfeiltasten und Einfg.')
        : (s.slotMode ?? 'centerToCenter') === 'arcCenter'
          ? t('Langloch: Setze Bogenmitte, Anfang und Ende und dann die Breite. Per Tastatur: Pfeiltasten und Einfg.')
          : (s.slotMode ?? 'centerToCenter') === 'arcThreePoint'
            ? t('Langloch: Setze Start, Durchgang und Ende auf dem Bogen und dann die Breite. Per Tastatur: Pfeiltasten und Einfg.')
            : t('Langloch: Setze zwei Mittelpunkte entlang einer Achse und dann die Breite. Per Tastatur: Pfeiltasten und Einfg.'),
      roundRect: t('Rundrechteck: Setze Mittelpunkt, Ecke und anschließend den Radius innerhalb des Rechtecks. Per Tastatur: Pfeiltasten und Einfg.'),
      rotate: t('Drehen: Setze Drehpunkt, Ausgangsrichtung und Zielrichtung. Per Tastatur: Pfeiltasten und Einfg.'),
      mirror: t('Spiegeln: Setze zwei Punkte auf der Spiegelachse. Per Tastatur: Pfeiltasten und Einfg.'),
      polygon: s.polygonMode === 'edge'
        ? t('Polygon: Setze zwei Punkte einer Kante. Per Tastatur: Pfeiltasten und Einfg.')
        : t('Polygon: Setze den Mittelpunkt und einen Eckpunkt. Per Tastatur: Pfeiltasten und Einfg.'),
      circleOffset: t('Konturversatz: Wähle einen Kreis oder eine glatte konvexe Kontur und setze den Versatz innen oder außen.'),
      split: t('Aufteilen: Zeige auf eine Gerade oder einen Kreisbogen. Nahe der Mitte rastet der Teilpunkt ein. Klicke oder drücke Enter.'),
      chamfer: t('Fasen: Zeige nahe einer Ecke auf eine Kante. Der Abstand zur Ecke bestimmt die Fase. Klicke oder drücke Enter.'),
      fillet: t('Abrunden: Zeige nahe einer Ecke auf eine Kante. Der Abstand zur Ecke bestimmt den Radius. Klicke oder drücke Enter.'),
      centerRect: t('Mittelpunkt-Rechteck: vom Mittelpunkt zur Ecke ziehen oder beide Punkte anklicken. Pfeiltasten und Einfg funktionieren ebenfalls.'),
      circle: s.circleMode === 'twoPoint'
        ? t('Kreis: zwei gegenüberliegende Punkte des Durchmessers anklicken.')
        : s.circleMode === 'threePoint'
          ? t('Kreis: drei Punkte auf dem Kreis anklicken.')
          : s.circleMode === 'twoTangent'
            ? t('Kreis: zwei Tangentenziele (Linie, Kreis oder Bogen) anklicken, dann den Radius per Klickabstand festlegen.')
            : s.circleMode === 'threeTangent'
              ? t('Kreis: drei Geraden als Tangentenziele anklicken.')
              : t('Kreis: Mittelpunkt anklicken, dann einen Punkt auf dem Kreis.'),
      ellipse: t('Ellipse: Mittelpunkt, Hauptachsen-Ende und Nebenradius-Punkt anklicken.'),
      arc: (s.arcMode ?? 'centerStartEnd') === 'tangent'
        ? t('Bogen: Startpunkt (Endpunkt einer Linie oder eines Bogens) und dann den Endpunkt anklicken. U kehrt die Richtung um.')
        : t('Bogen: Mittelpunkt, Anfang und Ende anklicken (im Uhrzeigersinn).'),
      point: t('Punkt: vorhandenen Punkt anklicken oder freie Stelle anklicken. Esc bricht ab.'),
      dim: t('Bemaßen: Kante anklicken oder zwei Referenzen auswählen und D drücken. Klicken fixiert die Ablage, Enter übernimmt, Esc verwirft.'),
    };
    this.hint = tips[s.tool];
    this.emit('tool');
  }

  setSketchTool(this: Editor, tool: SkTool) {
    const s = this.sketchEdit;
    if (!s) return;
    if (s.patternDraft) this.cancelPatternDraft();
    s.valueEdit?.controller.abort();
    s.valueEdit = undefined;
    s.dimPress = undefined;
    if (s.relationPick) s.sel = s.relationPick.previous;
    s.relationPick = undefined;
    s.tool = tool;
    s.mirrorLineMode = false;
    s.snapCycle = undefined;
    this.clearTrack();
    s.draft = [];
    s.draftIds = [];
    s.circleRefs = undefined;
    s.constrRefs = undefined;
    s.constrCursor = undefined;
    s.arcRef = undefined;
    s.arcFlip = undefined;
    s.polyline = undefined;
    s.polylinePointer = undefined;
    s.centerRectPress = undefined;
    s.trimPreview = s.trimPointer = undefined;
    s.trimPressed = undefined;
    s.polylineKeys = undefined;
    s.frame = s.frameKeys = undefined;
    s.polylineArc = false;
    s.dimPick = [];
    s.dimRoundFlip = undefined;
    this.sketchHint();
    this.redraw();
    // Multi-reference dimensions start from the existing selection; a single edge starts immediately.
    if (tool === 'dim' && s.sel.size) {
      const hits = [...s.sel].map((id): SkHit => ptOf(s.sk, id) ? { kind: 'pt', id } : entOf(s.sk, id) ? { kind: 'ent', id } : null).filter((h) => h !== null);
      if (hits.length === 2) s.dimPick = [hits[0]];
      if (hits.length === 1 || hits.length === 2) this.sketchDimPick(hits[hits.length - 1]);
    }
  }

}
