// Devices and firmware: controller profiles, device settings, their storage and rotary settings.
import { type EnergySettings } from '../energy';
import { type Macro, normalizeMacroVars, normalizeMacros } from '../macros';
import { Pt } from '../model';
import { t } from '../i18n';
import { num } from './format';
import { type DirOrder } from './order';

// ---------- Geräte und Firmware ----------

export type StartFrom = 'absolute' | 'user' | 'current';

/** plugin: a controller driven by a driver plugin (#616), which one is Device.driver */
export type Firmware = 'fluidnc' | 'grbl' | 'grblhal' | 'marlin' | 'smoothie' | 'xtool' | 'ruida' | 'plugin';
export type RuidaOrigin = 'top-right' | 'top-left' | 'bottom-left' | 'bottom-right';
export type RuidaMagic = 'auto' | '88' | '11' | '38';
export type RuidaLaser = '1' | '2' | 'both';

/** Was je Steuerung anders ist: Übertragung, Laserbefehle, Maschinenbefehle */
export interface FirmwareInfo {
  label: string;
  /** Übliche Leistungsskala (S-Wert für 100 %) */
  sMax: number;
  /** Zeile für Zeile senden statt Zeichenzählung */
  sync: boolean;
  /** Echtzeitbefehle ? ! ~ 0x18 */
  realtime: boolean;
  /**
   * Positionsabfrage per Befehlszeile, nur im Leerlauf (Marlin: M114, xTool: ?). Set means the controller has no
   * real-time status report: the job ends with its last `ok` and KizamuBeam reports Idle/Run itself.
   */
  poll: string | null;
  /** Laser vorbereiten (vor der ersten Bewegung) */
  laserOn: string[];
  /** Laser für den Rahmen mit fester Leistung einschalten */
  frameOn: string[];
  /** Ende des Jobs */
  footer: string[];
  home: string;
  unlock: string | null;
  /** Relativ verfahren; axis ist der Buchstabe für die Y-Richtung (bei Rotary z. B. A) */
  jog: (x: number, y: number, f: number, axis?: string) => string[];
  setOrigin: string;
  clearOrigin: string | null;
  /** Einstellungen der Maschine lesen: FluidNC-Pfade, GRBL-$$, Ruida-Speicher oder gar nicht */
  read: 'fluidnc' | 'grbl' | 'ruida' | null;
  /** Echtzeit-Overrides für Vorschub, Eilgang und Leistung (0x90 …), Kühlmittel umschalten (0xA0/0xA1) */
  overrides: boolean;
  /** Queued motion only runs after a program end (M2), so every motion sequence must end with it (xTool) */
  runsOnM2?: boolean;
}

export const grblJog = (x: number, y: number, f: number, axis = 'Y') => [`$J=G91 G21${x ? ` X${num(x)}` : ''}${y ? ` ${axis}${num(y)}` : ''} F${Math.round(f)}`];
const relJog = (x: number, y: number, f: number, axis = 'Y') => ['G91', `G0${x ? ` X${num(x)}` : ''}${y ? ` ${axis}${num(y)}` : ''} F${Math.round(f)}`, 'G90'];
/**
 * xTool firmware (D1 family over USB): ignores `$J=` and only runs queued motion after a program end (M2).
 * Sequence documented by OpenBurn (github.com/SJLS27/openburn, MIT), the same one LightBurn uses for jogging.
 */
const xtoolJog = (x: number, y: number, f: number, axis = 'Y') => ['G91', `G1${x ? ` X${num(x)}` : ''}${y ? ` ${axis}${num(y)}` : ''} F${Math.round(f)} S0`, 'G90', 'M2'];
const GRBL_BASE = {
  sync: false, realtime: true, poll: null, laserOn: ['M4 S0'], frameOn: ['M3 S0'], footer: ['M5', 'M2'],
  home: '$H', unlock: '$X', jog: grblJog, setOrigin: 'G10 L20 P1 X0 Y0', clearOrigin: 'G10 L2 P1 X0 Y0', overrides: true,
};

export const FIRMWARES: Record<Firmware, FirmwareInfo> = {
  fluidnc: { ...GRBL_BASE, label: 'FluidNC', sMax: 1000, read: 'fluidnc' },
  grbl: { ...GRBL_BASE, label: 'GRBL 1.1', sMax: 1000, read: 'grbl' },
  grblhal: { ...GRBL_BASE, label: 'grblHAL', sMax: 1000, read: 'grbl' },
  marlin: {
    label: 'Marlin (Laser)', sMax: 255, sync: true, realtime: false, poll: 'M114',
    // Inline-Modus: S an jedem G1 setzt die Leistung, G0 fährt aus
    laserOn: ['M3 I S0'], frameOn: ['M3 I S0'], footer: ['M5', 'M400'],
    home: 'G28 X Y', unlock: null, jog: relJog, setOrigin: 'G92 X0 Y0', clearOrigin: null, read: null, overrides: false,
  },
  smoothie: {
    label: 'Smoothieware', sMax: 1, sync: true, realtime: true, poll: null,
    // Smoothieware feuert nur bei G1, S ist der Anteil 0 … 1
    laserOn: [], frameOn: [], footer: [],
    home: '$H', unlock: '$X', jog: relJog, setOrigin: 'G10 L20 P1 X0 Y0', clearOrigin: 'G10 L2 P1 X0 Y0', read: null, overrides: false,
  },
  // xTool D1 family over USB: GRBL dialect, but the real-time `?` corrupts the next line and its status reply
  // `<MPos:…>` has no state word and an extra `ok`, so the status is polled as a line while idle only.
  // Pause/stop keep the GRBL real-time bytes (! ~ 0x18); overrides and $$ are not known to work.
  xtool: { ...GRBL_BASE, label: 'xTool (USB)', sMax: 1000, poll: '?', jog: xtoolJog, read: null, overrides: false, runsOnM2: true },
  ruida: {
    ...GRBL_BASE,
    label: 'Ruida (DSP / CO2)',
    sMax: 100,
    sync: true,
    laserOn: [],
    frameOn: [],
    footer: [],
    unlock: null,
    setOrigin: 'G92 X0 Y0',
    clearOrigin: 'G92.1',
    read: 'ruida',
    overrides: false,
  },
  // Driver plugin (#616): the plugin turns these GRBL-style lines (jog, G0 moves, $H) and the job's moves into
  // the controller's bytes; anything that would fire outside a job is refused by the machine thread
  plugin: {
    ...GRBL_BASE,
    label: 'Treiber-Plugin',
    sMax: 100,
    sync: true,
    laserOn: [],
    frameOn: [],
    footer: [],
    unlock: null,
    setOrigin: 'G92 X0 Y0',
    clearOrigin: null,
    read: null,
    overrides: false,
  },
};

/** Name of a firmware for the user; the driver plugin entry is translated (the others are product names) */
export const fwLabel = (fw: Firmware): string => (fw === 'plugin' ? t('Treiber-Plugin') : FIRMWARES[fw].label);

/** Controllers that take no G-code from the user: no macros, no own G-code in the job graph, no scripts */
export const noGcode = (fw: Firmware): boolean => fw === 'ruida' || fw === 'plugin';

/** Controller sends real-time status reports on `?` (GRBL family, Smoothieware); otherwise it is polled as a line */
export const liveStatus = (fw: FirmwareInfo): boolean => fw.realtime && !fw.poll;

/** Achse, auf der die Drehung ausgegeben wird: Y = Rotary steckt am Y-Anschluss, sonst eine eigene Achse */
export type RotaryAxis = 'Y' | 'Z' | 'A' | 'B' | 'C';

/** Kind of laser source; decides which material settings fit */
export type LaserType = 'diode' | 'ir' | 'co2' | 'fiber';
export const LASER_TYPES: LaserType[] = ['diode', 'ir', 'co2', 'fiber'];

/** The laser module in a device: kind, optical output power in W and wavelength in nm (each optional) */
export interface LaserModule {
  type?: LaserType;
  power?: number;
  wavelength?: number;
}

/** Drehachse (Rotary): Die Y-Richtung des Entwurfs wird zur Umfangsrichtung des Objekts */
export interface Rotary {
  enabled: boolean;
  /** Walzen (Objekt liegt auf zwei Rollen) oder Futter (Objekt ist eingespannt) */
  kind: 'roller' | 'chuck';
  axis: RotaryAxis;
  /** Achsweg für eine volle Umdrehung der Walze bzw. des Futters, in den Einheiten der Steuerung (mm, bei A/B/C meist Grad) */
  perRev: number;
  /** Durchmesser der angetriebenen Walze in mm (nur Walzen) */
  rollerDiam: number;
  /** Durchmesser des Objekts in mm (Futter: bestimmt den Maßstab; Walzen: nur für den Umfang-Hinweis und die Testdrehung) */
  objectDiam: number;
  /** Drehrichtung umkehren */
  mirror: boolean;
  /** Konisches Objekt (Becher): der Durchmesser ändert sich entlang X linear von taperLeft zu taperRight */
  taper: boolean;
  /** Objektdurchmesser in mm am linken bzw. rechten Rand des Jobs (kleinstes bzw. größtes X) */
  taperLeft: number;
  taperRight: number;
}

export const DEFAULT_ROTARY: Rotary = { enabled: false, kind: 'roller', axis: 'Y', perRev: 360, rollerDiam: 25, objectDiam: 80, mirror: false, taper: false, taperLeft: 80, taperRight: 70 };

export interface Device {
  energy?: EnergySettings;
  id: string;
  name: string;
  fw: Firmware;
  /** Arbeitsbereich in mm */
  bedW: number;
  bedH: number;
  /**
   * Verbindung: USB-Seriell oder Netzwerk (Telnet, z. B. FluidNC Port 23, oder WebSocket, FluidNC Port 81),
   * or 'remote': another KizamuBeam on the network (host) runs the laser (see remote.ts),
   * or 'usb': USB bulk endpoints of a driver plugin with the transport `usb` (#616, e.g. galvo boards)
   */
  conn: 'serial' | 'tcp' | 'ws' | 'remote' | 'usb';
  port: string;
  baud: number;
  host: string;
  tcpPort: number;
  wsPort: number;
  /** Port der Weboberfläche (FluidNC: Dateien hochladen, Suche im Netzwerk) */
  httpPort: number;
  /** Remote KizamuBeam: port of the host and fingerprint of its certificate from pairing (empty = not paired) */
  remotePort: number;
  remoteFp: string;
  /** Empfangspuffer der Steuerung in Bytes für die Zeichenzählung (GRBL 128 → 127; FluidNC hat mehr) */
  rxBuffer: number;
  /** Job vom Rechner senden oder bei FluidNC erst auf SD-Karte/Flash hochladen und dort starten */
  runFrom: 'stream' | 'sd' | 'localfs';
  /** Digitale Ausgänge (M64/M65 P…), die während eines Jobs eingeschaltet sind, z. B. Absaugung */
  jobOutputs: number[];
  /** S-Wert für 100 % Leistung (FluidNC/GRBL meist 1000, Marlin 255, Smoothieware 1) */
  sMax: number;
  /** Eilgang in mm/min (für Zeitschätzung und Leerwege) */
  rapid: number;
  /** Beschleunigung in mm/s² (Zeitschätzung) */
  accel: number;
  /** Junction Deviation in mm (Zeitschätzung, GRBL-Standard 0,01) */
  junction: number;
  startFrom: StartFrom;
  /** Job-Ursprung 0 … 8: Zeilen von oben nach unten, je links → rechts */
  jobOrigin: number;
  cutSelected: boolean;
  /** Schnittreihenfolge je Schritt (Issue #222): innere Formen zuerst (Containment-Gatter) … */
  optInnerFirst: boolean;
  /** … kurze Leerwege (Nearest-Neighbor + Startknoten-Wahl, Alternative für manuelle Reihenfolge #153) … */
  optTravel: boolean;
  /** … Formen einer Gruppe zusammenhängend schneiden (Tie-Break unter gleichrangigen Formen) */
  optGroup: boolean;
  /** Geschlossene Konturen an der schärfsten Ecke beginnen: der Einstich liegt unauffällig in der Ecke (Issue #153, Ecke-Start) */
  optCornerStart: boolean;
  /** Unabhängige Richtungs-Rangfolge der Schnittreihenfolge (Bed-Space, Y-up); 'none' = aus */
  optDirOrder: DirOrder;
  /** Geschlossene Konturen am nächsten Knoten beginnen (nur Startwahl, keine Umsortierung) */
  optBestStart: boolean;
  /** Offene Konturen am näheren Ende beginnen (nur Richtungswahl, keine Umsortierung) */
  optBestDirection: boolean;
  /** Richtungswechsel reduzieren: Anfahrt im Kurskegel bevorzugen (nur mit kurzen Leerwegen) */
  optLessTurns: boolean;
  /** Nach dem Job zum Startpunkt zurückfahren */
  returnHome: boolean;
  /**
   * Verhalten am Jobende (LightBurn-Parität #12): 'start' = wie bisher returnHome
   * (zum Startpunkt zurück, bzw. nichts wenn returnHome aus); 'origin' = immer zum
   * Maschinennullpunkt (0,0); 'stay' = stehen bleiben; 'custom' = zu finishX/finishY.
   * Nur Absolut- und Benutzerursprung-Modus; sonst 'start'.
   */
  finishMode?: 'start' | 'origin' | 'stay' | 'custom';
  /** Ziel X/Y in mm für finishMode 'custom' */
  finishX?: number;
  finishY?: number;
  /** Leerfahrt über leere Bildbereiche in mm/min; 0/unset = Eilgang wie bisher (#07) */
  whitespaceSpeed?: number;
  homeOnConnect: boolean;
  /** Hat die Maschine Endschalter? Angabe aus dem Assistenten „Laser einrichten“; ohne gibt es dort keine Referenzfahrt */
  limitSwitches: 'yes' | 'no' | 'unknown';
  /** Rahmen mit eingeschaltetem Laser (niedrige Leistung) */
  frameLaser: boolean;
  framePower: number;
  frameSpeed: number;
  /** Continuous frame (#503): Frame and Contour repeat until they are clicked again or stopped */
  frameRepeat: boolean;
  /** Continuous frame ends by itself after this many minutes (0 = no limit) */
  frameRepeatMinutes: number;
  /** Nach dem Rahmen zurück zur Position vor dem Rahmen fahren (Standard); aus = der Kopf bleibt an der ersten Ecke stehen */
  frameReturn: boolean;
  /** Testfeuer im Bewegen-Fenster: erst aktivieren, dann nie über die eingestellte Leistung/dauer */
  fireEnabled: boolean;
  /** Maximale Laserleistung für das Testfeuer in % (0 … 100) */
  fireMaxPower: number;
  /** Maximale Software-Laufzeit für das Testfeuer in Sekunden (größer 0 … 600); 0 ist ungültig */
  fireMaxSeconds: number;
  /** Safety override (#541): after a successful software stop, skip the "laser is off" acknowledgement */
  fireSkipOffConfirm: boolean;
  /** Befehl für Air Assist an (aus immer mit M9): M8 = Flood, M7 = Mist */
  airCmd: 'M8' | 'M7';
  /** Eigene G-Code-Zeilen vor dem Job (nach Einheiten und Laser-Modus) und nach dem Job (nach Laser aus) */
  startScript: string;
  endScript: string;
  /** Grenzen für Jobs, die ein KI-Agent anfordert: höchste Leistung in %, kleinste Geschwindigkeit in mm/min (0 = keine) */
  agentMaxPower: number;
  agentMinSpeed: number;
  rotary: Rotary;
  /** Motorische Z-Achse (Fokus) vorhanden: Layer dürfen den Fokus versetzen (Z-Versatz, tiefer je Durchgang) */
  zAxis: boolean;
  /** Z+ fährt Richtung Material (z. B. Tisch hebt sich); Standard: Z+ fährt den Kopf nach oben */
  zFlip: boolean;
  /** Z-Jog im Bewegen-Fenster nur nach Referenzfahrt (pro Verbindung einmal); false = lax, nur bekannte Position nötig */
  zJogStrict: boolean;
  /**
   * Materialhöhe in mm (RUN-26-14): Bezug für Z-Bewegungen — Endschalter löst bei Kopf-auf-Material-plus-Höhe
   * aus, crash bei Überschreitung. 0 = kein Materialvertrag (heutiges Verhalten, keine Prüfung).
   */
  zMaterial?: number;
  /**
   * DTR-Signal an der seriellen Schnittstelle beim Verbinden setzen (RUN-26-11, Default aus).
   * undefined = Verhalten der nativen Schicht unverändert (heute).
   */
  dtr?: boolean;
  /**
   * Startsperre (RUN-26-09, LightBurn-Parität): Start/Frame blockieren, bis der Nutzer sie löst.
   * Default aus (heutiges Verhalten, kein Block).
   */
  startLocked?: boolean;
  /**
   * Basis-Dateiname für Uploads auf den Controller (RUN-26-08). Hinterlegtes Inkrement hängt eine
   * Zahl an (kizamubeam_001.gcode …); ohne Inkrement wird überschrieben (heutiges Verhalten).
   */
  uploadName?: string;
  uploadIncrement?: boolean;
  /** Laufender Zähler für uploadIncrement (pro Gerät, wird bei jedem Upload erhöht) */
  uploadCounter?: number;
  /**
   * Rotpunkt-Zeiger (Issue #213): Lage des Strahls gegenüber dem Zeigerpunkt in mm, aus der Kalibrierung
   * (Position Strahl auf Kreuz minus Position Zeiger auf Kreuz, also A−B wie in LightBurn). Nur wenn
   * enabled: Positionieren und die Startreferenz (Aktuell/Benutzer) verschieben sich um diesen Versatz,
   * Geometrie, Schnitt und G-Code-Export bleiben Werkzeuglaser.
   */
  pointerOffset: { x: number; y: number; enabled: boolean };
  /**
   * Framing-Vorschau im Laser-Panel: 'pointer' (Default) fährt den Kopf so, dass der Rotpunkt den
   * Jobbereich abfährt (kompensiert, zeigt den echten Laserbereich); 'tool' fährt den Werkzeuglaser
   * (LightBurn-Verhalten, zugleich Kollisionsprüfung Kopf gegen Material/Spannpratzen).
   */
  frameView: 'pointer' | 'tool';
  /** Laser module (from the preset or entered by hand); informational, not used for G-code */
  laser?: LaserModule;
  /** Custom macro buttons (#506), shown in the Move tab and the console */
  macros?: Macro[];
  /** Values for macro placeholders such as {probeMax} */
  macroVars?: Record<string, number>;
  /** Ruida UDP-Datenport auf dem Laser (Standard 50200, manche Steuerungen 40200) */
  ruidaPort?: number;
  /** Ruida UDP-Tastenport auf dem Laser (Standard 50207) */
  ruidaJogPort?: number;
  /** Ruida-Verschlüsselungsbyte (auto, 0x88, 0x11, 0x38) */
  ruidaMagic?: RuidaMagic;
  /** Ruida-Maschinennullpunkt-Ecke (Standard hinten rechts) */
  ruidaOrigin?: RuidaOrigin;
  /**
   * Corner of the work area where a G-code controller has its machine zero (#681); absent = front left.
   * Inside the app coordinates always start front left with Y pointing back: they are mirrored only where they
   * go to the controller or come back from it (originFlip). Ruida uses ruidaOrigin, driver plugins get the app's coordinates.
   */
  origin?: RuidaOrigin;
  /** Aktive Laserröhre bei Ruida (1, 2 oder beide) */
  ruidaLaser?: RuidaLaser;
  /** Driver plugin (#616) of a device with fw 'plugin': its plugin id */
  driver?: string;
  /**
   * The user unlocked the laser for a driver plugin that isn't from the signed catalogue (after a warning).
   * Never taken from packs or device files: only the device dialog sets it.
   */
  driverLaser?: boolean;
  /** Values of the driver's device settings (manifest driver.settings), by key */
  driverSettings?: Record<string, number | string | boolean>;
  /**
   * USB device of a driver plugin with conn 'usb': `vvvv:pppp` or `vvvv:pppp:serial` (hex ids);
   * empty = the first connected device the driver supports
   */
  usbDevice?: string;
  /**
   * Scan-Versatz: jede Füll- und Bildzeile wird in ihrer Fahrtrichtung um einen Versatz (mm) verschoben,
   * gegen doppelte Kanten beim bidirektionalen Scannen. Tabelle Geschwindigkeit → Versatz, siehe scanOffsetAt.
   * Fehlt oder aus = keine Verschiebung.
   */
  scanOffset?: ScanOffset;
}

export interface ScanOffset {
  enabled: boolean;
  /** speed in mm/min wie alle Geschwindigkeiten des Geräts, offset in mm */
  rows: { speed: number; offset: number }[];
}

/** Grenzen der Scan-Versatz-Tabelle, gleich für Gerätepakete, Gerätedialog und LightBurn-Import (#637) */
export const SCAN_OFFSET_MAX = 20;
export const SCAN_OFFSET_MAX_ROWS = 50;

/**
 * Versatz in mm für eine Scangeschwindigkeit (mm/min): linear zwischen den Tabellenzeilen, außerhalb
 * linear über die zwei nächsten Zeilen fortgesetzt, das Ergebnis auf ±SCAN_OFFSET_MAX begrenzt (#637: eine
 * steile Tabelle und eine hohe Geschwindigkeit ergäben sonst beliebig große Versätze). Eine Zeile = konstant.
 * Aus oder leer = 0.
 */
export function scanOffsetAt(so: ScanOffset | undefined, speed: number): number {
  if (!so?.enabled || !Array.isArray(so.rows) || !Number.isFinite(speed)) return 0;
  const r = so.rows
    .filter((q) => Number.isFinite(q.speed) && q.speed > 0 && Number.isFinite(q.offset))
    .sort((p, q) => p.speed - q.speed)
    .filter((q, i, a) => i === 0 || q.speed !== a[i - 1].speed);
  const lim = (v: number) => Math.max(-SCAN_OFFSET_MAX, Math.min(SCAN_OFFSET_MAX, v));
  if (r.length < 2) return lim(r[0]?.offset ?? 0);
  let i = 1;
  while (i < r.length - 1 && r[i].speed < speed) i++;
  const a = r[i - 1],
    b = r[i];
  return lim(a.offset + ((b.offset - a.offset) * (speed - a.speed)) / (b.speed - a.speed));
}

export const DEFAULT_DEVICE: Device = {
  id: 'standard',
  name: 'Swiitol E6 Pro',
  fw: 'fluidnc',
  bedW: 400,
  bedH: 400,
  conn: 'serial',
  port: '',
  baud: 115200,
  host: 'fluidnc.local',
  tcpPort: 23,
  wsPort: 81,
  httpPort: 80,
  remotePort: 47900,
  remoteFp: '',
  rxBuffer: 127,
  runFrom: 'stream',
  jobOutputs: [],
  sMax: 1000,
  rapid: 6000,
  accel: 1500,
  junction: 0.01,
  startFrom: 'absolute',
  jobOrigin: 6,
  cutSelected: false,
  optInnerFirst: true,
  optTravel: true,
  optGroup: false,
  optCornerStart: false,
  optDirOrder: 'none',
  optBestStart: false,
  optBestDirection: false,
  optLessTurns: false,
  returnHome: true,
  homeOnConnect: false,
  limitSwitches: 'unknown',
  frameLaser: false,
  framePower: 1,
  frameSpeed: 3000,
  frameRepeat: false,
  frameRepeatMinutes: 5,
  frameReturn: true,
  fireEnabled: false,
  fireMaxPower: 1,
  fireMaxSeconds: 5,
  fireSkipOffConfirm: false,
  airCmd: 'M8',
  startScript: '',
  endScript: '',
  agentMaxPower: 100,
  agentMinSpeed: 0,
  rotary: DEFAULT_ROTARY,
  zAxis: false,
  zJogStrict: true,
  zFlip: false,
  pointerOffset: { x: 0, y: 0, enabled: false },
  frameView: 'pointer',
  ruidaPort: 50200,
  ruidaJogPort: 50207,
  ruidaMagic: 'auto',
  ruidaOrigin: 'top-right',
  ruidaLaser: '1',
};

/** Built-in presets for new devices live in presets/devices (one JSON file per device), see packs.ts presetList */
export function newDevice(preset: Partial<Device> & { fw: Firmware }): Device {
  const fw = FIRMWARES[preset.fw];
  return {
    ...DEFAULT_DEVICE,
    host: preset.fw === 'fluidnc' ? 'fluidnc.local' : '',
    sMax: fw.sMax,
    ...preset,
    rotary: { ...DEFAULT_ROTARY, ...preset.rotary },
    pointerOffset: { ...DEFAULT_DEVICE.pointerOffset, ...preset.pointerOffset },
    ...(preset.laser ? { laser: { ...preset.laser } } : {}),
    id: `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
  };
}

export interface DeviceStore {
  devices: Device[];
  current: string;
}

const STORE_KEY = 'kizamubeam.devices';
const OLD_KEY = 'kizamubeam.device';

export function loadDevices(): DeviceStore {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const st = JSON.parse(raw) as DeviceStore;
      st.devices = st.devices.map((d) => {
        // Einmalige Migration vom alten Einzelschalter (Issue #222): aus = beide Schritte aus
        const legacy = (d as { optimize?: boolean }).optimize;
        const migrated = { ...DEFAULT_DEVICE, ...d, rotary: { ...DEFAULT_ROTARY, ...d.rotary }, pointerOffset: { ...DEFAULT_DEVICE.pointerOffset, ...d.pointerOffset } };
        if (legacy === false) {
          migrated.optInnerFirst = false;
          migrated.optTravel = false;
        }
        delete (migrated as { optimize?: boolean }).optimize;
        if (migrated.macros !== undefined) migrated.macros = normalizeMacros(migrated.macros);
        if (migrated.macroVars !== undefined) migrated.macroVars = normalizeMacroVars(migrated.macroVars);
        return migrated;
      });
      if (st.devices.length) {
        if (!st.devices.some((d) => d.id === st.current)) st.current = st.devices[0].id;
        return st;
      }
    }
    // Früher gab es nur ein Gerät
    const old = localStorage.getItem(OLD_KEY);
    if (old) {
      const single = JSON.parse(old) as Partial<Device> & { optimize?: boolean };
      const legacyOff = single.optimize === false;
      delete single.optimize;
      return { devices: [{ ...DEFAULT_DEVICE, ...single, id: 'standard', rotary: { ...DEFAULT_ROTARY }, pointerOffset: { ...DEFAULT_DEVICE.pointerOffset }, optInnerFirst: legacyOff ? false : (single.optInnerFirst ?? true), optTravel: legacyOff ? false : (single.optTravel ?? true) }], current: 'standard' };
    }
  } catch {
    /* Standardwerte */
  }
  return { devices: [{ ...DEFAULT_DEVICE, rotary: { ...DEFAULT_ROTARY } }], current: DEFAULT_DEVICE.id };
}

export function saveDevices(st: DeviceStore) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(st));
  } catch {
    /* nicht speicherbar, z. B. privates Fenster */
  }
}

// ---------- Drehachse ----------

/** Weg auf der Objektoberfläche für eine volle Umdrehung der Walze bzw. des Futters (mm) */
export const rotaryCirc = (r: Rotary) => Math.PI * (r.kind === 'chuck' ? r.objectDiam : r.rollerDiam);

/** Ist die Drehachse eingeschaltet und vollständig eingestellt? */
export const rotaryOn = (d: Device) => !!d.rotary?.enabled && d.rotary.perRev > 0 && rotaryCirc(d.rotary) > 0;

/**
 * Zeigerversatz für die Positionierung (Issue #213): wohin sich die Startreferenz verschiebt, wenn der
 * Rotpunkt das Ziel markiert. Konvention wie LightBurn (Offset = A−B): Der Zeigerpunkt liegt um den Offset
 * versetzt zum Kopf, also steht der Kopf beim Zielen um −Offset und fährt beim Start um +Offset zurück,
 * sodass der Strahl trifft. Mit Drehachse wirkt nur X (Y ist dann Umfangsrichtung, physikalisch ohne Zeiger).
 */
export function pointerShift(d: Device): Pt {
  const o = d.pointerOffset;
  if (!o?.enabled) return { x: 0, y: 0 };
  const x = Number.isFinite(o.x) ? o.x : 0;
  const y = rotaryOn(d) || !Number.isFinite(o.y) ? 0 : (o.y as number);
  return { x, y };
}

/**
 * Which axes a G-code controller counts the other way round than the app (#681): [x, y].
 * The app works with the origin front left and Y pointing back; a controller with its zero in another corner
 * (origin) gets every coordinate mirrored on the work area. Ruida (ruidaOrigin) and driver plugins handle this
 * themselves. With a rotary, Y is the turn of the object: its direction is the rotary's own setting.
 */
export function originFlip(d: Device): [boolean, boolean] {
  if (d.fw === 'ruida' || d.fw === 'plugin') return [false, false];
  const o = d.origin ?? 'bottom-left';
  return [o.endsWith('right'), o.startsWith('top') && !rotaryOn(d)];
}

/** App position → controller position, or back (mirroring is its own inverse) */
export function toMachine(d: Device, p: Pt): Pt {
  const [fx, fy] = originFlip(d);
  return { x: fx ? d.bedW - p.x : p.x, y: fy ? d.bedH - p.y : p.y };
}

/** Name of a work-area corner as the device settings show it */
export function originLabel(o: RuidaOrigin): string {
  return o === 'top-left' ? t('Hinten links') : o === 'top-right' ? t('Hinten rechts') : o === 'bottom-right' ? t('Vorne rechts') : t('Vorne links');
}

/** The controller's zero (X0 Y0) in app coordinates: the corner set as origin */
export const machineZero = (d: Device): Pt => toMachine(d, { x: 0, y: 0 });

/**
 * Wirksamer Versatz fürs Positionieren (#213, Follow-up): In Stellung 'tool' fährt der Kopf
 * direkt ans Ziel. Sonst markiert der Rotpunkt das Ziel und der Kopf steht um −Offset.
 */
export function posShift(d: Device): Pt {
  return d.frameView === 'tool' ? { x: 0, y: 0 } : pointerShift(d);
}

/** Achsweg je mm auf der Objektoberfläche, negativ bei umgekehrter Drehrichtung */
export const rotaryScale = (r: Rotary) => (r.perRev / rotaryCirc(r)) * (r.mirror ? -1 : 1);

/** Buchstabe, unter dem die Y-Richtung des Entwurfs ausgegeben wird */
export const outAxis = (d: Device): RotaryAxis => (rotaryOn(d) ? d.rotary.axis : 'Y');

/** Drehachse als eigene Achse (nicht am Y-Anschluss): sie wird zu Beginn mit G92 auf 0 gesetzt */
export const separateAxis = (d: Device) => rotaryOn(d) && d.rotary.axis !== 'Y';

/** Konischer Ausgleich eingeschaltet und beide Durchmesser gültig? */
export const taperOn = (r: Rotary) => !!r.taper && r.taperLeft > 0 && r.taperRight > 0;

/** Kleinster Objektdurchmesser im Job: bei konischen Objekten der dünnere Rand */
export const minObjectDiam = (r: Rotary) => (taperOn(r) ? Math.min(r.taperLeft, r.taperRight) : r.objectDiam);
