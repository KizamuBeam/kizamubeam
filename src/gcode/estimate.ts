// Runtime estimate like the GRBL/FluidNC planner.
import { dwellSeconds } from './dwell';
import { type Device } from './device';
import { Moves } from './moves';

// ---------- Laufzeit ----------

export interface Estimate {
  /** Endzeit jeder Bewegung in Sekunden */
  t: Float64Array;
  total: number;
  cutLength: number;
  rapidLength: number;
  /** false für Firmware ohne Schnittpausen; ältere Schätzungen enthalten Pausen. */
  dwellIncluded?: boolean;
}


/**
 * Laufzeitschätzung wie im Bahnplaner von GRBL/FluidNC: Übergangsgeschwindigkeit an Ecken
 * aus der Junction Deviation, Rückwärts- und Vorwärtsdurchlauf, Trapezprofil je Strecke.
 */
export function estimate(mv: Moves, d: Device): Estimate {
  const n = mv.n;
  const timing = { dwellIncluded: d.fw !== 'ruida' && d.fw !== 'plugin' };
  const a = Math.max(1, d.accel);
  const rapid = Math.max(1, d.rapid) / 60;
  const len = new Float64Array(n),
    vmax = new Float64Array(n),
    vj = new Float64Array(n + 1);
  let px = mv.x0,
    py = mv.y0,
    ux = 0,
    uy = 0,
    cutLength = 0,
    rapidLength = 0;
  for (let i = 0; i < n; i++) {
    const dx = mv.x[i] - px,
      dy = mv.y[i] - py;
    const l = Math.hypot(dx, dy);
    len[i] = l;
    vmax[i] = mv.f[i] > 0 ? Math.min(mv.f[i] / 60, rapid) : rapid;
    if (mv.f[i] > 0 && mv.s[i] > 0) cutLength += l;
    else rapidLength += l;
    if (l > 1e-9) {
      const nx = dx / l,
        ny = dy / l;
      // Wechsel zwischen Eilgang und Vorschub: FluidNC plant beides, behandeln wie eine Ecke
      if (i === 0 || (ux === 0 && uy === 0)) vj[i] = 0;
      else {
        const cos = -(ux * nx + uy * ny);
        if (cos > 0.999999) vj[i] = 0;
        else if (cos < -0.999999) vj[i] = Infinity;
        else {
          const sh = Math.sqrt(0.5 * (1 - cos));
          vj[i] = Math.sqrt((a * d.junction * sh) / (1 - sh));
        }
      }
      ux = nx;
      uy = ny;
    } else vj[i] = Infinity;
    px = mv.x[i];
    py = mv.y[i];
  }
  // v[i] = Geschwindigkeit am Anfang von Strecke i
  const v = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) v[i] = dwellSeconds(mv, i, timing) > 0 ? 0 : Math.min(vj[i], vmax[i], i > 0 ? vmax[i - 1] : 0);
  v[n] = 0;
  for (let i = n - 1; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * a * len[i]));
  for (let i = 0; i < n; i++) v[i + 1] = Math.min(v[i + 1], Math.sqrt(v[i] ** 2 + 2 * a * len[i]));
  const t = new Float64Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    // Pausen stehen vor der Bewegung (Start-/Endpause je Schnitt): echte Maschinenzeit,
    // daher Teil der Schätzung. Der Kopf steht, die Bewegung folgt erst danach.
    total += dwellSeconds(mv, i, timing);
    const l = len[i];
    if (l > 1e-9) {
      const v0 = v[i],
        v1 = v[i + 1],
        vc = vmax[i];
      const d1 = (vc * vc - v0 * v0) / (2 * a),
        d2 = (vc * vc - v1 * v1) / (2 * a);
      if (d1 + d2 > l) {
        const vp = Math.sqrt(Math.max(0, (2 * a * l + v0 * v0 + v1 * v1) / 2));
        total += Math.max(0, (vp - v0) / a) + Math.max(0, (vp - v1) / a);
      } else total += (vc - v0) / a + (vc - v1) / a + (l - d1 - d2) / vc;
    }
    t[i] = total;
  }
  // End-Pause am Jobende: keine Koordinate mehr danach, aber reale Maschinenzeit.
  total += dwellSeconds(mv, n, timing);
  return { t, total, cutLength, rapidLength, ...timing };
}

export function formatDuration(sec: number): string {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600),
    m = Math.floor((sec % 3600) / 60),
    s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')} h` : `${m}:${String(s).padStart(2, '0')} min`;
}
