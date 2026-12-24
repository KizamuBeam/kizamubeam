import { type Editor } from '../../editor';
import { Mat, Pt, apply, inv } from '../../model';
import { SNAP_PX } from '../shared';
import { SkEnt, type SketchPickedPoint, ptOf, sketchPointLinked, snapToAngleStep } from '../../sketch/model';
import { type SketchTransformBlock } from '../../sketch/translate';
import { angleGuide } from '../../snap';
import { isConstructionGeometry, sketchSnapActive } from '../../sketch/sidepanel';
import { sketchEdgeIntersections } from '../../sketch/trimSpans';
import { t } from '../../i18n';
import { transformedSketch } from '../../sketch/transform';
import { CON_LABELS, canPickRelationPart, conFromSel, segDist } from './helpers';
import { type SkHit, isSketchCircleTool, isSketchTransform } from './types';

/** Sketch mode: coordinates, hit testing and point picking. */
export class EditorSketchPick {
  // ---------- Koordinaten und Treffer ----------

  skToScreen(this: Editor, p: Pt): Pt {
    return this.toScreen(apply(this.sketchEdit!.m, p.x, p.y));
  }
  skFromWorld(this: Editor, p: Pt): Pt {
    return apply(inv(this.sketchEdit!.m), p.x, p.y);
  }
  /** Maßstab Skizze → Bildschirm */
  skScale(this: Editor): number {
    const m = this.sketchEdit!.m;
    return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) * this.view.zoom;
  }

  sketchEdgeCandidates(this: Editor, sx: number, sy: number, tolerance = SNAP_PX) {
    const s = this.sketchEdit!;
    const sk = s.sk;
    const hits: { ent: SkEnt; distance: number }[] = [];
    const k = this.skScale();
    for (const e of sk.ents) {
      // Ausgeblendete Konstruktionsgeometrie ist auch nicht fangbar (Seitenmenü-Doku).
      if (!s.showConstruction && isConstructionGeometry(e)) continue;
      let d = Infinity;
      if (e.t === 'point') {
        const p = ptOf(sk, e.p);
        if (!p) continue;
        const q = this.skToScreen(p);
        d = Math.hypot(sx - q.x, sy - q.y);
      } else if (e.t === 'line') {
        const a = this.skToScreen(ptOf(sk, e.a)!),
          b = this.skToScreen(ptOf(sk, e.b)!);
        d = segDist(sx, sy, a, b);
      } else {
        const C = ptOf(sk, e.c)!;
        const w = this.skFromWorld(this.toWorld(sx, sy)), turn = 2 * Math.PI;
        if (e.t === 'ellipse') {
          // Normierte Ellipsengleichung: Abstand ≈ |ρ-1| · kleine Halbachse (Fangtoleranz reicht).
          const mp = ptOf(sk, e.m)!;
          const ax = mp.x - C.x, ay = mp.y - C.y, A = Math.hypot(ax, ay);
          if (A > 1e-9 && e.r > 1e-9) {
            const tx = ((w.x - C.x) * ax + (w.y - C.y) * ay) / (A * A);
            const px = (w.x - C.x) - tx * ax, py = (w.y - C.y) - tx * ay;
            const rho = Math.hypot(tx, Math.hypot(px, py) / e.r);
            d = Math.abs(rho - 1) * Math.min(A, e.r) * k;
          }
        } else {
          const angle = Math.atan2(w.y - C.y, w.x - C.x);
          const relative = e.t === 'arc' ? ((angle - e.a0) % turn + turn) % turn : 0;
          if (e.t === 'arc' && relative > e.a1 - e.a0) {
            d = Math.min(...[e.s, e.e].map((id) => {
              const q = this.skToScreen(ptOf(sk, id)!);
              return Math.hypot(sx - q.x, sy - q.y);
            }));
          } else {
            const c = this.skToScreen(C);
            d = Math.abs(Math.hypot(sx - c.x, sy - c.y) - e.r * k);
          }
        }
      }
      if (d < tolerance) hits.push({ ent: e, distance: d });
    }
    return hits.sort((a, b) => a.distance - b.distance || Number(!!a.ent.aux) - Number(!!b.ent.aux) || a.ent.id - b.ent.id);
  }

  sketchSelectionCandidates(this: Editor, sx: number, sy: number): NonNullable<SkHit>[] {
    const labels = this.sketchEdit!.labels.filter((l) => sx >= l.x && sx <= l.x + l.w && sy >= l.y && sy <= l.y + l.h);
    const hits = [...this.sketchPointCandidates(sx, sy).map(({ id }) => ({ kind: 'pt' as const, id })),
      ...labels.map(({ id }) => ({ kind: 'con' as const, id })),
      ...this.sketchEdgeCandidates(sx, sy).map(({ ent }) => ({ kind: 'ent' as const, id: ent.id }))];
    const s = this.sketchEdit!, type = s.relationPick?.type;
    if (!type) return hits;
    return hits.filter((h) => h.kind !== 'con' && (s.sel.has(h.id) ||
      conFromSel(s.sk, [...s.sel, h.id], type) || canPickRelationPart(s.sk, s.sel, h, type)));
  }

  sketchHitTest(this: Editor, sx: number, sy: number): SkHit {
    const hits = this.sketchSelectionCandidates(sx, sy);
    return hits[this.sketchCycleIndex(sx, sy) % hits.length] ?? null;
  }

  sketchSelectHit(this: Editor, id: number, add: boolean) {
    const s = this.sketchEdit!;
    if (add && s.sel.has(id)) s.sel.delete(id);
    else {
      if (!add && !s.sel.has(id)) s.sel.clear();
      s.sel.add(id);
    }
  }

  /** Persistenter Skizzenfang, sonst Objekt-/Rasterfang für die Platzierung. */
  sketchPointCandidates(this: Editor, sx: number, sy: number) {
    return this.sketchEdit!.sk.pts.map((p) => {
      const q = this.skToScreen(p);
      return { id: p.id, distance: Math.hypot(q.x - sx, q.y - sy) };
    }).filter((p) => p.distance < SNAP_PX + 2).sort((a, b) => a.distance - b.distance || a.id - b.id);
  }

  sketchCycleIndex(this: Editor, sx: number, sy: number) {
    const s = this.sketchEdit!, cycle = s.snapCycle;
    return cycle && Math.hypot(sx - cycle.at.x, sy - cycle.at.y) <= 2 ? cycle.index : 0;
  }

  sketchPlacementCandidates(this: Editor, sx: number, sy: number, e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    const s = this.sketchEdit!;
    type Pick = { p: SketchPickedPoint; id: number | null; kind: 'node' | 'center' | 'mid' | 'cross'; distance: number };
    const picks: Pick[] = this.sketchPointCandidates(sx, sy).map(({ id, distance }) => {
      const { x, y } = ptOf(s.sk, id)!;
      const center = s.sk.ents.some((ent) => (ent.t === 'circle' || ent.t === 'arc' || ent.t === 'ellipse') && ent.c === id);
      return { p: { x, y }, id, distance, kind: center ? 'center' : 'node' };
    });
    const midpointPlacement = s.tool === 'line' || s.tool === 'rect' || s.tool === 'polyline' || s.tool === 'arc' || s.tool === 'point'
      || s.tool === 'constr'
      || s.tool === 'centerRect' || s.tool === 'polygon'
      || ((s.tool === 'circle' || s.tool === 'ellipse' || s.tool === 'roundRect') && !s.draft.length) || (s.tool === 'slot' && s.draft.length < 2) || isSketchTransform(s.tool);
    if (midpointPlacement && this.snapModes(e, true).obj) {
      const tol = this.snapTol();
      const limit = e.altKey ? tol.alt : tol.normal;
      const virtual: Pick[] = [];
      const add = (p: SketchPickedPoint, kind: 'mid' | 'cross') => {
        const q = this.skToScreen(p), distance = Math.hypot(q.x - sx, q.y - sy);
        if (distance < limit && !picks.some((k) => Math.hypot(k.p.x - p.x, k.p.y - p.y) < 1e-6)) virtual.push({ p, id: null, distance, kind });
      };
      for (const line of s.sk.ents) {
        if (line.t !== 'line' || line.trimSupport
          || (!s.showConstruction && isConstructionGeometry(line))) continue;
        const a = ptOf(s.sk, line.a), b = ptOf(s.sk, line.b);
        if (!a || !b) continue;
        add({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, midpointOf: line.id }, 'mid');
      }
      const edges = this.sketchEdgeCandidates(sx, sy, limit).map(({ ent }) => ent)
        .filter((ent) => !ent.trimSupport).sort((a, b) => a.id - b.id);
      for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
        const a = edges[i], b = edges[j];
        for (const { x, y, branch } of sketchEdgeIntersections(s.sk, a, b, true)) {
          add(branch ? { x, y, intersection: { edges: [a.id, b.id], branch } } : { x, y }, 'cross');
        }
      }
      picks.push(...virtual.sort((a, b) => a.distance - b.distance || Number(b.kind === 'cross') - Number(a.kind === 'cross')));
    }
    return picks;
  }

  sketchPointAt(this: Editor, sx: number, sy: number, e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey?: boolean }): { p: SketchPickedPoint; id: number | null } {
    const s = this.sketchEdit!, hits = this.sketchPlacementCandidates(sx, sy, e);
    const pick = hits[this.sketchCycleIndex(sx, sy) % hits.length];
    s.linkedSnap = !!pick && (pick.id !== null || sketchPointLinked(pick.p));
    s.boundCrossSnap = !!pick?.p.intersection;
    if (pick) {
      if (!isSketchCircleTool(s.tool)) s.hover = pick.id !== null ? { kind: 'pt', id: pick.id } : null;
      this.clearSnap();
      const wp = apply(s.m, pick.p.x, pick.p.y);
      this.snapHit = { p: wp, kind: pick.kind };
      // Hover-Dwell auch für Skizzen-Treffer: erst so lassen sich Ecken/Mitten als Projektions-Anker merken
      if (this.snapModes(e, true).obj) {
        const tolPx = e.altKey ? this.snapTol().alt : this.snapTol().normal;
        this.trackDwellOnHit(wp, tolPx / this.view.zoom);
      }
      return pick;
    }
    const w = sketchSnapActive(s)
      ? this.snapPt(this.toWorld(sx, sy), e, { toggle: true, track: s.draft.length ? [apply(s.m, s.draft[s.draft.length - 1].x, s.draft[s.draft.length - 1].y)] : undefined, extensions: true })
      : this.toWorld(sx, sy);
    const free = this.skFromWorld(w);
    // Winkelfang (Linie): Shift legt freie Endpunkte auf das nächste 45°-Raster um den Anfang; Treffer behalten Vorrang.
    if (e.shiftKey && s.tool === 'line' && s.draft.length && !this.snapHit) {
      const anchor = s.draft[s.draft.length - 1];
      const q = this.sketchAngleSnap(anchor, free);
      return { p: { ...free, x: q.x, y: q.y }, id: null };
    }
    return { p: free, id: null };
  }

  /** Winkelfang mit sichtbarer Projektion: freier Punkt aufs 45°-Raster um den Anker, Strahl als Führung */
  sketchAngleSnap(this: Editor, anchor: Pt, free: Pt): Pt {
    const s = this.sketchEdit!;
    const q = snapToAngleStep(anchor, free);
    const g = angleGuide(anchor, q, 12 / this.skScale());
    this.alignGuides = [{ axis: 'seg', a: apply(s.m, g.a.x, g.a.y), b: apply(s.m, g.b.x, g.b.y) }];
    this.snapHit = { p: apply(s.m, q.x, q.y), kind: 'angle' };
    return q;
  }

  sketchMirrorAxis(this: Editor, sx: number, sy: number): [Pt, Pt] | undefined {
    const s = this.sketchEdit;
    if (!s) return;
    let distance = SNAP_PX, result: [Pt, Pt] | undefined;
    for (const e of s.sk.ents) if (e.t === 'line' && !e.trimSupport) {
      const a = ptOf(s.sk, e.a), b = ptOf(s.sk, e.b);
      if (!a || !b) continue;
      const d = segDist(sx, sy, this.skToScreen(a), this.skToScreen(b));
      if (d < distance) { result = [a, b]; distance = d; }
    }
    return result;
  }

  sketchTransformMessage(this: Editor, result: SketchTransformBlock) {
    const refs = new Set(result.blocking);
    if (result.unsupported) return t('Die Transformation ergibt ungültige Koordinaten.');
    const conditions = this.sketchEdit?.sk.cons.filter((c) => refs.has(c.id)).map((c) => `${CON_LABELS[c.t]} #${c.id}`) ?? [];
    return [result.external?.length ? t('Nicht ausgewählte Elemente bleiben unverändert: {ids}', { ids: result.external.map((id) => `#${id}`).join(', ') }) : '',
      conditions.length ? t('Diese Beziehungen verhindern die Transformation: {relations}', { relations: conditions.join(', ') }) : ''].filter(Boolean).join(' · ')
      || t('Wähle alle verbundenen sichtbaren Elemente aus. Beziehungen zur restlichen Skizze werden nicht gelöst.');
  }

  commitSketchTransform(this: Editor, m: Mat | undefined, mirror: boolean) {
    this.syncSketch();
    const s = this.sketchEdit;
    if (!m || !s) return;
    const result = transformedSketch(s.sk, s.sel, m, mirror);
    if ('blocking' in result) {
      s.rejectedDiagnostics = [{ kind: result.unsupported ? 'geometry' : 'reference', ids: result.blocking }];
      this.hint = this.sketchTransformMessage(result);
      s.rejectedDiagnostics[0].message = this.hint;
      this.emit('tool');
    } else if (this.sketchChange(mirror ? t('Spiegeln') : t('Drehen'), (sk) => { Object.assign(sk, result.sketch); }, { preservePlacement: result.driven })) this.setSketchTool('select');
    this.redraw();
  }

  // ---------- Muster-Fenster (Phase 2): Entwurf, Klick-Routing, Commit ----------

}
