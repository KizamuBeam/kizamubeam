// Collect 3D solids for STEP / STL export from an Editor document without DOM dependencies.
// Shares the same geometry rules as the 3D view (src/view3d/panel.ts), while adding:
// - Distinct scopes: 'assembly', 'selection' (strict), and 'page'
// - Async plugin generator resolution (asmSolidsAsync)
// - Preservation of exact 2D contours (circles, ellipses, arcs, cubic Béziers) when not modified by Clipper
// - Flat-packed layout (unbending bent parts, packing on Z = 0)
// - Optional 3D-view arrangement override (hidden parts, moves, rotations, explode)
// - Optional origin centering (XY centered at 0, bottom at Z = 0)
import ClipperLib from 'clipper-lib';
import type { Editor } from '../editor';
import type { GenShape, Mat, Obj, Pt, SubPath } from '../model';
import { apply, IDENT, inv, leaves, mul, shapeCutsThrough, visibleLeaves } from '../model';
import { boundsOf, shapeSubs } from '../geom';
import { region } from '../ops';
import { flattenSub, Path, Paths, SCALE } from '../clip';
import { genLabel } from '../generators';
import { packParts, polySub } from '../generators/build';
import { asmSolidsAsync, partKey, Solid, solidBounds } from '../view3d/solids';
import { flatPose, genThickness, Pose, V3 } from '../view3d/poses';
import { assembleMates, MatePart } from '../view3d/mates';
import { Placement, spreadApart } from '../view3d/spread';
import { collectCutters, cutPlate, pathBox } from '../view3d/cuts';
import { CanvasPlace, memberPlace } from '../view3d/engrave';
import { DEFAULT_LOOK, layerLook, LookPreset, MaterialLook, resolveLook } from '../view3d/looks';
import type { ViewerArrangementSnapshot } from '../view3d/viewer';
import { library } from '../materials';
import { plateAnchor } from '../multilayer';
import { t } from '../i18n';
import type { ExactContour, ExactEllipse, ExactIsland } from './curves';
import type { Export3dOptions } from './options';

export interface ExportPart {
  /** Unique solid key (matches ViewSolid.key so 3D-view arrangement snapshots map cleanly) */
  key: string;
  /** Part key shared by strips of a bent part (matches partKey in view3d/solids.ts) */
  partKey: string;
  /** Assembly identifier (generator asm id, 'ml:<id>', 'm:<minId>') or null for standalone plates */
  assemblyId: string | null;
  /** Display name of the assembly (e.g. 'Box 100×80×60') or null for standalone plates */
  assemblyName: string | null;
  /** Clean part display name (e.g. 'Boden', 'Vorderseite', 'Rechteck') */
  name: string;
  /** Flattened closed 2D contours in local mm (outer + holes, even-odd rule) */
  polys: Pt[][];
  /**
   * Original exact 2D contours grouped into outer + holes when the plate was not altered by Clipper.
   * Undefined whenever Clipper modified the shape (notches, boolean unions, bent strips), falling back to `polys`.
   */
  exactIslands?: ExactIsland[];
  /** 3D pose in mm (Z-up) */
  pose: Pose;
  /** Material thickness in mm */
  th: number;
  /** Material or layer color (#rrggbb) for STEP XCAF styling */
  color?: string;
  /** True when this solid is one strip of a bent part (grouped under `partKey`) */
  isBentStrip?: boolean;
}

export interface AssemblySummary {
  id: string;
  name: string;
  partCount: number;
  selected: boolean;
}

export interface ExportModel {
  parts: ExportPart[];
  /** Logical part count (counting bent strips of one part as 1 part) */
  logicalPartCount: number;
  /** Distinct assemblies represented in `parts` */
  assemblyCount: number;
  /** All assemblies available on the current page (for dialog dropdown) */
  assemblies: AssemblySummary[];
  /** True when any exported part used the fallback thickness (loose or mated shapes without generator thickness) */
  usesFallbackThickness: boolean;
  /** True when stock plates (non-output cut contours) exist in the current scope */
  hasStock: boolean;
  /** Suggested base filename (without extension) */
  suggestedName: string;
}

/** Short label for a part of an assembly („Box …: Boden“ → „Boden“) */
export function shortPartName(label: string): string {
  const i = label.lastIndexOf(': ');
  return i >= 0 ? label.slice(i + 2) : label;
}

/** Assembly name prefix from a part label („Box …: Boden“ → „Box …“) */
export function assemblyNameFromLabel(label: string, fallback = t('Baugruppe')): string {
  const i = label.lastIndexOf(': ');
  return i >= 0 ? label.slice(0, i) : fallback;
}

function simpleObjLabel(o: Obj): string {
  if (o.name) return o.name;
  const s = o.shape;
  switch (s.kind) {
    case 'rect':
      return t('Rechteck');
    case 'ellipse':
      return t('Ellipse');
    case 'polygon':
      return s.star ? t('Stern') : t('Polygon');
    case 'path':
      return s.subs.every((sp) => sp.closed) ? t('Pfad') : t('Linie');
    case 'gen':
      return genLabel(s);
    default:
      return t('Teil');
  }
}

function transformSub(sp: SubPath, m: Mat): SubPath {
  return {
    closed: sp.closed,
    nodes: sp.nodes.map((n) => {
      const p = apply(m, n.x, n.y);
      return {
        x: p.x,
        y: p.y,
        ...(n.cin ? { cin: apply(m, n.cin.x, n.cin.y) } : {}),
        ...(n.cout ? { cout: apply(m, n.cout.x, n.cout.y) } : {}),
        ...(n.smooth ? { smooth: true } : {}),
      };
    }),
  };
}

/** Exact ellipse parameters after applying 2D affine matrix `m` (undefined if sheared) */
function transformedEllipse(rx: number, ry: number, m: Mat): ExactEllipse | undefined {
  const c = apply(m, 0, 0);
  const p1 = apply(m, rx, 0);
  const p2 = apply(m, 0, ry);
  const e1x = p1.x - c.x,
    e1y = p1.y - c.y;
  const e2x = p2.x - c.x,
    e2y = p2.y - c.y;
  const l1 = Math.hypot(e1x, e1y);
  const l2 = Math.hypot(e2x, e2y);
  if (l1 < 1e-6 || l2 < 1e-6) return undefined;
  // Reject sheared transforms (non-orthogonal axes) so Bézier fallback handles them accurately
  if (Math.abs(e1x * e2x + e1y * e2y) > 1e-5 * l1 * l2) return undefined;
  return { cx: c.x, cy: c.y, rx: l1, ry: l2, angle: Math.atan2(e1y, e1x) };
}

/** Extract closed ExactContours from a leaf object transformed by `m` */
function objExactContours(o: Obj, m: Mat): ExactContour[] {
  const subs = shapeSubs(o.shape).filter((sp) => sp.closed && sp.nodes.length > 2);
  if (!subs.length) return [];
  if (o.shape.kind === 'ellipse' && subs.length === 1) {
    return [{ sub: transformSub(subs[0], m), ellipse: transformedEllipse(o.shape.rx, o.shape.ry, m) }];
  }
  return subs.map((sp) => ({ sub: transformSub(sp, m) }));
}

function polySignedArea(p: Pt[]): number {
  let s = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += p[j].x * p[i].y - p[i].x * p[j].y;
  return s / 2;
}

function ptInPoly(q: Pt, p: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if (p[i].y > q.y !== p[j].y > q.y && q.x < ((p[j].x - p[i].x) * (q.y - p[i].y)) / (p[j].y - p[i].y) + p[i].x) c = !c;
  }
  return c;
}

/** Group non-overlapping ExactContours into outer/hole islands using even-odd containment */
export function groupExactContours(contours: ExactContour[]): ExactIsland[] {
  if (!contours.length) return [];
  const polys = contours.map((c) => flattenSub(c.sub, IDENT).map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE })));
  const valid = contours
    .map((c, i) => ({ c, poly: polys[i], area: Math.abs(polySignedArea(polys[i])) }))
    .filter((x) => x.poly.length > 2 && x.area > 1e-6);
  if (!valid.length) return [];
  const depth = valid.map((x, i) =>
    valid.reduce((cnt, y, j) => cnt + (j !== i && y.area > x.area && ptInPoly(x.poly[0], y.poly) ? 1 : 0), 0),
  );
  const outers = valid.map((_, i) => i).filter((i) => depth[i] % 2 === 0);
  const result = outers.map((i) => ({ outerIdx: i, island: { outer: valid[i].c, holes: [] as ExactContour[] } }));
  valid.forEach((x, i) => {
    if (depth[i] % 2 === 0) return;
    let best = -1;
    outers.forEach((oi, k) => {
      if (depth[oi] === depth[i] - 1 && ptInPoly(x.poly[0], valid[oi].poly) && (best < 0 || valid[oi].area < valid[outers[best]].area)) {
        best = k;
      }
    });
    if (best >= 0) result[best].island.holes.push(x.c);
  });
  return result.map((r) => r.island);
}

/** Clipper PolyTree decomposition into outer + holes (same even-odd rule as view3d/panel.ts) */
function islands(paths: Paths, minus: Paths = []): { outer: Path; holes: Path[] }[] {
  const c = new ClipperLib.Clipper();
  c.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
  if (minus.length) c.AddPaths(minus, ClipperLib.PolyType.ptClip, true);
  const tree = new ClipperLib.PolyTree();
  c.Execute(
    minus.length ? ClipperLib.ClipType.ctDifference : ClipperLib.ClipType.ctUnion,
    tree,
    ClipperLib.PolyFillType.pftEvenOdd,
    ClipperLib.PolyFillType.pftEvenOdd,
  );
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

const sheetIslands = (sheet: Paths, parts: Paths) => (sheet.length ? islands(sheet, parts) : []);

const onPage = (ed: Editor, o: Obj) => [...leaves(ed.doc.objs)].some(([l]) => l === o);

function placeAt(parts: Solid[], cx: number, cy: number) {
  if (!parts.length) return;
  const b = parts.map(solidBounds);
  const min = [0, 1, 2].map((k) => Math.min(...b.map((x) => x.min[k])));
  const max = [0, 1, 2].map((k) => Math.max(...b.map((x) => x.max[k])));
  const d = [cx - (min[0] + max[0]) / 2, -cy - (min[1] + max[1]) / 2, -min[2]];
  for (const p of parts) p.pose = { ...p.pose, o: [p.pose.o[0] + d[0], p.pose.o[1] + d[1], p.pose.o[2] + d[2]] };
}

function placeAssembly(parts: Solid[], onCanvas: Obj[]) {
  const c = boundsOf(onCanvas);
  placeAt(parts, c ? c.x + c.w / 2 : 0, c ? c.y + c.h / 2 : 0);
}

const cutShape = (ed: Editor, o: Obj) =>
  shapeCutsThrough(o, ed.layer(o.layer)) && o.shape.kind !== 'text' && o.shape.kind !== 'image' && !(o.shape.kind === 'gen' && o.shape.asm);

const inRegion = (paths: Paths, pt: { X: number; Y: number }) =>
  paths.filter((p) => ClipperLib.Clipper.PointInPolygon(pt, p) !== 0).length % 2 === 1;

/** Apply a column-major 4×4 matrix (Three.js Matrix4.elements) to a 3D Pose */
export function applyMatrix4ToPose(pose: Pose, e: readonly number[]): Pose {
  const tv = (v: V3): V3 => [
    e[0] * v[0] + e[4] * v[1] + e[8] * v[2],
    e[1] * v[0] + e[5] * v[1] + e[9] * v[2],
    e[2] * v[0] + e[6] * v[1] + e[10] * v[2],
  ];
  const tp = (v: V3): V3 => [
    e[0] * v[0] + e[4] * v[1] + e[8] * v[2] + e[12],
    e[1] * v[0] + e[5] * v[1] + e[9] * v[2] + e[13],
    e[2] * v[0] + e[6] * v[1] + e[10] * v[2] + e[14],
  ];
  return { o: tp(pose.o), u: tv(pose.u), v: tv(pose.v), n: tv(pose.n) };
}

/** Build mated-group graph across all pages so assemblies split across pages stay intact */
function buildMateGraph(ed: Editor) {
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
  for (const [o] of page.values()) {
    for (const mt of o.mates ?? []) {
      if (mt.to !== o.id && page.has(mt.to)) {
        link(o.id, mt.to);
        link(mt.to, o.id);
      }
    }
  }
  return { page, pageNo, graph };
}

function mateComponent(graph: Map<number, number[]>, start: number): number[] {
  const visited = new Set([start]);
  const queue = [start];
  while (queue.length) {
    for (const y of graph.get(queue.shift()!) ?? []) {
      if (!visited.has(y)) {
        visited.add(y);
        queue.push(y);
      }
    }
  }
  return [...visited].sort((a, b) => a - b);
}

/** List all assemblies present on the current page (for scope dropdown and auto-detection) */
export function listAssemblies(ed: Editor): AssemblySummary[] {
  const selLeafIds = new Set([...leaves(ed.sel)].map(([o]) => o.id));
  const selRootIds = new Set(ed.sel.map((o) => o.id));
  const visible = [...visibleLeaves(ed.doc.objs.filter((o) => !o.hidden))];
  const out: AssemblySummary[] = [];
  const seenGen = new Set<string>();
  const seenMl = new Set<string>();
  const seenMate = new Set<number>();

  // 1. Multi-layer assemblies
  const pageRootIds = new Set(ed.doc.objs.map((o) => o.id));
  for (const a of ed.doc.multiLayerAssemblies ?? []) {
    if (seenMl.has(a.id)) continue;
    const onThisPage = a.plates.some((p) => pageRootIds.has(p.object));
    if (!onThisPage) continue;
    seenMl.add(a.id);
    out.push({
      id: `ml:${a.id}`,
      name: t('Mehrlagenarbeit'),
      partCount: a.plates.length,
      selected: a.plates.some((p) => selRootIds.has(p.object) || selLeafIds.has(p.object)),
    });
  }

  // 2. Mated groups
  const { graph } = buildMateGraph(ed);
  for (const [o] of visible) {
    if (!graph.has(o.id) || seenMate.has(o.id)) continue;
    const comp = mateComponent(graph, o.id);
    comp.forEach((id) => seenMate.add(id));
    const minId = comp[0];
    out.push({
      id: `m:${minId}`,
      name: t('Verbundene Teile ({n})', { n: comp.length }),
      partCount: comp.length,
      selected: comp.some((id) => selLeafIds.has(id)),
    });
  }

  // 3. Generator assemblies
  for (const [o] of visible) {
    if (seenMate.has(o.id)) continue;
    const s = o.shape;
    if (s.kind !== 'gen' || !s.asm || seenGen.has(s.asm)) continue;
    seenGen.add(s.asm);
    const members = ed.asmMembers(s.asm);
    const first = members[0]?.o;
    const fullLabel = first && first.shape.kind === 'gen' ? genLabel(first.shape) : t('Baugruppe');
    out.push({
      id: `asm:${s.asm}`,
      name: assemblyNameFromLabel(fullLabel, fullLabel),
      partCount: members.length,
      selected: members.some((m) => selLeafIds.has(m.o.id)),
    });
  }

  return out;
}

interface InternalSolid extends Solid {
  group: string;
  assemblyId: string | null;
  assemblyName: string | null;
  layer?: number;
  look?: LookPreset;
  exactIslands?: ExactIsland[];
  /** Source canvas object IDs contributing to this solid (used for strict 'selection' filtering) */
  sourceIds?: Set<number>;
  /** Whether this solid relied on fallback thickness rather than generator/multi-layer thickness */
  usedFallbackTh?: boolean;
}

/** Collect exported 3D parts according to Export3dOptions (async to support plugin generators) */
export async function collectExportModelAsync(
  ed: Editor,
  opts: Export3dOptions,
  viewSnapshot?: ViewerArrangementSnapshot | null,
  fallbackLook: MaterialLook = DEFAULT_LOOK,
): Promise<ExportModel> {
  const assemblies = listAssemblies(ed);
  const th = opts.fallbackThickness;
  const wantBent = opts.layout === 'assembled';

  const selLeafIds = new Set([...leaves(ed.sel)].map(([o]) => o.id));
  const selRootIds = new Set(ed.sel.map((o) => o.id));
  const strictSelection = opts.scope === 'selection';
  const assemblyOnly = opts.scope === 'assembly';

  // Determine which assemblies are requested in 'assembly' scope
  let wantedAssemblies: Set<string> | null = null;
  if (assemblyOnly) {
    if (opts.assemblyId) {
      wantedAssemblies = new Set([opts.assemblyId]);
    } else {
      const selAsms = assemblies.filter((a) => a.selected).map((a) => a.id);
      wantedAssemblies = new Set(selAsms.length ? selAsms : assemblies.map((a) => a.id));
    }
  }

  // Roots to scan
  const roots = strictSelection ? ed.sel : ed.doc.objs.filter((o) => !o.hidden);
  const shown = [...(strictSelection ? leaves(roots) : visibleLeaves(roots))];

  const solids: InternalSolid[] = [];
  const places = new Map<string, CanvasPlace>();
  const items: Placement[] = [];
  const targets: InternalSolid[] = [];
  const multiUsed = new Set<number>();
  const matedUsed = new Set<number>();

  // --- 1. Multi-layer assemblies ---
  const allRoots = new Map<number, { o: Obj; page: number }>();
  ed.doc.pages.forEach((pg, page) => pg.objs.forEach((o) => allRoots.set(o.id, { o, page })));

  for (const a of ed.doc.multiLayerAssemblies ?? []) {
    const mlId = `ml:${a.id}`;
    const touchesSel = a.plates.some((p) => selRootIds.has(p.object) || selLeafIds.has(p.object));
    if (assemblyOnly && !wantedAssemblies!.has(mlId)) continue;
    if (strictSelection && !touchesSel) continue;

    const live = a.plates
      .map((p) => ({ p, root: allRoots.get(p.object) }))
      .filter((x): x is { p: (typeof a.plates)[number]; root: { o: Obj; page: number } } => !!x.root);
    if (!live.length) continue;
    if (!strictSelection && !assemblyOnly && live.every((x) => x.root.o.hidden)) continue;

    const first = solids.length;
    let z = 0;
    for (let pi = 0; pi < live.length; pi++) {
      const { p, root } = live[pi];
      const plateLeaves = [...leaves([root.o])];
      for (const [leaf] of plateLeaves) multiUsed.add(leaf.id);
      const plateSelected = selRootIds.has(root.o.id) || plateLeaves.some(([leaf]) => selLeafIds.has(leaf.id));

      const legacyAnchor = p.anchor.every((v, i) => Math.abs(v - root.o.m[i]) < 1e-9);
      const delta = mul(legacyAnchor ? plateAnchor(root.o) : p.anchor, inv(root.o.m));
      const paths: Paths = [];
      const exacts: ExactContour[] = [];
      for (const [leaf, m] of plateLeaves) {
        if (!shapeCutsThrough(leaf, ed.layer(leaf.layer)) || leaf.shape.kind === 'text' || leaf.shape.kind === 'image') continue;
        if (leaf.shape.kind === 'path' && leaf.shape.mark) continue;
        const dm = mul(delta, m);
        paths.push(...region({ ...leaf, m: dm }));
        exacts.push(...objExactContours(leaf, dm));
      }
      if (!strictSelection || plateSelected) {
        const clipIslands = islands(paths);
        const exactGrouped = matchExactIslands(clipIslands, exacts);
        let partIdx = 0;
        for (let ii = 0; ii < clipIslands.length; ii++) {
          const { outer, holes } = clipIslands[ii];
          const key = `ml:${a.id}:${pi}:${partIdx++}`;
          const polys = [outer, ...holes].map((q) => q.map((v) => ({ x: v.X / SCALE, y: v.Y / SCALE })));
          const s: InternalSolid = {
            key,
            label: p.name,
            polys,
            exactIslands: exactGrouped ? [exactGrouped[ii]] : undefined,
            pose: flatPose(0, 0, z),
            th: p.thickness,
            group: mlId,
            assemblyId: mlId,
            assemblyName: t('Mehrlagenarbeit'),
            layer: root.o.layer,
            look: resolveLook(p.look ?? fallbackLook),
            sourceIds: new Set([root.o.id, ...plateLeaves.map(([l]) => l.id)]),
          };
          solids.push(s);
          targets.push(s);
          places.set(key, { page: root.page, toLocal: delta });
        }
      }
      z += p.thickness;
    }
    const added = solids.slice(first);
    if (added.length) items.push({ parts: added, order: Math.min(...live.map((x) => x.p.object)) });
  }

  // --- 2. Mated groups ---
  const { page: allPageLeaves, pageNo, graph } = buildMateGraph(ed);
  const mateGroupsHandled = new Set<number>();
  const scanLeaves = assemblyOnly ? [...visibleLeaves(ed.doc.objs.filter((o) => !o.hidden))] : shown;
  const candidateLeaves = scanLeaves.filter(([o]) => !multiUsed.has(o.id));

  for (const [o] of candidateLeaves) {
    if (!graph.has(o.id) || mateGroupsHandled.has(o.id)) continue;
    const comp = mateComponent(graph, o.id);
    comp.forEach((id) => mateGroupsHandled.add(id));
    const minId = comp[0];
    const mId = `m:${minId}`;
    if (assemblyOnly && !wantedAssemblies!.has(mId)) continue;

    const compSet = new Set(comp);
    const regions = new Map<number, Paths>();
    const exactMap = new Map<number, ExactContour[]>();
    for (const id of comp) {
      const [mo, mm] = allPageLeaves.get(id)!;
      regions.set(id, region({ ...mo, m: mm }));
      exactMap.set(id, objExactContours(mo, mm));
      matedUsed.add(id);
    }
    // Shapes lying strictly inside mated plates become holes
    for (const [ho, hm] of allPageLeaves.values()) {
      if (compSet.has(ho.id) || !cutShape(ed, ho)) continue;
      const paths = region({ ...ho, m: hm });
      if (!paths.length) continue;
      const box = pathBox(paths);
      for (const [id, own] of regions) {
        if (pageNo.get(id) !== pageNo.get(ho.id)) continue;
        const pb = pathBox(own);
        if (box[0] < pb[0] || box[1] < pb[1] || box[2] > pb[2] || box[3] > pb[3]) continue;
        if (!paths.every((p) => inRegion(own, p[0]))) continue;
        own.push(...paths);
        exactMap.get(id)?.push(...objExactContours(ho, hm));
        matedUsed.add(ho.id);
        break;
      }
    }

    const mateParts: MatePart[] = comp.map((id) => {
      const [mo, mm] = allPageLeaves.get(id)!;
      const merged = ClipperLib.Clipper.SimplifyPolygons(regions.get(id)!, ClipperLib.PolyFillType.pftEvenOdd);
      return {
        id,
        label: simpleObjLabel(mo),
        polys: merged.map((p) => p.map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE }))),
        m: mm,
        mates: mo.mates ?? [],
      };
    });
    const assembled = assembleMates(mateParts, th);
    const byGroup = new Map<string, InternalSolid[]>();
    for (const s of assembled.solids) {
      const g = assembled.groups.get(s.part ?? s.key)!;
      const id = Number(s.part ?? s.key);
      // Unbend if flat layout requested: assembleMates runs bentSolids inside; in flat mode, drop duplicate strips and use original flat contour
      if (!wantBent && s.part !== undefined) {
        if (!s.key.endsWith('~0')) continue;
        const mp = mateParts.find((x) => x.id === id);
        if (mp) {
          const clipIslands = islands(regions.get(id)!);
          const exactGrouped = matchExactIslands(clipIslands, exactMap.get(id) ?? []);
          const flatSolid: InternalSolid = {
            ...s,
            key: `m${id}`,
            part: undefined,
            seams: undefined,
            polys: mp.polys,
            exactIslands: exactGrouped ?? undefined,
            pose: flatPose(),
            group: g,
            assemblyId: mId,
            assemblyName: t('Verbundene Teile ({n})', { n: comp.length }),
            layer: allPageLeaves.get(id)?.[0].layer,
            sourceIds: new Set([id]),
            usedFallbackTh: true,
          };
          if (!byGroup.has(g)) byGroup.set(g, []);
          byGroup.get(g)!.push(flatSolid);
          continue;
        }
      }

      const clipIslands = s.part === undefined ? islands(regions.get(id)!) : null;
      const exactGrouped = clipIslands ? matchExactIslands(clipIslands, exactMap.get(id) ?? []) : null;
      const frame = assembled.frames.get(id);
      const isSolid: InternalSolid = {
        ...s,
        key: 'm' + s.key,
        ...(s.part !== undefined ? { part: 'm' + s.part } : {}),
        exactIslands: exactGrouped && !frame ? exactGrouped : undefined,
        group: g,
        assemblyId: mId,
        assemblyName: t('Verbundene Teile ({n})', { n: comp.length }),
        layer: allPageLeaves.get(id)?.[0].layer,
        sourceIds: new Set([id]),
        usedFallbackTh: true,
      };
      if (!byGroup.has(g)) byGroup.set(g, []);
      byGroup.get(g)!.push(isSolid);
      places.set('m' + s.key, { page: pageNo.get(id) ?? ed.doc.page, toLocal: frame ?? IDENT });
    }
    for (const g of byGroup.values()) {
      const pts = g.flatMap((s) => s.polys.flat());
      if (pts.length) {
        const xs = pts.map((q) => q.x),
          ys = pts.map((q) => q.y);
        placeAt(g, (Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2);
      }
      const kept = strictSelection ? g.filter((s) => [...(s.sourceIds ?? [])].some((id) => selLeafIds.has(id))) : g;
      if (kept.length) {
        solids.push(...kept);
        items.push({ parts: kept, order: minId });
      }
    }
  }

  // --- 3. Generator assemblies & loose shapes ---
  const asmDone = new Set<string>();
  const looseShapes: { o: Obj; m: Mat; thick: number; usedFallback: boolean }[] = [];

  for (const [o, m] of candidateLeaves) {
    if (matedUsed.has(o.id)) continue;
    const s = o.shape;
    if (s.kind === 'gen' && s.asm) {
      const asmId = `asm:${s.asm}`;
      if (asmDone.has(s.asm)) continue;
      if (assemblyOnly && !wantedAssemblies!.has(asmId)) continue;

      const members = ed.asmMembers(s.asm);
      const allKeys = new Set(members.map((x) => (x.o.shape as GenShape).part ?? 'main'));
      const found = await asmSolidsAsync(s.gen, s.params, th, allKeys, wantBent);
      if (!found) {
        if (!assemblyOnly) {
          const ownTh = typeof s.params.thickness === 'number' && s.params.thickness > 0;
          looseShapes.push({ o, m, thick: genThickness(s.params, th), usedFallback: !ownTh });
        }
        continue;
      }
      asmDone.add(s.asm);
      placeAssembly(found, members.map((x) => x.o).filter((x) => onPage(ed, x)));
      const asmTitle = assemblyNameFromLabel(found[0]?.label ?? genLabel(s));
      const placed: InternalSolid[] = [];
      const selectedKeys = strictSelection
        ? new Set(members.filter((x) => selLeafIds.has(x.o.id)).map((x) => (x.o.shape as GenShape).part ?? 'main'))
        : null;
      const ownTh = typeof s.params.thickness === 'number' && s.params.thickness > 0;

      for (const p of found) {
        const pk = partKey(p);
        if (selectedKeys && !selectedKeys.has(pk)) continue;
        const key = `${s.asm}:${p.key}`;
        const mem = members.find((x) => ((x.o.shape as GenShape).part ?? 'main') === pk);
        const exactIslands = p.exactSubs ? groupExactContours(p.exactSubs.map((sub) => ({ sub }))) : undefined;
        const vs: InternalSolid = {
          ...p,
          key,
          ...(p.part !== undefined ? { part: `${s.asm}:${p.part}` } : {}),
          exactIslands: exactIslands?.length ? exactIslands : undefined,
          group: s.asm,
          assemblyId: asmId,
          assemblyName: asmTitle,
          layer: (mem ?? members[0])?.o.layer ?? o.layer,
          sourceIds: mem ? new Set([mem.o.id]) : undefined,
          usedFallbackTh: !ownTh,
        };
        solids.push(vs);
        placed.push(vs);
        targets.push(vs);
        const pl = mem && memberPlace(ed, mem.o);
        if (pl) places.set(key, pl);
      }
      if (placed.length) items.push({ parts: placed, order: Math.min(...members.map((x) => x.o.id)) });
    } else if (!assemblyOnly) {
      if (s.kind === 'gen') {
        const ownTh = typeof s.params.thickness === 'number' && s.params.thickness > 0;
        looseShapes.push({ o, m, thick: genThickness(s.params, th), usedFallback: !ownTh });
      } else {
        looseShapes.push({ o, m, thick: th, usedFallback: true });
      }
    }
  }

  // --- 4. Cut holes/notches from overlapping cut shapes into assembly/multi-layer plates ---
  const consumed = new Set<number>();
  if (targets.length) {
    const cutters = collectCutters(
      ed.doc.pages.map((pg) => pg.objs),
      (i) => ed.layer(i),
      new Set([...multiUsed, ...matedUsed]),
    );
    // Index cutter objects by ID so strictly-interior holes can preserve exact curves (e.g. circles)
    const cutterObjs = new Map<number, [Obj, Mat]>();
    ed.doc.pages.forEach((pg) => {
      for (const [co, cm] of leaves(pg.objs)) cutterObjs.set(co.id, [co, cm]);
    });
    for (const target of targets) {
      const pl = places.get(target.key);
      if (!pl) continue;
      const beforeOuterArea = target.polys.reduce((sum, poly) => sum + Math.abs(polySignedArea(poly)), 0);
      const r = cutPlate(target.polys, pl.page, pl.toLocal, cutters);
      if (!r) continue;
      target.polys = r.polys;
      for (const id of r.used) consumed.add(id);

      // Preserve exact curves ONLY if every used cutter produced a clean interior hole (no notch on boundary)
      if (target.exactIslands && target.exactIslands.length === 1) {
        const extraHoles: ExactContour[] = [];
        let exactOk = true;
        const outerPoly = flattenSub(target.exactIslands[0].outer.sub, IDENT).map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE }));
        let cutterArea = 0;
        for (const id of r.used) {
          const entry = cutterObjs.get(id);
          if (!entry) {
            exactOk = false;
            break;
          }
          const [co, cm] = entry;
          const localContours = objExactContours(co, mul(pl.toLocal, cm));
          if (!localContours.length) {
            exactOk = false;
            break;
          }
          for (const lc of localContours) {
            const pts = flattenSub(lc.sub, IDENT).map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE }));
            if (pts.length < 3 || !pts.every((q) => ptInPoly(q, outerPoly))) {
              exactOk = false;
              break;
            }
            cutterArea += Math.abs(polySignedArea(pts));
            extraHoles.push(lc);
          }
          if (!exactOk) break;
        }
        // Cross-check net area matches Clipper's exact output (guarantees holes don't overlap each other)
        const afterArea = r.polys.reduce((sum, poly) => sum + Math.abs(polySignedArea(poly)), 0);
        const expectedDiff = Math.abs(beforeOuterArea - cutterArea - afterArea);
        if (exactOk && expectedDiff < 0.05) {
          target.exactIslands = [{ outer: target.exactIslands[0].outer, holes: [...target.exactIslands[0].holes, ...extraHoles] }];
        } else {
          target.exactIslands = undefined;
        }
      } else {
        target.exactIslands = undefined;
      }
    }
  }

  // --- 5. Loose flat plates (only in 'page' and 'selection' scopes) ---
  let hasStock = false;
  const loose: Placement[] = [];
  if (!assemblyOnly) {
    type FlatBucket = {
      paths: Paths;
      sheet: Paths;
      exacts: ExactContour[];
      names: { label: string; box: number[]; layer: number; id: number; usedFallback: boolean }[];
    };
    const flats = new Map<number, FlatBucket>();
    for (const x of looseShapes) {
      if (consumed.has(x.o.id)) continue;
      const L = ed.layer(x.o.layer);
      if (!shapeCutsThrough(x.o, L) || x.o.shape.kind === 'text' || x.o.shape.kind === 'image') continue;
      if (x.o.shape.kind === 'path' && x.o.shape.mark) continue;
      const paths = region({ ...x.o, m: x.m });
      if (!paths.length) continue;
      const f = flats.get(x.thick) ?? { paths: [], sheet: [], exacts: [], names: [] };
      flats.set(x.thick, f);
      if (L.output) {
        f.paths.push(...paths);
        f.exacts.push(...objExactContours(x.o, x.m));
      } else {
        hasStock = true;
        f.sheet.push(...paths);
      }
      f.names.push({
        label: x.o.shape.kind === 'gen' ? genLabel(x.o.shape) : simpleObjLabel(x.o),
        box: pathBox(paths),
        layer: x.o.layer,
        id: x.o.id,
        usedFallback: x.usedFallback,
      });
    }

    let n = 0;
    for (const [thick, f] of flats) {
      const cutIslands = islands(f.paths);
      const exactMatched = matchExactIslands(cutIslands, f.exacts);
      const stockList = opts.includeStock ? sheetIslands(f.sheet, f.paths) : [];

      const entries: { outer: Path; holes: Path[]; sheet: boolean; exact?: ExactIsland }[] = [
        ...cutIslands.map((isl, idx) => ({ ...isl, sheet: false, exact: exactMatched?.[idx] })),
        ...stockList.map((isl) => ({ ...isl, sheet: true, exact: undefined })),
      ];

      for (const { outer, holes, sheet, exact } of entries) {
        const box = pathBox([outer]);
        const named = f.names.find((x) => x.box.every((v, i) => Math.abs(v - box[i]) < 10));
        const fallbackMeta = f.names.find((x) => x.box[0] >= box[0] && x.box[1] >= box[1] && x.box[2] <= box[2] && x.box[3] <= box[3]) ?? f.names[0];
        const layer = named?.layer ?? fallbackMeta?.layer ?? 0;
        const polys = [outer, ...holes].map((p) => p.map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE })));
        n++;
        const plate: InternalSolid = {
          key: `f${n}`,
          label: named?.label ?? t('Teil {n}', { n }),
          polys,
          exactIslands: exact ? [exact] : undefined,
          pose: flatPose(),
          th: thick,
          group: `f${n}`,
          assemblyId: null,
          assemblyName: null,
          layer,
          usedFallbackTh: named?.usedFallback ?? fallbackMeta?.usedFallback ?? true,
        };
        solids.push(plate);
        if (!sheet) loose.push({ parts: [plate], order: named?.id ?? 1e9 + n });
      }
    }
  }

  // --- 6. Spread overlapping independent blocks in assembled mode ---
  if (opts.layout === 'assembled') {
    spreadApart(items, loose);
  }

  // --- 7. Apply optional 3D-view arrangement (hidden parts, manual moves/rotations, explode) ---
  let filteredSolids = solids;
  if (opts.layout === 'assembled' && opts.useViewArrangement && viewSnapshot?.active) {
    filteredSolids = [];
    for (const s of solids) {
      const snap = viewSnapshot.parts.get(partKey(s));
      if (snap?.hidden) continue;
      if (snap) s.pose = applyMatrix4ToPose(s.pose, snap.elements);
      filteredSolids.push(s);
    }
  }

  // --- 8. Resolve colors from layer material looks ---
  const looks = new Map<number, LookPreset>();
  for (const s of filteredSolids) {
    if (!s.look) {
      const li = s.layer ?? 0;
      if (!looks.has(li)) looks.set(li, resolveLook(layerLook(ed.layer(li), (id) => library.get(id)?.material, fallbackLook)));
      s.look = looks.get(li);
    }
  }

  // --- 9. Flat-packed layout (all parts laid flat on Z = 0, packed side by side) ---
  if (opts.layout === 'flat' && filteredSolids.length) {
    const FLAT_GAP = 5;
    const bboxes = filteredSolids.map((s) => {
      let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity;
      for (const poly of s.polys) {
        for (const q of poly) {
          if (q.x < x0) x0 = q.x;
          if (q.y < y0) y0 = q.y;
          if (q.x > x1) x1 = q.x;
          if (q.y > y1) y1 = q.y;
        }
      }
      if (!Number.isFinite(x0)) return { x0: 0, y0: 0, w: 1, h: 1 };
      return { x0, y0, w: Math.max(0.1, x1 - x0), h: Math.max(0.1, y1 - y0) };
    });
    const packed = packParts(
      bboxes.map((b, i) => ({
        key: String(i),
        subs: [
          polySub([
            { x: 0, y: 0 },
            { x: b.w, y: 0 },
            { x: b.w, y: b.h },
            { x: 0, y: b.h },
          ]),
        ],
      })),
      FLAT_GAP,
    );
    packed.forEach((p, i) => {
      const b = bboxes[i];
      // flatPose(tx, ty, 0) maps local (x, y, z) -> (tx + x, -ty - y, z)
      // Place local bbox [x0..x1, y0..y1] at world [p.at.x .. p.at.x + w, -(p.at.y + h) .. -p.at.y]
      filteredSolids[i].pose = flatPose(p.at.x - b.x0, p.at.y - b.y0, 0);
    });
  }

  // --- 10. Optional origin centering (XY centered at 0, bottom at Z = 0) ---
  if (opts.centerOrigin && filteredSolids.length) {
    const bs = filteredSolids.map(solidBounds);
    const minX = Math.min(...bs.map((b) => b.min[0]));
    const maxX = Math.max(...bs.map((b) => b.max[0]));
    const minY = Math.min(...bs.map((b) => b.min[1]));
    const maxY = Math.max(...bs.map((b) => b.max[1]));
    const minZ = Math.min(...bs.map((b) => b.min[2]));
    const dx = -(minX + maxX) / 2;
    const dy = -(minY + maxY) / 2;
    const dz = -minZ;
    for (const s of filteredSolids) {
      s.pose = { ...s.pose, o: [s.pose.o[0] + dx, s.pose.o[1] + dy, s.pose.o[2] + dz] };
    }
  }

  // --- 11. Convert to ExportPart[] ---
  const parts: ExportPart[] = filteredSolids.map((s) => ({
    key: s.key,
    partKey: partKey(s),
    assemblyId: s.assemblyId,
    assemblyName: s.assemblyName,
    name: s.assemblyId ? shortPartName(s.label) : s.label,
    polys: s.polys,
    exactIslands: s.exactIslands,
    pose: s.pose,
    th: s.th,
    color: s.look?.color ?? ed.layerDrawColor?.(s.layer ?? 0),
    isBentStrip: s.part !== undefined,
  }));

  const logicalPartCount = new Set(parts.map((p) => p.partKey)).size;
  const asmIds = new Set(parts.map((p) => p.assemblyId).filter((x): x is string => x !== null));
  const usesFallbackThickness = filteredSolids.some((s) => !!s.usedFallbackTh);

  let suggestedName = ed.tab?.name || 'export';
  if (asmIds.size === 1 && parts.every((p) => p.assemblyId !== null)) {
    const firstName = parts[0]?.assemblyName;
    if (firstName) suggestedName = firstName;
  }

  return {
    parts,
    logicalPartCount,
    assemblyCount: asmIds.size,
    assemblies,
    usesFallbackThickness,
    hasStock,
    suggestedName,
  };
}

/**
 * Verify that grouping raw ExactContours matches Clipper's island decomposition 1:1 (same island count,
 * hole counts, and matching area within tolerance). Returns the ordered ExactIsland[] aligned with
 * `clipIslands`, or null if any contours overlapped/merged in Clipper (triggering safe polygon fallback).
 */
function matchExactIslands(clipIslands: { outer: Path; holes: Path[] }[], exacts: ExactContour[]): ExactIsland[] | null {
  if (!clipIslands.length || !exacts.length) return null;
  const grouped = groupExactContours(exacts);
  if (grouped.length !== clipIslands.length) return null;

  const exactPolys = grouped.map((g) => {
    const outer = flattenSub(g.outer.sub, IDENT).map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE }));
    const holeArea = g.holes.reduce((sum, h) => sum + Math.abs(polySignedArea(flattenSub(h.sub, IDENT).map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE })))), 0);
    const area = Math.abs(polySignedArea(outer)) - holeArea;
    const xs = outer.map((q) => q.x),
      ys = outer.map((q) => q.y);
    return { g, area, holeCount: g.holes.length, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
  });

  const used = new Set<number>();
  const ordered: ExactIsland[] = [];
  for (const ci of clipIslands) {
    const outerPt = ci.outer.map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE }));
    const holeArea = ci.holes.reduce((sum, h) => sum + Math.abs(polySignedArea(h.map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE })))), 0);
    const cArea = Math.abs(polySignedArea(outerPt)) - holeArea;
    const cb = pathBox([ci.outer]).map((v) => v / SCALE);

    let best = -1;
    for (let i = 0; i < exactPolys.length; i++) {
      if (used.has(i)) continue;
      const e = exactPolys[i];
      if (e.holeCount !== ci.holes.length) continue;
      const boxDiff = Math.max(
        Math.abs(e.box[0] - cb[0]),
        Math.abs(e.box[1] - cb[1]),
        Math.abs(e.box[2] - cb[2]),
        Math.abs(e.box[3] - cb[3]),
      );
      if (boxDiff > 0.25) continue;
      if (Math.abs(e.area - cArea) > Math.max(0.1, cArea * 0.005)) continue;
      best = i;
      break;
    }
    if (best < 0) return null;
    used.add(best);
    ordered.push(exactPolys[best].g);
  }
  return ordered;
}
