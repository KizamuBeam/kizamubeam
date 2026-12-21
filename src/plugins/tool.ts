// Path tools and image filters from extensions (#205 stage 3). A path tool gets the selected shapes as paths in
// mm and returns the shapes that replace them; an image filter gets a grayscale image and returns a new one; an
// analyzer gets the analysed objects (paths, image metadata) and their layers and returns info rows and a table,
// changing nothing. All have parameters like a generator (dialog fields only) and answer through apply(); the app
// checks every answer.
import type { Issue, Params, ParamSpec } from '../generators/types';
import { checkAnalyzeResult, checkFillResult, checkFilterResult, checkPathResult, ContractError, toBase64, type PluginAnalyzeInput, type PluginFillInput, type PluginFillPath, type PluginGray, type PluginMarkLevel, type PluginToolObject } from './contract';
import { EngineError } from './engine';
import type { PluginProcess } from './client';
import type { PluginContext, PluginManifest } from './manifest';
import { contextSourceOf, spawnPlugin } from './generator';
import { pluginWords } from './words';
import { ICONS } from '../icons';

export type ToolType = 'pathtool' | 'imagefilter' | 'analyzer' | 'fill';

/** What a tool computes on: the selected shapes (path tool), one grayscale image (image filter) or the analysed objects */
export type ToolInput = { objects: PluginToolObject[] } | { image: PluginGray } | PluginAnalyzeInput | { fill: PluginFillInput };
/** Context handed to a plugin for one call by name; missing names come from the app's context source */
export type ToolContext = Partial<Record<PluginContext, unknown>>;

/** Result of a tool in the app's terms; without objects or image there is nothing to apply (see issues) */
export interface ToolResult {
  issues: Issue[];
  info: [string, string][];
  objects?: { from?: string; subs: PluginToolObject['subs'] }[];
  image?: PluginGray;
  /** Analyzer: a table with columns and rows in the interface language (numbers stay numbers) */
  table?: { columns: string[]; rows: (string | number)[][] };
  /** Analyzer: input objects to highlight */
  marks?: { id: string; level: PluginMarkLevel }[];
  /** Fill pattern: the laser paths (#639) */
  paths?: PluginFillPath[];
}

export interface PluginTool {
  id: string;
  type: ToolType;
  name: string;
  desc: string;
  keys: string;
  icon: string;
  category?: string;
  categoryLabel?: string;
  categoryChip?: string;
  categoryIcon?: string;
  /** Parameters with labels in the interface language */
  schema: ParamSpec[];
  pack: { id: string; name: string };
  manifest: PluginManifest;
  /**
   * Compute the result for these (normalised) parameters; a newer call makes older ones obsolete. ctx: context the
   * manifest declares (analyzers), sent before the call
   */
  run(p: Params, input: ToolInput, ctx?: ToolContext): Promise<ToolResult>;
  /** Progress of the running call (host.progress) */
  onProgress?: (done: number, text?: string) => void;
  /** Stop the running call; it ends with plugin-cancelled */
  cancel(): void;
  /** The plugin's dialog was opened or closed (optional open/close in the plugin) */
  openSession(p: Params): void;
  closeSession(): void;
  dispose(): void;
}

export const isToolType = (type: string): type is ToolType => type === 'pathtool' || type === 'imagefilter' || type === 'analyzer' || type === 'fill';
const isFillInput = (input: ToolInput): input is { fill: PluginFillInput } => 'fill' in input;
const isAnalyzeInput = (input: ToolInput): input is PluginAnalyzeInput => 'scope' in input;

export function pluginTool(m: PluginManifest, pack: { id: string; name: string }): PluginTool {
  if (!isToolType(m.type)) throw new Error(`${m.id} is not a tool`);
  const type = m.type;
  const w = pluginWords(m);
  let proc: PluginProcess | null = null;
  const missing = new Set<string>();
  const start = () => {
    const p = spawnPlugin(m);
    p.onProgress = (done, text) => tool.onProgress?.(done, text);
    return p;
  };
  const errorOf = (e: unknown) => (e instanceof EngineError || e instanceof ContractError ? e.code : e instanceof Error && 'code' in e ? String((e as { code: unknown }).code) : 'plugin-crash');
  const failed = (code: string): ToolResult => ({ issues: [{ level: 'error', code, msg: w.codeText(code) }], info: [] });
  const session = (fn: 'open' | 'close', input: unknown) => {
    if (missing.has(fn) || (fn === 'close' && !proc)) return;
    (proc ??= start()).call(fn, input).catch((e) => {
      if (errorOf(e) === 'plugin-no-function') missing.add(fn);
    });
  };

  const tool: PluginTool = {
    id: m.id,
    type,
    name: w.name,
    desc: w.text('desc') ?? '',
    keys: w.text('keys') ?? '',
    icon: m.icon && ICONS[m.icon] ? m.icon : type === 'imagefilter' ? 'image' : 'packs',
    ...(m.category ? { category: m.category } : {}),
    ...(w.text('category.label') ? { categoryLabel: w.text('category.label') } : {}),
    ...(w.text('category.chip') ? { categoryChip: w.text('category.chip') } : {}),
    ...(m.categoryIcon ? { categoryIcon: m.categoryIcon } : {}),
    schema: w.schema,
    pack,
    manifest: m,
    async run(p, input, ctx) {
      const pr = (proc ??= start());
      // Declared context goes ahead of the call as a resource of kind context (the process sends changes only)
      for (const w of m.context ?? []) pr.setResource({ kind: 'context', id: w, data: JSON.stringify((ctx && w in ctx ? ctx[w] : contextSourceOf(w)) ?? null) });
      const call = pr.call('apply', {
        params: { ...p },
        ...(isFillInput(input)
          ? input.fill
          : isAnalyzeInput(input)
          ? input
          : 'objects' in input
            ? { objects: input.objects }
            : { image: { width: input.image.width, height: input.image.height, data: toBase64(input.image.data) } }),
      });
      let raw: unknown;
      try {
        raw = await call;
      } catch (e) {
        return failed(errorOf(e));
      }
      try {
        const ids = new Set('objects' in input ? input.objects.map((o) => o.id) : []);
        const r = type === 'pathtool' ? checkPathResult(raw, ids) : type === 'analyzer' ? checkAnalyzeResult(raw, ids) : type === 'fill' ? checkFillResult(raw) : checkFilterResult(raw);
        const out: ToolResult = { issues: r.issues.map(w.issue), info: r.info.map(([k, v]) => [w.label(k), w.render(v)]) };
        // An analyzer reports its table and marks even with errors: there is nothing to apply anyway
        if ('table' in r && r.table) out.table = { columns: r.table.columns.map(w.label), rows: r.table.rows.map((row) => row.map((c) => (typeof c === 'number' ? c : w.render(c)))) };
        if ('marks' in r && r.marks) out.marks = r.marks;
        if (out.issues.some((i) => i.level === 'error')) return out;
        if ('objects' in r) out.objects = r.objects;
        else if ('paths' in r) out.paths = r.paths;
        else if ('image' in r && r.image) out.image = r.image;
        return out;
      } catch (e) {
        return failed(errorOf(e));
      }
    },
    cancel: () => proc?.cancel(),
    openSession: (p) => session('open', { ...p }),
    closeSession: () => session('close', null),
    dispose() {
      proc?.dispose();
      proc = null;
    },
  };
  return tool;
}

/**
 * A small input to try a tool with: a square with a round hole and an open line, or a gray ramp. An analyzer gets
 * both: the shapes on a cut layer and the ramp as an image on an engrave layer, as far as its manifest accepts them.
 */
export function sampleInput(type: ToolType, m?: Pick<PluginManifest, 'accepts' | 'imagePixels'>): ToolInput {
  const width = 32, height = 24;
  const data = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = Math.round((x / (width - 1)) * 255 * (y % 2 ? 1 : 0.8));
  if (type === 'imagefilter') return { image: { width, height, data } };
  // A fill pattern: a 40 mm square with a round hole and a separate small square, 1 mm interval
  if (type === 'fill') {
    const ring = (cx: number, cy: number, r: number) => Array.from({ length: 48 }, (_, i) => [cx + r * Math.cos((i / 48) * 2 * Math.PI), cy + r * Math.sin((i / 48) * 2 * Math.PI)]).flat();
    return { fill: { areas: [[[0, 0, 40, 0, 40, 40, 0, 40], ring(20, 20, 8)], [[50, 0, 60, 0, 60, 10, 50, 10]]], interval: 1, seed: 1 } };
  }
  const k = 0.5523;
  const circle = (cx: number, cy: number, r: number) => ({
    closed: true,
    nodes: [
      { x: cx + r, y: cy, cin: { x: cx + r, y: cy - k * r }, cout: { x: cx + r, y: cy + k * r } },
      { x: cx, y: cy + r, cin: { x: cx + k * r, y: cy + r }, cout: { x: cx - k * r, y: cy + r } },
      { x: cx - r, y: cy, cin: { x: cx - r, y: cy + k * r }, cout: { x: cx - r, y: cy - k * r } },
      { x: cx, y: cy - r, cin: { x: cx - k * r, y: cy - r }, cout: { x: cx + k * r, y: cy - r } },
    ],
  });
  const square = { closed: true, nodes: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }] };
  const objects = [
    { id: 'sample-a', subs: [square, circle(20, 20, 8)] },
    { id: 'sample-b', subs: [{ closed: false, nodes: [{ x: 50, y: 0 }, { x: 70, y: 30 }] }] },
  ];
  if (type !== 'analyzer') return { objects };
  const accepts = m?.accepts ?? ['paths'];
  const material = { name: 'Plywood 3 mm', thickness: 3, kerf: 0.1 };
  const base = { output: true, minPower: 0, passes: 1, material };
  const out: PluginAnalyzeInput = {
    scope: 'selection',
    objects: [],
    layers: [
      { ...base, index: 0, name: 'Cut', mode: 'line', layerType: 'cut', speed: 600, power: 80, interval: null, air: true },
      { ...base, index: 1, name: 'Engrave', mode: 'fill', layerType: 'engrave', speed: 3000, power: 30, interval: 0.1, air: false },
    ],
  };
  if (accepts.includes('paths'))
    out.objects.push(
      { ...objects[0], kind: 'path', layer: 0, bounds: { x0: 0, y0: 0, x1: 40, y1: 40 } },
      { ...objects[1], kind: 'path', layer: 0, bounds: { x0: 50, y0: 0, x1: 70, y1: 30 } },
    );
  if (accepts.includes('images')) {
    let sum = 0, dark = 0;
    for (const v of data) (sum += v), (dark += v < 128 ? 1 : 0);
    out.objects.push({
      id: 'sample-image', kind: 'image', layer: 1, bounds: { x0: 80, y0: 0, x1: 96, y1: 12 },
      image: {
        widthMm: 16, heightMm: 12, pxW: width, pxH: height, dpi: 50.8, darkShare: Math.round((dark / data.length) * 1e4) / 1e4, meanGray: Math.round((sum / data.length) * 100) / 100,
        ...(m?.imagePixels ? { gray: { width, height, data: toBase64(data) } } : {}),
      },
    });
  }
  out.layers = out.layers.filter((l) => out.objects.some((o) => o.layer === l.index));
  return out;
}
