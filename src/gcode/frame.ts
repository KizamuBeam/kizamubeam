// Frame, pointer and test fire commands.
import { Pt } from '../model';
import { type Device, FIRMWARES, outAxis, pointerShift, separateAxis, toMachine } from './device';
import { num, sValue } from './format';
import { type Job, Moves } from './moves';
import { machineMoves } from './rotary';
import { rotaryZero } from './output';

// ---------- Rahmen ----------

/** Rahmenfahrt um den Job: Rechteck oder Kontur (konvexe Hülle), wahlweise mit schwachem Laser */
export function frameGCode(job: Job, d: Device, contour: boolean, start?: Pt | null): { lines: string[]; returnAt: number | null } | null {
  const b = job.bounds;
  if (!b) return null;
  let pts: Pt[] =
    contour && job.hull.length >= 3
      ? job.hull
      : [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }];
  // Zeigerversatz (#213): In der Rotpunkt-Vorschau (Default) fährt der Kopf um −Offset, sodass der
  // Rotpunkt den Jobbereich abfährt (zeigt den echten Laserbereich). 'tool' fährt den Werkzeuglaser
  // (LightBurn-Verhalten, zugleich Kollisionsprüfung Kopf gegen Material/Spannpratzen).
  if (d.frameView !== 'tool') {
    const po = pointerShift(d);
    if (po.x || po.y) pts = pts.map((p) => ({ x: p.x - po.x, y: p.y - po.y }));
  }
  pts = [...pts, pts[0]];
  const fw = FIRMWARES[d.fw];
  const s = d.frameLaser ? sValue(d.framePower / 100, d) : 0;
  const raw = new Moves(job.moves.x0, job.moves.y0);
  raw.push(pts[0].x, pts[0].y, 0, 0, 0);
  for (let i = 1; i < pts.length; i++) raw.push(pts[i].x, pts[i].y, d.frameSpeed, 0, 0);
  const mv = machineMoves(raw, d, b).mv;
  const axis = outAxis(d);
  const out = ['G21', 'G90', ...rotaryZero(d), ...(d.frameLaser ? fw.frameOn : [])];
  let cf = -1,
    first = true;
  for (let i = 0; i < mv.n; i++) {
    const xy = `X${num(mv.x[i])} ${axis}${num(mv.y[i])}`;
    if (mv.f[i] === 0) {
      // Ruida has no rapid of its own for these moves: without F the link falls back to a fixed 100 mm/s
      out.push(d.fw === 'ruida' && d.rapid > 0 ? `G0 ${xy} F${Math.round(d.rapid)}` : `G0 ${xy}`);
      continue;
    }
    out.push(`G1 ${xy}${first ? ` S${s}` : ''}${mv.f[i] !== cf ? ` F${Math.round(mv.f[i])}` : ''}`);
    first = false;
    cf = mv.f[i];
  }
  const footer = fw.footer.filter((l) => l !== 'M2' || fw.runsOnM2);
  let returnAt: number | null = null;
  // Ruida runs unlit frames as monitored moves. The powered binary path uses a
  // different coordinate basis and cannot confirm the individual moves.
  // Geräteeinstellung „Nach dem Rahmen zum Start zurückfahren“: aus = der Kopf bleibt an der ersten Ecke
  const back = d.frameReturn !== false;
  const nativeReturn = back && d.fw === 'ruida' && s === 0 && !separateAxis(d);
  const workReturn = back && d.fw !== 'ruida' && d.fw !== 'xtool' && start && Number.isFinite(start.x) && Number.isFinite(start.y);
  if (nativeReturn || workReturn) {
    if (footer[0] === 'M5') out.push(footer.shift()!);
    if (d.fw === 'marlin') out.push('M400');
    // Work coordinates are already in controller units; G92 makes an independent rotary's start zero.
    returnAt = out.length;
    // Ruida uses the marker index, capturing its own native position before moving.
    const to = nativeReturn ? null : toMachine(d, start!);
    out.push(to ? `G0 X${num(to.x)} ${axis}${num(separateAxis(d) ? 0 : to.y)}` : 'G0');
  }
  out.push(...footer);
  return { lines: out, returnAt };
}

/**
 * Laserpunkt zum Zielen (z. B. auf Passermarken): Laser mit sehr kleiner Leistung im Stand einschalten bzw. aus.
 * GRBL/grblHAL/FluidNC feuern im Laser-Modus nur im Modus G1 und mit M3 (konstante Leistung) auch ohne Bewegung,
 * Marlin feuert mit M3 sofort, Smoothieware hat dafür den Befehl „fire“.
 */
export function pointerGCode(d: Device, on: boolean, percent: number): string[] {
  const p = Math.max(0, Math.min(10, percent));
  if (d.fw === 'smoothie') return on ? [`fire ${num(p)}`] : ['fire off'];
  if (!on) return ['M5'];
  const s = sValue(p / 100, d);
  if (d.fw === 'marlin') return [`M3 S${s}`];
  return ['G1 F1000', `M3 S${s}`];
}

/** Testfeuer im Bewegen-Fenster: Leistung in % (0 … 100, Aufrufer muss auf fireMaxPower begrenzen). */
export function fireLines(d: Device, percent: number): string[] {
  // Smoothieware's manual fire command takes percent, unlike its G-code S scale (0 … 1).
  if (d.fw === 'smoothie') return [`fire ${num(Math.floor(Math.max(0, Math.min(100, percent)) * 1000) / 1000)}`];
  // Rounding up could exceed the device's Fire power cap (e.g. 1% of Marlin S255).
  const s = sValue(percent / 100, d, Math.floor);
  if (d.fw === 'marlin') return [`M3 S${s}`];
  return ['G1 F1000', `M3 S${s}`];
}
