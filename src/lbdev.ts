// LightBurn device files (.lbdev) and bundles (.lbzip): read the machine profiles that laser makers
// publish for LightBurn and turn them into KizamuBeam devices.
// Format knowledge adapted from BurnCraft (GPL-3.0-or-later, https://github.com/DnG-Crafts/BurnCraft),
// crates/bc-io/src/lbdev.rs and lbzip.rs.
import { unzipSync } from 'fflate';
import { SCAN_OFFSET_MAX, SCAN_OFFSET_MAX_ROWS, type Device, type Firmware, type RuidaOrigin } from './gcode';
import { newMacroId, type Macro } from './macros';

/** One machine profile of a device file, as LightBurn stores it */
export interface LbDevice {
  name: string;
  /** LightBurn's driver name, e.g. "GRBL", "GRBL-M3", "Ruida", "Smoothieware", "Marlin" */
  driver: string;
  /** "Serial", "Ethernet", "USB", … */
  connection: string;
  /** Work area in mm */
  width: number;
  height: number;
  /** LightBurn's origin flags: neither = front left, Y = rear left, X = front right, both = rear right */
  mirrorX: boolean;
  mirrorY: boolean;
  homeOnStartup: boolean;
  port?: string;
  baud?: number;
  address?: string;
  /** S value for full power */
  sMax?: number;
  startGcode: string;
  endGcode: string;
  airM7: boolean;
  dtr?: boolean;
  macros: { label: string; gcode: string }[];
  /** From LightBurn's simulation settings: rapid speed (mm/min) and acceleration (mm/s²) */
  rapid?: number;
  accel?: number;
  /** LightBurn's "Scanning Offset Adjustment" table: speed in mm/min, line shift in mm */
  scanOffsets: { speed: number; offset: number }[];
}

type Json = Record<string, unknown>;

const text = (o: Json, k: string): string | undefined => {
  const v = o[k];
  return typeof v === 'string' && v.trim() ? v : undefined;
};
const num = (o: Json, k: string): number | undefined => {
  const v = o[k];
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const flag = (o: Json, k: string): boolean | undefined => {
  const v = o[k];
  return typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : undefined;
};
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads a `.lbdev` file (JSON with a `DeviceList`). Throws if it isn't one or holds no devices. */
export function parseLbdev(json: string): LbDevice[] {
  let root: unknown;
  try {
    root = JSON.parse(json);
  } catch (e) {
    throw new Error(`not a LightBurn device file: ${(e as Error).message}`);
  }
  const list = isObj(root) ? root.DeviceList : undefined;
  if (!Array.isArray(list)) throw new Error('not a LightBurn device file (no DeviceList)');
  const devices = list.filter(isObj).map(lbDevice);
  if (!devices.length) throw new Error('the file contains no devices');
  return devices;
}

function lbDevice(d: Json): LbDevice {
  const s: Json = isObj(d.Settings) ? d.Settings : {};
  const macros: { label: string; gcode: string }[] = [];
  const addMacro = (rawLabel: unknown, rawGcode: unknown) => {
    const label = String(rawLabel ?? '').trim();
    const gcode = String(rawGcode ?? '').trim();
    if (gcode) macros.push({ label: label && label !== 'none' ? label : gcode.split(/\r?\n/)[0], gcode });
  };
  // LightBurn 1.x keeps macros as numbered settings, LightBurn 2.x as a `Macros` list on the device.
  for (let i = 0; `Macro${i}_Label` in s; i++) addMacro(s[`Macro${i}_Label`], s[`Macro${i}_Content`]);
  if (Array.isArray(d.Macros)) for (const m of d.Macros.filter(isObj)) addMacro(m.Label, m.Content);
  // "Info" holds the connection target: the IP address of a network device, sometimes the port of a serial one.
  const info = text(d, 'Info')?.trim();
  const infoIp = info && /^\d{1,3}(\.\d{1,3}){3}$/.test(info) ? info : undefined;
  const infoPort = info && (/^COM\d+$/i.test(info) || info.startsWith('/dev/')) ? info : undefined;
  const baud = num(s, 'BaudRate');
  const sMax = num(s, 'S_Scale');
  const rapid = num(s, 'Sim_RapidSpeed');
  // Scanning offsets: `ReverseIntervals: [{ Speed (mm/s), LineShift (mm), StartAdjust }]` on the device; `ScanOffsets`
  // is the name of the same list in a .lbso export. `StartAdjust` has no counterpart here and is not read.
  const soList = [d.ReverseIntervals, d.ScanOffsets, s.ScanOffsets].find((v) => Array.isArray(v)) as unknown[] | undefined;
  const scanOffsets = (soList ?? []).filter(isObj).flatMap((q) => {
    const speed = num(q, 'Speed');
    const offset = num(q, 'LineShift');
    return speed !== undefined && speed > 0 && offset !== undefined && Math.abs(offset) <= SCAN_OFFSET_MAX ? [{ speed: speed * 60, offset }] : [];
  }).slice(0, SCAN_OFFSET_MAX_ROWS);
  const accels = [num(s, 'Sim_MaxAccelX'), num(s, 'Sim_MaxAccelY')].filter((a): a is number => a !== undefined && a > 0);
  return {
    name: text(d, 'DisplayName') ?? text(d, 'Name') ?? 'LightBurn',
    driver: text(d, 'Name') ?? text(d, 'ProfilePath') ?? '',
    connection: text(d, 'Type') ?? '',
    width: num(d, 'Width') ?? 0,
    height: num(d, 'Height') ?? 0,
    mirrorX: flag(d, 'MirrorX') ?? false,
    mirrorY: flag(d, 'MirrorY') ?? false,
    homeOnStartup: flag(d, 'HomeOnStartup') ?? false,
    port: text(s, 'CommPort') ?? infoPort,
    baud: baud && baud > 0 ? Math.round(baud) : undefined,
    address: text(d, 'Address') ?? text(s, 'Address') ?? text(s, 'IPAddress') ?? infoIp,
    sMax: sMax && sMax > 0 ? sMax : undefined,
    startGcode: text(s, 'StartGCode') ?? '',
    endGcode: text(s, 'EndGCode') ?? '',
    airM7: flag(s, 'AirAssistM7') ?? false,
    dtr: flag(s, 'EnableDTR'),
    macros,
    rapid: rapid && rapid > 0 ? Math.round(rapid * 60) : undefined,
    accel: accels.length ? Math.min(...accels) : undefined,
    scanOffsets,
  };
}

/** Largest bundled device file read (bytes); device files are a few kB */
const MAX_ENTRY = 16 * 1024 * 1024;

/** The device files in a `.lbzip` bundle (a zip with a manifest and the exported files), as [name, JSON text] */
export function lbzipDeviceFiles(bytes: Uint8Array): [string, string][] {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (f) => /\.lbdev$/i.test(f.name) && f.originalSize <= MAX_ENTRY });
  } catch (e) {
    throw new Error(`not a LightBurn bundle: ${(e as Error).message}`);
  }
  const out = Object.entries(files).map(([name, data]): [string, string] => [name, new TextDecoder().decode(data)]);
  if (!out.length) throw new Error('the bundle contains no device files (.lbdev)');
  return out;
}

/** Reads a `.lbdev` or `.lbzip` file by its name */
export function readLightBurnDevices(name: string, bytes: Uint8Array): LbDevice[] {
  if (/\.lbzip$/i.test(name)) return lbzipDeviceFiles(bytes).flatMap(([, json]) => parseLbdev(json));
  return parseLbdev(new TextDecoder().decode(bytes));
}

/** What the user should check after an import */
export type LbImportNote = 'driver' | 'origin' | 'scanOffset';

/** KizamuBeam firmware for a LightBurn driver name; null for controllers KizamuBeam can't drive */
export function firmwareFor(driver: string): Firmware | null {
  const d = driver.toLowerCase().replace(/[\s_]/g, '');
  if (d.includes('ruida')) return 'ruida';
  if (d.includes('smoothie')) return 'smoothie';
  if (d.includes('marlin')) return 'marlin';
  if (d.includes('fluidnc')) return 'fluidnc';
  if (d.includes('grblhal') || d.includes('grbl-hal')) return 'grblhal';
  if (d.includes('grbl') || d.includes('gcode') || d.includes('g-code')) return 'grbl';
  return null;
}

/** Turns a LightBurn profile into the settings of a new KizamuBeam device (for `newDevice`) */
export function lbDeviceToPreset(lb: LbDevice): { preset: Partial<Device> & { fw: Firmware }; notes: LbImportNote[] } {
  const notes: LbImportNote[] = [];
  let fw = firmwareFor(lb.driver);
  if (!fw) {
    fw = 'grbl';
    notes.push('driver');
  }
  const preset: Partial<Device> & { fw: Firmware } = { fw, name: lb.name };
  if (lb.width > 0) preset.bedW = lb.width;
  if (lb.height > 0) preset.bedH = lb.height;
  preset.homeOnConnect = lb.homeOnStartup;
  if (lb.rapid) preset.rapid = lb.rapid;
  if (lb.accel) preset.accel = lb.accel;
  const network = /ethernet|tcp|network|udp/i.test(lb.connection) || (!!lb.address && !lb.port);
  if (fw === 'ruida') {
    const origin: RuidaOrigin = lb.mirrorX ? (lb.mirrorY ? 'top-right' : 'bottom-right') : lb.mirrorY ? 'top-left' : 'bottom-left';
    preset.ruidaOrigin = origin;
    preset.ruidaMagic = 'auto';
    preset.ruidaPort = 50200;
    preset.ruidaJogPort = 50207;
    preset.conn = network ? 'tcp' : 'serial';
  } else {
    // LightBurn's origin corner (#681): mirrored axes mean the controller's zero sits rear and/or right
    if (lb.mirrorX || lb.mirrorY) {
      preset.origin = `${lb.mirrorY ? 'top' : 'bottom'}-${lb.mirrorX ? 'right' : 'left'}`;
      notes.push('origin');
    }
    preset.conn = network ? 'tcp' : 'serial';
    if (lb.sMax) preset.sMax = lb.sMax;
    if (lb.startGcode) preset.startScript = lb.startGcode;
    if (lb.endGcode) preset.endScript = lb.endGcode;
    if (lb.airM7) preset.airCmd = 'M7';
    if (lb.macros.length) preset.macros = lb.macros.map((m): Macro => ({ id: newMacroId(), name: m.label, gcode: m.gcode }));
  }
  // Brought over switched off even if LightBurn had it on (`ReverseIntervalCompensation`): the user checks the values first.
  if (lb.scanOffsets.length) {
    preset.scanOffset = { enabled: false, rows: lb.scanOffsets.map((r) => ({ ...r })) };
    notes.push('scanOffset');
  }
  if (lb.address) preset.host = lb.address;
  if (lb.port) preset.port = lb.port;
  if (lb.baud) preset.baud = lb.baud;
  if (lb.dtr !== undefined) preset.dtr = lb.dtr;
  return { preset, notes };
}
