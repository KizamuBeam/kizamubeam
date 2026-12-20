// Ruida DSP controllers (RDC6442/6445, RDC6332, RDLC320 …) as a driver plugin (#616): the reference driver.
// KizamuBeam drives Ruida itself too (src/ruida.ts, src-tauri/link/src/ruida_link.rs); this plugin shows that
// the driver contract carries a real protocol, and a test checks that its job bytes are identical to the
// built-in ones (scripts/plugin-driver-test.ts).
//
// Protocol: every byte is scrambled with the controller's magic byte. Over USB (serial) the scrambled bytes go
// as they are, without acknowledgement. Over UDP (port 50200) each packet carries a 16-bit checksum and is
// acknowledged with a scrambled 0xCC (0xCF: send again); replies go to port 40200.
import { defineDriver, fromHex, hex, type DriverDevice, type DriverJob, type DriverStep } from '../../sdk/ts/index';

type Origin = 'top-right' | 'top-left' | 'bottom-left' | 'bottom-right';
type Laser = '1' | '2' | 'both';

const ACK = 0xcc;
const NAK = 0xcf;
/** Largest UDP payload; the job is cut at command boundaries */
const MAX_UDP_PAYLOAD = 1000;
const MEM = { STATUS: 0x0200, POS_X: 0x0221, POS_Y: 0x0231, CARD_ID: 0x02fe };
const STATUS_JOB_RUNNING = 0x01;
const STATUS_PAUSED = 0x02;
const STATUS_MOVING = 0x0100_0000;

// ---------- Encoding ----------

const swizzleByte = (b: number, magic: number) => ((((b & 0x7e) | ((b >> 7) & 1) | ((b & 1) << 7)) ^ magic) + 1) & 0xff;
const unswizzleByte = (b: number, magic: number) => {
  const u = ((b - 1) & 0xff) ^ magic;
  return (u & 0x7e) | ((u >> 7) & 1) | ((u & 1) << 7);
};
/** Scrambling by table: a job has tens of thousands of bytes */
const tables = new Map<number, Uint8Array>();
const swizzle = (d: number[], magic: number) => {
  let t = tables.get(magic);
  if (!t) tables.set(magic, (t = Uint8Array.from({ length: 256 }, (_, b) => swizzleByte(b, magic))));
  const out = new Array<number>(d.length);
  for (let i = 0; i < d.length; i++) out[i] = t[d[i]];
  return out;
};

const encodeU35 = (v: number) => {
  const u = v >>> 0;
  return [(u >>> 28) & 0x7f, (u >>> 21) & 0x7f, (u >>> 14) & 0x7f, (u >>> 7) & 0x7f, u & 0x7f];
};
/** Appends a 35-bit value (5 bytes of 7 bits) without a temporary array: jobs have many of them */
const put35 = (out: number[], v: number) => {
  const u = v >>> 0;
  out.push((u >>> 28) & 0x7f, (u >>> 21) & 0x7f, (u >>> 14) & 0x7f, (u >>> 7) & 0x7f, u & 0x7f);
};
const put14 = (out: number[], v: number) => {
  const u = v & 0x3fff;
  out.push((u >> 7) & 0x7f, u & 0x7f);
};
const encodeI35 = (v: number) => encodeU35(v | 0);
const encodeI14 = (v: number) => {
  const u = v & 0x3fff;
  return [(u >> 7) & 0x7f, u & 0x7f];
};
const encodePower = (percent: number) => encodeI14(Math.round((Math.max(0, Math.min(100, percent)) * 16383) / 100));
const u35 = (d: number[], off: number) => {
  let v = 0;
  for (let i = 0; i < 5; i++) v = v * 128 + (d[off + i] & 0x7f);
  return v;
};
/** Signed 35-bit value as the controller reports positions (low 32 bits, two's complement) */
const i35 = (d: number[], off: number) => {
  let v = 0n;
  for (let i = 0; i < 5; i++) v = (v << 7n) | BigInt(d[off + i] & 0x7f);
  return Number(v & 0xffff_ffffn) | 0;
};

const flip = (o: Origin): [boolean, boolean] => (o === 'top-left' ? [false, true] : o === 'bottom-left' ? [false, false] : o === 'bottom-right' ? [true, false] : [true, true]);
const toAbs = (o: Origin, w: number, h: number, x: number, y: number): [number, number] => {
  const [fx, fy] = flip(o);
  return [fx ? w - x : x, fy ? h - y : y];
};
const toRel = (o: Origin, dx: number, dy: number): [number, number] => {
  const [fx, fy] = flip(o);
  return [fx ? -dx : dx, fy ? -dy : dy];
};

interface Cfg {
  origin: Origin;
  magic: number;
  laser: Laser;
  udp: boolean;
  bedW: number;
  bedH: number;
}
const cfgOf = (d: DriverDevice): Cfg => ({
  origin: (['top-right', 'top-left', 'bottom-left', 'bottom-right'].includes(d.settings.origin as string) ? d.settings.origin : 'top-right') as Origin,
  magic: d.settings.magic === '11' ? 0x11 : d.settings.magic === '38' ? 0x38 : 0x88,
  laser: (d.settings.laser === '2' || d.settings.laser === 'both' ? d.settings.laser : '1') as Laser,
  udp: d.transport === 'udp',
  bedW: d.bedW,
  bedH: d.bedH,
});
/** Settings of the open connection (from connect); the defaults until then */
let cfg: Cfg = { origin: 'top-right', magic: 0x88, laser: '1', udp: false, bedW: 600, bedH: 400 };

/** Bytes as written: a UDP packet (checksum + scrambled) or scrambled bytes for USB and files */
function frame(plain: number[], c: Cfg): number[] {
  const data = swizzle(plain, c.magic);
  if (!c.udp) return data;
  let sum = 0;
  for (const b of data) sum = (sum + b) & 0xffff;
  return [(sum >> 8) & 0xff, sum & 0xff, ...data];
}

const memRead = (addr: number) => [0xda, 0x00, (addr >> 7) & 0x7f, addr & 0x7f];
/** A memory read and its reply: over UDP the acknowledgement plus a packet, over USB the plain reply */
const readStep = (addr: number): DriverStep => ({ send: hex(frame(memRead(addr), cfg)), replyBytes: cfg.udp ? 12 : 10, replyMs: cfg.udp ? 500 : 150 });
/** A command that is only acknowledged (UDP) or not answered at all (USB) */
const cmdStep = (plain: number[]): DriverStep => (cfg.udp ? { send: hex(frame(plain, cfg)), replyBytes: 1, replyMs: 4000 } : { send: hex(frame(plain, cfg)) });

/** Finds the reply `DA 01 <addr> <5 bytes>` in what arrived (skipping acknowledgement and checksum) */
function memReply(rxHex: string, addr: number): number[] | null {
  const plain = Array.from(fromHex(rxHex), (b) => unswizzleByte(b, cfg.magic));
  for (let i = 0; i + 9 <= plain.length; i++) {
    if (plain[i] === 0xda && plain[i + 1] === 0x01 && (((plain[i + 2] & 0x7f) << 7) | (plain[i + 3] & 0x7f)) === addr) return plain.slice(i + 4, i + 9);
  }
  return null;
}

/** Laser-off move: speed first (otherwise the controller keeps its last one), then the target */
function moveCmd(relative: boolean, x: number, y: number, feed: number): number[] {
  const speed = Number.isFinite(feed) ? Math.min(2000, Math.max(1, feed / 60)) : 100;
  return [0xc9, 0x02, ...encodeI35(Math.round(speed * 1000)), 0xd9, 0x10, relative ? 0x02 : 0x00, ...encodeI35(Math.round(x * 1000)), ...encodeI35(Math.round(y * 1000))];
}

const CARDS: Record<number, string> = {
  0x6510_6510: 'RDC6442S', 0x6500_6500: 'RDC6442G', 0x6545_6545: 'RDC6445G', 0x6546_6546: 'RDC6445S',
  0x6532_6532: 'RDC6332G', 0x6520_6520: 'RDLC320A', 0x6584_6584: 'RDC8445S',
};

// ---------- Job ----------

interface Layer {
  index: number;
  speed: number;
  power: number;
  minPower: number;
  color: number;
}

const bgr = (hexColor: string) => {
  const n = parseInt(hexColor.replace(/^#/, ''), 16);
  return isNaN(n) ? 0 : ((n & 0xff) << 16) | (n & 0xff00) | ((n >> 16) & 0xff);
};

/** Layers with laser moves, in the order they first cut; speed mm/min, powers in percent */
function jobLayers(j: DriverJob): Layer[] {
  const seen = new Map<number, { maxS: number; maxF: number }>();
  const m = j.moves;
  for (let i = 0; i < m.x.length; i++) {
    if (m.f[i] <= 0 || m.s[i] <= 0 || m.layer[i] < 0) continue;
    const cur = seen.get(m.layer[i]);
    if (!cur) seen.set(m.layer[i], { maxS: m.s[i], maxF: m.f[i] });
    else ((cur.maxS = Math.max(cur.maxS, m.s[i])), (cur.maxF = Math.max(cur.maxF, m.f[i])));
  }
  return [...seen].map(([index, st]) => {
    const L = j.layers.find((l) => l.index === index);
    const known = L && L.speed > 0;
    // Back to the percent the user typed (0.07 * 100 is 7.000000000000001)
    const pct = (v: number) => Math.round(v * 100 * 1e9) / 1e9;
    return { index, speed: known ? L.speed : st.maxF, power: known ? pct(L.power) : st.maxS * 100, minPower: known ? pct(L.minPower) : 0, color: bgr(L?.color ?? '#000000') };
  });
}

function pushLayerPower(out: number[], idx: number, minP: number, maxP: number, laser: Laser) {
  const mn = encodePower(minP), mx = encodePower(maxP), z = encodePower(0);
  if (laser === '2') out.push(0xc6, 0x31, idx, ...z, 0xc6, 0x32, idx, ...z, 0xc6, 0x41, idx, ...mn, 0xc6, 0x42, idx, ...mx);
  else if (laser === 'both') out.push(0xc6, 0x31, idx, ...mn, 0xc6, 0x32, idx, ...mx, 0xc6, 0x41, idx, ...mn, 0xc6, 0x42, idx, ...mx);
  else out.push(0xc6, 0x31, idx, ...mn, 0xc6, 0x32, idx, ...mx);
}

function pushCutPower(out: number[], min14: number, max14: number, laser: Laser) {
  const mn = encodeI14(min14), mx = encodeI14(max14), z = encodeI14(0);
  if (laser === '2') out.push(0xc6, 0x01, ...z, 0xc6, 0x02, ...z, 0xc6, 0x21, ...mn, 0xc6, 0x22, ...mx);
  else if (laser === 'both') out.push(0xc6, 0x01, ...mn, 0xc6, 0x02, ...mx, 0xc6, 0x21, ...mn, 0xc6, 0x22, ...mx);
  else out.push(0xc6, 0x01, ...mn, 0xc6, 0x02, ...mx);
}

const pushLayerEnd = (out: number[]) => out.push(0xe7, 0x00, 0xca, 0x01, 0x00, 0xca, 0x01, 0x30);

/** The plain (unscrambled) commands of a job */
function writePlain(j: DriverJob, c: Cfg): number[] {
  const m = j.moves;
  const n = m.x.length;
  const out: number[] = [];
  const um = (v: number) => Math.round(v * 1000);
  const map = (x: number, y: number): [number, number] => {
    const [rx, ry] = j.startFrom === 'absolute' ? toAbs(c.origin, j.bed.w, j.bed.h, x, y) : toRel(c.origin, x - j.start.x, y - j.start.y);
    return [um(rx), um(ry)];
  };
  out.push(0xd8, j.startFrom === 'user' ? 0x11 : j.startFrom === 'current' ? 0x12 : 0x10);
  const startUm = map(j.start.x, j.start.y);
  const pts: [number, number][] = new Array(n);
  for (let i = 0; i < n; i++) pts[i] = map(m.x[i], m.y[i]);

  // Header: absolute coordinates, reference point set, block cutting off, start process, no feed repeat
  out.push(0xe6, 0x01, 0xf0, 0xf1, 0x02, 0x00, 0xd8, 0x00);
  out.push(0xe7, 0x06, ...encodeI35(0), ...encodeI35(0), 0xe7, 0x38, 0x00);

  // Bounds of the job (feed moves) and of each layer's cuts
  let bounds: [number, number, number, number] | null = null;
  const layerBounds = new Map<number, [number, number, number, number]>();
  if (n > 0) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const hasFeed = m.f.some((f) => f > 0);
    let prev = startUm;
    for (let i = 0; i < n; i++) {
      const [rx, ry] = pts[i];
      if (!hasFeed || m.f[i] > 0) {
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
      if (m.f[i] > 0 && m.s[i] > 0) {
        let b = layerBounds.get(m.layer[i]);
        if (!b) layerBounds.set(m.layer[i], (b = [Infinity, Infinity, -Infinity, -Infinity]));
        if (prev[0] < b[0]) b[0] = prev[0];
        if (prev[1] < b[1]) b[1] = prev[1];
        if (prev[0] > b[2]) b[2] = prev[0];
        if (prev[1] > b[3]) b[3] = prev[1];
        if (rx < b[0]) b[0] = rx;
        if (ry < b[1]) b[1] = ry;
        if (rx > b[2]) b[2] = rx;
        if (ry > b[3]) b[3] = ry;
      }
      prev = [rx, ry];
    }
    bounds = [minX, minY, maxX, maxY];
    out.push(0xe7, 0x03, ...encodeI35(minX), ...encodeI35(minY), 0xe7, 0x07, ...encodeI35(maxX), ...encodeI35(maxY));
    out.push(0xe7, 0x50, ...encodeI35(minX), ...encodeI35(minY), 0xe7, 0x51, ...encodeI35(maxX), ...encodeI35(maxY));
  }
  out.push(0xe7, 0x04);
  for (const v of [1, 1, 0, 0, 0, 0, 0]) out.push(...encodeI14(v));
  out.push(0xe7, 0x05, 0x00);

  // Layer table
  const layers = jobLayers(j);
  const layerMin = new Map<number, number>();
  for (const l of layers) {
    const idx = Math.max(0, l.index) & 0x1f;
    const spd = Math.max(1, Math.round((l.speed / 60) * 1000));
    const maxP = Math.max(0, Math.min(100, l.power));
    const minP = l.minPower > 0 ? Math.max(0, Math.min(maxP, l.minPower)) : maxP;
    layerMin.set(l.index, minP);
    out.push(0xc9, 0x04, idx, ...encodeI35(spd));
    pushLayerPower(out, idx, minP, maxP, c.laser);
    out.push(0xca, 0x06, idx, ...encodeU35(l.color & 0x00ff_ffff), 0xca, 0x41, idx, 0x00);
    const [x0, y0, x1, y1] = layerBounds.get(l.index) ?? bounds ?? [0, 0, 0, 0];
    out.push(0xe7, 0x52, idx, ...encodeI35(x0), ...encodeI35(y0), 0xe7, 0x53, idx, ...encodeI35(x1), ...encodeI35(y1));
    out.push(0xe7, 0x61, idx, ...encodeI35(x0), ...encodeI35(y0), 0xe7, 0x62, idx, ...encodeI35(x1), ...encodeI35(y1));
  }
  if (layers.length) out.push(0xca, 0x22, Math.max(...layers.map((l) => Math.max(0, l.index) & 0x1f)));
  for (const op of [0x54, 0x55]) for (const axis of [0x00, 0x01]) out.push(0xe7, op, axis, ...encodeI35(0));
  out.push(0xf1, 0x03, ...encodeI35(0), ...encodeI35(0), 0xe7, 0x0a, ...encodeI35(0));
  if (bounds) {
    const [minX, minY, maxX, maxY] = bounds;
    out.push(0xea, 0x00, 0xe7, 0x60, 0x00, 0xe7, 0x0b, 0x00);
    out.push(0xe7, 0x13, ...encodeI35(minX), ...encodeI35(minY), 0xe7, 0x17, ...encodeI35(maxX), ...encodeI35(maxY));
    out.push(0xe7, 0x23, ...encodeI35(0), ...encodeI35(0), 0xe7, 0x24, 0x00, 0xe7, 0x08);
    for (const v of [1, 1, 0, 1123, -3328, 4, 3480]) out.push(...encodeI14(v));
  }

  // Moves and cuts
  const air = new Set(j.layers.filter((l) => l.air).map((l) => l.index));
  let cur: [number, number] | null = null;
  let curLayer = -32768, curSpeed = -1, curPower = -1;
  let layerFresh = true, airOn = false;
  for (let i = 0; i < n; i++) {
    const [rx, ry] = pts[i];
    if (cur !== null && cur[0] === rx && cur[1] === ry) continue;
    const cut = m.f[i] > 0 && m.s[i] > 0;
    if (cut) {
      if (cur === null) {
        out.push(0x88, ...encodeI35(startUm[0]), ...encodeI35(startUm[1]));
        cur = [startUm[0], startUm[1]];
      }
      if (m.layer[i] !== curLayer) {
        if (curLayer !== -32768) pushLayerEnd(out);
        curLayer = m.layer[i];
        out.push(0xca, 0x02, Math.max(0, curLayer) & 0x1f, 0xca, 0x01, 0x10);
        airOn = air.has(curLayer);
        out.push(0xca, 0x01, airOn ? 0x13 : 0x12);
        curSpeed = -1;
        curPower = -1;
        layerFresh = true;
        const l = layers.find((x) => x.index === curLayer);
        if (l) {
          const spd = Math.max(1, Math.round((l.speed / 60) * 1000));
          out.push(0xc9, 0x02, ...encodeI35(spd), 0xc6, 0x12, ...encodeI35(0), 0xc6, 0x13, ...encodeI35(0));
          const maxP = Math.max(0, Math.min(100, l.power));
          const minP = layerMin.get(curLayer) ?? maxP;
          const max14 = Math.round((maxP * 16383) / 100);
          pushCutPower(out, Math.round((minP * 16383) / 100), max14, c.laser);
          curSpeed = spd;
          curPower = max14;
        }
        out.push(0xca, 0x03, 0x01);
      }
      const spd = Math.max(1, Math.round((m.f[i] / 60) * 1000));
      if (spd !== curSpeed) (out.push(0xc9, 0x02), put35(out, (curSpeed = spd)));
      const pct = Math.max(0, Math.min(100, m.s[i] * 100));
      const pw14 = Math.round((pct * 16383) / 100);
      if (pw14 !== curPower) {
        const lm = layerMin.get(curLayer);
        const minPct = layerFresh && lm !== undefined && lm > 0 ? Math.min(lm, pct) : pct;
        pushCutPower(out, Math.round((Math.max(0, Math.min(100, minPct)) * 16383) / 100), pw14, c.laser);
        curPower = pw14;
      }
      layerFresh = false;
    }
    if (cur !== null) {
      const dx = rx - cur[0], dy = ry - cur[1];
      if (dx === 0 && dy === 0) continue;
      const sx = dx >= -8192 && dx <= 8191, sy = dy >= -8192 && dy <= 8191;
      if (dy === 0 && sx) (out.push(cut ? 0xaa : 0x8a), put14(out, dx));
      else if (dx === 0 && sy) (out.push(cut ? 0xab : 0x8b), put14(out, dy));
      else if (sx && sy) (out.push(cut ? 0xa9 : 0x89), put14(out, dx), put14(out, dy));
      else (out.push(cut ? 0xa8 : 0x88), put35(out, rx), put35(out, ry));
    } else (out.push(0x88), put35(out, rx), put35(out, ry));
    cur = [rx, ry];
  }
  if (airOn) out.push(0xca, 0x01, 0x12);
  if (j.returnHome && cur !== null && (cur[0] !== startUm[0] || cur[1] !== startUm[1])) out.push(0x88, ...encodeI35(startUm[0]), ...encodeI35(startUm[1]));
  // Footer: layer end, file checksum (sum of all bytes including the end byte), end
  pushLayerEnd(out);
  let sum = 0xd7;
  for (let i = 0; i < out.length; i++) sum += out[i];
  out.push(0xe5, 0x05, ...encodeI35(sum), 0xd7);
  return out;
}

/** Commands start with a byte ≥ 0x80; UDP packets are cut between commands */
function packets(plain: number[], c: Cfg): string[] {
  const out: string[] = [];
  let cur: number[] = [];
  let i = 0;
  while (i < plain.length) {
    let e = i + 1;
    while (e < plain.length && plain[e] < 0x80) e++;
    const cmd = plain.slice(i, e);
    if (cur.length && cur.length + cmd.length > MAX_UDP_PAYLOAD) ((out.push(hex(frame(cur, c)))), (cur = []));
    cur.push(...cmd);
    i = e;
  }
  if (cur.length) out.push(hex(frame(cur, c)));
  return out;
}

// ---------- Driver ----------

defineDriver({
  encodeCommand(c) {
    switch (c.cmd) {
      case 'connect': {
        cfg = cfgOf(c.device);
        const stop = hex(frame([0xd8, 0x01], cfg));
        // Over UDP every packet is acknowledged with a scrambled 0xCC; over USB nothing is
        const session = cfg.udp ? { stop, ack: hex([swizzleByte(ACK, cfg.magic)]), nak: hex([swizzleByte(NAK, cfg.magic)]) } : { stop, ack: null, nak: null };
        return { steps: [readStep(MEM.CARD_ID)], session };
      }
      case 'status':
        return { steps: [readStep(MEM.STATUS), readStep(MEM.POS_X), readStep(MEM.POS_Y)] };
      case 'jog': {
        const [dx, dy] = toRel(cfg.origin, c.dx, c.dy);
        return cmdStep(moveCmd(true, dx, dy, c.feed));
      }
      case 'move': {
        const [x, y] = toAbs(cfg.origin, cfg.bedW, cfg.bedH, c.x, c.y);
        return cmdStep(moveCmd(false, x, y, c.feed));
      }
      case 'home':
        return cmdStep([0xd8, 0x2a]);
      case 'pause':
        return cmdStep([0xd8, 0x02]);
      case 'resume':
        return cmdStep([0xd8, 0x03]);
    }
    return null;
  },

  decode(r) {
    if (r.cmd === 'connect') {
      const id = memReply(r.rxs[0] ?? '', MEM.CARD_ID);
      if (!id) return { ok: false, message: 'No answer from the Ruida controller: check the address or port, the magic byte and that no other laser program is connected.' };
      const card = u35(id, 0);
      return { ok: true, message: `Ruida ${CARDS[card] ?? '0x' + card.toString(16).toUpperCase()}` };
    }
    if (r.cmd !== 'status') return null;
    const st = memReply(r.rxs[0] ?? '', MEM.STATUS);
    if (!st) return null;
    const bits = u35(st, 0);
    const state = bits & STATUS_PAUSED ? 'Hold' : bits & (STATUS_JOB_RUNNING | STATUS_MOVING) ? 'Run' : 'Idle';
    const px = memReply(r.rxs[1] ?? '', MEM.POS_X), py = memReply(r.rxs[2] ?? '', MEM.POS_Y);
    if (!px || !py) return { state };
    const [x, y] = toAbs(cfg.origin, cfg.bedW, cfg.bedH, i35(px, 0) / 1000, i35(py, 0) / 1000);
    return { state, pos: [x, y] };
  },

  encodeJob(j) {
    const c = cfgOf(j.device);
    const plain = writePlain(j, c);
    return c.udp ? { packets: packets(plain, c) } : { data: hex(swizzle(plain, c.magic)) };
  },
});
