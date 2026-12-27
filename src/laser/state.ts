// Selected device and its listeners, job order overrides, click-to-move, laser panel messages.
import { Device, FIRMWARES, OrderOpts, OrderOverride, StartFrom, effOrderOf, jogToLines, loadDevices, originFlip, posShift, rotaryOn, saveDevices } from '../gcode';
import { type Editor } from '../editor';
import { cutOrderGroupOverride } from '../lbrn';
import { fireLockMessage } from '../fire';
import { loadCutSelectedDefault, loadJobOriginDefault } from '../editor/document';
import { machine } from '../machine';
import { t } from '../i18n';

export const store = loadDevices();
/** Das gewählte Gerät (live gebunden: wechselt mit der Auswahl) */
export let device: Device = store.devices.find((d) => d.id === store.current) ?? store.devices[0];
export const deviceListeners = new Set<() => void>();
export function deviceChanged() {
  if (machine.fire.locked && machine.fire.state !== 'unknown') void machine.fire.stop();
  saveDevices(store);
  deviceListeners.forEach((f) => f());
}
/** Wird bei jedem Geräte- oder Einstellungswechsel aufgerufen; liefert eine Abmeldefunktion */
export const onDeviceChange = (f: () => void) => (deviceListeners.add(f), () => deviceListeners.delete(f));
// Ruida: the link needs the current "Start from" setting (user origin or not)
onDeviceChange(() => machine.syncRuidaStart(device));
// A changed origin corner mirrors the positions the controller reports from now on (#681)
onDeviceChange(() => machine.syncOrigin(device));
/** Job-Overrides der Schnittreihenfolge (V3, #153): null = Geräte-Preset; sitzungsweit pro Job, nicht gespeichert */
export const jobOrder: OrderOverride = { innerFirst: null, travel: null, group: null, cornerStart: null };
/** Effektive Schalter: Override oder Geräte-Preset — eine Stelle für Job, Prüfung (manualOrder) und Anzeige */
export const effOrder = (): OrderOpts => effOrderOf(device, jobOrder);
/** Overrides verwerfen: die nächsten Jobs folgen wieder dem Geräte-Preset */
export const resetJobOrder = () => {
  jobOrder.innerFirst = jobOrder.travel = jobOrder.group = jobOrder.cornerStart = null;
  deviceChanged();
};
/**
 * CutOrder aus einer LightBurn-Datei für diesen Job übernehmen (#153-Nr.3): nur der
 * Gruppen-Schalter ist mappbar (Ebenen laufen ohnehin in Prioritäts-Reihenfolge). Null-if-equal
 * wie die Checkboxen (Preset-gleich → kein Override, kein Reset-Button). Panel-Refresh über
 * deviceChanged; Rückgängig per resetJobOrder („Zurück zum Preset“). Sitzungsweit (V3-Semantik):
 * ein früherer Import überlebt bis zum nächsten Override/Reset.
 */
export function applyImportedCutOrder(co: { byGroup?: number } | undefined) {
  const g = cutOrderGroupOverride(co);
  jobOrder.group = g === null || g === device.optGroup ? null : g;
  deviceChanged();
}
export const fw = () => FIRMWARES[device.fw];
export const sendAll = (lines: string[], opts?: { fireMotion?: boolean }) => {
  for (const l of lines) machine.send(l, false, opts);
};

// Die Klickfahrt teilen sich das Verschieben-Tab und der Toolbar-Knopf (linke Leiste,
// LightBurn-Vorbild): ein Zustand je Editor, die Geschwindigkeit liefert das Verschieben-Tab.
export const posPickSpeed = new WeakMap<Editor, () => number>();
const posPickActive = new WeakSet<Editor>();
export const posPickListeners = new WeakMap<Editor, Set<() => void>>();
function emitPosPick(ed: Editor) {
  posPickListeners.get(ed)?.forEach((f) => f());
  ed.emit('tool');
}
/** Klickfahrt-Ziel anfahren: je nach Zeiger-Modus landet Rotpunkt oder Werkzeug am Ziel. */
export function positionGoTo(ed: Editor, p: { x: number; y: number }) {
  if (!machine.connected) return notify(t('Nicht verbunden.'), true);
  if (machine.running) return notify(t('Während eines Jobs nicht möglich.'), true);
  const bed = ed.doc.bed;
  if (p.x < 0 || p.y < 0 || p.x > bed.w || p.y > bed.h) return notify(t('Die Position liegt außerhalb des Arbeitsbereichs.'), true);
  // Werkstückkoordinaten wie die Laserkopf-Anzeige (y nach oben); mit Drehachse nur X.
  // Ob der Kopf das Ziel erreicht, meldet die Steuerung (der Zeiger reicht ggf. über den Kopf-Fahrweg hinaus).
  const po = posShift(device);
  const tx = p.x - po.x, ty = rotaryOn(device) ? null : bed.h - p.y - po.y;
  const f = posPickSpeed.get(ed)?.() ?? 3000;
  // Explicit jog to the clicked point: allowed while test fire is active (#541), like the jog pad.
  for (const l of jogToLines(device, tx, ty, f)) machine.send(l, false, { fireMotion: true });
}
/** Klickfahrt umschalten (Verschieben-Tab und Toolbar nutzen denselben Zustand) */
export function togglePositionPick(ed: Editor) {
  if (posPickActive.has(ed) && ed.pickHandler) return ed.endPick();
  posPickActive.add(ed);
  ed.startPick(
    (p) => positionGoTo(ed, p),
    () => {
      posPickActive.delete(ed);
      emitPosPick(ed);
    },
    t('Klick auf die Arbeitsfläche fährt den Laser dorthin. Esc beendet.'),
  );
  emitPosPick(ed);
  if (rotaryOn(device)) notify(t('Mit Drehachse fährt der Klick nur in X.'));
}
/** Läuft die Klickfahrt für diesen Editor? (Toolbar- und Button-Zustand) */
export const isPositionPick = (ed: Editor) => posPickActive.has(ed) && !!ed.pickHandler;
/** Startmodus des gewählten Geräts ändern (z. B. Print and Cut braucht absolute Koordinaten) */
export function setStartFrom(v: StartFrom) {
  device.startFrom = v;
  deviceChanged();
}

/** Arbeitsfläche an das Bett des gewählten Geräts anpassen */
export function applyBed(ed: Editor) {
  // Rulers, grid and position fields count from the controller origin (#681)
  const [fx, fy] = originFlip(device);
  if (fx !== ed.displayFlip[0] || fy !== ed.displayFlip[1]) {
    ed.displayFlip = [fx, fy];
    ed.emit('view');
    // The position fields show the selection in the new orientation
    ed.emit('sel');
  }
  if (ed.doc.bed.w === device.bedW && ed.doc.bed.h === device.bedH) return;
  ed.doc.bed.w = device.bedW;
  ed.doc.bed.h = device.bedH;
  ed.emit('doc');
  ed.zoomPage();
}

export function selectDevice(ed: Editor, id: string) {
  if (deviceEditBlocked()) return;
  const d = store.devices.find((x) => x.id === id);
  if (!d || d === device) return;
  if (machine.connected || machine.connecting) {
    notify(t('Zum Wechseln des Geräts erst die Verbindung trennen.'), true);
    deviceChanged();
    return;
  }
  device = d;
  store.current = id;
  applyBed(ed);
  deviceChanged();
}

/** Einstellungen des gewählten Geräts ändern und speichern (Assistent „Laser einrichten“) */
export function patchDevice(ed: Editor, patch: Partial<Device>) {
  if (deviceEditBlocked()) return;
  Object.assign(device, patch);
  applyBed(ed);
  deviceChanged();
}

/**
 * Dateiwerte für Nur-Auswahl/Ursprung aufs Gerät übernehmen (pro Datei gespeichert,
 * Stand aus dem geöffneten Dokument). Fehlt der Wert (alte Datei), bleibt das Gerät.
 */
export function applyDocJobSettings(ed: Editor) {
  if (deviceEditBlocked()) return;
  const d = ed.doc;
  let touched = false;
  if (typeof d.cutSelected === 'boolean' && device.cutSelected !== d.cutSelected) { device.cutSelected = d.cutSelected; touched = true; }
  if (Number.isInteger(d.jobOrigin) && (d.jobOrigin as number) >= 0 && (d.jobOrigin as number) <= 8 && device.jobOrigin !== d.jobOrigin) {
    device.jobOrigin = d.jobOrigin as number; touched = true;
  }
  if (touched) deviceChanged();
}

/** Neue Datei: Gerät auf die Standardwerte aus den Einstellungen setzen (passiert sonst nichts) */
export function applyNewDocDefaults() {
  if (deviceEditBlocked()) return;
  const cut = loadCutSelectedDefault(), origin = loadJobOriginDefault();
  let touched = false;
  if (device.cutSelected !== cut) { device.cutSelected = cut; touched = true; }
  if (origin !== null && device.jobOrigin !== origin) { device.jobOrigin = origin; touched = true; }
  if (touched) deviceChanged();
}

/** Neues Gerät anlegen und auswählen */
export function addDevice(ed: Editor, d: Device) {
  if (deviceEditBlocked()) return;
  store.devices.push(d);
  deviceChanged();
  selectDevice(ed, d.id);
}

/** Kurze Meldung im Laser-Panel (und in der Konsole) */
export let notify: (msg: string, error?: boolean) => void = (m) => machine.log(m);
/** Meldung im Laser-Panel, auch für Aktionen von KI-Agenten */
export const laserNotify = (msg: string, error = false) => notify(msg, error);
/** The laser panel shows messages in its own line from now on */
export const setNotify = (f: (msg: string, error?: boolean) => void) => {
  notify = f;
};


export function deviceEditBlocked(): boolean {
  if (!machine.fire.locked) return false;
  notify(fireLockMessage(), true);
  return true;
}
