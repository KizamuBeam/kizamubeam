// Editor: Befehle: Löschen, Kopieren, Einfügen, Transformieren, Formparameter.
import { about, clampRectCorners, clone, cloneObjs, homeLayer, leaves, Mat, mul, Pt, rectCorners, rotate, scale, translate, visibleLeaves } from '../model';
import type { Editor } from '../editor';
import type { Obj } from '../model';
import { t } from '../i18n';
import { bakeRectMatrix, resizeRectWH } from '../geom';
import { genLeaves } from './generators';
import { copyMultiLayers, pruneMultiLayers } from '../multilayer';
import { assignImageContour, expandImageCutSelection, unassignImageContour } from '../imageCut';

/** Weltmatrix eines Objekts auf der aktuellen Seite (Blatt suchen, sonst eigene Matrix). */
const worldMatrixOf = (ed: Editor, o: Obj): Mat =>
  [...leaves(ed.doc.objs)].find(([l]) => l === o)?.[1] ?? o.m;

export class EditorCommands {
  deleteSel(this: Editor) {
    if (!this.sel.length) return;
    this.snapshot(t('Löschen'));
    this.doc.objs = this.doc.objs.filter((o) => !this.sel.includes(o));
    pruneMultiLayers(this.doc);
    this.setSel([]);
    this.emit('doc');
  }
  selectAll(this: Editor) {
    this.setSel(this.doc.objs.filter((o) => this.selectable(o)));
  }
  selectLayer(this: Editor, i: number) {
    this.setSel(this.doc.objs.filter((o) => this.selectable(o) && [...visibleLeaves([o])].some(([l]) => l.layer === i)));
  }
  /** Objekte auf den Layern der Auswahl auswählen; Layer eines Objekts wie bei „Auf Layer verschieben“ (homeLayer) */
  selectLayerObjects(this: Editor) {
    const layers = new Set(this.sel.map(homeLayer));
    if (!layers.size) return;
    this.setSel(this.doc.objs.filter((o) => this.selectable(o) && [...visibleLeaves([o])].some(([l]) => layers.has(l.layer))));
  }
  copy(this: Editor) {
    // Verknüpfte Schnittkonturen mitkopieren; cloneObjs vergibt danach frische Links.
    this.clipboard = expandImageCutSelection(this.sel, this.doc.objs).map((o) => clone(o));
    // System-Zwischenablage überschreiben, damit danach nicht ein älteres Bild aus einem anderen Programm eingefügt wird
    navigator.clipboard?.writeText('').catch(() => undefined);
  }
  async onPaste(this: Editor, e: ClipboardEvent) {
    const el = e.target as HTMLElement;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
    // A modal tool dialog owns a captured document snapshot (e.g. the slot tool rejects
    // any source change as stale). Importing clipboard content behind it would silently
    // invalidate the tool — this includes OS-level middle-click paste on Linux, which can
    // otherwise drop e.g. a screenshot image into the document. Same guard as file drops.
    if (typeof document !== 'undefined' && typeof document.querySelector === 'function'
      && document.querySelector('dialog[open]')) {
      e.preventDefault();
      this.hint = t('Laufende Bearbeitung beenden, bevor Dateien abgelegt werden.');
      this.emit('view');
      return;
    }
    clearTimeout(this.pasteTimer);
    e.preventDefault();
    // Skizzenmodus: weder Bilder aus der Zwischenablage noch Dokument-Objekte einfügen —
    // das Dokument bleibt während der Skizzenbearbeitung unverändert (wie beim Datei-Drop).
    if (this.sketchEdit) {
      this.hint = t('Einfügen ist im Skizzenmodus nicht möglich.');
      this.emit('view');
      return;
    }
    const data = e.clipboardData;
    if (data && this.externalPaste && (await this.externalPaste(data))) return;
    this.paste();
  }
  cut(this: Editor) {
    if (!this.sel.length) return;
    this.copy();
    this.deleteSel();
    this.history.relabel(t('Ausschneiden'));
  }
  paste(this: Editor, offset = 5) {
    // Skizzenmodus: kein Einfügen von Dokument-Objekten (Menü, Kürzel, Webview-Fallback ohne
    // paste-Ereignis); der Hinweis kommt aus onPaste bzw. von hier.
    if (this.sketchEdit) {
      this.hint = t('Einfügen ist im Skizzenmodus nicht möglich.');
      this.emit('view');
      return;
    }
    if (!this.clipboard.length) return;
    this.snapshot(t('Einfügen'));
    const copied = expandImageCutSelection(this.clipboard, this.clipboard);
    const objs = cloneObjs(copied).map((c) => {
      c.m = mul(translate(offset, offset), c.m);
      return c;
    });
    this.clipboard = objs.map((o) => clone(o));
    this.doc.objs.push(...objs);
    this.setSel(objs);
    this.emit('doc');
  }
  duplicate(this: Editor) {
    if (!this.sel.length) return;
    // Die Auswahl schließt eine verknüpfte Schnittkontur ein, damit der Duplikat-Link erhalten bleibt.
    const src = expandImageCutSelection(this.sel, this.doc.objs);
    this.snapshot(t('Duplizieren'));
    const objs = cloneObjs(src);
    this.doc.objs.push(...objs);
    copyMultiLayers(this.doc, src.map((o, i) => [o, objs[i]] as const));
    this.setSel(objs);
    this.emit('doc');
  }
  /** Assign one selected closed contour as the cut path of one selected image (one undo step). */
  assignImageCutSel(this: Editor) {
    const images = this.sel.filter((o) => o.shape.kind === 'image');
    const paths = this.sel.filter((o) => o.shape.kind === 'path');
    if (this.sel.length !== 2 || images.length !== 1 || paths.length !== 1)
      throw new Error(t('Für den Bildschnitt genau ein Bild und eine geschlossene Kontur auswählen.'));
    this.snapshot(t('Bildschnitt-Kontur zuweisen'));
    if (!assignImageContour(images[0], paths[0], worldMatrixOf(this, images[0]))) {
      this.dropSnapshot();
      throw new Error(t('Die ausgewählte Schnittkontur ist ungültig. Kontur schließen, prüfen oder eine andere Kontur auswählen.'));
    }
    this.emit('doc');
    this.emit('sel');
  }
  /** Release the assigned contour, restoring its original laser output (one undo step). */
  unassignImageCutSel(this: Editor) {
    const images = this.sel.filter((o) => o.shape.kind === 'image');
    const image = images[0];
    if (images.length !== 1 || !image || image.shape.kind !== 'image')
      throw new Error(t('Für den Bildschnitt genau ein Bild und eine geschlossene Kontur auswählen.'));
    const shape = image.shape;
    if (shape.cut?.mode !== 'contour')
      throw new Error(t('Für den Bildschnitt genau ein Bild und eine geschlossene Kontur auswählen.'));
    const contour = this.doc.objs.find((o) => o.id === shape.cut!.contourId);
    if (!contour || contour.shape.kind !== 'path' || !contour.cutLink || contour.cutLink.imageId !== image.id)
      throw new Error(t('Zugewiesene Schnittkontur fehlt. Schnittkontur erneut zuweisen oder Bildschnitt deaktivieren.'));
    this.snapshot(t('Bildschnitt-Kontur lösen'));
    if (!unassignImageContour(image, contour, worldMatrixOf(this, image))) {
      this.dropSnapshot();
      throw new Error(t('Die ausgewählte Schnittkontur ist ungültig. Kontur schließen, prüfen oder eine andere Kontur auswählen.'));
    }
    this.emit('doc');
    this.emit('sel');
  }
  /** Weltmatrix auf alle ausgewählten Objekte anwenden. */
  /** snap: Undo-Schritt anlegen (true oder dessen Name) */
  transformSel(this: Editor, D: Mat, snap: boolean | string = true) {
    if (!this.sel.length) return;
    if (snap) this.snapshot(typeof snap === 'string' ? snap : t('Transformieren'));
    this.sel.forEach((o) => (o.m = mul(D, o.m)));
    this.emit('doc');
    this.emit('sel');
  }
  nudge(this: Editor, dx: number, dy: number) {
    this.transformSel(translate(dx, dy), t('Verschieben'));
  }
  mirror(this: Editor, horizontal: boolean) {
    const b = this.selBounds();
    if (!b) return;
    this.transformSel(about(horizontal ? scale(-1, 1) : scale(1, -1), b.x + b.w / 2, b.y + b.h / 2), t('Spiegeln'));
  }
  rotateBy(this: Editor, deg: number, anchor?: Pt) {
    const b = this.selBounds();
    if (!b) return;
    const c = anchor ?? { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    // Positive Werte drehen gegen den Uhrzeigersinn (Maschinensicht, y nach oben)
    this.transformSel(about(rotate((-deg * Math.PI) / 180), c.x, c.y), t('Drehen'));
  }
  /** Formparameter (Eckenradius, Seiten …) der Auswahl ändern */
  updateShapes(this: Editor, kind: 'rect' | 'polygon', patch: Record<string, number | boolean | readonly (number | null | undefined)[]>) {
    if (kind === 'rect') {
      if (typeof patch.chamfer === 'boolean') {
        const ch = patch.chamfer;
        this.rectChamfer = ch;
        this.saveToolOptions();
        const objs = this.sel.filter((o) => o.shape.kind === kind);
        if (!objs.length) return;
        this.snapshot(ch ? t('Ecken fasen') : t('Ecken runden'));
        objs.forEach((o) => {
          if (o.shape.kind !== 'rect') return;
          if (ch) o.shape.chamfer = true;
          else delete o.shape.chamfer;
          this.touch(o.shape);
        });
        this.emit('doc');
        this.emit('sel');
        return;
      }
      if (Array.isArray(patch.corners)) {
        const raw = (patch.corners as readonly unknown[]).slice(0, 4);
        // Leereinträge (null/undefined/keine Zahl) behalten den bisherigen Wert je Objekt.
        const set = [0, 1, 2, 3].map((i) => {
          const v = raw[i];
          return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : undefined;
        });
        if (set.every((v) => v === undefined)) return;
        const fullSet = set.every((v) => v !== undefined);
        if (fullSet) {
          const u = set as number[];
          if (u[0] === u[1] && u[0] === u[2] && u[0] === u[3]) this.rectRadius = u[0];
        }
        this.saveToolOptions();
        const objs = this.sel.filter((o) => o.shape.kind === kind);
        if (!objs.length) return;
        this.snapshot(t('Form-Eigenschaften'));
        const results: number[][] = [];
        objs.forEach((o) => {
          if (o.shape.kind !== 'rect') return;
          const base = rectCorners(o.shape);
          const next: [number, number, number, number] = [0, 1, 2, 3].map((i) =>
            set[i] !== undefined ? set[i] as number : base[i]) as [number, number, number, number];
          const clamped = clampRectCorners(next, o.shape.w, o.shape.h);
          if (clamped[0] === clamped[1] && clamped[0] === clamped[2] && clamped[0] === clamped[3]) {
            delete o.shape.corners;
            o.shape.r = clamped[0];
          } else {
            o.shape.corners = clamped;
            o.shape.r = clamped[0];
          }
          results.push([...clamped]);
          this.touch(o.shape);
        });
        // Alle Rechtecke nachher einheitlich rund: Werkzeug-Default nachführen.
        if (results.length && results.every((c) => c[0] === results[0][0] && c[1] === results[0][1] && c[2] === results[0][2] && c[3] === results[0][3])
          && results[0][0] === results[0][1] && results[0][0] === results[0][2] && results[0][0] === results[0][3]) {
          this.rectRadius = results[0][0];
          this.saveToolOptions();
        }
        this.emit('doc');
        this.emit('sel');
        return;
      }
      if (typeof patch.r === 'number') this.rectRadius = patch.r;
    }
    if (kind === 'polygon') {
      if (typeof patch.sides === 'number') this.polySides = patch.sides;
      if (typeof patch.star === 'boolean') this.polyStar = patch.star;
    }
    this.saveToolOptions();
    const objs = this.sel.filter((o) => o.shape.kind === kind);
    if (!objs.length) return;
    this.snapshot(t('Form-Eigenschaften'));
    objs.forEach((o) => {
      if (o.shape.kind === 'rect' && typeof patch.r === 'number') {
        const r = clampRectCorners([patch.r, patch.r, patch.r, patch.r], o.shape.w, o.shape.h)[0];
        delete o.shape.corners;
        o.shape.r = r;
      } else {
        Object.assign(o.shape, patch);
      }
      this.touch(o.shape);
    });
    this.emit('doc');
    this.emit('sel');
  }
  /** Numerische Felder: Auswahl auf neue Position/Größe bringen (Weltkoordinaten, Anker 0..1). */
  setSelBox(this: Editor, next: { x?: number; y?: number; w?: number; h?: number }, ax: number, ay: number, lock: boolean) {
    const b = this.selBounds();
    if (!b) return;
    let sx = 1,
      sy = 1;
    if (next.w !== undefined && b.w > 1e-9) sx = next.w / b.w;
    if (next.h !== undefined && b.h > 1e-9) sy = next.h / b.h;
    if (lock) {
      if (next.w !== undefined) sy = sx;
      else if (next.h !== undefined) sx = sy;
    }
    if (!isFinite(sx) || !isFinite(sy) || sx <= 0 || sy <= 0) return;
    if ((Math.abs(sx - 1) > 1e-9 || Math.abs(sy - 1) > 1e-9) && genLeaves(this.sel).length) {
      // Größe parametrischer Bauteile kommt aus ihren Parametern: erst fragen, dann umgewandelt skalieren
      if (this.agentCall) throw new Error(this.genChangeError(this.sel));
      void this.guardGen(this.sel, t('Größe ändern')).then((ok) => ok && this.setSelBox(next, ax, ay, lock));
      return;
    }
    const A = { x: b.x + ax * b.w, y: b.y + ay * b.h };
    // Einzelnes, nicht gedrehtes Rechteck: absolute Maße setzen, damit Eckenradius und
    // Fase in mm stabil bleiben (Matrix-Skalierung würde sie verzerren).
    if (this.sel.length === 1 && sx > 0 && sy > 0) {
      const o = this.sel[0];
      if (o.shape.kind === 'rect') {
        bakeRectMatrix(o);
        const wNew = o.shape.w * sx, hNew = o.shape.h * sy;
        if (Number.isFinite(wNew) && Number.isFinite(hNew) && wNew > 0 && hNew > 0) {
          const snap = t('Position/Größe');
          this.snapshot(snap);
          if (resizeRectWH(o, wNew, hNew, ax, ay)) {
            const tx = next.x !== undefined ? next.x - A.x : 0;
            const ty = next.y !== undefined ? next.y - A.y : 0;
            if (tx || ty) o.m = mul(translate(tx, ty), o.m);
            this.touch(o.shape);
            this.emit('doc');
            this.emit('sel');
            return;
          }
          this.dropSnapshot();
        }
      }
    }
    let D = about(scale(sx, sy), A.x, A.y);
    const tx = next.x !== undefined ? next.x - A.x : 0;
    const ty = next.y !== undefined ? next.y - A.y : 0;
    D = mul(translate(tx, ty), D);
    this.transformSel(D, t('Position/Größe'));
    this.bakeFxScale(this.sel);
    // Kantensätze kreisförmig halten (Radius absolut, wie bei Rechtecken)
    let rebakeOk = true, rebaked = false;
    for (const o of this.sel) {
      const sh = o.shape;
      if ((sh.kind === 'path' || sh.kind === 'rect') && sh.cornerSets?.length) {
        rebaked = true;
        if (!this.rebakeFilletSets(o)) rebakeOk = false;
      }
    }
    if (rebaked) {
      this.emit('doc');
      if (!rebakeOk) {
        this.hint = t('Kanten: Verformung übernommen — ein Satz ließ sich nicht kreisförmig halten (Kanten zu kurz).');
        this.emit('tool');
      }
    }
  }
}
