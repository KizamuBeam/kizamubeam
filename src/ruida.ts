// Ruida DSP (.rd) Binärformat: Lesen, Schreiben und Rahmen-Befehle für CO2-Laser-Steuerungen
// (RDC6442G/S, RDC6445G/S, RDC6332, RDLC320 usw.). Entspricht 1:1 `src-tauri/core/src/ruida.rs`.
import { defaultLayer, IDENT, Layer, newId, Obj, PALETTE, SubPath } from './model';
import type { LbrnResult } from './lbrn';
import type { Device, RuidaLaser, RuidaMagic, RuidaOrigin } from './gcode/device';
import type { Job, Moves } from './gcode/moves';

export const RUIDA_ACK = 0xcc;
export const RUIDA_NAK = 0xcf;
export const RUIDA_DEFAULT_MAGIC = 0x88;

export function magicByte(m?: RuidaMagic): number {
  if (m === '11') return 0x11;
  if (m === '38') return 0x38;
  return 0x88;
}

export function swizzleByte(b: number, magic = RUIDA_DEFAULT_MAGIC): number {
  const swapped = (b & 0x7e) | ((b >> 7) & 1) | ((b & 1) << 7);
  return ((swapped ^ magic) + 1) & 0xff;
}

export function unswizzleByte(b: number, magic = RUIDA_DEFAULT_MAGIC): number {
  const u = ((b - 1) & 0xff) ^ magic;
  return (u & 0x7e) | ((u >> 7) & 1) | ((u & 1) << 7);
}

export function swizzle(data: Uint8Array, magic = RUIDA_DEFAULT_MAGIC): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = swizzleByte(data[i], magic);
  return out;
}

export function unswizzle(data: Uint8Array, magic = RUIDA_DEFAULT_MAGIC): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = unswizzleByte(data[i], magic);
  return out;
}

export function magicFromHistogram(data: Uint8Array): number {
  const hist = new Uint32Array(256);
  let prev = -1;
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    hist[b] += b === prev ? 5 : 1;
    prev = b;
  }
  let top = 0;
  for (let i = 1; i < 256; i++) if (hist[i] > hist[top]) top = i;
  return (top - 1) & 0xff;
}

export function magicForFile(data: Uint8Array): number {
  if (!data.length) return RUIDA_DEFAULT_MAGIC;
  const guess = magicFromHistogram(data);
  const fits = (m: number) => unswizzleByte(data[0], m) >= 0x80 && unswizzleByte(data[data.length - 1], m) === 0xd7;
  for (const m of [guess, 0x88, 0x11, 0x38]) if (fits(m)) return m;
  return guess;
}

/** Prüft, ob eine Binärdatei wie eine gültige Ruida-.rd-Datei aussieht */
export function isRuidaFile(data: Uint8Array): boolean {
  if (data.length < 4) return false;
  for (const m of [0x88, 0x11, 0x38, magicFromHistogram(data)]) {
    const first = unswizzleByte(data[0], m);
    const last = unswizzleByte(data[data.length - 1], m);
    if (first >= 0x80 && last === 0xd7) return true;
  }
  return false;
}

export function packet(cmds: Uint8Array, magic = RUIDA_DEFAULT_MAGIC): Uint8Array {
  const data = swizzle(cmds, magic);
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum = (sum + data[i]) & 0xffff;
  const out = new Uint8Array(2 + data.length);
  out[0] = (sum >> 8) & 0xff;
  out[1] = sum & 0xff;
  out.set(data, 2);
  return out;
}

export function checkedPayload(pkt: Uint8Array): Uint8Array | null {
  if (pkt.length < 3) return null;
  const want = (pkt[0] << 8) | pkt[1];
  let sum = 0;
  for (let i = 2; i < pkt.length; i++) sum = (sum + pkt[i]) & 0xffff;
  return sum === want ? pkt.subarray(2) : null;
}

export function splitCommands(data: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  let start = -1;
  for (let i = 0; i < data.length; i++) {
    if (data[i] >= 0x80) {
      if (start >= 0) out.push(data.subarray(start, i));
      start = i;
    }
  }
  if (start >= 0) out.push(data.subarray(start));
  return out;
}

export function u14(d: Uint8Array, off = 0): number | null {
  if (d.length < off + 2) return null;
  return ((d[off] & 0x7f) << 7) | (d[off + 1] & 0x7f);
}

export function i14(d: Uint8Array, off = 0): number | null {
  const v = u14(d, off);
  if (v === null) return null;
  return v > 0x1fff ? v - 0x4000 : v;
}

export function u35(d: Uint8Array, off = 0): number | null {
  if (d.length < off + 5) return null;
  let v = 0;
  for (let i = 0; i < 5; i++) v = v * 128 + (d[off + i] & 0x7f);
  return v;
}

export function i35(d: Uint8Array, off = 0): number | null {
  if (d.length < off + 5) return null;
  let v = 0n;
  for (let i = 0; i < 5; i++) v = (v << 7n) | BigInt(d[off + i] & 0x7f);
  const low32 = Number(v & 0xffff_ffffn);
  return low32 | 0;
}

export function encodeU35(v: number): [number, number, number, number, number] {
  const u = v >>> 0;
  return [(u >>> 28) & 0x7f, (u >>> 21) & 0x7f, (u >>> 14) & 0x7f, (u >>> 7) & 0x7f, u & 0x7f];
}

export function encodeI35(v: number): [number, number, number, number, number] {
  return encodeU35(v | 0);
}

export function encodeI14(v: number): [number, number] {
  const u = v & 0x3fff;
  return [(u >> 7) & 0x7f, u & 0x7f];
}

export function encodePower(percent: number): [number, number] {
  const clamped = Math.max(0, Math.min(100, percent));
  const v = Math.round((clamped * 16383) / 100);
  return encodeI14(v);
}

export function mm(d: Uint8Array, off = 0): number | null {
  const v = i35(d, off);
  return v === null ? null : v / 1000;
}

export function mmShort(d: Uint8Array, off = 0): number | null {
  const v = i14(d, off);
  return v === null ? null : v / 1000;
}

export function power(d: Uint8Array, off = 0): number | null {
  const v = u14(d, off);
  return v === null ? null : (v * 100) / 16383;
}

export function speed(d: Uint8Array, off = 0): number | null {
  const v = i35(d, off);
  return v === null ? null : v / 1000;
}

export function flipAxes(origin: RuidaOrigin = 'top-right'): [boolean, boolean] {
  if (origin === 'top-left') return [false, true];
  if (origin === 'bottom-left') return [false, false];
  if (origin === 'bottom-right') return [true, false];
  return [true, true];
}

export function toRuidaAbs(origin: RuidaOrigin, bedW: number, bedH: number, x: number, y: number): [number, number] {
  const [fx, fy] = flipAxes(origin);
  return [fx ? bedW - x : x, fy ? bedH - y : y];
}

export function fromRuidaAbs(origin: RuidaOrigin, bedW: number, bedH: number, rx: number, ry: number): [number, number] {
  return toRuidaAbs(origin, bedW, bedH, rx, ry);
}

export function toRuidaRel(origin: RuidaOrigin, dx: number, dy: number): [number, number] {
  const [fx, fy] = flipAxes(origin);
  return [fx ? -dx : dx, fy ? -dy : dy];
}

export interface RuidaLayerParam {
  index: number;
  speed: number;
  power: number;
  minPower: number;
  color: number;
  /** Scan layer like LightBurn's fill (work mode 2; for the line sequence see writeRuidaPlain) */
  scan?: boolean;
}

export interface RuidaParams {
  x0: number;
  y0: number;
  bedW: number;
  bedH: number;
  origin: RuidaOrigin;
  startFrom: 'absolute' | 'user' | 'current';
  magic: number;
  laser: RuidaLaser;
  returnHome: boolean;
  air: number[];
  layers: RuidaLayerParam[];
  filename?: string;
  upload?: boolean;
}

/** Bereinigt einen Dateinamen auf max. 8 Großbuchstaben/Ziffern (`[A-Z0-9_-]`) für den Ruida-Speicher */
export function sanitizeRuidaFilename(name: string): string {
  const base = name.trim().replace(/\.(rd|kzb)$/i, '');
  let out = '';
  for (const ch of base) {
    if (out.length >= 8) break;
    if (ch >= 'a' && ch <= 'z') out += ch.toUpperCase();
    else if ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '_' || ch === '-') out += ch;
    else if (ch === 'ä' || ch === 'Ä') out += 'A';
    else if (ch === 'ö' || ch === 'Ö') out += 'O';
    else if (ch === 'ü' || ch === 'Ü') out += 'U';
    else if (ch === 'ß') out += 'S';
    else if (ch === ' ' || ch === '.') out += '_';
  }
  const trimmed = out.replace(/^[_-]+|[_-]+$/g, '');
  return trimmed || 'KIZAMU';
}

export function hexToBgr(hex: string): number {
  const clean = hex.replace(/^#/, '');
  const n = parseInt(clean, 16);
  if (isNaN(n)) return 0;
  const r = (n >> 16) & 0xff;
  const g = (n >> 8) & 0xff;
  const b = n & 0xff;
  return (b << 16) | (g << 8) | r;
}

export function ruidaLayersFromMoves(mv: Moves, layerOf?: (i: number) => Layer): RuidaLayerParam[] {
  const seen = new Map<number, { maxS: number; maxF: number }>();
  for (let i = 0; i < mv.n; i++) {
    if (mv.f[i] <= 0 || mv.s[i] <= 0) continue;
    const li = mv.layer[i];
    if (li < 0) continue;
    const cur = seen.get(li);
    if (!cur) seen.set(li, { maxS: mv.s[i], maxF: mv.f[i] });
    else {
      if (mv.s[i] > cur.maxS) cur.maxS = mv.s[i];
      if (mv.f[i] > cur.maxF) cur.maxF = mv.f[i];
    }
  }
  const out: RuidaLayerParam[] = [];
  for (const [li, st] of seen.entries()) {
    const L = layerOf ? layerOf(li) : null;
    const colHex = PALETTE[li % PALETTE.length] ?? '#000000';
    out.push({
      index: li,
      speed: L ? L.speed : st.maxF,
      power: L ? L.power : st.maxS * 100,
      minPower: L ? L.minPower : 0,
      color: hexToBgr(colHex),
    });
  }
  return out;
}

export function ruidaParamsForJob(
  job: Job,
  d: Device,
  layerOf?: (i: number) => Layer,
  opts?: { filename?: string; upload?: boolean },
): RuidaParams {
  return {
    x0: job.moves.x0,
    y0: job.moves.y0,
    bedW: d.bedW,
    bedH: d.bedH,
    origin: d.ruidaOrigin ?? 'top-right',
    startFrom: d.startFrom,
    magic: magicByte(d.ruidaMagic),
    laser: d.ruidaLaser ?? '1',
    returnHome: d.returnHome,
    air: job.air,
    layers: ruidaLayersFromMoves(job.moves, layerOf).map((l) => (job.scan?.includes(l.index) ? { ...l, scan: true } : l)),
    ...(opts?.filename ? { filename: opts.filename } : {}),
    ...(opts?.upload ? { upload: true } : {}),
  };
}

function um(mmVal: number): number {
  return Math.round(mmVal * 1000);
}

function mapPoint(p: RuidaParams, x: number, y: number): [number, number] {
  const [rx, ry] =
    p.startFrom === 'absolute'
      ? toRuidaAbs(p.origin, p.bedW, p.bedH, x, y)
      : toRuidaRel(p.origin, x - p.x0, y - p.y0);
  return [um(rx), um(ry)];
}

function pushLayerPower(out: number[], idx: number, minP: number, maxP: number, laser: RuidaLaser) {
  const minEnc = encodePower(minP);
  const maxEnc = encodePower(maxP);
  const zeroEnc = encodePower(0);
  if (laser === '2') {
    out.push(0xc6, 0x31, idx, ...zeroEnc, 0xc6, 0x32, idx, ...zeroEnc, 0xc6, 0x41, idx, ...minEnc, 0xc6, 0x42, idx, ...maxEnc);
  } else if (laser === 'both') {
    out.push(0xc6, 0x31, idx, ...minEnc, 0xc6, 0x32, idx, ...maxEnc, 0xc6, 0x41, idx, ...minEnc, 0xc6, 0x42, idx, ...maxEnc);
  } else {
    out.push(0xc6, 0x31, idx, ...minEnc, 0xc6, 0x32, idx, ...maxEnc);
  }
}

function pushCutPower(out: number[], min14: number, max14: number, laser: RuidaLaser) {
  const minEnc = encodeI14(min14);
  const maxEnc = encodeI14(max14);
  const zeroEnc = encodeI14(0);
  if (laser === '2') {
    out.push(0xc6, 0x01, ...zeroEnc, 0xc6, 0x02, ...zeroEnc, 0xc6, 0x21, ...minEnc, 0xc6, 0x22, ...maxEnc);
  } else if (laser === 'both') {
    out.push(0xc6, 0x01, ...minEnc, 0xc6, 0x02, ...maxEnc, 0xc6, 0x21, ...minEnc, 0xc6, 0x22, ...maxEnc);
  } else {
    out.push(0xc6, 0x01, ...minEnc, 0xc6, 0x02, ...maxEnc);
  }
}

/** Erzeugt die unverwürfelten Ruida-Befehle eines Auftrags (1:1 wie `write_plain` in `ruida.rs`) */
export function writeRuidaPlain(mv: Moves, p: RuidaParams): Uint8Array {
  const n = mv.n;
  const out: number[] = [];

  // 0. Optionaler Upload in den Controller-Speicher (`0xE8 0x02`) bzw. Dateiname (`0xE7 0x01`)
  // The upload command is not part of the file, so the file checksum starts after it.
  let fileStart = 0;
  if (p.upload) {
    const fname = sanitizeRuidaFilename(p.filename || 'KIZAMU');
    const bytes = Array.from(fname, (c) => c.charCodeAt(0) & 0x7f);
    out.push(0xe8, 0x02, ...bytes, 0x00);
    fileStart = out.length;
    out.push(0xe7, 0x01, ...bytes, 0x00);
  } else if (p.filename && p.filename.trim().length > 0) {
    const fname = sanitizeRuidaFilename(p.filename);
    const bytes = Array.from(fname, (c) => c.charCodeAt(0) & 0x7f);
    out.push(0xe7, 0x01, ...bytes, 0x00);
  }

  // 1. Referenzpunkt
  const refCode = p.startFrom === 'user' ? 0x11 : p.startFrom === 'current' ? 0x12 : 0x10;
  out.push(0xd8, refCode);

  const startUm = mapPoint(p, p.x0, p.y0);
  const pts: [number, number][] = new Array(n);
  for (let i = 0; i < n; i++) pts[i] = mapPoint(p, mv.x[i], mv.y[i]);

  // Job header, as written by MeerK40t's `rdjob` and run on real controllers by BurnCraft:
  // absolute coordinates, reference point set, block cutting off, start process, no feed
  // repeat, no feed auto-pause.
  out.push(0xe6, 0x01, 0xf0, 0xf1, 0x02, 0x00, 0xd8, 0x00);
  out.push(0xe7, 0x06, ...encodeI35(0), ...encodeI35(0), 0xe7, 0x38, 0x00);

  // 2. Bounding-Box (über Vorschub-/Schnittbewegungen ohne Rückfahrt-Eilgang, sonst alle Punkte)
  //    plus die Grenzen der Schnitte jedes Layers
  let bounds: [number, number, number, number] | null = null;
  const layerBounds = new Map<number, [number, number, number, number]>();
  if (n > 0) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    let hasFeed = false;
    for (let i = 0; i < n; i++) if (mv.f[i] > 0) { hasFeed = true; break; }
    let prev = startUm;
    for (let i = 0; i < n; i++) {
      const [rx, ry] = pts[i];
      if (!hasFeed || mv.f[i] > 0) {
        if (hasFeed) {
          if (prev[0] < minX) minX = prev[0];
          if (prev[1] < minY) minY = prev[1];
          if (prev[0] > maxX) maxX = prev[0];
          if (prev[1] > maxY) maxY = prev[1];
        }
        if (rx < minX) minX = rx;
        if (ry < minY) minY = ry;
        if (rx > maxX) maxX = rx;
        if (ry > maxY) maxY = ry;
      }
      if (mv.f[i] > 0 && mv.s[i] > 0) {
        let b = layerBounds.get(mv.layer[i]);
        if (!b) layerBounds.set(mv.layer[i], (b = [Infinity, Infinity, -Infinity, -Infinity]));
        for (const [x, y] of [prev, [rx, ry]]) {
          if (x < b[0]) b[0] = x;
          if (y < b[1]) b[1] = y;
          if (x > b[2]) b[2] = x;
          if (y > b[3]) b[3] = y;
        }
      }
      prev = [rx, ry];
    }
    bounds = [minX, minY, maxX, maxY];
    out.push(0xe7, 0x03, ...encodeI35(minX), ...encodeI35(minY));
    out.push(0xe7, 0x07, ...encodeI35(maxX), ...encodeI35(maxY));
    out.push(0xe7, 0x50, ...encodeI35(minX), ...encodeI35(minY));
    out.push(0xe7, 0x51, ...encodeI35(maxX), ...encodeI35(maxY));
  }
  // Process repeat: once; array direction: none.
  out.push(0xe7, 0x04);
  for (const v of [1, 1, 0, 0, 0, 0, 0]) out.push(...encodeI14(v));
  out.push(0xe7, 0x05, 0x00);

  // 3. Layer-Tabelle
  const layerMin = new Map<number, number>();
  for (const l of p.layers) {
    const idx = Math.max(0, l.index) & 0x1f;
    const spd = Math.max(1, Math.round((l.speed / 60) * 1000));
    const maxP = Math.max(0, Math.min(100, l.power));
    const minP = l.minPower > 0 ? Math.max(0, Math.min(maxP, l.minPower)) : maxP;
    layerMin.set(l.index, minP);
    out.push(0xc9, 0x04, idx, ...encodeI35(spd));
    pushLayerPower(out, idx, minP, maxP, p.laser);
    out.push(0xca, 0x06, idx, ...encodeU35(l.color & 0x00ff_ffff));
    out.push(0xca, 0x41, idx, l.scan ? 0x02 : 0x00); // work mode: vector, 2 = scan (LightBurn fill)
    const [x0, y0, x1, y1] = layerBounds.get(l.index) ?? bounds ?? [0, 0, 0, 0];
    out.push(0xe7, 0x52, idx, ...encodeI35(x0), ...encodeI35(y0));
    out.push(0xe7, 0x53, idx, ...encodeI35(x1), ...encodeI35(y1));
    out.push(0xe7, 0x61, idx, ...encodeI35(x0), ...encodeI35(y0));
    out.push(0xe7, 0x62, idx, ...encodeI35(x1), ...encodeI35(y1));
  }
  if (p.layers.length > 0) out.push(0xca, 0x22, Math.max(...p.layers.map((l) => Math.max(0, l.index) & 0x1f))); // highest layer index
  // Pen and layer offsets, display offset and feed info: all zero.
  for (const op of [0x54, 0x55]) for (const axis of [0x00, 0x01]) out.push(0xe7, op, axis, ...encodeI35(0));
  out.push(0xf1, 0x03, ...encodeI35(0), ...encodeI35(0));
  out.push(0xe7, 0x0a, ...encodeI35(0));

  // Single-element array wrapper. The trailing values of `E7 08` are those of MeerK40t's
  // known-working output.
  if (bounds) {
    const [minX, minY, maxX, maxY] = bounds;
    out.push(0xea, 0x00, 0xe7, 0x60, 0x00, 0xe7, 0x0b, 0x00);
    out.push(0xe7, 0x13, ...encodeI35(minX), ...encodeI35(minY));
    out.push(0xe7, 0x17, ...encodeI35(maxX), ...encodeI35(maxY));
    out.push(0xe7, 0x23, ...encodeI35(0), ...encodeI35(0));
    out.push(0xe7, 0x24, 0x00, 0xe7, 0x08);
    for (const v of [1, 1, 0, 1123, -3328, 4, 3480]) out.push(...encodeI14(v));
  }

  // 4. Bewegungen & Schnitte
  let curPos: [number, number] | null = null;
  let curLayer = -32768;
  let curSpeed = -1;
  let curPower = -1;
  // True until the first power command after a layer start, which takes the layer's min power.
  let layerFresh = true;
  let airOn = false;
  // Scan layers are written like LightBurn's fill on a Ruida (compared byte by byte, #631):
  // layer start before the first move, one absolute move to the first line, every line one
  // absolute cut (A8), every other move one relative move (89), a plain block end.
  const scanSet = new Set(p.layers.filter((l) => l.scan).map((l) => l.index));
  let curScan = false;
  let forceAbs = false;
  // A scan layer is closed by the first move of another layer, so that layer's moves keep today's bytes
  let closed = false;
  let cutLen = 0;
  const endLayer = (nextScan: boolean | null) => {
    if (!curScan) pushLayerEnd(out);
    else {
      out.push(0xe7, 0x00);
      if (nextScan === false) out.push(0xca, 0x01, 0x00, 0xca, 0x01, 0x30); // what a vector layer start follows today
    }
  };

  for (let i = 0; i < n; i++) {
    const [rx, ry] = pts[i];
    if (curPos !== null && curPos[0] === rx && curPos[1] === ry) continue;
    const cut = mv.f[i] > 0 && mv.s[i] > 0;
    if (curScan && mv.layer[i] >= 0 && mv.layer[i] !== curLayer) {
      endLayer(scanSet.has(mv.layer[i]));
      curLayer = -32768;
      curScan = false;
      closed = true;
    }
    if (scanSet.has(mv.layer[i]) && mv.layer[i] !== curLayer) {
      if (curLayer !== -32768) endLayer(true);
      curLayer = mv.layer[i];
      curScan = true;
      closed = false;
      forceAbs = true;
      const idx = Math.max(0, curLayer) & 0x1f;
      airOn = p.air?.includes(curLayer) ?? false;
      out.push(0xca, 0x01, 0x01, 0xca, 0x02, idx, 0xca, 0x01, 0x30, 0xca, 0x01, 0x10, 0xca, 0x01, airOn ? 0x13 : 0x12);
      const l = p.layers.find((x) => x.index === curLayer)!;
      const spd = Math.max(1, Math.round((l.speed / 60) * 1000));
      const maxP = Math.max(0, Math.min(100, l.power));
      const max14 = Math.round((maxP * 16383) / 100);
      const min14 = Math.round(((layerMin.get(curLayer) ?? maxP) * 16383) / 100);
      out.push(0xc9, 0x02, ...encodeI35(spd));
      pushCutPower(out, min14, max14, p.laser);
      out.push(0xc6, 0x12, ...encodeI35(0), 0xc6, 0x13, ...encodeI35(0), 0xca, 0x03, 0x01);
      curSpeed = spd;
      curPower = max14;
      layerFresh = true;
    }
    if (cut) {
      if (curPos === null) {
        out.push(0x88, ...encodeI35(startUm[0]), ...encodeI35(startUm[1]));
        curPos = [startUm[0], startUm[1]];
      }
      if (mv.layer[i] !== curLayer) {
        if (curLayer !== -32768) endLayer(false);
        curLayer = mv.layer[i];
        curScan = false;
        closed = false;
        const idx = Math.max(0, curLayer) & 0x1f;
        out.push(0xca, 0x02, idx);
        out.push(0xca, 0x01, 0x10); // laser device 0
        airOn = p.air?.includes(curLayer) ?? false;
        out.push(0xca, 0x01, airOn ? 0x13 : 0x12);
        curSpeed = -1;
        curPower = -1;
        layerFresh = true;
        const l = p.layers.find((x) => x.index === curLayer);
        if (l) {
          // Layer start as in a hardware-tested job: speed, zero laser on/off delays,
          // the layer's powers, then enable the tube.
          const spd = Math.max(1, Math.round((l.speed / 60) * 1000));
          out.push(0xc9, 0x02, ...encodeI35(spd));
          out.push(0xc6, 0x12, ...encodeI35(0), 0xc6, 0x13, ...encodeI35(0));
          const maxP = Math.max(0, Math.min(100, l.power));
          const minP = layerMin.get(curLayer) ?? maxP;
          const max14 = Math.round((maxP * 16383) / 100);
          const min14 = Math.round((minP * 16383) / 100);
          pushCutPower(out, min14, max14, p.laser);
          curSpeed = spd;
          curPower = max14;
        }
        out.push(0xca, 0x03, 0x01); // enable laser tube
      }
      const spd = Math.max(1, Math.round((mv.f[i] / 60) * 1000));
      if (spd !== curSpeed) {
        curSpeed = spd;
        out.push(0xc9, 0x02, ...encodeI35(spd));
      }
      const pwPct = Math.max(0, Math.min(100, mv.s[i] * 100));
      const pw14 = Math.round((pwPct * 16383) / 100);
      if (pw14 !== curPower) {
        const lm = layerMin.get(curLayer);
        const minPct = layerFresh && lm !== undefined && lm > 0 ? Math.min(lm, pwPct) : pwPct;
        const min14 = Math.round((Math.max(0, Math.min(100, minPct)) * 16383) / 100);
        pushCutPower(out, min14, pw14, p.laser);
        curPower = pw14;
      }
      layerFresh = false;
    }

    if (curPos !== null) {
      const dx = rx - curPos[0];
      const dy = ry - curPos[1];
      if (dx === 0 && dy === 0) continue;
      const sx = dx >= -8192 && dx <= 8191;
      const sy = dy >= -8192 && dy <= 8191;
      if (cut) cutLen += Math.sqrt(dx * dx + dy * dy);
      if (curScan) {
        if (cut || forceAbs || !sx || !sy) out.push(cut ? 0xa8 : 0x88, ...encodeI35(rx), ...encodeI35(ry));
        else out.push(0x89, ...encodeI14(dx), ...encodeI14(dy));
      } else if (dy === 0 && sx) {
        out.push(cut ? 0xaa : 0x8a, ...encodeI14(dx));
      } else if (dx === 0 && sy) {
        out.push(cut ? 0xab : 0x8b, ...encodeI14(dy));
      } else if (sx && sy) {
        out.push(cut ? 0xa9 : 0x89, ...encodeI14(dx), ...encodeI14(dy));
      } else {
        out.push(cut ? 0xa8 : 0x88, ...encodeI35(rx), ...encodeI35(ry));
      }
    } else {
      out.push(0x88, ...encodeI35(rx), ...encodeI35(ry));
    }
    curPos = [rx, ry];
    forceAbs = false;
  }

  if (airOn) out.push(0xca, 0x01, 0x12);
  if (p.returnHome && curPos !== null && (curPos[0] !== startUm[0] || curPos[1] !== startUm[1])) {
    out.push(0x88, ...encodeI35(startUm[0]), ...encodeI35(startUm[1]));
  }
  // Footer: layer end, file checksum (the sum of the file's bytes including the end byte), end.
  if (!closed) endLayer(null);
  // With scan layers also LightBurn's array end and total laser-on length in mm (memory 0x0320)
  if (scanSet.size) {
    const len = encodeU35(Math.round(cutLen / 1000));
    out.push(0xeb, 0xe7, 0x00, 0xda, 0x01, 0x06, 0x20, ...len, ...len);
  }
  let sum = 0xd7;
  for (let i = fileStart; i < out.length; i++) sum += out[i];
  out.push(0xe5, 0x05, ...encodeI35(sum), 0xd7);
  return new Uint8Array(out);
}

function pushLayerEnd(out: number[]) {
  out.push(0xe7, 0x00, 0xca, 0x01, 0x00, 0xca, 0x01, 0x30);
}

/** Erzeugt die verwürfelten `.rd`-Bytes eines Auftrags */
export function writeRuida(mv: Moves, p: RuidaParams): Uint8Array {
  const m = p.magic || RUIDA_DEFAULT_MAGIC;
  return swizzle(writeRuidaPlain(mv, p), m);
}

export interface DecodedRuidaLayer {
  index: number;
  speed: number;
  power: number;
  minPower: number;
  air: boolean;
  color?: number;
}

export interface DecodedRuidaCut {
  from: [number, number];
  to: [number, number];
  layer: number;
  speed: number;
  power: number;
}

export interface DecodedRuidaJob {
  magic: number;
  startFrom: 'absolute' | 'user' | 'current';
  bounds: [number, number, number, number] | null;
  layers: Map<number, DecodedRuidaLayer>;
  cuts: DecodedRuidaCut[];
  rapids: number;
  eof: boolean;
  filename?: string;
  upload: boolean;
}

function readAsciiZ(c: Uint8Array, off: number): string {
  let out = '';
  for (let i = off; i < c.length; i++) {
    const b = c[i];
    if (b === 0 || b >= 0x80) break;
    out += String.fromCharCode(b);
  }
  return out.trim();
}

export function decodeRuida(raw: Uint8Array, magicHint?: number): DecodedRuidaJob {
  const magic = magicHint ?? magicForFile(raw);
  const plain = unswizzle(raw, magic);
  let startFrom: 'absolute' | 'user' | 'current' = 'absolute';
  let minBound: [number, number] | null = null;
  let maxBound: [number, number] | null = null;
  const layers = new Map<number, DecodedRuidaLayer>();
  const cuts: DecodedRuidaCut[] = [];
  let rapids = 0;
  let eof = false;
  let filename: string | undefined;
  let upload = false;

  let pos: [number, number] = [0, 0];
  let curLayer = 0;
  let curSpeed = 1200;
  let curPower = 50;

  const ensureLayer = (idx: number): DecodedRuidaLayer => {
    let l = layers.get(idx);
    if (!l) {
      l = { index: idx, speed: 1200, power: 50, minPower: 0, air: false };
      layers.set(idx, l);
    }
    return l;
  };

  for (const c of splitCommands(plain)) {
    if (!c.length) continue;
    const b0 = c[0];
    const b1 = c[1] ?? 0;
    const b2 = c[2] ?? 0;
    switch (b0) {
      case 0x88:
      case 0xa8: {
        const x = mm(c, 1);
        const y = mm(c, 6);
        if (x !== null && y !== null) {
          const to: [number, number] = [x, y];
          if (b0 === 0xa8) cuts.push({ from: pos, to, layer: curLayer, speed: curSpeed, power: curPower });
          else rapids++;
          pos = to;
        }
        break;
      }
      case 0x89:
      case 0xa9: {
        const dx = mmShort(c, 1);
        const dy = mmShort(c, 3);
        if (dx !== null && dy !== null) {
          const to: [number, number] = [pos[0] + dx, pos[1] + dy];
          if (b0 === 0xa9) cuts.push({ from: pos, to, layer: curLayer, speed: curSpeed, power: curPower });
          else rapids++;
          pos = to;
        }
        break;
      }
      case 0x8a:
      case 0xaa: {
        const dx = mmShort(c, 1);
        if (dx !== null) {
          const to: [number, number] = [pos[0] + dx, pos[1]];
          if (b0 === 0xaa) cuts.push({ from: pos, to, layer: curLayer, speed: curSpeed, power: curPower });
          else rapids++;
          pos = to;
        }
        break;
      }
      case 0x8b:
      case 0xab: {
        const dy = mmShort(c, 1);
        if (dy !== null) {
          const to: [number, number] = [pos[0], pos[1] + dy];
          if (b0 === 0xab) cuts.push({ from: pos, to, layer: curLayer, speed: curSpeed, power: curPower });
          else rapids++;
          pos = to;
        }
        break;
      }
      case 0x80: {
        const v = mm(c, 2);
        if (v !== null) {
          if (b1 === 0x00) {
            pos = [v, pos[1]];
            rapids++;
          } else if (b1 === 0x01) {
            pos = [pos[0], v];
            rapids++;
          }
        }
        break;
      }
      case 0xc7: {
        const p = power(c, 1);
        if (p !== null) curPower = p;
        break;
      }
      case 0xc6: {
        if (b1 === 0x01 || b1 === 0x21) {
          const p = power(c, 2);
          if (p !== null) ensureLayer(curLayer).minPower = p;
        } else if (b1 === 0x02 || b1 === 0x22) {
          const p = power(c, 2);
          if (p !== null) {
            curPower = p;
            const l = ensureLayer(curLayer);
            if (l.power === 0) l.power = p;
          }
        } else if (b1 === 0x31 || b1 === 0x41) {
          const p = power(c, 3);
          if (p !== null && p > 0) ensureLayer(b2).minPower = p;
        } else if (b1 === 0x32 || b1 === 0x42) {
          const p = power(c, 3);
          if (p !== null && p > 0) ensureLayer(b2).power = p;
        }
        break;
      }
      case 0xc9: {
        if (b1 === 0x02) {
          const s = speed(c, 2);
          if (s !== null) curSpeed = s * 60;
        } else if (b1 === 0x04) {
          const s = speed(c, 3);
          if (s !== null) ensureLayer(b2).speed = s * 60;
        }
        break;
      }
      case 0xca: {
        if (b1 === 0x01) {
          if (b2 === 0x13) ensureLayer(curLayer).air = true;
        } else if (b1 === 0x02) {
          curLayer = b2;
          const l = ensureLayer(curLayer);
          curSpeed = l.speed;
          curPower = l.power;
        } else if (b1 === 0x06) {
          const col = u35(c, 3);
          if (col !== null) ensureLayer(b2).color = col & 0x00ff_ffff;
        }
        break;
      }
      case 0xe7: {
        if (b1 === 0x01) {
          const s = readAsciiZ(c, 2);
          if (s) filename = s;
        } else if (b1 === 0x03) {
          const x = mm(c, 2);
          const y = mm(c, 7);
          if (x !== null && y !== null) minBound = [x, y];
        } else if (b1 === 0x07) {
          const x = mm(c, 2);
          const y = mm(c, 7);
          if (x !== null && y !== null) maxBound = [x, y];
        }
        break;
      }
      case 0xe8: {
        if (b1 === 0x02) {
          upload = true;
          const s = readAsciiZ(c, 2);
          if (s) filename = s;
        }
        break;
      }
      case 0xd8: {
        if (b1 === 0x10) startFrom = 'absolute';
        else if (b1 === 0x11) startFrom = 'user';
        else if (b1 === 0x12) startFrom = 'current';
        break;
      }
      case 0xd7:
        eof = true;
        break;
    }
  }

  const bounds: [number, number, number, number] | null =
    minBound && maxBound ? [minBound[0], minBound[1], maxBound[0], maxBound[1]] : null;

  return { magic, startFrom, bounds, layers, cuts, rapids, eof, ...(filename ? { filename } : {}), upload };
}

/**
 * Konvertiert eine `.rd`-Datei in KizamuBeam-Objekte und Layer-Einstellungen (wie `convertLbrn` für `.lbrn2`).
 */
export function importRuida(
  raw: Uint8Array,
  bedW: number,
  bedH: number,
  origin: RuidaOrigin = 'top-right',
): LbrnResult {
  const dec = decodeRuida(raw);
  const layers: Record<number, Layer> = {};
  for (const [idx, dl] of dec.layers.entries()) {
    const li = idx % 30;
    const L = defaultLayer(li);
    L.mode = 'line';
    L.speed = Math.max(1, Math.round(dl.speed));
    L.power = Math.max(0, Math.min(100, Math.round(dl.power * 10) / 10));
    const minP = Math.max(0, Math.min(L.power, Math.round(dl.minPower * 10) / 10));
    L.minPower = Math.abs(minP - L.power) < 0.05 ? 0 : minP;
    L.air = dl.air;
    L.output = true;
    L.show = true;
    layers[li] = L;
  }

  // Ruida-Koordinaten -> KizamuBeam-Bettkoordinaten (Ursprung vorne links, +Y nach hinten)
  // -> Dokumentkoordinaten (Ursprung oben links, +Y nach unten)
  const [fx, fy] = flipAxes(origin);
  const toDoc = (rx: number, ry: number): { x: number; y: number } => {
    if (dec.startFrom === 'absolute') {
      const bx = fx ? bedW - rx : rx;
      const by = fy ? bedH - ry : ry;
      return { x: bx, y: bedH - by };
    }
    const bx = fx ? -rx : rx;
    const by = fy ? -ry : ry;
    return { x: bx, y: -by };
  };

  // Zusammenhängende Schnittsegmente je Layer zu Polygonzügen verbinden
  const byLayer = new Map<number, SubPath[]>();
  let curSub: SubPath | null = null;
  let lastPt: { x: number; y: number } | null = null;
  let lastLayer = -1;

  for (const c of dec.cuts) {
    const li = c.layer % 30;
    const p0 = toDoc(c.from[0], c.from[1]);
    const p1 = toDoc(c.to[0], c.to[1]);
    const cont =
      curSub !== null &&
      lastLayer === li &&
      lastPt !== null &&
      Math.hypot(p0.x - lastPt.x, p0.y - lastPt.y) < 1e-3;
    if (!cont) {
      if (curSub && curSub.nodes.length > 1) {
        const first = curSub.nodes[0];
        const last = curSub.nodes[curSub.nodes.length - 1];
        if (curSub.nodes.length > 2 && Math.hypot(first.x - last.x, first.y - last.y) < 1e-3) {
          curSub.nodes.pop();
          curSub.closed = true;
        }
      }
      curSub = { nodes: [{ x: p0.x, y: p0.y }, { x: p1.x, y: p1.y }], closed: false };
      let list = byLayer.get(li);
      if (!list) {
        list = [];
        byLayer.set(li, list);
      }
      list.push(curSub);
    } else {
      curSub!.nodes.push({ x: p1.x, y: p1.y });
    }
    lastPt = p1;
    lastLayer = li;
  }
  if (curSub && curSub.nodes.length > 1) {
    const first = curSub.nodes[0];
    const last = curSub.nodes[curSub.nodes.length - 1];
    if (curSub.nodes.length > 2 && Math.hypot(first.x - last.x, first.y - last.y) < 1e-3) {
      curSub.nodes.pop();
      curSub.closed = true;
    }
  }

  // Bei relativen Jobs (oder wenn Punkte im Negativen liegen) in den Arbeitsbereich rücken
  if (dec.startFrom !== 'absolute') {
    let minX = Infinity,
      minY = Infinity;
    for (const subs of byLayer.values()) {
      for (const sp of subs) {
        for (const n of sp.nodes) {
          if (n.x < minX) minX = n.x;
          if (n.y < minY) minY = n.y;
        }
      }
    }
    if (isFinite(minX) && isFinite(minY)) {
      const dx = 10 - minX;
      const dy = 10 - minY;
      for (const subs of byLayer.values()) {
        for (const sp of subs) {
          for (const n of sp.nodes) {
            n.x += dx;
            n.y += dy;
          }
        }
      }
    }
  }

  const objs: Obj[] = [];
  for (const [li, subs] of byLayer.entries()) {
    for (const sp of subs) {
      objs.push({
        id: newId(),
        m: [...IDENT],
        layer: li,
        shape: { kind: 'path', subs: [sp] },
      });
    }
  }

  return { objs, layers, assets: {}, texts: [], notes: [] };
}
