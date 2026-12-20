// Scan-Versatz (Device.scanOffset, #631): Tabelle Geschwindigkeit → Versatz, jede Füll-/Bildzeile in ihrer
// Fahrtrichtung verschoben; Vorschau ohne Versatz. Aufruf: npm run test:scan-offset
import './core-fixtures-env';
import assert from 'node:assert/strict';

const { buildJob, newDevice, scanOffsetAt } = await import('../src/gcode');
const { sanitizeDevice } = await import('../src/packs');
const { defaultImageLayer, defaultLayer, loadDoc, normalizeLayer } = await import('../src/model');
type Device = import('../src/gcode').Device;
type Layer = import('../src/model').Layer;
type Obj = import('../src/model').Obj;
type Moves = import('../src/gcode').Moves;

const near = (a: number, b: number, msg: string, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} ≠ ${b}`);
// Gemessen an einem Ruida-CO₂-Laser aus LightBurns RD-Dateien: 0,4 mm + 0,002 mm je mm/s (Tabelle in mm/min)
const TABLE = { enabled: true, rows: [100, 200, 300, 400, 500].map((v) => ({ speed: v * 60, offset: 0.4 + 0.002 * v })) };
const mmS = (v: number) => v * 60;

// 1. Tabelle: linear dazwischen, außerhalb über die zwei nächsten Zeilen fortgesetzt
near(scanOffsetAt(TABLE, mmS(100)), 0.6, '100');
near(scanOffsetAt(TABLE, mmS(250)), 0.9, '250 (zwischen)');
near(scanOffsetAt(TABLE, mmS(350)), 1.1, '350 (zwischen)');
near(scanOffsetAt(TABLE, mmS(50)), 0.5, '50 (unter der ersten Zeile)');
near(scanOffsetAt(TABLE, mmS(800)), 2.0, '800 (über der letzten Zeile)');
const bent = { enabled: true, rows: [{ speed: 300, offset: 2 }, { speed: 100, offset: 1 }, { speed: 200, offset: 1.2 }] };
near(scanOffsetAt(bent, 150), 1.1, 'unsortierte Zeilen');
near(scanOffsetAt(bent, 50), 0.9, 'unten: Steigung der zwei ersten');
near(scanOffsetAt(bent, 400), 2.8, 'oben: Steigung der zwei letzten');
near(scanOffsetAt({ enabled: true, rows: [{ speed: 100, offset: 0.7 }] }, 400), 0.7, 'eine Zeile = konstant');
near(scanOffsetAt({ enabled: true, rows: [{ speed: 100, offset: 0.5 }, { speed: 100, offset: 0.9 }, { speed: 200, offset: 1 }] }, 150), 0.75, 'doppelte Geschwindigkeit');
// #637: außerhalb der Tabelle wird weiter linear fortgesetzt, das Ergebnis aber auf ±20 mm begrenzt
const steep = { enabled: true, rows: [{ speed: 6000, offset: 1 }, { speed: 12000, offset: 11 }] };
near(scanOffsetAt(steep, 15000), 16, 'steil, noch unter der Grenze');
assert.equal(scanOffsetAt(steep, 60000), 20, 'oben begrenzt');
assert.equal(scanOffsetAt(steep, 600), -8, 'unter der ersten Zeile: Vorzeichenwechsel bleibt linear');
assert.equal(scanOffsetAt({ enabled: true, rows: [{ speed: 6000, offset: -1 }, { speed: 12000, offset: -11 }] }, 60000), -20, 'unten begrenzt');
assert.equal(scanOffsetAt({ enabled: true, rows: [{ speed: 6000, offset: 99 }] }, 6000), 20, 'eine Zeile über der Grenze (alte gespeicherte Geräte)');
assert.equal(scanOffsetAt({ ...TABLE, enabled: false }, mmS(100)), 0, 'aus');
assert.equal(scanOffsetAt({ enabled: true, rows: [] }, mmS(100)), 0, 'leer');
assert.equal(scanOffsetAt(undefined, mmS(100)), 0, 'fehlt');

// 2. Job-Ebene
const sq = (x: number, y: number, w = 50): Obj => ({ id: 1, m: [1, 0, 0, 1, x, y], layer: 1, shape: { kind: 'rect', w, h: w, r: 0 } as never });
const job = (objs: Obj[], patch: Partial<Layer>, dev: Partial<Device>, more: { forPreview?: boolean; scanOffset?: boolean } = {}, fw: Device['fw'] = 'fluidnc') =>
  buildJob({
    doc: loadDoc({ bed: { w: 400, h: 400 }, objs, layers: {} }),
    layer: (i: number) => normalizeLayer({ ...defaultLayer(i), mode: 'fill' as const, speed: 6000, power: 30, interval: 0.5, bidirectional: true, ...patch }),
    imgLayer: () => defaultImageLayer(),
    device: { ...newDevice({ fw, bedW: 400, bedH: 400 }), startFrom: 'absolute' as const, returnHome: false, optInnerFirst: false, optTravel: false, ...dev },
    forPreview: false,
    ...more,
  });
/** Gelaserte waagrechte Strecken (x von, x bis) — für Füllen bei 0° */
const litRuns = (mv: Moves) => {
  const out: [number, number][] = [];
  for (let i = 0; i < mv.n; i++) {
    if (!(mv.f[i] > 0 && mv.s[i] > 0)) continue;
    out.push([i ? mv.x[i - 1] : mv.x0, mv.x[i]]);
  }
  return out;
};
/** Jede gelaserte Zeile beginnt/endet an der Kante + Versatz in Fahrtrichtung */
const checkRuns = (mv: Moves, x0: number, x1: number, sh: number, what: string, dirs = new Set<number>()) => {
  const runs = litRuns(mv);
  assert.ok(runs.length > 10, what);
  for (const [a, b] of runs) {
    const dir = Math.sign(b - a);
    dirs.add(dir);
    near(Math.min(a, b), x0 + dir * sh, `${what}: Anfang (Richtung ${dir})`, 1e-6);
    near(Math.max(a, b), x1 + dir * sh, `${what}: Ende (Richtung ${dir})`, 1e-6);
  }
  return dirs;
};
const sameMv = (p: Moves, q: Moves, what: string) => {
  assert.equal(p.n, q.n, what);
  for (const k of ['x', 'y', 'f', 's'] as const) assert.deepEqual(Array.from(p[k].subarray(0, p.n)), Array.from(q[k].subarray(0, q.n)), `${what}: ${k}`);
};

// Für jede Firmware gleich: der Versatz sitzt in der Zeilenerzeugung, nicht im Ausgabeformat
for (const fw of ['grbl', 'fluidnc', 'marlin', 'smoothie', 'ruida'] as const) {
  const on = await job([sq(100, 100)], {}, { scanOffset: TABLE }, {}, fw);
  const dirs = checkRuns(on.moves, 100, 150, 0.6, `${fw} bidirektional`);
  assert.deepEqual([...dirs].sort(), [-1, 1], `${fw}: beide Richtungen vorhanden`);
}
{
  // Unidirektional: alle Zeilen in +x, alle +0,6
  const uni = await job([sq(100, 100)], { bidirectional: false }, { scanOffset: TABLE });
  assert.deepEqual([...checkRuns(uni.moves, 100, 150, 0.6, 'unidirektional')], [1]);
  // 400 mm/s → 1,2 mm
  checkRuns((await job([sq(100, 100)], { speed: 24000 }, { scanOffset: TABLE })).moves, 100, 150, 1.2, '400 mm/s');
  // Flutfüllung (eigener Emitter)
  checkRuns((await job([sq(100, 100)], { floodFill: true }, { scanOffset: TABLE })).moves, 100, 150, 0.6, 'Flutfüllung');
  // Regionen-Pfad (Reihenfolge je Form)
  checkRuns((await job([sq(100, 100)], { fillOrder: 'shape' }, { scanOffset: TABLE })).moves, 100, 150, 0.6, 'Form für Form');
  // negativer Versatz verschiebt gegen die Fahrtrichtung
  checkRuns((await job([sq(100, 100)], {}, { scanOffset: { enabled: true, rows: [{ speed: 6000, offset: -0.3 }] } })).moves, 100, 150, -0.3, 'negativ');
}
{
  // Vorschau zeigt den Entwurf ohne Versatz, der gesendete Job behält ihn
  const pre = await job([sq(100, 100)], {}, { scanOffset: TABLE }, { forPreview: true });
  checkRuns(pre.moves, 100, 150, 0, 'Vorschau ohne Versatz');
  sameMv(pre.moves, (await job([sq(100, 100)], {}, {}, { forPreview: true })).moves, 'Vorschau = ohne Tabelle');
  // „Start hier“ vergleicht die Vorschau mit dem Job ohne Versatz und startet im Job mit Versatz am selben Index:
  // gleiche Zugfolge, jeder Punkt höchstens um den Versatz verschoben
  for (const patch of [{}, { fillOrder: 'shape' as const }, { floodFill: true }, { angle: 45 }]) {
    const w = JSON.stringify(patch);
    const a = (await job([sq(100, 100), sq(170, 120, 30)], patch, { scanOffset: TABLE })).moves;
    const p = (await job([sq(100, 100), sq(170, 120, 30)], patch, { scanOffset: TABLE }, { scanOffset: false })).moves;
    assert.equal(a.n, p.n, w);
    for (let j = 0; j < a.n; j++) {
      assert.ok(a.f[j] === p.f[j] && a.s[j] === p.s[j] && a.layer[j] === p.layer[j], `${w} @${j}`);
      assert.ok(Math.hypot(a.x[j] - p.x[j], a.y[j] - p.y[j]) <= 0.6 + 1e-6, `${w} Punkt @${j}`);
    }
  }
}
{
  // Aus / leer / fehlend → byte-gleich wie ohne Feld
  const base = (await job([sq(100, 100)], {}, {})).moves;
  sameMv((await job([sq(100, 100)], {}, { scanOffset: { ...TABLE, enabled: false } })).moves, base, 'aus');
  sameMv((await job([sq(100, 100)], {}, { scanOffset: { enabled: true, rows: [] } })).moves, base, 'leer');
  sameMv((await job([sq(100, 100)], { floodFill: true }, { scanOffset: { ...TABLE, enabled: false } })).moves, (await job([sq(100, 100)], { floodFill: true }, {})).moves, 'aus, Flutfüllung');
  // Schnitte/Linien bleiben unberührt, auch mit Tabelle an
  sameMv((await job([sq(100, 100)], { mode: 'line' }, { scanOffset: TABLE })).moves, (await job([sq(100, 100)], { mode: 'line' }, {})).moves, 'Linie');
  // Offset-Füllung (Ringe) ist keine Scanzeile
  sameMv((await job([sq(100, 100)], { fillStyle: 'offset' }, { scanOffset: TABLE })).moves, (await job([sq(100, 100)], { fillStyle: 'offset' }, {})).moves, 'Offset-Füllung');
}
{
  // 45°: jeder Punkt der Zeile um 0,6 mm entlang der eigenen Fahrtrichtung
  const off = (await job([sq(100, 100)], { angle: 45 }, {})).moves;
  const on = (await job([sq(100, 100)], { angle: 45 }, { scanOffset: TABLE })).moves;
  assert.equal(on.n, off.n);
  let lit = 0;
  const dirs = new Set<string>();
  for (let i = 1; i < off.n; i++) {
    if (!(off.f[i] > 0 && off.s[i] > 0)) continue;
    const dx = off.x[i] - off.x[i - 1],
      dy = off.y[i] - off.y[i - 1];
    const l = Math.hypot(dx, dy);
    for (const j of [i - 1, i]) {
      near(on.x[j] - off.x[j], (0.6 * dx) / l, `45° x @${j}`, 1e-9);
      near(on.y[j] - off.y[j], (0.6 * dy) / l, `45° y @${j}`, 1e-9);
    }
    dirs.add(`${Math.sign(dx)},${Math.sign(dy)}`);
    lit++;
  }
  assert.ok(lit > 50 && dirs.size === 2, '45°: beide Richtungen geprüft');
}

// 3. Neue Geräte: keine Tabelle; Gerätevorlagen (packs) behalten sie, mit Grenzen
assert.equal(newDevice({ fw: 'ruida' }).scanOffset, undefined);
const p = sanitizeDevice({ name: 'X', fw: 'grbl', bedW: 400, bedH: 400, scanOffset: { enabled: true, rows: [{ speed: 6000, offset: 0.6 }, { speed: -1, offset: 1 }, { speed: 12000, offset: 99 }, 'x'] } }, 'test');
assert.deepEqual(p.preset.scanOffset, { enabled: true, rows: [{ speed: 6000, offset: 0.6 }] });
assert.equal(sanitizeDevice({ name: 'X', fw: 'grbl', bedW: 400, bedH: 400 }, 'test').preset.scanOffset, undefined);

console.log('ok   scan-offset');
