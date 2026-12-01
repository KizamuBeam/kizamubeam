// RDWorks projects (.rld): layers, paths with curves, groups, dots and layer colours.
// The file is built here following the layout documented in src/rld.ts (no real RDWorks file in the repo).
import { strict as assert } from 'node:assert';
import { importRld, isRld, RLD_MAGIC } from '../src/rld';
import type { Obj, SubPath } from '../src/model';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  console.log(`ok ${++passed} ${name}`);
}

const TAIL = 554_249;
const HEIGHT = 300;

class W {
  b = new Uint8Array(TAIL + 8000);
  v = new DataView(this.b.buffer);
  u8(at: number, x: number) { this.b[at] = x; }
  u32(at: number, x: number) { this.v.setUint32(at, x, true); }
  f64(at: number, x: number) { this.v.setFloat64(at, x, true); }
}

let objNo = 1;
function header(w: W, at: number, kind: number, rgb: [number, number, number]) {
  w.u8(at, kind); w.u8(at + 2, kind);
  w.u32(at + 5, objNo++);
  w.u8(at + 9, rgb[0]); w.u8(at + 10, rgb[1]); w.u8(at + 11, rgb[2]);
  return at + 13;
}
type Seg = { p0: [number, number]; p3: [number, number]; c?: [number, number, number, number] };
/** Path body in RDWorks coordinates (y up); returns its end */
function pathBody(w: W, at: number, closed: boolean, segs: Seg[]) {
  for (let i = 0; i < 4; i++) w.f64(at + 8 * i, 0);
  at += 32;
  w.u32(at, closed ? 1 : 0); w.u32(at + 4, segs.length);
  at += 8;
  for (const s of segs) {
    w.u8(at, s.c ? 3 : 1);
    const v = [...s.p0, ...s.p3, ...(s.c ?? [0, 0, 0, 0])];
    v.forEach((x, i) => w.f64(at + 6 + 8 * i, x));
    at += 74;
  }
  return at + 6;
}

function buildFile(): Uint8Array {
  const w = new W();
  [...RLD_MAGIC].forEach((c, i) => w.u8(i, c.charCodeAt(0)));
  w.f64(20, 400); w.f64(28, HEIGHT);
  w.u8(254, 4);
  // Layers: cut black (speed 20 mm/s, 15/60 %, output on), scan blue (interval 0.1 mm, output off)
  let p = TAIL - 833;
  w.u8(p, 0); w.u8(p + 8, 1); w.f64(p + 12, 20); w.f64(p + 20, 15); w.f64(p + 28, 60);
  p += 1153;
  w.u8(p, 1); w.u8(p + 4, 0); w.u8(p + 5, 0); w.u8(p + 6, 255); w.u8(p + 8, 0); w.f64(p + 12, 200); w.f64(p + 20, 10); w.f64(p + 28, 10); w.f64(p + 855, 0.1);
  p += 1011;
  // Objects: a closed square on black, a group with a curve on blue, a dot in red (no such layer)
  w.u32(p, 3);
  let at = header(w, p + 4, 1, [0, 0, 0]);
  at = pathBody(w, at, true, [
    { p0: [10, 10], p3: [50, 10] },
    { p0: [50, 10], p3: [50, 50] },
    { p0: [50, 50], p3: [10, 50] },
    { p0: [10, 50], p3: [10, 10] },
  ]);
  at = header(w, at + 182, 4, [0, 0, 255]);
  for (let i = 0; i < 4; i++) w.f64(at + 8 * i, 0);
  w.u32(at + 32, 1);
  at = header(w, at + 36, 1, [0, 0, 255]);
  at = pathBody(w, at, false, [{ p0: [100, 100], p3: [200, 100], c: [130, 150, 170, 150] }]);
  at = header(w, at + 182, 3, [255, 0, 0]);
  for (let i = 0; i < 4; i++) w.f64(at + 8 * i, i < 2 ? 5 : 7);
  w.f64(at + 32, 5); w.f64(at + 40, 7);
  return w.b.slice(0, at + 48);
}

const opts = { assetId: (url: string) => `a${url.length}` };

await test('recognises RDWorks projects', () => {
  assert.ok(isRld(buildFile()));
  assert.ok(!isRld(new TextEncoder().encode('<svg/>')));
});

await test('reads layers with their settings', async () => {
  const res = await importRld(buildFile(), opts);
  assert.deepEqual(Object.keys(res.layers).map(Number).sort(), [0, 1]);
  const cut = res.layers[0];
  assert.equal(cut.mode, 'line');
  assert.equal(cut.speed, 1200, '20 mm/s');
  assert.equal(cut.power, 60);
  assert.equal(cut.minPower, 15);
  assert.equal(cut.output, true);
  const scan = res.layers[1];
  assert.equal(scan.mode, 'fill');
  assert.equal(scan.interval, 0.1);
  assert.equal(scan.output, false);
});

await test('reads paths, curves, groups and dots, flipped to y down', async () => {
  const res = await importRld(buildFile(), opts);
  assert.equal(res.objs.length, 3);
  const [square, group, dot] = res.objs as Obj[];
  assert.equal(square.layer, 0);
  assert.equal(square.shape.kind, 'path');
  const sq = (square.shape as { subs: SubPath[] }).subs[0];
  assert.equal(sq.closed, true);
  assert.deepEqual(sq.nodes.map((n) => [n.x, n.y]), [[10, HEIGHT - 10], [50, HEIGHT - 10], [50, HEIGHT - 50], [10, HEIGHT - 50]]);

  assert.equal(group.shape.kind, 'group');
  assert.equal(group.layer, 1);
  const curve = (group.shape as { children: Obj[] }).children[0];
  const cs = (curve.shape as { subs: SubPath[] }).subs[0];
  assert.equal(cs.closed, false);
  assert.deepEqual(cs.nodes[0].cout, { x: 130, y: HEIGHT - 150 });
  assert.deepEqual(cs.nodes[1].cin, { x: 170, y: HEIGHT - 150 });
  assert.deepEqual([cs.nodes[1].x, cs.nodes[1].y], [200, HEIGHT - 100]);

  assert.equal(dot.layer, 0, 'unknown colour goes to the first layer');
  assert.equal(res.notes.length, 2, res.notes.join(' | '));
});

await test('reads embedded pictures placed by their box', async () => {
  const w = new W();
  [...RLD_MAGIC].forEach((c, i) => w.u8(i, c.charCodeAt(0)));
  w.f64(28, HEIGHT);
  w.u8(254, 4);
  const p = TAIL - 833;
  w.u8(p, 1); w.u8(p + 4, 0); w.u8(p + 5, 0); w.u8(p + 6, 255); w.u8(p + 8, 1); w.f64(p + 12, 100); w.f64(p + 28, 30); w.f64(p + 855, 0.08);
  const list = p + 1011;
  w.u32(list, 1);
  const body = header(w, list + 4, 2, [0, 0, 255]);
  [20, 60, 30, 50].forEach((x, i) => w.f64(body + 8 * i, x));
  const bmp = body + 32;
  w.u8(bmp, 0x42); w.u8(bmp + 1, 0x4d); w.u32(bmp + 2, 62); w.v.setInt32(bmp + 18, 4, true); w.v.setInt32(bmp + 22, 2, true);
  const res = await importRld(w.b.slice(0, bmp + 62), opts);
  const img = res.objs[0];
  assert.equal(img.shape.kind, 'image');
  const sh = img.shape as { asset: string; w: number; h: number; pxW: number; pxH: number };
  assert.deepEqual([sh.w, sh.h, sh.pxW, sh.pxH], [40, 20, 4, 2]);
  assert.deepEqual(img.m, [1, 0, 0, 1, 20, HEIGHT - 50]);
  assert.ok(res.assets[sh.asset].startsWith('data:image/bmp;base64,Qk0'));
  assert.equal(res.layers[img.layer].mode, 'line', 'a scan layer with pictures stays an image layer, not a fill');
});

await test('rejects other files and broken ones', async () => {
  await assert.rejects(importRld(new Uint8Array(100), opts));
  const f = buildFile();
  await assert.rejects(importRld(f.slice(0, 554_000), opts));
});

console.log(`${passed} tests passed`);
