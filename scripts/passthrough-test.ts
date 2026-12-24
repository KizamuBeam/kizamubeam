// Tests for the pass-through mode (sections along the feed axis). Run: npm run test:passthrough
import './core-fixtures-env';
import { strict as assert } from 'node:assert';
import { buildJob, estimate, Job, newDevice, writeGCode } from '../src/gcode';
import { apply, defaultImageLayer, defaultLayer, Layer, mul, Obj, rotate, translate } from '../src/model';
import { fitTransform } from '../src/printcut';
import {
  crossObj, DEFAULT_PASS, expectedMarks, jobDesignBox, markCenters, maxLength, PassSettings, planSections, sectionJob, sectionMatrix, sectionOf,
} from '../src/passThrough';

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
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

const bed = { w: 600, h: 400 };
const device = { ...newDevice({ fw: 'fluidnc' }), startFrom: 'absolute' as const, returnHome: false };
const IDENT: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];

async function jobOf(objs: Obj[], layer: (i: number) => Layer = (i) => ({ ...defaultLayer(i), mode: 'line' }) as Layer): Promise<Job> {
  const doc = { bed, objs } as never;
  return buildJob({ doc, layer, imgLayer: () => defaultImageLayer(), device, only: null, position: null, forPreview: false, noPark: true });
}

/** Lasered length of a job's moves */
function burnLen(j: Job): number {
  const mv = j.moves;
  let len = 0;
  for (let i = 0; i < mv.n; i++) {
    if (!(mv.f[i] > 0 && mv.s[i] > 0)) continue;
    const ax = i ? mv.x[i - 1] : mv.x0,
      ay = i ? mv.y[i - 1] : mv.y0;
    len += Math.hypot(mv.x[i] - ax, mv.y[i] - ay);
  }
  return len;
}

const settings = (p: Partial<PassSettings> = {}): PassSettings => ({ ...DEFAULT_PASS, marks: false, ...p });

// A 500 × 1200 mm sign outline from design y = 20 (top of the bed) far down beyond the bed
const sign: Obj = { id: 1, m: [1, 0, 0, 1, 50, 20], layer: 0, shape: { kind: 'rect', w: 500, h: 1200, r: 0 } };

await test('Plan: 500 × 1200 mm on a 600 × 400 mm bed gives 4 sections of 380 mm', async () => {
  const job = await jobOf([sign]);
  const box = jobDesignBox(job, bed.h)!;
  near(box.x, 50, 1e-6);
  near(box.y, 20, 1e-6);
  near(box.h, 1200, 1e-6);
  const s = settings({ length: maxLength(box, settings(), bed) });
  near(s.length, 380);
  const p = planSections(box, s, bed);
  assert.equal(p.n, 4);
  assert.deepEqual(p.problems, []);
});

await test('Plan reports a window longer than the bed and a design wider than the bed', () => {
  const p = planSections({ x: 0, y: 20, w: 500, h: 1200 }, settings({ length: 390 }), bed);
  assert.ok(p.problems.some((x) => x.kind === 'window'));
  const q = planSections({ x: -10, y: 20, w: 700, h: 1200 }, settings({ length: 300 }), bed);
  assert.ok(q.problems.some((x) => x.kind === 'across'));
});

await test('Outline: sections together laser exactly the whole length, each inside the window', async () => {
  const job = await jobOf([sign]);
  const p = planSections(jobDesignBox(job, bed.h)!, settings({ length: 380 }), bed);
  let sum = 0;
  for (let k = 0; k < p.n; k++) {
    const sj = sectionJob(job, p, k, IDENT, bed.h);
    sum += burnLen(sj);
    assert.ok(sj.bounds, `section ${k + 1} empty`);
    assert.equal(sj.moves.f[0], 0, 'each section starts with a rapid to its first piece');
    // Window on the bed (y up): design y 20 … 400 → bed y 0 … 380
    assert.ok(sj.bounds!.y0 >= -1e-6 && sj.bounds!.y1 <= 380 + 1e-6, `section ${k + 1}: ${sj.bounds!.y0} … ${sj.bounds!.y1}`);
    assert.ok(sj.travel!.y0 >= -1e-6 && sj.travel!.y1 <= 400 + 1e-6);
  }
  near(sum, burnLen(job), 1e-6);
  near(sum, 2 * (500 + 1200), 1e-3);
});

await test('Each point of the design belongs to exactly one section (half-open borders)', () => {
  const p = planSections({ x: 0, y: 0, w: 10, h: 1000 }, settings({ length: 300 }), bed);
  assert.equal(p.n, 4);
  assert.equal(sectionOf(p, 0), 0);
  assert.equal(sectionOf(p, 299.999), 0);
  assert.equal(sectionOf(p, 300), 1);
  assert.equal(sectionOf(p, 999), 3);
  assert.equal(sectionOf(p, 2000), 3, 'clamped to the last');
  assert.equal(sectionOf(p, -5), 0, 'clamped to the first');
});

await test('Fill: every scan line is lasered in exactly one section, total length kept', async () => {
  const L = (i: number): Layer => ({ ...defaultLayer(i), mode: 'fill', interval: 0.5 } as Layer);
  const box: Obj = { id: 2, m: [1, 0, 0, 1, 100, 10], layer: 0, shape: { kind: 'rect', w: 40, h: 800, r: 0 } };
  const job = await jobOf([box], L);
  const p = planSections(jobDesignBox(job, bed.h)!, settings({ length: 300 }), bed);
  assert.equal(p.n, 3);
  let sum = 0;
  const ys = new Set<string>();
  for (let k = 0; k < p.n; k++) {
    const sj = sectionJob(job, p, k, IDENT, bed.h);
    sum += burnLen(sj);
    // Lines in machine coordinates moved back to the design: none may appear twice
    const sh = k * 300;
    const mv = sj.moves;
    for (let i = 0; i < mv.n; i++) {
      if (!(mv.f[i] > 0 && mv.s[i] > 0)) continue;
      const key = (bed.h - mv.y[i] + sh).toFixed(3);
      if (i && Math.abs(mv.y[i] - mv.y[i - 1]) < 1e-9) ys.add(`${key}:${k}`);
    }
  }
  near(sum, burnLen(job), 1e-6);
  const lines = new Map<string, number>();
  for (const s of ys) {
    const [y] = s.split(':');
    lines.set(y, (lines.get(y) ?? 0) + 1);
  }
  for (const [y, c] of lines) assert.equal(c, 1, `scan line at y ${y} in ${c} sections`);
});

await test('Opposite direction and X axis: sections land in the window at the end of the bed', async () => {
  // Design runs to the left beyond the bed, it ends at x 580
  const long: Obj = { id: 3, m: [1, 0, 0, 1, -620, 100], layer: 0, shape: { kind: 'rect', w: 1200, h: 100, r: 0 } };
  const job = await jobOf([long]);
  const s = settings({ axis: 'x', dir: -1 });
  const box = jobDesignBox(job, bed.h)!;
  s.length = Math.floor(maxLength(box, s, bed));
  assert.equal(s.length, 580);
  const p = planSections(box, s, bed);
  assert.equal(p.n, 3);
  assert.deepEqual(p.problems, []);
  let sum = 0;
  for (let k = 0; k < p.n; k++) {
    const sj = sectionJob(job, p, k, IDENT, bed.h);
    sum += burnLen(sj);
    assert.ok(sj.bounds!.x0 >= -1e-6 && sj.bounds!.x1 <= 580 + 1e-6, `section ${k + 1}: ${sj.bounds!.x0} … ${sj.bounds!.x1}`);
  }
  near(sum, burnLen(job), 1e-6);
});

await test('Registration crosses: lasered in their own section, found again after the push', async () => {
  const s = settings({ marks: true, length: 300, markInset: 6, markSize: 6, markGap: 5 });
  const box = { x: 50, y: 20, w: 400, h: 800 };
  const p = planSections(box, s, bed);
  assert.equal(p.n, 3);
  assert.deepEqual(p.problems, []);
  const m0 = markCenters(p, s, 0, bed);
  assert.equal(m0.length, 2);
  near(m0[0].y, 20 + 300 - 6);
  near(m0[0].x, 50 - 8);
  near(m0[1].x, 450 + 8);
  assert.equal(sectionOf(p, m0[0].y), 0);
  assert.equal(markCenters(p, s, 2, bed).length, 0, 'no crosses on the last section');
  // After the push they lie 6 mm before the window start (design y 20)
  const ex = expectedMarks(p, s, 0, IDENT, bed);
  near(ex[0].y, 14);
  // The crosses go through the job like any line and stay in their section
  const job = await jobOf([{ ...sign, shape: { kind: 'rect', w: 400, h: 800, r: 0 } }, ...m0.map((c, i) => crossObj(c, 6, 0, `X${i}`))]);
  const sj0 = sectionJob(job, p, 0, IDENT, bed.h);
  const sj1 = sectionJob(job, p, 1, IDENT, bed.h);
  near(burnLen(sj0), 2 * 300 + 400 + 4 * 6, 1e-3);
  near(burnLen(sj1), 2 * 300, 1e-3);
});

await test('Correction: a rotated, shifted push is measured and section 2 lands on the material', async () => {
  const s = settings({ marks: true, length: 300 });
  const p = planSections({ x: 50, y: 20, w: 400, h: 800 }, s, bed);
  // The material actually moved by the push plus a small rotation and offset (design coordinates)
  const err = mul(translate(0.8, -1.2), mul(translate(250, 20), mul(rotate((0.6 * Math.PI) / 180), translate(-250, -20))));
  const ex = expectedMarks(p, s, 0, IDENT, bed);
  const meas = ex.map((e) => apply(err, e.x, e.y));
  const fit = fitTransform(ex, meas, 'rigid')!;
  near(fit.max, 0, 1e-9);
  // A design point of section 2 must land where the material now carries it
  const pt = { x: 300, y: 500 };
  const nominal = { x: pt.x, y: pt.y - 300 };
  const onMaterial = apply(err, nominal.x, nominal.y);
  const M = sectionMatrix(p, 1, fit.m, bed.h);
  const q = apply(M, pt.x, bed.h - pt.y);
  near(q.x, onMaterial.x, 1e-6);
  near(bed.h - q.y, onMaterial.y, 1e-6);
});

await test('Section job writes valid G-code', async () => {
  const job = await jobOf([sign]);
  const p = planSections(jobDesignBox(job, bed.h)!, settings({ length: 380 }), bed);
  const sj = sectionJob(job, p, 2, IDENT, bed.h);
  const g = writeGCode(sj, device, estimate(sj.moves, device));
  assert.ok(g.lines.some((l) => /^G1 /.test(l)));
  assert.ok(!g.lines.some((l) => /NaN|Infinity/.test(l)));
  assert.ok(sj.hull.length >= 3);
});

if (failed) {
  console.log(`\n${failed} test(s) failed`);
  process.exit(1);
}
console.log('\nAll pass-through tests passed');
