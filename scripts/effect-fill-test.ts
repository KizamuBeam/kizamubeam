// Effect fill (#639): the plugin type "fill", the built-in patterns (plugins/core-fills), clipping and power along
// the paths, and the job with an effect fill layer. Aufruf: npm run test:effect-fill (baut vorher die Kern-Pakete)
import './core-fixtures-env';
const gl = globalThis as Record<string, unknown>;
const mem = new Map<string, string>([['kizamubeam.lang', 'de']]);
gl.localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
const { setQuickJSWasm } = await import('../src/plugins/engine');
const qjs = readFileSync(new URL('../node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm', import.meta.url));
setQuickJSWasm(qjs.buffer.slice(qjs.byteOffset, qjs.byteOffset + qjs.byteLength));
const { inProcess } = await import('../src/plugins/client');
const { setPluginSpawn } = await import('../src/plugins/generator');
const { useCoreFills, fillPatterns, computeFill, useFillPatterns, getFillPattern } = await import('../src/plugins/fills');
const { checkFillResult, ContractError } = await import('../src/plugins/contract');
const { parsePlugin } = await import('../src/plugins/manifest');
const { sampleInput } = await import('../src/plugins/tool');
const { clipFillPaths, effectModulation, orderFillPaths, powerAlong, setEffectFillSource } = await import('../src/effectFill');
const { buildJob, newDevice, MOVE_ENGRAVE } = await import('../src/gcode');
const { cleanEffect, defaultImageLayer, defaultLayer, loadDoc, normalizeLayer } = await import('../src/model');
type Obj = import('../src/model').Obj;
type Layer = import('../src/model').Layer;

let failed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n${(e as Error).stack}`);
  }
}

setPluginSpawn((m) => inProcess(m.runtime, m.code, m.host ?? []));
const ids = useCoreFills(readFileSync(new URL('../plugins/core/dist/org.kizamubeam.core-fills.kzp', import.meta.url), 'utf8'));

const SQUARE = [0, 0, 40, 0, 40, 40, 0, 40];
const ring = (cx: number, cy: number, r: number) => Array.from({ length: 64 }, (_, i) => [cx + r * Math.cos((i / 64) * 2 * Math.PI), cy + r * Math.sin((i / 64) * 2 * Math.PI)]).flat();

await test('the core pack has the five patterns', () => {
  assert.deepEqual(ids, ['maze', 'curve', 'spiral', 'waves', 'truchet'].map((x) => `org.kizamubeam.fill.${x}`));
  assert.equal(fillPatterns().length, 5);
  assert.equal(getFillPattern('org.kizamubeam.fill.maze')?.name, 'Labyrinth');
});

await test('manifest: type fill is known, fields of other kinds are refused', () => {
  const m = JSON.parse(readFileSync(new URL('../plugins/core/dist/org.kizamubeam.core-fills.kzp', import.meta.url), 'utf8')).plugins[0];
  assert.equal(parsePlugin(m, 'x').type, 'fill');
  assert.throws(() => parsePlugin({ ...m, accepts: ['paths'] }, 'x'));
  assert.throws(() => parsePlugin({ ...m, tile: { group: 'decor' } }, 'x'));
});

await test('contract: paths need pairs of numbers, weights 0 … 1 per point', () => {
  assert.equal(checkFillResult({ paths: [{ pts: [0, 0, 1, 1], w: [0, 1] }] }).paths.length, 1);
  for (const bad of [{ paths: [{ pts: [0, 0, 1] }] }, { paths: [{ pts: [0, 0] }] }, { paths: [{ pts: [0, 0, 1, NaN] }] }, { paths: [{ pts: [0, 0, 1, 1], w: [2, 0] }] }, { paths: [{ pts: [0, 0, 1, 1], w: [1] }] }])
    assert.throws(() => checkFillResult(bad), ContractError);
});

/** Every pattern answers on the sample (a square with a hole and a small square) with paths */
for (const id of ids)
  await test(`${id}: answers on the sample with its defaults`, async () => {
    const input = sampleInput('fill');
    assert.ok('fill' in input);
    const r = await computeFill(id, {}, input.fill);
    assert.ok('paths' in r, 'error' in r ? r.error : '');
    assert.ok(r.paths.length > 0);
    // Same input, same answer (the seed decides)
    const again = await computeFill(id, {}, { ...input.fill, areas: JSON.parse(JSON.stringify(input.fill.areas)) });
    assert.deepEqual(again, r);
  });

/** Lasered length inside a rectangle after clipping */
const inLen = (paths: { pts: { x: number; y: number }[] }[]) => paths.reduce((s, p) => s + p.pts.slice(1).reduce((t, q, i) => t + Math.hypot(q.x - p.pts[i].x, q.y - p.pts[i].y), 0), 0);

await test('maze: one closed line per part, lines one interval apart, all inside', async () => {
  const r = await computeFill('org.kizamubeam.fill.maze', {}, { areas: [[SQUARE]], interval: 1, seed: 3 });
  assert.ok('paths' in r);
  assert.equal(r.paths.length, 1);
  const p = r.paths[0].pts;
  assert.deepEqual([p[0], p[1]], [p[p.length - 2], p[p.length - 1]], 'closed');
  for (let i = 0; i < p.length; i += 2) assert.ok(p[i] > 0 && p[i] < 40 && p[i + 1] > 0 && p[i + 1] < 40);
  // Axis-parallel steps on the grid of the interval
  for (let i = 2; i < p.length; i += 2) assert.ok(Math.abs(p[i] - p[i - 2]) < 1e-9 || Math.abs(p[i + 1] - p[i - 1]) < 1e-9);
  // Covers the square: about one line per interval, 39 × 39 mm area → roughly 1500 mm of line
  const len = inLen(clipFillPaths(r.paths, [[{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }]]));
  assert.ok(len > 1300 && len < 1700, String(len));
  // Another seed, another maze
  const other = await computeFill('org.kizamubeam.fill.maze', {}, { areas: [[SQUARE]], interval: 1, seed: 4 });
  assert.ok('paths' in other);
  assert.notDeepEqual(other.paths, r.paths);
});

await test('maze: a hole stays empty, rounded corners leave the grid', async () => {
  const r = await computeFill('org.kizamubeam.fill.maze', { rounded: true }, { areas: [[SQUARE, ring(20, 20, 8)]], interval: 1, seed: 1 });
  assert.ok('paths' in r);
  for (const p of r.paths) for (let i = 0; i < p.pts.length; i += 2) assert.ok(Math.hypot(p.pts[i] - 20, p.pts[i + 1] - 20) > 7.9);
  assert.ok(r.paths.some((p) => p.pts.some((v) => Math.abs(v * 2 - Math.round(v * 2)) > 0.01)));
});

await test('curves: Hilbert and Peano step from cell to neighbouring cell', async () => {
  // A square of exactly 2^5 or 3^3 cells holds the whole curve in one piece
  for (const [curve, n] of [['hilbert', 32], ['peano', 27]] as const) {
    const r = await computeFill('org.kizamubeam.fill.curve', { curve }, { areas: [[[0, 0, n, 0, n, n, 0, n]]], interval: 1, seed: 1 });
    assert.ok('paths' in r, curve);
    assert.equal(r.paths.length, 1, curve);
    const p = r.paths[0].pts;
    for (let i = 2; i < p.length; i += 2) {
      const d = Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
      // dropCollinear joins straight runs: whole cells only
      assert.ok(d >= 1 - 1e-9 && Math.abs(d - Math.round(d)) < 1e-9, `${curve}: step ${d}`);
    }
  }
});

await test('too fine an interval is an error, not a stalled job', async () => {
  const big = [0, 0, 1000, 0, 1000, 1000, 0, 1000];
  for (const id of ids) {
    const r = await computeFill(id, {}, { areas: [[big]], interval: 0.05, seed: 1 });
    assert.ok('error' in r, id);
    assert.match(r.error, /mm/);
  }
});

await test('clipping keeps the parts inside and interpolates the weights', () => {
  const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const hole = [{ x: 4, y: 4 }, { x: 6, y: 4 }, { x: 6, y: 6 }, { x: 4, y: 6 }];
  const out = clipFillPaths([{ pts: [-5, 5, 15, 5], w: [0, 1] }], [sq, hole]);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((p) => p.pts.map((q) => Math.round(q.x * 1000) / 1000)), [[0, 4], [6, 10]]);
  assert.deepEqual(out.map((p) => p.w.map((w) => Math.round(w * 1000) / 1000)), [[0.25, 0.45], [0.55, 0.75]]);
  // A path along the outline and a path running over a corner stay consistent
  assert.equal(clipFillPaths([{ pts: [-1, -1, 11, 11] }], [sq])[0].pts.length, 2);
});

await test('order: nearest first, open paths may run backwards', () => {
  const a = { pts: [{ x: 10, y: 0 }, { x: 20, y: 0 }], w: [1, 1] };
  const b = { pts: [{ x: 5, y: 0 }, { x: 1, y: 0 }], w: [1, 0.5] };
  const out = orderFillPaths([a, b], { x: 0, y: 0 });
  assert.deepEqual(out[0].pts[0], { x: 1, y: 0 });
  assert.deepEqual(out[0].w, [0.5, 1]);
  assert.deepEqual(out[1].pts[0], { x: 10, y: 0 });
});

await test('power: constant without modulation, varies with it, joins equal steps', () => {
  const path = { pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }], w: [1, 1] };
  assert.deepEqual(powerAlong(path, 0.1, 0.5, null, 1, { v: 0 }).s, [0.5]);
  const grad = effectModulation({ mod: 'gradient', modSize: 10, modAngle: 0, seed: 1 }, { x0: 0, y0: 0, x1: 10, y1: 10 });
  const r = powerAlong(path, 0.2, 0.6, grad, 1, { v: 0 });
  assert.equal(r.s.length, 10);
  assert.ok(r.s[0] < r.s[9] && r.s[0] >= 0.2 && r.s[9] <= 0.6);
  // Pulse runs on over the path length; noise stays in 0 … 1 and depends on the seed
  const pulse = effectModulation({ mod: 'pulse', modSize: 4, modAngle: 0, seed: 1 }, { x0: 0, y0: 0, x1: 1, y1: 1 })!;
  assert.ok(Math.abs(pulse(0, 0, 0)) < 1e-9 && Math.abs(pulse(0, 0, 2) - 1) < 1e-9);
  const n1 = effectModulation({ mod: 'noise', modSize: 5, modAngle: 0, seed: 1 }, { x0: 0, y0: 0, x1: 1, y1: 1 })!;
  const n2 = effectModulation({ mod: 'noise', modSize: 5, modAngle: 0, seed: 2 }, { x0: 0, y0: 0, x1: 1, y1: 1 })!;
  let diff = 0;
  for (let i = 0; i < 50; i++) {
    const v = n1(i * 1.3, i * 0.7, 0);
    assert.ok(v >= 0 && v <= 1);
    diff += Math.abs(v - n2(i * 1.3, i * 0.7, 0));
  }
  assert.ok(diff > 1);
  // Same power in a row on one straight segment: one move
  const flat = powerAlong(path, 0.5, 0.5, grad, 1, { v: 0 });
  assert.equal(flat.s.length, 1);
});

await test('layers: effect settings are cleaned and kept by normalizeLayer', () => {
  assert.deepEqual(cleanEffect({ pattern: 'x', params: { a: 1, b: { no: 1 } }, mod: 'bad', modSize: -1 }), { pattern: 'x', params: { a: 1 }, seed: 1, mod: 'off', modSize: 0.1, modAngle: 0 });
  const L = normalizeLayer({ ...defaultLayer(1), mode: 'fill', fillStyle: 'effect', tabs: undefined } as unknown as Layer);
  assert.equal(L.effect?.pattern, 'org.kizamubeam.fill.maze');
  assert.equal(normalizeLayer({ ...defaultLayer(1), tabs: undefined } as unknown as Layer).effect, undefined);
});

// ---------- Job ----------
const square = (x: number, y: number, w: number, id = 1): Obj => ({ id, m: [1, 0, 0, 1, x, y], layer: 1, shape: { kind: 'rect', w, h: w, r: 0 } as never });
const effectJob = (objs: Obj[], patch: Partial<Layer>) =>
  buildJob({
    doc: loadDoc({ bed: { w: 400, h: 400 }, objs, layers: {} }),
    layer: (i: number) => normalizeLayer({ ...defaultLayer(i), mode: 'fill', fillStyle: 'effect', interval: 1, speed: 2000, power: 60, minPower: 10, ...patch } as Layer),
    imgLayer: () => defaultImageLayer(),
    device: { ...newDevice({ fw: 'fluidnc' }), startFrom: 'absolute' as const, returnHome: false },
  });
const engraved = (mv: { n: number; cls: Uint8Array; s: Float32Array; x: Float64Array; y: Float64Array }) => {
  const out: { x: number; y: number; s: number }[] = [];
  for (let i = 0; i < mv.n; i++) if (mv.cls[i] === MOVE_ENGRAVE) out.push({ x: mv.x[i], y: mv.y[i], s: mv.s[i] });
  return out;
};

await test('job: effect fill follows the maze inside the shape at full power', async () => {
  useFillPatterns();
  const job = await effectJob([square(100, 100, 30)], { effect: cleanEffect({ pattern: 'org.kizamubeam.fill.maze' }) });
  assert.deepEqual(job.warnings, []);
  const pts = engraved(job.moves);
  assert.ok(pts.length > 100);
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  assert.ok(Math.min(...xs) >= 100 - 1e-6 && Math.max(...xs) <= 130 + 1e-6, `${Math.min(...xs)} ${Math.max(...xs)}`);
  assert.ok(Math.max(...ys) - Math.min(...ys) <= 30 + 1e-6);
  assert.ok(pts.every((p) => Math.abs(p.s - 0.6) < 1e-6));
});

await test('job: power modulation between min and max power', async () => {
  const job = await effectJob([square(100, 100, 30)], { effect: cleanEffect({ pattern: 'org.kizamubeam.fill.spiral', mod: 'radial', modSize: 6 }) });
  const s = engraved(job.moves).map((p) => p.s);
  assert.ok(Math.min(...s) >= 0.1 - 1e-6 && Math.max(...s) <= 0.6 + 1e-6);
  assert.ok(Math.max(...s) - Math.min(...s) > 0.3);
});

await test('job: an unknown pattern falls back to line scanning with a warning', async () => {
  const job = await effectJob([square(100, 100, 10)], { effect: cleanEffect({ pattern: 'com.example.none' }) });
  assert.equal(job.warnings.length, 1);
  assert.match(job.warnings[0], /com\.example\.none/);
  assert.ok(engraved(job.moves).length > 5);
});

await test('job: without a source the layer is scanned and says so', async () => {
  setEffectFillSource(null);
  const job = await effectJob([square(100, 100, 10)], {});
  assert.equal(job.warnings.length, 1);
  assert.ok(engraved(job.moves).length > 5);
  useFillPatterns();
});

for (const x of fillPatterns()) x.dispose();
if (failed) {
  console.log(`${failed} Test(s) fehlgeschlagen`);
  process.exit(1);
}
console.log('Alle Effektfüllungs-Tests bestanden');
