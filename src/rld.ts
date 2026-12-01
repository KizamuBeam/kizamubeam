// RDWorks projects (.rld, header `RDFILEVER8.0.01`): layers with their settings, paths, pictures, text
// outlines and groups.
// The format isn't published. The layout below was worked out by BurnCraft (GPL-3.0-or-later,
// https://github.com/DnG-Crafts/BurnCraft, crates/bc-io/src/rld.rs) from files saved by RDWorks V8.01.65;
// this is a port of its reader.
//
// - Little-endian; lengths in mm (f64), Y measured up from the bottom of the work area.
// - A header with the work area size and one Pascal string (the text tool's default text); everything
//   after that string moves with its length.
// - Two fixed-size tables of palette-indexed defaults, then the layer list: one record per layer
//   (1153 bytes for Laser Cut, 1011 for Laser Scan) with colour, output switch, speed (mm/s), powers and
//   (scan layers) line interval.
// - The objects: a list (a count, then the items, with a 195-byte gap ending in the next item's header
//   between them) of paths (lines and cubic Béziers), bitmaps (an embedded BMP placed by its bounding
//   box), dots, text (its outline paths) and groups (a bounding box, then a list of their own). Each item
//   names its layer by the layer's colour.
import type { LbrnResult } from './lbrn';
import { t, tn } from './i18n';
import { DEFAULT_ADJUST, defaultLayer, IDENT, Layer, newId, Node, Obj, PALETTE, SubPath } from './model';

export const RLD_MAGIC = '\x0fRDFILEVER8.0.01';
const OFF_WORK = 20;
const OFF_TEXT = 254;
/** End of the two fixed tables, for a 4-character header string */
const TAIL = 554_249;
/** The layer list starts this far before the end of the tables */
const LAYER_LIST_BACK = 833;
const LAYER_CUT_SIZE = 1153;
const LAYER_SCAN_SIZE = 1011;
/** Scan layers: the line interval (f64, mm) in the layer record */
const SCAN_INTERVAL_AT = 855;
const SEGMENT_SIZE = 74;
/** Dots come in as circles this size (mm) */
const DOT_RADIUS = 0.1;
/** Between items: 182 bytes not understood, then the next item's 13-byte header */
const ITEM_GAP = 195;
/** KizamuBeam's layer count */
const LAYER_COUNT = 30;

const KIND_PATH = 1;
const KIND_BITMAP = 2;
/** A dot: a bounding box of no size, then the point. The next item follows it without a gap. */
const KIND_DOT = 3;
/** A group: its bounding box, then a list of its members */
const KIND_GROUP = 4;
/** Text: the string and its properties, then a list of its outline paths */
const KIND_TEXT = 5;

export const isRld = (bytes: Uint8Array) => bytes.length >= RLD_MAGIC.length && [...RLD_MAGIC].every((c, i) => bytes[i] === c.charCodeAt(0));

class Reader {
  private view: DataView;
  constructor(readonly b: Uint8Array) {
    this.view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  private need(at: number, n: number) {
    if (at < 0 || at + n > this.b.length) throw new Error(t('Die Datei endet zu früh.'));
  }
  u8(at: number) {
    this.need(at, 1);
    return this.b[at];
  }
  u16(at: number) {
    this.need(at, 2);
    return this.view.getUint16(at, true);
  }
  u32(at: number) {
    this.need(at, 4);
    return this.view.getUint32(at, true);
  }
  f64(at: number) {
    this.need(at, 8);
    return this.view.getFloat64(at, true);
  }
}

/** Whether a 13-byte item header for a path, bitmap, dot or group starts at `at`: `kind 00 kind 00 00 | u32 object number | R G B 00` */
function isItemHeader(b: Uint8Array, at: number): boolean {
  if (at < 0 || at + 13 > b.length) return false;
  const k = b[at];
  const number = b[at + 5] | (b[at + 6] << 8) | (b[at + 7] << 16) | (b[at + 8] << 24);
  return k >= 1 && k <= 4 && b[at + 1] === 0 && b[at + 2] === k && b[at + 3] === 0 && b[at + 4] === 0 && number >= 1 && number <= 1_000_000 && b[at + 12] === 0;
}

/** Whether an object list starts at `at`: a u32 count, then the first item's header */
function isListStart(b: Uint8Array, at: number): boolean {
  if (at < 0 || at + 7 > b.length) return false;
  const count = (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
  if (count < 1 || count > 10_000) return false;
  if ((b[at + 4] | (b[at + 5] << 8)) === KIND_TEXT) return b[at + 6] >= 1 && b[at + 6] <= 0x7f;
  return isItemHeader(b, at + 4);
}

interface RdLayer {
  scan: boolean;
  rgb: [number, number, number];
  output: boolean;
  /** mm/s */
  speed: number;
  minPower: number;
  maxPower: number;
  interval?: number;
}

type Item = { rgb: string; obj: Omit<Obj, 'layer'> & { children?: Item[] } };

export interface RldOptions {
  /** Store a picture (data: URL) and return its asset ID */
  assetId: (url: string) => Promise<string> | string;
}

const hex = (r: number, g: number, b: number) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');

function bytesToBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Reads an RDWorks project into objects (document mm, y down) and layer settings */
export async function importRld(bytes: Uint8Array, opts: RldOptions): Promise<LbrnResult> {
  if (!isRld(bytes)) throw new Error(t('Kein RDWorks-Projekt einer lesbaren Version (RDFILEVER8.0.01).'));
  const r = new Reader(bytes);
  const height = r.f64(OFF_WORK + 8);
  if (!(Number.isFinite(height) && height > 0)) throw new Error(t('Die Größe des Arbeitsbereichs ist nicht lesbar.'));
  const shift = r.u8(OFF_TEXT) - 4;
  let p = TAIL - LAYER_LIST_BACK + shift;

  // The layer list runs until the object list starts.
  const layers: RdLayer[] = [];
  while (!isListStart(bytes, p)) {
    const mode = r.u8(p);
    if (mode !== 0 && mode !== 1) throw new Error(t('Unbekannte Layer-Art ({mode}) bei Byte {at}.', { mode, at: p }));
    layers.push({
      scan: mode === 1,
      rgb: [r.u8(p + 4), r.u8(p + 5), r.u8(p + 6)],
      output: r.u8(p + 8) !== 0,
      speed: r.f64(p + 12),
      minPower: r.f64(p + 20),
      maxPower: r.f64(p + 28),
      interval: mode === 1 ? r.f64(p + SCAN_INTERVAL_AT) : undefined,
    });
    p += mode === 0 ? LAYER_CUT_SIZE : LAYER_SCAN_SIZE;
  }

  const pt = (x: number, y: number) => ({ x, y: height - y });
  let dots = 0;
  const pictures: { item: Item; bmp: Uint8Array }[] = [];

  const bbox = (at: number) => {
    const [x0, x1, y0, y1] = [r.f64(at), r.f64(at + 8), r.f64(at + 16), r.f64(at + 24)];
    if (![x0, x1, y0, y1].every(Number.isFinite) || x0 > x1 || y0 > y1) throw new Error(t('Objekt bei Byte {at} nicht lesbar.', { at }));
    return { x0, x1, y0, y1 };
  };

  /** A path body: bounding box, closed flag and segments (lines and cubic Béziers stored as P0, P3, C1, C2) */
  const path = (at: number): { sub: SubPath | null; end: number } => {
    bbox(at);
    at += 32;
    const closed = r.u32(at) !== 0;
    const segments = r.u32(at + 4);
    at += 8;
    if (segments > 1_000_000) throw new Error(t('Objekt bei Byte {at} nicht lesbar.', { at }));
    const nodes: Node[] = [];
    for (let s = 0; s < segments; s++) {
      const d = (i: number) => r.f64(at + 6 + 8 * i);
      const p0 = pt(d(0), d(1));
      const p3 = pt(d(2), d(3));
      if (s === 0) nodes.push({ ...p0 });
      if (r.u8(at) === 3) {
        nodes[nodes.length - 1].cout = pt(d(4), d(5));
        nodes.push({ ...p3, cin: pt(d(6), d(7)) });
      } else nodes.push({ ...p3 });
      at += SEGMENT_SIZE;
    }
    if (!segments) return { sub: null, end: at + 6 };
    // A closed path ends where it starts: the last node's handle moves to the first node.
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (closed && nodes.length > 2 && Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) {
      nodes.pop();
      if (last.cin) first.cin = last.cin;
    }
    return { sub: { nodes, closed }, end: at + 6 };
  };

  /** The item whose header starts at `head`; returns where it ends */
  const item = (head: number, out: Item[]): number => {
    const kind = r.u16(head);
    if (kind === KIND_TEXT) {
      const len = r.u8(head + 2);
      let outlines = head + 3 + len;
      while (outlines < bytes.length && !isListStart(bytes, outlines)) outlines++;
      if (outlines >= bytes.length) throw new Error(t('Text ohne Umrisse bei Byte {at}.', { at: head }));
      return list(outlines, out);
    }
    r.u8(head + 12);
    const rgb = hex(bytes[head + 9], bytes[head + 10], bytes[head + 11]);
    const body = head + 13;
    switch (kind) {
      case KIND_PATH: {
        const { sub, end } = path(body);
        if (sub) out.push({ rgb, obj: { id: newId(), m: [...IDENT], shape: { kind: 'path', subs: [sub] } } });
        return end;
      }
      case KIND_BITMAP: {
        const { x0, x1, y0, y1 } = bbox(body);
        const bmpAt = body + 32;
        if (r.u8(bmpAt) !== 0x42 || r.u8(bmpAt + 1) !== 0x4d) throw new Error(t('Bild bei Byte {at} nicht lesbar.', { at: bmpAt }));
        const size = r.u32(bmpAt + 2);
        r.u8(bmpAt + size - 1);
        const bmp = bytes.slice(bmpAt, bmpAt + size);
        const w = x1 - x0,
          h = y1 - y0;
        if (w > 0 && h > 0) {
          const c = pt((x0 + x1) / 2, (y0 + y1) / 2);
          const pxW = Math.abs(new DataView(bmp.buffer).getInt32(18, true)) || Math.round((w / 25.4) * 96);
          const pxH = Math.abs(new DataView(bmp.buffer).getInt32(22, true)) || Math.round((h / 25.4) * 96);
          const it: Item = { rgb, obj: { id: newId(), m: [1, 0, 0, 1, c.x - w / 2, c.y - h / 2], shape: { kind: 'image', asset: '', w, h, pxW, pxH, adjust: { ...DEFAULT_ADJUST } } } };
          pictures.push({ item: it, bmp });
          out.push(it);
        }
        return bmpAt + size;
      }
      case KIND_DOT: {
        bbox(body);
        const c = pt(r.f64(body + 32), r.f64(body + 40));
        const k = 0.5522847498 * DOT_RADIUS;
        const R = DOT_RADIUS;
        const nodes: Node[] = [
          { x: c.x + R, y: c.y, cin: { x: c.x + R, y: c.y - k }, cout: { x: c.x + R, y: c.y + k } },
          { x: c.x, y: c.y + R, cin: { x: c.x + k, y: c.y + R }, cout: { x: c.x - k, y: c.y + R } },
          { x: c.x - R, y: c.y, cin: { x: c.x - R, y: c.y + k }, cout: { x: c.x - R, y: c.y - k } },
          { x: c.x, y: c.y - R, cin: { x: c.x - k, y: c.y - R }, cout: { x: c.x + k, y: c.y - R } },
        ];
        out.push({ rgb, obj: { id: newId(), m: [...IDENT], shape: { kind: 'path', subs: [{ nodes, closed: true }] } } });
        dots++;
        return body + 48;
      }
      case KIND_GROUP: {
        bbox(body);
        const children: Item[] = [];
        const end = list(body + 32, children);
        if (children.length) out.push({ rgb: children[0].rgb, obj: { id: newId(), m: [...IDENT], shape: { kind: 'group', children: [] }, children } });
        return end;
      }
      default:
        throw new Error(t('Unbekannte Objektart ({kind}) bei Byte {at}.', { kind, at: head }));
    }
  };

  /**
   * A list at `at`; returns where it ends. Between items there's usually a 195-byte gap ending in the
   * next item's header; after a dot the next header follows at once. After a picture or text the gap
   * isn't known, so the next header is looked for.
   */
  const list = (at: number, out: Item[]): number => {
    const n = r.u32(at);
    let head = at + 4;
    for (let k = 0; k < n; k++) {
      const end = item(head, out);
      if (k + 1 === n) return end;
      const next = end + ITEM_GAP - 13;
      if (isItemHeader(bytes, next)) head = next;
      else if (isItemHeader(bytes, end)) head = end;
      else {
        head = end;
        while (head < bytes.length && !isItemHeader(bytes, head)) head++;
        if (head >= bytes.length) throw new Error(t('Objekt nach Byte {at} nicht gefunden.', { at: end }));
      }
    }
    return head;
  };

  const items: Item[] = [];
  list(p, items);

  // RDWorks layers → KizamuBeam layers: the palette slot with the same colour, else the next free one.
  const slot = new Map<string, number>();
  const used = new Set<number>();
  const res: LbrnResult = { objs: [], layers: {}, assets: {}, texts: [], notes: [] };
  let dropped = 0;
  for (const l of layers) {
    const key = hex(...l.rgb);
    if (slot.has(key)) continue;
    let idx = PALETTE.findIndex((c, i) => i < LAYER_COUNT && c.toLowerCase() === key && !used.has(i));
    if (idx < 0) idx = [...Array(LAYER_COUNT).keys()].find((i) => !used.has(i) && !layers.some((o) => hex(...o.rgb) === PALETTE[i]?.toLowerCase())) ?? -1;
    if (idx < 0) {
      dropped++;
      continue;
    }
    used.add(idx);
    slot.set(key, idx);
  }

  let unknown = 0;
  const hasPicture = new Set<number>();
  const layerOf = (rgb: string) => {
    const i = slot.get(rgb);
    if (i === undefined) unknown++;
    return i ?? slot.values().next().value ?? 0;
  };
  const toObj = (it: Item): Obj => {
    const layer = layerOf(it.rgb);
    if (it.obj.shape.kind === 'image') hasPicture.add(layer);
    const { children, ...o } = it.obj;
    if (children) {
      const kids = children.map(toObj);
      return { ...o, layer: kids[0].layer, shape: { kind: 'group', children: kids } } as Obj;
    }
    return { ...o, layer } as Obj;
  };
  for (const pic of pictures) {
    const url = `data:image/bmp;base64,${bytesToBase64(pic.bmp)}`;
    const asset = await opts.assetId(url);
    res.assets[asset] = url;
    if (pic.item.obj.shape.kind === 'image') pic.item.obj.shape.asset = asset;
  }
  res.objs = items.map(toObj);

  for (const l of layers) {
    const idx = slot.get(hex(...l.rgb));
    if (idx === undefined || res.layers[idx]) continue;
    const L: Layer = { ...defaultLayer(idx), mode: l.scan && !hasPicture.has(idx) ? 'fill' : 'line' };
    if (Number.isFinite(l.speed) && l.speed > 0) L.speed = Math.round(l.speed * 60);
    if (Number.isFinite(l.maxPower)) L.power = Math.max(0, Math.min(100, Math.round(l.maxPower * 10) / 10));
    if (Number.isFinite(l.minPower)) {
      const minP = Math.max(0, Math.min(L.power, Math.round(l.minPower * 10) / 10));
      L.minPower = Math.abs(minP - L.power) < 0.05 ? 0 : minP;
    }
    if (l.interval !== undefined && Number.isFinite(l.interval) && l.interval > 0) L.interval = l.interval;
    L.output = l.output;
    L.show = true;
    res.layers[idx] = L;
  }

  if (dots) res.notes.push(tn('{n} Punkt wurde als Kreis mit {d} mm übernommen.', '{n} Punkte wurden als Kreise mit {d} mm übernommen.', dots, { d: 2 * DOT_RADIUS }));
  if (dropped) res.notes.push(tn('{n} Layer hatte keinen freien Platz und wurde ausgelassen.', '{n} Layer hatten keinen freien Platz und wurden ausgelassen.', dropped));
  if (unknown) res.notes.push(tn('{n} Objekt hatte eine Farbe ohne Layer und liegt auf dem ersten Layer.', '{n} Objekte hatten eine Farbe ohne Layer und liegen auf dem ersten Layer.', unknown));
  if (hasPicture.size) res.notes.push(t('Bilder: Bildeinstellungen der Layer bitte prüfen, RDWorks-Scanwerte werden nicht übernommen.'));
  return res;
}
