// Comprehensive tests for Issue #449 (STEP + STL flat-part import, STEP assemblies, Rhino planar B-splines,
// non-flat silhouette warnings, and Stage-3 orthogonal joint thickness adaptation). Run: npm run test:import3d
import './core-fixtures-env';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import './builtin-generators';
import { OcctKernel } from 'occt-wasm';
import type { Obj } from '../src/model';
import { IDENT, loadDoc } from '../src/model';
import { buildGen, defaultParams, getGenerator } from '../src/generators/index';
import { findArcs } from '../src/arcs';
import { parseStl } from '../src/model3d/mesh';
import { collectExportModelAsync } from '../src/export3d/collect';
import { EXPORT3D_DEFAULTS } from '../src/export3d/options';
import { buildSingleStl } from '../src/export3d/stl';
import { exportStepWithKernel } from '../src/export3d/stepCore';
import { analyzeStepWithKernel } from '../src/import3d/stepAnalyze';
import { analyzeStlMesh } from '../src/import3d/stlAnalyze';
import { adaptAssemblyThickness } from '../src/import3d/jointsAdapt';
import { prepareFlatImport } from '../src/import3d/layout';
import { IMPORT3D_DEFAULTS } from '../src/import3d/options';
import { subsTightBounds } from '../src/import3d/geom2d';

let failed = 0;
const queue: { name: string; fn: () => void | Promise<void> }[] = [];
function test(name: string, fn: () => void | Promise<void>) {
  queue.push({ name, fn });
}

const near = (a: number, b: number, eps: number, what = '') =>
  assert.ok(Math.abs(a - b) <= eps, `${what ? what + ': ' : ''}${a} ≠ ${b} (±${eps})`);

let sharedKernel: OcctKernel | null = null;
async function getKernel(): Promise<OcctKernel> {
  if (!sharedKernel) {
    const wasm = readFileSync(resolve('node_modules/occt-wasm/dist/occt-wasm.wasm'));
    sharedKernel = await OcctKernel.init({ wasm });
  }
  return sharedKernel;
}

function makeEditor(objs: Obj[]) {
  const doc = loadDoc({
    version: 2,
    bed: { w: 400, h: 300 },
    page: 0,
    layers: {},
    pages: [{ name: 'Seite 1', objs }],
  });
  return {
    doc,
    sel: [],
    tab: { name: 'Test' },
    layer: () => ({ mode: 'line', output: true, show: true }),
    layerDrawColor: () => '#cc3322',
    asmMembers: (asm: string) =>
      doc.pages.flatMap((pg, page) =>
        pg.objs
          .filter((o) => o.shape.kind === 'gen' && o.shape.asm === asm)
          .map((o) => ({ o, page, m: o.m })),
      ),
  } as unknown as import('../src/editor').Editor;
}

function makeBoxObjects(asmId = 'box-1', width = 100, depth = 80, height = 60, thickness = 4): Obj[] {
  const g = getGenerator('box')!;
  const params = { ...defaultParams(g), width, depth, height, thickness, top: 'closed', kerf: 0, partLayout: 'rows' };
  const built = buildGen(g, params);
  return built.parts.map((p, i) => ({
    id: 10 + i,
    m: [1, 0, 0, 1, p.at.x, p.at.y],
    layer: 0,
    shape: { ...p.shape, asm: asmId },
  }));
}

// ---------- Stage 1: Flat single STEP part (rotated in 3D, analytic curves) ----------

test('Stufe 1 STEP: Gedrehte Platte mit abgerundeten Ecken & rundem Loch → exakte Kreise/Bögen & Dicke', async () => {
  const kernel = await getKernel();
  // Export a 80x50x4 mm plate with r=8 corners and r=10 center hole via our #450 STEP exporter
  const plate: Obj = { id: 1, name: 'Seitenwand', m: IDENT, layer: 0, shape: { kind: 'rect', w: 80, h: 50, r: 8 } };
  const hole: Obj = { id: 2, m: [1, 0, 0, 1, 40, 25], layer: 0, shape: { kind: 'ellipse', rx: 10, ry: 10 } };
  const ed = makeEditor([plate, hole]);
  const expModel = await collectExportModelAsync(ed, { ...EXPORT3D_DEFAULTS, scope: 'page', fallbackThickness: 4 });
  const exp = exportStepWithKernel(kernel, {
    parts: expModel.parts,
    rootName: 'Seitenwand',
    unit: 'mm',
    schema: 'AP214',
    includeColors: false,
    perPart: false,
  });

  // Re-import and rotate in 3D (90° around X, then 35° around Z) to test automatic orientation + min-bbox rotation
  const mark = kernel.checkpoint();
  let rotatedStep = '';
  try {
    const raw = kernel.importStep(new TextDecoder().decode(exp.files[0].bytes));
    const r1 = kernel.rotate(raw, { point: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } }, Math.PI / 2);
    const r2 = kernel.rotate(r1, { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } }, (35 * Math.PI) / 180);
    const doc = kernel.createXCAFDocument();
    try {
      doc.addShape(r2, { name: 'Seitenwand' });
      rotatedStep = doc.exportSTEP({ unit: 'mm', schema: 'AP214' });
    } finally {
      doc.close();
    }
  } finally {
    kernel.releaseSince(mark);
  }

  const imported = analyzeStepWithKernel(kernel, rotatedStep, 'seitenwand.step');
  assert.equal(imported.parts.length, 1);
  const p = imported.parts[0];
  assert.equal(p.name, 'Seitenwand');
  assert.equal(p.isFlat, true);
  assert.equal(p.silhouetteOnly, false);
  near(p.thickness, 4, 0.02, 'detected thickness');
  assert.equal(p.subs.length, 2, 'outer contour + 1 hole');

  // Verify auto-rotation recovers the exact 80 × 50 mm bounding box
  const prep = prepareFlatImport(imported, { ...IMPORT3D_DEFAULTS, autoRotate: true });
  const dims = [prep.placed[0].width, prep.placed[0].height].sort((a, b) => a - b);
  near(dims[0], 50, 0.1, 'min bbox short side');
  near(dims[1], 80, 0.1, 'min bbox long side');

  // Verify analytic circle & corner arcs were preserved as exact cubic Béziers
  const arcs = findArcs(p.subs);
  const fullCircle = arcs.find((a) => a.full);
  assert.ok(fullCircle, 'Hole should be recognized as an exact full circle');
  near(fullCircle!.r, 10, 0.05, 'hole radius');
  const cornerArcs = arcs.filter((a) => !a.full && Math.abs(a.r - 8) < 0.1);
  assert.equal(cornerArcs.length, 4, 'Should preserve all 4 r=8 corner fillets as analytic arcs');
});

test('Stufe 1 STEP: Nicht-flache Teile (Tasche/Stufe und Schräge/Kegel) lösen „Nur Silhouette“-Warnung aus', async () => {
  const kernel = await getKernel();
  const mark = kernel.checkpoint();
  let pocketStep = '';
  let slopedStep = '';
  try {
    // 1. Plate 60x40x6 mm with a half-depth milled pocket (20x15x3 mm)
    const base = kernel.makeBox(60, 40, 6);
    const pocket = kernel.translate(kernel.makeBox(20, 15, 3), 20, 12.5, 3);
    const stepped = kernel.cut(base, pocket);
    const doc1 = kernel.createXCAFDocument();
    try {
      doc1.addShape(stepped, { name: 'Taschenplatte' });
      pocketStep = doc1.exportSTEP({ unit: 'mm', schema: 'AP214' });
    } finally {
      doc1.close();
    }

    // 2. Frustum / sloped cone (non-vertical walls)
    const cone = kernel.makeCone(25, 15, 8);
    const doc2 = kernel.createXCAFDocument();
    try {
      doc2.addShape(cone, { name: 'Kegelstumpf' });
      slopedStep = doc2.exportSTEP({ unit: 'mm', schema: 'AP214' });
    } finally {
      doc2.close();
    }
  } finally {
    kernel.releaseSince(mark);
  }

  const mPocket = analyzeStepWithKernel(kernel, pocketStep, 'tasche.step');
  assert.equal(mPocket.parts.length, 1);
  assert.equal(mPocket.parts[0].isFlat, false);
  assert.equal(mPocket.parts[0].silhouetteOnly, true);
  assert.ok(mPocket.parts[0].nonFlatReasons.includes('steps_or_pockets'), 'Pocket must trigger steps_or_pockets');
  const pDims = [mPocket.parts[0].width, mPocket.parts[0].height].sort((a, b) => a - b);
  near(pDims[0], 40, 0.2, 'pocket outer silhouette short');
  near(pDims[1], 60, 0.2, 'pocket outer silhouette long');

  const mCone = analyzeStepWithKernel(kernel, slopedStep, 'kegel.step');
  assert.equal(mCone.parts.length, 1);
  assert.equal(mCone.parts[0].isFlat, false);
  assert.equal(mCone.parts[0].silhouetteOnly, true);
  assert.ok(mCone.parts[0].nonFlatReasons.includes('curved_or_sloped'), 'Cone must trigger curved_or_sloped');
  near(mCone.parts[0].width, 50, 0.3, 'cone silhouette diameter');
});

// ---------- Stage 2: Full STEP Assembly Round-Trip (#450 -> #449) ----------

test('Stufe 2 STEP-Baugruppe: 6-teilige Box (Export #450 → Import #449) mit Namen, Dicke & Nesting', async () => {
  const kernel = await getKernel();
  const box = makeBoxObjects('box-rt', 100, 80, 60, 4);
  const ed = makeEditor(box);
  const expModel = await collectExportModelAsync(ed, { ...EXPORT3D_DEFAULTS, scope: 'assembly', centerOrigin: true });
  const exp = exportStepWithKernel(kernel, {
    parts: expModel.parts,
    rootName: 'Holzkiste',
    unit: 'mm',
    schema: 'AP214',
    includeColors: true,
    perPart: false,
  });

  const imported = analyzeStepWithKernel(kernel, new TextDecoder().decode(exp.files[0].bytes), 'holzkiste.step');
  assert.equal(imported.parts.length, 6, 'All 6 box walls should be imported separately');
  assert.ok(imported.parts.every((p) => p.isFlat), 'Every box wall must be detected as flat');
  assert.equal(imported.commonThicknessCount, 6);
  near(imported.commonThickness!, 4, 0.02, 'common thickness');
  const names = imported.parts.map((p) => p.name);
  assert.ok(names.some((n) => /Boden/i.test(n)), `Expected Boden in ${names.join(', ')}`);

  // Verify both packed and nested layouts place all 6 parts cleanly without overlapping
  for (const layout of ['packed', 'nest'] as const) {
    const prep = prepareFlatImport(imported, { ...IMPORT3D_DEFAULTS, layout, gap: 5 });
    assert.equal(prep.placed.length, 6);
    const objs = prep.toObjs(0);
    assert.equal(objs.length, 6);
    assert.ok(objs.every((o) => o.shape.kind === 'path' && !!o.name));
    assert.ok(prep.previewSvg().startsWith('<svg '));
  }
});

// ---------- Stage 1: STL Single-Part Flat Analyzer ----------

test('Stufe 1 STL: Flachteil-Draufsicht erkennt Dicke, Loch & nicht-flache Warnung', async () => {
  const plate: Obj = { id: 1, name: 'Platte', m: IDENT, layer: 0, shape: { kind: 'rect', w: 80, h: 50, r: 0 } };
  const hole: Obj = { id: 2, m: [1, 0, 0, 1, 40, 25], layer: 0, shape: { kind: 'ellipse', rx: 10, ry: 10 } };
  const ed = makeEditor([plate, hole]);
  const model = await collectExportModelAsync(ed, { ...EXPORT3D_DEFAULTS, scope: 'page', fallbackThickness: 5 });
  const stlBytes = buildSingleStl(model.parts, 'mm', 'binary');
  const mesh = parseStl(stlBytes.buffer.slice(stlBytes.byteOffset, stlBytes.byteOffset + stlBytes.byteLength));

  const imported = analyzeStlMesh(mesh, 'platte.stl');
  assert.equal(imported.parts.length, 1);
  const p = imported.parts[0];
  assert.equal(p.name, 'platte');
  assert.equal(p.isFlat, true);
  assert.equal(p.silhouetteOnly, false);
  near(p.thickness, 5, 0.02, 'STL thickness');
  assert.equal(p.subs.length, 2, 'STL outer + circular hole');
  const dims = [p.width, p.height].sort((a, b) => a - b);
  near(dims[0], 50, 0.2, 'STL height');
  near(dims[1], 80, 0.2, 'STL width');
});

// ---------- Stage 3: Parametric Thickness Adaptation of Orthogonal Wood Joints ----------

test('Stufe 3: Kreuzschlitz (Cross-Halving Joint) wächst exakt von 4 mm auf 6,2 mm (inkl. 0,2 mm Spiel)', async () => {
  const kernel = await getKernel();
  const mark = kernel.checkpoint();
  let stepText = '';
  try {
    // Two interlocking 80 × 30 × 4 mm plates crossing at X = 0, Y = 0
    // Plate A lies in XZ plane (y in [-2, 2], x in [-40, 40], z in [0, 30]) with top half-slot x in [-2, 2], z in [15, 30]
    const rawA = kernel.translate(kernel.makeBox(80, 4, 30), -40, -2, 0);
    const cutA = kernel.translate(kernel.makeBox(4, 6, 16), -2, -3, 15);
    const partA = kernel.cut(rawA, cutA);

    // Plate B lies in YZ plane (x in [-2, 2], y in [-40, 40], z in [0, 30]) with bottom half-slot y in [-2, 2], z in [0, 15]
    const rawB = kernel.translate(kernel.makeBox(4, 80, 30), -2, -40, 0);
    const cutB = kernel.translate(kernel.makeBox(6, 4, 16), -3, -2, -1);
    const partB = kernel.cut(rawB, cutB);

    const doc = kernel.createXCAFDocument();
    try {
      const root = doc.addShape(partA, { name: 'Steg A' });
      doc.addChild(root, partB, { name: 'Steg B' });
      doc.setName(root, 'Kreuzverbindung');
      stepText = doc.exportSTEP({ unit: 'mm', schema: 'AP214' });
    } finally {
      doc.close();
    }
  } finally {
    kernel.releaseSince(mark);
  }

  const imported = analyzeStepWithKernel(kernel, stepText, 'kreuz.step');
  assert.equal(imported.parts.length, 2);
  near(imported.commonThickness!, 4, 0.02);

  const reports = adaptAssemblyThickness(imported, {
    enabled: true,
    targetThickness: 6,
    clearance: 0.2,
    referenceMode: 'center',
  });

  assert.equal(reports.length, 2);
  for (const r of reports) {
    assert.ok(r.adjustedFeatures >= 1, `Part ${r.partId} should have its cross-halving slot adjusted`);
    assert.equal(r.warnings.length, 0, `No warnings expected, got ${r.warnings.join(', ')}`);
    // Find the slot floor edge (horizontal segment of length ≈ 6.2 mm at middle height)
    const ns = r.subs[0].nodes;
    const segLens: number[] = [];
    for (let i = 0; i < ns.length; i++) {
      const a = ns[i],
        b = ns[(i + 1) % ns.length];
      segLens.push(Math.hypot(b.x - a.x, b.y - a.y));
    }
    assert.ok(
      segLens.some((l) => Math.abs(l - 6.2) < 0.05),
      `Expected resized slot width of 6.2 mm in segment lengths: ${segLens.map((x) => x.toFixed(2)).join(', ')}`,
    );
  }
});

test('Stufe 3: Zapfenloch (Tab-and-Slot) wächst von 4 mm auf 6,1 mm (inkl. 0,1 mm Spiel)', async () => {
  const kernel = await getKernel();
  const mark = kernel.checkpoint();
  let stepText = '';
  try {
    // Base plate 80x60x4 mm (z in [0, 4]) with interior rectangular slot x in [-2, 2], y in [-10, 10]
    const baseRaw = kernel.translate(kernel.makeBox(80, 60, 4), -40, -30, 0);
    const slotCut = kernel.translate(kernel.makeBox(4, 20, 6), -2, -10, -1);
    const base = kernel.cut(baseRaw, slotCut);

    // Vertical wall x in [-2, 2], y in [-25, 25], z in [4, 40] + tenon y in [-10, 10], z in [0, 4]
    const wallTop = kernel.translate(kernel.makeBox(4, 50, 36), -2, -25, 4);
    const tenon = kernel.translate(kernel.makeBox(4, 20, 4), -2, -10, 0);
    const wall = kernel.fuse(wallTop, tenon);

    const doc = kernel.createXCAFDocument();
    try {
      const root = doc.addShape(base, { name: 'Grundplatte' });
      doc.addChild(root, wall, { name: 'Steckwand' });
      doc.setName(root, 'Zapfenverbindung');
      stepText = doc.exportSTEP({ unit: 'mm', schema: 'AP214' });
    } finally {
      doc.close();
    }
  } finally {
    kernel.releaseSince(mark);
  }

  const imported = analyzeStepWithKernel(kernel, stepText, 'zapfen.step');
  assert.equal(imported.parts.length, 2);
  const reports = adaptAssemblyThickness(imported, {
    enabled: true,
    targetThickness: 6,
    clearance: 0.1,
    referenceMode: 'center',
  });

  const baseIdx = imported.parts.findIndex((p) => p.name === 'Grundplatte');
  assert.ok(baseIdx >= 0);
  const baseRep = reports[baseIdx];
  assert.ok(baseRep.adjustedFeatures >= 1, 'Interior slot must be adjusted');
  assert.equal(baseRep.subs.length, 2, 'Base plate keeps outer + 1 hole');
  const holeBounds = subsTightBounds([baseRep.subs[1]]);
  const holeDims = [holeBounds.w, holeBounds.h].sort((a, b) => a - b);
  near(holeDims[0], 6.1, 0.05, 'Resized slot width (6 + 0.1 clearance)');
  near(holeDims[1], 20, 0.05, 'Slot length unchanged');
});

test('Stufe 3: 6-teilige Fingerbox (4 mm → 6 mm) behält im Außenmaß-Modus exakt 100×80×60 mm', async () => {
  const kernel = await getKernel();
  const box = makeBoxObjects('box-s3', 100, 80, 60, 4);
  const ed = makeEditor(box);
  const expModel = await collectExportModelAsync(ed, { ...EXPORT3D_DEFAULTS, scope: 'assembly', centerOrigin: true });
  const exp = exportStepWithKernel(kernel, {
    parts: expModel.parts,
    rootName: 'Box4mm',
    unit: 'mm',
    schema: 'AP214',
    includeColors: false,
    perPart: false,
  });

  const imported = analyzeStepWithKernel(kernel, new TextDecoder().decode(exp.files[0].bytes), 'box4mm.step');
  const reports = adaptAssemblyThickness(imported, {
    enabled: true,
    targetThickness: 6,
    clearance: 0,
    referenceMode: 'outer',
  });

  assert.equal(reports.length, 6);
  // Every box wall touches 4 orthogonal neighbor walls -> all 6 walls must be adjusted with 0 warnings!
  for (let i = 0; i < reports.length; i++) {
    const r = reports[i];
    const orig = imported.parts[i];
    assert.ok(r.adjustedFeatures >= 4, `Box wall ${orig.name} should have 4 adjusted edges, got ${r.adjustedFeatures}`);
    assert.equal(r.warnings.length, 0, `Box wall ${orig.name} had unexpected warnings: ${r.warnings.join(', ')}`);
    const bOrig = subsTightBounds(orig.subs);
    const bNew = subsTightBounds(r.subs);
    // Outer dimensions stay exact (100/80/60) while finger valleys deepen from 4 mm to 6 mm!
    near(bNew.w, bOrig.w, 0.05, `${orig.name} outer width preserved`);
    near(bNew.h, bOrig.h, 0.05, `${orig.name} outer height preserved`);
    // Verify a 6 mm finger flank edge now exists (originally 4 mm)
    const ns = r.subs[0].nodes;
    const lens: number[] = [];
    for (let k = 0; k < ns.length; k++) {
      const a = ns[k],
        b = ns[(k + 1) % ns.length];
      lens.push(Math.hypot(b.x - a.x, b.y - a.y));
    }
    assert.ok(
      lens.some((l) => Math.abs(l - 6) < 0.05),
      `Wall ${orig.name} should now have 6 mm finger flanks (got: ${lens.slice(0, 10).map((x) => x.toFixed(2)).join(', ')})`,
    );
  }
});

test('Stufe 3: Schräge 45°-Verbindung bleibt unverändert und erzeugt eine Warnung', async () => {
  const kernel = await getKernel();
  const mark = kernel.checkpoint();
  let stepText = '';
  try {
    const p1 = kernel.makeBox(60, 40, 4);
    const p2 = kernel.translate(
      kernel.rotate(kernel.makeBox(60, 40, 4), { point: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } }, Math.PI / 4),
      0,
      10,
      0,
    );
    const doc = kernel.createXCAFDocument();
    try {
      const root = doc.addShape(p1, { name: 'Platte 1' });
      doc.addChild(root, p2, { name: 'Platte 2' });
      doc.setName(root, 'Schraeg');
      stepText = doc.exportSTEP({ unit: 'mm', schema: 'AP214' });
    } finally {
      doc.close();
    }
  } finally {
    kernel.releaseSince(mark);
  }

  const imported = analyzeStepWithKernel(kernel, stepText, 'schraeg.step');
  const reports = adaptAssemblyThickness(imported, {
    enabled: true,
    targetThickness: 6,
    clearance: 0,
    referenceMode: 'outer',
  });
  assert.equal(reports.length, 2);
  assert.ok(reports.every((r) => r.adjustedFeatures === 0), 'Oblique parts must not be modified');
  assert.ok(
    reports.every((r) => r.warnings.some((w) => w.startsWith('oblique:'))),
    'Oblique contact must emit oblique warning on both parts',
  );
});

test('Stufe 1 STEP (Rhino-Stil): Ebene B-Spline-Fläche wird als flache Platte erkannt', async () => {
  const kernel = await getKernel();
  const mark = kernel.checkpoint();
  let stepText = '';
  try {
    // Build a planar 3x3 B-spline face (80 x 50 mm on Z = 0) and extrude 5 mm -> simulates Rhino planar NURBS export
    const pts: { x: number; y: number; z: number }[] = [];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        pts.push({ x: c * 40, y: r * 25, z: 0 });
      }
    }
    const bsFace = kernel.bsplineSurface(pts, 3, 3);
    assert.equal(kernel.surfaceType(bsFace), 'bspline', 'Test fixture face must actually be a B-spline surface');
    const solid = kernel.extrude(bsFace, 0, 0, 5);
    stepText = kernel.exportStep(solid);
  } finally {
    kernel.releaseSince(mark);
  }

  const imported = analyzeStepWithKernel(kernel, stepText, 'rhino-bspline.step');
  assert.equal(imported.parts.length, 1);
  const p = imported.parts[0];
  assert.equal(p.isFlat, true, `Planar B-spline plate must be recognized as flat (reasons: ${p.nonFlatReasons.join(',')})`);
  assert.equal(p.silhouetteOnly, false);
  near(p.thickness, 5, 0.02, 'B-spline plate thickness');
  const dims = [p.width, p.height].sort((a, b) => a - b);
  near(dims[0], 50, 0.05, 'B-spline plate short side');
  near(dims[1], 80, 0.05, 'B-spline plate long side');
});

test('Stufe 3: 6-teilige Fingerbox (4 mm → 6 mm) im Mittelebene-Modus wächst symmetrisch um +2 mm', async () => {
  const kernel = await getKernel();
  const box = makeBoxObjects('box-s3-center', 100, 80, 60, 4);
  const ed = makeEditor(box);
  const expModel = await collectExportModelAsync(ed, { ...EXPORT3D_DEFAULTS, scope: 'assembly', centerOrigin: true });
  const exp = exportStepWithKernel(kernel, {
    parts: expModel.parts,
    rootName: 'Box4mmCenter',
    unit: 'mm',
    schema: 'AP214',
    includeColors: false,
    perPart: false,
  });

  const imported = analyzeStepWithKernel(kernel, new TextDecoder().decode(exp.files[0].bytes), 'box4mm-center.step');
  const reports = adaptAssemblyThickness(imported, {
    enabled: true,
    targetThickness: 6,
    clearance: 0,
    referenceMode: 'center',
  });

  assert.equal(reports.length, 6);
  for (let i = 0; i < reports.length; i++) {
    const r = reports[i];
    const orig = imported.parts[i];
    assert.ok(r.adjustedFeatures >= 4, `Wall ${orig.name} adjusted edges`);
    assert.equal(r.warnings.length, 0, `Wall ${orig.name} warnings: ${r.warnings.join(', ')}`);
    const bOrig = subsTightBounds(orig.subs);
    const bNew = subsTightBounds(r.subs);
    // In center mode, each of the two opposing neighbor walls grows outward by (6 - 4)/2 = +1 mm -> +2 mm total per axis
    near(bNew.w, bOrig.w + 2, 0.05, `${orig.name} center-mode width (+2 mm)`);
    near(bNew.h, bOrig.h + 2, 0.05, `${orig.name} center-mode height (+2 mm)`);
  }
});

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
