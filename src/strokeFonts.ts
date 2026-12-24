// Single-line engraving fonts (stroke fonts) shipped with the app: Hershey, EMS and Relief SingleLine.
// The glyphs are open centre lines, so the laser traces each stroke once instead of cutting its outline twice.
// Sources are SVG fonts (src/assets/stroke-fonts, licences in LICENSES.md there); they are parsed into an
// in-memory opentype.Font whose glyph paths stay open, so layout, kerning and text on a path work as for any font.
import opentype from 'opentype.js';

/** One bundled single-line family with its files per style; missing styles fall back (italic gets slanted) */
export interface StrokeFamily {
  family: string;
  regular: string;
  bold?: string;
  italic?: string;
  boldItalic?: string;
}

export const STROKE_FAMILIES: readonly StrokeFamily[] = [
  { family: 'Relief SingleLine', regular: 'ReliefSingleLine' },
  { family: 'Hershey Sans', regular: 'HersheySans1', bold: 'HersheySansMed' },
  { family: 'Hershey Serif', regular: 'HersheySerifMed', italic: 'HersheySerifMedItalic', bold: 'HersheySerifBold', boldItalic: 'HersheySerifBoldItalic' },
  { family: 'Hershey Script', regular: 'HersheyScript1', bold: 'HersheyScriptMed' },
  { family: 'Hershey Gothic English', regular: 'HersheyGothEnglish' },
  { family: 'EMS Readability', regular: 'EMSReadability', italic: 'EMSReadabilityItalic' },
  { family: 'EMS Nixish', regular: 'EMSNixish', italic: 'EMSNixishItalic' },
  { family: 'EMS Tech', regular: 'EMSTech' },
  { family: 'EMS Allure', regular: 'EMSAllure' },
  { family: 'EMS Felix', regular: 'EMSFelix' },
  { family: 'EMS Elfin', regular: 'EMSElfin' },
  { family: 'EMS Osmotron', regular: 'EMSOsmotron' },
];

/** Names of the bundled single-line families, in menu order */
export const strokeFontNames = (): string[] => STROKE_FAMILIES.map((f) => f.family);

function familyOf(family: string): StrokeFamily | undefined {
  const k = family.trim().toLowerCase();
  return STROKE_FAMILIES.find((f) => f.family.toLowerCase() === k);
}

/** Is this one of the bundled single-line families? */
export const isStrokeFont = (family: string): boolean => !!familyOf(family);

/** Slant for an italic style that has no own file (about 12°) */
const OBLIQUE = Math.tan((12 * Math.PI) / 180);

/** File for a style and whether it still needs a slant */
export function strokeFile(family: string, bold: boolean, italic: boolean): { file: string; slant: boolean } | null {
  const f = familyOf(family);
  if (!f) return null;
  if (bold && italic && f.boldItalic) return { file: f.boldItalic, slant: false };
  if (italic && !bold && f.italic) return { file: f.italic, slant: false };
  const upright = (bold && f.bold) || f.regular;
  if (!italic) return { file: upright, slant: false };
  // Bold italic without its own file: slant the bold upright rather than lose the weight
  return { file: upright, slant: true };
}

export interface StrokeGlyph {
  unicode: number;
  name: string;
  adv: number;
  d: string;
}

export interface StrokeFontData {
  name: string;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  defaultAdv: number;
  glyphs: StrokeGlyph[];
  /** Kerning pairs by code point, value added to the advance (font units) */
  kern: Map<string, number>;
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return ENTITY[e] ?? m;
  });
}

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

/** Read an SVG font (as written by FontForge or the Hershey/EMS tools) without a DOM */
export function parseSvgFont(svg: string): StrokeFontData {
  let unitsPerEm = 1000,
    ascent = 800,
    descent = -200,
    defaultAdv = 500,
    name = '';
  const glyphs: StrokeGlyph[] = [];
  const kerns: Record<string, string>[] = [];
  for (const m of svg.matchAll(/<(font-face|font|glyph|hkern)\b([^>]*)>/g)) {
    const a = attrs(m[2]);
    const num = (k: string, d: number) => (a[k] !== undefined && Number.isFinite(+a[k]) ? +a[k] : d);
    if (m[1] === 'font') defaultAdv = num('horiz-adv-x', defaultAdv);
    else if (m[1] === 'font-face') {
      unitsPerEm = num('units-per-em', unitsPerEm);
      ascent = num('ascent', ascent);
      descent = num('descent', descent);
      name = decode(a['font-family'] ?? name);
    } else if (m[1] === 'glyph') {
      if (a.unicode === undefined) continue;
      const chars = [...decode(a.unicode)];
      // Ligatures and alternates need GSUB; single characters are what text input maps to
      if (chars.length !== 1) continue;
      glyphs.push({ unicode: chars[0].codePointAt(0)!, name: a['glyph-name'] ?? '', adv: num('horiz-adv-x', defaultAdv), d: a.d ?? '' });
    } else kerns.push(a);
  }
  // hkern names glyphs by character (u1/u2, comma lists) or by glyph name (g1/g2)
  const byName = new Map<string, number[]>();
  for (const g of glyphs) {
    const l = byName.get(g.name);
    if (l) l.push(g.unicode);
    else byName.set(g.name, [g.unicode]);
  }
  const side = (u?: string, g?: string): number[] => {
    const out: number[] = [];
    if (u) for (const part of decode(u).split(',')) {
      const c = [...part];
      if (c.length === 1) out.push(c[0].codePointAt(0)!);
    }
    if (g) for (const n of g.split(',')) out.push(...(byName.get(n.trim()) ?? []));
    return out;
  };
  const kern = new Map<string, number>();
  for (const k of kerns) {
    const v = +k.k;
    if (!Number.isFinite(v) || !v) continue;
    const right = side(k.u2, k.g2);
    for (const l of side(k.u1, k.g1)) for (const r of right) kern.set(`${l},${r}`, -v);
  }
  return { name, unitsPerEm, ascent, descent, defaultAdv, glyphs, kern };
}

const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/**
 * SVG path data to an opentype path (font units, y up). Open subpaths stay open: only an explicit Z closes.
 * slant shears x by y (oblique for missing italics).
 */
export function svgPathToOpentype(d: string, slant = 0): opentype.Path {
  const p = new opentype.Path();
  const tok = d.match(/[MmLlHhVvCcSsQqTtZzAa]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? [];
  let i = 0,
    cmd = '',
    x = 0,
    y = 0,
    sx = 0,
    sy = 0,
    // Last control point for S/T reflection
    cx = 0,
    cy = 0,
    prev = '';
  const X = (px: number, py: number) => px + py * slant;
  const n = () => +tok[i++];
  while (i < tok.length) {
    if (/^[A-Za-z]$/.test(tok[i])) cmd = tok[i++];
    else if (!cmd) {
      i++;
      continue;
    }
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    // Broken data (too few numbers for the command) ends the path instead of drawing to NaN
    const need = ARGS[C] ?? 0;
    let have = 0;
    while (have < need && i + have < tok.length && !/^[A-Za-z]$/.test(tok[i + have])) have++;
    if (have < need) break;
    const ox = rel ? x : 0,
      oy = rel ? y : 0;
    switch (C) {
      case 'M':
        x = ox + n();
        y = oy + n();
        sx = x;
        sy = y;
        p.moveTo(X(x, y), y);
        // Further pairs after M are line-tos
        cmd = rel ? 'l' : 'L';
        break;
      case 'L':
        x = ox + n();
        y = oy + n();
        p.lineTo(X(x, y), y);
        break;
      case 'H':
        x = ox + n();
        p.lineTo(X(x, y), y);
        break;
      case 'V':
        y = oy + n();
        p.lineTo(X(x, y), y);
        break;
      case 'C': {
        const x1 = ox + n(), y1 = oy + n(), x2 = ox + n(), y2 = oy + n();
        x = ox + n();
        y = oy + n();
        p.curveTo(X(x1, y1), y1, X(x2, y2), y2, X(x, y), y);
        cx = x2;
        cy = y2;
        break;
      }
      case 'S': {
        const [x1, y1] = 'CS'.includes(prev) ? [2 * x - cx, 2 * y - cy] : [x, y];
        const x2 = ox + n(), y2 = oy + n();
        x = ox + n();
        y = oy + n();
        p.curveTo(X(x1, y1), y1, X(x2, y2), y2, X(x, y), y);
        cx = x2;
        cy = y2;
        break;
      }
      case 'Q': {
        const x1 = ox + n(), y1 = oy + n();
        x = ox + n();
        y = oy + n();
        p.quadTo(X(x1, y1), y1, X(x, y), y);
        cx = x1;
        cy = y1;
        break;
      }
      case 'T': {
        const [x1, y1] = 'QT'.includes(prev) ? [2 * x - cx, 2 * y - cy] : [x, y];
        x = ox + n();
        y = oy + n();
        p.quadTo(X(x1, y1), y1, X(x, y), y);
        cx = x1;
        cy = y1;
        break;
      }
      case 'A':
        // Not used by the bundled fonts: draw a straight line to the end point
        i += 5;
        x = ox + n();
        y = oy + n();
        p.lineTo(X(x, y), y);
        break;
      case 'Z':
        p.close();
        x = sx;
        y = sy;
        // Numbers after Z belong to no command and are skipped
        cmd = '';
        break;
    }
    prev = C;
  }
  return p;
}

/** Build an opentype.Font from parsed stroke data; glyph paths keep their open strokes */
export function strokeFontToOpentype(data: StrokeFontData, family: string, slant = false): opentype.Font {
  const k = slant ? OBLIQUE : 0;
  const glyphs = [new opentype.Glyph({ index: 0, name: '.notdef', advanceWidth: data.defaultAdv, path: new opentype.Path() })];
  const index = new Map<number, number>();
  for (const g of data.glyphs) {
    if (index.has(g.unicode)) continue;
    index.set(g.unicode, glyphs.length);
    glyphs.push(new opentype.Glyph({ index: glyphs.length, name: g.name || `u${g.unicode.toString(16)}`, unicode: g.unicode, advanceWidth: g.adv, path: svgPathToOpentype(g.d, k) }));
  }
  const font = new opentype.Font({
    familyName: family,
    styleName: slant ? 'Oblique' : 'Regular',
    unitsPerEm: data.unitsPerEm,
    ascender: data.ascent,
    descender: data.descent,
    glyphs,
  });
  // Own character map: the default one walks all glyphs and cannot handle missing characters
  font.encoding = { charToGlyphIndex: (c: string) => index.get(c.codePointAt(0) ?? -1) ?? 0 } as unknown as opentype.Encoding;
  const pairs: Record<string, number> = {};
  for (const [key, v] of data.kern) {
    const [l, r] = key.split(',').map((s) => index.get(+s));
    if (l !== undefined && r !== undefined) pairs[`${l},${r}`] = v;
  }
  (font as unknown as { kerningPairs: Record<string, number> }).kerningPairs = pairs;
  (font as unknown as { strokeFont: boolean }).strokeFont = true;
  return font;
}

/** Was this font built from a bundled single-line font? */
export const isStrokeOpentype = (font: opentype.Font): boolean => !!(font as unknown as { strokeFont?: boolean }).strokeFont;

type Source = (file: string) => Promise<string>;
let source: Source | null = null;
/** Where the SVG files come from; the app uses the bundled assets, tests read them from disk */
export function setStrokeFontSource(s: Source) {
  source = s;
}

function bundledSource(): Source {
  // Each font becomes its own chunk and is only loaded when used
  const files = import.meta.glob('./assets/stroke-fonts/*.svg', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;
  return async (file) => {
    const load = files[`./assets/stroke-fonts/${file}.svg`];
    if (!load) throw new Error(`stroke font ${file} missing`);
    return load();
  };
}

const parsed = new Map<string, Promise<StrokeFontData>>();
/** Load a bundled single-line font as opentype.Font, or null if the family is not one of them */
export async function loadStrokeFont(family: string, bold: boolean, italic: boolean): Promise<opentype.Font | null> {
  const f = strokeFile(family, bold, italic);
  if (!f) return null;
  let p = parsed.get(f.file);
  if (!p) {
    source ??= bundledSource();
    p = source(f.file).then(parseSvgFont);
    parsed.set(f.file, p);
    p.catch(() => parsed.delete(f.file));
  }
  return strokeFontToOpentype(await p, familyOf(family)!.family, f.slant);
}

/** Licence texts of the bundled single-line fonts (shipped with the app, shown in the fonts window) */
export async function strokeFontLicenses(): Promise<string> {
  const files = import.meta.glob(['./assets/stroke-fonts/LICENSES.md', './assets/stroke-fonts/OFL-*.txt'], { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;
  const keys = Object.keys(files).sort((a, b) => Number(b.endsWith('.md')) - Number(a.endsWith('.md')));
  return (await Promise.all(keys.map((k) => files[k]()))).join('\n\n');
}
