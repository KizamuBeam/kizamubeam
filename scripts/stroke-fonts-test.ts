// Tests for the bundled single-line fonts (Hershey, EMS, Relief SingleLine). Run: npm run test:stroke-fonts
import './core-fixtures-env';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import type { TextShape } from '../src/model';
const { STROKE_FAMILIES, isStrokeFont, loadStrokeFont, parseSvgFont, setStrokeFontSource, strokeFile, svgPathToOpentype, isStrokeOpentype } = await import('../src/strokeFonts');
const { loadFont, textToSubs, textGlyphRuns } = await import('../src/fonts');
const { buildJob, newDevice, MOVE_CUT } = await import('../src/gcode');
const { defaultImageLayer, defaultLayer, loadDoc } = await import('../src/model');

setStrokeFontSource(async (file) => readFileSync(`src/assets/stroke-fonts/${file}.svg`, 'utf8'));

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

const text = (font: string, s: string, extra: Partial<TextShape> = {}): TextShape => ({
  kind: 'text', text: s, font, size: 10, align: 'left', hSpace: 0, vSpace: 0, bold: false, italic: false, ...extra,
});

await test('SVG path data: relative commands, H/V, S and open subpaths', () => {
  const cmds = svgPathToOpentype('M155 213h367M606 0l-264 675h-4l-268 -675').commands;
  assert.deepEqual(cmds.map((c) => c.type), ['M', 'L', 'M', 'L', 'L', 'L']);
  assert.deepEqual([cmds[1].x, cmds[1].y], [522, 213]);
  assert.deepEqual([cmds[5].x, cmds[5].y], [70, 0]);
  const s = svgPathToOpentype('M0 0c10 0 20 10 20 20s10 20 20 20').commands;
  assert.equal(s[2].type, 'C');
  // Reflected control point of S: 2 × (20,20) − (20,10) = (20,30)
  assert.deepEqual([(s[2] as { x1: number }).x1, (s[2] as { y1: number }).y1], [20, 30]);
  assert.deepEqual(svgPathToOpentype('M0 0 L 10').commands.map((c) => c.type), ['M'], 'too few numbers end the path');
  assert.deepEqual(svgPathToOpentype('M0 0 L10 0 Z 5 5').commands.map((c) => c.type), ['M', 'L', 'Z'], 'stray numbers after Z');
});

await test('Every bundled file parses with Latin-1 letters incl. umlauts and ß', () => {
  const files = new Set(STROKE_FAMILIES.flatMap((f) => [f.regular, f.bold, f.italic, f.boldItalic].filter(Boolean) as string[]));
  assert.equal(files.size, 19);
  for (const file of files) {
    const d = parseSvgFont(readFileSync(`src/assets/stroke-fonts/${file}.svg`, 'utf8'));
    const have = new Set(d.glyphs.map((g) => g.unicode));
    for (const ch of 'AZaz09äöüÄÖÜß€!?.,') assert.ok(have.has(ch.codePointAt(0)!), `${file}: ${ch}`);
    assert.equal(d.unitsPerEm, 1000, file);
  }
});

await test('Relief SingleLine reads its kerning pairs', () => {
  const d = parseSvgFont(readFileSync('src/assets/stroke-fonts/ReliefSingleLine.svg', 'utf8'));
  assert.ok(d.kern.size > 1000, `pairs: ${d.kern.size}`);
  const av = d.kern.get(`${'A'.codePointAt(0)},${'V'.codePointAt(0)}`);
  assert.ok(av !== undefined && av < 0, `A/V kerning ${av}`);
});

await test('Family lookup, styles and slant', () => {
  assert.ok(isStrokeFont('Hershey Sans'));
  assert.ok(isStrokeFont('relief singleline'));
  assert.ok(!isStrokeFont('Roboto'));
  assert.deepEqual(strokeFile('Hershey Serif', true, true), { file: 'HersheySerifBoldItalic', slant: false });
  assert.deepEqual(strokeFile('Hershey Sans', true, false), { file: 'HersheySansMed', slant: false });
  assert.deepEqual(strokeFile('EMS Tech', false, true), { file: 'EMSTech', slant: true });
  assert.deepEqual(strokeFile('EMS Tech', true, false), { file: 'EMSTech', slant: false });
});

await test('Text in a single-line font gives open strokes, laid out like other fonts', async () => {
  const lf = await loadFont('Hershey Sans', false, false);
  assert.equal(lf.fallback, false);
  assert.ok(isStrokeOpentype(lf.font));
  const subs = textToSubs(text('Hershey Sans', 'LT'), lf.font);
  assert.ok(subs.length >= 4);
  assert.ok(subs.every((sp) => !sp.closed), 'L and T are open strokes');
  const xs = subs.flatMap((sp) => sp.nodes.map((n) => n.x));
  assert.ok(Math.max(...xs) > 5 && Math.max(...xs) < 20, 'two letters at 10 mm');
  // Unknown characters take the empty notdef glyph's advance instead of failing
  assert.ok(textToSubs(text('Hershey Sans', '汉L'), lf.font).length > 0);
  // PDF real text cannot carry open strokes
  assert.equal(textGlyphRuns(text('Hershey Sans', 'LT'), lf.font), null);
});

await test('Italic without its own file is slanted', async () => {
  const up = textToSubs(text('EMS Tech', 'I'), (await loadStrokeFont('EMS Tech', false, false))!);
  const it = textToSubs(text('EMS Tech', 'I', { italic: true }), (await loadStrokeFont('EMS Tech', false, true))!);
  const spread = (subs: typeof up) => {
    const xs = subs.flatMap((sp) => sp.nodes.map((n) => n.x));
    return Math.max(...xs) - Math.min(...xs);
  };
  assert.ok(spread(it) > spread(up) + 1, `${spread(it)} vs ${spread(up)}`);
});

await test('Embolden turns single-line strokes into closed outlines of the line width', async () => {
  const f = (await loadFont('Hershey Sans', false, false)).font;
  const subs = textToSubs(text('Hershey Sans', 'I', { embolden: { value: 0.5, unit: 'mm' } }), f);
  assert.ok(subs.length >= 1 && subs.every((sp) => sp.closed));
  const thin = textToSubs(text('Hershey Sans', 'I'), f);
  const xs = (s: typeof subs) => s.flatMap((sp) => sp.nodes.map((n) => n.x));
  const w = Math.max(...xs(subs)) - Math.min(...xs(subs));
  const w0 = Math.max(...xs(thin)) - Math.min(...xs(thin));
  assert.ok(Math.abs(w - w0 - 1) < 0.05, `width ${w} vs ${w0}`);
  // Weld has nothing to unite for open strokes and leaves them open
  assert.ok(textToSubs(text('Hershey Sans', 'II', { weld: true }), f).every((sp) => !sp.closed));
});

await test('Line layer: each stroke is lasered once as an open path', async () => {
  const obj = { id: 1, m: [1, 0, 0, 1, 20, 20] as [number, number, number, number, number, number], layer: 1, shape: text('Hershey Sans', 'L') };
  // Text frames are measured with a canvas; node has none
  globalThis.Path2D ??= class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} } as unknown as typeof Path2D;
  const createElement = document.createElement;
  document.createElement = (() => ({ getContext: () => ({ measureText: () => ({ width: 60 }) }) })) as unknown as typeof createElement;
  const job = await buildJob({
    doc: loadDoc({ bed: { w: 100, h: 100 }, objs: [obj], layers: {} }),
    layer: (i: number) => ({ ...defaultLayer(i), passes: 1, mode: 'line' as const }),
    imgLayer: () => defaultImageLayer(),
    device: { ...newDevice({ fw: 'fluidnc' }), startFrom: 'absolute' as const, returnHome: false },
  }).finally(() => { document.createElement = createElement; });
  const m = job.moves;
  let runs = 0;
  for (let i = 1; i < m.n; i++) if (m.cls[i] === MOVE_CUT && m.cls[i - 1] !== MOVE_CUT) runs++;
  // Hershey L: one vertical and one horizontal stroke
  assert.equal(runs, 2);
});

await test('Design check warns about single-line text on a fill layer, not on a line layer or when widened', async () => {
  const { checkStrokeTextOnFill } = await import('../src/check');
  await loadFont('Hershey Sans', false, false);
  const createElement = document.createElement;
  document.createElement = (() => ({ getContext: () => ({ measureText: () => ({ width: 60 }) }) })) as unknown as typeof createElement;
  try {
    const run = (mode: 'fill' | 'line', extra: Partial<TextShape> = {}) => {
      const out: { key: string }[] = [];
      const obj = { id: 7, m: [1, 0, 0, 1, 20, 20] as [number, number, number, number, number, number], layer: 1, shape: text('Hershey Sans', 'Hi', extra) };
      checkStrokeTextOnFill({ objs: [obj], bed: { w: 100, h: 100 }, layer: (i: number) => ({ ...defaultLayer(i), mode }) } as never, out as never);
      return out.map((o) => o.key);
    };
    assert.deepEqual(run('fill'), ['stroke-fill:7']);
    assert.deepEqual(run('line'), []);
    assert.deepEqual(run('fill', { embolden: { value: 0.3, unit: 'mm' } }), []);
  } finally {
    document.createElement = createElement;
  }
});

await test('Raster fill: nonzero rule keeps counters open and fills overlapping contours', async () => {
  const { fillNonzero } = await import('../src/textCenterline');
  const sq = (x0: number, y0: number, x1: number, y1: number, rev = false) => {
    const p = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    return rev ? p.reverse() : p;
  };
  const ringG = fillNonzero([sq(0, 0, 10, 10), sq(3, 3, 7, 7, true)], 10, 10);
  assert.equal(ringG[5 * 10 + 5], 255, 'counter stays empty');
  assert.equal(ringG[1 * 10 + 1], 0, 'stroke is ink');
  const overlap = fillNonzero([sq(0, 0, 6, 6), sq(4, 4, 10, 10)], 10, 10);
  assert.equal(overlap[5 * 10 + 5], 0, 'overlap of two same-direction contours is ink');
});

await test('Centre line turns outline letters into single strokes', async () => {
  const opentype = (await import('opentype.js')).default;
  const buf = readFileSync('node_modules/@fontsource/roboto/files/roboto-latin-400-normal.woff');
  const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const outline = textToSubs(text('Roboto', 'l'), font);
  assert.ok(outline.every((sp) => sp.closed));
  const l = textToSubs(text('Roboto', 'l', { centerline: true }), font);
  assert.equal(l.length, 1);
  assert.ok(!l[0].closed);
  const ox = outline.flatMap((sp) => sp.nodes.map((n) => n.x));
  const oy = outline.flatMap((sp) => sp.nodes.map((n) => n.y));
  const mid = (Math.min(...ox) + Math.max(...ox)) / 2;
  for (const n of l[0].nodes) assert.ok(Math.abs(n.x - mid) < 0.1, `on the stem centre: ${n.x} vs ${mid}`);
  const ly = l[0].nodes.map((n) => n.y);
  // Ends reach close to the letter's ends (thinning alone stops half a stroke short)
  assert.ok(Math.min(...ly) - Math.min(...oy) < 0.25 && Math.max(...oy) - Math.max(...ly) < 0.25, `ends ${Math.min(...ly)}..${Math.max(...ly)} vs ${Math.min(...oy)}..${Math.max(...oy)}`);
  // o becomes one closed loop; the dot of i stays as a small ring
  const o = textToSubs(text('Roboto', 'o', { centerline: true }), font);
  assert.equal(o.length, 1);
  assert.ok(o[0].closed);
  const i = textToSubs(text('Roboto', 'i', { centerline: true }), font);
  assert.equal(i.length, 2, 'stem and dot');
  // Widened centre lines are closed outlines; PDF real text is off
  assert.ok(textToSubs(text('Roboto', 'l', { centerline: true, embolden: { value: 0.3, unit: 'mm' } }), font).every((sp) => sp.closed));
  assert.equal(textGlyphRuns(text('Roboto', 'l', { centerline: true }), font), null);
});

if (failed) {
  console.log(`\n${failed} test(s) failed`);
  process.exit(1);
}
console.log('\nall stroke font tests passed');
