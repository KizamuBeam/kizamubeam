// Tests for printing at 1:1 (File → Print): sheet layout, tiles, rulers and the PDF pages. Run: npm run test:print
import './core-fixtures-env';
import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { buildPdf, ExportItem, ExportPage } from '../src/vecexport';
import { cleanPrintOptions, FOOTER, PRINT_PAPER_MM, printLayout, rowName, rulerLength, sheetItems, SIDE, tileFrame } from '../src/printLayout';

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
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
const A4 = PRINT_PAPER_MM.a4;

test('a small design sits centred on one sheet', () => {
  const L = printLayout({ x: 50, y: 40, w: 100, h: 60 }, A4, 'auto', 10, 10);
  assert.equal(L.tiles.length, 1);
  assert.equal(L.landscape, true); // wider than tall, both fit: follows the design
  near(L.area.w, 297 - 20 - SIDE);
  near(L.area.h, 210 - 20 - FOOTER);
  const f = tileFrame(L, L.tiles[0]);
  // design centre lands on the area centre, at 1:1
  near(100 + f.dx, L.area.x + L.area.w / 2);
  near(70 + f.dy, L.area.y + L.area.h / 2);
});

test('a large design is tiled with overlap and covers everything', () => {
  const box = { x: 0, y: 0, w: 400, h: 300 };
  const L = printLayout(box, A4, 'portrait', 10, 10);
  assert.equal(L.landscape, false);
  const aw = 210 - 20 - SIDE,
    ah = 297 - 20 - FOOTER;
  assert.equal(L.cols, Math.ceil((400 - 10) / (aw - 10)));
  assert.equal(L.rows, Math.ceil((300 - 10) / (ah - 10)));
  assert.equal(L.tiles.length, L.cols * L.rows);
  const xs = L.tiles.map((t) => t.x),
    ys = L.tiles.map((t) => t.y);
  assert.ok(Math.min(...xs) <= box.x + 1e-9 && Math.max(...xs) + aw >= box.x + box.w - 1e-9);
  assert.ok(Math.min(...ys) <= box.y + 1e-9 && Math.max(...ys) + ah >= box.y + box.h - 1e-9);
  // neighbours repeat exactly the overlap
  near(L.tiles[1].x - L.tiles[0].x, aw - 10);
  assert.deepEqual(L.tiles.slice(0, 3).map((t) => t.label), ['A1', 'A2', 'A3']);
  assert.equal(L.tiles[L.cols].label, 'B1');
});

test('auto orientation picks the one with fewer sheets', () => {
  const L = printLayout({ x: 0, y: 0, w: 260, h: 150 }, A4, 'auto', 10, 10);
  assert.equal(L.landscape, true);
  assert.equal(L.tiles.length, 1);
  const P = printLayout({ x: 0, y: 0, w: 260, h: 150 }, A4, 'portrait', 10, 10);
  assert.ok(P.tiles.length > 1);
});

test('row names and ruler length', () => {
  assert.deepEqual([0, 1, 25, 26, 27].map(rowName), ['A', 'B', 'Z', 'AA', 'AB']);
  assert.equal(rulerLength(178), 100);
  assert.equal(rulerLength(87), 80);
  assert.equal(rulerLength(4), 10);
});

test('options are cleaned', () => {
  const o = cleanPrintOptions({ paper: 'x' as never, margin: -5, overlap: 999, images: 'yes' as never });
  assert.equal(o.paper, 'a4');
  assert.equal(o.margin, 0);
  assert.equal(o.overlap, 50);
  assert.equal(o.images, true);
});

test('rulers are exactly 1 mm per tick on the page', () => {
  const L = printLayout({ x: 0, y: 0, w: 50, h: 50 }, A4, 'portrait', 10, 10);
  const items = sheetItems(L, L.tiles[0], { title: 'T', hint: 'H', neighbours: true });
  const f = tileFrame(L, L.tiles[0]);
  const paths = items.filter((i): i is Extract<ExportItem, { kind: 'path' }> => i.kind === 'path');
  // horizontal ruler baseline: from area left over 100 mm (page coordinates)
  const base = paths.find((p) => p.subs[0].nodes.length === 2 && Math.abs(p.subs[0].nodes[1].x - p.subs[0].nodes[0].x - 100) < 1e-9);
  assert.ok(base, 'horizontal 100 mm ruler');
  near(base!.subs[0].nodes[0].x + f.dx, L.area.x);
  // page stays inside the sheet
  for (const p of paths) for (const n of p.subs[0].nodes) {
    assert.ok(n.x + f.dx >= 0 && n.x + f.dx <= L.sheet.w + 1e-9, 'x on sheet');
    assert.ok(n.y + f.dy >= 0 && n.y + f.dy <= L.sheet.h + 1e-9, 'y on sheet');
  }
});

test('PDF has one A4 page per tile, clipped to the area', () => {
  const design: ExportItem = { kind: 'path', layer: 0, fill: false, subs: [{ closed: true, nodes: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 300 }, { x: 0, y: 300 }] }] };
  const L = printLayout({ x: 0, y: 0, w: 400, h: 300 }, A4, 'auto', 10, 10);
  const pages: ExportPage[] = L.tiles.map((tile) => ({ name: tile.label, items: [design], frame: tileFrame(L, tile), clip: L.area, overlay: sheetItems(L, tile, { title: `Sheet ${tile.label}`, hint: 'Print at 100 %', neighbours: true }) }));
  const bytes = buildPdf(pages, { bed: { w: 400, h: 300 }, layers: [{ index: 0, name: 'Schwarz' }], groups: [{ id: 'sheet', name: 'Sheet' }], date: new Date(0) });
  const text = new TextDecoder('latin1').decode(bytes);
  const boxes = [...text.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)];
  assert.equal(boxes.length, L.tiles.length);
  const pt = 72 / 25.4;
  for (const b of boxes) {
    near(Number(b[1]), L.sheet.w * pt, 0.01);
    near(Number(b[2]), L.sheet.h * pt, 0.01);
  }
  if (process.env.PRINT_TEST_OUT) writeFileSync(process.env.PRINT_TEST_OUT, bytes);
});

if (failed) {
  console.log(`${failed} test(s) failed`);
  process.exit(1);
}
console.log('print: all tests passed');
