// Editor: live effects (effect objects, src/liveEffects.ts). Wrapping a selected object, changing the effect list,
// recomputing the result, applying it for good and releasing the source again.
import { FxShape, IDENT, inv, leaves, LiveEffect, LiveEffectType, mul, newId, Obj, SubPath } from '../model';
import { shapeSubs, textOutline } from '../geom';
import { loadFont, textToSubs } from '../fonts';
import { applyLiveEffects, defaultLiveEffect, FX_MAX, mapSubs, splitStretch } from '../liveEffects';
import { t } from '../i18n';
import type { Editor } from '../editor';

export const isFx = (o: Obj | null | undefined): o is Obj & { shape: FxShape } => !!o && o.shape.kind === 'fx';

/** Objects that can carry live effects: anything with an outline except images (also inside groups) */
export function fxSourceOk(o: Obj): boolean {
  if (o.shape.kind === 'image') return false;
  if (o.shape.kind === 'gen' && o.shape.asm) return false;
  if (o.shape.kind === 'group') return [...leaves([o])].some(([l]) => l.shape.kind !== 'image');
  return true;
}

/** Recompute runs per shape: a slower, older run (waiting for a font) doesn't overwrite a newer result */
const runs = new WeakMap<FxShape, number>();

/** Outline of the source in the effect object's frame; text only once its font is loaded (sync: null otherwise) */
function sourceSubsSync(s: FxShape): SubPath[] | null {
  const out: SubPath[] = [];
  for (const [leaf, m] of leaves([s.src])) {
    if (leaf.shape.kind === 'image') continue;
    let local: SubPath[];
    if (leaf.shape.kind === 'text') {
      const o = textOutline(leaf.shape);
      if (!o) return null;
      local = o.subs;
    } else local = shapeSubs(leaf.shape);
    out.push(...mapSubs(local.filter((sp) => sp.nodes.length), m));
  }
  return out;
}

async function sourceSubs(s: FxShape): Promise<SubPath[]> {
  const out: SubPath[] = [];
  for (const [leaf, m] of leaves([s.src])) {
    if (leaf.shape.kind === 'image') continue;
    let local: SubPath[];
    if (leaf.shape.kind === 'text') {
      const f = await loadFont(leaf.shape.font, leaf.shape.bold, leaf.shape.italic);
      local = textToSubs(leaf.shape, f.font);
    } else local = shapeSubs(leaf.shape);
    out.push(...mapSubs(local.filter((sp) => sp.nodes.length), m));
  }
  return out;
}

/** Fresh result of an effect object (async: text sources may need their font first) */
export async function computeFx(s: FxShape): Promise<SubPath[]> {
  return applyLiveEffects(sourceSubsSync(s) ?? (await sourceSubs(s)), s.fx);
}

/** Fields of the wrapped object the effect object takes over (layer, name, visibility …) */
const CARRIED = ['layer', 'name', 'hidden', 'locked', 'noLaser', 'mates', 'showIf'] as const;

export class EditorFx {
  /** The list (page or group) that holds o, searched from the current page */
  fxListOf(this: Editor, o: Obj): Obj[] | null {
    const find = (list: Obj[]): Obj[] | null => {
      if (list.includes(o)) return list;
      for (const x of list) if (x.shape.kind === 'group') { const r = find(x.shape.children); if (r) return r; }
      return null;
    };
    return find(this.doc.objs);
  }

  /**
   * Work out an effect object's result again and redraw. Without text in the source (or with its font loaded)
   * this happens at once, otherwise when the font has loaded.
   */
  recomputeFx(this: Editor, o: Obj): Promise<void> {
    if (!isFx(o)) return Promise.resolve();
    const s = o.shape;
    const run = (runs.get(s) ?? 0) + 1;
    runs.set(s, run);
    const done = (subs: SubPath[]) => {
      if (runs.get(s) !== run) return;
      s.subs = subs;
      this.touch(s);
      this.emit('doc');
    };
    const now = sourceSubsSync(s);
    if (now) {
      done(applyLiveEffects(now, s.fx));
      return Promise.resolve();
    }
    return sourceSubs(s).then((base) => done(applyLiveEffects(base, s.fx)));
  }

  /** Wrap o into an effect object with these effects; returns the new object (same id, so links keep working) */
  wrapFx(this: Editor, o: Obj, fx: LiveEffect[]): Obj | null {
    const list = this.fxListOf(o);
    if (!list || !fxSourceOk(o)) return null;
    const src: Obj = { ...o, id: newId() };
    delete src.heldFx;
    const wrap: Obj = { id: o.id, m: [...IDENT], layer: o.layer, shape: { kind: 'fx', src, fx, subs: [] } };
    for (const k of CARRIED) if (o[k] !== undefined) (wrap as unknown as Record<string, unknown>)[k] = o[k];
    delete src.mates;
    list[list.indexOf(o)] = wrap;
    return wrap;
  }

  /**
   * Add a live effect to the selection: effect objects get it at the end of their list, other objects are wrapped
   * (an object whose source is being edited gets its waiting effects back first). Blend takes two objects: the
   * first selected is the start, the second (removed from the page) the end.
   */
  addLiveEffect(this: Editor, type: LiveEffectType): string | null {
    const sel = this.sel.filter((o) => this.selectable(o));
    if (type === 'blend') {
      if (sel.length !== 2) return t('Zum Überblenden genau zwei Objekte auswählen.');
      const [a, b] = sel;
      if (!fxSourceOk(a) || !fxSourceOk(b)) return t('Bilder lassen sich nicht überblenden.');
      const endWorld = [...leaves([b])].flatMap(([l, m]) => (l.shape.kind === 'image' ? [] : mapSubs(shapeSubs(l.shape), m)));
      const listB = this.fxListOf(b);
      if (!listB || !endWorld.length) return t('Das zweite Objekt hat keine Kontur.');
      this.snapshot(t('Live-Effekt hinzufügen'));
      listB.splice(listB.indexOf(b), 1);
      const target = isFx(a) ? a : this.wrapFx(a, a.heldFx ? structuredClone(a.heldFx) : []);
      if (!target || !isFx(target)) return null;
      target.shape.fx.push(defaultLiveEffect('blend', mapSubs(endWorld, inv(target.m))));
      this.setSel([target]);
      void this.recomputeFx(target);
      return null;
    }
    const objs = sel.filter((o) => isFx(o) || fxSourceOk(o));
    if (!objs.length) return t('Erst ein Objekt mit Kontur auswählen (keine Bilder).');
    if (objs.some((o) => isFx(o) && o.shape.fx.length >= FX_MAX)) return t('Höchstens {n} Effekte je Objekt.', { n: FX_MAX });
    this.snapshot(t('Live-Effekt hinzufügen'));
    const out: Obj[] = [];
    for (const o of objs) {
      const target = isFx(o) ? o : this.wrapFx(o, o.heldFx ? structuredClone(o.heldFx) : []);
      if (!target || !isFx(target)) continue;
      target.shape.fx.push(defaultLiveEffect(type));
      out.push(target);
      void this.recomputeFx(target);
    }
    this.setSel(out);
    this.emit('doc');
    return null;
  }

  /** Change the effect list of o (one undo step labelled label); the result follows */
  editLiveEffects(this: Editor, o: Obj, label: string, change: (fx: LiveEffect[]) => void, snap = true) {
    if (!isFx(o)) return;
    if (snap) this.snapshot(label);
    change(o.shape.fx);
    void this.recomputeFx(o);
  }

  /**
   * Release the source of effect objects: the source comes back in their place. hold keeps the effects waiting on
   * it („Quelle bearbeiten“), so „Effekte wieder anwenden“ wraps it again with the same list.
   */
  releaseFx(this: Editor, objs: Obj[], hold: boolean) {
    const fx = objs.filter(isFx);
    if (!fx.length) return;
    this.snapshot(hold ? t('Quelle bearbeiten') : t('Effekte entfernen'));
    const out: Obj[] = [];
    for (const o of fx) {
      const list = this.fxListOf(o);
      if (!list) continue;
      const src: Obj = { ...o.shape.src, id: o.id, m: mul(o.m, o.shape.src.m) };
      for (const k of CARRIED) {
        if (o[k] !== undefined) (src as unknown as Record<string, unknown>)[k] = o[k];
        else delete src[k];
      }
      if (hold && o.shape.fx.length) src.heldFx = o.shape.fx;
      else delete src.heldFx;
      list[list.indexOf(o)] = src;
      out.push(src);
      this.touch(src.shape);
    }
    this.setSel(out);
    this.emit('doc');
  }

  /** Wrap objects whose source was being edited again with their waiting effects */
  reapplyHeldFx(this: Editor, objs: Obj[]) {
    const held = objs.filter((o) => o.heldFx?.length && fxSourceOk(o));
    if (!held.length) return;
    this.snapshot(t('Effekte wieder anwenden'));
    const out: Obj[] = [];
    for (const o of held) {
      const w = this.wrapFx(o, o.heldFx!);
      if (w) { out.push(w); void this.recomputeFx(w); }
    }
    this.setSel(out);
    this.emit('doc');
  }

  /** Apply live effects for good: effect objects become ordinary paths with their current result */
  applyFx(this: Editor, objs: Obj[]) {
    const fx = objs.filter(isFx);
    if (!fx.length) return;
    this.snapshot(t('Effekte anwenden'));
    for (const o of fx) {
      (o as Obj).shape = { kind: 'path', subs: structuredClone(o.shape.subs) };
      this.touch(o.shape);
    }
    this.emit('doc');
    this.emit('sel');
  }

  /**
   * After scaling: move the stretch out of the effect objects' own matrices into their sources, so effect lengths
   * (offset 2 mm, corner radius …) stay mm and don't scale with the object. Only rotation and position remain.
   * No snapshot: the caller (scale drag, size field) is already in an undo step.
   */
  bakeFxScale(this: Editor, objs: Obj[]) {
    for (const [leaf] of leaves(objs)) {
      if (!isFx(leaf)) continue;
      const split = splitStretch(leaf.m);
      if (!split) continue;
      const s = leaf.shape;
      leaf.m = split.rigid;
      s.src = { ...s.src, m: mul(split.stretch, s.src.m) };
      for (const e of s.fx) if (e.type === 'blend') e.end = mapSubs(e.end, split.stretch);
      s.subs = mapSubs(s.subs, split.stretch);
      this.touch(s);
      void this.recomputeFx(leaf);
    }
  }
}
