// Driver plugins in the editor (#616 stage 2): the manifest section, the smoke test of plugin:check, the job input
// the editor hands to encodeJob, and device presets naming a driver. The driver itself runs in Rust
// (src-tauri/link/src/driver, cargo test -p kizamubeam-link driver).
// Aufruf: npm run test:plugins
import './core-fixtures-env';
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const { setQuickJSWasm } = await import('../src/plugins/engine');
const qjs = readFileSync(new URL('../node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm', import.meta.url));
setQuickJSWasm(qjs.buffer.slice(qjs.byteOffset, qjs.byteOffset + qjs.byteLength));
const P = await import('../src/packs');
const { checkPlugin } = await import('../src/plugins/headless');
const { Moves, MOVE_CUT, newDevice, prepareGCode, driverJobInput, noGcode, FIRMWARES } = await import('../src/gcode');
const { defaultLayer } = await import('../src/model');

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
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const DRIVER = `globalThis.plugin = {
  encodeCommand(c) {
    if (c.cmd === 'connect') return { send: 'a0' };
    if (c.cmd === 'status') return { send: 'a1', replyBytes: 4 };
    if (c.cmd === 'jog' || c.cmd === 'move') return { send: 'a2' };
    return null;
  },
  decode(d) { return { state: 'idle' }; },
  encodeJob(job) { return { data: job.moves.x.length.toString(16).padStart(2, '0') + 'ff' }; },
};`;
const BROKEN = `globalThis.plugin = { encodeCommand() { return { send: 'not hex' }; }, encodeJob() { return {}; } };`;
const section = (extra: Record<string, unknown> = {}) => ({
  api: 1,
  transport: { kinds: ['serial', 'tcp'], baud: 19200, port: 50200 },
  stopSequence: 'E1 00',
  capabilities: ['status', 'jog', 'move', 'job'],
  file: { ext: 'OUT', label: 'Example' },
  ...extra,
});
const plugin = (code: string, extra: Record<string, unknown> = {}) => ({
  id: 'com.example.driver', type: 'driver', api: 1, runtime: 'js', code, sha256: sha(code), params: [], texts: { en: { name: 'Example driver' } }, driver: section(), ...extra,
});
const pack = (plugins: unknown[]) => JSON.stringify({ format: 'kizamubeam-pack', formatVersion: 2, id: 'com.example.drivers', version: '1.0.0', name: 'Drivers', plugins });
const parse = (p: unknown) => P.parsePack(pack([p])).plugins[0];

await test('manifest: driver section is read and normalized', () => {
  const m = parse(plugin(DRIVER));
  assert.equal(m.type, 'driver');
  assert.equal(m.driver?.stopSequence, 'e100');
  assert.deepEqual(m.driver?.transport, { kinds: ['serial', 'tcp'], baud: 19200, port: 50200 });
  assert.deepEqual(m.driver?.file, { ext: 'out', label: 'Example' });
  assert.deepEqual(m.driver?.capabilities, ['status', 'jog', 'move', 'job']);
});

await test('manifest: wrong driver sections and driver fields elsewhere are refused', () => {
  const bad = (p: unknown, re: RegExp = /ungültige Angabe/) => assert.throws(() => parse(p), re, JSON.stringify(p).slice(0, 200));
  bad(plugin(DRIVER, { driver: section({ stopSequence: '' }) }));
  bad(plugin(DRIVER, { driver: section({ stopSequence: 'xyz' }) }));
  bad(plugin(DRIVER, { driver: section({ transport: { kinds: ['bluetooth'] } }) }));
  bad(plugin(DRIVER, { driver: section({ transport: { kinds: ['serial'], baud: 12 } }) }));
  bad(plugin(DRIVER, { driver: section({ capabilities: ['fire'] }) }));
  bad(plugin(DRIVER, { driver: section({ file: { ext: '../x', label: 'x' } }) }));
  bad(plugin(DRIVER, { driver: section({ laser: true }) }));
  bad(plugin(DRIVER, { driver: section({ framing: { ack: 'zz' } }) }));
  bad(plugin(DRIVER, { driver: undefined }));
  bad(plugin(DRIVER, { params: [{ key: 'n', type: 'number', min: 0, max: 1, def: 0 }] }), /keine Parameter/);
  bad(plugin(DRIVER, { network: [{ id: 'x', base: 'https://example.com', methods: ['GET'] }] }), /keine Parameter|network/);
  bad({ ...plugin(DRIVER), type: 'pathtool' });
});

await test('plugin:check runs the declared commands and a sample job', async () => {
  const good = await checkPlugin(parse(plugin(DRIVER)));
  assert.deepEqual(good.errors, []);
  const broken = await checkPlugin(parse(plugin(BROKEN)));
  assert.ok(broken.errors.some((e) => /connect/.test(e)), broken.errors.join('\n'));
  assert.ok(broken.errors.some((e) => /encodeJob/.test(e)), broken.errors.join('\n'));
});

await test('job input: moves, layers in 0 … 1 and the work area', () => {
  const d = { ...newDevice({ fw: 'plugin' }), bedW: 400, bedH: 300, driver: 'com.example.driver' };
  const mv = new Moves();
  mv.push(10, 10, 0, 0, 0);
  mv.push(20.12345, 10, 1200, 0.5, 0, MOVE_CUT);
  mv.push(20, 20, 900, 0.25, 2, MOVE_CUT);
  const layer = (i: number) => ({ ...defaultLayer(i), name: `L${i}`, speed: 1200, power: 50, minPower: 10, passes: 2, air: true });
  const inp = driverJobInput(mv, d, 'job', layer);
  assert.deepEqual(inp.moves.x, [10, 20.123, 20]);
  assert.deepEqual(inp.moves.s, [0, 0.5, 0.25]);
  assert.deepEqual(inp.moves.f, [0, 1200, 900]);
  assert.deepEqual(inp.layers.map((l) => [l.index, l.name, l.power, l.minPower, l.passes, l.air]), [[0, 'L0', 0.5, 0.1, 2, true], [2, 'L2', 0.5, 0.1, 2, true]]);
  assert.deepEqual(inp.bed, { w: 400, h: 300 });
  assert.equal(inp.api, 1);
});

await test('prepareGCode hands drivers JSON instead of G-code', async () => {
  const d = { ...newDevice({ fw: 'plugin' }), driver: 'com.example.driver' };
  const mv = new Moves();
  mv.push(0, 0, 0, 0, 0);
  mv.push(5, 5, 600, 1, 0, MOVE_CUT);
  const job = { moves: mv, bounds: { minX: 0, minY: 0, maxX: 5, maxY: 5 }, air: false } as never;
  const est = { total: 3, t: new Float64Array([0, 3]) } as never;
  const g = await prepareGCode(job, d, est, 'n');
  assert.equal(g.lines, null);
  assert.equal(g.count, 1);
  assert.deepEqual(JSON.parse(g.driver!).moves.x, [0, 5]);
  assert.ok(noGcode('plugin') && noGcode('ruida') && !noGcode('grbl'));
  assert.ok(FIRMWARES.plugin);
});

await test('device presets keep a valid driver id and never the laser unlock', () => {
  const e = P.sanitizeDevice({ name: 'TL', fw: 'plugin', bedW: 400, bedH: 300, driver: 'com.example.driver', driverLaser: true }, 'x') as unknown as Record<string, unknown>;
  const dev = (e.preset) as Record<string, unknown>;
  assert.equal(dev.driver, 'com.example.driver');
  assert.equal(dev.driverLaser, undefined);
  const bad = P.sanitizeDevice({ name: 'TL', fw: 'plugin', bedW: 400, bedH: 300, driver: '../evil' }, 'x') as unknown as Record<string, unknown>;
  assert.equal((bad.preset as Record<string, unknown>).driver, undefined);
});

if (failed) {
  console.log(`\n${failed} driver plugin test(s) failed`);
  process.exit(1);
}
console.log('\nall driver plugin tests passed');
