// Ruida: Füll-Layer als Scan-Layer wie LightBurn (#631); Bild-Layer bleiben vorerst Vektor. Vergleich Byte für Byte mit einer
// RD-Datei aus LightBurn („Save RD File“, Ruida RDC644XG, 1300 × 900 mm, Ursprung oben rechts):
// 7 Füll-Layer, Quadrate 50 mm, 100 … 500 mm/s, bidirektional, Scanning Offset 0,4 mm + 0,002 mm je mm/s.
// Aufruf: npm run test:ruida-scan
import './core-fixtures-env';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { buildJob, estimate, newDevice, prepareGCode } = await import('../src/gcode');
const { decodeRuida, splitCommands, unswizzle } = await import('../src/ruida');
const { defaultImageLayer, defaultLayer, loadDoc, normalizeLayer } = await import('../src/model');
type Device = import('../src/gcode').Device;
type Layer = import('../src/model').Layer;
type Obj = import('../src/model').Obj;
type Moves = import('../src/gcode').Moves;

const hex = (c: number[] | Uint8Array) => Array.from(c).map((b) => b.toString(16).padStart(2, '0')).join(' ');
const near = (a: number, b: number, msg: string, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} ≠ ${b}`);
const TABLE = { enabled: true, rows: [100, 200, 300, 400, 500].map((v) => ({ speed: v * 60, offset: 0.4 + 0.002 * v })) };
const BED = { w: 1300, h: 900 };
const DEV = { ...newDevice({ fw: 'ruida', bedW: BED.w, bedH: BED.h }), ruidaOrigin: 'top-right', ruidaMagic: '88', ruidaLaser: '1', startFrom: 'absolute', returnHome: false, optInnerFirst: false, optTravel: false, scanOffset: TABLE } as Device;
const sq = (layer: number, rdX: number, rdY: number, w = 50): Obj => ({ id: layer + 1, m: [1, 0, 0, 1, BED.w - rdX - w, rdY], layer, shape: { kind: 'rect', w, h: w, r: 0 } as never });

async function rd(objs: Obj[], layerOf: (i: number) => Layer, d: Device = DEV) {
  const job = await buildJob({ doc: loadDoc({ bed: BED, objs, layers: {} }), layer: layerOf, imgLayer: () => defaultImageLayer(), device: d, forPreview: false });
  const prep = await prepareGCode(job, d, estimate(job.moves, d), 'scan', layerOf);
  return { job, raw: prep.ruida!, cmds: splitCommands(unswizzle(prep.ruida!, 0x88)).map((c) => Array.from(c)) };
}
/** Befehle je Layer ab dem Layerstart (CA 02 n) bis zum nächsten */
function byLayer(cmds: number[][]) {
  const out = new Map<number, number[][]>();
  let cur: number[][] | null = null;
  for (const c of cmds) {
    if (c[0] === 0xca && c[1] === 0x02) out.set(c[2], (cur = []));
    else cur?.push(c);
  }
  return out;
}
const isMotion = (c: number[]) => c[0] === 0x88 || c[0] === 0x89 || c[0] === 0xa8;

// 1. Dieselbe Zeichnung wie in LightBurn: Layer, Geschwindigkeit mm/s, Leistung %, Minimum %, RD-Position, Zeilenabstand
const LB = [
  [0, 100, 30, 30, 1108, 196, 0.11],
  [1, 200, 20, 20, 1008, 196, 0.1],
  [2, 300, 45, 45, 908, 196, 0.1],
  [3, 400, 75, 75, 808, 196, 0.1],
  [4, 500, 35, 35, 708, 196, 0.1],
  [5, 250, 20, 20, 1109, 291, 0.1],
  [6, 350, 20, 10, 1010, 292, 0.1],
] as const;
const lbLayer = (i: number) => {
  const [, v, power, minPower, , , interval] = LB[i] ?? LB[0];
  return normalizeLayer({ ...defaultLayer(i), mode: 'fill' as const, speed: v * 60, power, minPower, interval, bidirectional: true, air: true });
};
{
  const ours = await rd(LB.map(([i, , , , x, y]) => sq(i, x, y)), lbLayer);
  const ref = splitCommands(unswizzle(new Uint8Array(readFileSync(new URL('./fixtures/ruida/lightburn-fill-7-speeds.rd', import.meta.url))), 0x88)).map((c) => Array.from(c));
  assert.deepEqual(ours.job.scan, [0, 1, 2, 3, 4, 5, 6]);
  const a = byLayer(ours.cmds),
    b = byLayer(ref);
  // LightBurn schreibt auch die Leistungen der zweiten Röhre (C6 21/22); wir senden nur Röhre 1
  const noTube2 = (cs: number[][]) => cs.filter((c) => !(c[0] === 0xc6 && (c[1] === 0x21 || c[1] === 0x22)));
  for (let i = 1; i <= 6; i++) {
    const x = a.get(i)!,
      y = noTube2(b.get(i)!);
    const mx = x.filter(isMotion),
      my = y.filter(isMotion);
    assert.equal(mx.length, my.length, `Layer ${i}: Anzahl Bewegungen`);
    assert.equal(mx.filter((c) => c[0] === 0xa8).length, 500, `Layer ${i}: 500 Zeilen`);
    for (let k = 0; k < mx.length; k++) assert.equal(hex(mx[k]), hex(my[k]), `Layer ${i}: Bewegung ${k}`);
    // Layerstart bis zur ersten Bewegung: Gerät, Luft, Geschwindigkeit, Leistung, Scan-Einstellungen
    const head = (cs: number[][]) => cs.slice(0, cs.findIndex(isMotion)).map(hex);
    assert.deepEqual(head(x), head(y), `Layer ${i}: Layerstart`);
  }
  // Layer 0: 0,11 mm teilt 50 mm nicht; LightBurn zentriert 454 Zeilen, wir beginnen eine halbe Zeile vom Rand (455).
  // Gleiche x-Werte (Scan-Versatz 0,6 mm) und gleicher Zeilenabstand.
  const l0 = (cs: number[][]) => cs.filter((c) => c[0] === 0xa8).map((c) => hex(c.slice(1, 6)));
  const x0 = l0(a.get(0)!),
    y0 = l0(noTube2(b.get(0)!));
  assert.deepEqual([x0.length, y0.length], [455, 454]);
  assert.deepEqual([...new Set(x0)].sort(), [...new Set(y0)].sort(), 'Layer 0: gleiche Zeilenenden');
  // Layertabelle: Arbeitsmodus 2 und Geschwindigkeit je Layer wie LightBurn
  for (let i = 0; i <= 6; i++)
    for (const op of ['ca 41', 'c9 04']) {
      const pick = (cs: number[][]) => cs.map(hex).filter((h) => h.startsWith(`${op} 0${i}`));
      assert.deepEqual(pick(ours.cmds), pick(ref), `Layertabelle ${op} Layer ${i}`);
    }
  // Fuß: Blockende, Array-Ende, Blockende, Gesamtlänge (Speicher 0x0320), Prüfsumme, Dateiende
  const foot = (cs: number[][]) => cs.slice(-6).map((c) => hex(c.slice(0, c[0] === 0xda ? 4 : c[0] === 0xe5 ? 2 : c.length)));
  assert.deepEqual(foot(ours.cmds).slice(1), foot(ref).slice(1), 'Fuß');
}

// 2. Aufbau eines Scan-Layers und was Vektor bleibt
{
  const one = (patch: Partial<Layer>) => (i: number) => normalizeLayer({ ...defaultLayer(i), mode: 'fill' as const, speed: 6000, power: 30, interval: 0.5, bidirectional: true, air: true, ...patch });
  const dev = { ...DEV, bedW: 400, bedH: 400 } as Device;
  const run = (patch: Partial<Layer>, d: Device = dev) => rd([{ id: 1, m: [1, 0, 0, 1, 100, 100], layer: 1, shape: { kind: 'rect', w: 20, h: 20, r: 0 } as never }], one(patch), d);
  const { job, raw, cmds } = await run({});
  assert.deepEqual(job.scan, [1]);
  assert.ok(cmds.some((c) => hex(c) === 'ca 41 01 02'), 'Layertabelle: Arbeitsmodus 2');
  const s0 = cmds.findIndex((c) => hex(c) === 'ca 01 01');
  assert.deepEqual(cmds.slice(s0, s0 + 5).map(hex), ['ca 01 01', 'ca 02 01', 'ca 01 30', 'ca 01 10', 'ca 01 13'], 'Layerstart');
  const motion = cmds.slice(s0).filter(isMotion);
  assert.equal(motion[0][0], 0x88, 'erste Bewegung absolut');
  assert.deepEqual([...new Set(motion.slice(1).map((c) => c[0]))].sort(), [0x89, 0xa8], 'nur A8-Zeilen und 89-Zeilenwechsel, kein Überfahrweg');
  assert.equal(motion.filter((c) => c[0] === 0xa8).length, 40, '20 mm / 0,5 mm = 40 Zeilen');
  const tail = cmds.slice(-5).map(hex);
  assert.equal(tail[0], 'eb');
  assert.equal(tail[1], 'e7 00');
  assert.ok(tail[2].startsWith('da 01 06 20'), 'Gesamtlänge (Speicher 0x0320)');
  // Der eigene Decoder liest die Datei weiter
  const dec = decodeRuida(raw);
  assert.equal(dec.cuts.length, 40, 'Decoder liest die Zeilen');
  assert.ok(dec.cuts.every((c) => c.from[1] === c.to[1]), 'Scan-Zeilen waagrecht');
  assert.ok(dec.layers.get(1)?.air && Math.abs(dec.layers.get(1)!.speed - 6000) < 1 && Math.abs(dec.layers.get(1)!.power - 30) < 0.2, 'Decoder: Layer-Werte');
  // Überfahrweg: der Standardwert entfällt auf Scan-Layern (der Controller beschleunigt selbst), ein gesetzter bleibt
  const minX = (m: Moves) => Math.min(...Array.from(m.x.subarray(0, m.n)));
  const ov = await run({ overscan: 5 });
  near(minX(job.moves), 100 - 0.6, 'Standard-Überfahrweg entfällt', 1e-9);
  near(minX(ov.job.moves), 100 - 0.6 - 5, 'Überfahrweg 5 % (5 mm bei 100 mm/s) bleibt', 1e-9);
  assert.ok(ov.cmds.some((c) => hex(c) === 'ca 41 01 02'));
  // Vektor wie bisher: Winkel, Kreuzschraffur, Ringe, Linien, Linien-Sublayer
  for (const patch of [{ angle: 45 }, { crossHatch: true }, { fillStyle: 'offset' as const }, { mode: 'line' as const }, { sub: [{ ...defaultLayer(1), mode: 'line' as const, output: true }] as never }]) {
    const r = await run(patch);
    const what = JSON.stringify(patch).slice(0, 40);
    assert.equal(r.job.scan, undefined, what);
    assert.ok(r.cmds.some((c) => hex(c) === 'ca 41 01 00') && !r.cmds.some((c) => c[0] === 0xeb), `Vektor: ${what}`);
  }
  // Bild-Layer bleiben Vektor, bis ihre Kodierung mit einer LightBurn-Datei verglichen ist; der Füll-Layer daneben bleibt Scan
  // (das Bild selbst ist im Test nicht geladen und wird übersprungen; geprüft wird die Layer-Einstufung)
  const img: Obj = { id: 2, m: [1, 0, 0, 1, 200, 200], layer: 2, shape: { kind: 'image', asset: 'a', w: 8, h: 8, pxW: 8, pxH: 8, adjust: {} } as never };
  const fillAndImage = (layer: number): Obj[] => [{ id: 1, m: [1, 0, 0, 1, 100, 100], layer: 1, shape: { kind: 'rect', w: 20, h: 20, r: 0 } as never }, { ...img, layer }];
  const jobOf = (objs: Obj[]) => buildJob({ doc: loadDoc({ bed: { w: 400, h: 400 }, objs, layers: {} }), layer: one({}), imgLayer: () => defaultImageLayer(), device: dev, forPreview: false });
  assert.deepEqual((await jobOf(fillAndImage(2))).scan, [1], 'Bild-Layer ist kein Scan-Layer, der Füll-Layer daneben schon');
  assert.equal((await jobOf(fillAndImage(1))).scan, undefined, 'Füllung und Bild im selben Layer: Vektor');
  assert.equal((await jobOf([img])).scan, undefined, 'nur Bild: Vektor');
  // Andere Firmware: nichts ändert sich
  const grbl = await buildJob({ doc: loadDoc({ bed: { w: 400, h: 400 }, objs: [{ id: 1, m: [1, 0, 0, 1, 100, 100], layer: 1, shape: { kind: 'rect', w: 20, h: 20, r: 0 } as never }], layers: {} }), layer: one({}), imgLayer: () => defaultImageLayer(), device: { ...newDevice({ fw: 'grbl', bedW: 400, bedH: 400 }), startFrom: 'absolute', returnHome: false, optInnerFirst: false, optTravel: false, scanOffset: TABLE }, forPreview: false });
  assert.equal(grbl.scan, undefined);
  near(minX(grbl.moves), 100 - 0.6 - 2.5, 'GRBL behält den Standard-Überfahrweg', 1e-9);
}

console.log('ok   ruida-scan');
