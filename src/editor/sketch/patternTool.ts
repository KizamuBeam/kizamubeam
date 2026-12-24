import { type Editor } from '../../editor';
import { type PatternExpressionKey } from '../../sketch/pattern';
import { SNAP_PX } from '../shared';
import { type UpdatePatternParams, buildCircularPattern, buildRectangularPattern, mirrorEntities, patternChildren, updatePattern } from '../../sketch/patternBuild';
import { deleteIds, entOf, ptOf } from '../../sketch/model';
import { isConstructionGeometry } from '../../sketch/sidepanel';
import { t } from '../../i18n';
import { segDist } from './helpers';
import { PATTERN_SINGLES, type PatternDraft, type PatternToolKind, type SingleSlot, advancePatternSingle, clearPatternSingle, formatPatternSpacing, notifyPatternDialog, patternBadgeAnchor, patternParamResolver, patternSingleOf, patternSpacingArrows, projectPatternSpacing, setPatternDialogRefresh, setPatternSingle, singleEmpty, validatePatternDraft } from './patternDraft';

/** Sketch mode: pattern tools (mirror, circular, rectangular) and their draft. */
export class EditorSketchPatternTool {
  /** Entwurf öffnen (ohne Commit): Vorselektion → Elemente, genau eine gerade Hilfslinie → Spiegellinie. */
  startPatternDraft(this: Editor, kind: PatternToolKind): PatternDraft | null {
    const s = this.sketchEdit;
    if (!s) return null;
    if (s.patternDraft) this.cancelPatternDraft();
    // Verwaiste Gesten ausräumen: sonst liefe ein offener Rahmen ins Dokument statt in den Entwurf.
    s.frame = undefined;
    s.frameKeys = undefined;
    s.drag = null;
    const entities: number[] = [];
    const auxLines: number[] = [];
    for (const id of s.sel) {
      const e = entOf(s.sk, id);
      if (e) {
        if (e.t === 'line' && isConstructionGeometry(e)) auxLines.push(id);
        else if (!isConstructionGeometry(e)) entities.push(id);
        continue;
      }
      if (ptOf(s.sk, id) && !entities.includes(id)) entities.push(id);
    }
    const draft: PatternDraft = {
      kind, entities, active: 'entities',
      countText: kind === 'circular' ? '4' : '3', count2Text: '2',
      spacingText: '20', spacing2Text: '20', angleText: '360',
      reversed: false, reversed2: false, centered: false, centered2: false, error: '',
    };
    // Genau eine gerade Hilfslinie in der Auswahl belegt die Spiegellinie vor (nur aktive Skizze,
    // ohne Preference-Schalter — Abweichung vom Spec, siehe Phase-5-Vermerk).
    if (kind === 'mirror' && auxLines.length === 1) draft.line = auxLines[0];
    s.patternDraft = draft;
    this.redraw();
    return draft;
  }

  /** Klick-Routing bei offenem Fenster: Kurven/Punkte immer → Elemente, sonst in die aktive Eingabe. */
  sketchPatternClick(this: Editor, sx: number, sy: number) {
    const s = this.sketchEdit, d = s?.patternDraft;
    if (!s || !d) return;
    d.error = '';
    const hit = this.sketchHitTest(sx, sy);
    if (!hit) {
      // Klick ins Leere: nur bei aktivem Mittelpunkt als Freiraum-Punkt vormerken.
      if (d.kind === 'circular' && d.active === 'center') {
        d.freeCenter = this.skFromWorld(this.toWorld(sx, sy));
        d.center = undefined;
      }
      notifyPatternDialog(this);
      return;
    }
    const toggleEntity = (id: number) => {
      d.entities = d.entities.includes(id) ? d.entities.filter((e) => e !== id) : [...d.entities, id];
    };
    if (hit.kind === 'pt') {
      // Punkt-Klick bei aktivem Mittelpunkt → dorthin, sonst immer Elemente (auch bei aktiver Richtung).
      if (d.kind === 'circular' && d.active === 'center') {
        d.center = hit.id;
        d.freeCenter = undefined;
        advancePatternSingle(d);
      } else toggleEntity(hit.id);
      notifyPatternDialog(this);
      return;
    }
    const e = entOf(s.sk, hit.id);
    if (!e) { notifyPatternDialog(this); return; }
    // Linien-Klick bei aktiver Richtung/Spiegellinie → dorthin (erneuter Klick löst die
    // Belegung — Spiegellinie per Klick abwählbar); sonst alles → Elemente.
    const lineSlots = d.kind === 'mirror' ? ['line'] : d.kind === 'rectangular' ? ['direction', 'direction2'] : [];
    if (e.t === 'line' && (lineSlots as string[]).includes(d.active)) {
      if (d.active !== 'entities' && patternSingleOf(d, d.active) === hit.id) {
        clearPatternSingle(d, d.active);
      } else {
        setPatternSingle(d, d.active, hit.id);
        advancePatternSingle(d);
      }
    } else toggleEntity(hit.id);
    notifyPatternDialog(this);
  }

  /** Rechtsklick: aktive Eingabe bestätigen → nächste leere, sonst OK (kein Kontextmenü-Pfad). */
  sketchPatternRight(this: Editor): boolean {
    const s = this.sketchEdit, d = s?.patternDraft;
    if (!s || !d) return false;
    const singles = PATTERN_SINGLES[d.kind];
    const empty = singles.filter((k) => singleEmpty(d, k));
    if (!empty.length) return this.confirmPatternOK();
    if (d.active !== 'entities' && (singles as string[]).includes(d.active) && singleEmpty(d, d.active as SingleSlot)) {
      const rest = singles.slice(singles.indexOf(d.active as SingleSlot) + 1);
      d.active = rest.find((k) => singleEmpty(d, k)) ?? 'entities';
    } else {
      d.active = empty[0];
    }
    d.error = '';
    notifyPatternDialog(this);
    this.redraw();
    return true;
  }

  // ---------- Muster-Fenster (Phase 3): Abstands-Pfeile und Ziehen ----------

  /**
   * Pfeil unter dem Zeiger (0 = Richtung 1, 1 = Richtung 2), sonst null.
   * Nur bei offenem Rechteck-Fenster mit gültiger Belegung und nur in Pfeilnähe
   * (Screen-Toleranz SNAP_PX wie die Griff-Toleranz des Editors); sonst alles wie bisher.
   */
  sketchPatternArrowAt(this: Editor, sx: number, sy: number): 0 | 1 | null {
    const s = this.sketchEdit, d = s?.patternDraft;
    if (!s || !d || d.kind !== 'rectangular') return null;
    const arrows = patternSpacingArrows(s.sk, d, patternParamResolver(this.doc.params));
    if (!arrows?.length) return null;
    let best: 0 | 1 | null = null, bestD = SNAP_PX;
    for (const a of arrows) {
      const o = this.skToScreen(a.origin);
      const tip = this.skToScreen({ x: a.origin.x + a.vec.x * a.spacing, y: a.origin.y + a.vec.y * a.spacing });
      const dist = segDist(sx, sy, o, tip);
      if (dist < bestD) { bestD = dist; best = a.dir; }
    }
    return best;
  }

  /**
   * Abstands-Ziehen: Cursor-Projektion auf die Pfeilachse (Weltkoordinaten) → neuer Abstand.
   * Setzt den Entwurfstext als Zahl (ein Ausdruckstext wird dabei ersetzt — der Entwurf bleibt
   * bis OK/Übernehmen uncommittet). Ziehen über den Startpunkt kippt das Vorzeichen.
   */
  sketchPatternDragTo(this: Editor, sx: number, sy: number) {
    const s = this.sketchEdit, drag = s?.patternDrag, d = s?.patternDraft;
    if (!s || !drag || !d) return;
    const arrows = patternSpacingArrows(s.sk, d, patternParamResolver(this.doc.params));
    const arrow = arrows?.find((a) => a.dir === drag.dir);
    if (!arrow) return;
    const cursor = this.skFromWorld(this.toWorld(sx, sy));
    const v = projectPatternSpacing(arrow.origin, arrow.vec, cursor);
    const text = formatPatternSpacing(v);
    if (drag.dir === 0) d.spacingText = text;
    else d.spacing2Text = text;
    const checked = validatePatternDraft(s.sk, d, patternParamResolver(this.doc.params));
    d.error = 'error' in checked ? checked.error : '';
    notifyPatternDialog(this);
    this.redraw();
  }

  /** Geometrie in EINEM Undo-Schritt bauen (Spiegeln: kein Muster-Objekt); null = Erfolg. */
  commitPatternGeometry(this: Editor): string | null {
    const s = this.sketchEdit, d = s?.patternDraft;
    if (!s || !d) return 'Kein Musterentwurf geöffnet.';
    const v = validatePatternDraft(s.sk, d, patternParamResolver(this.doc.params));
    if ('error' in v) return v.error;
    let buildError: string | null = null;
    const label = d.kind === 'mirror' ? t('Spiegeln') : d.kind === 'circular' ? t('Kreismuster') : t('Rechteckmuster');
    const ok = this.sketchChange(label, (sk) => {
      if (v.kind === 'mirror') {
        const r = mirrorEntities(sk, { entities: v.entities, line: v.line });
        if ('error' in r) { buildError = r.error; return false; }
        return;
      }
      const r = v.kind === 'circular'
        ? buildCircularPattern(sk, {
          entities: v.entities, center: v.center, count: v.count, angle: v.angle,
          alignment: v.centered ? 'center' : 'right', reversed: v.reversed,
          ...(v.expressions ? { expressions: v.expressions } : {}),
        })
        : buildRectangularPattern(sk, {
          entities: v.entities, count: v.count, spacing: v.spacing, count2: v.count2, spacing2: v.spacing2,
          ...(v.direction !== undefined ? { direction: v.direction } : {}),
          ...(v.direction2 !== undefined ? { direction2: v.direction2 } : {}),
          alignment: v.centered ? 'center' : 'right', alignment2: v.centered2 ? 'center' : 'right',
          reversed: v.reversed, reversed2: v.reversed2,
          ...(v.expressions ? { expressions: v.expressions } : {}),
        });
      if ('error' in r) { buildError = r.error; return false; }
    });
    if (!ok) return buildError ?? 'Das Muster konnte nicht angewendet werden.';
    return null;
  }

  /** OK-Router: im Edit-Modus Update mit ID, sonst neues Muster. */
  confirmPatternOK(this: Editor): boolean {
    const d = this.sketchEdit?.patternDraft;
    return d?.editPatternId ? this.confirmPatternEdit() : this.confirmPatternDraft();
  }

  /** OK: validieren, committen, Fenster zu. */
  confirmPatternDraft(this: Editor): boolean {
    const s = this.sketchEdit, d = s?.patternDraft;
    if (!s || !d) return false;
    const err = this.commitPatternGeometry();
    if (err !== null) {
      d.error = err;
      notifyPatternDialog(this);
      this.redraw();
      return false;
    }
    this.cancelPatternDraft();
    return true;
  }

  /** Übernehmen: gleicher Commit, Picks löschen, Werte behalten, Fenster bleibt offen. */
  applyPatternDraft(this: Editor): boolean {
    const s = this.sketchEdit, d = s?.patternDraft;
    if (!s || !d) return false;
    const err = this.commitPatternGeometry();
    if (err !== null) {
      d.error = err;
      notifyPatternDialog(this);
      this.redraw();
      return false;
    }
    const { kind, countText, count2Text, spacingText, spacing2Text, angleText, reversed, reversed2, centered, centered2 } = d;
    s.patternDraft = {
      kind, entities: [], active: 'entities', countText, count2Text, spacingText, spacing2Text, angleText,
      reversed, reversed2, centered, centered2, error: '',
    };
    notifyPatternDialog(this);
    this.redraw();
    return true;
  }

  /** Abbrechen/Escape/X: Entwurf inkl. vorgemerktem Freiraum-Punkt verwerfen (doc unberührt). */
  cancelPatternDraft(this: Editor) {
    const s = this.sketchEdit;
    if (!s?.patternDraft) return;
    s.patternDraft = null;
    // Offener Abstands-Zug und Rahmen gehören zum Entwurf: ohne Aufräumen schluckt der
    // Zug alle Moves, und ein überlebender Rahmen liefe ins Dokument statt in den Entwurf.
    s.patternDrag = null;
    s.frame = undefined;
    s.frameKeys = undefined;
    const close = s.patternClose;
    s.patternClose = null;
    setPatternDialogRefresh(this, null);
    close?.();
    this.redraw();
  }

  // ---------- Muster-Fenster (Phase 4): Editieren, Auflösen, Entfernen, Param-Nachführung ----------

  /**
   * Badge unter dem Zeiger (Muster-ID, sonst null). Screen-Toleranz SNAP_PX wie die
   * Griff-Toleranz des Editors; reine Lese-Funktion.
   */
  sketchPatternBadgeAt(this: Editor, sx: number, sy: number): string | null {
    const s = this.sketchEdit;
    if (!s) return null;
    let best: string | null = null, bestD = SNAP_PX;
    for (const p of s.sk.patterns ?? []) {
      const a = patternBadgeAnchor(s.sk, p);
      if (!a) continue;
      const q = this.skToScreen(a);
      const d = Math.hypot(sx - q.x, sy - q.y);
      if (d < bestD) { bestD = d; best = p.id; }
    }
    return best;
  }

  /**
   * Edit-Entwurf öffnen (ohne Commit): Zahlen als gespeicherte Texte (Ausdrücke als Text,
   * keine Auflösung), Ausrichtung aus der Art, Typwechsel unmöglich (Fenster zeigt nur
   * die eigene Art). Gibt null zurück, wenn das Muster unbekannt ist.
   */
  startPatternEditDraft(this: Editor, patternId: string): PatternDraft | null {
    const s = this.sketchEdit;
    if (!s) return null;
    const pattern = (s.sk.patterns ?? []).find((p) => p.id === patternId);
    if (!pattern) return null;
    if (s.patternDraft) this.cancelPatternDraft();
    s.frame = undefined;
    s.frameKeys = undefined;
    s.drag = null;
    const text = (v: number, key: PatternExpressionKey): string => pattern.expressions?.[key] ?? String(v);
    const kind: PatternToolKind = pattern.kind.type === 'circular' ? 'circular' : 'rectangular';
    const base: PatternDraft = {
      kind, entities: [...pattern.entities], active: 'entities',
      countText: '3', count2Text: '2', spacingText: '20', spacing2Text: '20', angleText: '360',
      reversed: false, reversed2: false, centered: false, centered2: false, error: '',
      editPatternId: pattern.id,
    };
    if (pattern.kind.type === 'circular') {
      const k = pattern.kind;
      Object.assign(base, {
        center: k.center, countText: text(k.count, 'count'), angleText: text(k.angle, 'angle'),
        reversed: k.reversed, centered: k.alignment === 'center',
      });
    } else {
      const k = pattern.kind;
      Object.assign(base, {
        ...(k.direction !== undefined ? { direction: k.direction } : {}),
        ...(k.direction2 !== undefined ? { direction2: k.direction2 } : {}),
        countText: text(k.count, 'count'), count2Text: text(k.count2, 'count2'),
        spacingText: text(k.spacing, 'spacing'), spacing2Text: text(k.spacing2, 'spacing2'),
        reversed: k.reversed, reversed2: k.reversed2,
        centered: k.alignment === 'center', centered2: k.alignment2 === 'center',
      });
    }
    s.patternDraft = base;
    this.redraw();
    return base;
  }

  /** OK im Edit-Fenster: validieren, dann updatePattern mit ID in EINEM Undo-Schritt, Fenster zu. */
  confirmPatternEdit(this: Editor): boolean {
    const s = this.sketchEdit, d = s?.patternDraft;
    const id = d?.editPatternId;
    if (!s || !d || !id) return false;
    const v = validatePatternDraft(s.sk, d, patternParamResolver(this.doc.params));
    if ('error' in v || v.kind === 'mirror') {
      d.error = 'error' in v ? v.error : 'Art des Musters kann nicht geändert werden (Kreis ↔ Rechteck).';
      notifyPatternDialog(this);
      this.redraw();
      return false;
    }
    let buildError: string | null = null;
    const label = v.kind === 'circular' ? t('Kreismuster bearbeiten') : t('Rechteckmuster bearbeiten');
    const params: UpdatePatternParams = v.kind === 'circular'
      ? {
        type: 'circular', entities: v.entities, center: v.center, count: v.count, angle: v.angle,
        alignment: v.centered ? 'center' : 'right', reversed: v.reversed,
        ...(v.expressions ? { expressions: v.expressions } : {}),
      }
      : {
        type: 'rectangular', entities: v.entities, count: v.count, spacing: v.spacing,
        count2: v.count2, spacing2: v.spacing2,
        ...(v.direction !== undefined ? { direction: v.direction } : {}),
        ...(v.direction2 !== undefined ? { direction2: v.direction2 } : {}),
        alignment: v.centered ? 'center' : 'right', alignment2: v.centered2 ? 'center' : 'right',
        reversed: v.reversed, reversed2: v.reversed2,
        ...(v.expressions ? { expressions: v.expressions } : {}),
      };
    const ok = this.sketchChange(label, (sk) => {
      const r = updatePattern(sk, id, params);
      if ('error' in r) { buildError = r.error; return false; }
    });
    if (!ok) {
      d.error = buildError ?? t('Das Muster konnte nicht angewendet werden.');
      notifyPatternDialog(this);
      this.redraw();
      return false;
    }
    this.cancelPatternDraft();
    return true;
  }

  /**
   * Auflösen: Muster-Assoziation löschen (Eintrag raus, Geometrie bleibt), ein Undo-Schritt.
   * Fenster zu bei Erfolg.
   */
  dissolvePatternDraft(this: Editor): boolean {
    const s = this.sketchEdit, d = s?.patternDraft;
    const id = d?.editPatternId;
    if (!s || !d || !id) return false;
    const ok = this.sketchChange(t('Skizzenmuster auflösen'), (sk) => {
      const list = sk.patterns ?? [];
      const i = list.findIndex((p) => p.id === id);
      if (i < 0) return false;
      list.splice(i, 1);
      if (!list.length) delete sk.patterns;
    });
    if (!ok) {
      d.error = t('Muster ist unbekannt oder gelöscht.');
      notifyPatternDialog(this);
      this.redraw();
      return false;
    }
    this.cancelPatternDraft();
    return true;
  }

  /**
   * Entfernen: Kopien löschen (Ents + exklusive Punkte via deleteIds) + Eintrag raus,
   * Quellen bleiben; ein Undo-Schritt. Fenster zu bei Erfolg.
   */
  removePatternDraftCopies(this: Editor): boolean {
    const s = this.sketchEdit, d = s?.patternDraft;
    const id = d?.editPatternId;
    if (!s || !d || !id) return false;
    const pattern = (s.sk.patterns ?? []).find((p) => p.id === id);
    if (!pattern) {
      d.error = t('Muster ist unbekannt oder gelöscht.');
      notifyPatternDialog(this);
      this.redraw();
      return false;
    }
    const { curves, points } = patternChildren(pattern);
    const gone = new Set([...curves, ...points]);
    const ok = this.sketchChange(t('Skizzenmuster entfernen'), (sk) => {
      deleteIds(sk, gone);
      const list = sk.patterns ?? [];
      const i = list.findIndex((p) => p.id === id);
      if (i >= 0) list.splice(i, 1);
      if (!list.length) delete sk.patterns;
    });
    if (!ok) {
      d.error = t('Das Muster konnte nicht angewendet werden.');
      notifyPatternDialog(this);
      this.redraw();
      return false;
    }
    for (const gid of gone) s.sel.delete(gid);
    this.cancelPatternDraft();
    return true;
  }

}
