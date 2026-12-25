// G-code writer and job preparation for drivers.
import { Layer, PALETTE } from '../model';
import { hasNative, native } from '../native';
import { locale, t } from '../i18n';
import { ruidaParamsForJob, writeRuida } from '../ruida';
import { type Device, FIRMWARES, type StartFrom, outAxis, rotaryOn, separateAxis, taperOn } from './device';
import { type Estimate, formatDuration } from './estimate';
import { num, sValue } from './format';
import { type Job, Moves } from './moves';
import { machineMoves, rotaryMoves } from './rotary';
import { jobOutputsOn, jobOutputsOff } from '../fluidnc';

// ---------- G-Code ----------



export type GCodeOrigin = 'header' | 'start' | 'move' | 'air' | 'z' | 'dwell' | 'node' | 'end' | 'footer' | 'meta';

/**
 * What inserted lines do to the modal state the move writer caches (same rule in the Rust core):
 * spindle commands (M3/M4/M5) make the next cut write its S again; any other line that isn't a Z step or a dwell
 * (job graph pauses and own G-code) also makes the next move write G, X/Y and F again.
 */
export function insertEffect(lines: string[]): { power: boolean; foreign: boolean } {
  let power = false,
    foreign = false;
  for (const l of lines) {
    if (/^M[345](?![0-9])/.test(l)) power = true;
    else if (!/^(G91|G90|G4 |G0 Z)/.test(l)) foreign = true;
  }
  return { power: power || foreign, foreign };
}

export interface GCode {
  lines: string[];
  /** Geschätzte Zeit (s), zu der die Zeile fertig ist */
  times: Float64Array;
  total: number;
  /** Herkunft je Zeile; nur interne Metadaten, keine Maschinenwirkung */
  origins: GCodeOrigin[];
}

/**
 * G-Code für FluidNC/GRBL im Lasermodus: M4 (Leistung folgt der Geschwindigkeit), S je Bewegung,
 * unveränderte Werte (G1, X, Y, F, S) werden weggelassen. Air Assist wird je Layer mit M8/M7 ein-
 * und mit M9 ausgeschaltet.
 */
export function writeGCode(job: Job, d: Device, est: Estimate, name = 'KizamuBeam', annotate = false): GCode {
  const header = gcodeHeader(job, d, est, name);
  const r = machineMoves(job.moves, d, job.bounds, est.t);
  return gcodeLines(r.mv, d, { ...est, t: r.t! }, job.air, header, annotate);
}

/** Kopf des G-Codes: Kommentare, Einheiten, absolute Koordinaten, Laser im Lasermodus an */
function gcodeHeader(job: Job, d: Device, est: Estimate, name: string): string[] {
  const out: string[] = [];
  out.push(`; ${name}`);
  out.push(t('; Erzeugt von KizamuBeam am {date}', { date: new Date().toLocaleString(locale) }));
  out.push(t('; Geschätzte Dauer: {total}', { total: formatDuration(est.total) }));
  if (job.bounds) out.push(t('; Bereich: X {x0} … {x1}, Y {y0} … {y1} mm', { x0: num(job.bounds.x0), x1: num(job.bounds.x1), y0: num(job.bounds.y0), y1: num(job.bounds.y1) }));
  const fw = FIRMWARES[d.fw];
  out.push(t('; Gerät: {name} ({label})', { name: d.name, label: fw.label }));
  out.push(...rotaryComment(d));
  out.push('G21', 'G90', ...rotaryZero(d), ...fw.laserOn, ...jobOutputsOn(d), ...scriptLines(d.startScript));
  return out;
}

/** Beschreibung der Drehachse im Kopf des G-Codes */
function rotaryComment(d: Device): string[] {
  if (!rotaryOn(d)) return [];
  const r = d.rotary;
  return [
    r.kind === 'chuck'
      ? t('; Drehachse: Futter, Achse {axis}, {perRev} je Umdrehung, Objekt Ø {od} mm', { axis: r.axis, perRev: num(r.perRev), od: num(r.objectDiam) })
      : t('; Drehachse: Walzen Ø {rd} mm, Achse {axis}, {perRev} je Umdrehung', { axis: r.axis, perRev: num(r.perRev), rd: num(r.rollerDiam) }),
    ...(taperOn(r) ? [t('; Konisch: Ø {l} mm links, Ø {r} mm rechts', { l: num(r.taperLeft), r: num(r.taperRight) })] : []),
  ];
}

/** Eigene Drehachse: die aktuelle Stellung wird zur 0, von dort aus rechnet der Job */
export const rotaryZero = (d: Device) => (separateAxis(d) ? [`G92 ${d.rotary.axis}0`] : []);

/** Zeilen eines Skripts aus den Geräteeinstellungen, ohne Leerzeilen */
export function scriptLines(s: string | undefined): string[] {
  return (s ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

/** Ende des Jobs als Teile mit Herkunft: Ausgänge/Firmwareschluss = footer, eigenes End-Skript = end */
function footerParts(d: Device): { line: string; origin: GCodeOrigin }[] {
  const f = FIRMWARES[d.fw].footer;
  const end = [...jobOutputsOff(d).map((line) => ({ line, origin: 'footer' as GCodeOrigin })), ...scriptLines(d.endScript).map((line) => ({ line, origin: 'end' as GCodeOrigin }))];
  const k = f.indexOf('M5');
  const pre = (k < 0 ? f : f.slice(0, k + 1)).map((line) => ({ line, origin: 'footer' as GCodeOrigin }));
  const post = (k < 0 ? [] : f.slice(k + 1)).map((line) => ({ line, origin: 'footer' as GCodeOrigin }));
  return [...pre, ...end, ...post];
}

/** Ende des Jobs: Laser aus, Ausgänge aus, dann das eigene End-Skript, dann Programmende der Steuerung (M2, M400) */
export function gcodeFooter(d: Device): string[] {
  return footerParts(d).map((p) => p.line);
}

/**
 * Bewegungen zu G-Code-Zeilen. Der Rust-Kern (src-tauri/core/src/gcode.rs) schreibt in der Desktop-App
 * dieselben Zeilen; Änderungen hier müssen dort nachgezogen werden (Vergleichstest: npm run test:core).
 */
/**
 * Pausenzeilen vor einer Bewegung: Strahl aus (G4) oder anstechen (M3 … G4 … M4).
 * Marlin zählt G4 P in Millisekunden, alle anderen in Sekunden. Smoothieware feuert nur bei G1,
 * dort gibt es daher keine Strahl-Pause (nur G4). Ruida läuft über writeRuida und sieht keine Pausen.
 * Die Sekunden zählen in der Zeitschätzung mit (estimate addiert Pausen je Schnitt und End-Pause).
 */
export function dwellLines(sec: number, frac: number, d: Device): string[] {
  if (!Number.isFinite(sec) || !(sec > 0)) return [];
  sec = Math.min(60, sec);
  const pause = d.fw === 'marlin' ? `G4 P${Math.max(1, Math.round(sec * 1000))}` : `G4 P${num(sec)}`;
  if (!(frac > 0) || d.fw === 'smoothie') return [pause];
  const s = sValue(Math.min(1, frac), d);
  // Marlin startet sonst im Inline-Modus (M3 I): Anstechen mit konstanter Leistung,
  // danach zurück in den Inline-Modus mit Strahl aus — wie der Kopf (M3 I S0).
  if (d.fw === 'marlin') return [`M3 S${s}`, pause, 'M3 I S0'];
  return [`M3 S${s}`, pause, 'M4'];
}

/** Pausen aus den Bewegungsmarkierungen (Start-/End-Pause je Schnitt): at = [Index, Zeilen davor], end = ans Jobende. */
export function dwellInserts(mv: Moves, d: Device): { at: [number, string[]][]; end: string[] } {
  const at: [number, string[]][] = [];
  for (let i = 0; i < mv.n; i++) {
    if (mv.dwell[i] > 0) at.push([i, dwellLines(mv.dwell[i], mv.dwellS[i], d)]);
  }
  const t = mv.dwellTrailing;
  return { at, end: t && t.sec > 0 ? dwellLines(t.sec, t.s, d) : [] };
}

/**
 * Z-Bewegungen zwischen den Bewegungen: relativ (G91 … G90), damit die Fokushöhe beim Start als Bezug gilt.
 * at = [Index der Bewegung, Zeilen davor], end = Zeilen zurück auf die Starthöhe vor dem Ende des Jobs.
 */
export function zInserts(mv: Moves, d: Device): { at: [number, string[]][]; end: string[] } {
  const at: [number, string[]][] = [];
  // Z-Versatz positiv = Fokus tiefer: ohne zFlip fährt der Kopf dafür nach unten (Z−)
  const k = d.zFlip ? 1 : -1;
  const move = (dz: number) => ['G91', `G0 Z${num(dz * k)}`, 'G90'];
  let z = 0;
  for (let i = 0; i < mv.n; i++) {
    const zi = mv.z[i];
    if (num(zi) === num(z)) continue;
    at.push([i, move(zi - z)]);
    z = zi;
  }
  return { at, end: num(z) === '0' ? [] : move(-z) };
}

/** Shared TS/native ordering: outgoing end pause, Z change, incoming start/pierce pause. */
export function gcodeInserts(mv: Moves, d: Device, zs = zInserts(mv, d), dw = dwellInserts(mv, d)): [number, string[], GCodeOrigin][] {
  const inserts: [number, string[], GCodeOrigin][] = [
    ...zs.at.map(([at, ls]): [number, string[], GCodeOrigin] => [at, ls, 'z']),
    ...dw.at.map(([at, ls]): [number, string[], GCodeOrigin] => [at, ls, 'dwell']),
    ...[...mv.code].filter(([at]) => at < mv.n).map(([at, ls]): [number, string[], GCodeOrigin] => [at, ls, 'node']),
  ];
  // Outgoing end pause, then job graph lines (after the previous step, before the next one's Z), Z, incoming pause
  const phase = ([at, , origin]: [number, string[], GCodeOrigin]) => origin === 'node' ? 0.5 : origin === 'z' ? 1 : mv.dwellOutgoing[at] ? 0 : 2;
  return inserts.sort((a, b) => a[0] - b[0] || phase(a) - phase(b));
}

/**
 * Präfix eigener Metadaten-Kommentarzeilen (ASCII, versioniert). Sie stehen auf eigenen `;`-Zeilen,
 * ändern keine ausführbaren Befehle und lassen sich für den Maschinenvergleich exakt entfernen.
 */
export const META_PREFIX = '; KZB1';

export function gcodeLines(mv: Moves, d: Device, est: Estimate, airList: number[], header: string[], annotate = false): GCode {
  const lines: string[] = [...header];
  const times: number[] = header.map(() => 0);
  // Die Kopfzeilen enden mit dem Start-Skript; dessen Zeilen gehören zum Startabschnitt.
  const startCount = scriptLines(d.startScript).length;
  const origins: GCodeOrigin[] = header.map((_, k) => (k >= header.length - startCount && startCount > 0 ? 'start' : 'header'));
  if (annotate && startCount > 0) {
    const at = lines.length - startCount;
    lines.splice(at, 0, `${META_PREFIX} start`);
    times.splice(at, 0, 0);
    origins.splice(at, 0, 'meta');
  }
  const zs = zInserts(mv, d);
  const dw = dwellInserts(mv, d);
  const inserts = gcodeInserts(mv, d, zs, dw);
  let zk = 0;
  let g = -1,
    cx = mv.x0,
    cy = mv.y0,
    cf = -1,
    cs = -1,
    known = false;
  const airLayers = new Set(airList);
  const axis = outAxis(d);
  let air = false;
  const subAt = (i: number) => (mv.sub && i < mv.sub.length ? mv.sub[i] : -1);
  let bodyStarted = false;
  let lastGroup = '';
  for (let i = 0; i < mv.n; i++) {
    const x = mv.x[i],
      y = mv.y[i];
    // Z-Zeilen vor der Bewegung; danach G0/G1 wieder ausschreiben
    for (; zk < inserts.length && inserts[zk][0] === i; zk++) {
      for (const l of inserts[zk][1]) {
        lines.push(l);
        times.push(i ? est.t[i - 1] : 0);
        origins.push(inserts[zk][2]);
      }
      // Pausen mit Anstechen ändern die Spindelleistung (M3 S…): der Cache muss
      // verfallen, sonst fehlt das S der folgenden Schnittbewegung (P1-Befund).
      const fx = insertEffect(inserts[zk][1]);
      if (fx.power) cs = NaN;
      if (fx.foreign) (cf = -1, known = false);
      g = -1;
    }
    const wantAir = airLayers.has(mv.layer[i]);
    if (wantAir !== air) {
      air = wantAir;
      lines.push(air ? d.airCmd || 'M8' : 'M9');
      times.push(i ? est.t[i - 1] : 0);
      origins.push('air');
    }
    const rapid = mv.f[i] === 0;
    const xs = num(x),
      ys = num(y);
    // Bewegungen ohne Ortswechsel (nach Rundung) fallen weg, ohne den modalen Zustand zu verändern
    if (known && xs === num(cx) && ys === num(cy)) continue;
    let l = '';
    if (rapid) {
      if (g !== 0) l += 'G0';
      g = 0;
    } else if (g !== 1) {
      l += 'G1';
      g = 1;
    }
    if (!known || xs !== num(cx)) l += `${l ? ' ' : ''}X${xs}`;
    if (!known || ys !== num(cy)) l += `${l ? ' ' : ''}${axis}${ys}`;
    known = true;
    if (!rapid) {
      const s = sValue(mv.s[i], d);
      if (s !== cs) l += ` S${s}`;
      cs = s;
      if (mv.f[i] !== cf) l += ` F${Math.round(mv.f[i])}`;
      cf = mv.f[i];
    }
    cx = x;
    cy = y;
    if (annotate && mv.layer[i] >= 0) {
      const key = `${mv.layer[i]}:${subAt(i)}`;
      if (!bodyStarted) {
        bodyStarted = true;
        const t0 = i ? est.t[i - 1] : 0;
        lines.push(`${META_PREFIX} job`);
        times.push(t0);
        origins.push('meta');
      }
      if (key !== lastGroup) {
        lastGroup = key;
        lines.push(`${META_PREFIX} layer ${mv.layer[i]} sub ${subAt(i)}`);
        times.push(i ? est.t[i - 1] : 0);
        origins.push('meta');
      }
    }
    lines.push(l.trim());
    times.push(est.t[i]);
    origins.push('move');
  }
  if (air) {
    lines.push('M9');
    times.push(est.total);
    origins.push('air');
  }
  // End-Pause zuerst am beendeten Schnitt, dann Ablauf-Zeilen am Ende, dann erst Z-Rückstellung und Geräteschluss
  for (const [z, origin] of [...dw.end.map((l): [string, GCodeOrigin] => [l, 'dwell']), ...mv.codeEnd.map((l): [string, GCodeOrigin] => [l, 'node']), ...zs.end.map((l): [string, GCodeOrigin] => [l, 'z'])]) {
    lines.push(z);
    times.push(est.total);
    origins.push(origin);
  }
  const foot = footerParts(d);
  let endMarked = false;
  let footerMarked = false;
  for (const p of foot) {
    if (annotate && p.origin === 'end' && !endMarked) {
      endMarked = true;
      lines.push(`${META_PREFIX} end`);
      times.push(est.total);
      origins.push('meta');
    }
    if (annotate && p.origin === 'footer' && endMarked && !footerMarked) {
      footerMarked = true;
      lines.push(`${META_PREFIX} footer`);
      times.push(est.total);
      origins.push('meta');
    }
    lines.push(p.line);
    times.push(est.total);
    origins.push(p.origin);
  }
  return { lines, times: Float64Array.from(times), total: est.total, origins };
}

/**
 * G-Code für Start und Speichern. In der Desktop-App schreibt ihn der Rust-Kern und behält die Zeilen
 * (id), damit Millionen Rasterzeilen nicht als Text durch die Oberfläche müssen; im Browser stehen sie in lines.
 */
export interface PreparedGCode {
  id: number | null;
  lines: string[] | null;
  /** Verwürfelte .rd-Bytes bei Ruida im Browser-/JS-Modus */
  ruida?: Uint8Array | null;
  /** Driver plugin (#616): JSON input of its encodeJob, see driverJobInput */
  driver?: string;
  count: number;
  /** Geschätzte Zeit (s), zu der die Zeile fertig ist */
  times: Float64Array;
  total: number;
}

export async function prepareGCode(
  job: Job,
  d: Device,
  est: Estimate,
  name = 'KizamuBeam',
  layerOf?: (i: number) => Layer,
  ruidaOpts?: { filename?: string; upload?: boolean },
): Promise<PreparedGCode> {
  if (d.fw === 'plugin') {
    const { mv } = rotaryMoves(job.moves, d, job.bounds, est.t);
    const input = driverJobInput(mv, d, name, layerOf);
    return { id: null, lines: null, driver: JSON.stringify(input), count: 1, times: new Float64Array([est.total]), total: est.total };
  }
  if (d.fw === 'ruida') {
    const { mv, t } = rotaryMoves(job.moves, d, job.bounds, est.t);
    const rParams = ruidaParamsForJob({ ...job, moves: mv }, d, layerOf, ruidaOpts);
    if (hasNative()) {
      try {
        const buf = await native<ArrayBuffer>('ruida_prepare', packMoves(mv, t!, JSON.stringify(rParams)));
        const head = new Uint32Array(buf, 0, 2);
        const count = Math.max(1, head[1]);
        const times = new Float64Array(count);
        for (let i = 0; i < count; i++) times[i] = ((i + 1) / count) * est.total;
        return { id: head[0], lines: null, ruida: null, count, times, total: est.total };
      } catch {
        /* ältere Desktop-App ohne Rust-Kern: weiter in TypeScript */
      }
    }
    const bytes = writeRuida(mv, rParams);
    return { id: null, lines: null, ruida: bytes, count: 1, times: new Float64Array([est.total]), total: est.total };
  }
  const header = gcodeHeader(job, d, est, name);
  if (hasNative()) {
    try {
      const { mv, t } = machineMoves(job.moves, d, job.bounds, est.t);
      const zs = zInserts(mv, d);
      const dw = dwellInserts(mv, d);
      const inserts = gcodeInserts(mv, d, zs, dw).map(([at, ls]) => [at, ls]);
      const params = JSON.stringify({ x0: mv.x0, y0: mv.y0, sMax: d.sMax, air: job.air, airCmd: d.airCmd || 'M8', header, footer: [...dw.end, ...mv.codeEnd, ...zs.end, ...gcodeFooter(d)], total: est.total, yAxis: outAxis(d), inserts });
      const buf = await native<ArrayBuffer>('gcode_prepare', packMoves(mv, t!, params));
      const head = new Uint32Array(buf, 0, 2);
      return { id: head[0], lines: null, count: head[1], times: new Float64Array(buf, 8), total: est.total };
    } catch {
      /* ältere Desktop-App ohne Rust-Kern: weiter in TypeScript */
    }
  }
  const r = machineMoves(job.moves, d, job.bounds, est.t);
  const g = gcodeLines(r.mv, d, { ...est, t: r.t! }, job.air, header);
  return { id: null, lines: g.lines, count: g.lines.length, times: g.times, total: g.total };
}

/** Layer of a driver job (#616): what most controllers store per layer */
export interface DriverJobLayer {
  index: number;
  name: string;
  /** The layer's colour in the app (#rrggbb), for controllers that store one */
  color: string;
  /** mm/min */
  speed: number;
  /** 0 … 1 */
  power: number;
  minPower: number;
  passes: number;
  air: boolean;
}

/** Input of a driver plugin's encodeJob, contract version 1 (docs/driver-plugins.md) */
export interface DriverJobInput {
  api: 1;
  name: string;
  /** Moves in mm, work area with front left = 0,0; s 0 … 1, f mm/min (0 = rapid), dwell s */
  moves: { x: number[]; y: number[]; s: number[]; f: number[]; layer: number[]; z: number[]; dwell: number[]; dwellS: number[] };
  layers: DriverJobLayer[];
  bed: { w: number; h: number };
  /** Head position when the job was planned (mm, work area), the start for startFrom user/current */
  start: { x: number; y: number };
  /** Device setting „Start from“: absolute coordinates, user origin or current position */
  startFrom: StartFrom;
  /** Device setting: return to the start when the job is done */
  returnHome: boolean;
}


export function driverJobInput(mv: Moves, d: Device, name: string, layerOf?: (i: number) => Layer): DriverJobInput {
  const n = mv.n;
  // Unrounded: the driver gets the same numbers the built-in encoders use (Float32 values stay exact in JSON)
  const list = <T extends Float64Array | Float32Array | Int16Array>(a: T) => Array.from(a.subarray(0, n) as ArrayLike<number>);
  const moves: DriverJobInput['moves'] = { x: list(mv.x), y: list(mv.y), s: list(mv.s), f: list(mv.f), layer: list(mv.layer), z: list(mv.z), dwell: list(mv.dwell), dwellS: list(mv.dwellS) };
  const used = [...new Set(moves.layer)].sort((a, b) => a - b);
  const layers = used.map((index): DriverJobLayer => {
    const L = layerOf?.(index);
    return {
      index,
      name: L?.name ?? String(index),
      color: PALETTE[((index % PALETTE.length) + PALETTE.length) % PALETTE.length] ?? '#000000',
      speed: L ? L.speed : 0,
      power: L ? L.power / 100 : 0,
      minPower: L ? (L.minPower ?? 0) / 100 : 0,
      passes: L?.passes ?? 1,
      air: L?.air ?? false,
    };
  });
  return { api: 1, name, moves, layers, bed: { w: d.bedW, h: d.bedH }, start: { x: mv.x0, y: mv.y0 }, startFrom: d.startFrom, returnHome: d.returnHome };
}

/** Bewegungen für den Rust-Kern: u32 n, u32 JSON-Länge, JSON, Auffüllung auf 8 Byte, x, y, t (f64), f, s (f32), layer (i16) */
export function packMoves(mv: Moves, t: Float64Array, params: string): Uint8Array {
  const json = new TextEncoder().encode(params);
  const n = mv.n;
  const start = Math.ceil((8 + json.length) / 8) * 8;
  const buf = new ArrayBuffer(start + n * (8 * 3 + 4 * 2 + 2));
  const head = new DataView(buf);
  head.setUint32(0, n, true);
  head.setUint32(4, json.length, true);
  new Uint8Array(buf, 8, json.length).set(json);
  let off = start;
  const put = <T extends Float64Array | Float32Array | Int16Array>(Ctor: new (b: ArrayBuffer, o: number, l: number) => T, src: T) => {
    new Ctor(buf, off, n).set(src.subarray(0, n) as never);
    off += n * (src.BYTES_PER_ELEMENT as number);
  };
  put(Float64Array, mv.x);
  put(Float64Array, mv.y);
  put(Float64Array, t);
  put(Float32Array, mv.f);
  put(Float32Array, mv.s);
  put(Int16Array, mv.layer);
  return new Uint8Array(buf);
}
