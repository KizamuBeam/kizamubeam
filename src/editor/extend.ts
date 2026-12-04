// Verlängern: interaktives Gegenstück zu Trim — ein offenes Ende bis zur nächsten
// Kante verlängern. Zwei Modi: tangentialer Strahl oder echte Bogenfortsetzung
// (Oskulationskreis, diskretisiert). Kandidaten sind echte Kantenschnitte plus
// virtuelle Schnittpunkte projizierter Verlängerungen anderer offener Enden.
import type { Mat, Obj, Pt, SubPath } from '../model';
import { IDENT, newId } from '../model';
import { intersectPieces, nearestParam, piecesOf, pointAt, type Piece } from '../pathtools';
import { bezierPt } from '../curves';
import { shapeSubs } from '../geom';
import { transformSubs } from '../importers';
import { t } from '../i18n';
import type { Editor } from '../editor';
import { TOOL_HINTS } from './shared';

/** Feste Reichweite der Verlängerung (mm) */
export const EXTEND_REACH = 100;
/** Treffer am eigenen Ansatzpunkt zählen nicht als Kandidat (mm) */
const END_EPS = 0.05;
/** Doppelte Treffer zusammenfassen (mm) */
const DEDUP = 0.1;

interface Cand {
  pt: Pt;
  dist: number;
  virtual: boolean;
}

const samePoint = (a: Pt, b: Pt): boolean => a.x === b.x && a.y === b.y;
const sameCand = (a: Cand, b: Cand): boolean =>
  a.virtual === b.virtual && a.dist === b.dist && samePoint(a.pt, b.pt);

const subLen = (nodes: { x: number; y: number }[]): number => {
  let L = 0;
  for (let i = 1; i < nodes.length; i++) L += Math.hypot(nodes[i].x - nodes[i - 1].x, nodes[i].y - nodes[i - 1].y);
  return L;
};

/** Bogenlänge bis Parameter u (Sehnen-Näherung über Knoten + Teilstrecke) */
function lenAt(nodes: { x: number; y: number }[], u: number): number {
  const n = nodes.length;
  const k = Math.max(0, Math.min(n - 2, Math.floor(u)));
  let L = subLen(nodes.slice(0, k + 1));
  const f = Math.max(0, Math.min(1, u - k));
  L += f * Math.hypot(nodes[k + 1].x - nodes[k].x, nodes[k + 1].y - nodes[k].y);
  return L;
}

/** Tangentenwinkel am offenen Ende (atStart: Anfang, sonst Ende) */
function endAngle(sp: SubPath, atStart: boolean): number {
  const n = sp.nodes.length;
  const e = atStart ? 0 : n - 1;
  const p0 = pointAt(sp, e);
  const p1 = pointAt(sp, atStart ? Math.min(0.05, n - 1) : Math.max(0, n - 1 - 0.05));
  return Math.atan2(p0.y - p1.y, p0.x - p1.x);
}

/** Verlängerungs-Polylinie ab Ende (Welt), mit kumulierten Abständen */
function buildExt(sp: SubPath, atStart: boolean, mode: 'tangent' | 'arc'): { pts: Pt[]; cum: number[] } {
  const n = sp.nodes.length;
  const end = { ...(atStart ? sp.nodes[0] : sp.nodes[n - 1]) };
  const ang = endAngle(sp, atStart);
  const pts: Pt[] = [end];
  const cum: number[] = [0];
  if (mode === 'tangent') {
    pts.push({ x: end.x + Math.cos(ang) * EXTEND_REACH, y: end.y + Math.sin(ang) * EXTEND_REACH });
    cum.push(EXTEND_REACH);
    return { pts, cum };
  }
  // Krümmung per Kreis-Fit durch drei Punkte (Ende + zwei weiter zurück) —
  // erfasst auch Knicke an Polygon-Ecken, nicht nur glatte Bögen
  const seq: Pt[] = [sp.nodes[0]];
  for (const p of piecesOf(sp)) {
    if (p.curve) {
      for (let i = 1; i < 16; i++) seq.push(piecePoint(p, i / 16));
    }
    seq.push(p.b);
  }
  if (!atStart) seq.reverse();
  const total = subLen(seq);
  const backAt = (d: number): Pt => {
    let acc = 0;
    for (let i = 1; i < seq.length; i++) {
      const s = Math.hypot(seq[i].x - seq[i - 1].x, seq[i].y - seq[i - 1].y);
      if (acc + s >= d - 1e-12) {
        const f = s > 1e-12 ? (d - acc) / s : 0;
        return { x: seq[i - 1].x + (seq[i].x - seq[i - 1].x) * f, y: seq[i - 1].y + (seq[i].y - seq[i - 1].y) * f };
      }
      acc += s;
    }
    return { ...seq[seq.length - 1] };
  };
  let kappa = 0;
  const d1 = Math.min(10, total * 0.4);
  const d2 = Math.min(2 * d1, total * 0.9);
  if (d2 > 1e-6 && total > 1e-6) {
    const A = backAt(d1);
    const B = backAt(d2);
    const abx = B.x - A.x;
    const aby = B.y - A.y;
    const acx = end.x - A.x;
    const acy = end.y - A.y;
    const bcx = end.x - B.x;
    const bcy = end.y - B.y;
    const denom = Math.hypot(abx, aby) * Math.hypot(acx, acy) * Math.hypot(bcx, bcy);
    // Die Verlängerungsrichtung läuft von B über A zum Ende.
    if (denom > 1e-9) kappa = (2 * (aby * acx - abx * acy)) / denom;
  }
  let h = ang;
  let px = end.x;
  let py = end.y;
  let L = 0;
  const step = 1;
  while (L < EXTEND_REACH - 1e-9) {
    const s = Math.min(step, EXTEND_REACH - L);
    h += kappa * s;
    px += Math.cos(h) * s;
    py += Math.sin(h) * s;
    L += s;
    pts.push({ x: px, y: py });
    cum.push(L);
  }
  return { pts, cum };
}

const piecePoint = (p: Piece, t: number): Pt =>
  p.curve ? bezierPt(p.a, p.c1, p.c2, p.b, t) : { x: p.a.x + (p.b.x - p.a.x) * t, y: p.a.y + (p.b.y - p.a.y) * t };

/** Polylinie an Abstand d schneiden (für die Live-Vorschau bis zum Kandidaten) */
function cutPoly(pts: Pt[], cum: number[], d: number): Pt[] {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (cum[i] >= d - 1e-9) {
      const f = (d - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]);
      out.push({ x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f });
      return out;
    }
    out.push(pts[i]);
  }
  return out;
}

export class EditorExtend {
  /** Ende unter dem Zeiger suchen, Kandidaten sammeln, Vorschau aufbauen */
  updateExtendHover(this: Editor, sx: number, sy: number, realOnly = false) {
    const prev = this.extendHover;
    this.extendHover = null;
    const wp = this.toWorld(sx, sy);
    const tol = 7 / this.view.zoom;
    let best: { o: Obj; m: Mat; sub: number; u: number; d: number } | null = null;
    for (const o of this.toolTargets())
      this.worldSubs(o).forEach((sp, si) => {
        if (sp.closed || sp.nodes.length < 2) return;
        const r = nearestParam(sp, wp);
        const b = best;
        if (r.d <= tol && (!b || r.d < b.d)) best = { o, m: o.m, sub: si, u: r.u, d: r.d };
      });
    const found = best as { o: Obj; m: Mat; sub: number; u: number; d: number } | null;
    if (found) {
      const sp = this.worldSubs(found.o)[found.sub];
      const n = sp.nodes.length;
      const total = subLen(sp.nodes);
      const atStart = lenAt(sp.nodes, found.u) < total / 2;
      const endPt = { ...(atStart ? sp.nodes[0] : sp.nodes[n - 1]) };
      const dirA = endAngle(sp, atStart);
      const dir = { x: Math.cos(dirA), y: Math.sin(dirA) };
      const { pts, cum } = buildExt(sp, atStart, this.extendMode);
      const cands = this.extendCands(found.o, found.sub, atStart, pts, cum, { realOnly });
      const previousTarget = prev && prev.obj === found.o && prev.sub === found.sub && prev.atStart === atStart &&
        prev.mode === this.extendMode ? prev.cands[prev.cand] : undefined;
      const cand = previousTarget ? Math.max(0, cands.findIndex((c) => sameCand(c, previousTarget))) : 0;
      const target = cands[cand];
      const path = target ? cutPoly(pts, cum, target.dist) : [];
      this.extendHover = {
        obj: found.o, m: found.m, sub: found.sub, atStart, end: endPt, dir, path,
        cands, cand, mode: this.extendMode,
      };
    }
    const h = this.extendHover;
    this.canvas.style.cursor = h ? 'pointer' : 'crosshair';
    const moved = !h !== !prev || (h && prev && (h.obj !== prev.obj || h.sub !== prev.sub || h.atStart !== prev.atStart || h.cand !== prev.cand || h.mode !== prev.mode || h.cands.length !== prev.cands.length));
    if (moved) {
      this.hint = !h
        ? t('Verlängern: offenes Ende in der Nähe wählen — Vorschau springt zur nächsten Kante.')
        : !h.cands.length
          ? t('Verlängern: kein Ziel in Reichweite — nur echte Kanten (Strg) oder Abbrechen (Esc).')
          : t('Verlängern: {mode} bis zur {n}. Kante — Tab oder Rechtsklick wechselt, M schaltet tangential/Bogen, Enter übernimmt.', { mode: h.mode === 'tangent' ? t('Tangente') : t('Bogen'), n: String(h.cand + 1) });
      this.emit('tool');
      this.redraw();
    }
  }

  /** Kandidaten: echte Schnitte + virtuelle Strahlen anderer offener Enden, nach Abstand */
  private extendCands(
    this: Editor, src: Obj, srcSub: number, atStart: boolean, pts: Pt[], cum: number[],
    { realOnly = false, worldSubs = (o: Obj) => this.worldSubs(o) }: {
      realOnly?: boolean; worldSubs?: (o: Obj) => SubPath[];
    } = {},
  ): Cand[] {
    const out: Cand[] = [];
    const extPieces: Piece[] = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      extPieces.push({ a, c1: a, c2: b, b, curve: false });
    }
    const push = (p: Piece, virtual: boolean) => {
      for (let i = 0; i < extPieces.length; i++) {
        for (const [ta, tb] of intersectPieces(extPieces[i], p)) {
          const dist = cum[i] + ta * (cum[i + 1] - cum[i]);
          if (dist < END_EPS) continue;
          out.push({ pt: piecePoint(p, tb), dist, virtual });
        }
      }
    };
    for (const t of this.toolTargets()) {
      worldSubs(t).forEach((wsp, si) => {
        if (wsp.nodes.length < 2) return;
        for (const p of piecesOf(wsp)) push(p, false);
        // Virtuelle Verlängerung anderer offener Enden (nicht des Quellendes selbst)
        if (!realOnly && !wsp.closed) {
          const ends = [{ p: wsp.nodes[0], start: true }, { p: wsp.nodes[wsp.nodes.length - 1], start: false }];
          for (const e of ends) {
            if (t === src && si === srcSub && e.start === atStart) continue;
            const a = endAngle(wsp, e.start);
            const ray: Piece = { a: { ...e.p }, c1: { ...e.p }, c2: { x: e.p.x + Math.cos(a) * EXTEND_REACH, y: e.p.y + Math.sin(a) * EXTEND_REACH }, b: { x: e.p.x + Math.cos(a) * EXTEND_REACH, y: e.p.y + Math.sin(a) * EXTEND_REACH }, curve: false };
            push(ray, true);
          }
        }
      });
    }
    // Echte Kanten haben beim Zusammenfassen Vorrang vor virtuellen Treffern.
    out.sort((a, b) => Number(a.virtual) - Number(b.virtual) || a.dist - b.dist);
    const dedup: Cand[] = [];
    for (const c of out) {
      if (!dedup.some((k) => Math.hypot(k.pt.x - c.pt.x, k.pt.y - c.pt.y) < DEDUP)) dedup.push(c);
    }
    return dedup.sort((a, b) => a.dist - b.dist);
  }

  /** Nächsten Kandidaten wählen (Tab) */
  cycleExtendCand(this: Editor): boolean {
    const h = this.extendHover;
    if (!h || h.cands.length < 2) return false;
    const sp = this.toolTargets().includes(h.obj) ? this.worldSubs(h.obj)[h.sub] : undefined;
    if (!sp || sp.closed || sp.nodes.length < 2) {
      this.clearExtendHover();
      return false;
    }
    h.cand = (h.cand + 1) % h.cands.length;
    const { pts, cum } = buildExt(sp, h.atStart, h.mode);
    h.path = cutPoly(pts, cum, h.cands[h.cand].dist);
    this.hint = t('Verlängern: {n}. Kante — Enter übernimmt, Esc bricht ab.', { n: String(h.cand + 1) });
    this.emit('tool');
    this.redraw();
    return true;
  }

  /** Modus umschalten (M): tangentialer Strahl oder Bogenfortsetzung */
  toggleExtendMode(this: Editor, realOnly = false): boolean {
    if (this.tool !== 'extend') return false;
    this.extendMode = this.extendMode === 'tangent' ? 'arc' : 'tangent';
    const h = this.extendHover;
    const sp = h && this.toolTargets().includes(h.obj) ? this.worldSubs(h.obj)[h.sub] : undefined;
    if (h && sp && !sp.closed && sp.nodes.length >= 2) {
      h.mode = this.extendMode;
      const { pts, cum } = buildExt(sp, h.atStart, h.mode);
      const cands = this.extendCands(h.obj, h.sub, h.atStart, pts, cum, { realOnly });
      h.cands = cands;
      h.cand = 0;
      h.path = cands.length ? cutPoly(pts, cum, cands[0].dist) : [];
    } else if (h) this.clearExtendHover();
    this.hint = t('Verlängern: Modus {mode}.', { mode: this.extendMode === 'tangent' ? t('Tangente') : t('Bogen') });
    this.emit('tool');
    this.redraw();
    return true;
  }

  /** Vorschau verwerfen (Esc-Stufe) */
  clearExtendHover(this: Editor): boolean {
    if (!this.extendHover) return false;
    this.extendHover = null;
    this.hint = TOOL_HINTS.extend;
    this.emit('tool');
    this.redraw();
    return true;
  }

  /** Anwenden: Ende bis zum Kandidaten verlängern (ein Undo-Schritt) */
  applyExtend(this: Editor, opt: { keepCopy?: boolean; realOnly?: boolean } = {}): boolean {
    const h = this.extendHover;
    if (!h) {
      this.hint = t('Verlängern: erst ein offenes Ende wählen.');
      this.emit('tool');
      return false;
    }
    const o = h.obj;
    const world = this.toolTargets().includes(o) ? transformSubs(shapeSubs(o.shape), o.m) : [];
    const sp = world[h.sub];
    if (!sp || sp.closed || sp.nodes.length < 2) {
      this.clearExtendHover();
      return false;
    }
    const cands = opt.realOnly ? h.cands.filter((c) => !c.virtual) : h.cands;
    if (!cands.length) {
      this.hint = opt.realOnly
        ? t('Verlängern: kein echtes Ziel in Reichweite (nur virtuelle Schnitte).')
        : t('Verlängern: kein Ziel in Reichweite.');
      this.emit('tool');
      return false;
    }
    const active = h.cands[h.cand];
    const target = opt.realOnly && active.virtual ? cands[0] : active;
    const { pts, cum } = buildExt(sp, h.atStart, h.mode);
    const path = cutPoly(pts, cum, active.dist);
    const current = this.extendCands(o, h.sub, h.atStart, pts, cum, {
      worldSubs: (obj) => obj === o ? world : transformSubs(shapeSubs(obj.shape), obj.m),
    });
    if (path.length !== h.path.length || path.some((p, i) => !samePoint(p, h.path[i])) ||
      !current.some((c) => sameCand(c, active)) || !current.some((c) => sameCand(c, target))) {
      this.extendHover = null;
      this.hint = t('Verlängern: Kurve wurde verändert.');
      this.emit('tool');
      this.redraw();
      return false;
    }
    const extensionPath = target === active ? path : cutPoly(pts, cum, target.dist);
    const extension = [...extensionPath.slice(1, -1), target.pt].map(({ x, y }) => ({ x, y }));
    const nodes = [...sp.nodes];
    // Erhalte die bestehende Kurve; nur der bisher unbenutzte Anfasser am Ansatz entfällt.
    if (h.atStart) {
      nodes[0] = { ...nodes[0], cin: undefined };
      nodes.unshift(...extension.reverse());
    } else {
      const last = nodes.length - 1;
      nodes[last] = { ...nodes[last], cout: undefined };
      nodes.push(...extension);
    }
    const ext: SubPath = { ...sp, nodes };
    const subs = [...world.slice(0, h.sub), ext, ...world.slice(h.sub + 1)];
    this.snapshot(t('Verlängern'));
    let result: Obj | null = null;
    if (opt.keepCopy) {
      const copy: Obj = { id: newId(), m: IDENT, layer: this.currentLayer, shape: { kind: 'path', subs: [ext] } };
      this.doc.objs.push(copy);
      result = copy;
      this.hint = t('Verlängert (Original behalten).');
    } else {
      o.shape = { kind: 'path', subs };
      o.m = IDENT;
      this.touch(o.shape);
      result = o;
      this.hint = TOOL_HINTS.extend;
    }
    this.setSel(result && this.doc.objs.includes(result) ? [result] : this.sel.filter((x) => this.doc.objs.includes(x)));
    this.extendHover = null;
    this.emit('doc');
    return true;
  }

  /** Für Agenten: offenes Ende an Weltpunkt p verlängern wie mit einem Klick. false = kein Ende im Umkreis tol */
  extendAtPoint(this: Editor, p: Pt, tol: number, opt: { keepCopy?: boolean; realOnly?: boolean } = {}): boolean {
    this.updateExtendHover(this.toScreen(p).x, this.toScreen(p).y, opt.realOnly);
    const h = this.extendHover;
    if (!h || Math.hypot(h.end.x - p.x, h.end.y - p.y) > tol) {
      this.extendHover = null;
      return false;
    }
    return this.applyExtend(opt);
  }
}
