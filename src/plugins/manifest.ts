// Plugin entry of an extension pack (`plugins` in .kzp format version 2, issue #205): what the plugin is, its
// parameters and texts, and its code. Everything is checked here before a plugin is registered; a mistake refuses
// the whole pack. No DOM, no editor: the same checks run in the app and in the tests.
import type { GenAction, GenActionInput, GenColumn, GenList, GenStep, GenSurface, ParamSpec, ParamValue, Rule } from '../generators/types';
import { LIMITS, PLUGIN_API } from './contract';
import { base64ToBytes, type Runtime } from './engine';
import { HOST_FNS } from './hostfns';
import { sha256 } from '../pdfcrypt';
import { parsePluginImage } from './images';
import { t } from '../i18n';

/** Texts of a plugin: language code → text key → text. English is required. */
export type PluginTexts = Record<string, Record<string, string>>;

export interface PluginManifest {
  /** Generator id, stored in projects; stays the same across versions */
  id: string;
  /** Version of the parameters (Generator.version) */
  version: number;
  /** Call protocol the plugin was built for (PLUGIN_API) */
  api: number;
  /**
   * Plugin kind: a generator (parameters → parts), a path tool (parameters and the selected shapes → shapes that
   * replace them) or an image filter (parameters and a grayscale image → a grayscale image), #205 stage 3, or an
   * analyzer (parameters and the analysed objects → numbers, warnings and a table; it never changes the document),
   * or a fill pattern (#639: the areas of a fill layer, interval and seed → laser paths with optional power weights)
   */
  type: PluginType;
  /** part = one part, assembly = several parts (generators only) */
  kind: 'part' | 'assembly';
  runtime: Runtime;
  /** JavaScript source or WebAssembly bytes */
  code: string | Uint8Array;
  /** SHA-256 of the code (hex), checked on every load */
  sha256: string;
  /** Icon of the app (icons.ts); unknown names fall back to the extension icon */
  icon?: string;
  /** Toolbox & catalog category id (built-in id like "box"/"games" or custom id); missing falls back to "From extensions" */
  category?: string;
  /** Optional app icon name (icons.ts) for a custom category; unknown names fall back to the extension icon */
  categoryIcon?: string;
  /** Own icon for the toolbox tile: a square PNG as data: URL (images.ts); wins over `icon` */
  iconImage?: string;
  /** Picture of what the plugin makes, shown in the Extensions window: PNG or JPEG as data: URL (images.ts) */
  previewImage?: string;
  /** Parameters with text keys as labels (label = key, title = key + ".title", option label = text key) */
  schema: ParamSpec[];
  texts: PluginTexts;
  preview?: { center?: boolean };
  /** Lists and actions of the dialog (schema version 2); labels are text keys */
  lists?: GenList[];
  actions?: GenAction[];
  /** Drawing surface (schema version 3); view labels and help are text keys */
  surface?: GenSurface;
  /** Steps of the dialog (schema version 5); labels are text keys */
  steps?: GenStep[];
  /**
   * What the plugin can be opened with: a 3D model the user imports goes into `param` (a data parameter with
   * resource model3d), its file name into `name`
   */
  inputs?: PluginInput[];
  /** Context the generator reads with host.context (#386); declaring it allows the host function context */
  context?: PluginContext[];
  /** Analyzers: what the analysed objects hand over (paths, images), always set for analyzers */
  accepts?: AnalyzerAccept[];
  /** Analyzers: images carry grayscale pixels as well as their metadata */
  imagePixels?: boolean;
  /** Analyzers: what the user may analyse; the first entry is the default, always set for analyzers */
  scopes?: AnalyzerScope[];
  /** Host functions the plugin calls (hostfns.ts: boolean, offset, fit, trace); progress needs no entry */
  host?: string[];
  /** Servers the app may fetch data from for the plugin (#280); needs the host function fetch */
  network?: PluginNetHost[];
  /** Plug-in joints (generators): kind of fit and the number parameter that holds the play (design check) */
  fit?: { kind: 'pair' | 'slot'; play: string; total?: boolean };
  /** The parts form one connected assembly that the assembly check examines */
  assemblyCheck?: boolean;
  /**
   * Place of the toolbox tile and toolbar action; texts under tile.name and tile.action. Only the generators that
   * come with the app use it; extensions are listed under „From extensions“.
   */
  tile?: { group: string; before?: string; since?: string };
  /**
   * Driver plugins (#616): what the machine link needs without calling the plugin (port, framing, stop bytes,
   * capabilities). Checked here and again in Rust (src-tauri/link/src/driver/manifest.rs).
   */
  driver?: DriverSection;
}

export const DRIVER_API = 1;
export const DRIVER_TRANSPORTS = ['serial', 'tcp', 'udp', 'usb'] as const;
/** Most vendor/product pairs a USB driver may name (as in Rust) */
export const MAX_USB_IDS = 16;

/** USB bulk transport of a driver: supported devices (4 hex digits each), interface, endpoint addresses (hex) */
export interface DriverUsb {
  ids: { vid: string; pid: string }[];
  interface?: number;
  out: string;
  in: string;
  readBytes?: number;
  /** Further bulk endpoints steps and program operations may name with ep / replyEp */
  endpoints?: string[];
  /** Vendor OUT control requests the app sends after claiming the interface (e.g. CH341 EPP mode) */
  init?: { request: string; value?: number; index?: number; data?: string }[];
  /** Clear a halt on every endpoint after claiming */
  clearHalt?: boolean;
  /** Announce every write's length on interrupt endpoints and wait for the go-ahead (Newly boards) */
  announce?: { out: string; in: string; bytes?: 1 | 2 | 4; ok: string; retries?: number };
}
/** Most extra endpoints and init requests (as in Rust) */
export const MAX_USB_EXTRA = 8;
export const DRIVER_CAPABILITIES = ['status', 'jog', 'move', 'home', 'pause', 'job', 'upload', 'frame'] as const;
export type DriverCapability = (typeof DRIVER_CAPABILITIES)[number];

export interface DriverSection {
  api: number;
  transport: { kinds: (typeof DRIVER_TRANSPORTS)[number][]; baud?: number; port?: number; localPort?: number; usb?: DriverUsb };
  framing?: { chunkBytes?: number; ack?: string; nak?: string; ackTimeoutMs?: number; retries?: number };
  pollMs?: number;
  startGraceMs?: number;
  stopSequence: string;
  capabilities: DriverCapability[];
  file?: { ext: string; label: string };
  /** Not yet tested on hardware: the laser stays locked until the per-device unlock, even from the signed catalog */
  experimental?: boolean;
  /** Device settings shown in the device dialog (number, length, int, enum, bool); labels are text keys */
  settings?: ParamSpec[];
  /** How the network search recognises the controller (run by the app, never by plugin code) */
  discover?: DriverDiscover;
}

/**
 * Network discovery probe of a driver: the app sends `send` to every address on `port` and counts a controller as
 * found when a reply starts with one of `expect` (hex) or contains one of `expectText`. Ports are resolved from the
 * transport section when parsed. Same rules as Discover::validate in Rust.
 */
export interface DriverDiscover {
  transport: 'tcp' | 'udp';
  port: number;
  localPort?: number;
  send: string;
  expect?: string[];
  expectText?: string[];
  waitMs?: number;
}

/** Checks a driver's `discover` section; transport = the driver's transport section (kinds and default ports) */
export function parseDriverDiscover(v: unknown, transport?: { kinds: readonly string[]; port?: number; localPort?: number }): DriverDiscover {
  const bad = (key: string): never => {
    throw new ManifestError(t('ungültige Angabe „{key}“', { key: `driver.discover${key ? `.${key}` : ''}` }));
  };
  if (!isObj(v)) return bad('');
  for (const k of Object.keys(v)) if (!['transport', 'port', 'localPort', 'send', 'expect', 'expectText', 'waitMs'].includes(k)) bad(k);
  if (v.transport !== 'tcp' && v.transport !== 'udp') bad('transport');
  const tr = v.transport as 'tcp' | 'udp';
  if (transport && !transport.kinds.includes(tr)) bad('transport');
  const portOk = (x: unknown) => isNum(x) && Number.isInteger(x) && x >= 1 && x <= 65535;
  if (v.port !== undefined && !portOk(v.port)) bad('port');
  const port = (v.port ?? transport?.port) as number | undefined;
  if (!port) bad('port');
  if (v.localPort !== undefined && (!portOk(v.localPort) || tr !== 'udp')) bad('localPort');
  const localPort = tr === 'udp' ? ((v.localPort ?? transport?.localPort) as number | undefined) : undefined;
  const send = v.send === undefined ? '' : typeof v.send === 'string' ? v.send.replace(/\s+/g, '').toLowerCase() : bad('send');
  if ((send && !HEX_BYTES.test(send)) || send.length > 128 || (!send && tr === 'udp')) bad('send');
  const list = (x: unknown, key: string, ok: (s: string) => boolean): string[] | undefined => {
    if (x === undefined) return undefined;
    if (!Array.isArray(x) || x.length > 8 || !x.every((e) => typeof e === 'string' && ok(e))) bad(key);
    return (x as string[]).length ? (x as string[]) : undefined;
  };
  const expect = list(v.expect, 'expect', (e) => HEX_BYTES.test(e.replace(/\s+/g, '')) && e.replace(/\s+/g, '').length <= 64)?.map((e) => e.replace(/\s+/g, '').toLowerCase());
  const expectText = list(v.expectText, 'expectText', (e) => /^[\x20-\x7e]{1,64}$/.test(e));
  if (!expect && !expectText) bad('expect');
  if (v.waitMs !== undefined && (!isNum(v.waitMs) || !Number.isInteger(v.waitMs) || v.waitMs < 50 || v.waitMs > 2000)) bad('waitMs');
  return {
    transport: tr, port: port as number, ...(localPort ? { localPort } : {}), send,
    ...(expect ? { expect } : {}), ...(expectText ? { expectText } : {}), ...(v.waitMs !== undefined ? { waitMs: v.waitMs as number } : {}),
  };
}

/**
 * Values of a driver's device settings: the stored value where it fits the setting (numbers clamped to min … max,
 * enum values among the options), otherwise the default
 */
export function driverSettingValues(spec: readonly ParamSpec[] | undefined, stored: Record<string, unknown> | undefined): Record<string, number | string | boolean> {
  const out: Record<string, number | string | boolean> = {};
  for (const p of spec ?? []) {
    const v = stored?.[p.key];
    if (p.type === 'bool') out[p.key] = typeof v === 'boolean' ? v : p.def;
    else if (p.type === 'enum') out[p.key] = typeof v === 'string' && p.options.some(([k]) => k === v) ? v : p.def;
    else if ('min' in p) {
      const n = typeof v === 'number' && Number.isFinite(v) ? Math.min(p.max, Math.max(p.min, v)) : p.def;
      out[p.key] = p.type === 'int' ? Math.round(n) : n;
    }
  }
  return out;
}

/** Most device settings a driver may declare (as in Rust) */
export const MAX_DRIVER_SETTINGS = 20;

const HEX_BYTES = /^(?:[0-9a-fA-F]{2})+$/;

/** Same rules as DriverManifest::validate in Rust, so a bad driver is refused when the pack is installed */
function driverSection(v: unknown): DriverSection {
  const bad = (key: string): never => {
    throw new ManifestError(t('ungültige Angabe „{key}“', { key: `driver.${key}` }));
  };
  if (!isObj(v)) return bad('');
  const known = ['api', 'transport', 'framing', 'pollMs', 'startGraceMs', 'stopSequence', 'capabilities', 'file', 'settings', 'experimental', 'discover'];
  for (const k of Object.keys(v)) if (!known.includes(k)) bad(k);
  if (!isNum(v.api) || !Number.isInteger(v.api) || v.api < 1) bad('api');
  if ((v.api as number) > DRIVER_API) throw new ManifestError(t('braucht eine neuere Version von KizamuBeam'));
  const tr = v.transport;
  if (!isObj(tr) || !Array.isArray(tr.kinds) || !tr.kinds.length || !tr.kinds.every((k) => (DRIVER_TRANSPORTS as readonly unknown[]).includes(k))) bad('transport');
  const trx = tr as Record<string, unknown>;
  for (const k of Object.keys(trx)) if (!['kinds', 'baud', 'port', 'localPort', 'usb'].includes(k)) bad(`transport.${k}`);
  if (trx.baud !== undefined && (!isNum(trx.baud) || !Number.isInteger(trx.baud) || trx.baud < 300 || trx.baud > 4_000_000)) bad('transport.baud');
  for (const k of ['port', 'localPort']) if (trx[k] !== undefined && (!isNum(trx[k]) || !Number.isInteger(trx[k]) || (trx[k] as number) < 1 || (trx[k] as number) > 65535)) bad(`transport.${k}`);
  const out: DriverSection = {
    api: v.api as number,
    transport: { kinds: [...new Set(trx.kinds as DriverSection['transport']['kinds'])], ...(trx.baud !== undefined ? { baud: trx.baud as number } : {}), ...(trx.port !== undefined ? { port: trx.port as number } : {}), ...(trx.localPort !== undefined ? { localPort: trx.localPort as number } : {}) },
    stopSequence: '',
    capabilities: [],
  };
  const wantsUsb = out.transport.kinds.includes('usb');
  if (wantsUsb !== (trx.usb !== undefined)) bad('transport.usb');
  if (wantsUsb) out.transport.usb = driverUsb(trx.usb, bad);
  if (v.framing !== undefined) {
    const f = v.framing;
    if (!isObj(f)) return bad('framing');
    for (const k of Object.keys(f)) if (!['chunkBytes', 'ack', 'nak', 'ackTimeoutMs', 'retries'].includes(k)) bad(`framing.${k}`);
    const int = (x: unknown, lo: number, hi: number) => x === undefined || (isNum(x) && Number.isInteger(x) && x >= lo && x <= hi);
    if (!int(f.chunkBytes, 1, 65536)) bad('framing.chunkBytes');
    if (!int(f.ackTimeoutMs, 50, 60000)) bad('framing.ackTimeoutMs');
    if (!int(f.retries, 0, 10)) bad('framing.retries');
    for (const k of ['ack', 'nak'] as const) if (f[k] !== undefined && !(typeof f[k] === 'string' && /^[0-9a-fA-F]{2}$/.test(f[k] as string))) bad(`framing.${k}`);
    out.framing = f as DriverSection['framing'];
  }
  if (v.pollMs !== undefined) {
    if (!isNum(v.pollMs) || !Number.isInteger(v.pollMs) || v.pollMs < 50 || v.pollMs > 10000) bad('pollMs');
    out.pollMs = v.pollMs as number;
  }
  if (v.startGraceMs !== undefined) {
    if (!isNum(v.startGraceMs) || !Number.isInteger(v.startGraceMs) || v.startGraceMs < 100 || v.startGraceMs > 60000) bad('startGraceMs');
    out.startGraceMs = v.startGraceMs as number;
  }
  if (v.experimental !== undefined) {
    if (typeof v.experimental !== 'boolean') bad('experimental');
    if (v.experimental) out.experimental = true;
  }
  const stop = typeof v.stopSequence === 'string' ? v.stopSequence.replace(/\s+/g, '') : '';
  if (!HEX_BYTES.test(stop) || stop.length > 512) bad('stopSequence');
  out.stopSequence = stop.toLowerCase();
  if (!Array.isArray(v.capabilities) || !v.capabilities.every((c) => (DRIVER_CAPABILITIES as readonly unknown[]).includes(c))) bad('capabilities');
  out.capabilities = [...new Set(v.capabilities as DriverCapability[])];
  if (v.file !== undefined) {
    const f = v.file;
    if (!isObj(f) || typeof f.ext !== 'string' || !/^[a-zA-Z0-9]{1,8}$/.test(f.ext) || typeof f.label !== 'string' || !f.label || f.label.length > 60 || Object.keys(f).some((k) => k !== 'ext' && k !== 'label')) bad('file');
    out.file = { ext: (f as { ext: string }).ext.toLowerCase(), label: (f as { label: string }).label };
  }
  if (v.settings !== undefined) {
    if (!Array.isArray(v.settings) || v.settings.length > MAX_DRIVER_SETTINGS) bad('settings');
    const list = (v.settings as unknown[]).map((p, i) => param(p, i));
    if (list.some((p) => p.type === 'text' || p.type === 'data' || p.type === 'angle' || p.showIf)) bad('settings');
    if (new Set(list.map((p) => p.key)).size !== list.length) bad('settings');
    out.settings = list;
  }
  if (v.discover !== undefined) out.discover = parseDriverDiscover(v.discover, out.transport);
  return out;
}

/** Same rules as UsbSpec::validate in Rust */
function driverUsb(u: unknown, bad: (key: string) => never): DriverUsb {
  if (!isObj(u)) return bad('transport.usb');
  for (const k of Object.keys(u)) if (!['ids', 'interface', 'out', 'in', 'readBytes', 'endpoints', 'init', 'clearHalt', 'announce'].includes(k)) bad(`transport.usb.${k}`);
  const hex4 = (x: unknown) => typeof x === 'string' && /^[0-9a-fA-F]{4}$/.test(x);
  if (!Array.isArray(u.ids) || !u.ids.length || u.ids.length > MAX_USB_IDS ||
      !u.ids.every((i) => isObj(i) && hex4(i.vid) && hex4(i.pid) && Object.keys(i).every((k) => k === 'vid' || k === 'pid'))) bad('transport.usb.ids');
  if (u.interface !== undefined && !(isNum(u.interface) && Number.isInteger(u.interface) && u.interface >= 0 && u.interface <= 31)) bad('transport.usb.interface');
  const ep = (x: unknown) => (typeof x === 'string' && /^[0-9a-fA-F]{2}$/.test(x) ? parseInt(x, 16) : -1);
  const o = ep(u.out), i = ep(u.in);
  if (o < 0 || o & 0x80 || !(o & 0x0f)) bad('transport.usb.out');
  if (i < 0 || !(i & 0x80) || i & 0x70 || !(i & 0x0f)) bad('transport.usb.in');
  if (u.readBytes !== undefined && !(isNum(u.readBytes) && Number.isInteger(u.readBytes) && u.readBytes >= 1 && u.readBytes <= 65536)) bad('transport.usb.readBytes');
  const anyEp = (x: number) => x >= 0 && !(x & 0x70) && !!(x & 0x0f);
  const all = [o, i];
  if (u.endpoints !== undefined) {
    if (!Array.isArray(u.endpoints) || u.endpoints.length > MAX_USB_EXTRA || !u.endpoints.every((e) => anyEp(ep(e)))) bad('transport.usb.endpoints');
    all.push(...(u.endpoints as string[]).map(ep));
  }
  const byte = (x: unknown) => typeof x === 'string' && /^[0-9a-fA-F]{2}$/.test(x);
  const u16 = (x: unknown) => x === undefined || (isNum(x) && Number.isInteger(x) && x >= 0 && x <= 0xffff);
  if (u.init !== undefined) {
    if (!Array.isArray(u.init) || u.init.length > MAX_USB_EXTRA) bad('transport.usb.init');
    for (const c of u.init as unknown[]) {
      if (!isObj(c) || !byte(c.request) || !u16(c.value) || !u16(c.index) || Object.keys(c).some((k) => !['request', 'value', 'index', 'data'].includes(k))) bad('transport.usb.init');
      if (c.data !== undefined && !(typeof c.data === 'string' && /^([0-9a-fA-F]{2}){0,64}$/.test(c.data))) bad('transport.usb.init.data');
    }
  }
  if (u.clearHalt !== undefined && typeof u.clearHalt !== 'boolean') bad('transport.usb.clearHalt');
  const a = u.announce;
  if (a !== undefined) {
    if (!isObj(a) || Object.keys(a).some((k) => !['out', 'in', 'bytes', 'ok', 'retries'].includes(k))) bad('transport.usb.announce');
    const ao = ep(a.out), ai = ep(a.in);
    if (ao < 0 || ao & 0x80 || !anyEp(ao) || ai < 0 || !(ai & 0x80) || !anyEp(ai)) bad('transport.usb.announce');
    if (a.bytes !== undefined && ![1, 2, 4].includes(a.bytes as number)) bad('transport.usb.announce.bytes');
    if (!byte(a.ok)) bad('transport.usb.announce.ok');
    if (a.retries !== undefined && !(isNum(a.retries) && Number.isInteger(a.retries) && a.retries >= 0 && a.retries <= 50)) bad('transport.usb.announce.retries');
    all.push(ao, ai);
  }
  if (new Set(all).size !== all.length) bad('transport.usb.endpoints');
  const low = (x: unknown) => (x as string).toLowerCase();
  return {
    ids: (u.ids as { vid: string; pid: string }[]).map((x) => ({ vid: x.vid.toLowerCase(), pid: x.pid.toLowerCase() })),
    ...(u.interface !== undefined ? { interface: u.interface as number } : {}),
    out: (u.out as string).toLowerCase(),
    in: (u.in as string).toLowerCase(),
    ...(u.readBytes !== undefined ? { readBytes: u.readBytes as number } : {}),
    ...(u.endpoints !== undefined ? { endpoints: (u.endpoints as string[]).map(low) } : {}),
    ...(u.init !== undefined ? { init: (u.init as Record<string, unknown>[]).map((c) => ({ ...c, request: low(c.request), ...(c.data !== undefined ? { data: low(c.data) } : {}) }) as NonNullable<DriverUsb['init']>[number]) } : {}),
    ...(u.clearHalt !== undefined ? { clearHalt: u.clearHalt as boolean } : {}),
    ...(isObj(a) ? { announce: { ...a, out: low(a.out), in: low(a.in), ok: low(a.ok) } as NonNullable<DriverUsb['announce']> } : {}),
  };
}

/**
 * A server a plugin may get data from (#280). The app builds every URL itself from `base` and a path the plugin
 * names; the plugin never passes a full URL and never sees the response headers, cookies or API keys.
 */
export interface PluginNetHost {
  /** Name the plugin uses in host.fetch */
  id: string;
  /** https://host[:port][/prefix], no query, no user info */
  base: string;
  /** Host name of base (lower case), shown to the user */
  hostname: string;
  methods: ('GET' | 'POST')[];
  /** Text key: what the plugin gets from this server, shown before the first request */
  purpose: string;
  /** Plain text the app shows with results that use the data, e.g. "© OpenStreetMap contributors" */
  attribution?: string;
  /** Requests per second at most (the app caps it further) */
  rate: number;
  /** Content types the plugin accepts: json, xml, text, png, mvt */
  types: NetType[];
}

export const NET_TYPES = ['json', 'xml', 'text', 'png', 'mvt'] as const;
export type NetType = (typeof NET_TYPES)[number];
/** Servers per plugin, and the highest request rate the app allows */
export const MAX_NET_HOSTS = 4;
export const MAX_NET_RATE = 2;

function netHost(v: unknown, at: string): PluginNetHost {
  if (!isObj(v) || typeof v.id !== 'string' || !KEY_RE.test(v.id)) throw new ManifestError(t('{where}: Kennung fehlt oder ist ungültig', { where: at }));
  let u: URL;
  try {
    u = new URL(String(v.base));
  } catch {
    throw new ManifestError(t('{where}: „base“ muss eine https-Adresse ohne Abfrage sein', { where: at }));
  }
  // HTTPS to a named host only: no user info, query, fragment or IP address (the app also refuses local networks)
  const ipLike = /^[0-9.]+$|^\[|:/.test(u.hostname);
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || ipLike || !u.hostname.includes('.') || String(v.base).includes('*'))
    throw new ManifestError(t('{where}: „base“ muss eine https-Adresse ohne Abfrage sein', { where: at }));
  const methods = v.methods === undefined ? ['GET'] : v.methods;
  if (!Array.isArray(methods) || !methods.length || !methods.every((x) => x === 'GET' || x === 'POST')) throw new ManifestError(t('{where}: „methods“ darf nur GET und POST enthalten', { where: at }));
  const types = v.types === undefined ? ['json'] : v.types;
  if (!Array.isArray(types) || !types.length || !types.every((x) => (NET_TYPES as readonly unknown[]).includes(x))) throw new ManifestError(t('{where}: unbekannter Inhaltstyp in „types“ (erlaubt: {list})', { where: at, list: NET_TYPES.join(', ') }));
  const rate = v.rate === undefined ? 1 : v.rate;
  if (!isNum(rate) || rate <= 0) throw new ManifestError(t('ungültige Angabe „network“'));
  const out: PluginNetHost = {
    id: v.id,
    base: u.origin + u.pathname.replace(/\/+$/, ''),
    hostname: u.hostname.toLowerCase(),
    methods: [...new Set(methods as ('GET' | 'POST')[])],
    purpose: textKey(v.purpose ?? `net.${v.id}`, at),
    rate: Math.min(MAX_NET_RATE, rate as number),
    types: [...new Set(types as NetType[])],
  };
  if (v.attribution !== undefined) {
    if (typeof v.attribution !== 'string' || v.attribution.length > 200) throw new ManifestError(t('ungültige Angabe „network“'));
    out.attribution = v.attribution;
  }
  return out;
}

export const PLUGIN_TYPES = ['generator', 'pathtool', 'imagefilter', 'analyzer', 'fill', 'driver'] as const;
export type PluginType = (typeof PLUGIN_TYPES)[number];

/** What an analyzer gets of the analysed objects: shapes as paths (texts as outlines), images */
export const ANALYZER_ACCEPTS = ['paths', 'images'] as const;
export type AnalyzerAccept = (typeof ANALYZER_ACCEPTS)[number];
/** What the user may analyse: the selection, the current page, the whole document */
export const ANALYZER_SCOPES = ['selection', 'page', 'document'] as const;
export type AnalyzerScope = (typeof ANALYZER_SCOPES)[number];

/**
 * What the plugin can be opened with: a 3D model the user imports (its id into `param`, its file name into `name`;
 * `optional: true` opens the dialog directly from the toolbox instead of asking for a file first; `action` names a
 * `model3d` action invoked when opened via model import), or the current selection, handed to the action `action`
 * (an action with the input selection) when the dialog opens
 */
export type PluginInput =
  | { kind: 'model3d'; param: string; name?: string; optional?: boolean; action?: string }
  | { kind: 'selection'; action: string };

/**
 * Context a generator may ask the app for with host.context (#386): the material of the layer the part goes on
 * (name, thickness, kerf), the work area of the machine (width and height in mm) and the electricity tariff of the
 * settings. Analyzers may also ask for the job estimate of the analysed objects (estimate).
 */
export const PLUGIN_CONTEXTS = ['material', 'workArea', 'estimate', 'electricity'] as const;
export type PluginContext = (typeof PLUGIN_CONTEXTS)[number];
/** Context a generator may declare: the estimate needs objects to analyse */
const GENERATOR_CONTEXTS: readonly PluginContext[] = ['material', 'workArea', 'electricity'];

export class ManifestError extends Error {}

/**
 * Version of the dialog schema (#335). Version 1: fields with labels, tooltips, options, the main area, named
 * sections and „Advanced“, showIf rules, preview, info table and issue list. Version 2: lists of rows in a data
 * parameter (text, number and choice columns, an outline picture, remove) and action buttons with inputs
 * (selection, an image file, the camera image) and a number field next to a button. Version 3: a drawing surface
 * (draw, onSurface) with views, selectable rows and row buttons in lists, placeholders for number columns, and
 * conditions on action buttons. A plugin that needs a newer schema is refused with an update hint instead of being
 * shown half-broken. Version 6: the surface help as a list of texts in the right column. Version 7: 3D model
 * picker action input ("model3d") with store/storeName, and optional/action on top-level model3d inputs.
 * Version 8: text file picker action input ("file") with accept, file save in onEvent, and app-wide persisted
 * data parameters ("persist": true).
 */
export const DIALOG_VERSION = 8;
const MAX_HELP = 12;
const MAX_STEPS = 8;
const MAX_VIEWS = 6;
const MAX_ROW_ACTIONS = 4;
const MAX_LISTS = 4;
const MAX_COLUMNS = 8;
const MAX_ACTIONS = 8;
const MAX_ACCEPT = 12;
const INPUTS = ['selection', 'image', 'selectedImage', 'camera', 'model3d', 'file'] as const;

const ID_RE = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
const KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,40}$/;
const TEXT_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,80}$/;
const EXT_RE = /^[a-z0-9][a-z0-9_-]{0,15}$/;
// Language code with optional script and region: en, pt-BR, zh-Hans (older apps reject a script subtag)
export const LANG_RE = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2})?$/;
const HEX64 = /^[0-9a-f]{64}$/;
/** Toolbox group, tile id or version of a tile */
const TILE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,40}$/;
/** Valid identifier for a plugin category (built-in id like "box"/"games" or custom id) */
export const PLUGIN_CATEGORY_RE = /^[a-z][a-z0-9-]{1,31}$/;
/** Reserved toolbox section/filter IDs that custom plugin categories must not use */
export const RESERVED_PLUGIN_CATEGORIES = new Set<string>(['all', 'fav', 'recent', 'pack']);
export const isValidPluginCategory = (id: unknown): id is string =>
  typeof id === 'string' && PLUGIN_CATEGORY_RE.test(id) && !RESERVED_PLUGIN_CATEGORIES.has(id);
const MAX_PARAMS = 100;
const MAX_OPTIONS = 60;
const MAX_TEXTS = 2000;
const MAX_TEXT = 400;
const MAX_RULE_DEPTH = 8;
const NUMERIC = ['length', 'angle', 'int', 'number'] as const;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isScalar = (v: unknown): v is ParamValue => typeof v === 'string' || typeof v === 'boolean' || isNum(v);

export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** Bytes the SHA-256 is taken over: the UTF-8 source or the WebAssembly module */
export const codeBytes = (code: string | Uint8Array) => (typeof code === 'string' ? new TextEncoder().encode(code) : code);

function rule(v: unknown, keys: Set<string>, where: string, depth = 0): Rule {
  const bad = (): never => {
    throw new ManifestError(t('{where}: ungültige Bedingung', { where }));
  };
  if (depth > MAX_RULE_DEPTH || !isObj(v)) return bad();
  const ops = Object.keys(v);
  if (ops.length !== 1) return bad();
  const op = ops[0];
  const arg = v[op];
  if (op === 'and' || op === 'or') {
    if (!Array.isArray(arg) || !arg.length || arg.length > 20) return bad();
    return { [op]: arg.map((x) => rule(x, keys, where, depth + 1)) } as Rule;
  }
  if (op === 'not') return { not: rule(arg, keys, where, depth + 1) };
  if (!Array.isArray(arg) || arg.length !== 2 || typeof arg[0] !== 'string' || !keys.has(arg[0])) return bad();
  if (op === 'eq' || op === 'ne') return isScalar(arg[1]) ? ({ [op]: [arg[0], arg[1]] } as Rule) : bad();
  if (op === 'lt' || op === 'le' || op === 'gt' || op === 'ge') return isNum(arg[1]) ? ({ [op]: [arg[0], arg[1]] } as Rule) : bad();
  if (op === 'in') return Array.isArray(arg[1]) && arg[1].length <= MAX_OPTIONS && arg[1].every(isScalar) ? { in: [arg[0], arg[1] as ParamValue[]] } : bad();
  return bad();
}

function param(v: unknown, i: number): ParamSpec {
  const where = t('Parameter {n}', { n: i + 1 });
  if (!isObj(v) || typeof v.key !== 'string' || !KEY_RE.test(v.key)) throw new ManifestError(t('{where}: Kennung fehlt oder ist ungültig', { where }));
  const key = v.key;
  const at = `${where} (${key})`;
  if (v.section !== undefined && (typeof v.section !== 'string' || !TEXT_KEY_RE.test(v.section))) throw new ManifestError(t('{where}: ungültiger Abschnitt', { where: `${where} (${key})` }));
  const base = {
    key, label: key,
    ...(v.advanced === true ? { advanced: true } : {}),
    ...(v.resetOnNew === true ? { resetOnNew: true } : {}),
    ...(v.playTotal === true ? { playTotal: true } : {}),
    // Text key of the section heading; the generator replaces it with the text
    ...(typeof v.section === 'string' ? { section: v.section } : {}),
  };
  const type = v.type;
  if ((NUMERIC as readonly unknown[]).includes(type)) {
    const { min, max, def } = v;
    if (!isNum(min) || !isNum(max) || !isNum(def) || min > max || def < min || def > max || Math.abs(min) > LIMITS.range || Math.abs(max) > LIMITS.range)
      throw new ManifestError(t('{where}: min, max und def müssen Zahlen mit min ≤ def ≤ max sein', { where: at }));
    if (type === 'int' && (!Number.isInteger(def) || !Number.isInteger(min) || !Number.isInteger(max))) throw new ManifestError(t('{where}: ganze Zahlen erwartet', { where: at }));
    return { ...base, type: type as (typeof NUMERIC)[number], min, max, def };
  }
  if (type === 'enum') {
    const opts = v.options;
    if (!Array.isArray(opts) || !opts.length || opts.length > MAX_OPTIONS) throw new ManifestError(t('{where}: „options“ muss 1 bis {n} Einträge haben', { where: at, n: MAX_OPTIONS }));
    const options = opts.map((o): [string, string] => {
      // Either "value" (label = text "<key>.<value>") or ["value", "text key"]
      const pair = typeof o === 'string' ? [o, `${key}.${o}`] : o;
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || !TEXT_KEY_RE.test(pair[0]) || typeof pair[1] !== 'string' || !TEXT_KEY_RE.test(pair[1]))
        throw new ManifestError(t('{where}: ungültige Auswahl', { where: at }));
      return [pair[0], pair[1]];
    });
    if (new Set(options.map(([k]) => k)).size !== options.length) throw new ManifestError(t('{where}: doppelte Auswahl', { where: at }));
    if (typeof v.def !== 'string' || !options.some(([k]) => k === v.def)) throw new ManifestError(t('{where}: def ist keine der Auswahlen', { where: at }));
    return { ...base, type: 'enum', options, def: v.def };
  }
  if (type === 'bool') {
    if (typeof v.def !== 'boolean') throw new ManifestError(t('{where}: def muss true oder false sein', { where: at }));
    return { ...base, type: 'bool', def: v.def };
  }
  if (type === 'text' || type === 'data') {
    if (typeof v.def !== 'string' || v.def.length > 10_000) throw new ManifestError(t('{where}: def muss ein Text sein', { where: at }));
    if (type === 'data' && v.persist !== undefined) {
      if (typeof v.persist !== 'boolean') throw new ManifestError(t('{where}: „persist“ muss true oder false sein', { where: at }));
      if (v.persist && v.resource !== undefined) throw new ManifestError(t('{where}: „persist“ lässt sich nicht mit „resource“ kombinieren', { where: at }));
    }
    if (type === 'data' && v.resource !== undefined) {
      if (v.resource !== 'model3d' && v.resource !== 'image') throw new ManifestError(t('{where}: unbekannte Ressource „{kind}“', { where: at, kind: String(v.resource) }));
      return { ...base, type, def: v.def, resource: v.resource };
    }
    if (type === 'data' && v.persist === true) return { ...base, type, def: v.def, persist: true };
    return { ...base, type, def: v.def };
  }
  throw new ManifestError(t('{where}: unbekannter Typ „{type}“', { where: at, type: String(type) }));
}

function texts(v: unknown): PluginTexts {
  if (!isObj(v) || !isObj(v.en)) throw new ManifestError(t('Texte fehlen (mindestens „en“)'));
  const out: PluginTexts = {};
  for (const [l, entries] of Object.entries(v)) {
    if (!LANG_RE.test(l) || !isObj(entries)) throw new ManifestError(t('Ungültige Sprache „{lang}“ in den Texten', { lang: l }));
    const list = Object.entries(entries);
    if (list.length > MAX_TEXTS) throw new ManifestError(t('Zu viele Texte'));
    const m: Record<string, string> = {};
    for (const [k, s] of list) {
      if (!TEXT_KEY_RE.test(k) || typeof s !== 'string') throw new ManifestError(t('Ungültiger Text „{key}“', { key: k }));
      m[k] = s.slice(0, MAX_TEXT);
    }
    out[l] = m;
  }
  if (!out.en.name?.trim()) throw new ManifestError(t('Text „name“ fehlt'));
  return out;
}

const textKey = (v: unknown, at: string): string => {
  if (typeof v !== 'string' || !TEXT_KEY_RE.test(v)) throw new ManifestError(t('{where}: ungültiger Textschlüssel', { where: at }));
  return v;
};

function column(v: unknown, at: string): GenColumn {
  if (!isObj(v) || typeof v.key !== 'string' || !KEY_RE.test(v.key)) throw new ManifestError(t('{where}: Kennung fehlt oder ist ungültig', { where: at }));
  const base = { key: v.key, label: textKey(v.label ?? v.key, at), ...(v.title !== undefined ? { title: textKey(v.title, at) } : {}) };
  if (v.type === 'text') {
    const max = v.max ?? 200;
    if (!isNum(max) || !Number.isInteger(max) || max < 1 || max > 2000) throw new ManifestError(t('{where}: ungültige Länge', { where: at }));
    const out: GenColumn = { ...base, type: 'text', max };
    if (v.placeholder !== undefined) out.placeholder = textKey(v.placeholder, at);
    return out;
  }
  if (v.type === 'int' || v.type === 'number' || v.type === 'length') {
    const { min, max } = v;
    if (!isNum(min) || !isNum(max) || min > max || Math.abs(min) > LIMITS.range || Math.abs(max) > LIMITS.range) throw new ManifestError(t('{where}: min, max und def müssen Zahlen mit min ≤ def ≤ max sein', { where: at }));
    const out: GenColumn = { ...base, type: v.type, min, max };
    if (v.placeholder !== undefined) out.placeholder = textKey(v.placeholder, at);
    return out;
  }
  if (v.type === 'enum') {
    if (!Array.isArray(v.options) || !v.options.length || v.options.length > MAX_OPTIONS) throw new ManifestError(t('{where}: „options“ muss 1 bis {n} Einträge haben', { where: at, n: MAX_OPTIONS }));
    const options = v.options.map((o): [string | number, string] => {
      if (!Array.isArray(o) || o.length !== 2 || !(typeof o[0] === 'string' || isNum(o[0]))) throw new ManifestError(t('{where}: ungültige Auswahl', { where: at }));
      return [o[0], textKey(o[1], at)];
    });
    return { ...base, type: 'enum', options };
  }
  if (v.type === 'color') return { ...base, type: 'color', ...(v.readonly === true ? { readonly: true } : {}) };
  throw new ManifestError(t('{where}: unbekannter Typ „{type}“', { where: at, type: String(v.type) }));
}

/**
 * Lists, actions (schema version 2), the surface (version 3), images kept with the project (version 4), steps,
 * sortable lists and colour columns (version 5), the surface help as a list (version 6) of a dialog
 */
function dialogParts(d: Record<string, unknown>, schema: ParamSpec[], keys: Set<string>): { lists?: GenList[]; actions?: GenAction[]; surface?: GenSurface; steps?: GenStep[] } {
  const out: { lists?: GenList[]; actions?: GenAction[]; surface?: GenSurface; steps?: GenStep[] } = {};
  const v3 = (d.version as number) >= 3;
  const needs3 = (at: string) => {
    if (!v3) throw new ManifestError(t('{where}: braucht „dialog“ Version 3', { where: at }));
  };
  const needs = (n: number, at: string) => {
    if ((d.version as number) < n) throw new ManifestError(t('{where}: braucht „dialog“ Version {n}', { where: at, n }));
  };
  const needs4 = (at: string) => needs(4, at);
  if (d.lists !== undefined) {
    if (!Array.isArray(d.lists) || d.lists.length > MAX_LISTS) throw new ManifestError(t('ungültige Angabe „dialog“'));
    out.lists = d.lists.map((l, i) => {
      const at = `lists[${i}]`;
      if (!isObj(l) || !schema.some((s) => s.key === l.param && s.type === 'data')) throw new ManifestError(t('{where}: „param“ muss ein data-Parameter sein', { where: at }));
      if (!Array.isArray(l.columns) || l.columns.length > MAX_COLUMNS) throw new ManifestError(t('{where}: ungültige Spalten', { where: at }));
      const list: GenList = { param: l.param as string, label: textKey(l.label ?? l.param, at), columns: l.columns.map((c, k) => column(c, `${at}.columns[${k}]`)) };
      if (l.empty !== undefined) list.empty = textKey(l.empty, at);
      if (isObj(l.shape) && typeof l.shape.key === 'string' && KEY_RE.test(l.shape.key)) {
        list.shape = { key: l.shape.key };
        if (typeof l.shape.rotate === 'string' && KEY_RE.test(l.shape.rotate)) list.shape.rotate = l.shape.rotate;
      }
      if (l.remove === true) list.remove = true;
      if (l.removeTitle !== undefined) list.removeTitle = textKey(l.removeTitle, at);
      if (l.select === true) (needs3(at), (list.select = true));
      if (l.rowActions !== undefined) {
        needs3(at);
        if (!Array.isArray(l.rowActions) || l.rowActions.length > MAX_ROW_ACTIONS) throw new ManifestError(t('ungültige Angabe „dialog“'));
        list.rowActions = l.rowActions.map((a, k) => {
          const ra = `${at}.rowActions[${k}]`;
          if (!isObj(a) || typeof a.id !== 'string' || !KEY_RE.test(a.id)) throw new ManifestError(t('{where}: Kennung fehlt oder ist ungültig', { where: ra }));
          return { id: a.id, label: textKey(a.label ?? a.id, ra), ...(a.title !== undefined ? { title: textKey(a.title, ra) } : {}) };
        });
      }
      if (list.columns.some((c) => c.type !== 'text' && c.type !== 'enum' && c.type !== 'color' && c.placeholder)) needs3(at);
      if (list.columns.some((c) => c.type === 'color')) needs(5, at);
      if (l.sort === true) (needs(5, at), (list.sort = true));
      if (l.fixedLast !== undefined) {
        if (!list.sort || !isNum(l.fixedLast) || !Number.isInteger(l.fixedLast) || l.fixedLast < 0 || l.fixedLast > 100) throw new ManifestError(t('{where}: „fixedLast“ braucht „sort“ und eine Zahl von 0 bis 100', { where: at }));
        list.fixedLast = l.fixedLast as number;
      }
      return list;
    });
  }
  if (d.actions !== undefined) {
    if (!Array.isArray(d.actions) || d.actions.length > MAX_ACTIONS) throw new ManifestError(t('ungültige Angabe „dialog“'));
    out.actions = d.actions.map((a, i) => {
      const at = `actions[${i}]`;
      if (!isObj(a) || typeof a.id !== 'string' || !KEY_RE.test(a.id)) throw new ManifestError(t('{where}: Kennung fehlt oder ist ungültig', { where: at }));
      const act: GenAction = { id: a.id, label: textKey(a.label ?? a.id, at) };
      if (a.title !== undefined) act.title = textKey(a.title, at);
      if (a.inputs !== undefined) {
        if (!Array.isArray(a.inputs) || !a.inputs.every((x) => (INPUTS as readonly unknown[]).includes(x))) throw new ManifestError(t('{where}: unbekannte Eingabe', { where: at }));
        act.inputs = [...new Set(a.inputs as GenActionInput[])];
        if (act.inputs.includes('selectedImage')) needs4(at);
        if (act.inputs.includes('model3d')) needs(7, at);
        if (act.inputs.includes('file')) needs(8, at);
      }
      if (a.accept !== undefined) {
        needs(8, at);
        if (!act.inputs?.includes('file') || !Array.isArray(a.accept) || !a.accept.length || a.accept.length > MAX_ACCEPT)
          throw new ManifestError(t('{where}: „accept“ braucht die Eingabe „file“ und 1 bis {n} Dateiendungen', { where: at, n: MAX_ACCEPT }));
        const exts = a.accept.map((x) => {
          if (typeof x !== 'string' || !EXT_RE.test(x.toLowerCase())) throw new ManifestError(t('{where}: ungültige Dateiendung in „accept“', { where: at }));
          return x.toLowerCase();
        });
        act.accept = [...new Set(exts)];
      }
      if (a.store !== undefined) {
        const f = schema.find((s) => s.key === a.store);
        if (act.inputs?.includes('model3d')) {
          needs(7, at);
          if (!f || f.type !== 'data' || f.resource !== 'model3d')
            throw new ManifestError(t('{where}: „store“ muss ein data-Parameter mit „resource“: „model3d“ sein', { where: at }));
        } else {
          needs4(at);
          if (!f || f.type !== 'data' || f.resource !== 'image' || !act.inputs?.some((x) => x === 'image' || x === 'selectedImage'))
            throw new ManifestError(t('{where}: „store“ muss ein data-Parameter mit „resource“: „image“ sein, und die Aktion braucht ein Bild', { where: at }));
        }
        act.store = f.key;
      }
      if (a.storeName !== undefined) {
        needs(7, at);
        const n = schema.find((s) => s.key === a.storeName);
        if (!act.inputs?.includes('model3d') || !n || (n.type !== 'data' && n.type !== 'text'))
          throw new ManifestError(t('{where}: „storeName“ muss ein Text-Parameter sein und braucht die Eingabe „model3d“', { where: at }));
        act.storeName = n.key;
      }
      if (a.field !== undefined) {
        const f = schema.find((s) => s.key === a.field);
        if (!f || !(f.type === 'number' || f.type === 'length' || f.type === 'int' || f.type === 'angle')) throw new ManifestError(t('{where}: „field“ muss ein Zahlen-Parameter sein', { where: at }));
        act.field = f.key;
      }
      if (a.showIf !== undefined) (needs3(at), (act.showIf = rule(a.showIf, keys, at)));
      return act;
    });
  }
  if (d.surface !== undefined) {
    needs3('surface');
    const sf = d.surface;
    if (!isObj(sf) || !Array.isArray(sf.views) || !sf.views.length || sf.views.length > MAX_VIEWS) throw new ManifestError(t('ungültige Angabe „dialog“'));
    const surface: GenSurface = {
      views: sf.views.map((v, i) => {
        const at = `surface.views[${i}]`;
        if (!isObj(v) || typeof v.id !== 'string' || !KEY_RE.test(v.id)) throw new ManifestError(t('{where}: Kennung fehlt oder ist ungültig', { where: at }));
        return { id: v.id, label: textKey(v.label ?? v.id, at) };
      }),
    };
    if (sf.height !== undefined) {
      if (!isNum(sf.height) || sf.height < 100 || sf.height > 800) throw new ManifestError(t('ungültige Angabe „dialog“'));
      surface.height = Math.round(sf.height);
    }
    if (Array.isArray(sf.help)) {
      needs(6, 'surface.help');
      if (!sf.help.length || sf.help.length > MAX_HELP) throw new ManifestError(t('ungültige Angabe „dialog“'));
      surface.help = sf.help.map((x) => textKey(x, 'surface.help'));
    } else if (sf.help !== undefined) surface.help = textKey(sf.help, 'surface');
    out.surface = surface;
  }
  if (d.steps !== undefined) {
    needs(5, 'steps');
    if (!Array.isArray(d.steps) || d.steps.length < 2 || d.steps.length > MAX_STEPS) throw new ManifestError(t('{where}: 2 bis {n} Schritte', { where: 'steps', n: MAX_STEPS }));
    // Every field, list, action and the surface may appear in one step at most
    const known = new Set([...schema.filter((s) => s.type !== 'data').map((s) => s.key), ...(out.lists ?? []).map((l) => l.param), ...(out.actions ?? []).map((a) => a.id), ...(out.surface ? ['surface'] : [])]);
    const used = new Set<string>();
    out.steps = d.steps.map((st, i) => {
      const at = `steps[${i}]`;
      if (!isObj(st) || typeof st.id !== 'string' || !KEY_RE.test(st.id)) throw new ManifestError(t('{where}: Kennung fehlt oder ist ungültig', { where: at }));
      if (!Array.isArray(st.items)) throw new ManifestError(t('ungültige Angabe „dialog“'));
      const items = st.items.map((x) => {
        if (typeof x !== 'string' || !known.has(x) || used.has(x)) throw new ManifestError(t('{where}: „{item}“ ist kein Feld, keine Liste, keine Aktion oder schon in einem Schritt', { where: at, item: String(x) }));
        used.add(x);
        return x;
      });
      return { id: st.id, label: textKey(st.label ?? st.id, at), items };
    });
  }
  return out;
}

/** Check one entry of `plugins`; `where` names it in error messages */
export function parsePlugin(raw: unknown, where: string): PluginManifest {
  const fail = (msg: string): never => {
    throw new ManifestError(`${where}: ${msg}`);
  };
  try {
    if (!isObj(raw)) return fail(t('kein Plugin'));
    const id = typeof raw.id === 'string' ? raw.id : '';
    if (!ID_RE.test(id)) fail(t('ungültige Kennung „{id}“', { id }));
    const type = raw.type as PluginType;
    if (!(PLUGIN_TYPES as readonly unknown[]).includes(type)) fail(t('unbekannte Art „{type}“', { type: String(raw.type) }));
    const api = raw.api;
    if (!isNum(api) || !Number.isInteger(api) || api < 1) fail(t('Angabe „api“ fehlt'));
    if ((api as number) > PLUGIN_API) fail(t('braucht eine neuere Version von KizamuBeam'));
    if (raw.dialog !== undefined) {
      const dv = isObj(raw.dialog) ? raw.dialog.version : undefined;
      if (!isNum(dv) || !Number.isInteger(dv) || dv < 1) fail(t('ungültige Angabe „dialog“'));
      if ((dv as number) > DIALOG_VERSION) fail(t('braucht eine neuere Version von KizamuBeam'));
    }
    const version = raw.version ?? 1;
    if (!isNum(version) || !Number.isInteger(version) || version < 1) fail(t('ungültige Version'));
    const kind = raw.kind ?? 'part';
    if (kind !== 'part' && kind !== 'assembly') fail(t('„kind“ muss part oder assembly sein'));
    const runtime = raw.runtime;
    if (runtime !== 'js' && runtime !== 'wasm') fail(t('„runtime“ muss js oder wasm sein'));
    if (typeof raw.code !== 'string' || !raw.code) fail(t('Programmcode fehlt'));
    let code: string | Uint8Array = raw.code as string;
    if (runtime === 'wasm') {
      try {
        code = base64ToBytes(code as string);
      } catch {
        fail(t('WebAssembly-Code ist kein gültiges Base64'));
      }
    }
    const bytes = codeBytes(code);
    if (bytes.length > LIMITS.codeBytes) fail(t('Programmcode größer als {mb} MB', { mb: LIMITS.codeBytes / 1024 / 1024 }));
    if (runtime === 'wasm' && typeof WebAssembly !== 'undefined' && !WebAssembly.validate(bytes as BufferSource)) fail(t('kein gültiges WebAssembly-Modul'));
    const sum = typeof raw.sha256 === 'string' ? raw.sha256.toLowerCase() : '';
    if (!HEX64.test(sum)) fail(t('Prüfsumme „sha256“ fehlt'));
    if (hex(sha256(bytes)) !== sum) fail(t('Prüfsumme des Programmcodes stimmt nicht'));
    if (!Array.isArray(raw.params) || raw.params.length > MAX_PARAMS) fail(t('„params“ muss eine Liste mit höchstens {n} Einträgen sein', { n: MAX_PARAMS }));
    const list = raw.params as unknown[];
    const keys = new Set(list.map((p) => (isObj(p) ? p.key : undefined)).filter((k): k is string => typeof k === 'string'));
    const schema = list.map((p, i) => param(p, i));
    if (new Set(schema.map((s) => s.key)).size !== schema.length) fail(t('doppelte Parameter'));
    // Conditions may refer to any parameter, so they are read after all keys are known
    list.forEach((p, i) => {
      if (isObj(p) && p.showIf !== undefined) schema[i].showIf = rule(p.showIf, keys, `${t('Parameter {n}', { n: i + 1 })} (${schema[i].key})`);
    });
    const tx = texts(raw.texts);
    const m: PluginManifest = { id, version: version as number, api: api as number, type, kind: kind as 'part' | 'assembly', runtime: runtime as Runtime, code, sha256: sum, schema, texts: tx };
    if (typeof raw.icon === 'string' && /^[a-zA-Z][a-zA-Z0-9-]{0,40}$/.test(raw.icon)) m.icon = raw.icon;
    if (raw.category !== undefined) {
      if (isValidPluginCategory(raw.category)) m.category = raw.category;
      else fail(t('ungültige Angabe „{key}“', { key: 'category' }));
    }
    if (raw.categoryIcon !== undefined) {
      if (typeof raw.categoryIcon === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/.test(raw.categoryIcon)) m.categoryIcon = raw.categoryIcon;
      else fail(t('ungültige Angabe „{key}“', { key: 'categoryIcon' }));
    }
    if (isObj(raw.preview) && raw.preview.center === true) m.preview = { center: true };
    // Own pictures (optional); a broken one refuses the pack so the author sees it in plugin:check
    if (raw.iconImage !== undefined) m.iconImage = parsePluginImage(raw.iconImage, 'icon').url;
    if (raw.previewImage !== undefined) m.previewImage = parsePluginImage(raw.previewImage, 'preview').url;
    // Lists, actions, the surface and inputs belong to the generator dialog; a tool has fields only
    if (type !== 'generator' && (raw.inputs !== undefined || (isObj(raw.dialog) && (raw.dialog.lists !== undefined || raw.dialog.actions !== undefined || raw.dialog.surface !== undefined))))
      fail(t('Listen, Aktionen, Zeichenfläche und Eingaben gibt es nur bei Generatoren'));
    if (raw.host !== undefined) {
      if (!Array.isArray(raw.host) || !raw.host.every((x) => typeof x === 'string' && (HOST_FNS as readonly string[]).includes(x)))
        fail(t('unbekannte Host-Funktion in „host“ (erlaubt: {list})', { list: HOST_FNS.join(', ') }));
      if ((raw.host as string[]).length) m.host = [...new Set(raw.host as string[])];
    }
    if (raw.network !== undefined) {
      if (!Array.isArray(raw.network) || !raw.network.length || raw.network.length > MAX_NET_HOSTS) fail(t('ungültige Angabe „network“'));
      m.network = (raw.network as unknown[]).map((x, i) => netHost(x, `network[${i}]`));
      if (new Set(m.network.map((x) => x.id)).size !== m.network.length) fail(t('ungültige Angabe „network“'));
      if (!m.host?.includes('fetch')) fail(t('„network“ braucht die Host-Funktion „fetch“'));
    } else if (m.host?.includes('fetch')) fail(t('„network“ braucht die Host-Funktion „fetch“'));
    if (type !== 'generator' && (raw.fit !== undefined || raw.assemblyCheck !== undefined || raw.tile !== undefined)) fail(t('ungültige Angabe „{key}“', { key: 'fit/assemblyCheck/tile' }));
    if (raw.fit !== undefined) {
      const f = raw.fit;
      const play = isObj(f) ? schema.find((s) => s.key === f.play) : undefined;
      if (!isObj(f) || (f.kind !== 'pair' && f.kind !== 'slot') || !play || !(NUMERIC as readonly string[]).includes(play.type) || (f.total !== undefined && typeof f.total !== 'boolean'))
        fail(t('ungültige Angabe „{key}“', { key: 'fit' }));
      m.fit = { kind: (f as { kind: 'pair' | 'slot' }).kind, play: play!.key, ...((f as { total?: boolean }).total ? { total: true } : {}) };
    }
    if (raw.assemblyCheck !== undefined) {
      if (typeof raw.assemblyCheck !== 'boolean') fail(t('ungültige Angabe „{key}“', { key: 'assemblyCheck' }));
      if (raw.assemblyCheck) m.assemblyCheck = true;
    }
    if (raw.tile !== undefined) {
      const tl = raw.tile;
      const ok = (x: unknown) => x === undefined || (typeof x === 'string' && TILE_RE.test(x));
      if (!isObj(tl) || typeof tl.group !== 'string' || !TILE_RE.test(tl.group) || !ok(tl.before) || !ok(tl.since)) fail(t('ungültige Angabe „{key}“', { key: 'tile' }));
      const x = tl as { group: string; before?: string; since?: string };
      m.tile = { group: x.group, ...(x.before ? { before: x.before } : {}), ...(x.since ? { since: x.since } : {}) };
    }
    const dialogVer = isObj(raw.dialog) ? (raw.dialog.version as number) : 1;
    for (const s of schema) {
      if (s.type === 'data' && s.persist && dialogVer < 8) fail(t('{where}: braucht „dialog“ Version {n}', { where: s.key, n: 8 }));
    }
    if (isObj(raw.dialog) && (raw.dialog.lists !== undefined || raw.dialog.actions !== undefined || raw.dialog.surface !== undefined)) {
      if ((raw.dialog.version as number) < 2) fail(t('Listen und Aktionen brauchen „dialog“ Version 2'));
      Object.assign(m, dialogParts(raw.dialog, schema, keys));
    }
    if (raw.inputs !== undefined) {
      if (!Array.isArray(raw.inputs) || raw.inputs.length > 4) fail(t('ungültige Angabe „inputs“'));
      const dv = isObj(raw.dialog) ? (raw.dialog.version as number) : 1;
      m.inputs = (raw.inputs as unknown[]).map((x, i): PluginInput => {
        const at = `inputs[${i}]`;
        // The selection goes to an action that takes it (the same answer as pressing its button)
        if (isObj(x) && x.kind === 'selection') {
          const a = m.actions?.find((y) => y.id === x.action);
          if (!a?.inputs?.includes('selection')) return fail(t('{where}: „action“ muss eine Aktion mit der Eingabe „selection“ sein', { where: at }));
          return { kind: 'selection', action: a.id };
        }
        if (!isObj(x) || x.kind !== 'model3d') return fail(t('{where}: unbekannte Eingabe', { where: at }));
        const param = schema.find((s) => s.key === x.param);
        if (!param || param.type !== 'data' || param.resource !== 'model3d') return fail(t('{where}: „param“ muss ein data-Parameter mit „resource“: „model3d“ sein', { where: at }));
        const out: PluginInput = { kind: 'model3d', param: param.key };
        if (x.name !== undefined) {
          const n = schema.find((s) => s.key === x.name);
          if (!n || (n.type !== 'data' && n.type !== 'text')) return fail(t('{where}: „name“ muss ein Text-Parameter sein', { where: at }));
          out.name = n.key;
        }
        if (x.optional !== undefined) {
          if (typeof x.optional !== 'boolean') return fail(t('ungültige Angabe „inputs“'));
          if (x.optional) {
            if (dv < 7) return fail(t('{where}: braucht „dialog“ Version {n}', { where: at, n: 7 }));
            out.optional = true;
          }
        }
        if (x.action !== undefined) {
          if (dv < 7) return fail(t('{where}: braucht „dialog“ Version {n}', { where: at, n: 7 }));
          const a = m.actions?.find((y) => y.id === x.action);
          if (!a?.inputs?.includes('model3d')) return fail(t('{where}: „action“ muss eine Aktion mit der Eingabe „model3d“ sein', { where: at }));
          out.action = a.id;
        }
        return out;
      });
    }
    if (raw.context !== undefined) {
      const allowed: readonly PluginContext[] = type === 'analyzer' ? PLUGIN_CONTEXTS : GENERATOR_CONTEXTS;
      if ((type !== 'generator' && type !== 'analyzer') || !Array.isArray(raw.context) || !raw.context.every((x) => (allowed as readonly unknown[]).includes(x)))
        fail(t('unbekannter Kontext in „context“ (erlaubt: {list})', { list: allowed.join(', ') }));
      const ctx = [...new Set(raw.context as PluginContext[])];
      if (ctx.length) {
        m.context = ctx;
        m.host = [...new Set([...(m.host ?? []), 'context'])];
      }
    }
    // Analyzers (read-only plugins): what they get and what the user may analyse
    if (type !== 'analyzer') {
      for (const key of ['accepts', 'imagePixels', 'scopes']) if (raw[key] !== undefined) fail(t('ungültige Angabe „{key}“', { key }));
    } else {
      const list = <T extends string>(key: string, known: readonly T[], def: T[]): T[] => {
        const v = raw[key] ?? def;
        if (!Array.isArray(v) || !v.length || !v.every((x) => (known as readonly unknown[]).includes(x))) return fail(t('ungültige Angabe „{key}“', { key }));
        return [...new Set(v as T[])];
      };
      m.accepts = list('accepts', ANALYZER_ACCEPTS, ['paths']);
      m.scopes = list('scopes', ANALYZER_SCOPES, ['selection']);
      if (raw.imagePixels !== undefined) {
        if (typeof raw.imagePixels !== 'boolean' || (raw.imagePixels && !m.accepts.includes('images'))) fail(t('ungültige Angabe „{key}“', { key: 'imagePixels' }));
        if (raw.imagePixels) m.imagePixels = true;
      }
    }
    if (m.host?.includes('context') && !m.context) fail(t('„context“ fehlt für die Host-Funktion „context“'));
    // Driver plugins (#616): no parameters, no host functions or network (drivers get nothing from outside)
    if (type === 'driver') {
      if (schema.length || m.host?.length || m.network) fail(t('Treiber-Plugins haben keine Parameter, Host-Funktionen oder Netzwerkzugriff'));
      m.driver = driverSection(raw.driver);
    } else if (raw.driver !== undefined) fail(t('ungültige Angabe „{key}“', { key: 'driver' }));
    return m;
  } catch (e) {
    if (e instanceof ManifestError && e.message.startsWith(where)) throw e;
    throw new ManifestError(`${where}: ${(e as Error).message}`);
  }
}

/** Text of a plugin in the given language, then English; placeholders {name} filled with plain values */
export function pluginText(tx: PluginTexts, lang: string, key: string, values?: Record<string, string | number>): string | undefined {
  const s = tx[lang]?.[key] ?? tx[lang.split('-')[0]]?.[key] ?? tx.en?.[key];
  if (s === undefined) return undefined;
  return values ? s.replace(/\{([a-zA-Z0-9_]+)\}/g, (all, k) => (k in values ? String(values[k]) : all)) : s;
}
