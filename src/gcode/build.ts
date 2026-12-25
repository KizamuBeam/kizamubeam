// buildJob: the job of a document.
import { CutSettings, ImageShape, Layer, Mat, Obj, Pt, SubPath, apply, defaultCutSettings, laserLeaves, mul, normalizeLayer, outputLeaves, imageOutput } from '../model';
import { type JobPart, type JobStep, type OpStep, type OrderPreset, type StepOverride, checkCustomGcode, compileJobGraph, nodeLabel, pauseSupported, stepDeviations } from '../jobGraph';
import { addPt, boxesOf, containsStrict, emptyBox } from '../polyTopology';
import { dedupPolys } from '../dedup';
import { imageCutSettings, objectsById, resolveImageCutPath } from '../imageCut';
import { imageRasterGeometry } from '../images';
import { loadFont, textToSubs } from '../fonts';
import { parkedObjs } from '../parking';
import { shapeSubs } from '../geom';
import { t, tn } from '../i18n';
import { FIRMWARES, machineZero, minObjectDiam, noGcode, pointerShift, rotaryOn, scanOffsetAt, toMachine } from './device';
import { num } from './format';
import { type Poly, anchorOf, convexHull, finite, flatten } from './geometry';
import { type CutEntry, type EffectPrepared, FLIP, countManualViolations, emitEntry, entriesOf, prepareEffect } from './job';
import { kerfOffsetReport } from './kerf';
import { type Job, type JobInput, MOVE_TRAVEL, Moves } from './moves';
import { type OrderOpts, asciiComment, effOrderOf, orderOfPreset, pauseLines } from './order';
import { emitScanlines, finishPosition, imageLines, whitespaceTravel } from './scan';

function jobParkedObjs(roots: Obj[], bed: { w: number; h: number }, layerOf: (i: number) => Layer): Set<Obj> {
  for (const [o] of outputLeaves(roots)) {
    const s = o.shape;
    if (s.kind !== 'image' || s.edit === undefined || o.reg || !layerOf(o.layer).output) continue;
    imageRasterGeometry(s);
  }
  return parkedObjs(roots, bed, layerOf);
}

/** Fehlermeldung für eine gescheiterte Bildschnitt-Kontur (Job und Konstruktionsprüfung teilen sie). */
export function imageCutIssueText(reason: 'missing-contour' | 'invalid-contour' | 'invalid-geometry', name: string): string {
  const detail = reason === 'missing-contour'
    ? t('Die zugewiesene Vektorkontur fehlt.')
    : reason === 'invalid-contour'
      ? t('Die zugewiesene Vektorkontur ist ungültig (nicht geschlossen oder sich selbst schneidend).')
      : t('Die Bildkontur konnte nicht berechnet werden.');
  return t('Bild „{name}“: Schnitt nicht möglich — {detail}', { name, detail });
}

export async function buildJob(inp: JobInput): Promise<Job> {
  const { doc, device } = inp;
  const scanOff = (inp.scanOffset ?? !inp.forPreview) ? device.scanOffset : undefined;
  /** Effektive Schnittreihenfolge: Job-Override oder Geräte-Preset (eine Stelle für Warnung und Ausgabe) */
  const orderOpts: OrderOpts = inp.order ?? effOrderOf(device, {});
  const layerOf = (i: number) => normalizeLayer(inp.layer(i));
  const warnings: string[] = [];
  let roots = inp.only ?? doc.objs;
  // Parts parked completely outside the work area are not lasered. Only with absolute coordinates: relative jobs
  // ignore the bed position, and with a rotary y is the circumference
  const parked = inp.noPark || device.startFrom !== 'absolute' || rotaryOn(device) ? new Set<Obj>() : jobParkedObjs(roots, doc.bed, layerOf);
  if (parked.size) {
    roots = roots.filter((o) => !parked.has(o));
    warnings.push(tn('{n} Objekt liegt ganz außerhalb des Arbeitsbereichs (geparkt) und wird nicht gelasert.', '{n} Objekte liegen ganz außerhalb des Arbeitsbereichs (geparkt) und werden nicht gelasert.', parked.size));
  }
  const toBed = FLIP(doc.bed.h);

  // Objekte nach ID für zugewiesene Bildschnitt-Konturen: auch ausgeblendete/noLaser-Objekte
  // müssen auffindbar bleiben, weil die Zuordnung sie gerade auf noLaser setzt.
  const byId = objectsById(doc.objs);

  // Top-Level-ID je Blatt für „Gruppen zusammenhalten“ (Issue #222): Blätter desselben
  // obersten Objekts (inkl. Gruppenkinder) teilen sich die Gruppen-ID.
  const topOf = new Map<Obj, string | number>();
  {
    const walk = (top: Obj, o: Obj) => {
      if (o.shape.kind === 'group') {
        for (const c of o.shape.children) walk(top, c);
        return;
      }
      topOf.set(o, top.id);
    };
    for (const o of roots) walk(o, o);
  }

  // 1. Geometrie je Layer sammeln (Bettkoordinaten, y nach oben)
  interface Bucket {
    /** Konturen je Objekt (Kerf wird je Objekt gerechnet) */
    objs: Poly[][];
    /** Konturen je Bearbeitung (Layer, dann Sub-Layer) nach Kerf */
    sets: Poly[][];
    images: { o: Obj; shape: ImageShape; world: Mat }[];
    /** Schnittkonturen je Bild (Bettkoordinaten, vor dem „Starten ab“-Versatz) */
    cuts: Poly[][];
  }
  const buckets = new Map<number, Bucket>();
  const bucket = (i: number) => {
    let b = buckets.get(i);
    if (!b) buckets.set(i, (b = { objs: [], sets: [], images: [], cuts: [] }));
    return b;
  };
  const bounds = emptyBox();
  let skippedOpen = 0;
  const dedupInfo = new Map<
    number,
    { len: number; lines: Pt[][] }
  >();

  let kerfOpen = 0;
  let kerfDegenerate = 0;
  let kerfVanished = 0;
  let kerfMerged = 0;
  let kerfFillOps = 0;

  // Effektive Ausgabe-Auswahl (Issue #217)
  const effLeaves = [...outputLeaves(roots)];
  const laserSet = new Set<Obj>();

  for (const [l] of laserLeaves(roots)) {
    laserSet.add(l);
  }

  const hiddenOutputs = effLeaves.filter(
    ([l]) => !laserSet.has(l) && layerOf(l.layer).output
  ).length;

  if (hiddenOutputs) {
    warnings.push(
      tn(
        '{n} ausgeblendetes Objekt nimmt am Job teil (Ausgabe eingeschaltet).',
        '{n} ausgeblendete Objekte nehmen am Job teil (Ausgabe eingeschaltet).',
        hiddenOutputs,
      ),
    );
  }

  for (const [o, world] of effLeaves) {
    if (o.reg) continue; // Passermarken nur drucken, nicht lasern
    const L = layerOf(o.layer);
    if (!L.output) continue;
    const s = o.shape;
    if (s.kind === 'image') {
      const bk = bucket(o.layer);
      bk.images.push({ o, shape: s, world });
      const M = mul(toBed, world);
      const quad = s.edit !== undefined ? imageRasterGeometry(s).quad
        : [{ x: 0, y: 0 }, { x: s.w, y: 0 }, { x: s.w, y: s.h }, { x: 0, y: s.h }];
      for (const p of quad) {
        const q = apply(M, p.x, p.y);
        addPt(bounds, q.x, q.y);
      }
      // Optionaler Schnittschritt pro Bild-Layer: Kontur auflösen, keine Rechteck-Ersatzform.
      const cut = imageCutSettings(inp.imgLayer(o.layer));
      if (cut.output) {
        const path = resolveImageCutPath(o, world, (id) => byId.get(id));
        if (!path.ok) throw new Error(imageCutIssueText(path.reason, s.name ?? t('Bild')));
        let polys: Poly[] = [{ pts: path.polygon.map((p) => apply(toBed, p.x, p.y)), closed: path.closed, grp: topOf.get(o) }];
        if (cut.kerf) polys = kerfOffsetReport(polys, cut.kerf).polys;
        if (cut.dedup) polys = dedupPolys(polys, cut.dedupTol, cut.kerf).polys;
        if (polys.length) {
          bk.cuts.push(polys);
          for (const p of polys) for (const q of p.pts) addPt(bounds, q.x, q.y);
        }
      }
      continue;
    }
    let subs: SubPath[];
    if (s.kind === 'text') {
      const f = await loadFont(s.font, s.bold, s.italic);
      subs = textToSubs(s, f.font);
    } else subs = shapeSubs(s);
    const M = mul(toBed, world);
    const own: Poly[] = [];
    const grp = topOf.get(o);
    for (const sp of subs) {
      if (sp.nodes.length < 2) continue;
      const p = flatten(sp, M);
      if (p.pts.length < 2) continue;
      if (grp !== undefined) p.grp = grp;
      own.push(p);
    }
    if (own.length) bucket(o.layer).objs.push(own);
  }
  for (const [li, b] of buckets) {
    const ents = entriesOf(layerOf(li));
    const anyLine = ents.some((x) => x.e.mode === 'line');
    const firstFill = ents.findIndex((x) => x.e.mode === 'fill');
    b.sets = ents.map(({ e }, k) => {
      const list: Poly[] = [];

      // Geometrie pro Objekt vorbereiten
      for (const own of b.objs) {
        let polys = own;

        if (e.mode === 'fill') {
          polys = own.filter((p) => p.closed);
          if (!anyLine && k === firstFill) {
            skippedOpen += own.length - polys.length;
          }
        }

        // Kerf je Objekt anwenden (#220)
        if (e.kerf) {
          const open = polys.filter((p) => !p.closed);

          if (open.length && e.mode === 'line') {
            kerfOpen += open.length;
          }

          if (e.mode === 'fill') {
            kerfFillOps++;
          }

          const rep = kerfOffsetReport(
            polys.filter((p) => p.closed),
            e.kerf,
          );

          kerfDegenerate += rep.degenerate;
          kerfMerged += rep.merged;

          if (rep.vanished && rep.valid > 0) {
            kerfVanished += rep.valid;
          }

          // Gruppen-ID nach Kerf erhalten (#222)
          const g =
            polys.length && polys.every((p) => p.grp === polys[0].grp)
              ? polys[0].grp
              : undefined;

          polys = [
            ...open,
            ...rep.polys.map((p) =>
              g !== undefined ? { ...p, grp: g } : p
            ),
          ];
        }

        list.push(...polys);
      }

      // Doppelte Linien entfernen (#221)
      // Nach Kerf, vor Tabs, Perforation und Anschnitt
      let result = list;

      if (
        e.mode === 'line' &&
        (e as CutSettings).dedup &&
        list.length > 1
      ) {
        const r = dedupPolys(
          list,
          (e as CutSettings).dedupTol,
          e.kerf,
        );

        if (r.len > 0.001) {
          const cur = dedupInfo.get(li) ?? {
            len: 0,
            lines: [] as Pt[][],
          };

          cur.len += r.len;
          cur.lines.push(...r.lines);
          dedupInfo.set(li, cur);
        }

        result = r.polys;
      }

      // Bounds der tatsächlich ausgegebenen Geometrie
      for (const p of result) {
        for (const q of p.pts) {
          addPt(bounds, q.x, q.y);
        }
      }

      return result;
    });
  }
  
  if (skippedOpen) warnings.push(tn('{n} offene Linie auf Füll-Layern übersprungen (Füllen braucht geschlossene Formen).', '{n} offene Linien auf Füll-Layern übersprungen (Füllen braucht geschlossene Formen).', skippedOpen));
  if (kerfOpen) warnings.push(tn('Kerf-Vertrag: {n} offene Kontur läuft ohne Kerf-Ausgleich (nur geschlossene Formen werden versetzt).', 'Kerf-Vertrag: {n} offene Konturen laufen ohne Kerf-Ausgleich (nur geschlossene Formen werden versetzt).', kerfOpen));
  if (kerfDegenerate) warnings.push(tn('Kerf-Vertrag: {n} degenerierte Kontur (< 3 Punkte) entfallen.', 'Kerf-Vertrag: {n} degenerierte Konturen (< 3 Punkte) entfallen.', kerfDegenerate));
  if (kerfVanished) warnings.push(tn('Kerf-Vertrag: {n} Kontur vom Versatz aufgelöst (z. B. Loch kleiner als der Kerf).', 'Kerf-Vertrag: {n} Konturen vom Versatz aufgelöst (z. B. Loch kleiner als der Kerf).', kerfVanished));
  if (kerfMerged) warnings.push(tn('Kerf-Vertrag: {n} berührende Kontur per Union zusammengefasst.', 'Kerf-Vertrag: {n} berührende Konturen per Union zusammengefasst.', kerfMerged));
  if (kerfFillOps) warnings.push(t('Kerf-Vertrag: Kerf wirkt bei Füllen auf die Hüll-Geometrie vor der Schraffur.'));
  // Manuelle Reihenfolge (#153, alle Optimierer-Schalter aus): dort meldet die genauere Prüfung beim Ausgeben
  if (!orderOpts.innerFirst && (orderOpts.travel || orderOpts.group || orderOpts.dirOrder !== 'none')) {
    // Ohne Innere-Formen-Priorisierung auf mögliche Schnittreihenfolge-Probleme hinweisen (#222).
    let nested = false;
    outer: for (const b of buckets.values()) {
      for (const set of b.sets) {
        const closed = set.filter((p) => p.closed);
        const boxes = boxesOf(closed);
        for (let i = 0; i < closed.length; i++) {
          for (let j = 0; j < closed.length; j++) {
            if (i !== j && containsStrict(closed, boxes, i, j)) {
              nested = true;
              break outer;
            }
          }
        }
      }
    }
    if (nested) warnings.push(t('„Innere Formen zuerst“ ist aus: Löcher werden ggf. nach ihrer Außenkontur geschnitten und fallen mit dem Reststück.'));
  }

  // 2. Verschiebung nach „Starten ab“
  const jb = finite(bounds);
  if (jb && rotaryOn(device)) {
    const c = Math.PI * minObjectDiam(device.rotary);
    if (c > 0 && jb.y1 - jb.y0 > c + 0.01)
      warnings.push(t('Der Job ist {h} mm hoch, der Umfang des Objekts aber nur {c} mm: Er überlappt sich beim Drehen.', { h: (jb.y1 - jb.y0).toFixed(1), c: c.toFixed(1) }));
  }
  let offset: Pt = { x: 0, y: 0 };
  // Auch für die Vorschau: so ergibt sich dieselbe Reihenfolge wie beim Lasern (sie hängt vom Startpunkt ab)
  if (jb && device.startFrom !== 'absolute') {
    const a = anchorOf(jb, device.jobOrigin);
    // The user origin is the controller's work zero: in app coordinates that is the corner set as origin (#681)
    const base = device.startFrom === 'current' && inp.position ? inp.position : machineZero(device);
    // Zeigerversatz (#213): gezielt wurde mit dem Rotpunkt, der Kopf steht um −Offset; beim Start fährt er
    // um +Offset zurück, sodass der Strahl trifft. Nur die Startreferenz verschiebt sich — Geometrie,
    // Schnitt und Export bleiben Werkzeuglaser (reine Verschiebung, keine Verzerrung).
    const po = pointerShift(device);
    const target = { x: base.x + po.x, y: base.y + po.y };
    offset = { x: target.x - a.x, y: target.y - a.y };
  }
  const toOut = mul([1, 0, 0, 1, offset.x, offset.y], toBed);
  if (offset.x || offset.y) {
    // Ohne Kerf teilen sich Layer und Sub-Layer dieselben Punkte: jeden nur einmal verschieben
    const moved = new Set<Pt>();
    for (const b of buckets.values())
      for (const set of [...b.sets, ...b.cuts])
        for (const p of set)
          for (const q of p.pts) {
            if (moved.has(q)) continue;
            moved.add(q);
            q.x += offset.x;
            q.y += offset.y;
          }
  }

  // 3. Bewegungen je Layer in Ausgabereihenfolge
  const start: Pt = device.startFrom === 'current' && inp.position ? inp.position : machineZero(device);
  let mv = new Moves(start.x, start.y);
  // Geplante Laserstartpunkte nur im Vorschaujob erfassen; der Frame-Schritt läuft auf einer
  // frischen Scratch-Moves (captureStarts standardmäßig false) und zeichnet daher nichts im Dry-Run auf.
  mv.captureStarts = !!inp.forPreview;
  // On a Ruida, a layer holding only plain horizontal scan fills is sent as a scan layer, as LightBurn
  // does (work mode 2, the controller runs the acceleration itself, #631). Anything else in the layer
  // (images, lines, image cut contours, rings, angles, cross hatch, flood fill, fill ramp) keeps today's
  // vector output. Images stay out until their encoding has been compared with a LightBurn RD file.
  const scanFill = (e: CutEntry) => e.mode === 'fill' && e.fillStyle === 'scan' && !e.angle && !e.crossHatch && !e.floodFill && !(e.ramp.enabled && e.ramp.inFill);
  const ruidaScan = new Set(
    device.fw === 'ruida'
      ? [...buckets].filter(([li, b]) => !b.cuts.length && !b.images.length && b.objs.length && entriesOf(layerOf(li)).every(({ e }) => scanFill(e))).map(([li]) => li)
      : [],
  );
  // The stock overscan (2.5 %) cannot be told apart from a chosen one, so on Ruida scan layers it counts
  // as none, like LightBurn's RD files; any other value is still applied.
  const OV_DEFAULT = defaultCutSettings('fill').overscan;
  const noOv = (li: number, ov: number) => ruidaScan.has(li) && ov === OV_DEFAULT;
  const order = [...buckets.keys()].sort((a, b) => (layerOf(a).priority ?? a) - (layerOf(b).priority ?? b) || a - b);
  // Z-Versatz nur mit Z-Achse; ist Z die Drehachse, bleibt der Fokus, wo er ist
  const useZ = device.zAxis && !(rotaryOn(device) && device.rotary.axis === 'Z');
  let zSkipped = false;
  let manualViolations = 0;
  const preset = (p: OrderPreset | null): OrderOpts => (p ? orderOfPreset(p, orderOpts) : orderOpts);
  /** Which contours each set holds: true = inner (strictly inside another closed contour of the same set) */
  const innerFlags = new Map<Poly[], boolean[]>();
  const innerOf = (polys: Poly[]) => {
    let f = innerFlags.get(polys);
    if (!f) {
      const closed = polys.filter((p) => p.closed);
      const boxes = boxesOf(closed);
      const inner = new Set<Poly>();
      for (let i = 0; i < closed.length; i++)
        for (let j = 0; j < closed.length; j++)
          if (i !== j && containsStrict(closed, boxes, i, j)) {
            inner.add(closed[i]);
            break;
          }
      innerFlags.set(polys, (f = polys.map((p) => inner.has(p))));
    }
    return f;
  };
  const partOf = (polys: Poly[], part: JobPart) => {
    if (part === 'all') return polys;
    const f = innerOf(polys);
    return polys.filter((_, k) => f[k] === (part === 'inner'));
  };
  /** One layer (or one part of it) in output order: images, then image cut contours, then layer and sub-layers */
  const runLayer = async (li: number, part: JobPart, ord: OrderOpts, ownOrder: boolean, over: StepOverride) => {
    const L = layerOf(li);
    const bk = buckets.get(li);
    if (!bk) return;
    const flip = { v: false };
    mv.zCur = 0;
    // Bilder zuerst (gravieren), dann Vektoren; images count as outer parts
    // Overlay-Planung (Startpunkte-Marker schließen Raster aus): kein Pixel-/Scanzeilenlauf auf dem
    // UI-Thread; Vektorreihenfolge und -zeit bleiben identisch, Exportjobs laufen immer vollständig.
    if (bk.images.length && part !== 'inner' && !inp.overlay) {
      const IL = { ...imageOutput(L, inp.imgLayer(li)), ...over };
      const ov = noOv(li, IL.overscan) ? 0 : (IL.overscan / 100) * (IL.speed / 60);
      for (const im of bk.images) {
        const lines = await imageLines(im.shape, im.world, toOut, IL);
        if (!lines) {
          warnings.push(t('Bild „{name}“ ist noch nicht geladen und wurde übersprungen.', { name: im.shape.name ?? t('Bild') }));
          continue;
        }
        // Z per pass from the layer, like for vectors
        if (!useZ && (L.zOffset || L.zStep)) zSkipped = true;
        for (let p = 0; p < Math.max(1, IL.passes); p++) {
          mv.zCur = useZ ? L.zOffset + p * L.zStep : 0;
          emitScanlines(mv, lines, { speed: IL.speed, bidirectional: IL.bidirectional, overscan: ov, layer: li, travel: whitespaceTravel(device), shift: scanOffsetAt(scanOff, IL.speed) }, flip);
        }
        mv.zCur = 0;
      }
    }
    // Nach allen Gravuren die Schnittkonturen der Bilder, noch vor den Vektor-Bearbeitungen.
    if (bk.cuts.length && part !== 'inner') {
      const cut = imageCutSettings(inp.imgLayer(li));
      const entry = { ...cut, mode: 'line' as const } as CutEntry;
      const pass = (p: number) => (mv.zCur = useZ ? cut.zOffset + p * cut.zStep : 0);
      if (!useZ && (cut.zOffset || cut.zStep)) zSkipped = true;
      const ord0: OrderOpts = ownOrder ? ord : { innerFirst: device.optInnerFirst, travel: device.optTravel, group: device.optGroup, cornerStart: device.optCornerStart, dirOrder: device.optDirOrder, bestStart: device.optBestStart, bestDirection: device.optBestDirection, lessTurns: device.optLessTurns };
      for (const polys of bk.cuts) {
        emitEntry(mv, entry, polys, li, -2, flip, pass, ord0, whitespaceTravel(device), scanOff);
        mv.zCur = 0;
      }
    }
    for (const [k, { e: e0, sub }] of entriesOf(L).entries()) {
      const polys = bk.sets[k] && partOf(bk.sets[k], part);
      if (!polys?.length) continue;
      // Step overrides from the job graph apply to the layer's own settings, not to its sub-layers
      let e = sub === -1 && Object.keys(over).length ? ({ ...e0, ...over } as CutEntry) : e0;
      // Effect fill (#639): the pattern computes its paths first; without an answer the layer is scanned
      let effect: EffectPrepared | null = null;
      if (e.mode === 'fill' && e.fillStyle === 'effect') {
        effect = await prepareEffect(e, polys, warnings);
        if (!effect) e = { ...e, fillStyle: 'scan' };
      }
      if (noOv(li, e.overscan)) e = { ...e, overscanOn: false };
      if (!useZ && (e.zOffset || e.zStep)) zSkipped = true;
      // Z je Durchgang: erster Durchgang beim Z-Versatz, jeder weitere um zStep tiefer
      const pass = (p: number) => (mv.zCur = useZ ? e.zOffset + p * e.zStep : 0);

      if (!ord.innerFirst && !ord.travel && !ord.group && ord.dirOrder === 'none' && !ord.lessTurns && e.mode === 'line') {
        manualViolations += countManualViolations(polys);
      }

      emitEntry(mv, e, polys, li, sub, flip, pass, ord, whitespaceTravel(device), scanOff, effect);
      mv.zCur = 0;
    }
  };

  const graph = doc.jobGraph?.enabled ? doc.jobGraph : null;
  let stepRanges: { node: string; from: number; to: number }[] | null = null;
  if (!graph) {
    for (const li of order) await runLayer(li, 'all', orderOpts, false, {});
  } else {
    // Job graph (#551): steps in the order of the sequence chain
    const cg = compileJobGraph(graph);
    if (cg.errors.length) throw new Error(t('Laser-Ablauf: {why}', { why: cg.errors.join(' ') }));
    warnings.push(...cg.warnings.map((w) => t('Laser-Ablauf: {why}', { why: w })));
    const name = (li: number) => (layerOf(li) as { name?: string }).name || String(li);
    const done = new Map<number, Set<JobPart>>();
    const nodeName = (id: string) => {
      const n = graph.nodes.find((x) => x.id === id);
      return n ? nodeLabel(n, name) : id;
    };
    /** Own G-code of a node, checked; it goes into the job with a comment naming the node */
    const custom = (lines: string[], id: string): string[] => {
      if (!lines.length) return [];
      if (noGcode(device.fw)) {
        warnings.push(device.fw === 'ruida'
          ? t('Laser-Ablauf: Eigener G-Code in „{name}“ entfällt bei Ruida.', { name: nodeName(id) })
          : t('Laser-Ablauf: Eigener G-Code in „{name}“ entfällt bei Treiber-Plugins.', { name: nodeName(id) }));
        return [];
      }
      const bad = checkCustomGcode(lines, device.sMax);
      if (bad.length) throw new Error(t('Laser-Ablauf, Knoten „{name}“: {why}', { name: nodeName(id), why: bad.join(' ') }));
      return [`; ${asciiComment(nodeName(id))}`, ...lines];
    };
    const steps = cg.steps;
    const runStep = async (st: JobStep, k: number) => {
      if (st.kind === 'pause') {
        if (!pauseSupported(device.fw)) {
          warnings.push(t('Laser-Ablauf: Pausen gehen mit {fw} nicht und werden übersprungen.', { fw: FIRMWARES[device.fw].label }));
          return;
        }
        mv.addCode(pauseLines(device, st.message));
      } else if (st.kind === 'gcode') mv.addCode(custom(st.lines, st.node));
      else if (st.kind === 'frame') {
        // Frame around the next operation: run it into a scratch list first to know where it burns
        const next = steps.slice(k + 1).find((x): x is OpStep => x.kind === 'op');
        if (!next) return;
        const scratch = new Moves(mv.lastX(), mv.lastY());
        const main = mv;
        mv = scratch;
        try {
          await runLayer(next.layer, next.part, preset(next.order), next.order !== null, next.over);
        } finally {
          mv = main;
        }
        const b = emptyBox();
        let px = scratch.x0,
          py = scratch.y0;
        for (let i = 0; i < scratch.n; i++) {
          if (scratch.f[i] > 0 && scratch.s[i] > 0) (addPt(b, px, py), addPt(b, scratch.x[i], scratch.y[i]));
          px = scratch.x[i];
          py = scratch.y[i];
        }
        const fb = finite(b);
        if (!fb) return;
        // Laser off: rapid moves around the area, then back to where the head was, so the step starts as planned
        const back = { x: mv.lastX(), y: mv.lastY() };
        for (const [x, y] of [[fb.x0, fb.y0], [fb.x1, fb.y0], [fb.x1, fb.y1], [fb.x0, fb.y1], [fb.x0, fb.y0]]) mv.push(x, y, 0, 0, next.layer, MOVE_TRAVEL);
        mv.push(back.x, back.y, 0, 0, next.layer, MOVE_TRAVEL);
      } else {
        if (!buckets.has(st.layer)) return;
        (done.get(st.layer) ?? done.set(st.layer, new Set()).get(st.layer)!).add(st.part);
        mv.addCode(custom(st.before, st.node));
        await runLayer(st.layer, st.part, preset(st.order), st.order !== null, st.over);
        mv.addCode(custom(st.after, st.node));
      }
    };
    stepRanges = [];
    for (let k = 0; k < steps.length; k++) {
      const from = mv.n;
      await runStep(steps[k], k);
      stepRanges.push({ node: steps[k].node, from, to: mv.n });
    }
    mv.closeCode();
    // Layers (or parts of them) that no step uses are not lasered: say so
    for (const li of order) {
      const p = done.get(li);
      if (p && (p.has('all') || (p.has('inner') && p.has('outer')))) continue;
      const bk = buckets.get(li)!;
      const missing: JobPart = p?.has('outer') ? 'inner' : p?.has('inner') ? 'outer' : 'all';
      const n = partOf(bk.sets[0] ?? [], missing).length + (missing === 'inner' ? 0 : bk.images.length + bk.cuts.length);
      if (n) warnings.push(tn('Laser-Ablauf: {n} Kontur auf Layer {name} gehört zu keinem Schritt und wird nicht gelasert.', 'Laser-Ablauf: {n} Konturen auf Layer {name} gehören zu keinem Schritt und werden nicht gelasert.', n, { name: name(li) }));
    }
    const dev = stepDeviations(graph);
    if (dev.length) warnings.push(tn('Laser-Ablauf: {n} Schritt weicht von den Layer-Einstellungen ab.', 'Laser-Ablauf: {n} Schritte weichen von den Layer-Einstellungen ab.', dev.length));
  }
  if (manualViolations)
    warnings.push(
      tn(
        'Manuelle Reihenfolge: {n} innere Form wird nach ihrer äußeren Form geschnitten (innen-vor-außen verletzt) — „Innere Formen zuerst“ aktivieren oder Stapelreihenfolge im Objekte-Fenster ändern.',
        'Manuelle Reihenfolge: {n} innere Formen werden nach ihrer äußeren Form geschnitten (innen-vor-außen verletzt) — „Innere Formen zuerst“ aktivieren oder Stapelreihenfolge im Objekte-Fenster ändern.',
        manualViolations,
      ),
    );
  if (zSkipped)
    warnings.push(
      device.zAxis
        ? t('Z-Versatz übersprungen: Die Z-Achse ist als Drehachse eingestellt.')
        : t('Z-Versatz übersprungen: Für dieses Gerät ist keine Z-Achse eingestellt (Geräteeinstellungen).'),
    );
  mv.zCur = 0;
  if (mv.n) {
    const fp = finishPosition(device, start, (p) => toMachine(device, p));
    if (fp) mv.push(fp.x, fp.y, 0, 0, -1);
  }
  // Materialhöhen-Vertrag (#14): Z-Versätze sind relativ zur Starthöhe, positiv = Fokus
  // tiefer = Kopf nach unten. Überschreitet der tiefste Versatz die Materialstärke,
  // würde der Kopf ins Bett fahren — warnen statt still weiter.
  if ((device.zMaterial ?? 0) > 0) {
    let zMax = 0;
    for (let i = 0; i < mv.n; i++) {
      const zi = mv.z[i] ?? 0;
      if (zi > zMax) zMax = zi;
    }
    if (zMax > (device.zMaterial ?? 0))
      warnings.push(t('Z-Achse: tiefster Versatz {z} mm überschreitet die Materialstärke {m} mm — der Kopf könnte ins Bett fahren.', { z: num(zMax), m: num(device.zMaterial ?? 0) }));
  }
  // Vorschau: dieselben Bahnen an ihrer Lage auf dem Bett zeigen
  if (inp.forPreview && (offset.x || offset.y)) {
    for (let i = 0; i < mv.n; i++) {
      mv.x[i] -= offset.x;
      mv.y[i] -= offset.y;
    }
    mv.x0 -= offset.x;
    mv.y0 -= offset.y;
    offset = { x: 0, y: 0 };
  }

  // 4. Ausdehnung und Kontur
  const ob = jb ? { x0: jb.x0 + offset.x, y0: jb.y0 + offset.y, x1: jb.x1 + offset.x, y1: jb.y1 + offset.y } : null;
  const travel = emptyBox();
  const hullPts: Pt[] = [];
  let px = mv.x0,
    py = mv.y0;
  for (let i = 0; i < mv.n; i++) {
    if (mv.f[i] > 0) {
      addPt(travel, px, py);
      addPt(travel, mv.x[i], mv.y[i]);
      if (mv.s[i] > 0) hullPts.push({ x: px, y: py }, { x: mv.x[i], y: mv.y[i] });
    }
    px = mv.x[i];
    py = mv.y[i];
  }
  const air = order.filter((li) => layerOf(li).air || (!!buckets.get(li)?.cuts.length && imageCutSettings(inp.imgLayer(li)).air));
  const dedup = [...dedupInfo.entries()].map(([layer, d]) => ({ layer, len: d.len, lines: d.lines }));
  for (const d of dedup) {
    const L = layerOf(d.layer);
    const name = (L as { name?: string }).name ?? String(d.layer);
    warnings.push(t('{len} mm doppelte Linien zusammengefasst (Layer {name}).', { len: d.len < 10 ? d.len.toFixed(2) : d.len.toFixed(1), name }));
  }
  return { moves: mv, bounds: ob, travel: finite(travel), hull: convexHull(dedupe(hullPts)), warnings, offset, air, dedup, ...(stepRanges ? { steps: stepRanges } : {}), ...(ruidaScan.size ? { scan: [...ruidaScan] } : {}) };
}

function dedupe(pts: Pt[]): Pt[] {
  const seen = new Set<string>();
  const out: Pt[] = [];
  for (const p of pts) {
    const k = `${p.x.toFixed(3)},${p.y.toFixed(3)}`;
    if (!seen.has(k)) (seen.add(k), out.push(p));
  }
  return out;
}
