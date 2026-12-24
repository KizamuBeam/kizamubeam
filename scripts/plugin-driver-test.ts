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

await test('manifest: experimental and startGraceMs are read like in Rust', () => {
  const m = parse(plugin(DRIVER, { driver: section({ experimental: true, startGraceMs: 4000 }) }));
  assert.equal(m.driver?.experimental, true);
  assert.equal(m.driver?.startGraceMs, 4000);
  assert.equal(parse(plugin(DRIVER, { driver: section({ experimental: false }) })).driver?.experimental, undefined);
  assert.throws(() => parse(plugin(DRIVER, { driver: section({ experimental: 'yes' }) })), /ungültige Angabe/);
  assert.throws(() => parse(plugin(DRIVER, { driver: section({ startGraceMs: 50 }) })), /ungültige Angabe/);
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

await test('manifest: USB transport needs devices and bulk endpoints, like in Rust', () => {
  const usb = { ids: [{ vid: '9588', pid: '9899' }], out: '02', in: '88' };
  const m = parse(plugin(DRIVER, { driver: section({ transport: { kinds: ['usb'], usb: { ...usb, ids: [{ vid: 'ABCD', pid: '00EF' }] } } }) }));
  assert.deepEqual(m.driver?.transport, { kinds: ['usb'], usb: { ids: [{ vid: 'abcd', pid: '00ef' }], out: '02', in: '88' } });
  assert.ok(parse(plugin(DRIVER, { driver: section({ transport: { kinds: ['usb', 'serial'], baud: 115200, usb: { ...usb, interface: 1, readBytes: 64 } } }) })));
  const bad = (transport: unknown) => assert.throws(() => parse(plugin(DRIVER, { driver: section({ transport }) })), /ungültige Angabe/, JSON.stringify(transport));
  bad({ kinds: ['usb'] });
  bad({ kinds: ['serial'], usb });
  bad({ kinds: ['usb'], usb: { ...usb, ids: [] } });
  bad({ kinds: ['usb'], usb: { ...usb, ids: [{ vid: '95', pid: '9899' }] } });
  bad({ kinds: ['usb'], usb: { ...usb, ids: [{ vid: '9588', pid: '9899', name: 'x' }] } });
  bad({ kinds: ['usb'], usb: { ...usb, out: '88', in: '02' } });
  bad({ kinds: ['usb'], usb: { ...usb, out: '00' } });
  bad({ kinds: ['usb'], usb: { ...usb, interface: 32 } });
  bad({ kinds: ['usb'], usb: { ...usb, readBytes: 0 } });
  bad({ kinds: ['usb'], usb: { ...usb, alt: 1 } });
  // Extra endpoints, init requests, clear halt and the length announcement (CH341, BSL, Newly boards)
  const extra = { ...usb, endpoints: ['06', '84'], clearHalt: true, init: [{ request: 'B1', value: 0x0102 }], announce: { out: '01', in: '81', ok: '01' } };
  const e = parse(plugin(DRIVER, { driver: section({ transport: { kinds: ['usb'], usb: extra } }) }));
  assert.deepEqual(e.driver?.transport.usb, { ...extra, init: [{ request: 'b1', value: 0x0102 }] });
  bad({ kinds: ['usb'], usb: { ...usb, endpoints: ['00'] } });
  bad({ kinds: ['usb'], usb: { ...usb, endpoints: ['02'] } });
  bad({ kinds: ['usb'], usb: { ...usb, endpoints: Array.from({ length: 9 }, (_, i) => `0${i + 1}`) } });
  bad({ kinds: ['usb'], usb: { ...usb, init: [{ request: 'b1b2' }] } });
  bad({ kinds: ['usb'], usb: { ...usb, init: [{ request: 'b1', type: 0x40 }] } });
  bad({ kinds: ['usb'], usb: { ...usb, announce: { out: '81', in: '01', ok: '01' } } });
  bad({ kinds: ['usb'], usb: { ...usb, announce: { out: '01', in: '81', ok: '01', bytes: 3 } } });
  bad({ kinds: ['usb'], usb: { ...usb, announce: { out: '02', in: '81', ok: '01' } } });
});

await test('plugin:check runs the declared commands and a sample job', async () => {
  const good = await checkPlugin(parse(plugin(DRIVER)));
  assert.deepEqual(good.errors, []);
  const broken = await checkPlugin(parse(plugin(BROKEN)));
  assert.ok(broken.errors.some((e) => /connect/.test(e)), broken.errors.join('\n'));
  assert.ok(broken.errors.some((e) => /encodeJob/.test(e)), broken.errors.join('\n'));
});

await test('plugin:check homes first, for boards that count the position from home (K40)', async () => {
  const HOMED = `let homed = false;
globalThis.plugin = {
  encodeCommand(c) {
    if (c.cmd === 'connect') { homed = false; return { send: 'a0', replyBytes: 6 }; }
    if (c.cmd === 'home') { homed = true; return { send: '4950500a' }; }
    if (c.cmd === 'status') return { send: 'a0', replyBytes: 6 };
    if (!homed) throw new Error('Home first');
    if (c.cmd === 'jobEnd') { if (!c.ok) homed = false; return null; }
    return { send: '49' };
  },
  decode() { return { state: 'Idle' }; },
  encodeJob(job) {
    if (job.device.transport !== 'file' && !homed) throw new Error('Home first');
    return { data: '4955' };
  },
};`;
  const r = await checkPlugin(parse(plugin(HOMED, { driver: section({ capabilities: ['status', 'jog', 'move', 'home', 'job'] }) })));
  assert.deepEqual(r.errors, []);
});

await test('plugin:check accepts job programs, frames and jobEnd, like in Rust', async () => {
  const PROG = `globalThis.plugin = {
  encodeCommand(c) {
    if (c.cmd === 'connect') return { steps: Array.from({ length: 300 }, () => ({ send: '10', replyBytes: 8 })) };
    if (c.cmd === 'status') return { send: 'a1', replyBytes: 4 };
    if (c.cmd === 'frame') return { program: [{ send: '30' + c.path.length.toString(16).padStart(2, '0') }, { read: 8 }] };
    if (c.cmd === 'jobEnd') return c.ok ? { send: 'aa' } : null;
    return null;
  },
  decode() { return { state: 'Idle' }; },
  encodeJob(job) {
    const body = job.moves.x.length.toString(16).padStart(2, '0') + 'ff';
    if (job.device.transport === 'file') return { data: body };
    return { program: [{ send: '0501' }, { expect: '050101', ms: 3000, reject: ['050100'] },
      { poll: { send: '07', replyBytes: 8 }, at: 6, mask: 32, value: 32, fail: [237, 239], everyMs: 5, ms: 60000 }, { send: body }, { delayMs: 100 },
      { poll: { send: 'a1', replyBytes: 4 }, state: 'Idle', live: true, ms: 86400000 },
      { packet: 'a6' + body, ep: '02', poll: { send: 'a0', replyBytes: 6, replyEp: '82' }, at: 1, ready: [206, 236], resend: [207], fail: [239], ms: 30000 },
      { send: '0102', ep: '06' }, { read: 12, ep: '88' }] };
  },
};`;
  const caps = { capabilities: ['status', 'job', 'frame'] };
  const good = await checkPlugin(parse(plugin(PROG, { driver: section(caps) })));
  assert.deepEqual(good.errors, []);
  // jobEnd (like jog, move, home, pause and resume) may answer with a program
  const jobEndProgram = await checkPlugin(parse(plugin(PROG.replace("c.ok ? { send: 'aa' } : null", "{ program: [{ send: 'aa' }, { read: 6 }] }"), { driver: section(caps) })));
  assert.deepEqual(jobEndProgram.errors, []);
  const swap = (a: string, b: string) => PROG.replace(a, b);
  for (const [code, re] of [
    [swap("{ read: 8 }", "{ read: 8, x: 1 }"), /frame: program\[1\]/],
    [swap("{ delayMs: 100 }", "{ delayMs: -1 }"), /encodeJob: program\[4\]/],
    [swap("at: 6,", "at: 8,"), /encodeJob: program\[2\]/],
    [swap("fail: [237, 239], everyMs: 5", "fail: [300], everyMs: 5"), /encodeJob: program\[2\]/],
    [swap("state: 'Idle', live", "state: 'Idle', fail: [1], live"), /encodeJob: program\[5\]/],
    [swap("state: 'Idle',", "state: 'Busy',"), /encodeJob: program\[5\]/],
    [swap("state: 'Idle',", "state: 'Idle', at: 0, value: 0,"), /encodeJob: program\[5\]/],
    [swap("live: true, ms: 86400000", "ms: 86400000"), /encodeJob: program\[5\]/],
    [swap("{ expect: '050101', ms: 3000, reject: ['050100'] }", "{ expect: '050101' }"), /encodeJob: program\[1\]/],
    [swap("resend: [207]", "resend: [206]"), /encodeJob: program\[6\]/],
    [swap("at: 1, ready", "at: 6, ready"), /encodeJob: program\[6\]/],
    [swap("{ send: '0102', ep: '06' }", "{ send: '0102', ep: '86' }"), /encodeJob: program\[7\]/],
    [swap("{ read: 12, ep: '88' }", "{ read: 12, ep: '08' }"), /encodeJob: program\[8\]/],
    [swap("if (job.device.transport === 'file') return { data: body };", ''), /file: encodeJob: a file needs/],
    [swap('length: 300', 'length: 9000'), /connect: steps: 1 … 8192/],
    [swap("if (c.cmd === 'status') return { send: 'a1', replyBytes: 4 };", "if (c.cmd === 'status') return { program: [{ send: 'a1' }] };"), /status: program is only allowed/],
    [swap("c.ok ? { send: 'aa' } : null", "{ program: [{ send: 'aa', x: 1 }] }"), /jobEnd: program\[0\]/],
  ] as [string, RegExp][]) {
    const r = await checkPlugin(parse(plugin(code, { driver: section(caps) })));
    assert.ok(r.errors.some((e) => re.test(e)), `${re}: ${r.errors.join(' | ')}`);
  }
  // A frame left to the host needs move to fall back on
  const nullFrame = swap("if (c.cmd === 'frame')", "if (c.cmd === 'move') return { send: 'a2' }; if (c.cmd === 'nothing')");
  assert.ok((await checkPlugin(parse(plugin(nullFrame, { driver: section(caps) })))).errors.some((e) => /frame: null, but there is no move/.test(e)));
  assert.deepEqual((await checkPlugin(parse(plugin(nullFrame, { driver: section({ capabilities: ['status', 'job', 'frame', 'move'] }) })))).errors, []);
});

await test('job input: moves, layers in 0 … 1 and the work area', () => {
  const d = { ...newDevice({ fw: 'plugin' }), bedW: 400, bedH: 300, driver: 'com.example.driver' };
  const mv = new Moves();
  mv.push(10, 10, 0, 0, 0);
  mv.push(20.12345, 10, 1200, 0.5, 0, MOVE_CUT);
  mv.push(20, 20, 900, 0.25, 2, MOVE_CUT);
  const layer = (i: number) => ({ ...defaultLayer(i), name: `L${i}`, speed: 1200, power: 50, minPower: 10, passes: 2, air: true });
  const inp = driverJobInput(mv, d, 'job', layer);
  assert.deepEqual(inp.moves.x, [10, 20.12345, 20]);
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

// ---------- Reference driver: Ruida (plugins/ruida-driver) ----------

// Built by the npm script: node scripts/plugin-pack.mjs --build plugins/ruida-driver
const ruidaPack = P.parsePack(readFileSync(new URL('../plugins/ruida-driver/dist/org.kizamubeam.ruida-driver.kzp', import.meta.url), 'utf8'));
const ruida = ruidaPack.plugins[0];
const { createEngine, unwrap } = await import('../src/plugins/engine');
const { buildJob, newDevice: newDev } = await import('../src/gcode');
const { writeRuida, ruidaParamsForJob, swizzle, unswizzle, magicByte, checkedPayload } = await import('../src/ruida');
const { loadDoc } = await import('../src/model');
const hexOf = (b: Uint8Array) => Buffer.from(b).toString('hex');

await test('Ruida reference driver: manifest, settings and plugin:check', async () => {
  assert.equal(ruida.type, 'driver');
  assert.deepEqual(ruida.driver?.settings?.map((x) => x.key), ['origin', 'magic', 'laser']);
  assert.equal(ruida.driver?.transport.localPort, 40200);
  const rep = await checkPlugin(ruida);
  assert.deepEqual(rep.errors, []);
});

await test('Ruida reference driver writes the same job bytes as the built-in Ruida output', async () => {
  const objs = [
    { id: 1, m: [1, 0, 0, 1, 100, 50], layer: 2, shape: { kind: 'rect', w: 80, h: 40, r: 3 } },
    { id: 2, m: [1, 0, 0, 1, 300, 200], layer: 0, shape: { kind: 'ellipse', rx: 25, ry: 15 } },
    { id: 3, m: [1, 0, 0, 1, 20, 300], layer: 5, shape: { kind: 'rect', w: 500, h: 60, r: 0 } },
  ];
  const doc = loadDoc({ bed: { w: 600, h: 400 }, objs, layers: {} });
  const layerFn = (i: number) => ({
    ...defaultLayer(i),
    ...(i === 0 ? { speed: 6000, power: 30.07, minPower: 7 } : i === 2 ? { speed: 1234.5, power: 65, minPower: 20, air: true } : { speed: 900, power: 100, minPower: 0, passes: 2 }),
  });
  const engine = await createEngine(ruida.runtime, ruida.code);
  let cases = 0;
  try {
    const variants: [string, string, string, 'absolute' | 'current', boolean][] = [
      ['top-right', '88', '1', 'absolute', true],
      ['top-left', '11', '2', 'absolute', false],
      ['bottom-left', '38', 'both', 'current', true],
      ['bottom-right', '88', '1', 'current', false],
    ];
    for (const [origin, magic, laser, startFrom, returnHome] of variants) {
      const common = { bedW: 600, bedH: 400, startFrom, returnHome, optInnerFirst: false, optTravel: false, optGroup: false };
      const devR = newDev({ fw: 'ruida', ruidaOrigin: origin as never, ruidaMagic: magic as never, ruidaLaser: laser as never, ...common });
      const job = await buildJob({ doc, layer: layerFn, imgLayer: (await import('../src/model')).defaultImageLayer, device: devR, only: null, position: null, forPreview: false });
      assert.ok(job.moves.n > 100, 'a job with fills and long moves');
      // The reference driver writes every layer with the vector encoding. Ruida scan layers (work mode 2, #636) are
      // built-in only, and buildJob marks them only for fw 'ruida', so a plugin device never gets them: compare
      // with the built-in output of the same moves without scan layers.
      const { scan: _scan, ...vectorJob } = job as typeof job & { scan?: number[] };
      const want = writeRuida(job.moves, ruidaParamsForJob(vectorJob, devR, layerFn));
      const devP = newDev({ fw: 'plugin', driver: ruida.id, ...common });
      const input = driverJobInput(job.moves, devP, 'test', layerFn);
      const device = (transport: string) => ({ name: 'Ruida', bedW: 600, bedH: 400, baud: 115200, laser: null, transport, settings: { origin, magic, laser } });
      for (const transport of ['file', 'serial']) {
        const out = unwrap(engine.call('encodeJob', JSON.stringify({ ...input, device: device(transport) }), 20000)) as { data: string };
        assert.equal(out.data, hexOf(want), `${transport} ${origin} ${magic} ${laser} ${startFrom}`);
        cases++;
      }
      // UDP: packets with a checksum, cut between commands, at most 1000 bytes of payload each
      const udp = unwrap(engine.call('encodeJob', JSON.stringify({ ...input, device: device('udp') }), 20000)) as { packets: string[] };
      assert.ok(udp.packets.length > 1, 'the job takes several packets');
      const payloads = udp.packets.map((x) => {
        const pkt = new Uint8Array(Buffer.from(x, 'hex'));
        const body = checkedPayload(pkt);
        assert.ok(body && body.length <= 1000, 'checksum and size');
        assert.ok(unswizzle(body!, magicByte(magic as never))[0] >= 0x80, 'a packet starts with a command');
        return body!;
      });
      assert.equal(hexOf(new Uint8Array(payloads.flatMap((b) => [...b]))), hexOf(want));
      cases++;
      assert.ok(input.layers.filter((l) => l.index >= 0).length >= 3, 'three layers');
    }
  } finally {
    engine.dispose();
  }
  assert.equal(cases, 12);
});

await test('Ruida reference driver: live commands, session and status replies', async () => {
  const engine = await createEngine(ruida.runtime, ruida.code);
  const call = (fn: string, v: unknown) => unwrap(engine.call(fn, JSON.stringify(v), 2000)) as Record<string, unknown>;
  const m = 0x88;
  const sw = (bytes: number[]) => hexOf(swizzle(new Uint8Array(bytes), m));
  try {
    // USB: scrambled bytes, no acknowledgement, stop = scrambled D8 01
    const usb = call('encodeCommand', { cmd: 'connect', device: { name: 'R', bedW: 600, bedH: 400, baud: 115200, transport: 'serial', settings: { origin: 'top-right', magic: '88', laser: '1' } } });
    assert.deepEqual(usb.session, { stop: sw([0xd8, 0x01]), ack: null, nak: null });
    assert.equal((usb.steps as { send: string }[])[0].send, sw([0xda, 0x00, 0x05, 0x7e]));
    const reply = (addr: number, v: number[]) => sw([0xda, 0x01, (addr >> 7) & 0x7f, addr & 0x7f, ...v]);
    const enc35 = (v: number) => [(v >>> 28) & 0x7f, (v >>> 21) & 0x7f, (v >>> 14) & 0x7f, (v >>> 7) & 0x7f, v & 0x7f];
    assert.deepEqual(call('decode', { cmd: 'connect', rx: '', rxs: [reply(0x02fe, enc35(0x6500_6500))] }), { ok: true, message: 'Ruida RDC6442G' });
    assert.equal(call('decode', { cmd: 'connect', rx: '', rxs: [''] }).ok, false);
    // Move 100,50 with origin top-right on a 600 × 400 bed: Ruida 500,350 at 50 mm/s
    const mv = call('encodeCommand', { cmd: 'move', x: 100, y: 50, feed: 3000 });
    assert.equal(mv.send, sw([0xc9, 0x02, ...enc35(50000), 0xd9, 0x10, 0x00, ...enc35(500000), ...enc35(350000)]));
    assert.equal(mv.replyBytes, undefined);
    // Status: three reads; the head at Ruida 500,350 is 100,50 in the app; bit 0 = job running
    const st = call('encodeCommand', { cmd: 'status' });
    assert.equal((st.steps as unknown[]).length, 3);
    const d = call('decode', { cmd: 'status', rx: '', rxs: [reply(0x0200, enc35(1)), reply(0x0221, enc35(500000)), reply(0x0231, enc35(350000))] });
    assert.deepEqual(d, { state: 'Run', pos: [100, 50] });
    assert.equal(call('decode', { cmd: 'status', rx: '', rxs: ['', '', ''] }), null);
    // UDP: packets with a checksum, acknowledged; the acknowledgement byte comes before the reply
    const udp = call('encodeCommand', { cmd: 'connect', device: { name: 'R', bedW: 600, bedH: 400, baud: 115200, transport: 'udp', settings: { origin: 'top-right', magic: '88', laser: '1' } } });
    const ack = hexOf(swizzle(new Uint8Array([0xcc]), m));
    assert.deepEqual(udp.session, { stop: hexOf(checkedPayloadPacket([0xd8, 0x01])), ack, nak: hexOf(swizzle(new Uint8Array([0xcf]), m)) });
    const pkt = (bytes: number[]) => hexOf(checkedPayloadPacket(bytes));
    const home = call('encodeCommand', { cmd: 'home' });
    assert.deepEqual(home, { send: pkt([0xd8, 0x2a]), replyBytes: 1, replyMs: 4000 });
    const d2 = call('decode', { cmd: 'status', rx: '', rxs: [ack + pkt([0xda, 0x01, 0x04, 0x00, ...enc35(0)]), ack + pkt([0xda, 0x01, 0x04, 0x21, ...enc35(10000)]), ack + pkt([0xda, 0x01, 0x04, 0x31, ...enc35(20000)])] });
    assert.deepEqual(d2, { state: 'Idle', pos: [590, 380] });
  } finally {
    engine.dispose();
  }
  function checkedPayloadPacket(bytes: number[]) {
    const data = swizzle(new Uint8Array(bytes), m);
    let sum = 0;
    for (const b of data) sum = (sum + b) & 0xffff;
    return new Uint8Array([(sum >> 8) & 0xff, sum & 0xff, ...data]);
  }
});

if (failed) {
  console.log(`\n${failed} driver plugin test(s) failed`);
  process.exit(1);
}
console.log('\nall driver plugin tests passed');
