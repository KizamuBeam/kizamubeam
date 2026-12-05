// Tests für den Mehrlagenarbeit-Dialog (src/multilayerDialog.ts): npm run test:multilayer
import './core-fixtures-env';
import { strict as assert } from 'node:assert';

const gl = globalThis as Record<string, unknown>;
const mem = new Map<string, string>([['kizamubeam.lang', 'en']]);
gl.localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};

class MockElement {
  parentElement: MockElement | null = null;
  children: (MockElement | string)[] = [];
  attributes: Record<string, string> = {};
  listeners = new Map<string, ((e: unknown) => unknown)[]>();
  className = '';
  disabled = false;
  hidden = false;
  selected = false;
  open = false;
  private _value = '';
  onclick: ((e?: unknown) => unknown) | null = null;
  oninput: ((e?: unknown) => unknown) | null = null;
  onchange: ((e?: unknown) => unknown) | null = null;

  constructor(readonly tag: string) {}

  get value(): string {
    if (this.tag === 'select') {
      const opts = this.options;
      if (opts.some((o) => o.value === this._value)) return this._value;
      return opts[0]?.value ?? '';
    }
    return this._value;
  }

  set value(v: string) {
    this._value = String(v);
  }

  get options(): MockElement[] {
    const out: MockElement[] = [];
    const walk = (el: MockElement) => {
      for (const c of el.children) {
        if (typeof c === 'string') continue;
        if (c.tag === 'option') out.push(c);
        else walk(c);
      }
    };
    walk(this);
    return out;
  }

  get textContent(): string {
    return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }

  append(...nodes: (MockElement | string)[]) {
    for (const n of nodes) {
      if (typeof n !== 'string') {
        n.remove();
        n.parentElement = this;
      }
      this.children.push(n);
    }
    if (this.tag === 'select') {
      const opts = this.options;
      const sel = opts.find((o) => o.selected);
      if (sel) this._value = sel.value;
      else if (!opts.some((o) => o.value === this._value)) this._value = opts[0]?.value ?? '';
    }
  }

  replaceChildren(...nodes: (MockElement | string)[]) {
    for (const c of this.children) {
      if (typeof c !== 'string') c.parentElement = null;
    }
    this.children = [];
    this._value = '';
    this.append(...nodes);
  }

  remove() {
    if (!this.parentElement) return;
    const i = this.parentElement.children.indexOf(this);
    if (i >= 0) this.parentElement.children.splice(i, 1);
    this.parentElement = null;
  }

  setAttribute(k: string, v: string) {
    this.attributes[k] = v;
    if (k === 'value') this._value = v;
    if (k === 'disabled') this.disabled = true;
    if (k === 'selected') this.selected = true;
  }

  addEventListener(type: string, fn: (e: unknown) => unknown) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: Record<string, unknown> = {}) {
    const e = { target: this, currentTarget: this, ...event };
    if (type === 'click' && this.onclick) this.onclick(e);
    if (type === 'input' && this.oninput) this.oninput(e);
    if (type === 'change' && this.onchange) this.onchange(e);
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(e);
  }

  click() {
    if (this.disabled) return;
    this.dispatch('click');
  }

  showModal() {
    this.open = true;
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.dispatch('close');
  }

  findAll(pred: (el: MockElement) => boolean): MockElement[] {
    const out: MockElement[] = [];
    const walk = (el: MockElement) => {
      for (const c of el.children) {
        if (typeof c === 'string') continue;
        if (pred(c)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  findByClass(cls: string): MockElement[] {
    return this.findAll((el) => el.className.split(/\s+/).includes(cls));
  }
}

const body = new MockElement('body');
gl.document = {
  body,
  documentElement: { lang: 'en' },
  querySelectorAll: () => [], // unit-change listeners refresh live fields; none exist here
  createElement: (tag: string) => new MockElement(tag.toLowerCase()),
};

import type { Obj } from '../src/model';
const { loadDoc, IDENT } = await import('../src/model');
const { openMultiLayerDialog } = await import('../src/multilayerDialog');
const { setDisplayUnit } = await import('../src/units');

let failed = 0;
function test(name: string, fn: () => void) {
  body.replaceChildren();
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n${(e as Error).stack}`);
  }
}

const rect = (id: number, name: string, layer = 0, w = 50, h = 30): Obj => ({
  id, name, m: [...IDENT], layer, shape: { kind: 'rect', w, h, r: 0 },
});
const group = (id: number, name: string, children: Obj[], layer = 0): Obj => ({
  id, name, m: [...IDENT], layer, shape: { kind: 'group', children },
});
const openLine = (id: number): Obj => ({
  id, m: [...IDENT], layer: 0, shape: { kind: 'path', subs: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 20, y: 0 }] }] },
});

function makeEditor(doc: ReturnType<typeof loadDoc>, sel: Obj[]) {
  const snapshots: string[] = [];
  const emitted: string[] = [];
  const ed = {
    doc,
    sel,
    hint: '',
    layer: (i: number) => ({ name: `C0${i}`, mode: i === 0 ? 'line' : 'fill', output: true, show: true, material: undefined }),
    snapshot: (label: string) => snapshots.push(label),
    emit: (ev: string) => emitted.push(ev),
  };
  return { ed: ed as never, state: ed, snapshots, emitted };
}

function activeDialog(): MockElement {
  const dlgs = body.findByClass('multilayer-dialog');
  assert.equal(dlgs.length, 1, 'genau ein Mehrlagen-Dialog erwartet');
  return dlgs[0];
}

test('Edit mode: add an unassigned group back to an existing assembly and apply', () => {
  const a1 = rect(101, 'Base');
  const a2 = rect(102, 'Middle');
  const regrouped = group(103, 'Top Group', [rect(1031, 'Outline', 0, 80, 40)]);
  const line = openLine(104);
  const otherAsmObj = rect(105, 'Other Assembly');
  const fillObj = rect(106, 'Engrave Only', 1);

  const doc = loadDoc({
    version: 2, bed: { w: 300, h: 200 }, page: 0, layers: {},
    pages: [{ name: 'Page 1', objs: [a1, a2, regrouped, line, otherAsmObj, fillObj] }],
    multiLayerAssemblies: [
      { id: 'asm1', plates: [
        { object: 101, name: 'Base', thickness: 3, look: { id: 'birch' }, anchor: IDENT },
        { object: 102, name: 'Middle', thickness: 3, look: { id: 'birch' }, anchor: IDENT },
      ] },
      { id: 'asm2', plates: [
        { object: 105, name: 'Other Assembly', thickness: 3, look: { id: 'birch' }, anchor: IDENT },
      ] },
    ],
  });

  const { ed, snapshots, emitted } = makeEditor(doc, [a1]);
  openMultiLayerDialog(ed);
  const dlg = activeDialog();

  assert.equal(dlg.findByClass('multilayer-row').length, 2);
  const picker = dlg.findByClass('multilayer-picker')[0];
  const addBtn = dlg.findByClass('multilayer-add')[0].findAll((el) => el.tag === 'button')[0];
  assert.deepEqual(picker.options.map((o) => o.value), ['103']);
  assert.ok(picker.options[0].textContent.includes('Top Group'));
  assert.ok(picker.options[0].textContent.includes('80 × 40 mm'));
  assert.equal(picker.disabled, false);
  assert.equal(addBtn.disabled, false);

  addBtn.click();
  assert.equal(dlg.findByClass('multilayer-row').length, 3);
  assert.equal(picker.disabled, true);
  assert.equal(addBtn.disabled, true);

  const applyBtn = dlg.findByClass('primary')[0];
  applyBtn.click();

  assert.equal(snapshots.length, 1);
  assert.deepEqual(emitted, ['doc']);
  assert.deepEqual(doc.multiLayerAssemblies?.[0].plates.map((p) => p.object), [101, 102, 103]);
  assert.equal(body.findByClass('multilayer-dialog').length, 0, 'Dialog nach Übernehmen entfernt');
});

test('Edit mode: removing a plate makes it immediately re-addable and prevents removing the last plate', () => {
  const a1 = rect(101, 'Base');
  const a2 = rect(102, 'Top');
  const doc = loadDoc({
    version: 2, bed: { w: 300, h: 200 }, page: 0, layers: {},
    pages: [{ name: 'Page 1', objs: [a1, a2] }],
    multiLayerAssemblies: [
      { id: 'asm1', plates: [
        { object: 101, name: 'Base', thickness: 3, look: { id: 'birch' }, anchor: IDENT },
        { object: 102, name: 'Top', thickness: 3, look: { id: 'birch' }, anchor: IDENT },
      ] },
    ],
  });

  const { ed } = makeEditor(doc, [a1]);
  openMultiLayerDialog(ed);
  const dlg = activeDialog();
  const picker = dlg.findByClass('multilayer-picker')[0];
  const addBtn = dlg.findByClass('multilayer-add')[0].findAll((el) => el.tag === 'button')[0];

  assert.equal(picker.disabled, true);
  assert.equal(addBtn.disabled, true);

  const rowsBefore = dlg.findByClass('multilayer-row');
  const removeSecond = rowsBefore[1].findAll((el) => el.tag === 'button' && el.attributes['aria-label'] === 'Remove plate')[0];
  assert.equal(removeSecond.disabled, false);
  removeSecond.click();

  const rowsAfter = dlg.findByClass('multilayer-row');
  assert.equal(rowsAfter.length, 1);
  const removeLast = rowsAfter[0].findAll((el) => el.tag === 'button' && el.attributes['aria-label'] === 'Remove plate')[0];
  assert.equal(removeLast.disabled, true, 'letzte Platte darf nicht entfernt werden');

  // Removed plate 102 must now appear in the picker
  assert.equal(picker.disabled, false);
  assert.equal(addBtn.disabled, false);
  assert.deepEqual(picker.options.map((o) => o.value), ['102']);

  addBtn.click();
  assert.equal(dlg.findByClass('multilayer-row').length, 2);
  assert.equal(picker.disabled, true);
});

test('Mixed selection: selecting an existing member plus an unassigned shape pre-selects the unassigned shape in the picker', () => {
  const a1 = rect(101, 'Base');
  const free1 = rect(102, 'Earlier Free');
  const free2 = rect(103, 'Selected Free');
  const doc = loadDoc({
    version: 2, bed: { w: 300, h: 200 }, page: 0, layers: {},
    pages: [{ name: 'Page 1', objs: [a1, free1, free2] }],
    multiLayerAssemblies: [
      { id: 'asm1', plates: [{ object: 101, name: 'Base', thickness: 3, look: { id: 'birch' }, anchor: IDENT }] },
    ],
  });

  // Note: free2 is selected first, a1 second — dialog should still find asm1 and pre-select 103
  const { ed } = makeEditor(doc, [free2, a1]);
  openMultiLayerDialog(ed);
  const dlg = activeDialog();
  const picker = dlg.findByClass('multilayer-picker')[0];

  assert.deepEqual(picker.options.map((o) => o.value), ['102', '103']);
  assert.equal(picker.value, '103');
});

test('Selection spanning two different assemblies refuses to open and sets hint', () => {
  const a1 = rect(101, 'Asm1');
  const b1 = rect(201, 'Asm2');
  const doc = loadDoc({
    version: 2, bed: { w: 300, h: 200 }, page: 0, layers: {},
    pages: [{ name: 'Page 1', objs: [a1, b1] }],
    multiLayerAssemblies: [
      { id: 'asm1', plates: [{ object: 101, name: 'Asm1', thickness: 3, look: { id: 'birch' }, anchor: IDENT }] },
      { id: 'asm2', plates: [{ object: 201, name: 'Asm2', thickness: 3, look: { id: 'birch' }, anchor: IDENT }] },
    ],
  });

  const { ed, state, emitted } = makeEditor(doc, [a1, b1]);
  openMultiLayerDialog(ed);

  assert.equal(body.findByClass('multilayer-dialog').length, 0);
  assert.ok(state.hint.length > 0);
  assert.deepEqual(emitted, ['tool']);
});

test('Create mode: can add another eligible object from a second page before creating', () => {
  const p1 = rect(101, 'Bottom');
  const p2 = rect(202, 'Top');
  const doc = loadDoc({
    version: 2, bed: { w: 300, h: 200 }, page: 0, layers: {},
    pages: [
      { name: 'Sheet A', objs: [p1] },
      { name: 'Sheet B', objs: [p2] },
    ],
  });

  const { ed, snapshots, emitted } = makeEditor(doc, [p1]);
  openMultiLayerDialog(ed);
  const dlg = activeDialog();
  const picker = dlg.findByClass('multilayer-picker')[0];
  const addBtn = dlg.findByClass('multilayer-add')[0].findAll((el) => el.tag === 'button')[0];

  assert.deepEqual(picker.options.map((o) => o.value), ['202']);
  const groups = picker.findAll((el) => el.tag === 'optgroup');
  assert.deepEqual(groups.map((g) => g.attributes.label), ['Sheet B'], 'Seitenname bei mehreren Seiten als Gruppe anzeigen');

  addBtn.click();
  dlg.findByClass('primary')[0].click();

  assert.equal(snapshots.length, 1);
  assert.deepEqual(emitted, ['doc']);
  assert.equal(doc.multiLayerAssemblies?.length, 1);
  assert.deepEqual(doc.multiLayerAssemblies?.[0].plates.map((p) => p.object), [101, 202]);
});

test('Picker groups candidates by page with the current page first', () => {
  const p1 = rect(101, 'Bottom');
  const a = rect(201, 'On A');
  const b = rect(301, 'On B');
  const c = rect(302, 'Also on B');
  const doc = loadDoc({
    version: 2, bed: { w: 300, h: 200 }, page: 1, layers: {},
    pages: [
      { name: 'Sheet A', objs: [a] },
      { name: 'Sheet B', objs: [p1, b, c] },
    ],
  });
  const { ed } = makeEditor(doc, [p1]);
  openMultiLayerDialog(ed);
  const picker = activeDialog().findByClass('multilayer-picker')[0];
  assert.deepEqual(picker.findAll((el) => el.tag === 'optgroup').map((g) => g.attributes.label), ['Sheet B', 'Sheet A']);
  assert.deepEqual(picker.options.map((o) => o.value), ['301', '302', '201']);
  assert.ok(!picker.options[0].textContent.includes('Sheet B'), 'Seitenname steht in der Gruppe, nicht im Eintrag');
});

test('Picker shows sizes in the display unit', () => {
  const p1 = rect(101, 'Bottom');
  const big = group(102, 'Wide', [rect(1021, 'Outline', 0, 50.8, 25.4)]);
  const doc = loadDoc({ version: 2, bed: { w: 300, h: 200 }, page: 0, layers: {}, pages: [{ name: 'Page 1', objs: [p1, big] }] });
  setDisplayUnit('in');
  try {
    const { ed } = makeEditor(doc, [p1]);
    openMultiLayerDialog(ed);
    const picker = activeDialog().findByClass('multilayer-picker')[0];
    assert.ok(picker.options[0].textContent.includes('2.00 × 1.00 in'), picker.options[0].textContent);
  } finally {
    setDisplayUnit('mm');
  }
});

if (failed) {
  console.log(`\n${failed} Test(s) fehlgeschlagen`);
  process.exit(1);
}
console.log('\nAlle Mehrlagen-Dialog-Tests bestanden');
