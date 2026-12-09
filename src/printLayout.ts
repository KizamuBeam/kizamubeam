// Printing at 1:1 for checking sizes on paper (File → Print): options, how the design is split over sheets, and what
// every sheet carries besides the design (rulers, crop frame, overlap lines, labels). No DOM, so tests share it.
import type { SubPath } from './model';
import type { ExportItem } from './vecexport';

export type PrintPaper = 'a4' | 'a3' | 'a5' | 'letter' | 'legal';
export type PrintOrientation = 'auto' | 'portrait' | 'landscape';

export interface PrintOptions {
  /** Current page, only the selection, or all pages one after the other */
  scope: 'page' | 'selection' | 'all';
  paper: PrintPaper;
  orientation: PrintOrientation;
  /** Distance to the paper edge in mm (most printers cannot print the outer 3–6 mm) */
  margin: number;
  /** How far neighbouring sheets repeat each other in mm, for gluing them together */
  overlap: number;
  colors: 'layer' | 'black';
  fills: 'layer' | 'outline';
  images: boolean;
  /** Print the work area frame and keep the design where it sits on the bed */
  bed: boolean;
}

export const PRINT_DEFAULTS: PrintOptions = {
  scope: 'page',
  paper: 'a4',
  orientation: 'auto',
  margin: 10,
  overlap: 10,
  colors: 'black',
  fills: 'outline',
  images: true,
  bed: false,
};

export const PRINT_PAPER_MM: Record<PrintPaper, { w: number; h: number }> = {
  a5: { w: 148, h: 210 },
  a4: { w: 210, h: 297 },
  a3: { w: 297, h: 420 },
  letter: { w: 215.9, h: 279.4 },
  legal: { w: 215.9, h: 355.6 },
};

/** Strip at the bottom of every sheet for the horizontal ruler and the label, in mm */
export const FOOTER = 13;
/** Strip at the right of every sheet for the vertical ruler, in mm */
export const SIDE = 9;

const STORE = 'kizamubeam.print';

const pick = <T extends string>(v: unknown, ok: readonly T[], d: T): T => (ok.includes(v as T) ? (v as T) : d);
const clampNum = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

export function cleanPrintOptions(o: Partial<PrintOptions> | null | undefined): PrintOptions {
  const d = PRINT_DEFAULTS;
  const x = (o ?? {}) as Record<string, unknown>;
  return {
    scope: pick(x.scope, ['page', 'selection', 'all'] as const, d.scope),
    paper: pick(x.paper, Object.keys(PRINT_PAPER_MM) as PrintPaper[], d.paper),
    orientation: pick(x.orientation, ['auto', 'portrait', 'landscape'] as const, d.orientation),
    margin: clampNum(x.margin, 0, 40, d.margin),
    overlap: clampNum(x.overlap, 0, 50, d.overlap),
    colors: pick(x.colors, ['layer', 'black'] as const, d.colors),
    fills: pick(x.fills, ['layer', 'outline'] as const, d.fills),
    images: typeof x.images === 'boolean' ? x.images : d.images,
    bed: typeof x.bed === 'boolean' ? x.bed : d.bed,
  };
}

export function loadPrintOptions(): PrintOptions {
  try {
    return cleanPrintOptions(JSON.parse(localStorage.getItem(STORE) ?? 'null'));
  } catch {
    return { ...PRINT_DEFAULTS };
  }
}

export function savePrintOptions(o: PrintOptions) {
  try {
    localStorage.setItem(STORE, JSON.stringify(cleanPrintOptions(o)));
  } catch {
    /* storage full or blocked: the dialog just forgets */
  }
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One sheet: the part of the design (world mm) it shows and where it sits in the grid */
export interface Tile {
  col: number;
  row: number;
  /** A1, A2, … B1: rows as letters, columns as numbers */
  label: string;
  /** World position of the top left corner of the printable area */
  x: number;
  y: number;
}

export interface PrintLayout {
  /** Sheet size in mm as it is printed (already turned) */
  sheet: { w: number; h: number };
  landscape: boolean;
  /** Printable area for the design on every sheet, page mm from the top left */
  area: Box;
  /** Overlap actually used (smaller than asked when the area is tiny) */
  overlap: number;
  cols: number;
  rows: number;
  tiles: Tile[];
}

/** Row letters: A … Z, then AA, AB, … */
export function rowName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function grid(box: Box, sheet: { w: number; h: number }, margin: number, overlap: number) {
  const area: Box = { x: margin, y: margin, w: Math.max(10, sheet.w - 2 * margin - SIDE), h: Math.max(10, sheet.h - 2 * margin - FOOTER) };
  const ov = Math.min(overlap, area.w / 3, area.h / 3);
  const count = (len: number, room: number) => (len <= room + 1e-6 ? 1 : Math.ceil((len - ov) / (room - ov) - 1e-9));
  const cols = count(box.w, area.w),
    rows = count(box.h, area.h);
  return { area, ov, cols, rows };
}

/**
 * Splits the design bounds over sheets of this paper at 1:1. A design that fits sits in the middle of one sheet;
 * a larger one is spread over a grid whose sheets repeat `overlap` mm of their neighbours, the whole grid centred
 * on the design. Orientation "auto" takes the one with fewer sheets (on a tie the one matching the design's shape).
 */
export function printLayout(box: Box, paper: { w: number; h: number }, orientation: PrintOrientation, margin: number, overlap: number): PrintLayout {
  const short = Math.min(paper.w, paper.h),
    long = Math.max(paper.w, paper.h);
  const portrait = { w: short, h: long },
    landscape = { w: long, h: short };
  const P = grid(box, portrait, margin, overlap),
    L = grid(box, landscape, margin, overlap);
  let useL: boolean;
  if (orientation === 'portrait') useL = false;
  else if (orientation === 'landscape') useL = true;
  else {
    const np = P.cols * P.rows,
      nl = L.cols * L.rows;
    useL = nl !== np ? nl < np : box.w > box.h;
  }
  const g = useL ? L : P;
  const sheet = useL ? landscape : portrait;
  const stepX = g.area.w - g.ov,
    stepY = g.area.h - g.ov;
  const coverW = g.cols * g.area.w - (g.cols - 1) * g.ov,
    coverH = g.rows * g.area.h - (g.rows - 1) * g.ov;
  const x0 = box.x - (coverW - box.w) / 2,
    y0 = box.y - (coverH - box.h) / 2;
  const tiles: Tile[] = [];
  for (let r = 0; r < g.rows; r++)
    for (let c = 0; c < g.cols; c++) tiles.push({ col: c, row: r, label: `${rowName(r)}${c + 1}`, x: x0 + c * stepX, y: y0 + r * stepY });
  return { sheet, landscape: useL, area: g.area, overlap: g.ov, cols: g.cols, rows: g.rows, tiles };
}

/** Page frame for buildPdf: world point (tile.x, tile.y) lands on the top left of the printable area */
export const tileFrame = (L: PrintLayout, tile: Tile) => ({ w: L.sheet.w, h: L.sheet.h, dx: L.area.x - tile.x, dy: L.area.y - tile.y });

/** Texts on the sheet, filled in by the caller (translated) */
export interface SheetTexts {
  /** Line under the ruler, e.g. project name and sheet label */
  title: string;
  /** Reminder to print at 100 % */
  hint: string;
  /** Neighbour labels at the edges ("→ A2"); empty to leave them out */
  neighbours: boolean;
}

const GRAY: [number, number, number] = [140, 140, 140];
const LIGHT: [number, number, number] = [190, 190, 190];
const BLACK: [number, number, number] = [0, 0, 0];

/** Longest ruler of whole centimetres up to 100 mm that fits into this length */
export const rulerLength = (room: number) => Math.max(10, Math.min(100, Math.floor(room / 10) * 10));

/**
 * Everything on one sheet besides the design: horizontal ruler with labels in the bottom strip, vertical ruler in
 * the right strip, the frame of the printable area, the overlap lines towards neighbours, labels. Paths are in world
 * mm for this tile's frame (buildPdf moves them like the design), notes in page mm.
 */
export function sheetItems(L: PrintLayout, tile: Tile, texts: SheetTexts): ExportItem[] {
  const f = tileFrame(L, tile);
  const W = (x: number, y: number) => ({ x: x - f.dx, y: y - f.dy });
  const items: ExportItem[] = [];
  const line = (pts: [number, number][], color = BLACK, width = 0.15, closed = false) => {
    const sp: SubPath = { closed, nodes: pts.map(([x, y]) => W(x, y)) };
    items.push({ kind: 'path', subs: [sp], layer: 0, group: 'sheet', fill: false, color, width });
  };
  const note = (x: number, y: number, size: number, text: string) => items.push({ kind: 'note', layer: 0, group: 'sheet', x, y, size, lines: [text] });
  const a = L.area;
  const multi = L.tiles.length > 1;

  // Frame of the printable area
  line([[a.x, a.y], [a.x + a.w, a.y], [a.x + a.w, a.y + a.h], [a.x, a.y + a.h]], multi ? GRAY : LIGHT, 0.1, true);
  // Overlap lines: where the neighbouring sheet starts (glue edge)
  if (multi && L.overlap > 0) {
    if (tile.col > 0) line([[a.x + L.overlap, a.y], [a.x + L.overlap, a.y + a.h]], LIGHT, 0.1);
    if (tile.col < L.cols - 1) line([[a.x + a.w - L.overlap, a.y], [a.x + a.w - L.overlap, a.y + a.h]], LIGHT, 0.1);
    if (tile.row > 0) line([[a.x, a.y + L.overlap], [a.x + a.w, a.y + L.overlap]], LIGHT, 0.1);
    if (tile.row < L.rows - 1) line([[a.x, a.y + a.h - L.overlap], [a.x + a.w, a.y + a.h - L.overlap]], LIGHT, 0.1);
  }
  if (multi && texts.neighbours) {
    const at = (r: number, c: number) => `${rowName(r)}${c + 1}`;
    if (tile.col < L.cols - 1) note(a.x + a.w - 6, a.y + a.h / 2, 2.2, `> ${at(tile.row, tile.col + 1)}`);
    if (tile.col > 0) note(a.x + 0.8, a.y + a.h / 2, 2.2, `< ${at(tile.row, tile.col - 1)}`);
    if (tile.row < L.rows - 1) note(a.x + a.w / 2, a.y + a.h - 3.2, 2.2, `v ${at(tile.row + 1, tile.col)}`);
    if (tile.row > 0) note(a.x + a.w / 2, a.y + 0.8, 2.2, `^ ${at(tile.row - 1, tile.col)}`);
  }

  // Horizontal ruler below the area
  const hy = a.y + a.h + 2;
  const hl = rulerLength(Math.min(a.w, L.sheet.w - 2 * a.x - SIDE));
  line([[a.x, hy], [a.x + hl, hy]]);
  for (let mm = 0; mm <= hl; mm++) {
    const len = mm % 10 === 0 ? 3.5 : mm % 5 === 0 ? 2.4 : 1.4;
    line([[a.x + mm, hy], [a.x + mm, hy + len]], BLACK, mm % 10 === 0 ? 0.15 : 0.08);
    if (mm % 10 === 0 && mm > 0) note(a.x + mm - (mm >= 100 ? 1.6 : mm >= 10 ? 1.1 : 0.5), hy + 3.9, 1.8, String(mm / 10));
  }
  note(a.x + hl + 1.5, hy + 0.4, 2, `${hl} mm`);
  // Vertical ruler right of the area
  const vx = a.x + a.w + SIDE - 1;
  const vl = rulerLength(a.h);
  line([[vx, a.y], [vx, a.y + vl]]);
  for (let mm = 0; mm <= vl; mm++) {
    const len = mm % 10 === 0 ? 3.5 : mm % 5 === 0 ? 2.4 : 1.4;
    line([[vx, a.y + mm], [vx - len, a.y + mm]], BLACK, mm % 10 === 0 ? 0.15 : 0.08);
    if (mm % 10 === 0 && mm > 0) note(vx - (mm >= 100 ? 7.6 : 6.4), a.y + mm - 0.8, 1.8, String(mm / 10));
  }

  // Label and reminder
  note(a.x, hy + 6.6, 2.4, texts.title);
  note(a.x, hy + 9.4, 2.1, texts.hint);
  return items;
}
