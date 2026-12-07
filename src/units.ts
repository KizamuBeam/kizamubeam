// Display unit for lengths (mm or inch). Documents, settings and the machine always work in mm;
// only what the user sees and types in the numeric toolbar, rulers, status bar and canvas labels follows this choice.

export type DisplayUnit = 'mm' | 'in';
export type DisplaySpeedUnit = 'mm/min' | 'mm/s';

const KEY = 'kizamubeam.displayUnit';
const SPEED_KEY = 'kizamubeam.displaySpeedUnit';
const MM: Record<DisplayUnit, number> = { mm: 1, in: 25.4 };

function load(): DisplayUnit {
  try {
    return globalThis.localStorage?.getItem(KEY) === 'in' ? 'in' : 'mm';
  } catch {
    return 'mm';
  }
}

let unit: DisplayUnit = load();
function loadSpeedUnit(): DisplaySpeedUnit {
  try {
    return globalThis.localStorage?.getItem(SPEED_KEY) === 'mm/s' ? 'mm/s' : 'mm/min';
  } catch {
    return 'mm/min';
  }
}
let speedUnit: DisplaySpeedUnit = loadSpeedUnit();
const listeners = new Set<(u: DisplayUnit) => void>();
const speedListeners = new Set<(u: DisplaySpeedUnit) => void>();

export const displayUnit = (): DisplayUnit => unit;
export const displaySpeedUnit = (): DisplaySpeedUnit => speedUnit;

/** Switch the displayed feed-rate unit; speeds remain stored in mm/min. */
export function setDisplaySpeedUnit(u: DisplaySpeedUnit) {
  if (u !== 'mm/min' && u !== 'mm/s') return;
  if (u === speedUnit) return;
  speedUnit = u;
  try {
    globalThis.localStorage?.setItem(SPEED_KEY, u);
  } catch {
    /* storage unavailable: keep for this session */
  }
  speedListeners.forEach((f) => f(u));
}

export function onDisplaySpeedUnit(f: (u: DisplaySpeedUnit) => void) {
  speedListeners.add(f);
  return () => void speedListeners.delete(f);
}

export const speedFromDisplay = (v: number, u: DisplaySpeedUnit = speedUnit) => u === 'mm/s' ? v * 60 : v;
/** Display feed rate as a rounded whole number in the selected unit. */
export const speedToDisplay = (v: number, u: DisplaySpeedUnit = speedUnit) => {
  const shown = Math.round(u === 'mm/s' ? v / 60 : v);
  return u === 'mm/s' && v > 0 ? Math.max(1, shown) : shown;
};
export const speedUnitLabel = (u: DisplaySpeedUnit = speedUnit) => u;

/** Keep user-entered feed rates within the range accepted by layer and machine settings. */
export function clampSpeed(mmPerMin: number, unit: DisplaySpeedUnit = speedUnit): number | null {
  if (!Number.isFinite(mmPerMin)) return null;
  return Math.max(speedFromDisplay(1, unit), Math.min(100000, mmPerMin));
}

/** Switch the display unit, remember it and tell every listener */
export function setDisplayUnit(u: DisplayUnit) {
  if (u !== 'mm' && u !== 'in') return;
  if (u === unit) return;
  unit = u;
  try {
    globalThis.localStorage?.setItem(KEY, u);
  } catch {
    /* storage unavailable: keep for this session */
  }
  listeners.forEach((f) => f(u));
}

/** Listen for unit changes; returns a function that stops listening */
export function onDisplayUnit(f: (u: DisplayUnit) => void) {
  listeners.add(f);
  return () => void listeners.delete(f);
}

/** Millimetres per display unit (1 or 25.4) */
export const unitMm = (u: DisplayUnit = unit) => MM[u];
/** Short label of the display unit: "mm" or "in" */
export const unitLabel = (u: DisplayUnit = unit) => u;
/** Millimetres → display unit */
export const toUnit = (mm: number, u: DisplayUnit = unit) => mm / MM[u];
/** Display unit → millimetres */
export const fromUnit = (v: number, u: DisplayUnit = unit) => v * MM[u];
/** Decimal places shown for a length in the display unit */
export const unitDigits = (u: DisplayUnit = unit) => (u === 'in' ? 3 : 2);

/**
 * Length in mm as text in the display unit, with a dot as decimal separator (input fields).
 * Millimetres keep the former format (2 places, 1 place from 1000 on); inches get 3 places.
 */
export function fmtLen(mm: number, u: DisplayUnit = unit): string {
  const v = toUnit(mm, u);
  if (u === 'mm') return (Math.round(v * 1000) / 1000).toFixed(Math.abs(v) >= 1000 ? 1 : 2);
  return (Math.round(v * 10000) / 10000).toFixed(Math.abs(v) >= 1000 ? 2 : 3);
}

/** Length with unit for labels and hints, e.g. "12.50 mm" or "0.492 in" (dot decimal; callers localise with dec()) */
export const fmtLenUnit = (mm: number, u: DisplayUnit = unit) => `${fmtLen(mm, u)} ${unitLabel(u)}`;

/** Replace "(mm)" / " mm" placeholders in a field title by the display unit */
export const withUnit = (title: string, u: DisplayUnit = unit) => (u === 'mm' ? title : title.replace(/\bmm\b/g, unitLabel(u)));
