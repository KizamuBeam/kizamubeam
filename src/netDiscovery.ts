// "Find lasers on the network": turns the raw answers of the Rust scan (src-tauri/src/discover.rs,
// probes in src-tauri/link/src/discover.rs) into one candidate per address and into a device.
// No DOM here, so it can be tested (npm run test:net-discovery).
import type { Device, Firmware } from './gcode';
import { parseEsp800 } from './fluidnc';
import { detectFirmware, parseGrblSettings } from './setup';

/** One answer of the scan (Rust `Hit`) */
export interface NetHit {
  host: string;
  port: number;
  kind: 'telnet' | 'http' | 'ruida' | 'driver';
  reply: string;
  card?: number;
  cardName?: string;
  magic?: number;
  bed?: [number, number];
  /** Driver plugin whose discovery probe matched (kind 'driver'; reply in hex) */
  driver?: string;
}

/** Result of `net_discover` */
export interface NetOutcome {
  hits: NetHit[];
  hosts: number;
  first: string;
  last: string;
  ruidaReplyPortBusy: boolean;
  /** Drivers whose UDP reply port was taken */
  busyDrivers?: string[];
  cancelled: boolean;
}

/** Own network as `net_local_network` reports it */
export interface NetInfo {
  ip: string;
  prefix: number;
  first: string;
  last: string;
  autoFirst: string;
  autoLast: string;
  narrowed: boolean;
}

/** A controller found at one address */
export interface NetCandidate {
  host: string;
  fw: Firmware;
  /** Firmware and version as reported, e.g. "FluidNC v3.7.8", "grblHAL 1.1f.20230610", "RDC6445G" */
  version: string;
  /** Name the controller gives itself (FluidNC hostname), empty if none */
  hostname: string;
  tcpPort?: number;
  httpPort?: number;
  ruidaPort?: number;
  /** Work area the controller reports (GRBL $130/$131, Ruida bed size) */
  bed?: { w: number; h: number };
  /** Power scale GRBL $30 */
  sMax?: number;
  /** State from the status report when it is not Idle (Run, Hold, Alarm …) */
  state?: string;
  /** Driver plugin that recognised the controller (fw 'plugin') */
  driver?: string;
}

const STATE = /^<([A-Za-z]+)[|:]/m;

function fromTelnet(h: NetHit): NetCandidate {
  const lines = h.reply.split(/\r?\n/);
  const det = detectFirmware(lines);
  const set = parseGrblSettings(lines);
  const st = STATE.exec(h.reply)?.[1];
  return {
    host: h.host,
    fw: det?.fw ?? 'grbl',
    version: det?.version ?? 'GRBL',
    hostname: '',
    tcpPort: h.port,
    bed: set[130] > 0 && set[131] > 0 ? { w: set[130], h: set[131] } : undefined,
    sMax: set[30] > 0 ? set[30] : undefined,
    state: st && st !== 'Idle' ? st : undefined,
  };
}

/**
 * One candidate per address: Telnet, web interface and Ruida answers of the same host merged. A driver plugin that
 * recognised the address adds a candidate of its own (driverNames: id → name to show).
 */
export function mergeHits(hits: NetHit[], driverNames: Record<string, string> = {}): NetCandidate[] {
  const byHost = new Map<string, NetHit[]>();
  const out: NetCandidate[] = [];
  const drivers = new Set<string>();
  for (const h of hits) {
    if (h.kind === 'driver' && h.driver) {
      const key = `${h.host.toLowerCase()} ${h.driver}`;
      if (drivers.has(key)) continue;
      drivers.add(key);
      out.push({ host: h.host, fw: 'plugin', driver: h.driver, version: driverNames[h.driver] ?? h.driver, hostname: '', tcpPort: h.port });
      continue;
    }
    const k = h.host.toLowerCase();
    byHost.set(k, [...(byHost.get(k) ?? []), h]);
  }
  for (const group of byHost.values()) {
    const ruida = group.find((h) => h.kind === 'ruida');
    if (ruida) {
      out.push({
        host: ruida.host, fw: 'ruida', version: ruida.cardName || 'Ruida', hostname: '', ruidaPort: ruida.port,
        bed: ruida.bed ? { w: ruida.bed[0], h: ruida.bed[1] } : undefined,
      });
      continue;
    }
    const telnet = group.filter((h) => h.kind === 'telnet').sort((a, b) => a.port - b.port)[0];
    const http = group.find((h) => h.kind === 'http');
    const c: NetCandidate = telnet ? fromTelnet(telnet) : { host: group[0].host, fw: 'fluidnc', version: 'FluidNC', hostname: '' };
    if (http) {
      const info = parseEsp800(http.reply);
      c.fw = 'fluidnc';
      c.httpPort = http.port;
      if (info) ((c.version = info.version), (c.hostname = info.hostname));
      else if (!/fluidnc/i.test(c.version)) c.version = 'FluidNC';
    }
    out.push(c);
  }
  return out.sort((a, b) => ipKey(a.host) - ipKey(b.host) || a.host.localeCompare(b.host));
}

function ipKey(host: string): number {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  return m ? ((+m[1] * 256 + +m[2]) * 256 + +m[3]) * 256 + +m[4] : Number.MAX_SAFE_INTEGER;
}

/** Suggested device name */
export function candidateName(c: NetCandidate): string {
  return c.hostname || `${c.version} (${c.host})`;
}

/** Device settings for a candidate (for a new device or to apply to an existing one) */
export function candidatePatch(c: NetCandidate): Partial<Device> & { fw: Firmware } {
  const p: Partial<Device> & { fw: Firmware } = { fw: c.fw, conn: 'tcp', host: c.host };
  if (c.driver) p.driver = c.driver;
  if (c.tcpPort) p.tcpPort = c.tcpPort;
  if (c.httpPort) p.httpPort = c.httpPort;
  if (c.ruidaPort) p.ruidaPort = c.ruidaPort;
  if (c.bed) ((p.bedW = c.bed.w), (p.bedH = c.bed.h));
  if (c.sMax) p.sMax = c.sMax;
  return p;
}

/** A device that already points at this address (by IP, by FluidNC hostname or as fluidnc.local) */
export function knownDevice(c: NetCandidate, devices: Device[]): Device | undefined {
  const names = [c.host, c.hostname && `${c.hostname}.local`, c.hostname].filter(Boolean).map((s) => s.toLowerCase());
  return devices.find((d) => d.conn !== 'serial' && d.conn !== 'usb' && d.host && names.includes(d.host.trim().toLowerCase()));
}
