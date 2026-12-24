// Centre lines of font glyphs: turns any outline font into a single-line font ("Centre line" in the text toolbar).
// Each glyph outline is filled into a raster (nonzero rule, like TrueType), thinned to its skeleton (centerline.ts)
// and fitted back into open Bézier strokes. Results are cached per font and glyph, in font units (y down, origin at
// the glyph's pen position), so repeated letters and later edits cost nothing.
import type opentype from 'opentype.js';
import { centerlineGray } from './centerline';
import type { Node, Pt, SubPath } from './model';

/** Raster resolution: pixels per em. Regular weights get strokes of roughly 20 to 40 pixels. */
const PX_PER_EM = 400;
/** Empty margin around the glyph in pixels, so strokes never touch the raster edge */
const PAD = 4;

const cache = new WeakMap<opentype.Font, Map<number, SubPath[]>>();

/** Flatten an opentype path (font units, y down) into closed polygons */
function polygons(cmds: opentype.PathCommand[], step: number): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] = [];
  let last: Pt = { x: 0, y: 0 };
  const flush = () => {
    if (cur.length > 2) out.push(cur);
    cur = [];
  };
  for (const c of cmds) {
    if (c.type === 'M') {
      flush();
      last = { x: c.x, y: c.y };
      cur.push(last);
    } else if (c.type === 'L') {
      last = { x: c.x, y: c.y };
      cur.push(last);
    } else if (c.type === 'Q' || c.type === 'C') {
      const p0 = last;
      const n = Math.max(2, Math.ceil(Math.hypot(c.x - p0.x, c.y - p0.y) / step));
      for (let i = 1; i <= n; i++) {
        const t = i / n,
          u = 1 - t;
        if (c.type === 'Q') cur.push({ x: u * u * p0.x + 2 * u * t * c.x1 + t * t * c.x, y: u * u * p0.y + 2 * u * t * c.y1 + t * t * c.y });
        else
          cur.push({
            x: u * u * u * p0.x + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x,
            y: u * u * u * p0.y + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y,
          });
      }
      last = { x: c.x, y: c.y };
    } else if (c.type === 'Z') flush();
  }
  flush();
  return out;
}

/** Fill polygons into a w × h raster with the nonzero rule; 0 = ink, 255 = paper */
export function fillNonzero(polys: Pt[][], w: number, h: number): Float32Array {
  const g = new Float32Array(w * h).fill(255);
  const xs: { x: number; d: number }[] = [];
  for (let y = 0; y < h; y++) {
    const sy = y + 0.5;
    xs.length = 0;
    for (const p of polys)
      for (let i = 0; i < p.length; i++) {
        const a = p[i],
          b = p[(i + 1) % p.length];
        if (a.y === b.y || sy < Math.min(a.y, b.y) || sy >= Math.max(a.y, b.y)) continue;
        xs.push({ x: a.x + ((sy - a.y) / (b.y - a.y)) * (b.x - a.x), d: b.y > a.y ? 1 : -1 });
      }
    xs.sort((p, q) => p.x - q.x);
    let wind = 0,
      start = 0;
    for (const c of xs) {
      const was = wind;
      wind += c.d;
      if (was === 0 && wind !== 0) start = c.x;
      else if (was !== 0 && wind === 0) {
        const x0 = Math.max(0, Math.round(start)),
          x1 = Math.min(w, Math.round(c.x));
        for (let x = x0; x < x1; x++) g[y * w + x] = 0;
      }
    }
  }
  return g;
}

/** Centre-line strokes of one glyph in font units (y down, pen position at 0,0); empty for blank glyphs */
export function glyphCenterline(font: opentype.Font, glyph: opentype.Glyph): SubPath[] {
  let m = cache.get(font);
  if (!m) cache.set(font, (m = new Map()));
  const hit = m.get(glyph.index);
  if (hit) return hit;
  const upm = font.unitsPerEm || 1000;
  const k = PX_PER_EM / upm;
  const cmds = glyph.getPath(0, 0, upm).commands;
  const polys = polygons(cmds, upm / 100);
  let out: SubPath[] = [];
  if (polys.length) {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const p of polys)
      for (const q of p) {
        x0 = Math.min(x0, q.x);
        y0 = Math.min(y0, q.y);
        x1 = Math.max(x1, q.x);
        y1 = Math.max(y1, q.y);
      }
    const w = Math.ceil((x1 - x0) * k) + 2 * PAD,
      h = Math.ceil((y1 - y0) * k) + 2 * PAD;
    if (w > 2 * PAD && h > 2 * PAD && w * h < 16e6) {
      const toPx = (q: Pt): Pt => ({ x: (q.x - x0) * k + PAD, y: (q.y - y0) * k + PAD });
      const g = fillNonzero(polys.map((p) => p.map(toPx)), w, h);
      const back = (q: Pt): Pt => ({ x: (q.x - PAD) / k + x0, y: (q.y - PAD) / k + y0 });
      const ink = (q: Pt) => {
        const x = Math.floor(q.x),
          y = Math.floor(q.y);
        return x >= 0 && y >= 0 && x < w && y < h && g[y * w + x] < 128;
      };
      let inkPx = 0;
      for (let i = 0; i < g.length; i++) if (g[i] < 128) inkPx++;
      const px = centerlineGray(g, w, h, { threshold: 128, ignoreLess: 6, smooth: 0.3 });
      // Thinning stops half a stroke before each end: lengthen open ends along their direction while inside ink
      let len = 0;
      for (const sp of px) for (let i = 1; i < sp.nodes.length; i++) len += Math.hypot(sp.nodes[i].x - sp.nodes[i - 1].x, sp.nodes[i].y - sp.nodes[i - 1].y);
      const half = len > 0 ? inkPx / len / 2 : 0;
      for (const sp of px) if (!sp.closed && sp.nodes.length > 1) {
        extendEnd(sp.nodes[0], sp.nodes[0].cout ?? sp.nodes[1], half, ink);
        const n = sp.nodes.length;
        extendEnd(sp.nodes[n - 1], sp.nodes[n - 1].cin ?? sp.nodes[n - 2], half, ink);
      }
      out = px.map((sp) => ({
        closed: sp.closed,
        nodes: sp.nodes.map((n): Node => ({ ...n, ...back(n), ...(n.cin ? { cin: back(n.cin) } : {}), ...(n.cout ? { cout: back(n.cout) } : {}) })),
      }));
      // Dots (i, ä, period) thin to a single point and vanish: mark each outline part without a stroke with a ring
      for (const p of polys) {
        const b = bbox(p);
        if (polys.some((o) => o !== p && inside(bbox(o), b))) continue;
        const hit = out.some((sp) => sp.nodes.some((n) => n.x >= b.x0 && n.x <= b.x1 && n.y >= b.y0 && n.y <= b.y1));
        if (!hit) out.push(ring((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, Math.min(b.x1 - b.x0, b.y1 - b.y0) / 4));
      }
    }
  }
  m.set(glyph.index, out);
  return out;
}

/** Glyph centre lines placed like glyph.getPath(x, y, size): scaled from font units and moved to the pen position */
export function placedCenterline(font: opentype.Font, glyph: opentype.Glyph, x: number, y: number, size: number): SubPath[] {
  const s = size / (font.unitsPerEm || 1000);
  const tr = (q: Pt): Pt => ({ x: x + q.x * s, y: y + q.y * s });
  return glyphCenterline(font, glyph).map((sp) => ({
    closed: sp.closed,
    nodes: sp.nodes.map((n): Node => ({ ...n, ...tr(n), ...(n.cin ? { cin: tr(n.cin) } : {}), ...(n.cout ? { cout: tr(n.cout) } : {}) })),
  }));
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
function bbox(p: Pt[]): Box {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const q of p) {
    b.x0 = Math.min(b.x0, q.x);
    b.y0 = Math.min(b.y0, q.y);
    b.x1 = Math.max(b.x1, q.x);
    b.y1 = Math.max(b.y1, q.y);
  }
  return b;
}
/** b lies within a (a counter inside its letter) */
const inside = (a: Box, b: Box) => b.x0 >= a.x0 && b.y0 >= a.y0 && b.x1 <= a.x1 && b.y1 <= a.y1;

/** Closed circle of four Bézier arcs */
function ring(cx: number, cy: number, r: number): SubPath {
  const c = r * 0.5523;
  return {
    closed: true,
    nodes: [
      { x: cx + r, y: cy, cin: { x: cx + r, y: cy - c }, cout: { x: cx + r, y: cy + c } },
      { x: cx, y: cy + r, cin: { x: cx + c, y: cy + r }, cout: { x: cx - c, y: cy + r } },
      { x: cx - r, y: cy, cin: { x: cx - r, y: cy + c }, cout: { x: cx - r, y: cy - c } },
      { x: cx, y: cy - r, cin: { x: cx - c, y: cy - r }, cout: { x: cx + c, y: cy - r } },
    ],
  };
}

/** Move an open end outward (away from `from`) by up to `dist` pixels while the new end stays on ink; its inner handle stays */
function extendEnd(n: Node, from: Pt, dist: number, ink: (q: Pt) => boolean) {
  const dx = n.x - from.x,
    dy = n.y - from.y;
  const l = Math.hypot(dx, dy);
  if (!(l > 1e-9) || !(dist > 0)) return;
  const ux = dx / l,
    uy = dy / l;
  let d = 0;
  while (d + 0.5 <= dist && ink({ x: n.x + ux * (d + 0.5), y: n.y + uy * (d + 0.5) })) d += 0.5;
  if (!d) return;
  n.x += ux * d;
  n.y += uy * d;
}
