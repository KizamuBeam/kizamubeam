// Scan lines for fills and images, finish position.
import { type ImageContour, resolveImageContour } from '../imageContour';
import { ImageOutput, ImageShape, Mat, Pt, apply, inv, isGrayMode, mul } from '../model';
import { ImageProcessingError, imageRasterGeometry, nativeScanLines, outputGrid, processImage } from '../images';
import { addPt, emptyBox } from '../polyTopology';
import { type Device, type StartFrom } from './device';
import { type Poly, markHoles } from './geometry';
import { MOVE_ENGRAVE, MOVE_TRAVEL, Moves } from './moves';

// ---------- Rasterzeilen ----------

/** Ein Lauf auf einer Zeile: von x0 nach x1 (x0 < x1) mit Leistung s (0 … 1).
 *  so/eo (nur Vektorfüllung): Laufanfang/-ende liegt an einer Außenkante (sonst Innenkante/Loch). */
type Run = [x0: number, x1: number, s: number, so?: boolean, eo?: boolean];

/** Leistungsrampe am Laufanfang/-ende (Zeilenfüllen): Länge in mm, Startleistung, Außenkanten einbeziehen? */
export interface FillRamp {
  length: number;
  sMin: number;
  outer: boolean;
}

interface ScanOptions {
  speed: number;
  bidirectional: boolean;
  /** Überfahrweg in mm */
  overscan: number;
  layer: number;
  /** Sublayer-Index im Layer, -1 = Hauptbearbeitung; reine Metadaten */
  sub?: number;
  /** Zeilen liegen in einem um diesen Winkel (rad) gedrehten System */
  angle?: number;
  /**
   * Leerfahrt über leere Bildbereiche (RUN-26-07, LightBurn “Fast Whitespace Scan”):
   * 0/undefined = Eilgang wie bisher; sonst Geschwindigkeit in mm/min für die Lücke.
   * Betrifft GRBL/Marlin/FluidNC (G1 mit F); andere Firmware bekommt weiterhin Eilgang.
   */
  travel?: number;
  /** Scan-Versatz in mm (Device.scanOffset): ganze Zeile in Fahrtrichtung verschoben; 0/undefined = keiner */
  shift?: number;
}

/** Lücken bis zu dieser Länge fährt der Laser ausgeschaltet mit Arbeitsgeschwindigkeit durch */
const GAP_RAPID = 10;

/** Jobabschluss nach dem letzten Schnitt (RUN-26-12; nur Absolut-/Benutzer-Modi wirksam, sonst forced 'start') */
export type FinishMode = 'start' | 'origin' | 'stay' | 'custom';

/**
 * Zielposition am Jobende (LightBurn-Parität #12). Gibt null zurück, wenn der
 * Kopf stehen bleiben soll ('stay'). Ohne finishMode gilt das bisherige
 * returnHome-Verhalten (true/absent = zum Startpunkt). Der Modus ist nur in
 * den Absolut-/Benutzer-Modi wirksam; sonst immer 'start'.
 */
export function finishPosition(
  device: { finishMode?: FinishMode; finishX?: number; finishY?: number; returnHome?: boolean; startFrom?: StartFrom },
  start: Pt,
  /** Controller coordinates → app coordinates, for the origin and a custom position (#681) */
  fromMachine: (p: Pt) => Pt = (p) => p,
): Pt | null {
  let mode: FinishMode = device.finishMode ?? (device.returnHome === false ? 'stay' : 'start');
  // Querverweis: PR #466 führte finishMode ein und zwingt außerhalb der
  // Absolut-/Benutzer-Modi auf 'start'. Ein explizites 'stay' (u. a. migriertes
  // returnHome: false) muss dabei gewinnen — sonst fährt ein Job mit startFrom
  // 'current' und returnHome: false zum Startpunkt zurück, statt wie bisher
  // stehen zu bleiben (gemeldet in der Diskussion zu PR #476; Regressionstest
  // 'Aktuell + Offset' in scripts/pointer-offset-test.ts).
  if (mode !== 'stay' && device.startFrom !== 'absolute' && device.startFrom !== 'user') mode = 'start';
  switch (mode) {
    case 'stay': return null;
    case 'origin': return fromMachine({ x: 0, y: 0 });
    case 'custom': {
      const x = Number(device.finishX);
      const y = Number(device.finishY);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return { x: start.x, y: start.y };
      return fromMachine({ x, y });
    }
    case 'start':
    default:
      return { x: start.x, y: start.y };
  }
}

/**
 * Wirksame Leerfahrt für Fast Whitespace (#07): nur mit gesetzter, positiver
 * whitespaceSpeed und nur auf GRBL/grblHAL/Marlin/FluidNC (G1 mit F).
 * Alles andere → 0 = Eilgang wie bisher (byte-identisch).
 */
export function whitespaceTravel(d: Device): number {
  const v = d.whitespaceSpeed;
  if (!(v && Number.isFinite(v) && v > 0)) return 0;
  return d.fw === 'grbl' || d.fw === 'grblhal' || d.fw === 'marlin' || d.fw === 'fluidnc' ? v : 0;
}

export function emitScanlines(out: Moves, lines: { y: number; runs: Run[] }[], o: ScanOptions, flip: { v: boolean }, ramp?: FillRamp) {
  const { speed: F, overscan: ov, layer } = o;
  const sub = o.sub ?? -1;
  const rc = Math.cos(o.angle ?? 0),
    rs = Math.sin(o.angle ?? 0);
  const mv = o.angle
    ? { push: (x: number, y: number, f: number, s: number, l: number, c = MOVE_TRAVEL, q = -1) => out.push(x * rc - y * rs, x * rs + y * rc, f, s, l, c, q) }
    : out;
  // Fast Whitespace: Lücke mit eigener Geschwindigkeit statt Eilgang (0 = Eilgang wie bisher)
  const gapF = o.travel && Number.isFinite(o.travel) && o.travel > 0 ? o.travel : 0;
  const sh = o.shift && Number.isFinite(o.shift) ? o.shift : 0;
  for (const ln of lines) {
    if (!ln.runs.length) continue;
    const rev = o.bidirectional && flip.v;
    flip.v = !flip.v;
    const runs0 = rev ? ln.runs.map(([a, b, s, so, eo]) => [-b, -a, s, eo, so] as Run).reverse() : ln.runs;
    // Hier fährt jede Zeile in +x (Rückwärtszeilen sind gespiegelt): +shift = in Fahrtrichtung
    const runs = sh ? runs0.map(([a, b, s, so, eo]) => [a + sh, b + sh, s, so, eo] as Run) : runs0;
    const sx = rev ? -1 : 1;
    const y = ln.y;
    let first = true;
    let px = 0;
    for (const [a, b, s, so, eo] of runs) {
      if (first) {
        mv.push(sx * (a - ov), y, 0, 0, layer, MOVE_TRAVEL, sub);
        mv.push(sx * a, y, F, 0, layer, MOVE_TRAVEL, sub);
        first = false;
      } else if (a - px > GAP_RAPID + 2 * ov) {
        mv.push(sx * (px + ov), y, F, 0, layer, MOVE_TRAVEL, sub);
        mv.push(sx * (a - ov), y, gapF, 0, layer, MOVE_TRAVEL, sub);
        mv.push(sx * a, y, F, 0, layer, MOVE_TRAVEL, sub);
      } else if (a > px) mv.push(sx * a, y, F, 0, layer, MOVE_TRAVEL, sub);
      scanRunPush(mv, F, sx, y, a, b, s, layer, sub, ramp, so ?? true, eo ?? true);
      px = b;
    }
    mv.push(sx * (px + ov), y, F, 0, layer, MOVE_TRAVEL, sub);
  }
}

/** Ein Gravurlauf mit optionaler Füllmodus-Rampe: Leistung steigt an gerampten Kanten über
 *  length von sMin auf voll (Abtastung wie Linien-Rampe; Mitte bleibt ein Zug mit voller Leistung). */
function scanRunPush(
  mv: Pick<Moves, 'push'>, F: number, sx: number, y: number, a: number, b: number, s: number,
  layer: number, sub: number, ramp: FillRamp | undefined, so: boolean, eo: boolean,
) {
  if (!ramp || s <= 0 || !(ramp.length > 0)) {
    mv.push(sx * b, y, F, s, layer, s > 0 ? MOVE_ENGRAVE : MOVE_TRAVEL, sub);
    return;
  }
  const rampStep = Math.max(0.05, ramp.length / 8);
  const rStart = ramp.outer || !so,
    rEnd = ramp.outer || !eo;
  if (!rStart && !rEnd) {
    mv.push(sx * b, y, F, s, layer, MOVE_ENGRAVE, sub);
    return;
  }
  const len = b - a;
  const at = (d: number) => {
    let f = 1;
    if (rStart) f = Math.min(f, d / ramp.length);
    if (rEnd) f = Math.min(f, (len - d) / ramp.length);
    return ramp.sMin + (s - ramp.sMin) * Math.min(1, Math.max(0, f));
  };
  const cuts = new Set<number>([len]);
  if (rStart) for (let d = rampStep; d < Math.min(len, ramp.length); d += rampStep) cuts.add(d);
  if (rStart && ramp.length < len) cuts.add(Math.min(len, ramp.length));
  if (rEnd) for (let d = rampStep; d < Math.min(len, ramp.length); d += rampStep) cuts.add(len - d);
  if (rEnd && ramp.length < len) cuts.add(Math.max(0, len - ramp.length));
  for (const d of [...cuts].sort((p, q) => p - q)) {
    if (d <= 1e-9) continue;
    mv.push(sx * (a + d), y, F, at(Math.min(d, len)), layer, MOVE_ENGRAVE, sub);
  }
}

/**
 * Flutfüllung: Läufe nicht zeilenweise von unten nach oben, sondern gierig nächster-zuerst ab Kopf —
 * bei Bidirektional darf jeder Lauf in der näheren Richtung gefahren werden (durchgehend, ohne Regel),
 * ohne nur in Leserichtung. Jeder Lauf bekommt eigenen An-/Auslauf; Lücken fahren mit Fast-Whitespace-
 * Geschwindigkeit (oder Eilgang). Gravurmenge ist identisch zur Zeilenemission, nur die Reihenfolge ändert sich.
 */
export function emitFloodScanlines(out: Moves, lines: { y: number; runs: Run[] }[], o: ScanOptions, ramp?: FillRamp) {
  const { speed: F, overscan: ov, layer } = o;
  const sub = o.sub ?? -1;
  const bidi = !!o.bidirectional;
  const rc = Math.cos(o.angle ?? 0),
    rs = Math.sin(o.angle ?? 0);
  const mv: Pick<Moves, 'push'> = o.angle
    ? { push: (x: number, y: number, f: number, s: number, l: number, c = MOVE_TRAVEL, q = -1) => out.push(x * rc - y * rs, x * rs + y * rc, f, s, l, c, q) }
    : out;
  const gapF = o.travel && Number.isFinite(o.travel) && o.travel > 0 ? o.travel : 0;
  const items: { y: number; a: number; b: number; s: number; so: boolean; eo: boolean }[] = [];
  for (const ln of lines) for (const [a, b, s, so, eo] of ln.runs) items.push({ y: ln.y, a, b, s, so: so ?? true, eo: eo ?? true });
  if (!items.length) return;
  // Kopfposition ins gedrehte System zurückrechnen (Drehung erhält Abstände, Vergleich bleibt exakt)
  const Hx = out.lastX(),
    Hy = out.lastY();
  let hx = Hx * rc + Hy * rs,
    hy = -Hx * rs + Hy * rc;
  const done = new Uint8Array(items.length);
  for (let rest = items.length; rest > 0; rest--) {
    let bi = -1,
      bd = Infinity,
      bRev = false;
    for (let i = 0; i < items.length; i++) {
      if (done[i]) continue;
      const it = items[i];
      const df = (it.a - hx) ** 2 + (it.y - hy) ** 2;
      if (df < bd) {
        bd = df;
        bi = i;
        bRev = false;
      }
      if (bidi) {
        const dr = (it.b - hx) ** 2 + (it.y - hy) ** 2;
        if (dr < bd) {
          bd = dr;
          bi = i;
          bRev = true;
        }
      }
    }
    if (bi < 0) break;
    done[bi] = 1;
    const it = items[bi];
    // Umgekehrt gefahren: Koordinaten spiegeln (Anfang bleibt links), Kanten-Flags tauschen
    const sx = bRev ? -1 : 1;
    // Scan-Versatz in Fahrtrichtung (im gespiegelten System immer +x)
    const sh = o.shift && Number.isFinite(o.shift) ? o.shift : 0;
    const a = (bRev ? -it.b : it.a) + sh,
      b = (bRev ? -it.a : it.b) + sh;
    const so = bRev ? it.eo : it.so,
      eo = bRev ? it.so : it.eo;
    mv.push(sx * (a - ov), it.y, gapF, 0, layer, MOVE_TRAVEL, sub);
    mv.push(sx * a, it.y, F, 0, layer, MOVE_TRAVEL, sub);
    scanRunPush(mv, F, sx, it.y, a, b, it.s, layer, sub, ramp, so, eo);
    mv.push(sx * (b + ov), it.y, F, 0, layer, MOVE_TRAVEL, sub);
    hx = sx * b;
    hy = it.y;
  }
}

/** Füllen: Zeilen im Abstand interval über alle geschlossenen Formen (gerade-ungerade-Regel).
 *  Jeder Lauf merkt sich, ob Anfang/Ende an einer Außenkante liegen (für die Füllmodus-Rampe). */
export function fillLines(polys: Poly[], interval: number, s: number): { y: number; runs: Run[] }[] {
  markHoles(polys);
  const edges: [number, number, number, number, boolean][] = []; // ymin, ymax, x bei ymin, dx/dy, Lochkante?
  const b = emptyBox();
  for (const p of polys) {
    if (!p.closed) continue;
    const n = p.pts.length;
    for (let i = 0; i < n; i++) {
      const a = p.pts[i],
        c = p.pts[(i + 1) % n];
      addPt(b, a.x, a.y);
      if (a.y === c.y) continue;
      const [lo, hi] = a.y < c.y ? [a, c] : [c, a];
      edges.push([lo.y, hi.y, lo.x, (hi.x - lo.x) / (hi.y - lo.y), !!p.hole]);
    }
  }
  if (!edges.length) return [];
  edges.sort((e, f) => e[0] - f[0]);
  const out: { y: number; runs: Run[] }[] = [];
  let next = 0;
  let active: [number, number, number, number, boolean][] = [];
  // Zeilen ab der unteren Kante, um ein halbes Intervall versetzt
  for (let y = b.y0 + interval / 2; y < b.y1; y += interval) {
    while (next < edges.length && edges[next][0] <= y) active.push(edges[next++]);
    active = active.filter((e) => e[1] > y);
    const xs = active.map((e) => [e[2] + (y - e[0]) * e[3], !e[4]] as [number, boolean]).sort((p, q) => p[0] - q[0]);
    const runs: Run[] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1][0] - xs[i][0] < 1e-4) continue;
      const last = runs[runs.length - 1];
      if (last && xs[i][0] - last[1] < 1e-4) {
        last[1] = xs[i + 1][0];
        last[4] = xs[i + 1][1];
      } else runs.push([xs[i][0], xs[i + 1][0], s, xs[i][1], xs[i + 1][1]]);
    }
    out.push({ y, runs });
  }
  return out;
}

/**
 * Bildzeilen: Ausgabepunkte des geditherten Bildes je Zeile zu Läufen gleicher Leistung zusammenfassen.
 * In der Desktop-App rechnet das der Rust-Kern (src-tauri/core/src/raster.rs, scan_lines) nach denselben Regeln.
 */
export async function imageLines(shape: ImageShape, world: Mat, toOut: Mat, L: ImageOutput): Promise<{ y: number; runs: Run[] }[] | null> {
  const { cols, rows } = outputGrid(shape, world, L.interval);
  const M = mul(toOut, world); // lokal (mm) → Ausgabe
  const IM = inv(M);
  const packed = await nativeScanLines(shape, L, cols, rows, M, IM);
  if (packed) return unpackLines(packed);
  // Browser (ohne Rust-Kern)
  const v = processImage(shape, L, cols, rows, M);
  const edited = shape.edit !== undefined ? imageRasterGeometry(shape) : undefined;
  const clipQuad = edited?.order === 'perspectiveFirst'
    ? [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }].map(p => {
      const q = edited.geometry.sourceToLocal(p);
      if (!q) throw new ImageProcessingError('geometry', 'Invalid full perspective vertex');
      return q;
    }) : undefined;
  const rounded = shape.edit?.cornerRadii?.some(r => r > 0) ? resolveImageContour(shape, M) : null;
  if (rounded && !rounded.ok) throw new ImageProcessingError('geometry', 'Invalid rounded image contour');
  return v && scanLines(v, shape.w, shape.h, L, cols, rows, M, IM,
    edited && { ...edited, clipQuad, rounded: rounded?.ok ? rounded.contour : undefined });
}

/** Rasterzeilen aus dem Rust-Kern: je Zeile y, Anzahl der Läufe, dann x0, x1, s je Lauf */
function unpackLines(p: Float64Array): { y: number; runs: Run[] }[] {
  const out: { y: number; runs: Run[] }[] = [];
  for (let i = 0; i < p.length; ) {
    const y = p[i],
      n = p[i + 1];
    i += 2;
    const runs: Run[] = new Array(n);
    for (let k = 0; k < n; k++, i += 3) runs[k] = [p[i], p[i + 1], p[i + 2]];
    out.push({ y, runs });
  }
  return out;
}

/** Rasterzeilen aus dem verarbeiteten Bild v (cols × rows) der Größe w × h mm; M: lokal → Ausgabe, IM: Umkehrung */
export function scanLines(v: Uint8Array | Uint8ClampedArray, w: number, h: number, L: ImageOutput, cols: number, rows: number, M: Mat, IM: Mat,
  edited?: Pick<ReturnType<typeof imageRasterGeometry>, 'bounds' | 'quad'> & {
    clipQuad?: readonly Pt[]; rounded?: Pick<ImageContour, 'rowSpan'>;
  }): { y: number; runs: Run[] }[] {
  const b = emptyBox();
  const quad = (edited?.quad ?? [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }])
    .map(p => apply(M, p.x, p.y));
  const clipQuad = edited?.clipQuad?.map(p => apply(M, p.x, p.y));
  if (edited && [...quad, ...(clipQuad ?? [])].some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
    throw new ImageProcessingError('geometry', 'Invalid transformed image vertex');
  }
  for (const q of quad) {
    addPt(b, q.x, q.y);
  }
  // Achsparallel: genau ein Abtastpunkt pro Ausgabepunkt; gedreht: Raster im Zeilenabstand
  const aligned = Math.abs(M[1]) < 1e-9 && Math.abs(M[2]) < 1e-9;
  const stepX = aligned ? (b.x1 - b.x0) / cols : L.interval;
  const stepY = aligned ? (b.y1 - b.y0) / rows : L.interval;
  const nx = Math.max(1, Math.round((b.x1 - b.x0) / stepX)),
    ny = Math.max(1, Math.round((b.y1 - b.y0) / stepY));
  const gray = isGrayMode(L.dither);
  const pmax = L.power / 100,
    pmin = Math.min(L.minPower, L.power) / 100;
  const out: { y: number; runs: Run[] }[] = [];
  for (let j = 0; j < ny; j++) {
    const y = b.y0 + (j + 0.5) * stepY;
    // Convex visible polygon: clip whole powered segments, not only their
    // sample centers. Pixel filtering alone could burn past a slanted edge.
    let span = edited ? imageRowSpan(quad, y) : null;
    if (clipQuad && span) {
      // Intersect row spans, not bounding boxes: the convex intersection can
      // have up to eight vertices, while the raster grid/phase stays unchanged.
      const clip = imageRowSpan(clipQuad, y);
      span = clip ? [Math.max(span[0], clip[0]), Math.min(span[1], clip[1])] : null;
      if (span && span[0] >= span[1]) span = null;
    }
    if (edited?.rounded && span) {
      const round = edited.rounded.rowSpan(y);
      span = round ? [Math.max(span[0], round[0]), Math.min(span[1], round[1])] : null;
      if (span && span[0] >= span[1]) span = null;
    }
    const runs: Run[] = [];
    let cur: Run | null = null;
    // Retain the original grid phase and edge samples, but avoid transforming
    // empty bounding-box columns (especially thin, rotated images).
    const sampleSpan = edited ? span : imageRowSpan(quad, y);
    const first = sampleSpan ? Math.max(0, Math.floor((sampleSpan[0] - b.x0) / stepX) - 1) : 0;
    const end = sampleSpan ? Math.min(nx, Math.ceil((sampleSpan[1] - b.x0) / stepX) + 1) : edited ? 0 : nx;
    for (let k = first; k < end; k++) {
      const x = b.x0 + (k + 0.5) * stepX;
      const q = apply(IM, x, y);
      const c = Math.floor(((q.x - (edited?.bounds.x ?? 0)) / (edited?.bounds.width ?? w)) * cols),
        r = Math.floor(((q.y - (edited?.bounds.y ?? 0)) / (edited?.bounds.height ?? h)) * rows);
      let s = 0;
      if (c >= 0 && c < cols && r >= 0 && r < rows && (!edited || (span && x >= span[0] && x <= span[1]))) {
        const val = v[r * cols + c];
        if (gray) s = val >= 255 ? 0 : Math.round((pmin + (pmax - pmin) * (1 - val / 255)) * 1000) / 1000;
        else s = val < 128 ? pmax : 0;
      }
      const xa = b.x0 + k * stepX,
        xb = xa + stepX;
      if (cur && cur[2] === s && Math.abs(cur[1] - xa) < 1e-9) cur[1] = xb;
      else {
        if (cur && cur[2] > 0) runs.push(cur);
        cur = [xa, xb, s];
      }
    }
    if (cur && cur[2] > 0) runs.push(cur);
    out.push({ y, runs: edited ? runs.flatMap(([a, z, s]): Run[] => {
      if (!span) return [];
      const x0 = Math.max(a, span[0]), x1 = Math.min(z, span[1]);
      return x1 > x0 ? [[x0, x1, s]] : [];
    }) : runs });
  }
  return out;
}

function imageRowSpan(quad: Pt[], y: number): [number, number] | null {
  const xs: number[] = [];
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i], b = quad[(i + 1) % quad.length];
    if ((a.y <= y && y < b.y) || (b.y <= y && y < a.y)) {
      xs.push(a.x + (b.x - a.x) * ((y - a.y) / (b.y - a.y)));
    }
  }
  return xs.length >= 2 ? [Math.min(...xs), Math.max(...xs)] : null;
}

/** Formen um den Ursprung drehen (Winkel in rad) */
export function rotatePolys(polys: Poly[], a: number): Poly[] {
  if (!a) return polys;
  const c = Math.cos(a),
    s = Math.sin(a);
  return polys.map((p) => ({ ...p, pts: p.pts.map((q) => ({ x: q.x * c - q.y * s, y: q.x * s + q.y * c })) }));
}
