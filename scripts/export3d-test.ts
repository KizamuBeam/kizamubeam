// Tests for 3D export (STEP via occt-wasm + STL in pure TS). Run: npm run test:export3d
import './core-fixtures-env';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import './builtin-generators';
import { unzipSync, zipSync } from 'fflate';
import { OcctKernel } from 'occt-wasm';
import type { Obj, SubPath } from '../src/model';
import { IDENT, loadDoc } from '../src/model';
import { shapeSubs } from '../src/geom';
import { buildGen, defaultParams, getGenerator } from '../src/generators/index';
import { parseStl, meshInfo } from '../src/model3d/mesh';
import { solidBounds } from '../src/view3d/solids';
import type { ViewerArrangementSnapshot } from '../src/view3d/viewer';
import {
  cleanExport3dOptions,
  EXPORT3D_DEFAULTS,
  sanitizeFileName,
  uniqueFileNames,
  unitScale,
} from '../src/export3d/options';
import { contourToCurves } from '../src/export3d/curves';
import { collectExportModelAsync, listAssemblies } from '../src/export3d/collect';
import { buildPerPartStl, buildSingleStl } from '../src/export3d/stl';
import { exportStepWithKernel } from '../src/export3d/stepCore';

let failed = 0;
const queue: { name: string; fn: () => void | Promise<void> }[] = [];
function test(name: string, fn: () => void | Promise<void>) {
  queue.push({ name, fn });
}

const near = (a: number, b: number, eps: number, what = '') =>
  assert.ok(Math.abs(a - b) <= eps, `${what ? what + ': ' : ''}${a} ≠ ${b} (±${eps})`);

/** Build a minimal Editor-like object for headless export tests */
function makeEditor(objs: Obj[], sel: Obj[] = [], extraLayers: Record<number, { mode: 'line' | 'fill' | 'engrave'; output: boolean; show: boolean }> = {}) {
  const doc = loadDoc({
    version: 2,
    bed: { w: 400, h: 300 },
    page: 0,
    layers: {},
    pages: [{ name: 'Seite 1', objs }],
  });
  const layers = new Map<number, { mode: 'line' | 'fill' | 'engrave'; output: boolean; show: boolean; material?: string }>([
    [0, { mode: 'line', output: true, show: true }],
    [1, { mode: 'fill', output: true, show: true }], // engraving layer
    [2, { mode: 'line', output: false, show: true }], // stock layer (no output)
  ]);
  for (const [k, v] of Object.entries(extraLayers)) layers.set(Number(k), v);

  const ed = {
    doc,
    sel,
    tab: { name: 'Kiste-Test' },
    layer: (i: number) => layers.get(i) ?? { mode: 'line', output: true, show: true },
    layerDrawColor: (i: number) => (i === 0 ? '#cc3322' : '#2266cc'),
    asmMembers: (asm: string) =>
      doc.pages.flatMap((pg, page) =>
        pg.objs
          .filter((o) => o.shape.kind === 'gen' && o.shape.asm === asm)
          .map((o) => ({ o, page, m: o.m })),
      ),
  };
  return ed as unknown as import('../src/editor').Editor;
}

/** Generate a 6-part closed box assembly as canvas objects */
function makeBoxObjects(
  asmId = 'box-1',
  width = 100,
  depth = 80,
  height = 60,
  thickness = 4,
  startId = 10,
): Obj[] {
  const g = getGenerator('box')!;
  const params = { ...defaultParams(g), width, depth, height, thickness, top: 'closed', kerf: 0, partLayout: 'rows' };
  const built = buildGen(g, params);
  return built.parts.map((p, i) => ({
    id: startId + i,
    m: [1, 0, 0, 1, p.at.x, p.at.y],
    layer: 0,
    shape: { ...p.shape, asm: asmId },
  }));
}

// ---------- 1. Options & filename helpers ----------

test('Optionen bereinigen und Dateinamen eindeutig normalisieren', () => {
  const cleaned = cleanExport3dOptions({ format: 'bogus', unit: 'inch', fallbackThickness: 999, stepSchema: 'AP242' }, 4);
  assert.equal(cleaned.format, EXPORT3D_DEFAULTS.format);
  assert.equal(cleaned.unit, 'inch');
  assert.equal(cleaned.fallbackThickness, 50);
  assert.equal(cleaned.stepSchema, 'AP242');
  near(unitScale('mm'), 1, 1e-12);
  near(unitScale('cm'), 0.1, 1e-12);
  near(unitScale('inch'), 1 / 25.4, 1e-12);

  assert.equal(sanitizeFileName('Box / Rückwand: 1?'), 'Box _ Rückwand_ 1_');
  assert.equal(sanitizeFileName('CON'), 'CON_part');
  assert.deepEqual(uniqueFileNames(['Wand', 'Wand', 'Boden', 'Wand'], 'step'), [
    'Wand.step',
    'Wand_2.step',
    'Boden.step',
    'Wand_3.step',
  ]);
});

// ---------- 2. Analytic curve conversion ----------

test('Kurvenkonverter erkennt Kreise, Ellipsen, Eckenbögen und Béziers', () => {
  // Circle primitive
  const circ = contourToCurves(
    {
      sub: shapeSubs({ kind: 'ellipse', rx: 10, ry: 10 })[0],
      ellipse: { cx: 20, cy: 15, rx: 10, ry: 10, angle: 0 },
    },
    true,
  );
  assert.equal(circ.length, 1);
  assert.equal(circ[0].kind, 'circle');
  if (circ[0].kind === 'circle') {
    near(circ[0].r, 10, 1e-6);
    near(circ[0].c.x, 20, 1e-6);
  }

  // Ellipse primitive (rx !== ry)
  const ell = contourToCurves(
    {
      sub: shapeSubs({ kind: 'ellipse', rx: 12, ry: 6 })[0],
      ellipse: { cx: 0, cy: 0, rx: 12, ry: 6, angle: 0.3 },
    },
    true,
  );
  assert.equal(ell.length, 1);
  assert.equal(ell[0].kind, 'ellipse');

  // Rounded rectangle -> 4 straight edges + 4 analytic circular arcs
  const rrect = contourToCurves({ sub: shapeSubs({ kind: 'rect', w: 40, h: 30, r: 5 })[0] }, true);
  assert.equal(rrect.filter((s) => s.kind === 'line').length, 4);
  assert.equal(rrect.filter((s) => s.kind === 'arc').length, 4);

  // Non-circular cubic Bézier path -> preserves bezier segment
  const wave: SubPath = {
    closed: true,
    nodes: [
      { x: 0, y: 0, cout: { x: 10, y: 20 } },
      { x: 30, y: 0, cin: { x: 20, y: -15 } },
      { x: 30, y: 20 },
      { x: 0, y: 20 },
    ],
  };
  const waveSegs = contourToCurves({ sub: wave }, true);
  assert.ok(waveSegs.some((s) => s.kind === 'bezier'), 'cubic Bézier should stay a bezier segment');
});

// ---------- 3. Scope, filtering, flat layout & 3D arrangement ----------

test('Umfang Baugruppe vs. Auswahl vs. Seite, Gravuren & Rohplatten', async () => {
  const box = makeBoxObjects('box-a', 100, 80, 60, 4, 10);
  const engraveText: Obj = {
    id: 100,
    m: [1, 0, 0, 1, 10, 10],
    layer: 1, // fill layer (engrave)
    shape: { kind: 'rect', w: 15, h: 10, r: 0 },
  };
  const stockPlate: Obj = {
    id: 101,
    m: [1, 0, 0, 1, -20, -20],
    layer: 2, // output: false (stock)
    shape: { kind: 'rect', w: 300, h: 200, r: 0 },
  };
  const looseRect: Obj = {
    id: 102,
    name: 'Einzelplatte',
    m: [1, 0, 0, 1, 300, 20],
    layer: 0,
    shape: { kind: 'rect', w: 50, h: 30, r: 0 },
  };

  const edAll = makeEditor([...box, engraveText, stockPlate, looseRect], [box[0], box[1]]);
  const asms = listAssemblies(edAll);
  assert.equal(asms.length, 1);
  assert.equal(asms[0].partCount, 6);
  assert.equal(asms[0].selected, true);

  // Scope: assembly -> all 6 box parts, exact 100x80x60 centered at origin (Z = 0..60)
  const mAsm = await collectExportModelAsync(edAll, { ...EXPORT3D_DEFAULTS, scope: 'assembly', centerOrigin: true });
  assert.equal(mAsm.logicalPartCount, 6);
  assert.equal(mAsm.assemblyCount, 1);
  const bs = mAsm.parts.map((p) => solidBounds({ key: p.key, label: p.name, polys: p.polys, pose: p.pose, th: p.th }));
  const minX = Math.min(...bs.map((b) => b.min[0])),
    maxX = Math.max(...bs.map((b) => b.max[0]));
  const minY = Math.min(...bs.map((b) => b.min[1])),
    maxY = Math.max(...bs.map((b) => b.max[1]));
  const minZ = Math.min(...bs.map((b) => b.min[2])),
    maxZ = Math.max(...bs.map((b) => b.max[2]));
  near(minX, -50, 1e-4, 'minX');
  near(maxX, 50, 1e-4, 'maxX');
  near(minY, -40, 1e-4, 'minY');
  near(maxY, 40, 1e-4, 'maxY');
  near(minZ, 0, 1e-4, 'minZ');
  near(maxZ, 60, 1e-4, 'maxZ');

  // Scope: selection (strict!) -> only the 2 selected box walls
  const mSel = await collectExportModelAsync(edAll, { ...EXPORT3D_DEFAULTS, scope: 'selection' });
  assert.equal(mSel.logicalPartCount, 2);

  // Scope: page without stock -> 6 box parts + 1 loose plate (engrave + stock omitted)
  const mPage = await collectExportModelAsync(edAll, { ...EXPORT3D_DEFAULTS, scope: 'page', includeStock: false });
  assert.equal(mPage.logicalPartCount, 7);
  assert.equal(mPage.hasStock, true);
  assert.equal(mPage.usesFallbackThickness, true);

  // Scope: page WITH stock -> includes stock plate too
  const mPageStock = await collectExportModelAsync(edAll, { ...EXPORT3D_DEFAULTS, scope: 'page', includeStock: true });
  assert.equal(mPageStock.logicalPartCount, 8);
});

test('Flach nebeneinander legt alle Teile überlappungsfrei auf Z = 0..th', async () => {
  const box = makeBoxObjects('box-flat', 100, 80, 60, 4, 10);
  const ed = makeEditor(box);
  const flat = await collectExportModelAsync(ed, { ...EXPORT3D_DEFAULTS, scope: 'assembly', layout: 'flat', centerOrigin: true });
  assert.equal(flat.parts.length, 6);
  const boxes = flat.parts.map((p) => solidBounds({ key: p.key, label: p.name, polys: p.polys, pose: p.pose, th: p.th }));
  for (const b of boxes) {
    near(b.min[2], 0, 1e-5, 'flat minZ');
    near(b.max[2], 4, 1e-5, 'flat maxZ');
  }
  // Verify no pair of flat parts overlaps in XY
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i],
        b = boxes[j];
      const ox = Math.min(a.max[0], b.max[0]) - Math.max(a.min[0], b.min[0]);
      const oy = Math.min(a.max[1], b.max[1]) - Math.max(a.min[1], b.min[1]);
      assert.ok(ox <= 1e-3 || oy <= 1e-3, `Flache Teile ${i} und ${j} überlappen sich (${ox}×${oy})`);
    }
  }
});

test('Aktuelle 3D-Anordnung übernehmen blendet Teile aus und verschiebt sie', async () => {
  const box = makeBoxObjects('box-arr', 100, 80, 60, 4, 10);
  const ed = makeEditor(box);
  const base = await collectExportModelAsync(ed, { ...EXPORT3D_DEFAULTS, scope: 'assembly', centerOrigin: false });
  const hiddenKey = base.parts[0].partKey;
  const movedKey = base.parts[1].partKey;
  const beforeBounds = solidBounds({
    key: base.parts[1].key,
    label: base.parts[1].name,
    polys: base.parts[1].polys,
    pose: base.parts[1].pose,
    th: base.parts[1].th,
  });

  // Translation matrix +25 in Z (column-major Three.js Matrix4)
  const translateZ25 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 25, 1];
  const snap: ViewerArrangementSnapshot = {
    active: true,
    parts: new Map([
      [hiddenKey, { hidden: true, elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
      [movedKey, { hidden: false, elements: translateZ25 }],
    ]),
  };
  const arranged = await collectExportModelAsync(
    ed,
    { ...EXPORT3D_DEFAULTS, scope: 'assembly', useViewArrangement: true, centerOrigin: false },
    snap,
  );
  assert.equal(arranged.parts.length, 5);
  const moved = arranged.parts.find((p) => p.partKey === movedKey)!;
  const afterBounds = solidBounds({ key: moved.key, label: moved.name, polys: moved.polys, pose: moved.pose, th: moved.th });
  near(afterBounds.min[2] - beforeBounds.min[2], 25, 1e-5, 'moved Z shift');
});

// ---------- 4. STL Export & watertight round-trip ----------

test('STL (Binär & ASCII): wasserdicht (0 offene Kanten) und exakte Maße in mm, cm und inch', async () => {
  const box = makeBoxObjects('box-stl', 100, 80, 60, 4, 10);
  const ed = makeEditor(box);
  const model = await collectExportModelAsync(ed, { ...EXPORT3D_DEFAULTS, scope: 'assembly', centerOrigin: true });

  // Binary STL in mm
  const binMm = buildSingleStl(model.parts, 'mm', 'binary');
  const meshMm = parseStl(binMm.buffer.slice(binMm.byteOffset, binMm.byteOffset + binMm.byteLength));
  const infoMm = meshInfo(meshMm);
  assert.equal(infoMm.openEdges, 0, 'Binary STL box must be watertight (0 open edges)');
  near(infoMm.max[0] - infoMm.min[0], 100, 1e-3, 'STL mm width');
  near(infoMm.max[1] - infoMm.min[1], 80, 1e-3, 'STL mm depth');
  near(infoMm.max[2] - infoMm.min[2], 60, 1e-3, 'STL mm height');

  // Binary STL in cm & inch
  const binCm = buildSingleStl(model.parts, 'cm', 'binary');
  const infoCm = meshInfo(parseStl(binCm.buffer.slice(binCm.byteOffset, binCm.byteOffset + binCm.byteLength)));
  near(infoCm.max[0] - infoCm.min[0], 10, 1e-3, 'STL cm width');

  const binIn = buildSingleStl(model.parts, 'inch', 'binary');
  const infoIn = meshInfo(parseStl(binIn.buffer.slice(binIn.byteOffset, binIn.byteOffset + binIn.byteLength)));
  near(infoIn.max[0] - infoIn.min[0], 100 / 25.4, 1e-3, 'STL inch width');

  // ASCII STL contains 6 named solid blocks and parses cleanly with 0 open edges
  const asciiBytes = buildSingleStl(model.parts, 'mm', 'ascii');
  const asciiText = new TextDecoder().decode(asciiBytes);
  const solidBlocks = asciiText.match(/^solid\s+\S+/gm) ?? [];
  assert.equal(solidBlocks.length, 6, 'ASCII STL should contain 6 named solid blocks');
  const infoAscii = meshInfo(parseStl(asciiBytes.buffer.slice(asciiBytes.byteOffset, asciiBytes.byteOffset + asciiBytes.byteLength)));
  assert.equal(infoAscii.openEdges, 0, 'ASCII STL must be watertight');

  // Per-part STL + ZIP round-trip
  const perPart = buildPerPartStl(model.parts, 'mm', 'binary');
  assert.equal(perPart.length, 6);
  const zipEntries: Record<string, Uint8Array> = {};
  for (const f of perPart) zipEntries[f.name] = f.bytes;
  const unzipped = unzipSync(zipSync(zipEntries));
  assert.equal(Object.keys(unzipped).length, 6);
  for (const [name, bytes] of Object.entries(unzipped)) {
    assert.ok(name.endsWith('.stl'));
    const info = meshInfo(parseStl(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
    assert.equal(info.openEdges, 0, `Per-part STL ${name} must be watertight`);
  }
});

test('STL Platte mit rundem Loch: wasserdicht (0 offene Kanten)', async () => {
  const plate: Obj = { id: 1, name: 'Platte', m: IDENT, layer: 0, shape: { kind: 'rect', w: 80, h: 50, r: 6 } };
  const hole: Obj = { id: 2, m: [1, 0, 0, 1, 40, 25], layer: 0, shape: { kind: 'ellipse', rx: 10, ry: 10 } };
  const ed = makeEditor([plate, hole]);
  const model = await collectExportModelAsync(ed, { ...EXPORT3D_DEFAULTS, scope: 'page', fallbackThickness: 5 });
  assert.equal(model.parts.length, 1);
  const stl = buildSingleStl(model.parts, 'mm', 'binary');
  const info = meshInfo(parseStl(stl.buffer.slice(stl.byteOffset, stl.byteOffset + stl.byteLength)));
  assert.equal(info.openEdges, 0, 'Plate with hole STL must be watertight');
  near(info.max[0] - info.min[0], 80, 1e-2, 'plate width');
  near(info.max[1] - info.min[1], 50, 1e-2, 'plate height');
  near(info.max[2] - info.min[2], 5, 1e-3, 'plate thickness');
});

// ---------- 5. STEP Export & OCCT XCAF Round-Trip ----------

let sharedKernel: OcctKernel | null = null;
async function getKernel(): Promise<OcctKernel> {
  if (!sharedKernel) {
    const wasm = readFileSync(resolve('node_modules/occt-wasm/dist/occt-wasm.wasm'));
    sharedKernel = await OcctKernel.init({ wasm });
  }
  return sharedKernel;
}

/** Walk an imported XCAF document and collect leaf part names, colors and placed solids */
function collectXcafParts(kernel: OcctKernel, doc: ReturnType<OcctKernel['importXCAFFromSTEP']>) {
  const found: { name: string; hasColor: boolean; color: [number, number, number]; volume: number; bbox: ReturnType<OcctKernel['getBoundingBox']> }[] = [];

  const compose = (a: number[], b: number[]): number[] => {
    // Compose two 3x4 row-major affine transforms: a * b
    const out = new Array<number>(12);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        out[r * 4 + c] = a[r * 4 + 0] * b[0 * 4 + c] + a[r * 4 + 1] * b[1 * 4 + c] + a[r * 4 + 2] * b[2 * 4 + c];
      }
      out[r * 4 + 3] = a[r * 4 + 0] * b[3] + a[r * 4 + 1] * b[7] + a[r * 4 + 2] * b[11] + a[r * 4 + 3];
    }
    return out;
  };
  const ident = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

  const walk = (label: ReturnType<typeof doc.getRoots>[number], parentMat: number[]) => {
    const info = doc.getLabelInfo(label);
    const loc = doc.getLocation(label);
    const mat = loc.length === 12 ? compose(parentMat, loc) : parentMat;
    const proto = doc.getReferredLabel(label) ?? label;
    const protoInfo = proto === label ? info : doc.getLabelInfo(proto);
    const children = doc.getChildren(proto);
    if (children.length > 0) {
      for (const ch of children) walk(ch, mat);
    } else if (protoInfo.shapeHandle !== null) {
      const placed = kernel.transform(protoInfo.shapeHandle, mat);
      const solids = kernel.isSolid(placed) ? [placed] : kernel.getSubShapes(placed, 'solid');
      const volume = solids.reduce((sum, s) => sum + kernel.getVolume(s), 0);
      const bbox = kernel.getBoundingBox(placed);
      const name = info.name || protoInfo.name;
      const hasColor = info.hasColor || protoInfo.hasColor;
      const color = (info.hasColor ? info.color : protoInfo.color) as [number, number, number];
      found.push({ name, hasColor, color, volume, bbox });
    }
    if (info.shapeHandle !== null) kernel.release(info.shapeHandle);
    if (proto !== label && protoInfo.shapeHandle !== null) kernel.release(protoInfo.shapeHandle);
  };

  for (const root of doc.getRoots()) walk(root, ident);
  return found;
}

test('STEP AP214 & AP242 Round-Trip: 6-teilige Box mit Namen, Farben und exakten Maßen', async () => {
  const kernel = await getKernel();
  const box = makeBoxObjects('box-step', 100, 80, 60, 4, 10);
  const ed = makeEditor(box);
  const model = await collectExportModelAsync(ed, { ...EXPORT3D_DEFAULTS, scope: 'assembly', centerOrigin: true });

  for (const schema of ['AP214', 'AP242'] as const) {
    const res = exportStepWithKernel(kernel, {
      parts: model.parts,
      rootName: 'Holzkiste',
      unit: 'mm',
      schema,
      includeColors: true,
      perPart: false,
    });
    assert.equal(res.files.length, 1);
    assert.equal(res.notes.length, 0, `Unexpected STEP notes: ${res.notes.join(', ')}`);
    const stepText = new TextDecoder().decode(res.files[0].bytes);
    assert.ok(stepText.includes('ISO-10303-21;'), 'Valid STEP header');
    if (schema === 'AP242') assert.ok(stepText.includes('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING'), 'AP242 schema header');
    else assert.ok(stepText.includes('AUTOMOTIVE_DESIGN'), 'AP214 schema header');

    const mark = kernel.checkpoint();
    const doc = kernel.importXCAFFromSTEP(stepText);
    try {
      const parts = collectXcafParts(kernel, doc);
      assert.equal(parts.length, 6, `${schema}: should re-import 6 named solids`);
      const names = parts.map((p) => p.name);
      assert.ok(names.some((n) => /Boden/i.test(n)), `Expected Boden in ${names.join(', ')}`);
      assert.ok(parts.every((p) => p.volume > 1000), 'Every box wall must have positive volume');
      assert.ok(parts.every((p) => p.hasColor), 'Every part should carry XCAF color');

      const xmin = Math.min(...parts.map((p) => p.bbox.xmin));
      const xmax = Math.max(...parts.map((p) => p.bbox.xmax));
      const ymin = Math.min(...parts.map((p) => p.bbox.ymin));
      const ymax = Math.max(...parts.map((p) => p.bbox.ymax));
      const zmin = Math.min(...parts.map((p) => p.bbox.zmin));
      const zmax = Math.max(...parts.map((p) => p.bbox.zmax));
      near(xmax - xmin, 100, 0.05, `${schema} width`);
      near(ymax - ymin, 80, 0.05, `${schema} depth`);
      near(zmax - zmin, 60, 0.05, `${schema} height`);
      near(zmin, 0, 0.05, `${schema} zmin`);
    } finally {
      doc.close();
      kernel.releaseSince(mark);
    }
  }
});

test('STEP analytische Kurven: Platte mit abgerundeten Ecken & rundem Loch erzeugt echte Zylinderflächen', async () => {
  const kernel = await getKernel();
  const plate: Obj = { id: 1, name: 'Deckel', m: IDENT, layer: 0, shape: { kind: 'rect', w: 80, h: 50, r: 8 } };
  const hole: Obj = { id: 2, m: [1, 0, 0, 1, 40, 25], layer: 0, shape: { kind: 'ellipse', rx: 10, ry: 10 } };
  const ed = makeEditor([plate, hole]);
  const model = await collectExportModelAsync(ed, { ...EXPORT3D_DEFAULTS, scope: 'page', fallbackThickness: 5 });
  assert.equal(model.parts.length, 1);
  assert.ok(model.parts[0].exactIslands?.length === 1, 'Plate with hole should preserve exactIslands');

  const res = exportStepWithKernel(kernel, {
    parts: model.parts,
    rootName: 'Deckel',
    unit: 'mm',
    schema: 'AP214',
    includeColors: false,
    perPart: false,
  });
  assert.equal(res.notes.length, 0);
  const stepText = new TextDecoder().decode(res.files[0].bytes);
  // 4 rounded corners + 1 circular hole = 5 analytical CYLINDRICAL_SURFACE entities in STEP!
  const cylMatches = stepText.match(/CYLINDRICAL_SURFACE\s*\(/g) ?? [];
  assert.ok(cylMatches.length >= 5, `Expected >= 5 CYLINDRICAL_SURFACE entities (4 fillets + 1 hole), got ${cylMatches.length}`);

  const mark = kernel.checkpoint();
  try {
    const imported = kernel.importStep(stepText);
    const vol = kernel.getVolume(imported);
    // Expected volume: (80*50 - (4 - pi)*8^2 - pi*10^2) * 5
    const expectedVol = (80 * 50 - (4 - Math.PI) * 64 - Math.PI * 100) * 5;
    near(vol, expectedVol, 0.5, 'Analytic plate volume');
  } finally {
    kernel.releaseSince(mark);
  }
});

test('STEP Ausschnitt (Kerbe am Rand) nutzt sicheren Clipper-Fallback + Per-Part & Zoll-Einheit', async () => {
  const kernel = await getKernel();
  const box = makeBoxObjects('box-notch', 100, 80, 60, 4, 10);
  // Overlapping circle on the edge of the first wall -> creates a notch via Clipper cutPlate
  const notch: Obj = { id: 99, m: [1, 0, 0, 1, box[0].m[4], box[0].m[5]], layer: 0, shape: { kind: 'ellipse', rx: 6, ry: 6 } };
  const ed = makeEditor([...box, notch]);
  const model = await collectExportModelAsync(ed, { ...EXPORT3D_DEFAULTS, scope: 'assembly', centerOrigin: true });

  // Export in inches, per-part mode
  const res = exportStepWithKernel(kernel, {
    parts: model.parts,
    rootName: 'Kerbenbox',
    unit: 'inch',
    schema: 'AP214',
    includeColors: true,
    perPart: true,
  });
  assert.equal(res.files.length, 6);
  for (const f of res.files) {
    assert.ok(f.name.endsWith('.step'));
    const txt = new TextDecoder().decode(f.bytes);
    assert.ok(txt.includes("'INCH'"), `${f.name} should declare INCH length unit`);
    const mark = kernel.checkpoint();
    try {
      const sh = kernel.importStep(txt);
      assert.ok(kernel.getVolume(sh) > 100, `${f.name} must import as valid solid`);
    } finally {
      kernel.releaseSince(mark);
    }
  }
});

// Run queued tests sequentially and dispose OCCT kernel cleanly
for (const item of queue) {
  try {
    await item.fn();
    console.log(`ok   ${item.name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${item.name}\n${(e as Error).stack}`);
  }
}
if (sharedKernel) sharedKernel[Symbol.dispose]();
if (failed) {
  console.error(`${failed} Test(s) fehlgeschlagen`);
  process.exit(1);
}
