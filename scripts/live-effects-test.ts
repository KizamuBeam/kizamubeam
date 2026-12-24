// Tests for live effects (geometry in src/liveEffects.ts, editor part in src/editor/fx.ts). Run: npm run test:live-effects
import './core-fixtures-env';
import assert from 'node:assert/strict';
import { Editor } from '../src/editor';
import { History } from '../src/history';
import { defaultImageLayer, defaultLayer, loadDoc, LiveEffect, newDoc, Obj, SubPath } from '../src/model';
import { applyLiveEffect, applyLiveEffects, cleanFxShape, cleanLiveEffects, defaultLiveEffect, envelopeEffect, envelopeFn, splitStretch } from '../src/liveEffects';
import { subsBox } from '../src/warp';
import { isFx } from '../src/editor/fx';
import { buildJob, newDevice } from '../src/gcode';
import { mul, scale } from '../src/mat';

class MockPath2D {
  moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} rect() {} addPath() {}
}
class MockDOMMatrix { constructor(public m: number[] = []) {} }
const g = globalThis as Record<string, unknown>;
g.Path2D ??= MockPath2D;
g.DOMMatrix ??= MockDOMMatrix;

let failed = 0, count = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    count++;
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n${(e as Error).stack}`);
  }
}
const near = (a: number, b: number, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg}${a} ≠ ${b}`);
const square = (x: number, y: number, s: number): SubPath => ({ closed: true, nodes: [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }] });
const box = (subs: SubPath[]) => subsBox(subs)!;

// ---------- geometry ----------

await test('Offset grows a 20 mm square by 2 mm on every side', () => {
  const b = box(applyLiveEffect([square(0, 0, 20)], { type: 'offset', d: 2, join: 'miter' }));
  near(b.x, -2, 0.02); near(b.y, -2, 0.02); near(b.w, 24, 0.03); near(b.h, 24, 0.03);
});

await test('Too big an inward offset passes the outline through', () => {
  const src = [square(0, 0, 10)];
  assert.deepEqual(applyLiveEffect(src, { type: 'offset', d: -6, join: 'round' }), src);
});

await test('Corners round all four corners of a square', () => {
  const out = applyLiveEffect([square(0, 0, 20)], { type: 'corners', r: 3, mode: 'round' });
  assert.equal(out.length, 1);
  assert.equal(out[0].nodes.length, 8);
  assert.ok(out[0].nodes.some((n) => n.cin || n.cout), 'arcs are curves');
  const b = box(out);
  near(b.w, 20, 1e-6);
});

await test('Warp arc bends a long rectangle, keeps width order of magnitude', () => {
  const src: SubPath[] = [{ closed: true, nodes: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 10 }, { x: 0, y: 10 }] }];
  const out = applyLiveEffect(src, { type: 'warp', kind: 'arc', amount: 50, vertical: false });
  const b = box(out);
  assert.ok(b.h > 20, `bent: height ${b.h}`);
  assert.ok(b.w < 100 && b.w > 50, `width ${b.w}`);
});

await test('Simplify removes points on a straight line', () => {
  const src: SubPath[] = [{ closed: false, nodes: Array.from({ length: 11 }, (_, i) => ({ x: i * 10, y: i % 2 ? 0.01 : 0 })) }];
  const out = applyLiveEffect(src, { type: 'simplify', tol: 0.1 });
  assert.equal(out[0].nodes.length, 2);
  near(out[0].nodes[1].x, 100);
});

await test('Smooth turns a polygonal circle into a few curves', () => {
  const pts = Array.from({ length: 72 }, (_, i) => ({ x: 20 * Math.cos((i * Math.PI) / 36), y: 20 * Math.sin((i * Math.PI) / 36) }));
  const out = applyLiveEffect([{ closed: true, nodes: pts }], { type: 'smooth', tol: 0.1, corners: true });
  assert.ok(out[0].nodes.length < 20, `nodes ${out[0].nodes.length}`);
  assert.ok(out[0].nodes.some((n) => n.cout));
  near(box(out).w, 40, 0.2);
});

await test('Radial repeat: 6 copies round a centre 20 mm below, welded into one outline when overlapping', () => {
  const src = [square(-5, -5, 10)];
  const loose = applyLiveEffect(src, { type: 'radial', copies: 6, radius: 20, weld: false });
  assert.equal(loose.length, 6);
  const b = box(loose);
  // centre at (0, 20): copies reach about 20 + 5√2 from it
  near(b.x + b.w / 2, 0, 0.5); near(b.y + b.h / 2, 20, 0.5);
  const ring = applyLiveEffect([square(-8, -8, 16)], { type: 'radial', copies: 12, radius: 20, weld: true });
  assert.equal(ring.filter((s) => s.closed).length, 2, 'welded ring: outer and inner outline');
});

await test('Envelope: moving the top middle handle up raises the middle of the top edge', () => {
  const e = envelopeEffect(2, 1);
  e.moves[1] = [0, -0.5];
  const f = envelopeFn(e, { x: 0, y: 0, w: 100, h: 20 });
  near(f({ x: 50, y: 0 }).y, -10);
  near(f({ x: 0, y: 0 }).y, 0);
  near(f({ x: 50, y: 20 }).y, 20);
  const out = applyLiveEffect([{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }, { closed: false, nodes: [{ x: 0, y: 20 }, { x: 100, y: 20 }] }], e);
  assert.ok(box(out).y < -9, `top raised: ${box(out).y}`);
  assert.deepEqual(applyLiveEffect([square(0, 0, 5)], envelopeEffect(2, 2)), [square(0, 0, 5)], 'untouched envelope passes through');
});

await test('Blend: steps in-between outlines from a small to a big square, both ends kept', () => {
  const out = applyLiveEffect([square(0, 0, 10)], { type: 'blend', steps: 3, end: [square(100, 0, 30)] });
  assert.equal(out.length, 5);
  const mid = box([out[2]]);
  near(mid.x, 50, 0.6); near(mid.w, 20, 0.6);
  assert.deepEqual(out[0], square(0, 0, 10));
  assert.deepEqual(out[4], square(100, 0, 30));
});

await test('Effects apply in order, switched-off ones are skipped', () => {
  const list: LiveEffect[] = [{ type: 'offset', d: 5, join: 'miter' }, { type: 'radial', copies: 4, radius: 50, weld: false, off: true }];
  const out = applyLiveEffects([square(0, 0, 10)], list);
  assert.equal(out.length, 1);
  near(box(out).w, 20, 0.05);
  list[1].off = false;
  assert.equal(applyLiveEffects([square(0, 0, 10)], list).length, 4);
});

await test('Stored effects are cleaned: values in range, unknown types kept', () => {
  const out = cleanLiveEffects([{ type: 'radial', copies: 1e9, radius: 'x', weld: 1 }, { type: 'future', a: 1 }, null, { type: 'envelope', cols: 3, rows: 1, moves: [[0.1, 0.2]] }]);
  assert.deepEqual(out[0], { type: 'radial', copies: 360, radius: 20, weld: false });
  assert.deepEqual(out[1], { type: 'future', a: 1 });
  assert.equal(out[2].type, 'envelope');
  if (out[2].type === 'envelope') { assert.equal(out[2].moves.length, 8); assert.deepEqual(out[2].moves[0], [0.1, 0.2]); }
  assert.deepEqual(applyLiveEffect([square(0, 0, 1)], out[1]), [square(0, 0, 1)], 'unknown effect passes through');
});

await test('A broken effect object from a file becomes a path with its stored result', () => {
  const o = { id: 1, m: [1, 0, 0, 1, 0, 0], layer: 0, shape: { kind: 'fx', subs: [square(0, 0, 3)], fx: [] } } as unknown as Obj;
  cleanFxShape(o);
  assert.equal(o.shape.kind, 'path');
});

await test('Stretch split: rotation stays, scale moves out', () => {
  const r = Math.PI / 6, R = [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 5, 7] as [number, number, number, number, number, number];
  const m = mul(R, scale(2, 3));
  const sp = splitStretch(m)!;
  const back = mul(sp.rigid, sp.stretch);
  m.forEach((v, i) => near(back[i], v, 1e-9));
  near(sp.rigid[0] * sp.rigid[3] - sp.rigid[1] * sp.rigid[2], 1, 1e-9);
  assert.equal(splitStretch(R), null);
});

// ---------- editor ----------

function editor() {
  const ed = Object.create(Editor.prototype) as Editor;
  Object.assign(ed, {
    doc: newDoc(), currentLayer: 0, sel: [], tool: 'select', draft: null, drag: null, hint: '',
    nodeSets: new Map(), segmentSets: new Map(), handleSets: new Map(), nodeSel: new Set(), history: new History(), batching: false,
    isolation: null, pivot: null, rotateMode: false, shownVt: new WeakMap(),
  });
  ed.doc.layers[0] = defaultLayer(0);
  ed.emit = () => {};
  ed.redraw = () => {};
  return ed;
}
const rect = (id: number, x: number, y: number, w: number, h: number): Obj => ({ id, m: [1, 0, 0, 1, x, y], layer: 0, shape: { kind: 'rect', w, h, r: 0 } });

await test('Adding an effect wraps the object, keeps its id and source, and fills the result', () => {
  const ed = editor();
  const r = rect(7, 10, 10, 20, 20);
  ed.doc.objs.push(r);
  ed.setSel([r]);
  assert.equal(ed.addLiveEffect('offset'), null);
  const o = ed.doc.objs[0];
  assert.ok(isFx(o));
  assert.equal(o.id, 7);
  assert.equal(o.shape.src.shape.kind, 'rect');
  const b = box(o.shape.subs);
  near(b.x, 9, 0.02); near(b.w, 22, 0.05);
  assert.equal(ed.history.rows().at(-1)?.label, 'Live-Effekt hinzufügen');
});

await test('Changing, reordering and removing effects recomputes; undo restores', () => {
  const ed = editor();
  const r = rect(1, 0, 0, 10, 10);
  ed.doc.objs.push(r);
  ed.setSel([r]);
  ed.addLiveEffect('offset');
  const o = ed.doc.objs[0] as Obj & { shape: { kind: 'fx' } };
  ed.editLiveEffects(o, 'Live-Effekte ändern', (list) => { if (list[0].type === 'offset') list[0].d = 5; });
  near(box(o.shape.subs).w, 20, 0.05);
  ed.addLiveEffect('radial');
  assert.equal(o.shape.subs.length, 8 /* weld off: 8 copies */);
  ed.editLiveEffects(o, 'x', (list) => list.splice(0, 0, ...list.splice(1, 1)));
  assert.equal(o.shape.fx[0].type, 'radial');
  ed.doUndo();
  const back = ed.doc.objs[0];
  assert.ok(isFx(back));
  assert.equal(back.shape.fx[0].type, 'offset');
});

await test('Apply makes a path; release brings the source back with the same id and place', () => {
  const ed = editor();
  ed.doc.objs.push(rect(3, 50, 40, 10, 5));
  ed.setSel([ed.doc.objs[0]]);
  ed.addLiveEffect('corners');
  ed.releaseFx([ed.doc.objs[0]], false);
  const src = ed.doc.objs[0];
  assert.equal(src.shape.kind, 'rect');
  assert.equal(src.id, 3);
  assert.deepEqual(src.m, [1, 0, 0, 1, 50, 40]);
  assert.equal(src.heldFx, undefined);
  ed.setSel([src]);
  ed.addLiveEffect('corners');
  ed.applyFx([ed.doc.objs[0]]);
  assert.equal(ed.doc.objs[0].shape.kind, 'path');
});

await test('Edit source holds the effects; reapply wraps the changed source again', () => {
  const ed = editor();
  ed.doc.objs.push(rect(4, 0, 0, 10, 10));
  ed.setSel([ed.doc.objs[0]]);
  ed.addLiveEffect('offset');
  ed.releaseFx([ed.doc.objs[0]], true);
  const src = ed.doc.objs[0];
  assert.equal(src.heldFx?.length, 1);
  if (src.shape.kind === 'rect') src.shape.w = 30;
  ed.reapplyHeldFx([src]);
  const o = ed.doc.objs[0];
  assert.ok(isFx(o));
  near(box(o.shape.subs).w, 32, 0.05);
  assert.equal(o.shape.src.heldFx, undefined);
});

await test('Scaling an effect object keeps the offset distance in mm', () => {
  const ed = editor();
  ed.doc.objs.push(rect(5, 0, 0, 10, 10));
  ed.setSel([ed.doc.objs[0]]);
  ed.addLiveEffect('offset'); // 1 mm
  const o = ed.doc.objs[0] as Obj & { shape: { kind: 'fx' } };
  o.m = mul(scale(3, 3), o.m);
  ed.bakeFxScale([o]);
  assert.deepEqual(o.m.slice(0, 4), [1, 0, 0, 1]);
  const b = box(o.shape.subs);
  near(b.w, 32, 0.05, 'source 30 mm + 2 × 1 mm: ');
});

await test('Blend takes two objects: the second becomes the end and leaves the page', () => {
  const ed = editor();
  ed.doc.objs.push(rect(1, 0, 0, 10, 10), rect(2, 100, 0, 30, 30));
  ed.setSel([...ed.doc.objs]);
  assert.equal(ed.addLiveEffect('blend'), null);
  assert.equal(ed.doc.objs.length, 1);
  const o = ed.doc.objs[0];
  assert.ok(isFx(o));
  assert.equal(o.shape.subs.length, 7);
  near(box(o.shape.subs).w, 130, 0.05);
});

await test('Effect objects are lasered with their result', async () => {
  const fx: Obj = { id: 1, m: [1, 0, 0, 1, 0, 0], layer: 0, shape: { kind: 'fx', src: rect(9, 0, 0, 10, 10), fx: [defaultLiveEffect('offset')], subs: [square(100, 100, 20)] } };
  const doc = loadDoc({ bed: { w: 400, h: 400 }, objs: [fx], layers: {} });
  const device = { ...newDevice({ fw: 'fluidnc' }), startFrom: 'absolute' as const, returnHome: false };
  const job = await buildJob({ doc, layer: (i: number) => ({ ...defaultLayer(i), mode: 'line' as const }), imgLayer: () => defaultImageLayer(), device });
  const b = job.bounds as unknown as { x0: number; x1: number; y0: number; y1: number };
  near(b.x1 - b.x0, 20, 0.01);
  near(b.y1 - b.y0, 20, 0.01);
});

await test('MCP live_effects: add with settings, change, move, release', async () => {
  const { EDIT_TOOLS } = await import('../src/agentedit');
  const tool = EDIT_TOOLS.find((x) => x.name === 'live_effects')!;
  const ed = editor();
  ed.doc.objs.push(rect(11, 0, 0, 10, 10));
  await tool.run(ed, { ids: [11], op: 'add', type: 'offset', effect: { d: 3, join: 'miter' } });
  const o = ed.doc.objs[0];
  assert.ok(isFx(o));
  near(box(o.shape.subs).w, 16, 0.05);
  await tool.run(ed, { ids: [11], op: 'add', type: 'radial', effect: { copies: 3 } });
  assert.equal(o.shape.subs.length, 3);
  await tool.run(ed, { ids: [11], op: 'set', index: 1, effect: { off: true } });
  assert.equal(o.shape.subs.length, 1);
  await tool.run(ed, { ids: [11], op: 'move', index: 1, to: 0 });
  assert.equal(o.shape.fx[0].type, 'radial');
  await tool.run(ed, { ids: [11], op: 'release' });
  assert.equal(ed.doc.objs[0].shape.kind, 'rect');
});

console.log(`\n${count} passed, ${failed} failed`);
if (failed) process.exit(1);
