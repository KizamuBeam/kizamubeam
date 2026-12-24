import { ConType, entOf, ptOf, sketchJson, sketchSubs } from '../../sketch/model';
import { type Editor } from '../../editor';
import { Obj, apply, inv, translate } from '../../model';
import { RULER } from '../shared';
import { t } from '../../i18n';
import { isSketchObj } from './helpers';
import { notifyPatternDialog } from './patternDraft';
import { type SkTool, isSketchCircleTool, isSketchLineEdit, isSketchShapePlacement } from './types';

/** Sketch mode: keyboard. */
export class EditorSketchKeys {
  /** Taste im Skizzenmodus; true = verarbeitet */
  sketchKey(this: Editor, e: KeyboardEvent): boolean {
    const s = this.sketchEdit;
    if (!s) return false;
    const k = e.key.toLowerCase();
    if ((k === '[' || k === ']') && e.target === this.canvas && s.snapPointer && this.cursorOnCanvas
      && !s.drag && !s.frame && !isSketchLineEdit(s.tool)) {
      const at = s.snapPointer, selecting = s.tool === 'select' || s.tool === 'dim';
      const count = selecting ? this.sketchSelectionCandidates(at.x, at.y).length : this.sketchPlacementCandidates(at.x, at.y, e).length;
      if (count < 2) return false;
      const index = ((s.snapCycle?.index ?? 0) + (k === ']' ? 1 : -1) + count) % count;
      s.snapCycle = { at, index };
      if (selecting) {
        this.clearSnap();
        s.hover = this.sketchHitTest(at.x, at.y);
        const p = s.hover?.kind === 'pt' ? ptOf(s.sk, s.hover.id) : undefined;
        if (p) this.snapHit = { p: apply(s.m, p.x, p.y), kind: 'node' };
      } else {
        const { p } = s.tool === 'polyline' ? this.sketchPolylinePoint(at.x, at.y, e) : this.sketchPointAt(at.x, at.y, e);
        this.cursor = apply(s.m, p.x, p.y);
      }
      this.redraw();
      return true;
    }
    if (k === 'escape') {
      // Muster-Fenster: Entwurf inkl. vorgemerktem Freiraum-Punkt exakt verwerfen (doc unberührt).
      if (s.patternDrag) {
        // Escape während Abstand-Ziehen: alten Text wiederherstellen, Fenster bleibt offen.
        const dd = s.patternDraft;
        if (dd) {
          if (s.patternDrag.dir === 0) dd.spacingText = s.patternDrag.restore;
          else dd.spacing2Text = s.patternDrag.restore;
          dd.error = '';
        }
        s.patternDrag = null;
        notifyPatternDialog(this);
        this.redraw();
        return true;
      }
      if (s.patternDraft) {
        this.cancelPatternDraft();
        return true;
      }
      if ((this.trackPts?.length ?? 0) || this.trackDwell) {
        this.clearTrack();
        this.clearSnap();
        this.redraw();
        return true;
      }
      if (s.relationPick) { this.setSketchTool('select'); return true; }
      if ((s.tool === 'centerRect' || isSketchShapePlacement(s.tool) || isSketchCircleTool(s.tool) || s.tool === 'constr') && (s.draft.length || s.centerRectPress || s.polylinePointer !== undefined)) {
        this.setSketchTool(s.tool);
        return true;
      }
      if (s.frame || s.frameKeys) {
        s.frame = s.frameKeys = undefined;
        this.sketchHint();
        this.redraw();
        return true;
      }
      // Nur Referenzen gewählt (Konstruktion, Tangentenbogen): Entwurf verwerfen, Modus behalten.
      if ((s.tool === 'constr' && ((s.constrRefs?.length ?? 0) > 0 || s.constrCursor !== undefined))
        || (s.tool === 'circle' && ((s.circleRefs?.length ?? 0) > 0))
        || (s.tool === 'arc' && (s.arcMode ?? 'centerStartEnd') === 'tangent' && s.arcRef != null)) {
        this.setSketchTool(s.tool);
        return true;
      }
      if (s.tool === 'polyline' && (s.polyline || s.polylinePointer !== undefined)) {
        this.setSketchTool('polyline');
        return true;
      }
      if (s.draft.length || s.dimPick.length) {
        s.draft = [];
        s.draftIds = [];
        s.circleRefs = undefined;
        s.constrRefs = undefined;
        s.constrCursor = undefined;
        s.arcRef = undefined;
        s.arcFlip = undefined;
        s.dimPick = [];
        s.dimRoundFlip = undefined;
      } else if (s.tool !== 'select') this.setSketchTool('select');
      else if (s.sel.size) s.sel.clear();
      else this.closeSketch();
      this.redraw();
      return true;
    }
    if (k === 'enter') {
      // Muster-Fenster: Enter = OK (Fokus-Regel greift in keyboard.ts — Eingaben/Buttons fangen Enter vorher ab).
      if (s.patternDraft) {
        if (!s.valueEdit) this.confirmPatternOK();
        return true;
      }
      if (s.relationPick) return true;
      // Ausstehende runde Wahl im Bemaßungswerkzeug übernehmen (ggf. nach U-Umschaltung)
      if (s.tool === 'dim') {
        const pending = this.dimRoundType();
        if (pending && s.dimPick[0]?.kind === 'ent') {
          const id = s.dimPick[0].id;
          s.dimPick = [];
          s.dimRoundFlip = undefined;
          this.sketchHint();
          void this.addSketchDim(pending, [id]);
          return true;
        }
      }
      if (isSketchLineEdit(s.tool)) {
        if (s.trimPreview && s.trimPointer === undefined) void this.commitSketchTrim(s.trimPreview);
        return true;
      }
      if ((s.tool === 'centerRect' || isSketchShapePlacement(s.tool) || isSketchCircleTool(s.tool) || s.tool === 'constr') && (s.draft.length || s.centerRectPress || s.polylinePointer !== undefined)) {
        this.setSketchTool(s.tool);
        return true;
      }
      if (s.tool === 'polyline' && s.polyline) {
        this.finishSketchPolyline();
        return true;
      }
      if (s.draft.length) {
        s.draft = [];
        s.draftIds = [];
        this.redraw();
      } else this.closeSketch();
      return true;
    }
    if (k === 'delete' || k === 'backspace') {
      if (s.relationPick) return true;
      this.sketchDeleteSel();
      return true;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.target === this.canvas && (k === 'insert' || ['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(k))) {
      const pos = s.frameKeys ?? s.polylineKeys ?? s.snapPointer ?? (this.cursorOnCanvas ? this.toScreen(this.cursor) : { x: this.w / 2, y: this.h / 2 });
      const step = e.shiftKey ? 10 : 1;
      const dx = k === 'arrowright' ? step : k === 'arrowleft' ? -step : 0;
      const dy = k === 'arrowdown' ? step : k === 'arrowup' ? -step : 0;
      const x = Math.max(RULER, Math.min(this.w - 1, pos.x + dx));
      const y = Math.max(RULER, Math.min(this.h - 1, pos.y + dy));
      if (s.frameKeys) {
        const p = { x, y };
        s.frameKeys = p;
        if (s.frame) s.frame.to = p;
        if (k === 'insert') {
          if (s.frame) {
            this.finishSketchFrame(p);
            s.frameKeys = undefined;
            this.sketchHint();
          } else s.frame = { from: p, to: p, additive: e.shiftKey };
        }
        this.redraw();
        return true;
      }
      s.polylineKeys = { x, y };
      s.snapPointer = { x, y };
      if (s.snapCycle && Math.hypot(x - s.snapCycle.at.x, y - s.snapCycle.at.y) > 2) s.snapCycle = undefined;
      this.cursorOnCanvas = true;
      if (s.tool === 'select' || s.tool === 'dim') {
        s.hover = this.sketchHitTest(x, y);
        this.cursor = this.toWorld(x, y);
        this.clearSnap();
        if (k === 'insert' && s.hover) {
          if (s.tool === 'dim') this.sketchDimPick(s.hover);
          else if (s.relationPick) this.sketchRelationClick(s.hover);
          else { this.sketchSelectHit(s.hover.id, e.shiftKey); this.emit('sel'); }
        }
        this.redraw();
        return true;
      }
      if (isSketchLineEdit(s.tool)) {
        s.trimPreview = this.sketchTrimAt(x, y);
        if (k === 'insert' && s.trimPreview) void this.commitSketchTrim(s.trimPreview);
        this.redraw();
        return true;
      }
      const { p, id } = s.tool === 'polyline' ? this.sketchPolylinePoint(x, y, e) : this.sketchPointAt(x, y, e);
      this.cursor = apply(s.m, p.x, p.y);
      this.cursorOnCanvas = true;
      if (k === 'insert') {
        if (s.tool === 'centerRect') this.placeSketchCenterRect(p, id);
        else if (isSketchShapePlacement(s.tool)) this.sketchShapePlacementClick(p, id, { x, y });
        else if (isSketchCircleTool(s.tool)) this.sketchGridClick(x, y, p, id);
        else if (s.tool === 'polyline') this.sketchPolylineClick(x, y, e);
        else this.sketchDown(x, y, { altKey: false, ctrlKey: false, metaKey: false, shiftKey: e.shiftKey, pointerId: -1 });
      }
      this.redraw();
      return true;
    }
    if (s.tool === 'polyline' && k === 'a') {
      s.polylineArc = !s.polylineArc;
      if (s.polyline) { s.polyline.through = undefined; s.polyline.throughId = undefined; }
      this.sketchHint();
      this.redraw();
      return true;
    }
    const tools: Record<string, SkTool> = { l: 'line', r: 'rect', c: 'circle', a: 'arc', d: 'dim', s: 'select', k: 'constr' };
    if (tools[k]) {
      this.setSketchTool(tools[k]);
      return true;
    }
    // Hinweis: X bleibt bei konzentrisch (concentric belegt) und schaltet NICHT den
    // Konstruktions-Modus — SolidCraft-Kürzel nicht blind übernehmen, Belegung geht vor.
    const cons: Record<string, ConType> = { h: 'horizontal', v: 'vertical', o: 'coincident', p: 'parallel', n: 'perpendicular', e: 'equal', t: 'tangent', f: 'fixed', x: 'concentric', m: 'midpoint', y: 'symmetric' };
    if (cons[k]) {
      this.startSketchRelation(cons[k]);
      return true;
    }
    if (k === 'g') {
      // Auswahlpfad bleibt: mit Elementauswahl Hilfsgeometrie umschalten, sonst Konstruktions-Modus.
      if ([...s.sel].some((id) => entOf(s.sk, id))) this.sketchToggleAux();
      else this.sketchToggleDrawAux();
      return true;
    }
    // Bemaßung: ausstehende Kreis-/Bogenwahl zwischen Durchmesser/Radius umschalten
    if (k === 'u' && s.tool === 'dim' && this.dimRoundType()) {
      s.dimRoundFlip = !s.dimRoundFlip;
      this.dimRoundHint();
      this.redraw();
      return true;
    }
    // Bogen-Tangente: ausstehende Richtung zwischen stetig und Gegenrichtung umschalten
    if (k === 'u' && s.tool === 'arc' && (s.arcMode ?? 'centerStartEnd') === 'tangent') {
      s.arcFlip = !s.arcFlip;
      this.sketchHint();
      this.redraw();
      return true;
    }
    return false;
  }

  /**
   * Pfade in eine Skizze umwandeln: gerade Segmente werden Linien, erkannte Kreise und Bögen werden Kreise und
   * Bögen, gemeinsame Knoten gemeinsame Punkte; freie Bézierkurven werden durch Linien angenähert.
   */
  async convertSelToSketch(this: Editor) {
    const { subsToSketch } = await import('../../sketch/convert');
    const { shapeSubs } = await import('../../geom');
    const { transformSubs } = await import('../../importers');
    // Alle gewählten Formen kommen in eine gemeinsame Skizze, damit Beziehungen zwischen ihnen möglich sind
    const src = this.sel.filter((o) => this.doc.objs.includes(o) && !['group', 'image', 'text'].includes(o.shape.kind) && !isSketchObj(o));
    const subs = src.flatMap((o) => transformSubs(shapeSubs(o.shape), o.m));
    if (!subs.length) {
      this.hint = t('Keine Pfade oder Formen in der Auswahl.');
      this.emit('tool');
      return;
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const sp of subs)
      for (const q of sp.nodes) {
        x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y);
        x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y);
      }
    const m = translate(Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2));
    const sk = subsToSketch(transformSubs(subs, inv(m)));
    this.snapshot(t('In Skizze umwandeln'));
    const first = src[0];
    const o: Obj = { ...first, m, shape: { kind: 'gen', gen: 'sketch', v: 1, params: { sketch: sketchJson(sk) }, subs: sketchSubs(sk) } };
    delete o.bind;
    this.doc.objs = this.doc.objs.filter((x) => !src.includes(x) || x === first).map((x) => (x === first ? o : x));
    this.setSel([o]);
    this.emit('doc');
    await this.editSketch(o);
  }

}
