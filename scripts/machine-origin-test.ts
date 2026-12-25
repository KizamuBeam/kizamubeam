// Machine origin in another corner (#681): output, frame, jogging and reported positions are mirrored for the
// controller, everything inside the app stays front left with Y pointing back. Run: npm run test:origin
import { strict as assert } from 'node:assert';
import { buildJob, Device, estimate, finishPosition, frameGCode, jogHoldLines, jogLines, jogToLines, machineZero, moveToLines, newDevice, originFlip, RuidaOrigin, toMachine, writeGCode } from '../src/gcode';
import { emptyStatus, flipPosition, parseStatus, WorkOffset } from '../src/machine';
import { defaultImageLayer, defaultLayer, loadDoc, normalizeLayer, Obj } from '../src/model';

let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n${(e as Error).stack}`);
  }
}

const W = 400,
  H = 300;
const dev = (origin?: RuidaOrigin, patch: Partial<Device> = {}): Device => ({
  ...newDevice({ fw: 'grbl' }), bedW: W, bedH: H, startFrom: 'absolute', returnHome: false, optInnerFirst: false, optTravel: false, ...(origin ? { origin } : {}), ...patch,
});

/** A 20 × 10 mm rectangle whose top left corner sits 10 mm from the top left of the work area (document y points down) */
const rect: Obj[] = [{ id: 1, m: [1, 0, 0, 1, 10, 10], layer: 1, shape: { kind: 'rect', w: 20, h: 10, r: 0 } as never }];

const job = (d: Device, position?: { x: number; y: number }) =>
  buildJob({
    doc: loadDoc({ bed: { w: W, h: H }, objs: rect, layers: {} }),
    layer: (i: number) => normalizeLayer({ ...defaultLayer(i), mode: 'line' as const, speed: 600, power: 80 }),
    imgLayer: () => defaultImageLayer(),
    device: d,
    ...(position ? { position } : {}),
  });

/** Box of every G1 move in G-code lines (modal G, X and Y carried over), start points included */
function burnBox(lines: string[]) {
  let x = NaN,
    y = NaN,
    g = 0;
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const add = () => {
    b.x0 = Math.min(b.x0, x);
    b.x1 = Math.max(b.x1, x);
    b.y0 = Math.min(b.y0, y);
    b.y1 = Math.max(b.y1, y);
  };
  for (const l of lines) {
    if (l.startsWith(';') || l.startsWith('$')) continue;
    const mg = /^G([01])\b/.exec(l),
      mx = /X(-?[\d.]+)/.exec(l),
      my = /Y(-?[\d.]+)/.exec(l);
    if (mg) g = +mg[1];
    if (!mx && !my) continue;
    if (g === 1) add();
    if (mx) x = +mx[1];
    if (my) y = +my[1];
    if (g === 1) add();
  }
  return b;
}

const gcode = async (d: Device, position?: { x: number; y: number }) => {
  const j = await job(d, position);
  return writeGCode(j, d, estimate(j.moves, d)).lines;
};

await test('front left (default) writes the work area as it is, Y pointing back', async () => {
  assert.deepEqual(originFlip(dev()), [false, false]);
  assert.deepEqual(burnBox(await gcode(dev())), { x0: 10, y0: 280, x1: 30, y1: 290 });
});

await test('rear left: Y is mirrored, the rectangle stays near the zero corner', async () => {
  assert.deepEqual(originFlip(dev('top-left')), [false, true]);
  assert.deepEqual(burnBox(await gcode(dev('top-left'))), { x0: 10, y0: 10, x1: 30, y1: 20 });
});

await test('rear right and front right mirror X', async () => {
  assert.deepEqual(burnBox(await gcode(dev('top-right'))), { x0: 370, y0: 10, x1: 390, y1: 20 });
  assert.deepEqual(burnBox(await gcode(dev('bottom-right'))), { x0: 370, y0: 280, x1: 390, y1: 290 });
});

await test('the job itself stays in app coordinates (preview, bounds)', async () => {
  const a = await job(dev()),
    b = await job(dev('top-left'));
  assert.deepEqual(b.bounds, a.bounds);
});

await test('Ruida and driver plugins are left alone (they have their own origin handling)', () => {
  assert.deepEqual(originFlip(dev('top-left', { fw: 'ruida' })), [false, false]);
  assert.deepEqual(originFlip(dev('top-right', { fw: 'plugin' })), [false, false]);
});

await test('with a rotary Y is the turn of the object: only X is mirrored', () => {
  const d = dev('top-right', { rotary: { ...newDevice({ fw: 'grbl' }).rotary, enabled: true, perRev: 10, objectDiam: 50 } });
  assert.deepEqual(originFlip(d), [true, false]);
});

await test('the frame runs around the mirrored job and returns to the mirrored start', async () => {
  const d = dev('top-left');
  const j = await job(d);
  const f = frameGCode(j, d, false, { x: 5, y: 295 })!;
  const ys = f.lines.filter((l) => /^G[01] X/.test(l)).map((l) => +/Y(-?[\d.]+)/.exec(l)![1]);
  // Corners at Y 10 and 20, the return move to app Y 295 = controller Y 5
  assert.ok(ys.slice(0, -1).every((y) => y === 10 || y === 20), ys.join(','));
  assert.equal(f.lines[f.returnAt!], 'G0 X5 Y5');
});

await test('jogging: app directions become the controller directions', () => {
  assert.deepEqual(jogLines(dev(), 0, 10, 1000), ['$J=G91 G21 Y10 F1000']);
  assert.deepEqual(jogLines(dev('top-left'), 0, 10, 1000), ['$J=G91 G21 Y-10 F1000']);
  assert.deepEqual(jogLines(dev('top-right'), 5, 0, 1000), ['$J=G91 G21 X-5 F1000']);
  assert.deepEqual(jogHoldLines(dev('top-left'), 0, 1, 1000, 20), ['$J=G91 G21 Y-20 F1000']);
});

await test('absolute moves (laser to the click position, camera, print and cut) go to the mirrored point', () => {
  assert.deepEqual(jogToLines(dev('top-left'), 10, 20, 3000), ['$J=G90 G21 X10 Y280 F3000']);
  assert.deepEqual(jogToLines(dev('top-right'), 10, null, 3000), ['$J=G90 G21 X390 F3000']);
  assert.deepEqual(moveToLines(dev('top-left'), 10, 20), ['G0 X10.000 Y280.000']);
  assert.deepEqual(moveToLines(dev(), 10, 20), ['G0 X10.000 Y20.000']);
});

await test('the controller zero is the chosen corner in app coordinates', () => {
  assert.deepEqual(machineZero(dev()), { x: 0, y: 0 });
  assert.deepEqual(machineZero(dev('top-left')), { x: 0, y: H });
  assert.deepEqual(machineZero(dev('top-right')), { x: W, y: H });
  assert.deepEqual(toMachine(dev('top-left'), toMachine(dev('top-left'), { x: 12, y: 34 })), { x: 12, y: 34 });
});

await test('end of job „to origin“ and a custom position are controller coordinates', () => {
  const d = dev('top-left');
  const from = (p: { x: number; y: number }) => toMachine(d, p);
  assert.deepEqual(finishPosition({ finishMode: 'origin', startFrom: 'absolute' }, { x: 0, y: H }, from), { x: 0, y: H });
  assert.deepEqual(finishPosition({ finishMode: 'custom', finishX: 50, finishY: 40, startFrom: 'absolute' }, { x: 0, y: H }, from), { x: 50, y: H - 40 });
});

await test('user origin: the job is anchored at the controller work zero', async () => {
  // Job origin top left (0) on a rear-left machine: the job grows to the right and to the front, X and Y ≥ 0
  const b = burnBox(await gcode(dev('top-left', { startFrom: 'user', jobOrigin: 0 })));
  assert.deepEqual(b, { x0: 0, y0: 0, x1: 20, y1: 10 });
});

await test('current position: reported position and output agree', async () => {
  const d = dev('top-left', { startFrom: 'current', jobOrigin: 0 });
  // The controller reports work position X 100, Y 50 (50 mm in front of the rear edge) = app 100, 250
  const pos = flipPosition([100, 50, 0], { fx: false, fy: true, w: W, h: H });
  assert.deepEqual(pos, [100, 250, 0]);
  const b = burnBox(await gcode(d, { x: pos[0], y: pos[1] }));
  // The job's top left corner starts at the head and grows towards the front (+Y on this controller)
  assert.deepEqual(b, { x0: 100, y0: 50, x1: 120, y1: 60 });
});

await test('status reports are mirrored into app coordinates, the work offset stays as reported', () => {
  const flip = { fx: false, fy: true, w: W, h: H };
  const wco: WorkOffset = { v: [0, 0, 0], known: false };
  let st = parseStatus('<Idle|MPos:150.000,120.000,0.000|FS:0,0|WCO:100.000,80.000,0.000>', emptyStatus(), wco, flip);
  assert.deepEqual(wco.v, [100, 80, 0]);
  assert.deepEqual(st.mpos, [150, 180, 0]);
  assert.deepEqual(st.wpos, [50, 260, 0]);
  // A report without a position keeps the last one, not mirrored twice
  st = parseStatus('<Run|FS:600,800>', st, wco, flip);
  assert.deepEqual(st.mpos, [150, 180, 0]);
  // Without flip nothing changes
  const plain = parseStatus('<Idle|MPos:150.000,120.000,0.000>', emptyStatus(), { v: [0, 0, 0], known: false });
  assert.deepEqual(plain.mpos, [150, 120, 0]);
});

if (failed) {
  console.log(`${failed} test(s) failed`);
  process.exit(1);
}
console.log('all origin tests passed');
