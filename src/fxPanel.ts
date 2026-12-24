// Fenster „Effekte“: Live-Effekte der Auswahl hinzufügen, live einstellen, ein- und ausschalten, umsortieren
// und löschen; dazu Anwenden (zu Pfad), Quelle bearbeiten und Effekte entfernen. Geometrie in src/liveEffects.ts,
// Editor-Teil in src/editor/fx.ts.
import type { Editor } from './editor';
import { h } from './dom';
import { t } from './i18n';
import { dockWindow, isShown, onWindowShow, setBadge, showWindow } from './dock';
import { LiveEffect, LiveEffectType, Obj } from './model';
import { envelopeEffect, FX_ADDABLE, FX_LIMITS, fxLabel } from './liveEffects';
import { isFx } from './editor/fx';
import { WARP_LABELS } from './warpDialog';
import { fromUnit, toUnit, withUnit } from './units';

const JOIN_LABELS = (): [string, string][] => [['round', t('Rund')], ['miter', t('Spitz')], ['square', t('Eckig')]];
const CORNER_LABELS = (): [string, string][] => [['round', t('Runden')], ['inverse', t('Nach innen runden')], ['chamfer', t('Fasen')]];

export function buildFxPanel(ed: Editor) {
  const body = dockWindow('fx', t('Effekte'), { near: 'objects' });
  ed.onFxEdit = () => showWindow('fx');

  /** First change while a field has focus makes the undo step, later ones join it */
  let pending = true;
  const edit = (o: Obj, change: (list: LiveEffect[]) => void) => {
    ed.editLiveEffects(o, t('Live-Effekte ändern'), change, pending);
    pending = false;
  };
  const done = () => (pending = true);
  /** An envelope handle is being dragged: the window isn't rebuilt meanwhile */
  let envDragging = false;

  /** Number field; len: a length in mm, shown and typed in the display unit */
  const numIn = (o: Obj, i: number, label: string, value: number, set: (e: LiveEffect, v: number) => void, opt: { min?: number; max?: number; step?: number; int?: boolean; title?: string; len?: boolean } = {}) => {
    const shown = opt.len ? toUnit(value) : value;
    const inp = h('input', { type: 'number', value: String(Math.round(shown * 1000) / 1000), step: String(opt.step ?? 0.1), title: opt.title });
    if (opt.len) label = withUnit(label);
    inp.addEventListener('input', () => {
      let v = parseFloat(inp.value);
      if (!Number.isFinite(v)) return;
      if (opt.len) v = fromUnit(v);
      if (opt.min !== undefined) v = Math.max(opt.min, v);
      if (opt.max !== undefined) v = Math.min(opt.max, v);
      if (opt.int) v = Math.round(v);
      edit(o, (list) => set(list[i], v));
    });
    inp.addEventListener('change', done);
    inp.addEventListener('blur', done);
    return h('label', { class: 'fx-field', title: opt.title }, h('span', {}, label), inp);
  };
  const pick = (o: Obj, i: number, label: string, value: string, items: [string, string][], set: (e: LiveEffect, v: string) => void) => {
    const sel = h('select', {}, ...items.map(([k, n]) => h('option', { value: k, selected: k === value }, n)));
    sel.addEventListener('change', () => { edit(o, (list) => set(list[i], sel.value)); done(); });
    return h('label', { class: 'fx-field' }, h('span', {}, label), sel);
  };
  const check = (o: Obj, i: number, label: string, value: boolean, set: (e: LiveEffect, v: boolean) => void, title?: string) => {
    const box = h('input', { type: 'checkbox', checked: value });
    box.addEventListener('change', () => { edit(o, (list) => set(list[i], box.checked)); done(); });
    return h('label', { class: 'fx-field fx-check', title }, box, h('span', {}, label));
  };

  /** Envelope handles in a small square: drag a point to bend that part of the outline */
  const envelopeEditor = (o: Obj, i: number, e: LiveEffect & { type: 'envelope' }) => {
    const S = 120, P = 50;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${S + 2 * P} ${S + 2 * P}`);
    svg.setAttribute('class', 'fx-env');
    const pos = (k: number) => {
      const c = k % (e.cols + 1), r = Math.floor(k / (e.cols + 1));
      const m = e.moves[k] ?? [0, 0];
      return { x: P + (c / e.cols + m[0]) * S, y: P + (r / e.rows + m[1]) * S };
    };
    const draw = () => {
      svg.replaceChildren();
      const base = document.createElementNS(NS, 'rect');
      for (const [k, v] of Object.entries({ x: P, y: P, width: S, height: S, class: 'fx-env-box' })) base.setAttribute(k, String(v));
      svg.append(base);
      const line = (a: number, b: number) => {
        const p = pos(a), q = pos(b), l = document.createElementNS(NS, 'line');
        for (const [k, v] of Object.entries({ x1: p.x, y1: p.y, x2: q.x, y2: q.y, class: 'fx-env-line' })) l.setAttribute(k, String(v));
        svg.append(l);
      };
      for (let r = 0; r <= e.rows; r++) for (let c = 0; c <= e.cols; c++) {
        const k = r * (e.cols + 1) + c;
        if (c < e.cols) line(k, k + 1);
        if (r < e.rows) line(k, k + e.cols + 1);
      }
      e.moves.forEach((_, k) => {
        const p = pos(k), dot = document.createElementNS(NS, 'circle');
        for (const [a, v] of Object.entries({ cx: p.x, cy: p.y, r: 5, class: 'fx-env-pt' })) dot.setAttribute(a, String(v));
        dot.dataset.k = String(k);
        svg.append(dot);
      });
    };
    let drag: { k: number; id: number } | null = null;
    const toUnit = (ev: PointerEvent) => {
      const r = svg.getBoundingClientRect(), f = (S + 2 * P) / r.width;
      return { x: ((ev.clientX - r.left) * f - P) / S, y: ((ev.clientY - r.top) * f - P) / S };
    };
    svg.addEventListener('pointerdown', (ev) => {
      const k = Number((ev.target as SVGElement).dataset?.k);
      if (!Number.isInteger(k)) return;
      drag = { k, id: ev.pointerId };
      envDragging = true;
      svg.setPointerCapture(ev.pointerId);
      ev.preventDefault();
    });
    svg.addEventListener('pointermove', (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      const u = toUnit(ev), k = drag.k;
      const c = k % (e.cols + 1), r = Math.floor(k / (e.cols + 1));
      const mv: [number, number] = [Math.max(-1, Math.min(1, u.x - c / e.cols)), Math.max(-1, Math.min(1, u.y - r / e.rows))];
      e.moves[k] = mv;
      draw();
      edit(o, (list) => { const x = list[i]; if (x.type === 'envelope') x.moves[k] = [...mv]; });
    });
    const up = (ev: PointerEvent) => { if (drag && ev.pointerId === drag.id) { drag = null; envDragging = false; done(); } };
    svg.addEventListener('pointerup', up);
    svg.addEventListener('pointercancel', up);
    draw();
    return svg;
  };

  const fields = (o: Obj, i: number, e: LiveEffect): (Node | string)[] => {
    const L = FX_LIMITS;
    switch (e.type) {
      case 'offset': return [
        numIn(o, i, t('Abstand (mm)'), e.d, (x, v) => x.type === 'offset' && (x.d = v), { len: true, min: -L.dist, max: L.dist, title: t('Positiv nach außen, negativ nach innen') }),
        pick(o, i, t('Ecken'), e.join, JOIN_LABELS(), (x, v) => x.type === 'offset' && (x.join = v as typeof x.join)),
      ];
      case 'corners': return [
        numIn(o, i, t('Radius (mm)'), e.r, (x, v) => x.type === 'corners' && (x.r = v), { len: true, min: 0, max: L.radius }),
        pick(o, i, t('Art'), e.mode, CORNER_LABELS(), (x, v) => x.type === 'corners' && (x.mode = v as typeof x.mode)),
      ];
      case 'warp': return [
        pick(o, i, t('Art'), e.kind, WARP_LABELS, (x, v) => x.type === 'warp' && (x.kind = v as typeof x.kind)),
        numIn(o, i, t('Stärke (%)'), e.amount, (x, v) => x.type === 'warp' && (x.amount = v), { min: -100, max: 100, step: 5 }),
        check(o, i, t('Senkrecht'), e.vertical, (x, v) => x.type === 'warp' && (x.vertical = v)),
      ];
      case 'simplify': return [numIn(o, i, t('Toleranz (mm)'), e.tol, (x, v) => x.type === 'simplify' && (x.tol = v), { len: true, min: 0.001, max: L.tol, step: 0.05, title: t('Punkte, die höchstens so weit von einer Geraden liegen, fallen weg') })];
      case 'smooth': return [
        numIn(o, i, t('Toleranz (mm)'), e.tol, (x, v) => x.type === 'smooth' && (x.tol = v), { len: true, min: 0.001, max: L.tol, step: 0.05, title: t('Größte Abweichung der Kurven vom Umriss') }),
        check(o, i, t('Ecken behalten'), e.corners, (x, v) => x.type === 'smooth' && (x.corners = v)),
      ];
      case 'radial': return [
        numIn(o, i, t('Kopien'), e.copies, (x, v) => x.type === 'radial' && (x.copies = v), { min: 2, max: L.copies, step: 1, int: true }),
        numIn(o, i, t('Radius (mm)'), e.radius, (x, v) => x.type === 'radial' && (x.radius = v), { len: true, min: -L.radius * 10, max: L.radius * 10, step: 1, title: t('Abstand des Mittelpunkts unter der Mitte der Form') }),
        check(o, i, t('Verschweißen'), e.weld, (x, v) => x.type === 'radial' && (x.weld = v), t('Überlappende Kopien zu einem Umriss vereinen')),
      ];
      case 'envelope': return [
        numIn(o, i, t('Spalten'), e.cols, (x, v) => { if (x.type === 'envelope' && x.cols !== v) Object.assign(x, envelopeEffect(v, x.rows)); }, { min: 1, max: L.grid, step: 1, int: true }),
        numIn(o, i, t('Zeilen'), e.rows, (x, v) => { if (x.type === 'envelope' && x.rows !== v) Object.assign(x, envelopeEffect(x.cols, v)); }, { min: 1, max: L.grid, step: 1, int: true }),
        h('div', { class: 'fx-env-wrap' },
          envelopeEditor(o, i, e),
          h('button', { class: 'small', onclick: () => { edit(o, (list) => { const x = list[i]; if (x.type === 'envelope') Object.assign(x, envelopeEffect(x.cols, x.rows)); }); done(); lastKey = ''; render(); } }, t('Zurücksetzen'))),
      ];
      case 'blend': return [numIn(o, i, t('Zwischenschritte'), e.steps, (x, v) => x.type === 'blend' && (x.steps = v), { min: 1, max: L.steps, step: 1, int: true })];
      default: return [h('span', { class: 'note' }, t('Unbekannter Effekt aus einer neueren Version.'))];
    }
  };

  const addRow = (blendOk: boolean) => {
    const types: LiveEffectType[] = [...FX_ADDABLE, ...(blendOk ? ['blend' as const] : [])];
    const sel = h('select', { title: t('Effekt wählen') }, ...types.map((k) => h('option', { value: k }, fxLabel(k))));
    const add = h('button', {
      class: 'small',
      onclick: () => {
        const err = ed.addLiveEffect(sel.value as LiveEffectType);
        if (err) { ed.hint = err; ed.emit('tool'); }
      },
    }, t('Hinzufügen'));
    return h('div', { class: 'fx-add' }, sel, add);
  };

  const effectRow = (o: Obj & { shape: { kind: 'fx' } }, e: LiveEffect, i: number, n: number) => {
    const on = h('input', { type: 'checkbox', checked: !e.off, title: t('Effekt ein- oder ausschalten') });
    on.addEventListener('change', () => { edit(o, (list) => { if (on.checked) delete list[i].off; else list[i].off = true; }); done(); });
    const move = (to: number) => { edit(o, (list) => list.splice(to, 0, ...list.splice(i, 1))); done(); };
    const known = (FX_ADDABLE as string[]).includes(e.type) || e.type === 'blend';
    return h('div', { class: `fx-row${e.off ? ' off' : ''}` },
      h('div', { class: 'fx-head' },
        on,
        h('span', { class: 'fx-name' }, known ? fxLabel(e.type) : String(e.type)),
        h('button', { class: 'ib', icon: 'up', title: t('Nach oben (früher anwenden)'), disabled: i === 0, onclick: () => move(i - 1) }),
        h('button', { class: 'ib', icon: 'down', title: t('Nach unten (später anwenden)'), disabled: i === n - 1, onclick: () => move(i + 1) }),
        h('button', { class: 'ib', icon: 'delete', title: t('Effekt löschen'), onclick: () => { edit(o, (list) => list.splice(i, 1)); done(); } })),
      h('div', { class: 'fx-fields' }, ...fields(o, i, e)));
  };

  let lastKey = '';
  const render = () => {
    const sel = ed.sel;
    const fx = sel.filter(isFx);
    setBadge('fx', fx.length === 1 && sel.length === 1 ? String(fx[0].shape.fx.length) : '');
    if (!isShown('fx')) return;
    // Rebuild only when the selection or the effect list changed, so a field keeps its focus while typing
    const key = sel.map((o) => `${o.id}:${o.shape.kind}:${isFx(o) ? o.shape.fx.length + '/' + o.shape.fx.map((e) => `${e.type}${e.off ? '-' : ''}${e.type === 'envelope' ? e.cols + 'x' + e.rows : ''}`).join(',') : o.heldFx?.length ?? 0}`).join('|');
    if (key === lastKey && body.contains(document.activeElement)) return;
    if (key === lastKey && envDragging) return;
    lastKey = key;
    const els: (Node | string)[] = [];
    if (!sel.length) els.push(h('p', { class: 'note' }, t('Ein Objekt auswählen, um ihm Effekte zu geben. Die Effekte verändern das Objekt nicht und lassen sich jederzeit ändern, umsortieren oder entfernen.')));
    else if (sel.length === 1 && fx.length === 1) {
      const o = fx[0];
      const list = o.shape.fx;
      if (!list.length) els.push(h('p', { class: 'note' }, t('Noch keine Effekte.')));
      list.forEach((e, i) => els.push(effectRow(o, e, i, list.length)));
      els.push(addRow(false),
        h('div', { class: 'fx-actions' },
          h('button', { class: 'small', title: t('Effekte endgültig anwenden: wird zu einem gewöhnlichen Pfad'), onclick: () => ed.applyFx([o]) }, t('Anwenden')),
          h('button', { class: 'small', title: t('Quelle wieder frei bearbeiten; die Effekte warten und lassen sich danach wieder anwenden'), onclick: () => ed.releaseFx([o], true) }, t('Quelle bearbeiten')),
          h('button', { class: 'small', title: t('Effekte löschen, das ursprüngliche Objekt kommt zurück'), onclick: () => ed.releaseFx([o], false) }, t('Effekte entfernen'))));
    } else {
      const held = sel.filter((o) => o.heldFx?.length);
      if (held.length) els.push(h('div', { class: 'fx-held' },
        h('p', { class: 'note' }, t('Die Quelle wird bearbeitet, ihre Effekte warten.')),
        h('button', { class: 'small', onclick: () => ed.reapplyHeldFx(held) }, t('Effekte wieder anwenden'))));
      if (fx.length > 1) els.push(h('p', { class: 'note' }, t('Mehrere Effekt-Objekte gewählt: Ein neuer Effekt kommt bei jedem ans Ende.')));
      els.push(addRow(sel.length === 2));
      if (fx.length) els.push(h('div', { class: 'fx-actions' },
        h('button', { class: 'small', onclick: () => ed.applyFx(fx) }, t('Anwenden')),
        h('button', { class: 'small', onclick: () => ed.releaseFx(fx, false) }, t('Effekte entfernen'))));
    }
    body.replaceChildren(...els);
  };
  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; render(); });
  };
  ed.on((what) => (what === 'sel' || what === 'doc') && schedule());
  onWindowShow('fx', () => { lastKey = ''; render(); });
  schedule();
}
