// Moves for rotary output and jogging commands.
import { type Device, FIRMWARES, grblJog, originFlip, rotaryOn, rotaryScale, taperOn, toMachine } from './device';
import { num } from './format';
import { type Box, MOVE_TRAVEL, Moves } from './moves';

/** Größte Abweichung der Ausgabe von der Sollkurve beim Unterteilen gerader Strecken (mm auf der Oberfläche) */
const TAPER_TOL = 0.01;

/**
 * Bewegungen für die Ausgabe mit Drehachse. Y (Weg auf der Oberfläche) wird in Achsweg umgerechnet;
 * am Y-Anschluss bleibt der Startpunkt, wo er ist, eine eigene Achse beginnt bei 0.
 * Der Vorschub wird je Bewegung so angepasst, dass die Geschwindigkeit auf der Oberfläche stimmt
 * (die Steuerung rechnet F über X und den Achsweg). Ohne Drehachse kommen die Bewegungen unverändert zurück.
 *
 * Konisch (taper): Der Durchmesser D(x) wächst linear über die Breite des Jobs (box). Damit die Gravur überall
 * maßhaltig ist, dreht ein mm auf der Oberfläche um 1 / (π·D(x)) Umdrehungen, gerechnet ab der Mitte des Jobs
 * in Y (diese Linie bleibt gerade). Walzen treiben das Objekt am dickeren Ende an. Weil die Umrechnung von X
 * abhängt, werden Strecken entlang X so unterteilt, dass die Ausgabe höchstens TAPER_TOL abweicht; t (Endzeit
 * jeder Bewegung) wird dabei mit aufgeteilt.
 */
export function rotaryMoves(mv: Moves, d: Device, box: Box | null = null, t?: Float64Array): { mv: Moves; t?: Float64Array } {
  if (!rotaryOn(d)) return { mv, t };
  const r = d.rotary;
  const k0 = rotaryScale(r);
  const ref = mv.y0,
    base = r.axis === 'Y' ? ref : 0;
  let kAt = (_x: number) => k0,
    yc = ref;
  if (taperOn(r)) {
    let x0 = box?.x0 ?? Infinity,
      x1 = box?.x1 ?? -Infinity;
    if (!box) for (let i = 0; i < mv.n; i++) (x0 = Math.min(x0, mv.x[i])), (x1 = Math.max(x1, mv.x[i]));
    if (!(x1 >= x0)) x0 = x1 = mv.x0;
    const big = Math.max(r.taperLeft, r.taperRight);
    // Walzen: am dicken Ende dreht das Objekt so weit wie die Walze, am dünnen Ende entsprechend weniger
    const c = (r.kind === 'roller' ? r.rollerDiam / big : 1) * Math.PI;
    const sign = r.mirror ? -1 : 1;
    kAt = (x: number) => {
      const u = x1 > x0 ? Math.min(1, Math.max(0, (x - x0) / (x1 - x0))) : 0.5;
      return (sign * r.perRev) / (c * (r.taperLeft + (r.taperRight - r.taperLeft) * u));
    };
    yc = box ? (box.y0 + box.y1) / 2 : ref;
  }
  const zero = (ref - yc) * kAt(mv.x0);
  const map = (x: number, y: number) => base + (y - yc) * kAt(x) - zero;
  const tapered = taperOn(r);
  const out = new Moves(mv.x0, map(mv.x0, mv.y0));
  const tt: number[] = [];
  let px = mv.x0,
    py = mv.y0,
    pa = out.y0,
    pt = 0;
  const emit = (x: number, y: number, a: number, f: number, s: number, layer: number, cls: number, sub = -1, dw = 0, dws = 0, outgoing = 0) => {
    const dx = x - px,
      l = Math.hypot(dx, y - py);
    if (f > 0 && l > 1e-9) f = Math.max(1, Math.round((f * Math.hypot(dx, a - pa)) / l));
    out.push(x, a, f, s, layer, cls, sub);
    // Pausen sitzen nur auf Eilgang-Bewegungen (nie aufgespalten); beim Aufspalten trägt das erste Stück.
    out.dwell[out.n - 1] = dw;
    out.dwellS[out.n - 1] = dws;
    out.dwellOutgoing[out.n - 1] = outgoing;
    px = x;
    py = y;
    pa = a;
  };
  for (let i = 0; i < mv.n; i++) {
    const x = mv.x[i],
      y = mv.y[i],
      ti = t ? t[i] : 0;
    const sx = px,
      sy = py;
    let n = 1;
    if (tapered && mv.f[i] > 0) {
      // Abweichung in der Mitte jedes Stücks, umgerechnet auf mm der Oberfläche; sie fällt etwa mit n²
      const at = (u: number) => sx + (x - sx) * u;
      const worst = (n: number) => {
        let e = 0;
        for (let j = 0; j < n; j++) {
          const u0 = j / n,
            u1 = (j + 1) / n,
            um = (u0 + u1) / 2;
          const ym = sy + (y - sy) * um;
          e = Math.max(e, Math.abs(map(at(um), ym) - (map(at(u0), sy + (y - sy) * u0) + map(at(u1), sy + (y - sy) * u1)) / 2) / Math.abs(kAt(at(um))));
        }
        return e;
      };
      const e1 = worst(1);
      if (e1 > TAPER_TOL) {
        n = Math.min(1000, Math.ceil(Math.sqrt(e1 / TAPER_TOL)));
        while (n < 1000 && worst(n) > TAPER_TOL) n = Math.min(1000, Math.ceil(n * 1.25));
      }
    }
    out.zCur = mv.z[i];
    const code = mv.code.get(i);
    if (code) out.code.set(out.n, code);
    // Beim Aufspalten (nur f > 0) trägt das erste Teilstück die Pause; Eilgang wird nie aufgespalten.
    let carried = false;
    for (let j = 1; j <= n; j++) {
      const u = j / n,
        qx = sx + (x - sx) * u,
        qy = sy + (y - sy) * u;
      emit(qx, qy, map(qx, qy), mv.f[i], mv.s[i], mv.layer[i], mv.cls ? mv.cls[i] : MOVE_TRAVEL, mv.sub ? mv.sub[i] : -1, carried ? 0 : mv.dwell[i], carried ? 0 : mv.dwellS[i], carried ? 0 : mv.dwellOutgoing[i]);
      carried = true;
      tt.push(pt + (ti - pt) * u);
    }
    pt = ti;
  }
  // Die End-Pause gehört ans Jobende, nicht an eine Koordinate: Transformation erhält sie
  out.dwellTrailing = mv.dwellTrailing;
  out.codeEnd = mv.codeEnd;
  return { mv: out, t: t ? Float64Array.from(tt) : undefined };
}

/**
 * Moves as the controller counts them: rotary conversion, then mirrored for a machine zero in another corner
 * (#681, originFlip). Every G-code writer (TypeScript and Rust core) and the frame take their moves from here.
 */
export function machineMoves(mv: Moves, d: Device, box: Box | null = null, t?: Float64Array): { mv: Moves; t?: Float64Array } {
  const r = rotaryMoves(mv, d, box, t);
  const [fx, fy] = originFlip(d);
  if (!fx && !fy) return r;
  const src = r.mv;
  // A shallow copy: the job's own moves stay in app coordinates (preview, bounds, estimate)
  const out: Moves = Object.assign(Object.create(Object.getPrototypeOf(src)), src);
  out.x = Float64Array.from(src.x);
  out.y = Float64Array.from(src.y);
  for (let i = 0; i < src.n; i++) {
    if (fx) out.x[i] = d.bedW - src.x[i];
    if (fy) out.y[i] = d.bedH - src.y[i];
  }
  const p0 = toMachine(d, { x: src.x0, y: src.y0 });
  out.x0 = p0.x;
  out.y0 = p0.y;
  return { mv: out, t: r.t };
}

/** Relative step in app directions → in the controller's directions (#681) */
function flipStep(d: Device, dx: number, dy: number): [number, number] {
  const [fx, fy] = originFlip(d);
  return [fx ? -dx : dx, fy ? -dy : dy];
}

/** Relatives Verfahren um dx, dy mm (Oberfläche); mit Drehachse geht dy auf die Drehachse, f gilt für die Oberfläche */
export function jogLines(d: Device, dx: number, dy: number, f: number): string[] {
  const fw = FIRMWARES[d.fw];
  [dx, dy] = flipStep(d, dx, dy);
  if (!rotaryOn(d)) return fw.jog(dx, dy, f);
  const k = rotaryScale(d.rotary);
  const l = Math.hypot(dx, dy);
  return fw.jog(dx, dy * k, l > 0 ? (f * Math.hypot(dx, dy * k)) / l : f, d.rotary.axis);
}

/** Z relativ verfahren (Bewegen-Fenster); nutzt denselben Jog-Befehl wie XY, nur mit Z-Buchstabe */
export function zJogLines(d: Device, dz: number, f: number): string[] {
  return FIRMWARES[d.fw].jog(0, dz, f, 'Z');
}

/** Hold-to-Jog wird nur unterstützt, wenn die Firmware $J-Joggen nutzt und per Jog-Cancel (0x85) abbricht.
 *  Bei anderen Firmwares bleibt es beim Einzelschritt pro Klick (heutiges Verhalten). */
export function jogHoldSupported(d: Device): boolean {
  // Ruida and driver plugins only translate the $J line: they get the long move as a whole, and 0x85 does not end it
  if (d.fw === 'ruida' || d.fw === 'plugin') return false;
  return FIRMWARES[d.fw].jog === grblJog;
}

/** Langer $J-Vorschub für Hold-to-Jog: Schrittweite mal Faktor, Drehachse wie jogLines skaliert.
 *  Gibt relative Zeilen zurück; der Abbruch erfolgt separat per Jog-Cancel (0x85). */
export function jogHoldLines(d: Device, dx: number, dy: number, f: number, factor = 20): string[] {
  if (!jogHoldSupported(d)) return jogLines(d, dx, dy, f);
  const fw = FIRMWARES[d.fw];
  [dx, dy] = flipStep(d, dx, dy);
  if (!rotaryOn(d)) return fw.jog(dx * factor, dy * factor, f);
  const k = rotaryScale(d.rotary);
  const l = Math.hypot(dx, dy * k);
  return fw.jog(dx * factor, dy * k * factor, l > 0 ? (f * Math.hypot(dx * factor, dy * k * factor)) / l : f, d.rotary.axis);
}

/** Absolut an eine Werkstückposition fahren (Laser zur Klickposition). y = null lässt Y stehen (z. B. mit Drehachse).
 *  GRBL-Familie über $J (Soft-Limits, Abbruch mit Jog-Cancel), xTool über G1 S0 mit M2 (führt Bewegungen erst nach dem Programmende aus), sonst G0 in G90. */
export function jogToLines(d: Device, x: number, y: number | null, f: number): string[] {
  const fw = FIRMWARES[d.fw];
  const p = toMachine(d, { x, y: y ?? 0 });
  x = p.x;
  if (y !== null) y = p.y;
  const axes = `X${num(x)}${y === null ? '' : ` Y${num(y)}`}`;
  if (fw.jog === grblJog) return [`$J=G90 G21 ${axes} F${Math.round(f)}`];
  if (fw.runsOnM2) return ['G90', `G1 ${axes} F${Math.round(f)} S0`, 'M2'];
  return ['G90', `G0 ${axes} F${Math.round(f)}`];
}

/** Rapid move to absolute coordinates as the controller counts them (e.g. `X0 Y0`, its zero); xTool also needs M2 before it moves */
export function moveLines(d: Device, axes: string): string[] {
  return FIRMWARES[d.fw].runsOnM2 ? [`G0 ${axes}`, 'M2'] : [`G0 ${axes}`];
}

/** Rapid move to a position in app coordinates (work area front left = 0, 0), mirrored for the controller's origin (#681) */
export function moveToLines(d: Device, x: number, y: number): string[] {
  const p = toMachine(d, { x, y });
  return moveLines(d, `X${p.x.toFixed(3)} Y${p.y.toFixed(3)}`);
}

/** Testdrehung: das Objekt einmal ganz herumdrehen (bei Walzen hängt das vom Objektdurchmesser ab) */
export function rotaryTestLines(d: Device, speed = 1500): string[] {
  return jogLines(d, 0, Math.PI * d.rotary.objectDiam, speed);
}
