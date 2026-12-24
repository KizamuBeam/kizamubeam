// Move list of a job, bed check and the job types.
import { Doc, ImageLayer, Layer, Obj, Pt } from '../model';
import { type Device, rotaryOn } from './device';
import { type OrderOpts } from './order';

// ---------- Bewegungsliste ----------

/** Prozessart je Bewegung für die Vorschau: 0 = Verfahren, 1 = Gravieren, 2 = Schneiden */
export const MOVE_TRAVEL = 0;
export const MOVE_ENGRAVE = 1;
export const MOVE_CUT = 2;

/** Bewegungen als typisierte Felder (Rasterjobs haben schnell Hunderttausende davon). f = 0 bedeutet Eilgang. */
export class Moves {
  n = 0;
  x = new Float64Array(1024);
  y = new Float64Array(1024);
  /** Leistung 0 … 1 */
  s = new Float32Array(1024);
  /** Vorschub mm/min, 0 = Eilgang */
  f = new Float32Array(1024);
  /** Layer-Index; Int16, weil der Materialtest bis zu 400 eigene Testlayer anlegt */
  layer = new Int16Array(1024);
  /** Prozessart (MOVE_*), nur für die Vorschau; 0 bei Verfahrwegen */
  cls = new Uint8Array(1024);
  /** Sublayer-Index im Layer (L.sub), -1 = Hauptbearbeitung; reine Metadaten, keine Maschinenwirkung */
  sub = new Int16Array(1024).fill(-1);
  /** Z-Versatz in mm gegenüber der Höhe beim Start (positiv = Fokus tiefer), gilt ab dieser Bewegung */
  z = new Float32Array(1024);
  /** Z-Versatz für die folgenden push-Aufrufe */
  zCur = 0;
  /** Pause in s vor dieser Bewegung (Start-/End-Pause je Schnitt, nur Linie); 0 = keine */
  dwell = new Float32Array(1024);
  /** Strahlleistung 0 … 1 während der Pause (Cut-Through-Anstechen); 0 = Strahl aus */
  dwellS = new Float32Array(1024);
  /** End-Pause der vorherigen Kontur: vor dem Z-Wechsel, anders als eine Start-/Anstechpause. */
  dwellOutgoing = new Uint8Array(1024);
  /** End-Pause der zuletzt fertiggestellten Kontur (s, Leistung): hängt an der nächsten Bewegung bzw. ans Jobende */
  dwellTrailing: { sec: number; s: number } | null = null;
  /** Lines from the job graph (#551: pause, own G-code) before move i; see codeEnd for the end of the job */
  code = new Map<number, string[]>();
  /** Job graph lines after the last move */
  codeEnd: string[] = [];
  /** Geplante Laserstartpunkte (nur Vorschau-Metadaten, keine Export-Wirkung): Bewegungsindex der
   *  ersten Laser-Ein-Bewegung je geplanter Bahn/Füllblock; erfasst nur bei captureStarts */
  starts: number[] = [];
  /** Wenn true, erfasst emitEntry den ersten Laser-Ein-Punkt je Bahn/Block in starts (buildJob: nur Vorschaujob) */
  captureStarts = false;
  constructor(public x0 = 0, public y0 = 0) {}
  /** Insert lines before the next move (or at the end of the job if none follows, see closeCode) */
  addCode(lines: string[]) {
    if (!lines.length) return;
    this.code.set(this.n, [...(this.code.get(this.n) ?? []), ...lines]);
  }
  /** Lines waiting for a move that never came belong to the end of the job */
  closeCode() {
    const rest = this.code.get(this.n);
    if (!rest) return;
    this.code.delete(this.n);
    this.codeEnd.push(...rest);
  }
  push(x: number, y: number, f: number, s: number, layer: number, cls = MOVE_TRAVEL, sub = -1) {
    if (this.n === this.x.length) {
      const grow = <T extends Float64Array | Float32Array | Int16Array | Uint8Array>(a: T): T => {
        const b = new (a.constructor as new (n: number) => T)(a.length * 2);
        b.set(a);
        return b;
      };
      this.x = grow(this.x);
      this.y = grow(this.y);
      this.s = grow(this.s);
      this.f = grow(this.f);
      this.layer = grow(this.layer);
      this.cls = grow(this.cls);
      this.sub = grow(this.sub);
      this.z = grow(this.z);
      this.dwell = grow(this.dwell);
      this.dwellS = grow(this.dwellS);
      this.dwellOutgoing = grow(this.dwellOutgoing);
    }
    const i = this.n++;
    this.z[i] = this.zCur;
    this.dwell[i] = 0;
    this.dwellS[i] = 0;
    this.dwellOutgoing[i] = 0;
    // Ausstehende End-Pause der vorherigen Kontur hängt sich an die nächste Bewegung (egal welche:
    // der Kopf steht noch am Konturende). Nur das Jobende liest dwellTrailing noch aus.
    if (this.dwellTrailing) {
      if (this.dwellTrailing.sec > 0) {
        this.dwell[i] = this.dwellTrailing.sec;
        this.dwellS[i] = this.dwellTrailing.s;
        this.dwellOutgoing[i] = 1;
      }
      this.dwellTrailing = null;
    }
    this.x[i] = x;
    this.y[i] = y;
    this.f[i] = f;
    this.s[i] = s;
    this.layer[i] = layer;
    this.cls[i] = cls;
    this.sub[i] = sub;
  }
  lastX() {
    return this.n ? this.x[this.n - 1] : this.x0;
  }
  lastY() {
    return this.n ? this.y[this.n - 1] : this.y0;
  }
}

/**
 * Erste Bewegung in [from, to), bei der der Laser tatsächlich an ist: angetriebene Vorschubbewegung
 * (f > 0, s > 0) oder Start-/Anstechpause mit Strahlleistung (dwell > 0, dwellS > 0, keine End-Pause
 * der Vorkontur). Die Prozessklasse allein belegt keine Laserleistung. -1 ohne Laser-Ein im Bereich.
 */
export function firstLaserMove(mv: Moves, from: number, to: number): number {
  for (let i = Math.max(0, from); i < to && i < mv.n; i++) {
    if ((mv.f[i] > 0 && mv.s[i] > 0) || (mv.dwell[i] > 0 && mv.dwellS[i] > 0 && !mv.dwellOutgoing[i])) return i;
  }
  return -1;
}

/** Startpunkt der Bewegung i: Ende der vorherigen Bewegung; bei i === 0 der Jobstart (x0/y0), da x[i]/y[i] das Ende ist. */
export function moveStartPoint(mv: Moves, i: number): { x: number; y: number } {
  return i > 0 ? { x: mv.x[i - 1], y: mv.y[i - 1] } : { x: mv.x0, y: mv.y0 };
}

/**
 * „Start Here“: Job ab einer Stelle fortsetzen. Eilgang zum Punkt bei Anteil frac der Bewegung i,
 * dann der Rest dieser Bewegung und alle folgenden. Liegt die Stelle in einem Eilgang, geht es an dessen Ziel weiter.
 */
export function startHere(mv: Moves, i: number, frac: number): Moves {
  const out = new Moves(mv.x0, mv.y0);
  if (i < 0 || i >= mv.n) return out;
  const ax = i ? mv.x[i - 1] : mv.x0,
    ay = i ? mv.y[i - 1] : mv.y0;
  const f = mv.f[i] > 0 ? Math.min(1, Math.max(0, frac)) : 1;
  const cls = mv.cls ? mv.cls[i] : MOVE_TRAVEL;
  const sub = mv.sub ? mv.sub[i] : -1;
  out.zCur = mv.z[i];
  out.push(ax + (mv.x[i] - ax) * f, ay + (mv.y[i] - ay) * f, 0, 0, mv.layer[i], MOVE_TRAVEL, sub);
  if (f < 1) out.push(mv.x[i], mv.y[i], mv.f[i], mv.s[i], mv.layer[i], cls, sub);
  for (let k = i + 1; k < mv.n; k++) {
    out.zCur = mv.z[k];
    out.push(mv.x[k], mv.y[k], mv.f[k], mv.s[k], mv.layer[k], mv.cls ? mv.cls[k] : MOVE_TRAVEL, mv.sub ? mv.sub[k] : -1);
    // Pausen hängen an der Bewegung, vor der sie stehen; alles bis i entfällt (Anstechen inklusive).
    // Die restliche Bahn endet weiter am Jobende, daher bleibt eine End-Pause erhalten.
    out.dwell[out.n - 1] = mv.dwell[k];
    out.dwellS[out.n - 1] = mv.dwellS[k];
    out.dwellOutgoing[out.n - 1] = mv.dwellOutgoing[k];
    // Job graph lines (pause, own G-code) after the resume point still run; those before it are skipped
    const code = mv.code.get(k);
    if (code) out.code.set(out.n - 1, code);
  }
  out.dwellTrailing = mv.dwellTrailing;
  out.codeEnd = mv.codeEnd;
  return out;
}

/** Wird bei diesen Bewegungen überhaupt gelasert? */
export function burns(mv: Moves): boolean {
  for (let i = 0; i < mv.n; i++) if (mv.f[i] > 0 && mv.s[i] > 0) return true;
  return false;
}

/** Gleiche Bahnen, nur um offset verschoben (Vorschau gegen den Job zum Lasern) */
export function sameMoves(a: Moves, b: Moves, offset: Pt): boolean {
  if (a.n !== b.n) return false;
  const e = 1e-6;
  for (let i = 0; i < a.n; i++)
    if (a.f[i] !== b.f[i] || a.s[i] !== b.s[i] || a.layer[i] !== b.layer[i] || a.z[i] !== b.z[i] || a.dwell[i] !== b.dwell[i] || a.dwellS[i] !== b.dwellS[i] || a.dwellOutgoing[i] !== b.dwellOutgoing[i] || Math.abs(a.x[i] + offset.x - b.x[i]) > e || Math.abs(a.y[i] + offset.y - b.y[i]) > e) return false;
  const at = (t: { sec: number; s: number } | null) => (t && t.sec > 0 ? [t.sec, t.s] : null);
  const ta = at(a.dwellTrailing),
    tb = at(b.dwellTrailing);
  return (ta === null) === (tb === null) && (!ta || !tb || (ta[0] === tb[0] && ta[1] === tb[1]));
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Ergebnis der Prüfung „liegen alle Fahrwege auf dem Bett?“. box = Fahrbereich in Maschinenkoordinaten
 * (Bett von 0,0 bis Breite × Höhe), measured = mit dem von der Steuerung gemeldeten Werkstück-Nullpunkt gerechnet.
 */
export type BedCheck =
  | { kind: 'ok'; measured: boolean }
  | { kind: 'out'; box: Box; measured: boolean }
  /** Benutzer-Ursprung, dessen Lage die Steuerung (noch) nicht gemeldet hat */
  | { kind: 'unknown' };

/**
 * Fahrwege eines Jobs gegen den Arbeitsbereich prüfen. Der G-Code ist in Werkstückkoordinaten, auf der Maschine
 * landet er um den Werkstück-Nullpunkt wco versetzt. Ist wco unbekannt (null), gilt bei „Absolut“ und
 * „Aktuelle Position“ wie bisher Werkstück = Maschine; beim Benutzer-Ursprung lässt sich dann nichts sagen.
 */
export function checkBed(travel: Box | null, bed: { w: number; h: number }, d: Device, wco: Pt | null): BedCheck {
  if (!travel) return { kind: 'ok', measured: !!wco };
  if (!wco && d.startFrom === 'user') return { kind: 'unknown' };
  const o = wco ?? { x: 0, y: 0 };
  const box = { x0: travel.x0 + o.x, y0: travel.y0 + o.y, x1: travel.x1 + o.x, y1: travel.y1 + o.y };
  const e = 0.01;
  // Mit Drehachse ist Y der Umfang des Objekts, nur X muss aufs Bett passen
  const yOk = rotaryOn(d) || (box.y0 >= -e && box.y1 <= bed.h + e);
  if (box.x0 >= -e && box.x1 <= bed.w + e && yOk) return { kind: 'ok', measured: !!wco };
  return { kind: 'out', box, measured: !!wco };
}

export interface Job {
  moves: Moves;
  /** Ausdehnung der Laserbahnen (ohne Überfahrwege) in Ausgabekoordinaten */
  bounds: Box | null;
  /** Ausdehnung inkl. Überfahrwegen */
  travel: Box | null;
  /** Kontur aller Laserbahnen (konvexe Hülle) für den Gummiband-Rahmen */
  hull: Pt[];
  warnings: string[];
  /** Verschiebung von Bettkoordinaten auf Ausgabekoordinaten */
  offset: Pt;
  /** Layer, bei denen Air Assist läuft */
  air: number[];
  /** Zusammengefasste Doppel-Linien je Layer (Bettkoordinaten, für die Vorschau-Markierung) */
  dedup?: { layer: number; len: number; lines: Pt[][] }[];
  /** Job graph (#551): moves [from, to) of each step, by node id (for the time per step) */
  steps?: { node: string; from: number; to: number }[];
  /** Ruida: layers written as scan layers (work mode 2, see writeRuidaPlain in ruida.ts) */
  scan?: number[];
}

export interface JobInput {
  doc: Doc;
  layer: (i: number) => Layer;
  imgLayer: (i: number) => ImageLayer;
  device: Device;
  /** Nur diese Objekte (für „Nur Auswahl lasern“) */
  only?: Obj[] | null;
  /** Schnittreihenfolge für diesen Job (V3, #153): Default ist das Geräte-Preset; ein Override
   * gilt nur für diesen Job und wird nicht gespeichert */
  order?: OrderOpts;
  /** Aktuelle Werkstückposition des Lasers (für „Aktuelle Position“) */
  position?: Pt | null;
  /** Für die Vorschau: Lage auf dem Bett zeigen, unabhängig von „Starten ab“ */
  forPreview?: boolean;
  /** Startpunkte-Overlay: Rasterpixel und Scanzeilen entfallen (Marker schließen Raster aus),
   *  Vektoren laufen in identischer Reihenfolge und Zeit wie im Vorschaujob */
  overlay?: boolean;
  /** Scan-Versatz des Geräts anwenden; Standard: nur im echten Job, die Vorschau zeigt den Entwurf */
  scanOffset?: boolean;
  /** Keep parts outside the work area (pass-through mode cuts the job into sections afterwards) */
  noPark?: boolean;
}
