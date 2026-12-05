// Acquired tracking points (snap markers) must not outlive their action, tab or document.
import './core-fixtures-env';
import assert from 'node:assert/strict';
import { Editor } from '../src/editor';
import { History } from '../src/history';
import { newDoc } from '../src/model';
import { makeTab } from '../src/editor/tabs';
import { TRACK_DWELL_MS } from '../src/editor/snapping';
import { SnapSet } from '../src/snap';

let count = 0;
async function test(name: string, fn: () => void | Promise<void>) { await fn(); count++; console.log(`PASS ${name}`); }

function editor(): Editor {
  const ed = Object.create(Editor.prototype) as Editor;
  Object.assign(ed, { doc: newDoc(), sel: [], tool: 'select', nodeSets: new Map(), segmentSets: new Map(),
    handleSets: new Map(), nodeSel: new Set(), nodeSelObj: null, nodeEditObj: null, nodeHover: null, segHover: null,
    vectorPreview: null, drag: null, draft: null, history: new History(), batching: false,
    view: { zoom: 1, ox: 0, oy: 0 }, listeners: new Set(), isolation: null, builderSession: null,
    snapGrid: false, snapObjects: true, alignGuides: [], space: false, currentLayer: 0, snapHit: null,
    snapVer: 0, hint: '', cursor: { x: 0, y: 0 }, jointPicks: [], clipboard: [],
    trackPts: [], trackDwell: null, trackTimer: null,
    tabs: [], tabIndex: 0, grid: { show: true, spacing: 10, divisions: 1, every: 0, opacity: 100 },
    canvas: { style: {}, setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) } });
  ed.redraw = () => {}; ed.scheduleSave = () => {}; ed.saveNow = () => {}; ed.syncTextLinks = () => {};
  ed.snapshot = () => {}; ed.emit = () => {};
  return ed;
}

/** Hover a snap point long enough to acquire it as a tracking point */
function acquire(ed: Editor, x: number, y: number) {
  const set = new SnapSet();
  set.addPoint(x, y, 'node');
  const plain = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
  const t0 = 1_000_000;
  ed.snapPt({ x, y }, plain as never, { set, now: t0 });
  ed.snapPt({ x, y }, plain as never, { set, now: t0 + TRACK_DWELL_MS + 10 });
  ed.clearTrackTimer();
}

await test('hover dwell acquires a tracking point outside sketches', () => {
  const ed = editor();
  acquire(ed, 10, 10);
  assert.deepEqual(ed.trackPts, [{ x: 10, y: 10 }]);
});

await test('switching tabs clears tracking points', () => {
  const ed = editor();
  const a = makeTab(newDoc(), 'A');
  const b = makeTab(newDoc(), 'B');
  for (const t of [a, b]) t.view = { zoom: 1, ox: 0, oy: 0 };
  ed.tabs = [a, b]; ed.tabIndex = 0; ed.doc = a.doc;
  acquire(ed, 10, 10);
  assert.equal(ed.trackPts.length, 1);
  ed.switchTab(1);
  assert.deepEqual(ed.trackPts, []);
});

await test('new document clears tracking points', () => {
  const ed = editor();
  ed.tabs = [makeTab(ed.doc, null)]; ed.tabIndex = 0;
  ed.zoomPage = () => {};
  acquire(ed, 10, 10);
  ed.newDocument();
  assert.deepEqual(ed.trackPts, []);
});

await test('tool change and Esc (tool:select) clear tracking points', () => {
  const ed = editor();
  acquire(ed, 10, 10);
  ed.setTool('rect');
  assert.deepEqual(ed.trackPts, []);
  acquire(ed, 20, 20);
  ed.setTool('select');
  assert.deepEqual(ed.trackPts, []);
});

await test('end of a drag clears tracking points, panning keeps them', () => {
  const ed = editor();
  acquire(ed, 10, 10);
  ed.drag = { type: 'pan', sx: 0, sy: 0, ox: 0, oy: 0 } as never;
  ed.onUp({ pointerId: 1 } as PointerEvent);
  assert.equal(ed.trackPts.length, 1);
  ed.drag = { type: 'pivot' } as never;
  ed.onUp({ pointerId: 1, shiftKey: false } as PointerEvent);
  assert.deepEqual(ed.trackPts, []);
});

console.log(`DONE ${count} tests`);
