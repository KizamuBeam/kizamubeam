// Persisted preferences for the flat-part 3D import dialog (STEP / STL).
// No DOM, so tests and MCP share the same cleaning logic.
import type { Import3dOptions } from './types';

export const IMPORT3D_DEFAULTS: Import3dOptions = {
  layout: 'packed',
  gap: 5,
  autoRotate: true,
  applyView3dThickness: true,
  adaptThickness: false,
  targetThickness: 4,
  clearance: 0,
  referenceMode: 'outer',
};

const pick = <T extends string>(v: unknown, list: readonly T[], def: T): T => (list.includes(v as T) ? (v as T) : def);
const flag = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
const num = (v: unknown, def: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def);

export function cleanImport3dOptions(raw: unknown, detectedThickness?: number | null): Import3dOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = IMPORT3D_DEFAULTS;
  const defTh = typeof detectedThickness === 'number' && detectedThickness >= 0.3 && detectedThickness <= 50 ? detectedThickness : d.targetThickness;
  return {
    layout: pick(r.layout, ['packed', 'nest'] as const, d.layout),
    gap: num(r.gap, d.gap, 0, 100),
    autoRotate: flag(r.autoRotate, d.autoRotate),
    applyView3dThickness: flag(r.applyView3dThickness, d.applyView3dThickness),
    adaptThickness: flag(r.adaptThickness, d.adaptThickness),
    targetThickness: num(r.targetThickness, defTh, 0.3, 50),
    clearance: num(r.clearance, d.clearance, -1, 5),
    referenceMode: pick(r.referenceMode, ['outer', 'center'] as const, d.referenceMode),
  };
}

const KEY = 'kizamubeam.import3d';

const storage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

export function loadImport3dOptions(detectedThickness?: number | null): Import3dOptions {
  let raw: unknown = null;
  try {
    raw = JSON.parse(storage()?.getItem(KEY) ?? 'null');
  } catch {
    raw = null;
  }
  const opts = cleanImport3dOptions(raw, detectedThickness);
  // Thickness adaptation always starts off for a fresh import (pre-filled with detected thickness)
  opts.adaptThickness = false;
  opts.targetThickness =
    typeof detectedThickness === 'number' && detectedThickness >= 0.3 && detectedThickness <= 50
      ? detectedThickness
      : opts.targetThickness;
  return opts;
}

export function saveImport3dOptions(opts: Import3dOptions) {
  const s = storage();
  if (!s) return;
  const keep: Partial<Import3dOptions> = {
    layout: opts.layout,
    gap: opts.gap,
    autoRotate: opts.autoRotate,
    applyView3dThickness: opts.applyView3dThickness,
    clearance: opts.clearance,
    referenceMode: opts.referenceMode,
  };
  try {
    s.setItem(KEY, JSON.stringify(keep));
  } catch {
    /* Speicher nicht verfügbar */
  }
}
