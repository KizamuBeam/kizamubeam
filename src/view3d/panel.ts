// Fenster „3D-Ansicht“: zeigt Baugruppen aus Generatoren (Box, Schublade, Einsatz, Regal, Zahnradpaar)
// zusammengesteckt, markiert Durchdringungen und lässt die Teile auseinanderziehen. Andere Konturen auf
// Schnitt-Layern liegen flach mit der eingestellten Materialdicke dort, wo sie auf der Arbeitsfläche sind.
// Teile, die mit dem Verbindungs-Werkzeug verbunden wurden, werden über die gemerkten Verbindungen zusammengesetzt.
// Gezeigt wird die Auswahl (eine gewählte Baugruppe immer ganz), ohne Auswahl alles auf der Seite.
import type { Editor } from '../editor';
import type { GenShape, Mat, Obj } from '../model';
import { IDENT, inv, leaves, mul, shapeCutsThrough, visibleLeaves } from '../model';
import { boundsOf } from '../geom';
import { region } from '../ops';
import ClipperLib from 'clipper-lib';
import { Path, Paths, SCALE } from '../clip';
import { h } from '../dom';
import { locale, t, tn } from '../i18n';
import { dockWindow, isShown, onWindowShow } from '../dock';
import { objLabel } from '../objectsPanel';
import { genLabel } from '../generators';
import { asmSolids, findOverlaps, Overlap, partKey, Solid, solidBounds } from './solids';
import { onPluginResult } from '../plugins/generator';
import { flatPose, genThickness } from './poses';
import { assembleMates, MatePart } from './mates';
import { Placement, spreadApart } from './spread';
import { collectCutters, cutPlate, pathBox } from './cuts';
import { BURN, CanvasPlace, engravings, looseMarks, memberPlace } from './engrave';
import { cleanLook, DEFAULT_LOOK, layerLook, LookPreset, MaterialLook, resolveLook } from './looks';
import { lookEditor } from './lookui';
import { library } from '../materials';
import { onImageReady } from '../images';
import type { MockupBg, RenderMode, Scene3D, Viewer3D, ViewerArrangementSnapshot, ViewPreset, ViewSolid } from './viewer';
import { saveDataUrl } from '../files';
import { plateAnchor } from '../multilayer';
import { ContextAction, showEditorMenu } from '../contextMenu';
import type { Axis } from './arrange';
import type { PartHit } from './viewer';

/** Hintergründe des Mockups (Liste hier, damit three.js erst mit dem Fenster geladen wird) */
const MOCKUP_BGS: MockupBg[] = ['studio', 'white', 'grey', 'dark', 'theme'];
const RENDER_MODES: RenderMode[] = ['material', 'shadedEdges', 'layer', 'xray', 'hiddenLines', 'wireframe', 'blueprint'];
// i18n-keys-start (Namen der Hintergründe und Render-Modi, übersetzt per t(…))
const BG_NAMES: Record<MockupBg, string> = { studio: 'Studio', white: 'Weiß', grey: 'Grau', dark: 'Dunkel', theme: 'Wie die Oberfläche' };
const RENDER_MODE_NAMES: Record<RenderMode, string> = {
  material: 'Material',
  shadedEdges: 'Shaded + Kanten',
  layer: 'Layer-Farben',
  xray: 'Röntgen',
  hiddenLines: 'Hidden Lines',
  wireframe: 'Wireframe',
  blueprint: 'Blueprint',
};
// i18n-keys-end

const KEY = 'kizamubeam.view3d';
const fmt = (v: number, d = 1) => (Math.round(v * 10 ** d) / 10 ** d).toLocaleString(locale, { maximumFractionDigits: d });

const snapshotGetters = new WeakMap<Editor, () => ViewerArrangementSnapshot | null>();

/** Aktuelle Anordnung/Explosion aus dem 3D-Fenster für diesen Editor (null, wenn nicht geöffnet) */
export function getView3dSnapshot(ed: Editor): ViewerArrangementSnapshot | null {
  return snapshotGetters.get(ed)?.() ?? null;
}

/** Zuletzt in der 3D-Ansicht eingestellte Ersatz-Materialdicke (mm) */
export function loadView3dThickness(): number {
  return loadSettings().th;
}

/** Ersatz-Materialdicke der 3D-Ansicht aktualisieren (z. B. nach STEP/STL-Flachteil-Import) */
export function setView3dThickness(th: number) {
  if (!Number.isFinite(th) || th < 0.3 || th > 50) return;
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    s.th = Math.round(th * 100) / 100;
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* Speicher nicht verfügbar */
  }
}

interface Settings {
  th: number;
  overlaps: boolean;
  /** Gravuren (Füllungen, Linien, Bilder) auf den Platten zeigen */
  marks: boolean;
  /** Aussehen für Layer ohne eigenes Material */
  look: MaterialLook;
  /** Darstellungsmodus der 3D-Ansicht */
  mode: RenderMode;
  /** Außenbemaßung im Blueprint-Modus anzeigen */
  dims: boolean;
  /** Mockup-Modus: Schatten statt Raster, eigener Hintergrund */
  mockup: boolean;
  bg: MockupBg;
  /** Rohplatte (geschlossene Kontur auf einem Schnitt-Layer ohne Ausgabe) zeigen */
  stock: boolean;
}

function loadSettings(): Settings {
  const d: Settings = { th: 3, overlaps: true, marks: true, look: DEFAULT_LOOK, mode: 'material', dims: true, mockup: false, bg: 'studio', stock: true };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (s.th > 0 && s.th <= 50) d.th = Number(s.th);
    if (typeof s.overlaps === 'boolean') d.overlaps = s.overlaps;
    if (typeof s.marks === 'boolean') d.marks = s.marks;
    d.look = cleanLook(s.look) ?? d.look;
    if (RENDER_MODES.includes(s.mode)) d.mode = s.mode;
    if (typeof s.dims === 'boolean') d.dims = s.dims;
    if (typeof s.stock === 'boolean') d.stock = s.stock;
    if (typeof s.mockup === 'boolean') d.mockup = s.mockup;
    if (MOCKUP_BGS.includes(s.bg)) d.bg = s.bg;
  } catch {
    /* Speicher nicht verfügbar */
  }
  return d;
}

/** Frei gezeichnete Mehrlagenarbeiten: die gespeicherte Ankerlage hält die Montage beim Nesting zusammen. */
function collectMultiLayers(ed: Editor, selected: Obj[] | null, fallback: MaterialLook, places: Map<string, CanvasPlace>) {
  const roots = new Map<number, { o: Obj; page: number }>();
  ed.doc.pages.forEach((pg, page) => pg.objs.forEach((o) => roots.set(o.id, { o, page })));
  const wanted = selected ? new Set(selected.map((o) => o.id)) : null;
  const solids: ViewSolid[] = [];
  const ids: string[] = [];
  const used = new Set<number>();
  const items: Placement[] = [];
  let count = 0;
  for (const a of ed.doc.multiLayerAssemblies ?? []) {
    if (wanted && !a.plates.some((p) => wanted.has(p.object))) continue;
    const live = a.plates.map((p) => ({ p, root: roots.get(p.object) })).filter((x): x is { p: typeof a.plates[number]; root: { o: Obj; page: number } } => !!x.root);
    if (!live.length) continue;
    if (!wanted && live.every((x) => x.root.o.hidden)) continue;
    count++;
    const first = solids.length;
    let z = 0;
    for (let pi = 0; pi < live.length; pi++) {
      const { p, root } = live[pi];
      // Frühe Entwürfe speicherten die Objektmatrix als Anker und ließen Platten dadurch nebeneinander.
      // Diese alte Form wird beim Anzeigen einmalig als zentrierte Montage interpretiert.
      const legacyAnchor = p.anchor.every((v, i) => Math.abs(v - root.o.m[i]) < 1e-9);
      const delta = mul(legacyAnchor ? plateAnchor(root.o) : p.anchor, inv(root.o.m));
      const paths: Paths = [];
      for (const [leaf, m] of leaves([root.o])) {
        used.add(leaf.id);
        if (!shapeCutsThrough(leaf, ed.layer(leaf.layer)) || leaf.shape.kind === 'text' || leaf.shape.kind === 'image') continue;
        if (leaf.shape.kind === 'path' && leaf.shape.mark) continue;
        paths.push(...region({ ...leaf, m: mul(delta, m) }));
      }
      let part = 0;
      for (const { outer, holes } of islands(paths)) {
        const key = `ml:${a.id}:${pi}:${part++}`;
        const polys = [outer, ...holes].map((q) => q.map((v) => ({ x: v.X / SCALE, y: v.Y / SCALE })));
        solids.push({ key, label: p.name, polys, pose: flatPose(0, 0, z), th: p.thickness, group: `ml:${a.id}`, layer: root.o.layer, look: resolveLook(p.look ?? fallback) });
        places.set(key, { page: root.page, toLocal: delta });
      }
      z += p.thickness;
    }
    ids.push(`ml:${a.id}`);
    items.push({ parts: solids.slice(first), order: Math.min(...live.map((x) => x.p.object)) });
  }
  return { solids, ids, used, count, items };
}

/**
 * Gezeichnete Formen auf Schnitt-Layern, die eine Platte überdecken, schneiden sie aus: ganz darin ein Loch, am Rand eine Kerbe
 * (wie beim Lasern, siehe cuts.ts und collectMates). Gilt für Teile von Generator-Baugruppen und für Platten von
 * Mehrlagenarbeiten. Liefert die IDs der Formen, die wirklich etwas geschnitten haben; sie sind dann keine eigenen Platten mehr.
 */
function cutPlates(ed: Editor, targets: ViewSolid[], places: Map<string, CanvasPlace>, skip: Set<number>): Set<number> {
  const consumed = new Set<number>();
  if (!targets.length) return consumed;
  const cutters = collectCutters(ed.doc.pages.map((pg) => pg.objs), (i) => ed.layer(i), skip);
  for (const s of targets) {
    const pl = places.get(s.key);
    if (!pl) continue;
    const r = cutPlate(s.polys, pl.page, pl.toLocal, cutters);
    if (!r) continue;
    s.polys = r.polys;
    for (const id of r.used) consumed.add(id);
  }
  return consumed;
}

/** Teile für die Ansicht sammeln; liefert auch einen Schlüssel, der sich nur ändert, wenn andere Objekte gezeigt werden */
export function collectScene(ed: Editor, th: number, marks = true, fallback: MaterialLook = DEFAULT_LOOK, showStock = true, wholePage?: Set<Obj>): { scene: Scene3D; key: string; asms: number; loose: Obj[] } {
  // wholePage: Plattenlage der ganzen Seite, um die angegebenen Gravuren zu prüfen (ohne Auswahl)
  const sel = wholePage ? [] : ed.sel;
  const roots = sel.length ? sel : ed.doc.objs.filter((o) => !o.hidden);
  const solids: ViewSolid[] = [];
  const ids: (number | string)[] = [];
  const asmDone = new Set<string>();
  /** Lage jeder Platte auf der Arbeitsfläche (für die Gravuren) */
  const places = new Map<string, CanvasPlace>();
  const multi = collectMultiLayers(ed, sel.length ? roots : null, fallback, places);
  solids.push(...multi.solids);
  ids.push(...multi.ids);
  let asms = multi.count;
  // Flache Konturen je Dicke sammeln: Ineinanderliegende Konturen sind wie beim Lasern Löcher
  const flats = new Map<number, { paths: Paths; sheet: Paths; names: { label: string; box: number[]; layer: number; id: number }[] }>();
  const flat = (o: Obj, m: Obj['m'], thick: number) => {
    const L = ed.layer(o.layer);
    // Gravur- und Markierungs-Layer (#265) bilden keine Platten, ihre Formen werden graviert (engrave.ts)
    if (!shapeCutsThrough(o, L) || o.shape.kind === 'text' || o.shape.kind === 'image') return;
    // Beschriftung eines Generator-Teils (Schichtnummer) ist Gravur, auch wenn sie geschlossen ist
    if (o.shape.kind === 'path' && o.shape.mark) return;
    const paths = region({ ...o, m });
    if (!paths.length) return;
    const f = flats.get(thick) ?? { paths: [], sheet: [], names: [] };
    flats.set(thick, f);
    // Ohne Ausgabe = Rohplatte (Issue #326): Teile darauf bleiben Teile, die Platte bekommt Löcher an ihrer Stelle
    (L.output ? f.paths : f.sheet).push(...paths);
    f.names.push({ label: o.shape.kind === 'gen' ? genLabel(o.shape) : objLabel(o), box: pathBox(paths), layer: o.layer, id: o.id });
    ids.push(o.id);
  };
  /** Lose Formen: erst nach den Baugruppen entscheiden, ob sie Platten schneiden (Loch, Kerbe) oder eigene Platten sind */
  const looseShapes: { o: Obj; m: Obj['m']; thick: number }[] = [];
  // Eine Auswahl zeigt auch ausgeblendete Objekte, die ganze Seite nur sichtbare
  const shown = [...(sel.length ? leaves(roots) : visibleLeaves(roots))];
  const all = shown.filter(([o]) => !multi.used.has(o.id));
  const mated = collectMates(ed, all, th, places);
  for (const g of mated.groups) {
    solids.push(...g);
    ids.push(...g.map((x) => x.key));
  }
  asms += mated.groups.length;
  /** Blöcke der Ansicht, die sich nicht überdecken dürfen (siehe spreadApart) */
  const items: Placement[] = [...multi.items];
  /** Platten, in die Formen Löcher und Kerben schneiden dürfen */
  const targets: ViewSolid[] = [...multi.solids];
  mated.groups.forEach((g, i) => items.push({ parts: g, order: mated.orders[i] }));
  for (const [o, m] of all) {
    if (mated.used.has(o.id)) continue;
    const s = o.shape;
    if (s.kind === 'gen' && s.asm) {
      if (asmDone.has(s.asm)) continue;
      const members = ed.asmMembers(s.asm);
      const keys = new Set(members.map((x) => (x.o.shape as GenShape).part ?? 'main'));
      const found = asmSolids(s.gen, s.params, th, keys);
      // While a plugin computes, the parts show flat; its result redraws the view (onPluginResult)
      const parts = found === 'pending' ? null : found;
      if (!parts) {
        // Ohne räumlichen Aufbau (oder mit fehlerhaften Parametern): flach zeigen wie andere Konturen
        looseShapes.push({ o, m, thick: genThickness(s.params, th) });
        continue;
      }
      asmDone.add(s.asm);
      asms++;
      placeAssembly(parts, members.map((x) => x.o).filter((x) => onPage(ed, x)));
      const placed: ViewSolid[] = [];
      for (const p of parts) {
        const key = `${s.asm}:${p.key}`;
        // A strip of a bent part takes place and layer from its part
        const mem = members.find((x) => ((x.o.shape as GenShape).part ?? 'main') === partKey(p));
        const vs = { ...p, key, ...(p.part !== undefined && { part: `${s.asm}:${p.part}` }), group: s.asm, layer: (mem ?? members[0])?.o.layer ?? o.layer };
        solids.push(vs);
        placed.push(vs);
        targets.push(vs);
        const pl = mem && memberPlace(ed, mem.o);
        if (pl) places.set(key, pl);
      }
      ids.push(s.asm);
      items.push({ parts: placed, order: Math.min(...members.map((x) => x.o.id)) });
    } else if (s.kind === 'gen') looseShapes.push({ o, m, thick: genThickness(s.params, th) });
    else looseShapes.push({ o, m, thick: th });
  }
  // Formen, die Platten berühren, schneiden Löcher und Kerben hinein; nur die übrigen sind eigene Platten
  const consumed = cutPlates(ed, targets, places, new Set([...multi.used, ...mated.used]));
  for (const x of looseShapes)
    if (consumed.has(x.o.id)) ids.push(x.o.id);
    else flat(x.o, x.m, x.thick);
  for (const id of consumed) if (!ids.includes(id)) ids.push(id);
  const loose: Placement[] = [];
  /** Rohplatten bleiben liegen; ausgeblendet zählen sie trotzdem als Fläche für Gravuren */
  const stockSolids: ViewSolid[] = [];
  let n = 0;
  for (const [thick, f] of flats)
    for (const { outer, holes, sheet } of [...islands(f.paths).map((i) => ({ ...i, sheet: false })), ...sheetIslands(f.sheet, f.paths).map((i) => ({ ...i, sheet: true }))]) {
      const box = pathBox([outer]);
      // Name des Objekts, dessen Umriss die Insel ist, sonst durchnummeriert
      const named = f.names.find((x) => x.box.every((v, i) => Math.abs(v - box[i]) < 10));
      // Material: Layer des Umrisses, sonst der erste Teil, der in der Insel liegt
      const layer = named?.layer ?? f.names.find((x) => x.box[0] >= box[0] && x.box[1] >= box[1] && x.box[2] <= box[2] && x.box[3] <= box[3])?.layer ?? f.names[0]?.layer ?? 0;
      const polys = [outer, ...holes].map((p) => p.map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE })));
      n++;
      const plate: ViewSolid = { key: `f${n}`, label: named?.label ?? t('Teil {n}', { n }), polys, pose: flatPose(), th: thick, group: `f${n}`, layer };
      if (sheet) stockSolids.push(plate);
      else loose.push({ parts: [plate], order: named?.id ?? 1e9 + n });
      if (!sheet || showStock) solids.push(plate);
      places.set(`f${n}`, { page: ed.doc.page, toLocal: IDENT });
    }
  // Blöcke, die sich überdecken (z. B. Baugruppen nach dem Verschachteln), nebeneinanderlegen; lose Platten weichen aus
  spreadApart(items, loose);
  // Aussehen je Platte aus ihrem Layer
  const looks = new Map<number, LookPreset>();
  for (const s of solids) {
    if (!s.look) {
      const li = s.layer ?? 0;
      if (!looks.has(li)) looks.set(li, resolveLook(layerLook(ed.layer(li), (id) => library.get(id)?.material, fallback)));
      s.look = looks.get(li);
    }
    if (!s.layerColor) s.layerColor = ed.layerDrawColor?.(s.layer ?? 0);
  }
  if (marks) {
    const eng = engravings(ed, solids, places, (s) => (s as ViewSolid).look?.engrave ?? BURN);
    for (const s of solids) s.engraving = eng.get(s.key);
  }
  // Gravuren ohne Platte fehlen in der Ansicht: nur die gezeigten Objekte prüfen (eine Auswahl, sonst die sichtbaren der Seite)
  let bare = looseMarks(ed, showStock ? solids : [...solids, ...stockSolids], places, wholePage ?? new Set(shown.map(([o]) => o)));
  // Eine Auswahl zeigt nur ihre Platten: Liegt die Gravur auf einer anderen Platte der Seite, ist sie nicht lose
  if (bare.length && sel.length) bare = collectScene(ed, th, false, fallback, true, new Set(bare)).loose;
  const overlaps = findOverlaps(solids);
  return { scene: { solids, overlaps }, key: `${th}|${ids.join(',')}`, asms, loose: bare };
}

/** Darf ein Objekt als Platte (bzw. als Loch darin) erscheinen? Nur geschlossene Konturen auf Schnitt-Layern. */
const cutShape = (ed: Editor, o: Obj) => shapeCutsThrough(o, ed.layer(o.layer)) && o.shape.kind !== 'text' && o.shape.kind !== 'image' && !(o.shape.kind === 'gen' && o.shape.asm);

/** Punkt in der Fläche (Gerade-Ungerade über alle Konturen) */
const inRegion = (paths: Paths, pt: { X: number; Y: number }) => paths.filter((p) => ClipperLib.Clipper.PointInPolygon(pt, p) !== 0).length % 2 === 1;

/**
 * Über Verbindungen zusammenhängende Teile: Wird eines gezeigt, kommt die ganze Gruppe dazu. Formen, die ganz in
 * einer solchen Platte liegen (Löcher, Schlitze auf einer Hilfslinie), werden zu Löchern der Platte.
 */
function collectMates(ed: Editor, shown: [Obj, Mat][], th: number, places: Map<string, CanvasPlace>): { groups: ViewSolid[][]; orders: number[]; used: Set<number> } {
  // Verbundene Teile auf allen Seiten (z. B. nach dem Verschachteln auf mehrere Platten verteilt)
  const page = new Map<number, [Obj, Mat]>();
  const pageNo = new Map<number, number>();
  ed.doc.pages.forEach((pg, i) => {
    for (const [o, m] of leaves(pg.objs)) {
      page.set(o.id, [o, m]);
      pageNo.set(o.id, i);
    }
  });
  const graph = new Map<number, number[]>();
  const link = (x: number, y: number) => (graph.get(x) ?? graph.set(x, []).get(x)!).push(y);
  for (const [o] of page.values())
    for (const mt of o.mates ?? [])
      if (mt.to !== o.id && page.has(mt.to)) {
        link(o.id, mt.to);
        link(mt.to, o.id);
      }
  const used = new Set<number>();
  if (!graph.size) return { groups: [], orders: [], used };
  const ids = new Set<number>();
  for (const [o] of shown) {
    if (!graph.has(o.id) || ids.has(o.id)) continue;
    const queue = [o.id];
    ids.add(o.id);
    while (queue.length)
      for (const y of graph.get(queue.shift()!)!)
        if (!ids.has(y)) {
          ids.add(y);
          queue.push(y);
        }
  }
  if (!ids.size) return { groups: [], orders: [], used };
  const regions = new Map<number, Paths>();
  for (const id of ids) {
    const [o, m] = page.get(id)!;
    regions.set(id, region({ ...o, m }));
    used.add(id);
  }
  // Formen in den Platten zu Löchern machen
  for (const [o, m] of page.values()) {
    if (ids.has(o.id) || !cutShape(ed, o)) continue;
    const paths = region({ ...o, m });
    if (!paths.length) continue;
    const box = pathBox(paths);
    for (const [id, own] of regions) {
      // Löcher nur aus derselben Seite: Seiten liegen übereinander auf demselben Bett
      if (pageNo.get(id) !== pageNo.get(o.id)) continue;
      const pb = pathBox(own);
      if (box[0] < pb[0] || box[1] < pb[1] || box[2] > pb[2] || box[3] > pb[3]) continue;
      if (!paths.every((p) => inRegion(own, p[0]))) continue;
      own.push(...paths);
      used.add(o.id);
      break;
    }
  }
  const parts: MatePart[] = [...ids].map((id) => {
    const [o, m] = page.get(id)!;
    const merged = ClipperLib.Clipper.SimplifyPolygons(regions.get(id)!, ClipperLib.PolyFillType.pftEvenOdd);
    return { id, label: objLabel(o), polys: merged.map((p) => p.map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE }))), m, mates: o.mates ?? [] };
  });
  const r = assembleMates(parts, th);
  const byGroup = new Map<string, ViewSolid[]>();
  for (const s of r.solids) {
    const g = r.groups.get(s.part ?? s.key)!;
    if (!byGroup.has(g)) byGroup.set(g, []);
    // A bent strip comes as several solids (key "id~n", part "id")
    const id = Number(s.part ?? s.key);
    byGroup.get(g)!.push({ ...s, key: 'm' + s.key, ...(s.part !== undefined ? { part: 'm' + s.part } : {}), group: g, layer: page.get(id)?.[0].layer });
    // Konturen liegen in Koordinaten der Arbeitsfläche ihrer Seite (bent strips: along the strip)
    places.set('m' + s.key, { page: pageNo.get(id) ?? ed.doc.page, toLocal: r.frames.get(id) ?? IDENT });
  }
  // Jede Gruppe unter die Mitte ihrer Teile auf der Arbeitsfläche
  for (const g of byGroup.values()) {
    const pts = g.flatMap((s) => s.polys.flat());
    const xs = pts.map((q) => q.x),
      ys = pts.map((q) => q.y);
    placeAt(g, (Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2);
  }
  const groups = [...byGroup.values()];
  // Reihenfolge nach der kleinsten Objekt-ID der Gruppe (Schlüssel der Teile: „m“ + ID)
  return { groups, orders: groups.map((g) => Math.min(...g.map((x) => parseInt(x.key.slice(1), 10)))), used };
}

/** Rohplatten: Fläche der Platten ohne die Teile, die darauf liegen (diese bleiben eigene Platten) */
function sheetIslands(sheet: Paths, parts: Paths): { outer: Path; holes: Path[] }[] {
  return sheet.length ? islands(sheet, parts) : [];
}

/** Konturen nach Gerade-Ungerade-Regel in zusammenhängende Flächen mit ihren Löchern zerlegen; `minus` wird abgezogen */
function islands(paths: Paths, minus: Paths = []): { outer: Path; holes: Path[] }[] {
  const c = new ClipperLib.Clipper();
  c.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
  if (minus.length) c.AddPaths(minus, ClipperLib.PolyType.ptClip, true);
  const tree = new ClipperLib.PolyTree();
  c.Execute(minus.length ? ClipperLib.ClipType.ctDifference : ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftEvenOdd, ClipperLib.PolyFillType.pftEvenOdd);
  const out: { outer: Path; holes: Path[] }[] = [];
  const walk = (node: ClipperLib.PolyNode) => {
    for (const ch of node.Childs()) {
      if (ch.IsHole()) continue;
      out.push({ outer: ch.Contour(), holes: ch.Childs().map((x) => x.Contour()) });
      for (const hole of ch.Childs()) walk(hole);
    }
  };
  walk(tree);
  return out;
}

const onPage = (ed: Editor, o: Obj) => [...leaves(ed.doc.objs)].some(([l]) => l === o);

/** Baugruppe so legen, dass ihre Mitte unter der Mitte ihrer Teile auf der Arbeitsfläche liegt (Boden auf Z = 0) */
function placeAssembly(parts: Solid[], onCanvas: Obj[]) {
  const c = boundsOf(onCanvas);
  placeAt(parts, c ? c.x + c.w / 2 : 0, c ? c.y + c.h / 2 : 0);
}

/** Teile so verschieben, dass ihre Mitte unter dem Punkt (cx, cy) der Arbeitsfläche liegt und der Boden auf Z = 0 */
function placeAt(parts: Solid[], cx: number, cy: number) {
  const b = parts.map(solidBounds);
  const min = [0, 1, 2].map((k) => Math.min(...b.map((x) => x.min[k])));
  const max = [0, 1, 2].map((k) => Math.max(...b.map((x) => x.max[k])));
  const d = [cx - (min[0] + max[0]) / 2, -cy - (min[1] + max[1]) / 2, -min[2]];
  for (const p of parts) p.pose = { ...p.pose, o: [p.pose.o[0] + d[0], p.pose.o[1] + d[1], p.pose.o[2] + d[2]] };
}

function overlapText(list: Overlap[], solids: ViewSolid[]): string {
  if (!list.length) return t('Keine Überschneidungen');
  const name = (k: string) => {
    const s = solids.find((x) => partKey(x) === k);
    // Bei Baugruppen nur den Teil nennen („Box …: Boden“ → „Boden“)
    return s ? (s.label.includes(': ') ? s.label.slice(s.label.lastIndexOf(': ') + 2) : s.label) : k;
  };
  const vol = list.reduce((s, o) => s + o.volume, 0);
  const worst = [...list].sort((a, b) => b.volume - a.volume).slice(0, 3);
  return (
    t('Überschneidungen: {n}, zusammen {v} mm³', { n: list.length, v: fmt(vol) }) +
    ': ' +
    worst.map((o) => `${name(o.a)} / ${name(o.b)}`).join(', ') +
    (list.length > 3 ? ' …' : '')
  );
}

export function buildView3dPanel(ed: Editor) {
  const body = dockWindow('view3d', t('3D-Ansicht'), { float: { w: 640, h: 500 } });
  const set = loadSettings();
  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(set));
    } catch {
      /* Speicher nicht verfügbar */
    }
  };
  const host = h('div', { class: 'v3d-canvas' });
  const status = h('div', { class: 'v3d-status' });
  const statusText = h('span', {});
  /** Gravuren ohne Teil (Issue #326): Klick wählt sie auf der Arbeitsfläche aus */
  let loose: Obj[] = [];
  const looseBtn = h('button', {
    class: 'v3d-loose',
    hidden: true,
    title: t('Diese Gravuren auf der Arbeitsfläche auswählen. Sie liegen auf keinem Teil: In der Ansicht fehlen sie, und beim Lasern träfen sie die Arbeitsfläche.'),
    onclick: () => {
      ed.setSel(loose.filter((o) => ed.doc.objs.includes(o) && ed.selectable(o)));
      ed.redraw();
    },
  });
  status.append(statusText, looseBtn);
  const hint = h('div', { class: 'v3d-empty' }, t('Wähle eine Baugruppe (z. B. eine Box) oder Teile aus. Ohne Auswahl zeigt die Ansicht alle Schnitte der Seite.'));
  const explode = h('input', { type: 'range', min: '0', max: '1.5', step: '0.01', value: '0', title: t('Teile auseinanderziehen') }) as HTMLInputElement;
  const spinBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const spinLbl = h('label', { class: 'v3d-check', title: t('Zahnräder drehen') }, spinBox, t('Drehen'));
  const ovBox = h('input', { type: 'checkbox', checked: set.overlaps }) as HTMLInputElement;
  const markBox = h('input', { type: 'checkbox', checked: set.marks }) as HTMLInputElement;
  const stockBox = h('input', { type: 'checkbox', checked: set.stock }) as HTMLInputElement;
  const mockBox = h('input', { type: 'checkbox', checked: set.mockup }) as HTMLInputElement;
  const bgSel = h(
    'select',
    { title: t('Hintergrund des Mockups'), hidden: !set.mockup },
    ...MOCKUP_BGS.map((b) => h('option', { value: b, selected: b === set.bg }, t(BG_NAMES[b]))),
  ) as HTMLSelectElement;
  const modeSel = h(
    'select',
    { title: t('Darstellungsmodus der 3D-Ansicht') },
    ...RENDER_MODES.map((m) => h('option', { value: m, selected: m === set.mode }, t(RENDER_MODE_NAMES[m]))),
  ) as HTMLSelectElement;
  const dimsBox = h('input', { type: 'checkbox', checked: set.dims }) as HTMLInputElement;
  const dimsLbl = h('label', { class: 'v3d-check', hidden: set.mode !== 'blueprint', title: t('Außenmaße in mm im Blueprint-Modus anzeigen') }, dimsBox, t('Bemaßung'));
  const shotBtn = h('button', {
    class: 'small',
    title: t('Die aktuelle Ansicht in doppelter Auflösung als PNG speichern, z. B. als Mockup für Kunden'),
    onclick: async () => {
      if (!viewer) return;
      await saveDataUrl(t('mockup.png'), 'PNG', 'png', viewer.snapshot(2));
    },
  }, t('Bild speichern …'));
  const export3dBtn = h('button', {
    class: 'small',
    title: t('Baugruppe oder Teile als 3D-Modell (STEP oder STL) exportieren'),
    onclick: () => {
      void import('../export3d/dialog').then((m) => m.export3d(ed));
    },
  }, t('3D exportieren …'));
  /** Shown once parts are hidden, transparent, moved or rotated */
  const resetBtn = h('button', {
    class: 'small',
    hidden: true,
    title: t('Alle Teile wieder einblenden, undurchsichtig zeigen und an ihren Platz in der Baugruppe setzen'),
    onclick: () => viewer?.resetParts(),
  }, t('Anordnung zurücksetzen'));
  const thIn = h('input', { type: 'number', min: '0.3', max: '50', step: '0.1', value: String(set.th), class: 'v3d-th' }) as HTMLInputElement;
  const view = (p: ViewPreset) => viewer?.view(p);
  const bar = h(
    'div',
    { class: 'v3d-bar' },
    h('button', { class: 'small', title: t('Schräg von vorne'), onclick: () => view('iso') }, t('3D')),
    h('button', { class: 'small', title: t('Von oben'), onclick: () => view('top') }, t('Oben|3D')),
    h('button', { class: 'small', title: t('Von vorne'), onclick: () => view('front') }, t('Vorne|3D')),
    h('label', { class: 'v3d-look', title: t('Darstellungsmodus der 3D-Ansicht') }, t('Darstellung'), modeSel),
    dimsLbl,
    h('label', { class: 'v3d-range', title: t('Teile auseinanderziehen') }, t('Explosion'), explode),
    spinLbl,
    h('label', { class: 'v3d-check', title: t('Bereiche, in denen sich Teile durchdringen, rot zeigen') }, ovBox, t('Überschneidungen')),
    h('label', { class: 'v3d-check', title: t('Füllungen, gravierte Linien und Bilder auf den Teilen zeigen') }, markBox, t('Gravuren')),
    h('label', { class: 'v3d-check', title: t('Rohplatten zeigen: geschlossene Konturen auf einem Schnitt-Layer ohne Ausgabe. Teile darauf bleiben Teile, die Platte bekommt Löcher an ihrer Stelle.') }, stockBox, t('Rohplatte')),
    h('label', { class: 'v3d-th-lbl', title: t('Für Teile ohne eigene Materialdicke (z. B. Zahnräder und gezeichnete Formen)') }, t('Dicke'), thIn, 'mm'),
    h('label', { class: 'v3d-look', title: t('Aussehen für Layer ohne eigenes Material. Eigenes Aussehen je Schnitt-Layer im Layer-Dialog (Doppelklick auf den Layer).') },
      t('Material'),
      lookEditor(() => set.look, (v) => {
        set.look = v ?? DEFAULT_LOOK;
        save();
        update();
      }),
    ),
    h('label', { class: 'v3d-check', title: t('Ohne Raster, mit weichen Schatten und eigenem Hintergrund, z. B. für Bilder für Kunden') }, mockBox, t('Mockup')),
    bgSel,
    shotBtn,
    export3dBtn,
    resetBtn,
  );
  body.append(bar, h('div', { class: 'v3d-stage' }, host, hint), status);

  let viewer: Viewer3D | null = null;
  snapshotGetters.set(ed, () => (viewer && isShown('view3d') ? viewer.arrangementSnapshot() : null));
  let loading: Promise<void> | null = null;
  let lastKey = '';
  let info = '';
  let queued = 0;
  /** A part is being moved or rotated: the status line shows the hint */
  let arranging = false;

  const update = () => {
    window.clearTimeout(queued);
    queued = 0;
    if (!viewer || !isShown('view3d')) return;
    // Während eines Ziehens auf der Arbeitsfläche nicht neu aufbauen (Issue #243): später erneut versuchen, damit die
    // Ansicht nach dem Loslassen einmal folgt, egal wie das Ziehen endet (Loslassen, Esc, Ziehen ohne Ereignis)
    if (ed.drag) {
      queued = window.setTimeout(update, 150);
      return;
    }
    const { scene, key, asms, loose: lone } = collectScene(ed, set.th, set.marks, set.look, set.stock);
    loose = lone;
    hint.hidden = scene.solids.length > 0;
    viewer.setScene(scene, key !== lastKey);
    lastKey = key;
    spinLbl.hidden = !scene.solids.some((s) => s.spin);
    if (spinLbl.hidden && spinBox.checked) {
      spinBox.checked = false;
      viewer.setSpin(false);
    }
    const parts = scene.solids.length
      ? t('Teile: {n}', { n: new Set(scene.solids.map(partKey)).size }) + (asms ? ` (${t('Baugruppen: {n}', { n: asms })})` : '')
      : '';
    info = parts ? `${parts} · ${set.overlaps ? overlapText(scene.overlaps, scene.solids) : ''}` : '';
    if (!arranging) statusText.textContent = info;
    resetBtn.hidden = !viewer.arranged();
    looseBtn.hidden = !loose.length;
    looseBtn.textContent = (info ? ' · ' : '') + tn('{n} Gravur ohne Teil', '{n} Gravuren ohne Teil', loose.length);
    status.classList.toggle('v3d-bad', set.overlaps && scene.overlaps.length > 0);
  };
  const schedule = () => {
    if (!queued) queued = window.setTimeout(update, 150);
  };

  /** Short name of a part of an assembly („Box …: Boden“ → „Boden“) and the assembly („Box …“) */
  const shortName = (label: string) => (label.includes(': ') ? label.slice(label.lastIndexOf(': ') + 2) : label);
  const groupName = (label: string) => (label.includes(': ') ? label.slice(0, label.lastIndexOf(': ')) : t('Baugruppe'));

  /** Actions for one part or a whole assembly */
  const arrangeActions = (v: Viewer3D, keys: string[], hit: PartHit, one: boolean): ContextAction[] => {
    const ghost = keys.every((k) => v.isGhost(k));
    const turn = (axis: Axis, deg: number): ContextAction => ({
      id: `v3d-rot-${axis}${deg}`,
      label: t('{deg}° um {axis}', { deg: deg > 0 ? `+${deg}` : String(deg), axis: axis.toUpperCase() }),
      run: () => v.rotateParts(keys, axis, deg),
    });
    return [
      { id: 'v3d-hide', label: t('Ausblenden'), run: () => v.setHidden(keys, true) },
      { id: 'v3d-ghost', label: t('Transparent'), checked: ghost, run: () => v.setGhost(keys, !ghost) },
      { id: 'v3d-move', label: t('Verschieben'), run: () => v.startArrange('move', keys, hit.point) },
      {
        id: 'v3d-rotate',
        label: t('Drehen'),
        run: () => {},
        items: [
          { id: 'v3d-rotate-free', label: t('Mit der Maus drehen'), run: () => v.startArrange('rotate', keys) },
          turn('x', 90),
          turn('x', -90),
          turn('y', 90),
          turn('y', -90),
          turn('z', 90),
          turn('z', -90),
          { id: 'v3d-rot-flip', label: t('Umdrehen (180° um X)'), run: () => v.rotateParts(keys, 'x', 180) },
        ],
      },
      { id: 'v3d-only', label: one ? t('Nur dieses Teil zeigen') : t('Nur diese Baugruppe zeigen'), run: () => v.isolate(keys) },
      { id: 'v3d-reset', label: t('Lage zurücksetzen'), enabled: keys.some((k) => v.isMoved(k) || v.isGhost(k)), run: () => v.resetParts(keys) },
    ];
  };

  const showMenu = (x: number, y: number, hit: PartHit | null) => {
    const v = viewer;
    if (!v) return;
    const groups: ContextAction[][] = [];
    if (hit) {
      groups.push([{ id: 'v3d-title', label: shortName(hit.label), enabled: false, run: () => {} }, ...arrangeActions(v, [hit.key], hit, true)]);
      if (hit.groupKeys.length > 1)
        groups.push([{ id: 'v3d-group', label: t('Ganze Baugruppe: {name}', { name: groupName(hit.label) }), run: () => {}, items: arrangeActions(v, hit.groupKeys, hit, false) }]);
    }
    const hidden = v.partList().filter((p) => v.isHidden(p.key));
    const more: ContextAction[] = [];
    if (hidden.length)
      more.push(
        { id: 'v3d-hidden', label: t('Einblenden'), run: () => {}, items: hidden.map((p) => ({ id: `v3d-show-${p.key}`, label: p.label, run: () => v.setHidden([p.key], false) })) },
        { id: 'v3d-show-all', label: t('Alle einblenden'), run: () => v.showAll() },
      );
    if (v.arranged()) more.push({ id: 'v3d-reset-all', label: t('Anordnung zurücksetzen'), run: () => v.resetParts() });
    groups.push(more);
    if (groups.every((g) => !g.length)) return;
    showEditorMenu(x, y, groups);
  };

  const open = () => {
    if (!loading)
      loading = import('./viewer')
        .then(({ Viewer3D }) => {
          try {
            viewer = new Viewer3D(host);
          } catch (e) {
            hint.hidden = false;
            hint.textContent = t('3D-Darstellung nicht möglich: {msg}', { msg: e instanceof Error ? e.message : String(e) });
            return;
          }
          viewer.onHover = (label) => {
            if (!arranging) statusText.textContent = label ?? info;
          };
          viewer.onContextMenu = showMenu;
          viewer.arrangeTexts = {
            move: (axis, mm) =>
              (axis ? t('Verschieben entlang {axis}: {d}', { axis: axis.toUpperCase(), d: mm }) : t('Verschieben: {d}', { d: mm })) +
              ' · ' +
              t('Klick setzt, Esc bricht ab, X/Y/Z sperrt die Achse, Umschalt: ganze mm'),
            rotate: (axis, deg) => t('Drehen um {axis}: {d}', { axis: axis.toUpperCase(), d: deg }) + ' · ' + t('Klick setzt, Esc bricht ab, X/Y/Z wählt die Achse, Umschalt: 15°-Schritte'),
          };
          viewer.onArrangeHint = (text) => {
            arranging = text !== null;
            statusText.textContent = text ?? info;
          };
          viewer.onArrangeChange = () => (resetBtn.hidden = !viewer?.arranged());
          viewer.isVisible = () => isShown('view3d');
          viewer.setExplode(Number(explode.value));
          viewer.setShowOverlaps(set.overlaps);
          viewer.setMockup(set.mockup, set.bg);
          viewer.setBlueprintLabels({ iso: t('3D'), front: t('Vorne|3D'), top: t('Oben|3D'), side: t('Seite|3D'), dims: set.dims });
          viewer.setRenderMode(set.mode);
          lastKey = '';
          update();
          viewer.setActive(isShown('view3d'));
        })
        .catch((e) => {
          hint.hidden = false;
          hint.textContent = t('3D-Darstellung nicht möglich: {msg}', { msg: String(e) });
        });
    else if (viewer) {
      update();
      viewer.setActive(true);
    }
  };
  onWindowShow('view3d', open);
  // The dock does not report windows that are already visible when the app starts (saved layout), so the
  // viewer would never load until the window is closed and reopened. Check once the dock is built.
  window.setTimeout(() => {
    if (isShown('view3d')) open();
  }, 0);
  explode.addEventListener('input', () => viewer?.setExplode(Number(explode.value)));
  spinBox.addEventListener('change', () => viewer?.setSpin(spinBox.checked));
  ovBox.addEventListener('change', () => {
    set.overlaps = ovBox.checked;
    save();
    viewer?.setShowOverlaps(set.overlaps);
    update();
  });
  stockBox.addEventListener('change', () => {
    set.stock = stockBox.checked;
    save();
    update();
  });
  markBox.addEventListener('change', () => {
    set.marks = markBox.checked;
    save();
    update();
  });
  modeSel.addEventListener('change', () => {
    set.mode = modeSel.value as RenderMode;
    dimsLbl.hidden = set.mode !== 'blueprint';
    save();
    viewer?.setRenderMode(set.mode);
  });
  dimsBox.addEventListener('change', () => {
    set.dims = dimsBox.checked;
    save();
    viewer?.setBlueprintLabels({ dims: set.dims });
  });
  const mockChanged = () => {
    set.mockup = mockBox.checked;
    set.bg = bgSel.value as MockupBg;
    bgSel.hidden = !set.mockup;
    save();
    viewer?.setMockup(set.mockup, set.bg);
  };
  mockBox.addEventListener('change', mockChanged);
  bgSel.addEventListener('change', mockChanged);
  thIn.addEventListener('change', () => {
    const v = Number(thIn.value.replace(',', '.'));
    if (v >= 0.3 && v <= 50) set.th = v;
    thIn.value = String(set.th);
    save();
    update();
  });
  ed.on((what) => {
    if (what !== 'doc' && what !== 'sel') return;
    if (!isShown('view3d')) return;
    // Fallback: if the window became visible without onShow, load the viewer now instead of doing nothing
    if (!viewer && !loading) open();
    else schedule();
  });
  // Neue oder geänderte Bibliotheksmaterialien können das Aussehen ändern
  library.on(() => {
    if (isShown('view3d')) schedule();
  });
  // Generators that are plugins compute in their Worker: draw again when a result arrives
  onPluginResult(() => {
    if (isShown('view3d')) schedule();
  });
  // Bilder werden im Hintergrund aufbereitet: danach die Gravuren neu zeichnen
  onImageReady(() => {
    if (set.marks && isShown('view3d')) schedule();
  });
}
