import { type Editor } from '../../editor';
import { MAX_SKETCH_DIVIDE, MIN_SKETCH_DIVIDE, applySketchDivide, divideSelection } from '../../sketch/divide';
import { MIN_SKETCH_ELLIPSE_AXIS, Sketch, type SketchPickedPoint, addCenteredRectangle, applyEllipseAxes, cloneSketch, entOf, isDim, markAuxFrom, ptOf, sketchJson, sketchPointLinked } from '../../sketch/model';
import { Mat, Pt, apply } from '../../model';
import { RULER, SNAP_PX } from '../shared';
import { addAngleConstrLine, addBisectorConstrLine, addExternalTangentConstrLine, addFreeConstrLine, addHVConstrLine, addParallelConstrLine, addPointTangentConstrLine, addTwoTangentConstrLine, constrRefKind, pointTangentDir } from '../../sketch/constrLines';
import { addCenterArcSlot, addCenterSlot, addOverallSlot, addThroughArcSlot, arcSlotCenterSpine, arcSlotSpineThrough, sketchArcSlotWidth, slotCentersFromOverall } from '../../sketch/slotModes';
import { addCenterCornerRectangle, addThreePointRectangle, centerCornerRectCorners, threePointRectCorners } from '../../sketch/rectModes';
import { addRoundedSketchRectangle, roundedRectangleSize } from '../../sketch/roundedRectangle';
import { addSketchCircleOffset } from '../../sketch/circleOffset';
import { addSketchPolygon } from '../../sketch/polygon';
import { addSketchPolyline, sketchPolylineArc } from '../../sketch/polyline';
import { addSmoothOffset } from '../../sketch/smoothOffset';
import { addSplitInset, planSplitInset } from '../../sketch/splitInset';
import { addTangentArc, refEndDir } from '../../sketch/arcTangent';
import { addTangentCircleAt, addThreePointCircle, addTwoPointCircle, circumcenter, tangentRefKind, threeTangentCandidates, twoPointCircle, twoTangentCandidates, twoTangentRadiusFor } from '../../sketch/circleModes';
import { applySketchCorner, planSketchCorner } from '../../sketch/corner';
import { applySketchSplit, planSketchSplit } from '../../sketch/split';
import { applySketchTrim, pickSketchExtend, pickSketchTrim } from '../../sketch/trim';
import { applyTrimSpan, pickTrimSpan, sketchRoundTrimHit } from '../../sketch/trimSpans';
import { dimensionNumber } from '../../sketchDimensionInput';
import { evalExpr, h, showDialog } from '../../dom';
import { isConstructionGeometry } from '../../sketch/sidepanel';
import { lostConditions } from '../../sketch/references';
import { sketchFrameSelection } from '../../sketch/selection';
import { sketchRigidMatrix, sketchRotationMatrix } from '../../sketch/transform';
import { sketchSlotAxis, sketchSlotWidth } from '../../sketch/slot';
import { t } from '../../i18n';
import { segDist } from './helpers';
import { notifyPatternDialog } from './patternDraft';
import { type SketchLinePlan, isSketchLineEdit, isSketchShapePlacement, isSketchTransform } from './types';

/** Sketch mode: drawing tools (circles, rectangles, slots, construction lines, arcs, polylines, trim, frames). */
export class EditorSketchDraw {
  /** Kreis-Varianten (Paket 1): Durchmesser-, Umkreis- und Tangenten-Modi; Legacy läuft im sketchDown-Zweig. */
  sketchCircleModeDown(this: Editor, sx: number, sy: number, e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey?: boolean }) {
    const s = this.sketchEdit;
    if (!s) return;
    const mode = s.circleMode ?? 'centerRim';
    if (mode === 'twoTangent' || mode === 'threeTangent') {
      if (mode === 'twoTangent' && (s.circleRefs?.length ?? 0) === 2) {
        const refs = [...(s.circleRefs ?? [])];
        const cursor = this.skFromWorld(this.toWorld(sx, sy));
        const r = twoTangentRadiusFor(s.sk, refs[0], refs[1], cursor);
        if (r === null || !(r > 1e-9)) {
          this.hint = t('Mit diesem Radius gibt es keinen Kreis an beiden Referenzen.');
          this.emit('tool');
          this.redraw();
          return;
        }
        const found = twoTangentCandidates(s.sk, refs[0], refs[1], r, cursor)[0];
        if (!found) {
          this.hint = t('Mit diesem Radius gibt es keinen Kreis an beiden Referenzen.');
          this.emit('tool');
          this.redraw();
          return;
        }
        if (this.sketchChange(t('Skizze: Kreis'), (sk) => {
          const from = sk.next;
          const ok = addTangentCircleAt(sk, refs, found, r, true);
          if (s.drawAux) markAuxFrom(sk, from);
          if (!ok) return false;
        })) {
          s.circleRefs = undefined;
          s.draft = [];
          s.draftIds = [];
        }
        this.emit('tool');
        this.redraw();
        return;
      }
      const hit = this.sketchSelectionCandidates(sx, sy).find((h) => h.kind === 'ent');
      const kind = hit ? tangentRefKind(s.sk, hit.id) : null;
      if (!hit || !kind) {
        this.hint = t('Als Tangentenziele eignen sich Linien, Kreise und Bögen — keine Ellipsen, Punkte oder Musterelemente.');
      } else if (mode === 'threeTangent' && kind !== 'line') {
        this.hint = t('Für drei Tangenten nur Geraden wählen.');
      } else {
        const refs = [...(s.circleRefs ?? [])];
        if (refs.includes(hit.id)) this.hint = t('Diese Referenz ist bereits gewählt.');
        else {
          refs.push(hit.id);
          const need = mode === 'twoTangent' ? 2 : 3;
          if (refs.length < need) {
            s.circleRefs = refs;
            this.hint = t('Tangentenziele: {n} von {m} gewählt.', { n: refs.length, m: need });
            this.emit('tool');
            return;
          }
          const cursor = this.skFromWorld(this.toWorld(sx, sy));
          if (mode === 'threeTangent') {
            const found = threeTangentCandidates(s.sk, refs, cursor)[0];
            if (!found) {
              this.hint = t('Diese drei Geraden haben keinen gemeinsamen Tangentialkreis.');
            } else if (this.sketchChange(t('Skizze: Kreis'), (sk) => {
              const from = sk.next;
              const ok = addTangentCircleAt(sk, refs, found.center, found.radius, false);
              if (s.drawAux) markAuxFrom(sk, from);
              if (!ok) return false;
            })) {
              s.draft = [];
              s.draftIds = [];
              return;
            }
          } else {
            s.circleRefs = refs;
            this.hint = t('Radius per Klick festlegen: Abstand zur nächsten Referenz bestimmt den Radius.');
            this.emit('tool');
            this.redraw();
            return;
          }
        }
      }
      this.emit('tool');
      return;
    }
    const { p, id } = this.sketchPointAt(sx, sy, e);
    s.draft.push(p);
    s.draftIds.push(id);
    if (s.draft.length < (mode === 'twoPoint' ? 2 : 3)) return;
    const pts = s.draft, ids = s.draftIds;
    if (mode === 'twoPoint') {
      if (!twoPointCircle(pts[0], pts[1])) {
        this.hint = t('Die beiden Punkte müssen verschieden sein.');
        s.draft = [];
        s.draftIds = [];
        this.emit('tool');
        return;
      }
      if (this.sketchChange(t('Skizze: Kreis'), (sk) => {
        const from = sk.next;
        const ok = addTwoPointCircle(sk, pts[0], pts[1], ids[0], ids[1]);
        if (s.drawAux) markAuxFrom(sk, from);
        if (!ok) return false;
      })) {
        s.draft = [];
        s.draftIds = [];
      }
      return;
    }
    if (!circumcenter(pts[0], pts[1], pts[2])) {
      this.hint = t('Die drei Punkte liegen auf einer Geraden — kein Kreis möglich.');
      s.draft = [];
      s.draftIds = [];
      this.emit('tool');
      return;
    }
    if (this.sketchChange(t('Skizze: Kreis'), (sk) => {
      const from = sk.next;
      const ok = addThreePointCircle(sk, pts[0], pts[1], pts[2], ids[0], ids[1], ids[2]);
      if (s.drawAux) markAuxFrom(sk, from);
      if (!ok) return false;
    })) {
      s.draft = [];
      s.draftIds = [];
    }
  }

  /** Rechteck-Varianten (Paket 2): 3-Punkt- und Mitte-Ecke-Modi; Legacy läuft im rect-Zweig. */
  sketchRectModeDown(this: Editor, sx: number, sy: number, e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey?: boolean }) {
    const s = this.sketchEdit;
    if (!s) return;
    const mode = s.rectMode ?? 'corners';
    if (mode === 'corners') return;
    const { p, id } = this.sketchPointAt(sx, sy, e);
    const need = mode === 'threePoint' ? 3 : 2;
    if (s.draft.length < need - 1) {
      s.draft.push(p);
      s.draftIds.push(id);
      return;
    }
    const pts = [...s.draft, p], ids = [...s.draftIds, id];
    if (mode === 'threePoint') {
      if (!threePointRectCorners(pts[0], pts[1], pts[2])) {
        this.hint = t('Die drei Punkte bilden keine Kante mit Tiefe — kein Rechteck möglich.');
        s.draft = [];
        s.draftIds = [];
        this.emit('tool');
        return;
      }
      if (this.sketchChange(t('Skizze: Rechteck'), (sk) => {
        const from = sk.next;
        const ok = addThreePointRectangle(sk, pts[0], pts[1], pts[2], ids[0], ids[1], ids[2]);
        if (s.drawAux) markAuxFrom(sk, from);
        if (!ok) return false;
      })) {
        s.draft = [];
        s.draftIds = [];
      }
      return;
    }
    if (!centerCornerRectCorners(pts[0], pts[1])) {
      this.hint = t('Anker und Ecke müssen verschiedene x- und y-Werte haben.');
      s.draft = [];
      s.draftIds = [];
      this.emit('tool');
      return;
    }
    if (this.sketchChange(t('Skizze: Rechteck'), (sk) => {
      const from = sk.next;
      const ok = addCenterCornerRectangle(sk, pts[0], pts[1], ids[0], ids[1]);
      if (s.drawAux) markAuxFrom(sk, from);
      if (!ok) return false;
    })) {
      s.draft = [];
      s.draftIds = [];
    }
  }

  /** Langloch-Varianten (Paket 3): Referenzen sammeln, Breite messen, genau ein Slot je sketchChange. */
  sketchSlotClick(this: Editor, p: SketchPickedPoint, id: number | null) {
    const s = this.sketchEdit;
    if (!s) return;
    const mode = s.slotMode ?? 'centerToCenter';
    const [a, b, c] = s.draft;
    const need = mode === 'centerToCenter' || mode === 'overall' ? 2 : 3;
    if (s.draft.length < need) {
      if (mode === 'centerToCenter' && a) {
        const axis = sketchSlotAxis(a, p, 4 / this.skScale(), id != null || sketchPointLinked(p));
        if (Math.hypot(axis.x - a.x, axis.y - a.y) > 1e-6) { s.draft.push(axis); s.draftIds.push(id); }
        return;
      }
      s.draft.push(p);
      s.draftIds.push(id);
      return;
    }
    if (mode === 'centerToCenter' || mode === 'overall') {
      const width = sketchSlotWidth(a, b, p);
      if (!(width > 1e-6 && Number.isFinite(width))) {
        this.hint = t('Setze die Langlochbreite mit Abstand zur Mittelachse.');
        this.emit('tool');
        return;
      }
      if (mode === 'overall' && !slotCentersFromOverall(a, b, width)) {
        this.hint = t('Die Enden müssen weiter auseinander liegen als die Breite.');
        s.draft = [];
        s.draftIds = [];
        this.emit('tool');
        return;
      }
      if (this.sketchChange(t('Langloch'), (sk) => {
        const from = sk.next;
        const ok = mode === 'centerToCenter'
          ? addCenterSlot(sk, a, b, width, s.draftIds[0], s.draftIds[1])
          : addOverallSlot(sk, a, b, width, s.draftIds[0], s.draftIds[1]);
        if (s.drawAux) markAuxFrom(sk, from);
        if (!ok) return false;
      })) this.setSketchTool('slot');
      return;
    }
    const spine = mode === 'arcCenter' ? arcSlotCenterSpine(a, b, c) : arcSlotSpineThrough(a, b, c);
    if (!spine) {
      this.hint = mode === 'arcCenter'
        ? t('Die beiden Punkte müssen verschieden sein.')
        : t('Die drei Punkte liegen auf einer Geraden — kein Bogenslot möglich.');
      s.draft = [];
      s.draftIds = [];
      this.emit('tool');
      return;
    }
    if (!(spine.radius - sketchArcSlotWidth(spine.center, spine.radius, p) / 2 > 1e-6)) {
      this.hint = t('Die Breite muss kleiner als der doppelte Bogenradius sein.');
      this.emit('tool');
      return;
    }
    const width = sketchArcSlotWidth(spine.center, spine.radius, p);
    if (!(width > 1e-6 && Number.isFinite(width))) {
      this.hint = t('Setze die Langlochbreite mit Abstand zur Bogenmittellinie.');
      this.emit('tool');
      return;
    }
    if (this.sketchChange(t('Langloch'), (sk) => {
      const from = sk.next;
      const ok = mode === 'arcCenter'
        ? addCenterArcSlot(sk, a, b, c, width, s.draftIds[0], s.draftIds[1], s.draftIds[2])
        : addThroughArcSlot(sk, a, b, c, width, s.draftIds[0], s.draftIds[1], s.draftIds[2]);
      if (s.drawAux) markAuxFrom(sk, from);
      if (!ok) return false;
    })) this.setSketchTool('slot');
    else {
      this.hint = t('Die Breite muss kleiner als der doppelte Bogenradius sein.');
      s.draft = [];
      s.draftIds = [];
      this.emit('tool');
    }
  }

  /** Konstruktionslinien-Werkzeug (Paket 4): pro Modus genau eine unendliche Linie je sketchChange. */
  sketchConstrDown(this: Editor, sx: number, sy: number, e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey?: boolean }) {
    const s = this.sketchEdit;
    if (!s) return;
    const mode = s.constrMode ?? 'free';
    if (mode === 'free' || mode === 'horizontal' || mode === 'vertical' || mode === 'angle') {
      const { p, id } = this.sketchPointAt(sx, sy, e);
      if (mode === 'free') {
        if (!s.draft.length) {
          s.draft = [p];
          s.draftIds = [id];
          this.redraw();
          return;
        }
        const a = s.draft[0];
        if (Math.hypot(p.x - a.x, p.y - a.y) <= 1e-6) {
          this.hint = t('Die beiden Punkte müssen verschieden sein.');
          s.draft = [];
          s.draftIds = [];
          this.emit('tool');
          this.redraw();
          return;
        }
        if (this.sketchChange(t('Skizze: Konstruktionslinie'), (sk) => {
          if (!addFreeConstrLine(sk, a, p, s.draftIds[0], id)) return false;
        })) {
          s.draft = [];
          s.draftIds = [];
        }
        this.redraw();
        return;
      }
      if (mode === 'angle') {
        if (!s.draft.length) {
          s.draft = [p];
          s.draftIds = [id];
          this.hint = t('Richtung per Klick festlegen.');
          this.emit('tool');
          this.redraw();
          return;
        }
        const a = s.draft[0];
        if (Math.hypot(p.x - a.x, p.y - a.y) <= 1e-9) {
          this.hint = t('Die beiden Punkte müssen verschieden sein.');
          s.draft = [];
          s.draftIds = [];
          this.emit('tool');
          this.redraw();
          return;
        }
        const deg = (Math.atan2(p.y - a.y, p.x - a.x) * 180) / Math.PI;
        const tid = s.draftIds[0];
        if (this.sketchChange(t('Skizze: Konstruktionslinie'), (sk) => {
          if (!addAngleConstrLine(sk, a, deg, tid)) return false;
        })) {
          s.draft = [];
          s.draftIds = [];
        }
        this.redraw();
        return;
      }
      // Waagrecht/senkrecht: sofort bauen (drawAux gilt hier nicht — immer infinite, nie aux).
      this.sketchChange(t('Skizze: Konstruktionslinie'), (sk) => {
        if (!addHVConstrLine(sk, p, mode === 'horizontal', id)) return false;
      });
      this.redraw();
      return;
    }
    // Referenz-Modi: erst Referenz(en), dann bauen.
    const twoRefs = mode === 'twoTangent' || mode === 'bisector';
    const refs = [...(s.constrRefs ?? [])];
    if (refs.length < (twoRefs ? 2 : 1)) {
      const hit = this.sketchSelectionCandidates(sx, sy).find((h) => h.kind === 'ent');
      const kind = hit ? constrRefKind(s.sk, hit.id) : null;
      const want = mode === 'parallel' || mode === 'perpendicular' || mode === 'bisector' ? 'line'
        : mode === 'pointTangent' ? 'any' : 'round';
      const okRef = !!hit && !!kind && (want === 'any' || (want === 'line' ? kind === 'line' : kind === 'circle' || kind === 'arc'));
      if (!okRef) {
        this.hint = want === 'line'
          ? t('Als Referenz eignet sich eine Linie.')
          : want === 'round'
            ? t('Als Tangentenziele eignen sich Kreise und Bögen — keine Ellipsen, Punkte oder Musterelemente.')
            : t('Als Kurve eignen sich Linien, Kreise und Bögen — keine Ellipsen, Punkte oder Musterelemente.');
      } else if (refs.includes(hit.id)) {
        this.hint = t('Diese Referenz ist bereits gewählt.');
      } else {
        refs.push(hit.id);
        s.constrRefs = refs;
        s.constrCursor = this.skFromWorld(this.toWorld(sx, sy));
        if (twoRefs && refs.length < 2) this.hint = t('Erste Referenz gewählt — jetzt die zweite anklicken.');
        else if (!twoRefs) this.hint = t('Referenz gewählt — jetzt den Punkt anklicken.');
      }
      // Zwei Referenzen sind vollständig: sofort mit dem Cursor als Seite bauen.
      if (!twoRefs || refs.length < 2) {
        this.emit('tool');
        this.redraw();
        return;
      }
    }
    if (twoRefs) {
      const cursor = this.skFromWorld(this.toWorld(sx, sy));
      const diagBefore = s.rejectedDiagnostics;
      const ok = this.sketchChange(t('Skizze: Konstruktionslinie'), (sk) => {
        if (mode === 'twoTangent') { if (!addTwoTangentConstrLine(sk, refs[0], refs[1], cursor)) return false; }
        else if (!addBisectorConstrLine(sk, refs[0], refs[1], cursor)) return false;
      });
      if (!ok && s.rejectedDiagnostics === diagBefore) {
        this.hint = mode === 'twoTangent'
          ? t('Diese beiden Kreise haben keine gemeinsame Tangente.')
          : t('Parallele Linien haben keine eindeutige Winkelhalbierende.');
        this.emit('tool');
      }
      s.constrRefs = undefined;
      s.constrCursor = undefined;
      s.draft = [];
      s.draftIds = [];
      this.redraw();
      return;
    }
    const { p, id } = this.sketchPointAt(sx, sy, e);
    const cursor = s.constrCursor ?? this.skFromWorld(this.toWorld(sx, sy));
    const diagBefore = s.rejectedDiagnostics;
    const ok = this.sketchChange(t('Skizze: Konstruktionslinie'), (sk) => {
      if (mode === 'parallel') { if (!addParallelConstrLine(sk, refs[0], p, false, id)) return false; }
      else if (mode === 'perpendicular') { if (!addParallelConstrLine(sk, refs[0], p, true, id)) return false; }
      else if (mode === 'externalTangent') { if (!addExternalTangentConstrLine(sk, refs[0], p, cursor, id)) return false; }
      else if (!addPointTangentConstrLine(sk, refs[0], p, id)) return false;
    });
    if (!ok && s.rejectedDiagnostics === diagBefore) {
      this.hint = mode === 'externalTangent'
        ? t('Von diesem Punkt aus gibt es keine Tangente an den Kreis.')
        : mode === 'pointTangent' && pointTangentDir(s.sk, refs[0], p) === null
          ? t('Der Punkt liegt auf der Kreismitte — keine Tangente möglich.')
          : t('Diese Konstruktionslinie lässt sich hier nicht anlegen.');
      this.emit('tool');
    }
    s.constrRefs = undefined;
    s.constrCursor = undefined;
    s.draft = [];
    s.draftIds = [];
    this.redraw();
  }

  /** Bogen-Tangente (Paket 4): Start ist ein gefangener Kurven-Endpunkt, Ende frei, tangent-Bindung. */
  sketchArcTangentDown(this: Editor, sx: number, sy: number, e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey?: boolean }) {
    const s = this.sketchEdit;
    if (!s) return;
    if (s.arcRef == null) {
      const { p, id } = this.sketchPointAt(sx, sy, e);
      // Erster Treffer in Elementreihenfolge (Linie wie Bogen); geteilte Punkte bleiben eindeutig fangbar.
      const ref = id != null ? s.sk.ents.find((x) => ((x.t === 'line' && (x.a === id || x.b === id)) || (x.t === 'arc' && (x.s === id || x.e === id)))) : undefined;
      if (!ref || !refEndDir(s.sk, ref.id, id!)) {
        this.hint = t('Der Start muss ein Endpunkt einer Linie oder eines Bogens sein — keine Ellipsen oder Musterelemente.');
        this.emit('tool');
        return;
      }
      s.arcRef = ref.id;
      s.draft = [p];
      s.draftIds = [id];
      this.redraw();
      return;
    }
    const { p, id } = this.sketchPointAt(sx, sy, e);
    const start = s.draft[0], startId = s.draftIds[0], refId = s.arcRef;
    const diagBefore = s.rejectedDiagnostics;
    const ok = this.sketchChange(t('Skizze: Bogen'), (sk) => {
      if (!addTangentArc(sk, refId, start, startId, p, id, !!s.arcFlip)) return false;
    });
    if (!ok && s.rejectedDiagnostics === diagBefore) {
      const same = !!s.draft.length && Math.hypot(p.x - start.x, p.y - start.y) <= 1e-6;
      this.hint = same
        ? t('Start und Ende müssen verschieden sein.')
        : t('Von hier aus gibt es keinen Tangentenbogen — der Endpunkt liegt auf der Tangente.');
      this.emit('tool');
    }
    if (ok) {
      s.draft = [];
      s.draftIds = [];
      s.arcRef = undefined;
      s.arcFlip = undefined;
    }
    this.redraw();
  }

  async sketchNumericRotate(this: Editor) {
    const s = this.sketchEdit, pivot = s?.draft[0];
    if (!s || !pivot || s.tool !== 'rotate') return;
    const source = sketchJson(s.sk), selection = [...s.sel];
    const answer = await this.onSketchValue?.(t('Drehen'), 90, '°');
    this.syncSketch();
    if (answer && this.sketchEdit === s && s.tool === 'rotate' && s.draft[0] === pivot && sketchJson(s.sk) === source
      && selection.length === s.sel.size && selection.every((id) => s.sel.has(id))) {
      this.commitSketchTransform(sketchRotationMatrix(pivot, answer.v), false);
    }
    this.canvas.focus({ preventScroll: true });
  }

  /** Ausgewählte Kurve in N gleiche Teile teilen (ein Undo-Schritt, Kurve unverändert). */
  async sketchDivideSelected(this: Editor) {
    const s = this.sketchEdit;
    const target = s && divideSelection(s.sk, s.sel);
    if (!s || !target) return;
    const source = sketchJson(s.sk), selection = [...s.sel];
    const answer = await this.onSketchValue?.(t('Anzahl der Teile (2–64)'), 2, '');
    this.syncSketch();
    if (!answer || this.sketchEdit !== s || sketchJson(s.sk) !== source
      || selection.length !== s.sel.size || selection.some((id) => !s.sel.has(id))) return;
    if (!Number.isInteger(answer.v) || answer.v < MIN_SKETCH_DIVIDE || answer.v > MAX_SKETCH_DIVIDE) {
      this.hint = t('Die Anzahl muss eine ganze Zahl von 2 bis 64 sein.');
      this.emit('tool');
      this.redraw();
      return;
    }
    this.sketchChange(t('In N gleiche Teile teilen'), (sk) => applySketchDivide(sk, target.id, answer.v));
    this.redraw();
  }

  /** Ellipsenachsen ändern (Mitte und Richtung bleiben; starre Form, kein Solver-Maß). */
  editEllipseAxes(this: Editor) {
    const active = this.sketchEdit;
    const selected = active && active.sel.size === 1 ? [...active.sel][0] : undefined;
    const ent = selected !== undefined && active ? entOf(active.sk, selected) : undefined;
    if (!active || !ent || ent.t !== 'ellipse' || ent.aux) return;
    const c = ptOf(active.sk, ent.c), m = ptOf(active.sk, ent.m);
    if (!c || !m) return;
    const labels = [t('Große Halbachse (mm)'), t('Kleine Halbachse (mm)')];
    const current = [Math.hypot(m.x - c.x, m.y - c.y), ent.r];
    const inputs = current.map((v, i) => h('input', { id: `sk-ellipse-${i}`, type: 'text', inputmode: 'decimal', value: dimensionNumber(v), 'aria-describedby': 'sk-ellipse-error' }));
    const err = h('div', { class: 'note', id: 'sk-ellipse-error', role: 'alert' });
    const dlg = h('dialog', { class: 'offset-dialog', 'aria-labelledby': 'sk-ellipse-title' });
    const form = h('form', {
      onsubmit: (e: Event) => {
        e.preventDefault();
        if (this.sketchEdit !== active) { dlg.close(); return; }
        const values = inputs.map((input) => evalExpr(input.value.trim()));
        inputs.forEach((input) => input.removeAttribute('aria-invalid'));
        const invalid = values.findIndex((v) => v === null || !Number.isFinite(v) || (v as number) < MIN_SKETCH_ELLIPSE_AXIS);
        if (invalid >= 0) {
          err.textContent = t('Gib ein Maß von mindestens 0,000001 mm ein.');
          inputs[invalid].setAttribute('aria-invalid', 'true');
          inputs[invalid].focus();
          return;
        }
        const [major, minor] = values as number[];
        if (this.sketchChange(t('Ellipsenachsen'), (sk) => applyEllipseAxes(sk, ent.id, major, minor))) dlg.close();
        else err.textContent = t('Die Achsen konnten nicht geändert werden. Prüfe die Maße.');
      },
    },
    h('div', { class: 'form' }, ...labels.flatMap((label, i) => [h('label', { for: inputs[i].id }, label), inputs[i]])), err,
    h('div', { class: 'dialog-buttons' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, t('Abbrechen')),
      h('button', { class: 'btn primary', type: 'submit' }, t('Übernehmen'))));
    dlg.append(h('h3', { id: 'sk-ellipse-title' }, t('Ellipsenachsen')), form);
    showDialog(dlg);
    inputs[0].select();
  }

  sketchShapePlacementClick(this: Editor, p: SketchPickedPoint, id: number | null, screen?: Pt) {
    const s = this.sketchEdit;
    if (!s || !isSketchShapePlacement(s.tool)) return;
    const [start, end] = s.draft;
    this.cursor = apply(s.m, p.x, p.y);
    if (isSketchTransform(s.tool)) {
      if (s.tool === 'mirror' && s.mirrorLineMode) {
        const axis = screen && this.sketchMirrorAxis(screen.x, screen.y);
        if (axis) this.commitSketchTransform(sketchRigidMatrix(true, [axis[0]], axis[1]), true);
        return;
      }
      if (!start || (s.tool === 'rotate' && !end)) {
        if (!start || Math.hypot(start.x - p.x, start.y - p.y) > 1e-8) s.draft.push(p);
        this.emit('tool');
      } else {
        const mirror = s.tool === 'mirror';
        this.commitSketchTransform(sketchRigidMatrix(mirror, s.draft, p), mirror);
      }
      this.redraw();
      return;
    }
    if (!start) { s.draft = [p]; s.draftIds = [id]; }
    else if (s.tool === 'polygon') {
      if (this.sketchChange(t('Polygon'), (sk) => {
        const from = sk.next;
        const ok = addSketchPolygon(sk, start, p, s.polygonSides ?? 6, s.draftIds[0], id, s.polygonMode ?? 'inscribed');
        if (s.drawAux) markAuxFrom(sk, from);
        return ok;
      })) this.setSketchTool('polygon');
    } else if (s.tool === 'roundRect') {
      if (!end) {
        const size = roundedRectangleSize(start, p);
        if (size.width > 2e-6 && size.height > 2e-6) s.draft.push(p);
      } else {
        const { width, height, radius } = roundedRectangleSize(start, end, p);
        if (!(radius > 1e-6 && radius < Math.min(width, height) / 2 - 1e-6)) {
          this.hint = t('Der Radius muss positiv und kleiner als die halbe kürzere Rechteckseite sein.');
          this.emit('tool');
        } else if (this.sketchChange(t('Rundrechteck'), (sk) => {
          const from = sk.next;
          const ok = addRoundedSketchRectangle(sk, start, width, height, radius, s.draftIds[0]);
          if (s.drawAux) markAuxFrom(sk, from);
          return ok;
        })) this.setSketchTool('roundRect');
      }
    } else {
      this.sketchSlotClick(p, id);
    }
    this.redraw();
  }

  sketchGridSourceAt(this: Editor, sx: number, sy: number) {
    const s = this.sketchEdit!, k = this.skScale();
    const cursor = this.skFromWorld(this.toWorld(sx, sy));
    let id: number | undefined, nearest = SNAP_PX;
    for (const e of s.sk.ents) {
      if (s.tool === 'circleOffset' && (e.t === 'line' || e.t === 'arc')) {
        const a = ptOf(s.sk, e.t === 'line' ? e.a : e.s), b = ptOf(s.sk, e.t === 'line' ? e.b : e.e);
        if (!a || !b) continue;
        const hit = e.t === 'line' ? undefined : sketchRoundTrimHit(s.sk, e, cursor);
        const error = e.t === 'line' ? segDist(sx, sy, this.skToScreen(a), this.skToScreen(b))
          : hit ? Math.hypot(hit.x - cursor.x, hit.y - cursor.y) * k : Infinity;
        if (error < nearest) { nearest = error; id = e.id; }
        continue;
      }
      if (e.t !== 'circle') continue;
      const c = ptOf(s.sk, e.c);
      if (!c) continue;
      const d = Math.hypot(c.x - cursor.x, c.y - cursor.y);
      const error = Math.min(d, Math.abs(d - e.r)) * k;
      if (error < nearest) { nearest = error; id = e.id; }
    }
    return id;
  }

  async sketchGridClick(this: Editor, sx: number, sy: number, p: SketchPickedPoint, pointId: number | null) {
    void pointId;
    const s = this.sketchEdit!, id = s.draftIds[0], origin = s.draft[0];
    if (s.splitInsetPending) return;
    this.cursor = apply(s.m, p.x, p.y);
    if (!origin || id == null) {
      const source = this.sketchGridSourceAt(sx, sy);
      const e = source === undefined ? undefined : entOf(s.sk, source);
      const center = e && e.t !== 'point' ? ptOf(s.sk, e.t === 'line' ? e.a : e.c) : undefined;
      if (center && source !== undefined) { s.draft = [{ x: center.x, y: center.y }]; s.draftIds = [source]; }
    } else if (s.tool === 'circleOffset') {
      const split = planSplitInset(s.sk, id, p);
      if (split) {
        const json = sketchJson(s.sk), position = this.history.position;
        s.splitInsetPending = split;
        this.redraw();
        try {
          const approved = await this.onSketchSplitInset?.(split);
          this.syncSketch();
          if (approved && this.sketchEdit === s && s.tool === 'circleOffset' && s.draftIds[0] === id
            && this.history.position === position && sketchJson(s.sk) === json
            && this.sketchChange(t('Konturversatz'), (sk) => addSplitInset(sk, split))) this.setSketchTool('circleOffset');
        } finally {
          s.splitInsetPending = undefined;
          this.redraw();
        }
        return;
      }
      if (this.sketchChange(t('Konturversatz'), (sk) => entOf(sk, id)?.t === 'circle' ? addSketchCircleOffset(sk, id, p) : addSmoothOffset(sk, id, p))) this.setSketchTool('circleOffset');
    }
    this.redraw();
  }

  sketchPolylinePoint(this: Editor, sx: number, sy: number, e: Pick<PointerEvent, 'altKey' | 'ctrlKey' | 'metaKey'> & { shiftKey?: boolean }) {
    const draft = this.sketchEdit?.polyline;
    if (draft && (!this.sketchEdit?.polylineArc || draft.through)) {
      const p = this.skToScreen(draft.start);
      if (Math.hypot(p.x - sx, p.y - sy) <= SNAP_PX) return { p: draft.start, id: draft.startId, closes: true };
    }
    const r = this.sketchPointAt(sx, sy, e);
    // Winkelfang: Shift legt freie Segmentenden aufs 45°-Raster um den letzten Punkt (nur gerade Segmente).
    if (e.shiftKey && r.id === null && draft && !this.sketchEdit?.polylineArc && !this.snapHit) {
      const from = draft.segments.at(-1)?.end ?? draft.start;
      const q = this.sketchAngleSnap(from, r.p);
      return { ...r, p: { ...r.p, x: q.x, y: q.y }, closes: false };
    }
    return { ...r, closes: false };
  }

  finishSketchPolyline(this: Editor, closed = false) {
    const s = this.sketchEdit;
    const draft = s?.polyline;
    if (!s || !draft?.segments.length) return false;
    if (!this.sketchChange(t('Polylinie'), (sk) => {
    const from = sk.next;
    const issue = addSketchPolyline(sk, draft.start, draft.segments, closed, draft.startId);
    if (s.drawAux) markAuxFrom(sk, from);
    return issue ? false : undefined;
  })) return false;
    s.polyline = undefined;
    s.polylinePointer = undefined;
    this.sketchHint();
    this.redraw();
    return true;
  }

  sketchPolylineClick(this: Editor, sx: number, sy: number, e: Pick<PointerEvent, 'altKey' | 'ctrlKey' | 'metaKey'> & { shiftKey?: boolean }) {
    const s = this.sketchEdit!;
    const { p, id, closes } = this.sketchPolylinePoint(sx, sy, e);
    const draft = s.polyline;
    if (!draft) s.polyline = { start: p, startId: id, segments: [] };
    else {
      const from = draft.segments.at(-1)?.end ?? draft.start;
      if (Math.hypot(p.x - from.x, p.y - from.y) < 1e-6) return;
      if (s.polylineArc && !draft.through) { draft.through = p; draft.throughId = id; }
      else {
        if (draft.through && typeof sketchPolylineArc(from, draft.through, p) === 'string') {
          this.hint = t('Wähle einen anderen Endpunkt: Der Bogen lässt sich so nicht erstellen.');
          this.emit('tool');
          return;
        }
        draft.segments.push({ end: p, endId: id, through: draft.through, throughId: draft.throughId });
        if (closes) {
          if (this.finishSketchPolyline(true)) return;
          draft.segments.pop();
          this.hint = t('Diese Kette lässt sich so nicht schließen. Ändere den letzten Endpunkt oder füge ein Segment hinzu.');
          this.emit('tool');
          return;
        }
        draft.through = undefined;
        draft.throughId = undefined;
      }
    }
    this.sketchHint();
    this.redraw();
  }

  // ---------- Maus ----------

  sketchTrimAt(this: Editor, sx: number, sy: number): SketchLinePlan | undefined {
    const s = this.sketchEdit;
    if (!s || sx < RULER || sy < RULER || sx >= this.w || sy >= this.h) return;
    const cursor = this.skFromWorld(this.toWorld(sx, sy));
    let result: SketchLinePlan | undefined, distance = SNAP_PX;
    for (const e of s.sk.ents) {
      if (e.aux) continue;
      let d: number;
      if (e.t === 'line') {
        const a = ptOf(s.sk, e.a), b = ptOf(s.sk, e.b);
        if (!a || !b) continue;
        const p = this.skToScreen(a), q = this.skToScreen(b);
        d = segDist(sx, sy, p, q);
        if (s.tool === 'chamfer' || s.tool === 'fillet') {
          if (d >= distance) continue;
          const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy);
          const along = ((cursor.x - a.x) * dx + (cursor.y - a.y) * dy) / l;
          const end = along < l / 2 ? 'a' : 'b';
          const plan = planSketchCorner(s.sk, e.id, end, end === 'a' ? along : l - along, s.tool === 'fillet');
          result = plan;
          distance = d;
          continue;
        }
        if (s.tool === 'split') {
          if (d >= distance) continue;
          result = planSketchSplit(s.sk, e.id, cursor, 4 / this.skScale());
          distance = d;
          continue;
        }
      } else {
        if (s.tool === 'split' && e.t === 'arc') {
          const hit = sketchRoundTrimHit(s.sk, e, cursor);
          if (!hit) continue;
          const p = this.skToScreen(hit);
          d = Math.hypot(p.x - sx, p.y - sy);
          if (d >= distance) continue;
          result = planSketchSplit(s.sk, e.id, cursor, 4 / this.skScale());
          distance = d;
          continue;
        }
        if (s.tool !== 'trim') continue;
        const hit = sketchRoundTrimHit(s.sk, e, cursor);
        if (!hit) continue;
        const p = this.skToScreen(hit);
        d = Math.hypot(p.x - sx, p.y - sy);
      }
      if (d >= distance) continue;
      const plan = s.tool === 'extend' ? pickSketchExtend(s.sk, e.id, cursor) : pickTrimSpan(s.sk, e.id, cursor) ?? pickSketchTrim(s.sk, e.id, cursor);
      if (plan) { distance = d; result = plan; }
    }
    return result;
  }

  async commitSketchTrim(this: Editor, plan: SketchLinePlan) {
    const s = this.sketchEdit;
    if (!s || !isSketchLineEdit(s.tool) || s.trimPending) return;
    const mode = s.tool;
    const source = sketchJson(s.sk);
    const position = this.history.position;
    const ids = new Set(('removed' in plan ? plan.removed : []).map((c) => c.id));
    const change = (sk: Sketch) => 'splitAt' in plan ? applySketchSplit(sk, plan.target, undefined, plan)
      : 'sides' in plan ? applySketchCorner(sk, plan) : 'stroke' in plan ? applyTrimSpan(sk, plan)
        : mode === 'trim' || mode === 'extend' ? applySketchTrim(sk, plan.target, plan.cutter, plan.end, ids, mode) : false;
    const trial = cloneSketch(s.sk);
    if (change(trial) === false) {
      this.hint = mode === 'split' ? t('Aufteilen nicht möglich: Prüfe die Maße und Beziehungen der Geraden.')
        : mode === 'fillet' || mode === 'chamfer' ? t('Die Ecke konnte nicht bearbeitet werden. Wähle ein kleineres Maß oder prüfe die Beziehungen.')
        : mode === 'extend' ? t('Verlängern nicht möglich: Prüfe die verbleibenden Maße und Beziehungen.')
        : t('Trimmen nicht möglich: Prüfe die verbleibenden Maße und Beziehungen.');
      this.emit('tool');
      return;
    }
    const removed = lostConditions(s.sk, trial);
    const losses = [...new Set([...('removed' in plan ? plan.removed : []), ...removed.filter((c) => isDim(c.t))])];
    const approvedLosses = new Set(removed.map((c) => c.id));
    if (!this.sketchCheckReferences(s.sk, trial, approvedLosses)) { this.emit('tool'); this.redraw(); return; }
    if (losses.length) {
      s.trimPending = true;
      try {
        if (!(await this.onSketchTrimLosses?.(losses))) return;
      } finally {
        s.trimPending = false;
      }
    }
    this.syncSketch();
    if (this.sketchEdit !== s || s.tool !== mode || this.history.position !== position || sketchJson(s.sk) !== source) return;
    const title = mode === 'split' ? t('Aufteilen') : mode === 'extend' ? t('Verlängern') : mode === 'chamfer' ? t('Fasen') : mode === 'fillet' ? t('Abrunden') : t('Trimmen');
    if (this.sketchChange(title, (sk) => { Object.assign(sk, trial); }, { approvedLosses })) s.trimPreview = undefined;
    this.redraw();
  }

  placeSketchCenterRect(this: Editor, p: SketchPickedPoint, id?: number | null) {
    const s = this.sketchEdit;
    if (!s || s.tool !== 'centerRect' || s.centerRectPress) return;
    const center = s.draft[0];
    if (!center) {
      s.draft = [p];
      s.draftIds = [id ?? null];
    }
    else if (this.sketchChange(t('Skizze: Rechteck'), (sk) => {
      const from = sk.next;
      const ok = addCenteredRectangle(sk, center, 2 * Math.abs(p.x - center.x), 2 * Math.abs(p.y - center.y), s.draftIds[0],
        id != null || sketchPointLinked(p) ? { point: p, id } : undefined);
      if (s.drawAux) markAuxFrom(sk, from);
      return ok;
    })) {
      s.draft = [];
      s.draftIds = [];
    }
    this.redraw();
  }

  finishSketchFrame(this: Editor, to: Pt) {
    const s = this.sketchEdit;
    const frame = s?.frame;
    if (!s || !frame) return;
    s.frame = undefined;
    const { zoom, ox, oy } = this.view;
    const [a, b, c, d, x, y] = s.m;
    const moved = Math.hypot(to.x - frame.from.x, to.y - frame.from.y) >= 3;
    if (!frame.additive) s.sel.clear();
    if (moved) {
      const screen: Mat = [zoom * a, zoom * b, zoom * c, zoom * d, zoom * x + ox, zoom * y + oy];
      for (const id of sketchFrameSelection(s.sk, screen, frame.from, to)) s.sel.add(id);
    }
    this.emit('sel');
    this.redraw();
  }

  /**
   * Rahmen bei offenem Muster-Fenster: ohne Weg → Klick (Freiraum-Mitte, Einzel-Pick),
   * sonst eingeschlossene echte Geometrie in Elemente übernehmen (Hilfsgeometrie nie
   * Quelle — ohne sie würde OK sofort mit Fehler abbrechen; Rest prüft Validierung).
   */
  finishSketchPatternFrame(this: Editor, to: Pt) {
    const s = this.sketchEdit, d = s?.patternDraft, frame = s?.frame;
    if (!s || !d || !frame) return;
    s.frame = undefined;
    if (Math.hypot(to.x - frame.from.x, to.y - frame.from.y) < 3) {
      this.sketchPatternClick(to.x, to.y);
      this.redraw();
      return;
    }
    const { zoom, ox, oy } = this.view;
    const [a, b, c, e, x, y] = s.m;
    const screen: Mat = [zoom * a, zoom * b, zoom * c, zoom * e, zoom * x + ox, zoom * y + oy];
    const have = new Set(d.entities);
    for (const id of sketchFrameSelection(s.sk, screen, frame.from, to)) {
      const ent = entOf(s.sk, id);
      if (!ent || isConstructionGeometry(ent) || have.has(id)) continue;
      have.add(id);
      d.entities.push(id);
    }
    d.error = '';
    notifyPatternDialog(this);
    this.redraw();
  }

  startSketchFrameKeys(this: Editor) {
    this.setSketchTool('select');
    const s = this.sketchEdit;
    if (!s) return;
    s.frameKeys = this.cursorOnCanvas ? this.toScreen(this.cursor) : { x: this.w / 2, y: this.h / 2 };
    if (!this.canvas.hasAttribute('tabindex')) this.canvas.tabIndex = -1;
    this.canvas.focus({ preventScroll: true });
    this.hint = t('Rahmenauswahl: Bewege den Zeiger mit den Pfeiltasten und setze beide Ecken mit Einfg. Esc bricht ab.');
    this.emit('tool');
    this.redraw();
  }

}
