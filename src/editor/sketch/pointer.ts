import { type Editor } from '../../editor';
import { type GenShape, apply } from '../../model';
import { MIN_SKETCH_ELLIPSE_AXIS, addArc, addCircle, addCon, addEllipse, addLine, addPoint, addPt, addSketchRectangle, isDim, markAuxFrom, materializeSketchPoint, sketchJson, sketchPointLinked, sketchSubs, validEllipseAxes } from '../../sketch/model';
import { RULER } from '../shared';
import { applyDrawLineKind } from '../../sketch/sidepanel';
import { t } from '../../i18n';
import { autoConstrain } from './helpers';
import { openPatternEdit, patternOwnerOfId } from './patternDraft';
import { isSketchCircleTool, isSketchLineEdit, isSketchShapePlacement } from './types';

/** Sketch mode: pointer move, down, up and double click. */
export class EditorSketchPointer {
  sketchMove(this: Editor, sx: number, sy: number, e: PointerEvent) {
    const s = this.sketchEdit;
    if (!s) return;
    this.syncSketch();
    if (!this.sketchEdit) return;
    // Abstands-Ziehen (Phase 3): nur Entwurf ändern, kein Commit, kein Undo.
    if (s.patternDrag) {
      if (e.pointerId === s.patternDrag.pointerId) this.sketchPatternDragTo(sx, sy);
      return;
    }
    if (isSketchLineEdit(s.tool)) {
      if (!s.trimPending && (s.trimPointer === undefined || s.trimPointer === e.pointerId)) {
        s.polylineKeys = undefined;
        s.trimPreview = this.sketchTrimAt(sx, sy);
        this.canvas.style.cursor = 'crosshair';
        this.redraw();
      }
      return;
    }
    if (s.centerRectPress && s.centerRectPress.id !== e.pointerId) return;
    if (s.frame?.pointerId !== undefined) {
      if (s.frame.pointerId === e.pointerId) {
        s.frame.to = { x: sx, y: sy };
        this.redraw();
      }
      return;
    }
    s.polylineKeys = undefined;
    const d = s.drag;
    if (d && 'pt' in d) {
      const w = this.skFromWorld(this.snapPt(this.toWorld(sx, sy), e, { toggle: true }));
      if (!d.moved) {
        this.snapshot(t('Skizze: Punkt ziehen'));
        d.moved = true;
      }
      const r = this.sketchSolve(false, { pt: d.pt, x: w.x, y: w.y });
      if (r.ok) {
        this.syncPatternsAfterSolve();
        // ohne neuen Undo-Schritt schreiben
        const shape = s.obj.shape as GenShape;
        s.json = sketchJson(s.sk);
        shape.params = { ...shape.params, sketch: s.json };
        shape.subs = sketchSubs(s.sk);
        this.touch(shape);
        this.emit('doc');
      }
      this.redraw();
      return;
    }
    if (d && 'con' in d) {
      const w = this.skFromWorld(this.toWorld(sx, sy));
      const c = s.sk.cons.find((x) => x.id === d.con);
      if (c) c.at = { x: d.at.x + w.x - d.start.x, y: d.at.y + w.y - d.start.y };
      this.redraw();
      return;
    }
    s.snapPointer = { x: sx, y: sy };
    if (s.snapCycle && Math.hypot(sx - s.snapCycle.at.x, sy - s.snapCycle.at.y) > 2) s.snapCycle = undefined;
    s.hover = this.sketchHitTest(sx, sy);
    if (isSketchCircleTool(s.tool)) {
      const source = s.draftIds[0];
      const id = source ?? this.sketchGridSourceAt(sx, sy);
      s.hover = id == null ? null : { kind: 'ent', id };
    }
    if (s.tool !== 'select' && s.tool !== 'dim') {
      const { p } = s.tool === 'polyline' ? this.sketchPolylinePoint(sx, sy, e) : this.sketchPointAt(sx, sy, e);
      this.cursor = apply(s.m, p.x, p.y);
    }
    this.canvas.style.cursor = s.tool === 'select' ? (s.hover ? 'pointer' : 'default') : 'crosshair';
    this.redraw();
  }

  sketchDown(this: Editor, sx: number, sy: number, e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; pointerId: number }) {
    const s = this.sketchEdit;
    if (!s) return;
    this.syncSketch();
    if (!this.sketchEdit) return;
    // Muster-Fenster offen: kein Werkzeug-Flow — Press in Pfeilnähe startet Abstand-Ziehen,
    // sonst routen Klicks in den Entwurf.
    if (this.sketchEdit.patternDraft) {
      const arrow = this.sketchPatternArrowAt(sx, sy);
      const pd = this.sketchEdit.patternDraft;
      if (arrow !== null && pd) {
        this.sketchEdit.patternDrag = {
          dir: arrow, pointerId: e.pointerId,
          restore: arrow === 0 ? pd.spacingText : pd.spacing2Text,
        };
        this.redraw();
        return;
      }
      // Leerdruck + Ziehen: Rahmen füllt Elemente (Mehrfach-Pick per Geste);
      // reiner Klick ohne Weg bleibt Klick (Freiraum-Mitte, Einzel-Pick).
      if (!this.sketchHitTest(sx, sy) && sx >= RULER && sy >= RULER) {
        s.frame = { from: { x: sx, y: sy }, to: { x: sx, y: sy }, additive: true, pointerId: e.pointerId };
        this.redraw();
        return;
      }
      this.sketchPatternClick(sx, sy);
      this.redraw();
      return;
    }
    const add = e.shiftKey || e.ctrlKey || e.metaKey;
    switch (s.tool) {
      case 'trim':
      case 'extend':
      case 'split':
      case 'chamfer':
      case 'fillet':
        if (!s.trimPending && s.trimPointer === undefined) {
          s.trimPressed = this.sketchTrimAt(sx, sy);
          if (s.trimPressed) s.trimPointer = e.pointerId;
        }
        return;
      case 'centerRect':
        if (s.centerRectPress || sx < RULER || sy < RULER) return;
        s.centerRectPress = { id: e.pointerId, x: sx, y: sy, newCenter: !s.draft.length };
        const { p, id } = this.sketchPointAt(sx, sy, e);
        if (!s.draft.length) {
          s.draft = [p];
          s.draftIds = [id];
        }
        this.cursor = apply(s.m, p.x, p.y);
        this.redraw();
        return;
      case 'polyline':
      case 'slot':
      case 'rotate':
      case 'mirror':
      case 'roundRect':
      case 'polygon':
      case 'circleOffset':
        if (s.polylinePointer === undefined && sx >= RULER && sy >= RULER) {
          s.polylinePointer = e.pointerId;
          this.canvas.focus({ preventScroll: true });
        }
        return;
      case 'select': {
        if (s.frame?.pointerId !== undefined || s.drag) return;
        s.frameKeys = undefined;
        s.frame = undefined;
        const h = this.sketchHitTest(sx, sy);
        if (s.relationPick) { this.sketchRelationClick(h); return; }
        if (!h) {
          if (sx >= RULER && sy >= RULER) s.frame = { from: { x: sx, y: sy }, to: { x: sx, y: sy }, additive: add, pointerId: e.pointerId };
          break;
        }
        this.sketchSelectHit(h.id, add);
        // Klick-Selektion: Fang-Marker des Klicks fällt sofort (kein klebender Marker);
        // Hover/Auswahl bleiben, Drag-Pfade setzen ihren Marker neu.
        this.clearSnap();
        if (h.kind === 'pt') s.drag = { pt: h.id, moved: false };
        else if (h.kind === 'con') {
          const c = s.sk.cons.find((x) => x.id === h.id);
          if (c && isDim(c.t)) s.drag = { con: c.id, start: this.skFromWorld(this.toWorld(sx, sy)), at: c.at ?? { x: 0, y: 0 } };
        }
        break;
      }
      case 'line': {
        const { p, id } = this.sketchPointAt(sx, sy, e);
        if (s.draft.length && s.draftIds.length) {
          const prevId = s.draftIds[s.draftIds.length - 1];
          const prev = s.draft[s.draft.length - 1];
          if (Math.hypot(p.x - prev.x, p.y - prev.y) < 1e-6) return;
          const closing = id !== null && id === s.draftIds[0];
          let a = 0, b = 0;
          if (!this.sketchChange(t('Skizze: Linie'), (sk) => {
            a = materializeSketchPoint(sk, prev, prevId);
            b = materializeSketchPoint(sk, p, id);
            const l = addLine(sk, a, b, !!s.drawAux);
            // Zeichenmodus Mittellinie/Unendlich (nur Linienwerkzeug, kein aux-Ersatz).
            applyDrawLineKind(l, s.drawLine, s.drawAux);
            if ((prevId == null && !sketchPointLinked(prev)) || (id == null && !sketchPointLinked(p))) autoConstrain(sk, l);
          })) return;
          s.draftIds[s.draftIds.length - 1] = a;
          s.draftIds.push(b);
          s.draft.push(p);
          if (closing) {
            s.draft = [];
            s.draftIds = [];
          }
        } else {
          s.draft = [p];
          s.draftIds = [id];
        }
        break;
      }
      case 'rect': {
        if ((s.rectMode ?? 'corners') !== 'corners') { this.sketchRectModeDown(sx, sy, e); break; }
        const { p, id } = this.sketchPointAt(sx, sy, e);
        if (!s.draft.length) {
          s.draft = [p];
          s.draftIds = [id];
          break;
        }
        const a = s.draft[0];
        if (Math.abs(p.x - a.x) < 1e-6 || Math.abs(p.y - a.y) < 1e-6) return;
        const firstId = s.draftIds[0];
        this.sketchChange(t('Skizze: Rechteck'), (sk) => {
          const from = sk.next;
          addSketchRectangle(sk, a, p, materializeSketchPoint(sk, a, firstId), materializeSketchPoint(sk, p, id));
          if (s.drawAux) markAuxFrom(sk, from);
        });
        s.draft = [];
        s.draftIds = [];
        break;
      }
      case 'circle': {
        if ((s.circleMode ?? 'centerRim') !== 'centerRim') { this.sketchCircleModeDown(sx, sy, e); break; }
        const { p, id } = this.sketchPointAt(sx, sy, e);
        if (!s.draft.length) {
          s.draft = [p];
          s.draftIds = [id];
          break;
        }
        const c = s.draft[0];
        const r = Math.hypot(p.x - c.x, p.y - c.y);
        if (r < 1e-6) return;
        const cid = s.draftIds[0];
        this.sketchChange(t('Skizze: Kreis'), (sk) => {
          const center = materializeSketchPoint(sk, c, cid);
          const circle = addCircle(sk, center, r, !!s.drawAux);
          if (id !== null || sketchPointLinked(p)) addCon(sk, 'pointOnCircle', [materializeSketchPoint(sk, p, id), circle.id]);
        });
        s.draft = [];
        s.draftIds = [];
        break;
      }
      case 'ellipse': {
        const { p, id } = this.sketchPointAt(sx, sy, e);
        s.draft.push(p);
        s.draftIds.push(id);
        if (s.draft.length < 3) break;
        const [c, a, b] = s.draft;
        const dx = a.x - c.x, dy = a.y - c.y;
        const major = Math.hypot(dx, dy);
        // Nebenradius = Abstand des dritten Punkts von der Hauptachse (senkrecht, robust bei jedem Klick).
        const r = major > 1e-9 ? Math.abs((b.x - c.x) * dy - (b.y - c.y) * dx) / major : 0;
        if (!validEllipseAxes(major, r)) {
          // Degeneriert: dritter Klick verwerfen (Mitte/Hauptachse bleiben), sonst Neustart.
          s.draft.pop();
          s.draftIds.pop();
          if (!(major >= MIN_SKETCH_ELLIPSE_AXIS)) {
            s.draft = [];
            s.draftIds = [];
          }
          break;
        }
        const [cid, aid] = s.draftIds;
        this.sketchChange(t('Skizze: Ellipse'), (sk) => {
          const center = materializeSketchPoint(sk, c, cid);
          const majorEnd = materializeSketchPoint(sk, a, aid);
          addEllipse(sk, center, majorEnd, r, !!s.drawAux);
        });
        s.draft = [];
        s.draftIds = [];
        break;
      }
      case 'arc': {
        if ((s.arcMode ?? 'centerStartEnd') === 'tangent') { this.sketchArcTangentDown(sx, sy, e); break; }
        const { p, id } = this.sketchPointAt(sx, sy, e);
        s.draft.push(p);
        s.draftIds.push(id);
        if (s.draft.length < 3) break;
        const [c, a, b] = s.draft;
        const [cid, aid, bid] = s.draftIds;
        const r = Math.hypot(a.x - c.x, a.y - c.y);
        if (r < 1e-6) {
          s.draft = [];
          s.draftIds = [];
          return;
        }
        const made = this.sketchChange(t('Skizze: Bogen'), (sk) => {
          const C = materializeSketchPoint(sk, c, cid);
          const A = materializeSketchPoint(sk, a, aid);
          // Ende auf den Kreis legen
          const ang = Math.atan2(b.y - c.y, b.x - c.x);
           const B = bid != null || sketchPointLinked(b) ? materializeSketchPoint(sk, b, bid)
            : addPt(sk, c.x + r * Math.cos(ang), c.y + r * Math.sin(ang)).id;
          addArc(sk, C, A, B, !!s.drawAux);
        });
        if (!made) {
          s.draft.pop();
          s.draftIds.pop();
          return;
        }
        s.draft = [];
        s.draftIds = [];
        break;
      }
      case 'point': {
        // Fang hat Vorrang (existierender pick-Pfad), sonst neuer Punkt; ein Undo-Schritt, Esc bricht ab (kein Entwurf).
        const { p, id } = this.sketchPointAt(sx, sy, e);
        this.sketchChange(t('Skizze: Punkt'), (sk) => {
          const from = sk.next;
          addPoint(sk, materializeSketchPoint(sk, p, id), !!s.drawAux);
          if (s.drawAux) markAuxFrom(sk, from);
        });
        break;
      }
      case 'constr': {
        this.sketchConstrDown(sx, sy, e);
        break;
      }
      case 'dim':
        if (!s.valueEdit) s.dimPress = { pointerId: e.pointerId, hit: this.sketchHitTest(sx, sy) };
        break;
    }
    this.redraw();
  }

  sketchUp(this: Editor, event?: PointerEvent) {
    const s = this.sketchEdit;
    if (!s) return;
    // Abstands-Ziehen: Loslassen beendet nur den Entwurf (kein Commit, kein Undo).
    if (s.patternDrag && (!event || event.pointerId === s.patternDrag.pointerId)) {
      s.patternDrag = null;
      this.redraw();
      return;
    }
    if (s.tool === 'dim' && s.dimPress && event?.pointerId === s.dimPress.pointerId) {
      const pressed = s.dimPress;
      s.dimPress = undefined;
      const { sx, sy } = this.evPt(event);
      const released = this.sketchHitTest(sx, sy);
      if (event.button === 0 && pressed.hit?.id === released?.id && pressed.hit?.kind === released?.kind) this.sketchDimPick(released);
      return;
    }
    if (isSketchLineEdit(s.tool)) {
      if (!event || s.trimPointer !== event.pointerId) return;
      s.trimPointer = undefined;
      const pressed = s.trimPressed;
      s.trimPressed = undefined;
      if (event.button === 0 && !this.drag) {
        const { sx, sy } = this.evPt(event);
        s.trimPreview = this.sketchTrimAt(sx, sy);
        const released = s.trimPreview;
        if (pressed && released && pressed.target === released.target && (
          'splitAt' in pressed ? 'splitAt' in released
            : 'sides' in pressed ? 'sides' in released && pressed.sides[0].corner === released.sides[0].corner && pressed.sides[1].id === released.sides[1].id
            : 'stroke' in pressed ? 'stroke' in released && pressed.from.at === released.from.at && pressed.to.at === released.to.at
              : 'cutter' in released && pressed.cutter === released.cutter && pressed.end === released.end)) {
          void this.commitSketchTrim(released);
        }
      }
      this.redraw();
      return;
    }
    if (s.tool === 'centerRect') {
      const press = s.centerRectPress;
      if (!press || !event || press.id !== event.pointerId) return;
      s.centerRectPress = undefined;
      const { sx, sy } = this.evPt(event);
      if (event.button !== 0 || sx < RULER || sy < RULER || sx >= this.w || sy >= this.h) {
        if (press.newCenter) s.draft = [];
      } else if (!press.newCenter || Math.hypot(sx - press.x, sy - press.y) >= 3) {
        const { p, id } = this.sketchPointAt(sx, sy, event);
        this.placeSketchCenterRect(p, id);
      }
      this.redraw();
      return;
    }
    if (s.frame?.pointerId !== undefined) {
      if (!event || event.pointerId !== s.frame.pointerId) return;
      if (event.button === 0) {
        const { sx, sy } = this.evPt(event);
        if (s.patternDraft) this.finishSketchPatternFrame({ x: sx, y: sy });
        else this.finishSketchFrame({ x: sx, y: sy });
      } else {
        s.frame = undefined;
        this.redraw();
      }
      return;
    }
    if (s.tool === 'polyline' || isSketchShapePlacement(s.tool) || isSketchCircleTool(s.tool)) {
      if (!event || s.polylinePointer !== event.pointerId) return;
      s.polylinePointer = undefined;
      const { sx, sy } = this.evPt(event);
      if (event.button === 0 && !this.drag && sx >= RULER && sy >= RULER && sx < this.w && sy < this.h) {
        if (isSketchShapePlacement(s.tool) || isSketchCircleTool(s.tool)) {
          const { p, id } = this.sketchPointAt(sx, sy, event);
          if (isSketchCircleTool(s.tool)) this.sketchGridClick(sx, sy, p, id);
          else this.sketchShapePlacementClick(p, id, { x: sx, y: sy });
        } else this.sketchPolylineClick(sx, sy, event);
      }
      return;
    }
    const d = s.drag;
    s.drag = null;
    if (d && 'con' in d) {
      const c = s.sk.cons.find((x) => x.id === d.con);
      if (c && (c.at?.x !== d.at.x || c.at?.y !== d.at.y)) {
        const at = c.at;
        c.at = d.at;
        this.sketchChange(t('Skizze: Maß verschieben'), (sk) => {
          const cc = sk.cons.find((x) => x.id === d.con);
          if (cc) cc.at = at;
        });
      }
    } else if (d && 'pt' in d && d.moved) {
      this.writeSketch();
      this.sketchSolve(false);
      if (this.syncPatternsAfterSolve() > 0) this.writeSketch();
      // Echter Zug: Fang-Markierung und Hover fallen mit Drag-Ende (Auswahl bleibt).
      s.hover = null;
      this.clearSnap();
    }
    this.redraw();
  }

  sketchDouble(this: Editor, sx: number, sy: number) {
    const s = this.sketchEdit;
    // Muster-Fenster offen: die beiden Klicks haben bereits gepickt (kein Kettengerüst → Einfach-Picks).
    if (!s || s.patternDraft) return;
    if (s.tool === 'polyline' || isSketchShapePlacement(s.tool) || isSketchCircleTool(s.tool) || s.tool === 'centerRect' || isSketchLineEdit(s.tool)) return;
    if (s.tool === 'line') {
      s.draft = [];
      s.draftIds = [];
      this.redraw();
      return;
    }
    // Phase 4: Doppelklick auf Badge oder Kopie-Geometrie → Muster bearbeiten.
    const badge = this.sketchPatternBadgeAt(sx, sy);
    if (badge) { openPatternEdit(this, badge); return; }
    const h = this.sketchHitTest(sx, sy);
    if (h && h.kind !== 'con') {
      const owner = patternOwnerOfId(s.sk, h.id);
      if (owner) { openPatternEdit(this, owner.id); return; }
    }
    if (h?.kind === 'con') void this.editSketchDim(h.id);
  }

  // ---------- Bemaßungen ----------

}
