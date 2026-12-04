// Tests für das Verlängern-Werkzeug (Ende wählen, Kandidaten, Modi, Anwenden).
// Aufruf: npm run test:extend
import { strict as assert } from 'node:assert';
import { Editor } from '../src/editor';
import { newDoc } from '../src/model';
import type { Node, Obj } from '../src/model';

let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n${(e as Error).stack}`);
  }
}

let nextId = 1;
const mkPath = (nodes: Node[], closed = false): Obj =>
  ({ id: nextId++, m: [1, 0, 0, 1, 0, 0], layer: 0, shape: { kind: 'path', subs: [{ closed, nodes }] } }) as unknown as Obj;

function stubEditor(sel: Obj[]): Editor {
  const ed = Object.create(Editor.prototype) as Editor;
  const doc = newDoc() as unknown as { objs: Obj[] };
  doc.objs.push(...sel);
  Object.assign(ed, {
    doc, sel, view: { zoom: 1, ox: 0, oy: 0 }, snapVer: 0, trimCache: null, currentLayer: 0,
    extendMode: 'tangent' as const, extendHover: null,
    canvas: { style: {} },
    layer: () => ({ show: true }),
    snapshot() {}, touch() {}, emit() {}, redraw() {},
    setSel(s: Obj[]) { (this as unknown as { sel: Obj[] }).sel = s; },
  });
  return ed;
}

const line = (x1: number, y1: number, x2: number, y2: number) => mkPath([{ x: x1, y: 0 + y1 }, { x: x2, y: y2 }]);

test('Ende per Maushälfte: nah am Ende → atStart false, nah am Anfang → true', () => {
  const a = line(0, 0, 10, 0);
  const t = line(20, -10, 20, 10);
  const ed = stubEditor([a, t]);
  ed.updateExtendHover(9, 0);
  assert.ok(ed.extendHover, 'Hover erwartet');
  assert.equal(ed.extendHover?.atStart, false);
  ed.updateExtendHover(2, 0);
  assert.equal(ed.extendHover?.atStart, true);
});

test('Tangente trifft echte Kante: Kandidat (20,0), Anwenden hängt an', () => {
  const a = line(0, 0, 10, 0);
  const t = line(20, -10, 20, 10);
  const ed = stubEditor([a, t]);
  ed.updateExtendHover(9, 0);
  const h = ed.extendHover;
  assert.ok(h && h.cands.length === 1, 'genau ein Kandidat');
  assert.ok(Math.abs(h!.cands[0].pt.x - 20) < 1e-6 && Math.abs(h!.cands[0].pt.y) < 1e-6, 'Kandidat (20,0)');
  assert.equal(h!.cands[0].virtual, false);
  assert.ok(ed.applyExtend());
  assert.equal(a.shape.kind, 'path');
  const nodes = (a.shape as { subs: { nodes: { x: number; y: number }[] }[] }).subs[0].nodes;
  assert.equal(nodes.length, 3);
  assert.ok(Math.abs(nodes[2].x - 20) < 1e-6);
  assert.deepEqual(ed.sel, [a]);
});

test('Anfang verlängern: Knoten voranstellen', () => {
  const a = line(0, 0, 10, 0);
  const t = line(-20, -10, -20, 10);
  const ed = stubEditor([a, t]);
  ed.updateExtendHover(1, 0);
  assert.equal(ed.extendHover?.atStart, true);
  assert.ok(ed.applyExtend());
  const nodes = (a.shape as { subs: { nodes: { x: number; y: number }[] }[] }).subs[0].nodes;
  assert.equal(nodes.length, 3);
  assert.ok(Math.abs(nodes[0].x + 20) < 1e-6);
});

test('Virtueller Schnitt ohne echte Kante (Strg: nur echt → kein Ziel)', () => {
  // B: (30,2)-(32,4); Strahl vom B-Anfang (Richtung weg von B) trifft y=0 bei (28,0)
  const a = line(0, 0, 10, 0);
  const b = line(30, 2, 32, 4);
  const ed = stubEditor([a, b]);
  ed.updateExtendHover(9, 0);
  const h = ed.extendHover;
  assert.ok(h && h.cands.length === 1, 'ein virtueller Kandidat');
  assert.equal(h!.cands[0].virtual, true);
  assert.ok(Math.abs(h!.cands[0].pt.x - 28) < 0.5 && Math.abs(h!.cands[0].pt.y) < 0.5);
  assert.equal(ed.applyExtend({ realOnly: true }), false);
  assert.ok(ed.applyExtend());
  const nodes = (a.shape as { subs: { nodes: { x: number; y: number }[] }[] }).subs[0].nodes;
  assert.ok(Math.abs(nodes[2].x - 28) < 0.5);
});

test('Ohne Ziel: kein Vorschaupfad, keine Änderung', () => {
  const a = line(0, 0, 10, 0);
  const ed = stubEditor([a]);
  ed.updateExtendHover(9, 0);
  assert.ok(ed.extendHover, 'Hover aufs Ende');
  assert.equal(ed.extendHover?.cands.length, 0);
  assert.deepEqual(ed.extendHover.path, []);
  assert.equal(ed.applyExtend(), false);
  assert.equal(a.shape.subs[0].nodes.length, 2);
});

test('Echter Treffer bleibt bei einem fast deckungsgleichen virtuellen Treffer erhalten', () => {
  const a = line(0, 0, 10, 0);
  const virtual = line(30, 2, 32, 4);
  const real = line(28.05, -5, 28.05, 5);
  const ed = stubEditor([a, virtual, real]);
  Object.assign(ed.view, { zoom: 2, ox: 23, oy: 31 });
  const { x, y } = ed.toScreen({ x: 9, y: 0 });
  ed.updateExtendHover(x, y);
  assert.deepEqual(ed.extendHover?.cands.map((c) => c.virtual), [false]);
  ed.updateExtendHover(x, y, true);
  assert.deepEqual(ed.extendHover?.path.at(-1), { x: 28.05, y: 0 });
  assert.ok(ed.applyExtend({ realOnly: true }));
  assert.deepEqual(a.shape.subs[0].nodes.at(-1), { x: 28.05, y: 0 });
});

test('Nur echte Ziele: virtuellen Treffer vor der Vorschau herausfiltern', () => {
  const a = line(0, 0, 10, 0);
  const ed = stubEditor([a, line(30, 2, 32, 4)]);
  ed.updateExtendHover(9, 0, true);
  assert.deepEqual(ed.extendHover?.cands, []);
  assert.deepEqual(ed.extendHover?.path, []);
});

test('Anwenden verwirft die Vorschau bei einer verschobenen Quelle oder Kante', () => {
  for (const moveSource of [true, false]) {
    const a = line(0, 0, 10, 0);
    const target = line(20, -10, 20, 10);
    const ed = stubEditor([a, target]);
    ed.updateExtendHover(9, 0);
    assert.equal(ed.extendHover?.cands.length, 1);
    (moveSource ? a : target).m = [1, 0, 0, 1, 1, 0];
    ed.snapshot = () => assert.fail('Veraltete Vorschau darf keinen Undo-Schritt erzeugen');
    assert.equal(ed.applyExtend(), false);
    assert.equal(ed.extendHover, null);
    assert.equal(a.shape.subs[0].nodes.length, 2);
  }
});

test('Anwenden ändert keine nach der Vorschau gesperrte Quelle', () => {
  const a = line(0, 0, 10, 0);
  const ed = stubEditor([a, line(20, -10, 20, 10)]);
  ed.updateExtendHover(9, 0);
  assert.equal(ed.extendHover?.cands.length, 1);
  a.locked = true;
  assert.equal(ed.applyExtend({ keepCopy: true }), false);
  assert.equal(ed.extendHover, null);
  assert.equal(ed.doc.objs.length, 2);
  assert.equal(a.shape.subs[0].nodes.length, 2);
});

test('keepCopy: Original bleibt, Kopie kommt dazu', () => {
  const a = line(0, 0, 10, 0);
  const t = line(20, -10, 20, 10);
  const ed = stubEditor([a, t]);
  ed.updateExtendHover(9, 0);
  assert.ok(ed.applyExtend({ keepCopy: true }));
  assert.equal(a.shape.subs[0].nodes.length, 2);
  assert.equal(ed.doc.objs.length, 3);
  const copy = ed.doc.objs[2];
  assert.equal(copy.shape.subs[0].nodes.length, 3);
  assert.deepEqual(ed.sel, [copy]);
});

test('Tab wechselt Kandidaten, Mausbewegung auf derselben Hälfte behält die Wahl', () => {
  const a = line(0, 0, 10, 0);
  const near = line(20, -10, 20, 10);
  const far = line(40, -10, 40, 10);
  const ed = stubEditor([a, near, far]);
  ed.updateExtendHover(9, 0);
  assert.equal(ed.extendHover?.cands.length, 2);
  assert.ok(ed.cycleExtendCand());
  ed.updateExtendHover(8, 0);
  assert.equal(ed.extendHover?.cand, 1);
  assert.deepEqual(ed.extendHover?.path.at(-1), { x: 40, y: 0 });
  assert.ok(ed.applyExtend());
  const nodes = (a.shape as { subs: { nodes: { x: number; y: number }[] }[] }).subs[0].nodes;
  assert.ok(Math.abs(nodes[2].x - 40) < 1e-6);
});

test('Rechtsklick wechselt erst beim Loslassen und nur bei mehreren Zielen', () => {
  const source = line(30, 30, 60, 30);
  const near = line(70, 25, 70, 35);
  const far = line(90, 25, 90, 35);
  const ed = stubEditor([source, near, far]);
  ed.tool = 'extend';
  ed.alignGuides = [];
  ed.view = { zoom: 2, ox: 8, oy: 12 };
  ed.dpr = 2;
  Object.assign(ed.canvas, {
    clientWidth: 300, clientHeight: 300,
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 13, top: 17 }),
  });
  const pointer = (x: number, y: number) => {
    const p = ed.toScreen({ x, y });
    return { clientX: p.x + 13, clientY: p.y + 17, button: 2, pointerId: 1 } as PointerEvent;
  };
  const rightClick = (x: number, y: number) => {
    const e = pointer(x, y);
    ed.onDown(e);
    ed.onUp(e);
  };
  const p = pointer(55, 30);
  ed.onMove(p);
  ed.onDown(p);
  assert.equal(ed.extendHover?.cand, 0);
  ed.cancelPointerDrag(p);
  ed.onUp(p);
  assert.equal(ed.extendHover?.cand, 0);
  rightClick(55, 30);
  assert.equal(ed.extendHover?.cand, 1);
  assert.equal(ed.suppressContextMenu, true);
  rightClick(55, 30);
  assert.equal(ed.extendHover?.cand, 0);
  assert.equal(ed.suppressContextMenu, true);
  rightClick(55, 65);
  assert.equal(ed.extendHover, null);
  assert.equal(ed.suppressContextMenu, false);
  ed.doc.objs.pop();
  rightClick(55, 30);
  assert.equal(ed.extendHover?.cands.length, 1);
  assert.equal(ed.suppressContextMenu, false);
  assert.equal(source.shape.subs[0].nodes.length, 2);
});

test('Bogenmodus übernimmt die gekrümmte Vorschau und erhält vorhandene Anfasser', () => {
  const corner = mkPath([{ x: 0, y: 10, cout: { x: 4, y: 12 } }, { x: 10, y: 10 }, { x: 20, y: 0 }]);
  const target = line(26, -20, 26, 20);
  const ed = stubEditor([corner, target]);
  ed.extendMode = 'tangent';
  ed.updateExtendHover(19, 1);
  const straight = ed.extendHover?.path.map((p) => ({ ...p })) ?? [];
  ed.extendMode = 'arc';
  ed.updateExtendHover(19, 1);
  const arc = ed.extendHover?.path ?? [];
  assert.ok(arc.length > 2, 'Bogen diskretisiert');
  // Bogen weicht von der Sehne Anfang→Ende ab, Tangente nicht
  const dev = (pts: { x: number; y: number }[]) => {
    const a = pts[0];
    const b = pts[pts.length - 1];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    return Math.max(...pts.map((p) => Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / (L || 1)));
  };
  assert.ok(dev(arc) > dev(straight), `Bogen (${dev(arc).toFixed(2)}) krümmt stärker als Tangente (${dev(straight).toFixed(2)})`);
  const hit = ed.extendHover?.cands[0]?.pt;
  assert.ok(hit);
  assert.ok(ed.applyExtend());
  const nodes = corner.shape.subs[0].nodes;
  assert.deepEqual(nodes[0].cout, { x: 4, y: 12 });
  assert.deepEqual(nodes.slice(3, -1), arc.slice(1, -1));
  assert.deepEqual(nodes.at(-1), hit);
});

test('Bogen verlängert einen kubischen Viertelkreis in seiner Krümmungsrichtung', () => {
  const handle = 5.522847498;
  const end = { x: 10, y: 10 };
  const start = { x: 0, y: 0 };
  for (const atStart of [false, true]) {
    const a = mkPath(atStart
      ? [{ ...end, cout: { x: 10, y: 10 - handle } }, { ...start, cin: { x: handle, y: 0 } }]
      : [{ ...start, cout: { x: handle, y: 0 } }, { ...end, cin: { x: 10, y: 10 - handle } }]);
    const ed = stubEditor([a, line(4, 14, 16, 14)]);
    ed.extendMode = 'arc';
    ed.updateExtendHover(10, 9);
    assert.equal(ed.extendHover?.atStart, atStart);
    const hit = ed.extendHover?.path.at(-1);
    assert.ok(hit && Math.abs(hit.y - 14) < 1e-6 && hit.x < 9.5, 'Bogen muss sich nach links krümmen');
  }
});

test('Geschlossene Form ist keine Quelle (wird übersprungen)', () => {
  const closed = mkPath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], true);
  const ed = stubEditor([closed]);
  ed.updateExtendHover(5, 0);
  assert.equal(ed.extendHover, null);
});

test('extendAtPoint: Agenten-Helfer mit Toleranz', () => {
  const a = line(0, 0, 10, 0);
  const t = line(20, -10, 20, 10);
  const ed = stubEditor([a, t]);
  assert.equal(ed.extendAtPoint({ x: 200, y: 200 }, 5), false);
  assert.ok(ed.extendAtPoint({ x: 10, y: 0 }, 5));
  assert.equal(a.shape.subs[0].nodes.length, 3);
});

if (failed) {
  console.log(`${failed} Test(s) FEHLGESCHLAGEN`);
  process.exit(1);
} else console.log('Alle Extend-Tests bestanden');
