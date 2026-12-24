// Emitting one layer entry of a job (line, fill, image, effect).
import { CutSettings, FillOrder, Layer, Mat, SubLayer, cleanEffect } from '../model';
import { type WeightedPath, boundsOfRings, clipFillPaths, effectFillSource, effectModulation, modStep, orderFillPaths, powerAlong } from '../effectFill';
import { boxesOf, containsStrict } from '../polyTopology';
import { t } from '../i18n';
import { contourPath, lineCuts, rampPath } from './cutpath';
import { type ScanOffset, scanOffsetAt } from './device';
import { type Poly } from './geometry';
import { fillRegions, islandPolys, offsetFillRings, unionIslands } from './kerf';
import { MOVE_CUT, MOVE_ENGRAVE, MOVE_TRAVEL, Moves, firstLaserMove } from './moves';
import { type OrderOpts, orderPolys } from './order';
import { type FillRamp, emitFloodScanlines, emitScanlines, fillLines, rotatePolys } from './scan';

// ---------- Job berechnen ----------

export const FLIP = (h: number): Mat => [1, 0, 0, -1, 0, h];

/** Eine Bearbeitung eines Layers: der Layer selbst oder ein Sub-Layer, mit ursprünglichem Sublayer-Index */
export type CutEntry = Omit<CutSettings, 'air' | 'look' | 'sub'>;
type EntryWithSub = { e: CutEntry; sub: number };

/** Bearbeitungen eines Layers in Ausgabereihenfolge: der Layer selbst, dann eingeschaltete Sub-Layer. Durchgänge laufen pro Bearbeitung (#218): Jede Entry beendet ihre eigenen passes, bevor die nächste startet; es gibt keinen globalen Repeat. */
export const entriesOf = (L: Layer): EntryWithSub[] => [
  { e: L, sub: -1 },
  ...(L.sub ?? []).map((s: SubLayer, i: number) => ({ e: s as CutEntry, sub: i })).filter((x) => (x.e as SubLayer).output),
];

/** Manuelle Reihenfolge (Issue #153): zählt innere Formen, deren äußere Form früher geschnitten wird.
 * Manuell = Stapel-/Dokumentreihenfolge (alle drei Optimierungen aus); `containsStrict` aus dem Topologie-Modul (#219). */
export function countManualViolations(polys: Poly[]): number {
  if (polys.length < 2) return 0;
  const boxes = boxesOf(polys);
  let n = 0;
  for (let j = 0; j < polys.length; j++) {
    if (!polys[j].closed) continue;
    for (let i = 0; i < j; i++) {
      // deckungsgleiche Konturen (gleicher Rahmen) sind Doppellinien, kein innen/außen (#221)
      const a = boxes[i],
        b = boxes[j];
      if (a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1) continue;
      if (containsStrict(polys, boxes, j, i)) {
        n++;
        break;
      }
    }
  }
  return n;
}

/** Bewegungen einer Bearbeitung; pass(p) setzt vor jedem Durchgang den Z-Versatz */
/** Effect fill (#639) of one operation, computed before emitEntry: clipped paths and the power along them */
export interface EffectPrepared {
  paths: WeightedPath[];
  mod: ((x: number, y: number, len: number) => number) | null;
  step: number;
}

/**
 * Ask the fill pattern for the paths of an effect fill. null when no pattern can answer (no source, a missing or
 * failing plugin): the warning says so and the operation is filled line by line instead.
 */
export async function prepareEffect(e: CutEntry, polys: Poly[], warnings: string[]): Promise<EffectPrepared | null> {
  const ef = cleanEffect(e.effect);
  const islands = unionIslands(polys);
  if (!islands.length) return { paths: [], mod: null, step: 1 };
  const src = effectFillSource();
  if (!src) {
    warnings.push(t('Effektfüllungen sind hier nicht verfügbar; der Layer wird zeilenweise gefüllt.'));
    return null;
  }
  const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
  const parts = islands.map((isl) => islandPolys(isl).map((p) => p.pts));
  const areas = parts.map((isl) => isl.map((ring) => ring.flatMap((q) => [r4(q.x), r4(q.y)])));
  const r = await src(ef.pattern, ef.params, { areas, interval: Math.max(0.01, e.interval), seed: ef.seed });
  if ('error' in r) {
    warnings.push(t('Effektfüllung: {message} Der Layer wird zeilenweise gefüllt.', { message: r.error }));
    return null;
  }
  const rings = parts.flat();
  const b = boundsOfRings(rings);
  return { paths: clipFillPaths(r.paths, rings), mod: effectModulation(ef, b), step: modStep(ef, b) };
}

export function emitEntry(mv: Moves, e: CutEntry, polys: Poly[], li: number, si: number, flip: { v: boolean }, pass: (p: number) => void, ord: OrderOpts, travel?: number, scanOff?: ScanOffset, effect?: EffectPrepared | null) {
  const s = e.power / 100;
  const passes = Math.max(1, e.passes);
  // Geplanter Laserstart je Bahn/Block: erster Laser-Ein-Punkt im frisch erzeugten Movements-Bereich [from, mv.n)
  const captureStart = (from: number) => {
    if (!mv.captureStarts) return;
    const i = firstLaserMove(mv, from, mv.n);
    if (i >= 0) mv.starts.push(i);
  };
  if (e.mode === 'fill' && e.fillStyle === 'effect' && effect) {
    // Effect fill: follow the pattern's paths, nearest first; the power varies between min and max power when the
    // pattern weights it or the layer modulates it (otherwise max power, like the other fills)
    const sMin = Math.min(s, Math.max(0, e.minPower) / 100);
    const paths = orderFillPaths(effect.paths, { x: mv.lastX(), y: mv.lastY() });
    for (let p = 0; p < passes; p++) {
      pass(p);
      const len = { v: 0 };
      for (const path of paths) {
        const { pts, s: ps } = powerAlong(path, sMin, s, effect.mod, effect.step, len);
        const from = mv.n;
        mv.push(pts[0].x, pts[0].y, 0, 0, li, MOVE_TRAVEL, si);
        for (let i = 1; i < pts.length; i++) mv.push(pts[i].x, pts[i].y, e.speed, ps[i - 1], li, ps[i - 1] > 0 ? MOVE_ENGRAVE : MOVE_TRAVEL, si);
        captureStart(from);
      }
    }
    return;
  }
  if (e.mode === 'fill' && e.fillStyle === 'offset') {
    const rings = offsetFillRings(polys, Math.max(0.01, e.interval), { x: mv.lastX(), y: mv.lastY() }, e.maxRings);
    for (let p = 0; p < passes; p++) {
      pass(p);
      for (const r of rings) {
        const from = mv.n;
        mv.push(r.pts[0].x, r.pts[0].y, 0, 0, li, MOVE_TRAVEL, si);
        for (let i = 1; i < r.pts.length; i++) mv.push(r.pts[i].x, r.pts[i].y, e.speed, s, li, s > 0 ? MOVE_ENGRAVE : MOVE_TRAVEL, si);
        if (r.closed) mv.push(r.pts[0].x, r.pts[0].y, e.speed, s, li, s > 0 ? MOVE_ENGRAVE : MOVE_TRAVEL, si);
        captureStart(from);
      }
    }
    return;
  }
  if (e.mode === 'fill') {
    // Zeilen im gedrehten System berechnen und beim Ausgeben zurückdrehen; Kreuzschraffur = zweite Richtung um 90° versetzt
    const angles = [e.angle, ...(e.crossHatch ? [e.angle + 90] : [])].map((a) => (a * Math.PI) / 180);
    // Flutfüllung plant eigene Pfade (nächster-zuerst) und füllt immer Form für Form.
    const order: FillOrder = e.floodFill ? 'shape' : (e.fillOrder ?? 'all');
    const ov = (e.overscanOn === false ? 0 : Math.max(0, e.overscan) / 100) * (e.speed / 60);
    const ramp: FillRamp | undefined =
      e.ramp.enabled && e.ramp.inFill && e.ramp.length > 0 && e.minPower < e.power
        ? { length: e.ramp.length, sMin: Math.max(0, e.minPower) / 100, outer: e.ramp.outerEdge }
        : undefined;
    const opt = { speed: e.speed, bidirectional: e.bidirectional, overscan: ov, layer: li, sub: si, travel, shift: scanOffsetAt(scanOff, e.speed) };
    if (order === 'all' && !ramp) {
      // Unveränderter Pfad: byte-identisch zu bisher
      const sets = angles.map((a) => ({ a, lines: fillLines(rotatePolys(polys, -a), Math.max(0.01, e.interval), s) }));
      for (let p = 0; p < passes; p++) {
        pass(p);
        for (const st of sets) {
          const from = mv.n;
          emitScanlines(mv, st.lines, { ...opt, angle: st.a }, flip);
          captureStart(from);
        }
      }
      return;
    }
    // Regionen füllen: nächste zuerst ab Kopfposition; der Richtungs-Flip läuft über Regionen
    // weiter (durchgehend, ohne Regel — LightBurn-Parität).
    const regions = fillRegions(polys, order);
    const anchor = (r: Poly[]) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of r) for (const q of p.pts) {
        if (q.x < x0) x0 = q.x;
        if (q.y < y0) y0 = q.y;
        if (q.x > x1) x1 = q.x;
        if (q.y > y1) y1 = q.y;
      }
      return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    };
    for (let p = 0; p < passes; p++) {
      pass(p);
      let cur = { x: mv.lastX(), y: mv.lastY() };
      const done = new Uint8Array(regions.length);
      for (let k = 0; k < regions.length; k++) {
        let bi = -1,
          bd = Infinity;
        for (let i = 0; i < regions.length; i++) {
          if (done[i] || !regions[i].length) continue;
          const a = anchor(regions[i]);
          const d = (a.x - cur.x) ** 2 + (a.y - cur.y) ** 2;
          if (d < bd) [bd, bi] = [d, i];
        }
        if (bi < 0) break;
        done[bi] = 1;
        for (const a of angles) {
          const lines = fillLines(rotatePolys(regions[bi], -a), Math.max(0.01, e.interval), s);
          const from = mv.n;
          if (e.floodFill) emitFloodScanlines(mv, lines, { ...opt, angle: a }, ramp);
          else emitScanlines(mv, lines, { ...opt, angle: a }, flip, ramp);
          captureStart(from);
        }
        cur = anchor(regions[bi]);
      }
    }
    return;
  }
  const { cuts, lead } = lineCuts(polys, e);
  const ramp = e.ramp.enabled && e.ramp.length > 0 && e.minPower < e.power ? e.ramp : null;
  const sMin = Math.max(0, e.minPower) / 100;
  // Start-/End-Pause je Schnitt (#153-Phasenplan): Start hängt an der ersten Schnittbewegung (nach der
  // Anfahrbewegung), Ende an der folgenden Verfahrbewegung — bzw. ans Jobende, wenn keine mehr kommt.
  const dw = e.dwell ?? { start: 0, end: 0, cutThrough: false, power: 0 };
  const startSec = Number.isFinite(dw.start) ? Math.min(60000, Math.max(0, dw.start)) / 1000 : 0;
  const endSec = Number.isFinite(dw.end) ? Math.min(60000, Math.max(0, dw.end)) / 1000 : 0;
  const pwRaw = dw.power ?? 0;
  const pierce = dw.cutThrough && Number.isFinite(pwRaw) ? Math.min(1, Math.max(0, pwRaw) / 100) : 0;
  // Stegleistung: 0 = Laser aus wie bisher, darüber reduzierter Schnitt auf den Stegen (Markierung 2)
  const tpRaw = e.tabs.tabPower ?? 0;
  const tabP = Number.isFinite(tpRaw) ? Math.min(1, Math.max(0, tpRaw / 100)) : 0;
  for (let p = 0; p < passes; p++) {
    pass(p);
    const order = ord.innerFirst || ord.travel || ord.group || ord.cornerStart || ord.dirOrder !== 'none' || ord.bestStart || ord.bestDirection || ord.lessTurns ? orderPolys(cuts, { x: mv.lastX(), y: mv.lastY() }, ord) : cuts;
    for (const poly of order) {
      const path = contourPath(poly, lead, tabP > 0);
      if (path.pts.length < 2) continue;
      // Die Anfahrbewegung übernimmt per push() automatisch eine ausstehende End-Pause der Vorkontur.
      mv.push(path.pts[0].x, path.pts[0].y, 0, 0, li, MOVE_TRAVEL, si);
      const cutAt = mv.n;
      if (ramp) {
        const r = rampPath(path, s, sMin, ramp);
        for (let i = 1; i < r.pts.length; i++) { const rs = r.s[i - 1]; const pw = rs < 0 ? s * tabP : rs; mv.push(r.pts[i].x, r.pts[i].y, e.speed, pw, li, pw > 0 ? MOVE_CUT : MOVE_TRAVEL, si); }
      } else for (let i = 1; i < path.pts.length; i++) { const o = path.off[i - 1]; const pw = o === 2 ? s * tabP : o ? 0 : s; mv.push(path.pts[i].x, path.pts[i].y, e.speed, pw, li, pw > 0 ? MOVE_CUT : MOVE_TRAVEL, si); }
      if (startSec > 0) {
        mv.dwell[cutAt] = startSec;
        mv.dwellS[cutAt] = pierce;
      }
      if (endSec > 0) mv.dwellTrailing = { sec: endSec, s: 0 };
      // Ein Punkt je Schnitt: Stege/Perforationslücken derselben Bahn erzeugen keinen weiteren Punkt
      captureStart(cutAt);
    }
  }
}

/** Settings a line entry needs to build its cut contours (kerf is applied per object before this) */
