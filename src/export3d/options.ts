// Options of the 3D export dialog (STEP / STL): defaults, cleaning, persistence and unit helpers.
// No DOM, so the MCP server, dialog and Node tests share it.

export type Export3dFormat = 'step' | 'stl';
export type Export3dScope = 'assembly' | 'selection' | 'page';
export type Export3dLayout = 'assembled' | 'flat';
export type Export3dUnit = 'mm' | 'cm' | 'inch';
export type Export3dFileMode = 'single' | 'perPartFolder' | 'perPartZip';
export type StlFormat = 'binary' | 'ascii';
export type StepSchema = 'AP214' | 'AP242';

export interface Export3dOptions {
  /** Output format: STEP solid model or STL triangle mesh */
  format: Export3dFormat;
  /** Which objects to export: assembly, selection, or whole current page */
  scope: Export3dScope;
  /** Specific assembly ID when scope === 'assembly' (empty string = auto/all) */
  assemblyId: string;
  /** Keep 3D assembled poses or lay all parts flat next to each other on Z = 0 */
  layout: Export3dLayout;
  /** Length unit of the exported file */
  unit: Export3dUnit;
  /** Single combined file, or one file per part (folder in desktop app, or ZIP archive) */
  fileMode: Export3dFileMode;
  /** STL encoding (binary is compact and standard; ASCII preserves per-solid names) */
  stlFormat: StlFormat;
  /** STEP application protocol */
  stepSchema: StepSchema;
  /** Include material/layer colors in STEP XCAF output */
  includeColors: boolean;
  /** Include stock plates (closed cut contours on non-output layers) */
  includeStock: boolean;
  /** Fallback material thickness (mm) for loose/mated parts without generator thickness */
  fallbackThickness: number;
  /** Apply manual moves/rotations/hidden parts/explode from the open 3D view */
  useViewArrangement: boolean;
  /** Shift exported model so XY is centered around (0, 0) and bottom rests on Z = 0 */
  centerOrigin: boolean;
}

export const EXPORT3D_DEFAULTS: Export3dOptions = {
  format: 'step',
  scope: 'assembly',
  assemblyId: '',
  layout: 'assembled',
  unit: 'mm',
  fileMode: 'single',
  stlFormat: 'binary',
  stepSchema: 'AP214',
  includeColors: true,
  includeStock: false,
  fallbackThickness: 3,
  useViewArrangement: false,
  centerOrigin: true,
};

/** Scale factor to convert internal millimetres to the chosen export unit */
export function unitScale(unit: Export3dUnit): number {
  if (unit === 'cm') return 0.1;
  if (unit === 'inch') return 1 / 25.4;
  return 1;
}

/** Short unit symbol for headers and labels */
export function unitSymbol(unit: Export3dUnit): string {
  return unit === 'inch' ? 'in' : unit;
}

const pick = <T extends string>(v: unknown, list: readonly T[], def: T): T => (list.includes(v as T) ? (v as T) : def);
const flag = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
const num = (v: unknown, def: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def);

/** Clean options from localStorage or MCP arguments; invalid fields fall back to defaults */
export function cleanExport3dOptions(raw: unknown, fallbackTh = EXPORT3D_DEFAULTS.fallbackThickness): Export3dOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = EXPORT3D_DEFAULTS;
  const defTh = num(fallbackTh, d.fallbackThickness, 0.3, 50);
  return {
    format: pick(r.format, ['step', 'stl'] as const, d.format),
    scope: pick(r.scope, ['assembly', 'selection', 'page'] as const, d.scope),
    assemblyId: typeof r.assemblyId === 'string' ? r.assemblyId.slice(0, 200) : d.assemblyId,
    layout: pick(r.layout, ['assembled', 'flat'] as const, d.layout),
    unit: pick(r.unit, ['mm', 'cm', 'inch'] as const, d.unit),
    fileMode: pick(r.fileMode, ['single', 'perPartFolder', 'perPartZip'] as const, d.fileMode),
    stlFormat: pick(r.stlFormat, ['binary', 'ascii'] as const, d.stlFormat),
    stepSchema: pick(r.stepSchema, ['AP214', 'AP242'] as const, d.stepSchema),
    includeColors: flag(r.includeColors, d.includeColors),
    includeStock: flag(r.includeStock, d.includeStock),
    fallbackThickness: num(r.fallbackThickness, defTh, 0.3, 50),
    useViewArrangement: flag(r.useViewArrangement, d.useViewArrangement),
    centerOrigin: flag(r.centerOrigin, d.centerOrigin),
  };
}

const KEY = 'kizamubeam.export3d';

const storage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

export function loadExport3dOptions(fallbackTh = EXPORT3D_DEFAULTS.fallbackThickness): Export3dOptions {
  let raw: unknown = null;
  try {
    raw = JSON.parse(storage()?.getItem(KEY) ?? 'null');
  } catch {
    raw = null;
  }
  const opts = cleanExport3dOptions(raw, fallbackTh);
  // Session-specific assembly selection and arrangement toggle always start fresh
  opts.assemblyId = '';
  opts.useViewArrangement = false;
  return opts;
}

export function saveExport3dOptions(opts: Export3dOptions) {
  const s = storage();
  if (!s) return;
  const keep: Partial<Export3dOptions> = { ...opts };
  delete keep.assemblyId;
  delete keep.useViewArrangement;
  try {
    s.setItem(KEY, JSON.stringify(keep));
  } catch {
    /* Speicher voll oder nicht verfügbar */
  }
}

export function resetExport3dOptions() {
  try {
    storage()?.removeItem(KEY);
  } catch {
    /* Speicher nicht verfügbar */
  }
}

/** Sanitize a part or assembly name into a cross-platform safe file stem (without extension) */
export function sanitizeFileName(raw: string, fallback = 'Teil'): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim();
  const base = cleaned.slice(0, 120) || fallback;
  // Avoid Windows reserved device names
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base) ? `${base}_part` : base;
}

/** Generate unique file names with extension for a list of display names */
export function uniqueFileNames(names: string[], ext: string): string[] {
  const used = new Map<string, number>();
  return names.map((raw, i) => {
    const stem = sanitizeFileName(raw, `Teil_${i + 1}`);
    const lower = stem.toLowerCase();
    const count = used.get(lower) ?? 0;
    used.set(lower, count + 1);
    if (count === 0) return `${stem}.${ext}`;
    let suffix = count + 1;
    let candidate = `${stem}_${suffix}`;
    while (used.has(candidate.toLowerCase())) {
      suffix++;
      candidate = `${stem}_${suffix}`;
    }
    used.set(candidate.toLowerCase(), 1);
    return `${candidate}.${ext}`;
  });
}
