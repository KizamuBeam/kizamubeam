// Analyzer plugins: manifest fields (accepts, imagePixels, scopes, context), the contract of their answer, the
// headless runner and check with the sample input and context, collecting the input from the editor (selection,
// page, document, image metadata and gray pixels), the estimate context only when declared, CSV and clipboard text,
// and the MCP tool, which reports and changes nothing.
// Aufruf: npm run test:plugins
import './core-fixtures-env';
const gl = globalThis as Record<string, unknown>;
const mem = new Map<string, string>([['kizamubeam.lang', 'de'], ['kizamubeam.electricityTariff', '0,3'], ['kizamubeam.electricityCurrency', 'EUR']]);
gl.localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const { setQuickJSWasm } = await import('../src/plugins/engine');
const qjs = readFileSync(new URL('../node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm', import.meta.url));
setQuickJSWasm(qjs.buffer.slice(qjs.byteOffset, qjs.byteOffset + qjs.byteLength));
const P = await import('../src/packs');
const { pluginTool, sampleInput } = await import('../src/plugins/tool');
const { runTool, checkPlugin, SAMPLE_CONTEXT } = await import('../src/plugins/headless');
const { checkAnalyzeResult, ContractError, fromBase64 } = await import('../src/plugins/contract');
const { initPlugins, getPluginTool } = await import('../src/plugins/registry');
const { inProcess } = await import('../src/plugins/client');
const { toolNeeds } = await import('../src/plugins/toolDialog');
const { analyzeTarget, analyzeContext, startScope, resultTsv, tableCsv } = await import('../src/plugins/analyzeDialog');
const { Editor } = await import('../src/editor');
const { History } = await import('../src/history');
const { newDoc, defaultLayer, translate, scale, IDENT } = await import('../src/model');
const { EDIT_TOOLS } = await import('../src/agentedit');
type Obj = import('../src/model').Obj;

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

/**
 * Analyzer: counts objects, lists them in a table (id, kind, layer, nodes or dpi), marks images below minDpi, shows
 * the estimated time and the electricity cost from the context; mode "gray" reports the pixels it got
 */
const REPORT = `globalThis.plugin = {
  apply({ params, scope, objects, layers }) {
    const est = host.context('estimate');
    const el = host.context('electricity');
    const rows = objects.map((o) => [o.id, o.kind, o.layer, o.image ? o.image.dpi : (o.subs || []).reduce((k, s) => k + s.nodes.length, 0)]);
    const marks = objects.filter((o) => o.image && o.image.dpi < params.minDpi).map((o) => ({ id: o.id, level: 'warn' }));
    const issues = marks.length ? [{ level: 'warn', code: 'low-dpi', values: { n: marks.length } }] : [];
    const info = [['objects', String(objects.length)], ['scope', scope], ['layers', layers.map((l) => l.name + ':' + l.layerType + ':' + l.interval).join(',')]];
    if (est) info.push(['time', { code: 'seconds', values: { s: est.seconds } }]);
    else issues.push({ level: 'warn', code: 'no-estimate' });
    if (el && el.tariff !== null && est && est.energy.kWh !== null) info.push(['cost', (est.energy.kWh * el.tariff).toFixed(5) + ' ' + el.currency]);
    if (params.mode === 'gray') {
      const img = objects.find((o) => o.image && o.image.gray);
      info.push(['gray', img ? img.image.gray.width + 'x' + img.image.gray.height : 'none']);
    }
    return { info, issues, table: { columns: ['id', 'kind', 'layer', 'value'], rows }, marks };
  },
};`;
/** Reads the estimate without checking for null: crashes when the app has none */
const CARELESS = `globalThis.plugin = { apply() { return { info: [['t', String(host.context('estimate').seconds)]] }; } };`;

const plugin = (id: string, type: string, code: string, params: unknown[], texts: Record<string, string>, extra: Record<string, unknown> = {}) => ({
  id, type, api: 1, runtime: 'js', code, sha256: sha(code), params, texts: { en: texts }, ...extra,
});
const reportTexts = {
  name: 'Report', desc: 'Counts objects', minDpi: 'Minimum dpi', mode: 'Mode', 'mode.plain': 'Plain', 'mode.gray': 'Gray', objects: 'Objects', scope: 'Scope', layers: 'Layers',
  time: 'Time', seconds: '{s} s', cost: 'Electricity', gray: 'Pixels', 'low-dpi': '{n} images below the minimum', 'no-estimate': 'Nothing to laser', id: 'Id', kind: 'Kind', layer: 'Layer', value: 'Value',
};
const reportParams = [
  { key: 'minDpi', type: 'number', min: 1, max: 2000, def: 100 },
  { key: 'mode', type: 'enum', options: [['plain', 'mode.plain'], ['gray', 'mode.gray']], def: 'plain' },
];
const reportPlugin = plugin('com.example.report', 'analyzer', REPORT, reportParams, reportTexts, {
  accepts: ['paths', 'images'], imagePixels: true, scopes: ['selection', 'page', 'document'], context: ['estimate', 'electricity'],
});
const pack = (plugins: unknown[]) => JSON.stringify({ format: 'kizamubeam-pack', formatVersion: 2, id: 'com.example.analyzers', version: '1.0.0', name: 'Analyzers', plugins });
const parse = (p: unknown) => P.parsePack(pack([p])).plugins[0];

await test('manifest: analyzer fields with defaults; refused on other types and when wrong', () => {
  const m = parse(reportPlugin);
  assert.equal(m.type, 'analyzer');
  assert.deepEqual([m.accepts, m.imagePixels, m.scopes, m.context], [['paths', 'images'], true, ['selection', 'page', 'document'], ['estimate', 'electricity']]);
  assert.ok(m.host?.includes('context'));
  const plain = parse(plugin('com.example.plain', 'analyzer', CARELESS, [], { name: 'Plain' }));
  assert.deepEqual([plain.accepts, plain.scopes, plain.imagePixels], [['paths'], ['selection'], undefined]);
  const bad = (extra: Record<string, unknown>, type = 'analyzer', re: RegExp = /ungültige Angabe/) =>
    assert.throws(() => parse(plugin('com.example.bad', type, CARELESS, [], { name: 'Bad' }, extra)), re, JSON.stringify(extra));
  bad({ accepts: [] });
  bad({ accepts: ['paths', 'sounds'] });
  bad({ scopes: 'page' });
  bad({ scopes: ['selection', 'world'] });
  bad({ imagePixels: true });
  bad({ accepts: ['paths', 'images'], imagePixels: 'yes' });
  bad({ accepts: ['paths'] }, 'pathtool');
  bad({ scopes: ['page'] }, 'imagefilter');
  bad({ imagePixels: false }, 'generator');
  bad({ context: ['material'] }, 'pathtool', /unbekannter Kontext/);
  bad({ context: ['estimate'] }, 'generator', /unbekannter Kontext/);
  bad({ context: ['weather'] }, 'analyzer', /unbekannter Kontext/);
  bad({ dialog: { version: 2, actions: [{ id: 'x', label: 'x' }] } }, 'analyzer', /nur bei Generatoren/);
  // Generators may read the electricity tariff
  const gen = `globalThis.plugin = { validate() { return []; }, generate() { return { parts: [] }; } };`;
  assert.deepEqual(parse(plugin('com.example.gen', 'generator', gen, [], { name: 'Gen' }, { context: ['electricity', 'material'] })).context, ['electricity', 'material']);
});

await test('contract: analyzer answers outside the contract are refused', () => {
  const ids = new Set(['a', 'b']);
  assert.deepEqual(checkAnalyzeResult({}, ids), { issues: [], info: [] });
  const ok = checkAnalyzeResult({ info: [['x', 'y']], table: { columns: ['a', { code: 'b' }], rows: [['1', 2.5], [{ code: 'c', values: { n: 1 } }, -3]] }, marks: [{ id: 'a', level: 'info' }] }, ids);
  assert.deepEqual(ok.table!.rows[0], ['1', 2.5]);
  assert.deepEqual(ok.marks, [{ id: 'a', level: 'info' }]);
  for (const v of [
    { table: { columns: ['a'], rows: [['1', '2']] } },
    { table: { columns: [], rows: [] } },
    { table: { columns: Array(13).fill('c'), rows: [] } },
    { table: { columns: ['a'], rows: Array(1001).fill(['x']) } },
    { table: { columns: ['a'], rows: [[NaN]] } },
    { table: { columns: ['a'], rows: [[null]] } },
    { marks: [{ id: 'z', level: 'warn' }] },
    { marks: [{ id: 'a', level: 'fatal' }] },
    { info: [['only one']] },
  ])
    assert.throws(() => checkAnalyzeResult(v, ids), ContractError, JSON.stringify(v).slice(0, 60));
});

await test('headless: the sample has paths and an image with gray pixels; context, table and marks come back translated', async () => {
  const m = parse(reportPlugin);
  const input = sampleInput('analyzer', m);
  assert.ok('scope' in input);
  assert.deepEqual(input.objects.map((o) => [o.id, o.kind, o.layer]), [['sample-a', 'path', 0], ['sample-b', 'path', 0], ['sample-image', 'image', 1]]);
  const img = input.objects[2].image!;
  assert.equal(fromBase64(img.gray!.data).length, 32 * 24);
  assert.ok(img.darkShare > 0 && img.darkShare < 1 && img.meanGray > 0 && img.dpi === 50.8);
  assert.deepEqual(input.layers.map((l) => [l.name, l.layerType, l.interval, l.material?.thickness]), [['Cut', 'cut', null, 3], ['Engrave', 'engrave', 0.1, 3]]);
  // Without imagePixels no gray; without images no image object
  assert.equal((sampleInput('analyzer', { accepts: ['paths', 'images'] }) as { objects: { image?: { gray?: unknown } }[] }).objects[2].image!.gray, undefined);
  assert.equal((sampleInput('analyzer') as { objects: unknown[] }).objects.length, 2);

  const s = await runTool(m, { minDpi: 100 });
  assert.deepEqual(s.info.slice(0, 2), [['Objects', '3'], ['Scope', 'selection']]);
  assert.match(s.info[2][1], /^Cut:cut:null,Engrave:engrave:0[.,]1$/);
  assert.equal(s.info[3][0], 'Time');
  assert.match(s.info[3][1], /^95[.,]4 s$/);
  assert.equal(s.info[4][0], 'Electricity');
  assert.match(s.info[4][1], /^0[.,]00126 EUR$/);
  assert.deepEqual(s.table!.columns, ['Id', 'Kind', 'Layer', 'Value']);
  assert.deepEqual(s.table!.rows[2], ['sample-image', 'image', 1, 50.8]);
  assert.deepEqual(s.marks, [{ id: 'sample-image', level: 'warn' }]);
  assert.equal(s.issues[0].msg, '1 images below the minimum');
  assert.deepEqual((await runTool(m, { mode: 'gray' })).info.at(-1), ['Pixels', '32x24']);
  // Contexts can be replaced (null: the app has none)
  const none = await runTool(m, {}, undefined, { context: { estimate: null } });
  assert.ok(none.issues.some((i) => i.code === 'no-estimate'));
  assert.equal(SAMPLE_CONTEXT.electricity && (SAMPLE_CONTEXT.electricity as { tariff: number }).tariff, 0.3);
});

await test('check: a good analyzer passes; one that crashes without context is reported', async () => {
  const good = await checkPlugin(parse(reportPlugin));
  assert.deepEqual(good.errors, []);
  assert.deepEqual(good.warnings, []);
  const careless = await checkPlugin(parse(plugin('com.example.careless', 'analyzer', CARELESS, [], { name: 'Careless', desc: 'x', t: 'Time' }, { context: ['estimate'] })));
  assert.match(careless.errors.join('\n'), /without context: .*seconds.* of null/);
  const silent = await checkPlugin(parse(plugin('com.example.silent', 'analyzer', 'globalThis.plugin = { apply() { return {}; } };', [], { name: 'Silent', desc: 'x' })));
  assert.match(silent.errors.join('\n'), /no info or table/);
});

await test('context: an analyzer reads only the context it declares', async () => {
  const peek = `globalThis.plugin = { apply() { let e = 'none'; try { e = JSON.stringify(host.context('estimate')); } catch (x) { e = String(x.message); } return { info: [['e', e]] }; } };`;
  const declared = parse(plugin('com.example.peek', 'analyzer', peek, [], { name: 'Peek' }, { context: ['electricity', 'estimate'] }));
  assert.match((await runTool(declared)).info[0][1], /"seconds":95[.,]4/);
  const undeclared = parse(plugin('com.example.peek2', 'analyzer', peek, [], { name: 'Peek' }, { context: ['electricity'] }));
  assert.equal((await runTool(undeclared)).info[0][1], 'host-bad-input');
});

// Editor without a window, like the other editor tests
const ed = Object.create(Editor.prototype) as import('../src/editor').Editor;
Object.assign(ed, {
  doc: newDoc(), sel: [], tool: 'select', history: new History(), listeners: new Set(), nodeSel: new Set(), nodeSets: new Map(), segmentSets: new Map(),
  handleSets: new Map(), clipboard: [], isolation: null, drag: null, draft: null, snapVer: 0, alignGuides: [], currentLayer: 0, activeLayer: 0, hint: '',
  view: { zoom: 1, ox: 0, oy: 0 }, canvas: { style: {}, setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) },
});
ed.redraw = ed.scheduleSave = ed.syncTextLinks = () => {};
for (const i of [0, 1, 2]) ed.doc.layers[i] = defaultLayer(i);
ed.doc.layers[1].mode = 'fill';
ed.doc.layers[1].interval = 0.08;
ed.doc.layers[2].name = 'Photo';
// A 4 × 2 px image: left half black, right half white, one transparent black pixel (counts as white)
ed.imagePixels = ((o: Obj) => {
  if (o.shape.kind !== 'image') return null;
  const rgba = new Uint8ClampedArray(4 * 2 * 4);
  for (let i = 0; i < 8; i++) {
    const v = i % 4 < 2 ? 0 : 255;
    rgba.set([v, v, v, i === 0 ? 0 : 255], i * 4);
  }
  return { rgba, w: 4, h: 2, scale: 1 };
}) as typeof ed.imagePixels;
const square: Obj['shape'] = { kind: 'path', subs: [{ closed: true, nodes: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] }] };
const image = { kind: 'image', asset: 'none', w: 40, h: 20, pxW: 400, pxH: 200, adjust: {} } as unknown as Obj['shape'];

await test('editor: selection with groups flattened, image metadata and gray, page and document scopes', async () => {
  const x = pluginTool(parse(reportPlugin), { id: 'com.example.analyzers', name: 'Analyzers' });
  const a: Obj = { id: 1, m: translate(100, 50), layer: 0, shape: square };
  const b: Obj = { id: 2, m: IDENT, layer: 1, shape: square };
  const pic: Obj = { id: 3, m: scale(0.5, 0.5), layer: 2, shape: image };
  const g: Obj = { id: 4, m: translate(20, 0), layer: 1, shape: { kind: 'group', children: [b, pic] } };
  const other: Obj = { id: 5, m: IDENT, layer: 0, shape: square };
  ed.doc.objs = [a, g];
  ed.doc.pages.push({ name: 'Seite 2', objs: [other] });
  ed.setSel([g]);
  const t1 = await analyzeTarget(ed, x, 'selection');
  assert.ok(typeof t1 !== 'string');
  assert.deepEqual(t1.input.objects.map((o) => [o.id, o.kind, o.layer]), [['2', 'path', 1], ['3', 'image', 2]]);
  assert.deepEqual(t1.input.objects[0].bounds, { x0: 20, y0: 0, x1: 30, y1: 10 }, 'world coordinates of a group child');
  assert.deepEqual(t1.input.objects[0].subs![0].nodes[0], { x: 20, y: 0 });
  const im = t1.input.objects[1].image!;
  assert.deepEqual([im.widthMm, im.heightMm, im.pxW, im.pxH, im.dpi], [20, 10, 400, 200, 508]);
  assert.equal(im.darkShare, 0.375, 'transparent pixels count as white');
  assert.equal(fromBase64(im.gray!.data).length, 8);
  assert.equal(t1.input.objects[1].subs, undefined);
  // Layer 1 fills, layer 2 is a line layer whose interval counts because an image lies on it
  assert.deepEqual(t1.input.layers.map((l) => [l.index, l.mode, l.layerType, l.interval, l.material]), [[1, 'fill', 'engrave', 0.08, null], [2, 'line', 'cut', ed.doc.layers[2].interval, null]]);
  assert.deepEqual(t1.tops, [{ page: 0, objs: [g] }]);
  const t2 = await analyzeTarget(ed, x, 'page');
  assert.ok(typeof t2 !== 'string');
  assert.deepEqual(t2.input.objects.map((o) => o.id), ['1', '2', '3']);
  assert.equal(t2.input.objects[0].page, undefined);
  const t3 = await analyzeTarget(ed, x, 'document');
  assert.ok(typeof t3 !== 'string');
  assert.deepEqual(t3.input.objects.map((o) => [o.id, o.page]), [['1', 0], ['2', 0], ['3', 0], ['5', 1]]);
  assert.equal(t3.input.scope, 'document');
  // An analyzer for paths only skips images; nothing selected falls back to the page scope
  const paths = pluginTool(parse({ ...reportPlugin, id: 'com.example.paths', accepts: undefined, imagePixels: undefined }), { id: 'p', name: 'p' });
  const t4 = await analyzeTarget(ed, paths, 'selection');
  assert.ok(typeof t4 !== 'string');
  assert.deepEqual(t4.input.objects.map((o) => o.id), ['2']);
  ed.setSel([]);
  assert.equal(startScope(ed, x), 'page');
  assert.equal(toolNeeds(ed, x), null, 'opens without a selection');
  const selOnly = pluginTool(parse({ ...reportPlugin, id: 'com.example.sel', scopes: undefined }), { id: 's', name: 's' });
  assert.match(toolNeeds(ed, selOnly) ?? '', /erst passende Objekte/);
  assert.equal(await analyzeTarget(ed, selOnly, 'selection'), 'Keine passenden Objekte zum Analysieren.');
  ed.doc.pages.pop();
  x.dispose();
  paths.dispose();
  selOnly.dispose();
});

await test('editor: the estimate is built only when declared; the electricity tariff comes from the settings', async () => {
  const a: Obj = { id: 21, m: translate(10, 10), layer: 0, shape: square };
  ed.doc.objs = [a];
  const with_ = pluginTool(parse(reportPlugin), { id: 'r', name: 'r' });
  const target = await analyzeTarget(ed, with_, 'page');
  assert.ok(typeof target !== 'string');
  const ctx = await analyzeContext(ed, with_, target);
  assert.deepEqual(Object.keys(ctx).sort(), ['electricity', 'estimate']);
  assert.deepEqual(ctx.electricity, { tariff: 0.3, currency: 'EUR' });
  const est = ctx.estimate as import('../src/plugins/context').EstimateContext;
  assert.ok(est && est.seconds > 0 && est.cutLength >= 40 - 1e-6, JSON.stringify(est));
  assert.deepEqual(est.layers.map((l) => l.layer), [0]);
  assert.equal(est.energy.currency, 'EUR');
  const without = pluginTool(parse({ ...reportPlugin, id: 'com.example.noest', context: ['electricity'] }), { id: 'n', name: 'n' });
  assert.deepEqual(Object.keys(await analyzeContext(ed, without, target)), ['electricity']);
  with_.dispose();
  without.dispose();
});

await test('dialog text: info and table as tab-separated text, the table as CSV with BOM and quotes', () => {
  const r = { info: [['A', '1'], ['B\tx', '2']] as [string, string][], table: { columns: ['Name', 'Price'], rows: [['Box, small', 1.5], ['Say "hi"', 2]] } };
  assert.equal(resultTsv(r), `A\t1\nB x\t2\n\nName\tPrice\nBox, small\t${(1.5).toLocaleString('de')}\nSay "hi"\t2\n`);
  assert.equal(tableCsv(r.table), '﻿Name,Price\r\n"Box, small",1.5\r\n"Say ""hi""",2\r\n');
});

await test('MCP: run_extension_tool runs an analyzer on ids or a scope and changes nothing', async () => {
  initPlugins((m) => inProcess(m.runtime, m.code, m.host ?? []));
  await P.installPack(pack([reportPlugin]));
  assert.equal(getPluginTool('com.example.report')?.type, 'analyzer');
  const tool = EDIT_TOOLS.find((t) => t.name === 'run_extension_tool')!;
  const a: Obj = { id: 31, m: IDENT, layer: 0, shape: square };
  const b: Obj = { id: 32, m: translate(20, 0), layer: 0, shape: square };
  ed.doc.objs = [a, b];
  ed.setSel([b]);
  const before = JSON.stringify(ed.doc);
  const pos = ed.history.position;
  const r = (await tool.run(ed, { tool: 'com.example.report', ids: [31] })) as { scope: string; info: [string, string][]; table: { rows: unknown[][] }; issues: unknown[] };
  assert.equal(r.scope, 'selection');
  assert.deepEqual(r.info[0], ['Objects', '1']);
  assert.deepEqual(r.table.rows, [['31', 'path', 0, 4]]);
  const all = (await tool.run(ed, { tool: 'com.example.report', scope: 'page' })) as { info: [string, string][] };
  assert.deepEqual(all.info[0], ['Objects', '2']);
  assert.equal(JSON.stringify(ed.doc), before, 'the document is unchanged');
  assert.deepEqual(ed.sel, [b], 'the selection is unchanged');
  assert.equal(ed.history.position, pos, 'no undo step');
  await assert.rejects(tool.run(ed, { tool: 'com.example.report', scope: 'selection' }), /ids/);
  for (const f of P.installedPacks().map((y) => y.file)) await P.removePack(f);
});

if (failed) {
  console.log(`${failed} Test(s) fehlgeschlagen`);
  process.exit(1);
}
console.log('Alle Tests bestanden');
process.exit(0);
