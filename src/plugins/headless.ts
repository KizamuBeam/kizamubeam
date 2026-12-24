// Headless dialog runner (#335 stage 1): runs a plugin generator without the app window. It applies a script of
// field changes the way the dialog does (checked against the schema like user input) and returns what the dialog
// would show after each step: parameters, visible fields, issues, info rows and the parts. Plugin authors use it
// in their tests; `npm run plugin:check` uses it to check a pack before it goes into the catalogue.
import type { Pt } from '../model';
import type { GenEvent, GenImage, GenPointer, GenSurfaceResult, GenSurfaceState, Params } from '../generators/types';
import { fromBase64 } from './contract';
import { toBase64 } from '../base64';
import type { GenSelected } from '../generators/host';
import { buildGen, checkInput, defaultParams, fieldActive, normalizeParams } from '../generators/index';
import { moveRow } from '../generators/lists';
import { pluginGenerator } from './generator';
import { pluginText, type PluginContext, type PluginManifest } from './manifest';
import { sha256 } from '../pdfcrypt';
import { hex } from './manifest';
import { encodeMesh, meshId, weld } from '../model3d/mesh';
import { isToolType, pluginTool, sampleInput, type ToolContext, type ToolInput, type ToolResult } from './tool';
import { clearNetCache, setNetConsent, setNetTransport } from './net';

/**
 * A recorded answer of a server for plugins with network access (#280): the headless runner has no network, so
 * requests are answered from these. A request matches the first answer with its server id, a path the URL starts
 * with below the server's base, and (if given) a text the URL or POST body contains.
 */
export interface NetAnswer {
  host: string;
  path: string;
  match?: string;
  status?: number;
  contentType?: string;
  text: string;
  /** Fail the request with this code instead of answering (net-failed: the server cannot be reached) */
  error?: string;
}

/** Answer the requests of a plugin from recorded answers (all servers allowed); unknown requests fail net-offline */
export function useNetAnswers(m: PluginManifest, answers: readonly NetAnswer[]) {
  clearNetCache();
  setNetConsent(() => Promise.resolve(true));
  setNetTransport(async (r) => {
    let what = r.url;
    try {
      what += ' ' + decodeURIComponent((r.body ?? '').replace(/\+/g, ' '));
    } catch {
      what += ' ' + (r.body ?? '');
    }
    const a = answers.find((x) => {
      const h = m.network?.find((n) => n.id === x.host);
      return h && r.url.startsWith(h.base + x.path) && (x.match === undefined || what.includes(x.match));
    });
    if (!a) throw new Error('net-offline');
    if (a.error) throw new Error(a.error);
    return { status: a.status ?? 200, contentType: a.contentType ?? 'application/json', bytes: new TextEncoder().encode(a.text) };
  });
}

/** Context a headless run hands to host.context (#386); null = the app has none (e.g. a layer without material) */
export type HeadlessContext = Partial<Record<PluginContext, unknown>>;
/**
 * Context of headless runs unless a test gives its own: 3 mm plywood on a 400 × 300 mm machine, 0.30 EUR per kWh,
 * and a fixed job estimate for the analyzer sample (sampleInput)
 */
export const SAMPLE_CONTEXT: Record<PluginContext, unknown> = {
  material: { name: 'Plywood 3 mm', thickness: 3, kerf: 0.1 },
  workArea: { width: 400, height: 300 },
  electricity: { tariff: 0.3, currency: 'EUR' },
  estimate: {
    seconds: 95.4, laserSeconds: 61.2, travelSeconds: 18.6, engraveSeconds: 40.1, cutSeconds: 36.7, cutLength: 214.6, rapidLength: 152.3,
    bounds: { x0: 0, y0: 0, x1: 96, y1: 40 },
    layers: [{ layer: 0, name: 'Cut', seconds: 45.2 }, { layer: 1, name: 'Engrave', seconds: 50.2 }],
    energy: { kWh: 0.0042, cost: 0.0013, currency: 'EUR' },
  },
};

export interface DialogState {
  params: Params;
  /** Keys of the fields the dialog shows (showIf), in schema order */
  visible: string[];
  issues: { key?: string; level: 'error' | 'warn'; code?: string; msg: string }[];
  info: [string, string][];
  parts: { key: string; at: Pt; subs: number; nodes: number; box: { minX: number; minY: number; maxX: number; maxY: number } }[];
  /** SHA-256 of the generated geometry, to compare runs */
  geometry: string;
  /** Suggestions the dialog shows in empty text fields (view) */
  autoText: Record<string, string>;
  /** Question the plugin asked in this step (onChange), with the option labels */
  ask?: { question: string; options: string[] };
  /** Text per row of each list (view) */
  rows: Record<string, string[]>;
  /** Message of an action or a surface event in this step (onEvent, onSurface) */
  message?: string;
  /** File offered for saving by an action in this step (Dialog v8) */
  saved?: { name: string; ext?: string; text: string };
  /** The drawing surface after the step: its view, state, selected rows and what draw() returned (counted) */
  surface?: GenSurfaceState & { items: number; layers: number; track: boolean; cursor?: 'default' | 'crosshair'; escape?: boolean; fields?: { id: string; label: string; value: number; readonly?: true }[]; highlight?: number };
}

/** Thrown when a script step does not fit the schema (unknown key, wrong type, out of range) */
export class ScriptError extends Error {}

/**
 * Run the dialog of a plugin generator: the default parameters first, then one state per step. A step is the
 * set of fields the user commits, one after the other; each goes through onChange like in the dialog. When the
 * plugin asks a question, `$answer` in the step picks the option (0, 1, 2); without it the user cancels and the
 * field gets its previous value back. `$action` clicks an action button after the fields, with `$selection` (a list
 * of { name, polys }) as the selection it hands over. `$model` opens a 3D model like the user importing one:
 * `{ name, data }` with data in the app's `kzm1:` format (see encodeMesh); it fills the parameters the manifest's
 * `inputs` name. `$image` is the picked (or selected) image of an action, { name?, width, height, data } with RGBA as
 * base64; an action with `store` keeps it in that parameter like the app does. `$file` is the picked UTF-8 text file
 * of a Dialog v8 `file` action ({ name, ext?, text }). `$move: { list, from, to }` drags a
 * row of a sortable list to another place. `$row` with `$action` clicks a button of that list row. `$view` switches the drawing surface to a
 * view, `$surface` sends it a list of pointer events ({ type, x, y, hit?, from?, drag?, key? }, mm in the view; a value typed
 * into a field of the drawing is { type: "field", x: 0, y: 0, field, value }).
 */
export async function runDialog(m: PluginManifest, steps: Record<string, unknown>[] = [], opts: { context?: HeadlessContext; persist?: Record<string, string> } = {}): Promise<DialogState[]> {
  const models = new Map<string, string>();
  const images = new Map<string, string>();
  const ctx = { ...SAMPLE_CONTEXT, ...opts.context };
  const g = pluginGenerator(m, { id: 'headless', name: m.id }, {
    resource: (kind, id) => (kind === 'model3d' ? models.get(id) : kind === 'image' ? images.get(id) : undefined) ?? null,
    context: (w) => ctx[w] ?? null,
  });
  try {
    const out: DialogState[] = [];
    let p = defaultParams(g);
    const persistKeys = new Set(g.schema.filter((s) => s.type === 'data' && s.persist).map((s) => s.key));
    if (opts.persist) {
      for (const k of persistKeys) if (typeof opts.persist[k] === 'string') p[k] = opts.persist[k];
    }
    const surf: GenSurfaceState = { view: g.surface?.views[0].id ?? '', state: null, selected: {} };
    /** Apply an answer of onEvent or onSurface like the dialog: parameters checked like user input, then the surface */
    const apply = (r: GenSurfaceResult | void) => {
      if (!r) return;
      if (r.patch) {
        const keys = Object.keys(r.patch).filter((k) => g.schema.some((s) => s.key === k));
        const np = normalizeParams(g, { ...p, ...r.patch }, p);
        for (const k of keys) {
          p[k] = np[k];
          if (opts.persist && persistKeys.has(k) && typeof np[k] === 'string') opts.persist[k] = np[k];
        }
      }
      if (r.state !== undefined) surf.state = r.state;
      if (r.view !== undefined && g.surface?.views.some((v) => v.id === r.view)) surf.view = r.view;
      if (r.select) Object.assign(surf.selected, r.select);
    };
    for (let i = 0; i <= steps.length; i++) {
      let ask: DialogState['ask'];
      let message: string | undefined;
      let saved: DialogState['saved'];
      if (i > 0) {
        const { $answer, $action, $row, $selection, $image, $camera, $model, $file, $view, $surface, $move, ...step } = steps[i - 1];
        if ($move !== undefined) {
          // A row dragged to another place in a sortable list, like the dialog does it
          const mv = $move as { list?: unknown; from?: unknown; to?: unknown };
          const list = g.lists?.find((l) => l.param === mv.list && l.sort);
          if (!list) throw new ScriptError(`step ${i}: $move needs a sortable list`);
          const v = moveRow(p, list, Number(mv.from), Number(mv.to));
          if (v === null) throw new ScriptError(`step ${i}: row ${String(mv.from)} cannot move to ${String(mv.to)}`);
          p = normalizeParams(g, { ...p, [list.param]: v }, p);
        }
        const modelForAction = $action !== undefined && $row === undefined && !!g.actions?.find((x) => x.id === $action)?.inputs?.includes('model3d');
        if ($model !== undefined && !modelForAction) {
          const md = $model as { name?: unknown; data?: unknown };
          if (typeof md.data !== 'string' || !md.data.startsWith('kzm1:')) throw new ScriptError(`step ${i}: $model needs data in the kzm1: format`);
          if (!g.fromInputs) throw new ScriptError(`step ${i}: the plugin does not take a 3D model`);
          const id = meshId(md.data);
          models.set(id, md.data);
          p = normalizeParams(g, { ...p, ...(await g.fromInputs({ model: { id, name: String(md.name ?? '') } })) }, p);
        }
        if ($answer !== undefined && !(Number.isInteger($answer) && ($answer as number) >= 0)) throw new ScriptError(`step ${i}: $answer must be an option number`);
        const bad = checkInput(g, step).filter((x) => x.level === 'error');
        if (bad.length) throw new ScriptError(`step ${i}: ${bad.map((x) => x.msg).join('; ')}`);
        for (const [key, value] of Object.entries(step)) {
          const old = p[key];
          p = normalizeParams(g, { ...p, [key]: value }, p);
          if (p[key] === old) continue;
          const r = await g.onChange!(key, old, p);
          if (!r) continue;
          let patch = r.patch ?? {};
          if (r.ask) {
            ask = { question: r.ask.question, options: r.ask.options.map((o) => o.label) };
            const opt = $answer === undefined ? undefined : r.ask.options[$answer as number];
            if ($answer !== undefined && !opt) throw new ScriptError(`step ${i}: the question has no option ${$answer}`);
            if (!opt) {
              p = { ...p, [key]: old };
              continue;
            }
            patch = { ...patch, ...opt.patch };
          }
          const keys = Object.keys(patch).filter((k) => k !== key && g.schema.some((s) => s.key === k));
          const np = normalizeParams(g, { ...p, ...patch }, p);
          for (const k of keys) {
            p[k] = np[k];
            if (opts.persist && persistKeys.has(k) && typeof np[k] === 'string') opts.persist[k] = np[k];
          }
        }
        if ($view !== undefined) {
          if (!g.surface?.views.some((v) => v.id === $view)) throw new ScriptError(`step ${i}: no view "${String($view)}"`);
          surf.view = String($view);
        }
        if ($row !== undefined && !(Number.isInteger($row) && ($row as number) >= 0)) throw new ScriptError(`step ${i}: $row must be a row number`);
        if ($action !== undefined) {
          const rowAction = $row !== undefined ? g.lists?.flatMap((l) => l.rowActions ?? []).find((x) => x.id === $action) : undefined;
          const a = $row !== undefined ? rowAction && { id: rowAction.id, label: rowAction.label } : g.actions?.find((x) => x.id === $action);
          if (!a) throw new ScriptError(`step ${i}: no ${$row !== undefined ? 'row ' : ''}action "${String($action)}"`);
          if ($selection !== undefined && !Array.isArray($selection)) throw new ScriptError(`step ${i}: $selection must be a list`);
          const inputs: GenEvent['inputs'] = {};
          if (a.inputs?.includes('selection')) inputs.selection = ($selection ?? []) as GenSelected[];
          if ((a.inputs?.includes('image') || a.inputs?.includes('selectedImage')) && $image !== undefined) {
            inputs.image = { ...scriptImage($image, i), name: String(($image as { name?: unknown }).name ?? '') };
            const store = 'store' in a ? a.store : undefined;
            if (store) {
              // Kept like the app keeps the picked file: an image id in the store parameter, the pixels as resource
              const id = hex(sha256(new Uint8Array(inputs.image.data.buffer, inputs.image.data.byteOffset, inputs.image.data.length))).slice(0, 16);
              images.set(id, `rgba1:${inputs.image.width},${inputs.image.height},${toBase64(inputs.image.data)}`);
              p = { ...p, [store]: id };
            }
          }
          if (a.inputs?.includes('model3d') && $model !== undefined) {
            const md = $model as { name?: unknown; data?: unknown };
            if (typeof md.data !== 'string' || !md.data.startsWith('kzm1:')) throw new ScriptError(`step ${i}: $model needs data in the kzm1: format`);
            const id = meshId(md.data);
            const name = String(md.name ?? '');
            models.set(id, md.data);
            const store = 'store' in a ? a.store : undefined;
            const storeName = 'storeName' in a ? a.storeName : undefined;
            if (store) p = { ...p, [store]: id };
            if (storeName) p = { ...p, [storeName]: name };
            inputs.model = { name };
          }
          if (a.inputs?.includes('file') && $file !== undefined) {
            const fl = $file as { name?: unknown; ext?: unknown; text?: unknown };
            if (typeof fl.text !== 'string') throw new ScriptError(`step ${i}: $file needs text`);
            inputs.file = { name: String(fl.name ?? ''), ext: String(fl.ext ?? '').toLowerCase(), text: fl.text };
          }
          if (a.inputs?.includes('camera') && $camera !== undefined) {
            const c = $camera as { bed?: { w: number; h: number }; empty?: unknown };
            if (!c.bed || !(c.bed.w > 0 && c.bed.h > 0)) throw new ScriptError(`step ${i}: $camera needs bed: { w, h }`);
            inputs.camera = { ...scriptImage($camera, i), bed: { w: c.bed.w, h: c.bed.h }, ...(c.empty ? { empty: scriptImage(c.empty, i) } : {}) };
          }
          const ev: GenEvent = { action: a.id, inputs, ...($row !== undefined ? { row: $row as number } : {}), ...(g.surface ? { surface: { ...surf, selected: { ...surf.selected } } } : {}) };
          const r = await g.onEvent!(ev, p);
          if (r?.message !== undefined) message = r.message;
          if (r?.save) saved = r.save;
          apply(r);
        }
        if ($surface !== undefined) {
          if (!g.onSurface) throw new ScriptError(`step ${i}: the plugin has no drawing surface`);
          const events = Array.isArray($surface) ? $surface : [$surface];
          for (const ev of events as GenPointer[]) {
            if (!ev || typeof ev.type !== 'string' || !Number.isFinite(ev.x ?? 0) || !Number.isFinite(ev.y ?? 0)) throw new ScriptError(`step ${i}: a $surface event needs type, x and y`);
            const r = await g.onSurface(ev, { ...surf, selected: { ...surf.selected } }, p);
            if (r?.message !== undefined) message = r.message;
            if (r?.save) saved = r.save;
            apply(r);
          }
        }
      }
      await g.prepare(p);
      const r = buildGen(g, p);
      // As the app draws it at its smallest: about 560 px wide, the manifest's height
      const drawn = g.draw ? await g.draw({ ...surf, selected: { ...surf.selected }, have: [], size: { width: 560, height: g.surface?.height ?? 300 } }, p) : null;
      const parts = r.parts.map((x, k) => {
        const pts = x.shape.subs.flatMap((s) => s.nodes);
        const xs = pts.map((q) => q.x);
        const ys = pts.map((q) => q.y);
        return {
          key: x.shape.part ?? String(k),
          at: x.at,
          subs: x.shape.subs.length,
          nodes: pts.length,
          box: pts.length ? { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) } : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
        };
      });
      out.push({
        params: { ...p },
        visible: g.schema.filter((s) => fieldActive(s, p)).map((s) => s.key),
        issues: r.issues.map((x) => ({ ...(x.key ? { key: x.key } : {}), level: x.level, ...(x.code ? { code: x.code } : {}), msg: x.msg })),
        info: r.info,
        parts,
        geometry: hex(sha256(new TextEncoder().encode(JSON.stringify(r.parts.map((x) => [x.shape.part, x.at, x.shape.subs, x.marks ?? null]))))),
        autoText: g.view?.(p).autoText ?? {},
        rows: g.view?.(p).rows ?? {},
        ...(ask ? { ask } : {}),
        ...(message !== undefined ? { message } : {}),
        ...(saved ? { saved } : {}),
        ...(drawn ? { surface: { ...surf, selected: { ...surf.selected }, items: drawn.items.length, layers: drawn.layers?.length ?? 0, track: !!drawn.track, ...(drawn.cursor ? { cursor: drawn.cursor } : {}), ...(drawn.escape !== undefined ? { escape: drawn.escape } : {}), ...(drawn.fields ? { fields: drawn.fields.map((f) => ({ id: f.id, label: f.label, value: f.value, ...(f.readonly ? { readonly: true as const } : {}) })) } : {}), ...(drawn.highlight ? { highlight: drawn.highlight.length } : {}) } } : {}),
      });
    }
    return out;
  } finally {
    g.dispose();
  }
}

/** 3D model the check opens a plugin with when it takes one: an octahedron, 60 mm across */
const SAMPLE_MODEL = (() => {
  const v = [[30, 0, 0], [-30, 0, 0], [0, 30, 0], [0, -30, 0], [0, 0, 30], [0, 0, -30]];
  const f = [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]];
  return { name: 'Sample', data: encodeMesh(weld(Float32Array.from(f.flatMap((t) => t.flatMap((i) => v[i]))))) };
})();

/** Selection the check hands to an action that fills an empty dialog: a 40 × 30 mm rectangle with a round hole */
const SAMPLE_SELECTION: GenSelected[] = [{
  name: 'Sample',
  polys: [
    [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 0, y: 30 }],
    Array.from({ length: 16 }, (_, k) => ({ x: 20 + 5 * Math.cos((k * Math.PI) / 8), y: 15 + 5 * Math.sin((k * Math.PI) / 8) })),
  ],
}];

/**
 * The sample image of the catalogue check: 160 × 100 pixels, white with a dark disc, a red bar and a grey square
 * (a small logo with four colours)
 */
function sampleImage() {
  const w = 160, h = 100;
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = Math.hypot(x - 50, y - 50) < 30 ? [30, 30, 40] : x > 95 && x < 145 && y > 15 && y < 40 ? [200, 30, 40] : x > 100 && x < 140 && y > 55 && y < 85 ? [140, 140, 140] : [255, 255, 255];
      px.set([...c, 255], (y * w + x) * 4);
    }
  return { name: 'sample', width: w, height: h, data: toBase64(px) };
}

/** An image of a script step: { width, height, data } with RGBA pixels as base64, like a plugin gets it */
function scriptImage(v: unknown, i: number): GenImage {
  const o = v as { width?: unknown; height?: unknown; data?: unknown };
  const w = Number(o?.width), h = Number(o?.height);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 1200 || h > 1200 || typeof o.data !== 'string') throw new ScriptError(`step ${i}: an image needs width and height (1 … 1200) and data (RGBA as base64)`);
  const data = fromBase64(o.data);
  if (data.length !== w * h * 4) throw new ScriptError(`step ${i}: image data must have width × height × 4 bytes`);
  return { width: w, height: h, data };
}

export interface CheckReport {
  id: string;
  /** Problems that keep a plugin out of the catalogue */
  errors: string[];
  /** Things worth fixing */
  warnings: string[];
}

/**
 * Check a plugin like the catalogue does: the default parameters must give parts without errors (a dialog that
 * starts empty is first filled by its selection action with a sample selection), every enum option
 * and both values of every switch must run without a crash, every view of a drawing surface must draw, two runs must give the same geometry, and the issue codes
 * the plugin reports should have an English text.
 */
/** What a path tool or image filter returned for one set of parameters */
export interface ToolState {
  params: Params;
  issues: { key?: string; level: 'error' | 'warn'; code?: string; msg: string }[];
  info: [string, string][];
  /** Path tool: the objects that would replace the selection (input id, counts) */
  objects?: { from?: string; subs: number; nodes: number }[];
  /** Image filter: size of the new image */
  image?: { width: number; height: number };
  /** Fill pattern: number of paths and points */
  paths?: { count: number; points: number };
  /** Analyzer: the table and the marked objects */
  table?: ToolResult['table'];
  marks?: ToolResult['marks'];
  /** SHA-256 of the result, to compare runs */
  geometry: string;
  /** The full answer, to look at the paths or pixels */
  result: ToolResult;
}

/**
 * Run a path tool, image filter or analyzer once (#205 stage 3): params are checked against the schema like the
 * dialog does, input defaults to a small sample (a square with a hole and a line, a gray ramp, or both for an
 * analyzer). An analyzer gets SAMPLE_CONTEXT unless opts.context replaces names of it (null = the app has none).
 */
export async function runTool(m: PluginManifest, params: Record<string, unknown> = {}, input?: ToolInput, opts: { context?: HeadlessContext } = {}): Promise<ToolState> {
  const x = pluginTool(m, { id: 'headless', name: 'headless' });
  try {
    const bad = checkInput(x, params);
    if (bad.length) throw new ScriptError(bad.map((i) => i.msg).join('; '));
    const p = normalizeParams(x, params);
    const ctx: ToolContext = { ...SAMPLE_CONTEXT, ...opts.context };
    const r = await x.run(p, input ?? sampleInput(x.type, m), ctx);
    // The analyzer's report is its result
    const result = x.type === 'analyzer' ? [r.info, r.table ?? null, r.marks ?? null] : x.type === 'fill' ? (r.paths ?? null) : (r.objects ?? (r.image ? [r.image.width, r.image.height, Array.from(r.image.data)] : null));
    const out: ToolState = {
      params: p,
      issues: r.issues.map((i) => ({ ...(i.key ? { key: i.key } : {}), level: i.level, ...(i.code ? { code: i.code } : {}), msg: i.msg })),
      info: r.info,
      geometry: hex(sha256(new TextEncoder().encode(JSON.stringify(result)))),
      result: r,
    };
    if (r.objects) out.objects = r.objects.map((o) => ({ ...(o.from ? { from: o.from } : {}), subs: o.subs.length, nodes: o.subs.reduce((n, sp) => n + sp.nodes.length, 0) }));
    if (r.image) out.image = { width: r.image.width, height: r.image.height };
    if (r.paths) out.paths = { count: r.paths.length, points: r.paths.reduce((n, p) => n + p.pts.length / 2, 0) };
    if (r.table) out.table = r.table;
    if (r.marks) out.marks = r.marks;
    return out;
  } finally {
    x.dispose();
  }
}

/** Check a path tool or image filter: the defaults give a result on the sample, every choice runs, runs repeat */
/**
 * Driver plugins (#616) run in the machine link (Rust), not here; this check runs the same code in the editor's
 * engines, which share the ABI, with the answers the host accepts: per transport, `connect` (with an optional
 * `session`), every declared capability, `decode` without a reply, `jobEnd`, and a two-point job as `data`,
 * `packets` or a `program`.
 */
async function checkDriver(m: PluginManifest, errors: string[], warnings: string[]) {
  const { createEngine, unwrap } = await import('./engine');
  const { driverSettingValues } = await import('./manifest');
  const engine = await createEngine(m.runtime, m.code);
  const isHex = (v: unknown, min = 0) => typeof v === 'string' && /^(?:[0-9a-f]{2})*$/.test(v) && v.length >= min * 2;
  const drv = m.driver!;
  const caps = new Set(drv.capabilities);
  const call = (fn: string, input: unknown, ms: number) => {
    try {
      return { ok: true as const, out: unwrap(engine.call(fn, JSON.stringify(input), ms)) };
    } catch (e) {
      return { ok: false as const, err: (e as Error).message };
    }
  };
  /** An endpoint address on USB (ep: OUT 01 … 0f, replyEp: IN 81 … 8f), or none */
  const epOk = (v: unknown, input: boolean) => {
    if (v === undefined || v === null) return true;
    if (typeof v !== 'string' || !/^[0-9a-f]{2}$/.test(v)) return false;
    const b = parseInt(v, 16);
    return !!(b & 0x80) === input && !(b & 0x70) && !!(b & 0x0f);
  };
  /** A live command's answer: null, { send } or { steps: [{ send, replyBytes?, replyMs?, ep?, replyEp?, delayMs? }] } */
  const commandShape = (out: unknown, name: string): string | null => {
    if (out === null) return name === 'connect' ? null : 'null, but the capability is declared';
    if (typeof out !== 'object') return 'expected an object or null';
    const o = out as Record<string, unknown>;
    if (o.session !== undefined) {
      if (name !== 'connect') return 'session is only allowed in the answer to connect';
      const ss = o.session as Record<string, unknown>;
      if (!ss || typeof ss !== 'object') return 'session: expected an object';
      for (const [k, v] of Object.entries(ss)) {
        if (k === 'stop' ? !isHex(v, 1) || (v as string).length > 512 : k === 'ack' || k === 'nak' ? v !== null && !(isHex(v, 1) && (v as string).length === 2) : true) return `session.${k}: invalid`;
      }
    }
    const step = (x: unknown) => {
      if (!x || typeof x !== 'object') return false;
      const r = x as Record<string, unknown>;
      return isHex(r.send ?? '') && ['replyBytes', 'replyMs', 'delayMs'].every((k) => r[k] === undefined || (Number.isInteger(r[k]) && (r[k] as number) >= 0)) && epOk(r.ep, false) && epOk(r.replyEp, true);
    };
    if (o.program !== undefined) return ['frame', 'jog', 'move', 'home', 'pause', 'resume', 'jobEnd'].includes(name) ? programShape(o.program) : 'program is only allowed in the answer to frame, jog, move, home, pause, resume, jobEnd (and in encodeJob)';
    const max = name === 'connect' || name === 'jobEnd' ? 8192 : 16;
    if (o.steps !== undefined) return Array.isArray(o.steps) && o.steps.length >= 1 && o.steps.length <= max && o.steps.every(step) ? null : `steps: 1 … ${max} entries of { send: "hex", replyBytes?, replyMs? }`;
    return step(o) ? null : 'expected { send: "hex" }, { steps: [...] } or null';
  };
  /** A job program as the host reads it (src-tauri/link/src/driver/program.rs); null when it is fine */
  const programShape = (list: unknown): string | null => {
    if (!Array.isArray(list) || !list.length || list.length > 1_000_000) return 'program: 1 … 1000000 operations expected';
    const int = (v: unknown, max: number) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;
    const opt = (v: unknown, max: number) => v === undefined || v === null || int(v, max);
    const keys = (o: Record<string, unknown>, allowed: string[]) => Object.keys(o).every((k) => allowed.includes(k));
    const W = 600_000;
    /** The status request of a poll or packet */
    const request = (p: Record<string, unknown>) => !!p && typeof p === 'object' && keys(p, ['send', 'replyBytes', 'replyMs', 'ep', 'replyEp']) && isHex(p.send, 1) && int(p.replyBytes, 65536) && (p.replyBytes as number) > 0 && opt(p.replyMs, W) && epOk(p.ep, false) && epOk(p.replyEp, true);
    let bytes = 0;
    for (let i = 0; i < list.length; i++) {
      const o = list[i] as Record<string, unknown>;
      let ok = false;
      if (!o || typeof o !== 'object') ok = false;
      else if (o.send !== undefined) {
        ok = keys(o, ['send', 'ep']) && isHex(o.send, 1) && epOk(o.ep, false);
        if (ok) bytes += (o.send as string).length / 2;
      } else if (o.read !== undefined) ok = keys(o, ['read', 'ms', 'ep']) && int(o.read, 65536) && opt(o.ms, W) && epOk(o.ep, true);
      else if (o.packet !== undefined) {
        const p = o.poll as Record<string, unknown>;
        const codes = (v: unknown, need: boolean) => (v === undefined && !need) || (Array.isArray(v) && v.length <= 16 && (!need || v.length > 0) && v.every((c) => int(c, 255)));
        const all = [o.ready, o.resend, o.fail].flatMap((v) => (Array.isArray(v) ? v : []));
        ok = keys(o, ['packet', 'ep', 'poll', 'at', 'ready', 'resend', 'fail', 'retries', 'everyMs', 'ms', 'error']) && isHex(o.packet, 1) && epOk(o.ep, false) && request(p) && int(o.at, 65536) && (o.at as number) < (p.replyBytes as number)
          && codes(o.ready, true) && codes(o.resend, false) && codes(o.fail, false) && new Set(all).size === all.length && opt(o.retries, 10) && opt(o.everyMs, W) && int(o.ms, W) && (o.error === undefined || typeof o.error === 'string');
        if (ok) bytes += (o.packet as string).length / 2;
      } else if (o.expect !== undefined) ok = keys(o, ['expect', 'reject', 'ms', 'error', 'ep']) && epOk(o.ep, true) && isHex(o.expect, 1) && int(o.ms, W) && (o.reject === undefined || (Array.isArray(o.reject) && o.reject.length <= 16 && o.reject.every((r) => isHex(r, 1)))) && (o.error === undefined || typeof o.error === 'string');
      else if (o.poll !== undefined) {
        const p = o.poll as Record<string, unknown>;
        const flag = (v: unknown) => v === undefined || v === null || typeof v === 'boolean';
        const byState = o.state !== undefined;
        const until = byState
          ? ['Idle', 'Run', 'Hold', 'Alarm', 'Home'].includes(o.state as string) && o.at === undefined && o.mask === undefined && o.value === undefined
          : int(o.at, 65536) && !!p && (o.at as number) < (p.replyBytes as number) && opt(o.mask, 255) && int(o.value, 255);
        const fail = o.fail === undefined || (!byState && Array.isArray(o.fail) && o.fail.length <= 16 && o.fail.every((c) => int(c, 255)));
        ok = keys(o, ['poll', 'at', 'mask', 'value', 'state', 'not', 'fail', 'live', 'everyMs', 'ms', 'error']) && request(p) && until && fail && flag(o.not) && flag(o.live) && opt(o.everyMs, W) && int(o.ms, o.live === true ? 86_400_000 : W) && (o.error === undefined || typeof o.error === 'string');
      } else if (o.delayMs !== undefined) ok = keys(o, ['delayMs']) && int(o.delayMs, W);
      if (!ok) return `program[${i}]: expected one of { send, ep? }, { read, ms?, ep? }, { expect, ms, reject?, error?, ep? }, { poll: { send, replyBytes, replyMs?, ep?, replyEp? }, at, mask?, value | state, not?, fail?, live?, everyMs?, ms, error? }, { packet, ep?, poll, at, ready, resend?, fail?, retries?, everyMs?, ms, error? }, { delayMs }`;
    }
    if (!bytes) return 'program: writes nothing';
    return bytes > 64 * 1024 * 1024 ? 'program: more than 64 MiB' : null;
  };
  try {
    const settings = driverSettingValues(drv.settings, undefined);
    for (const via of drv.transport.kinds) {
      const device = { name: 'Check', bedW: 400, bedH: 300, baud: drv.transport.baud ?? 115200, laser: null, settings, transport: via };
      const cmds: [string, Record<string, unknown>][] = [['connect', { cmd: 'connect', device }]];
      if (caps.has('status')) cmds.push(['status', { cmd: 'status' }]);
      // Home first, as a user would: some boards report no position and count it from home
      if (caps.has('home')) cmds.push(['home', { cmd: 'home' }]);
      if (caps.has('jog')) cmds.push(['jog', { cmd: 'jog', dx: 1, dy: -1, feed: 3000 }]);
      if (caps.has('move')) cmds.push(['move', { cmd: 'move', x: 10, y: 10, feed: 3000 }]);
      if (caps.has('pause')) cmds.push(['pause', { cmd: 'pause' }], ['resume', { cmd: 'resume' }]);
      if (caps.has('frame')) cmds.push(['frame', { cmd: 'frame', path: [[10, 10], [50, 10], [50, 30], [10, 30], [10, 10]], feed: 6000, device }]);
      for (const [name, cmd] of cmds) {
        const r = call('encodeCommand', cmd, 2000);
        // A frame the driver leaves to the host (null) runs as moves
        const bad = r.ok ? (name === 'frame' && r.out === null ? (caps.has('move') ? null : 'null, but there is no move capability to fall back on') : commandShape(r.out, name)) : r.err;
        if (bad) errors.push(`${via}: encodeCommand ${name}: ${bad}`);
      }
      if (caps.has('status')) {
        // No reply at all (controller off, cable pulled): decode must answer, not crash
        const r = call('decode', { cmd: 'status', rx: '', rxs: [''] }, 2000);
        if (!r.ok) errors.push(`${via}: decode without a reply: ${r.err}`);
        else if (r.out !== null && typeof r.out !== 'object') errors.push(`${via}: decode: expected an object or null`);
      }
      if (caps.has('job') || caps.has('frame')) {
        // Optional clean-up after a job: null is fine
        for (const ok of [true, false]) {
          const r = call('encodeCommand', { cmd: 'jobEnd', ok }, 2000);
          const bad = r.ok ? (r.out === null ? null : commandShape(r.out, 'jobEnd')) : r.err;
          if (bad) errors.push(`${via}: encodeCommand jobEnd: ${bad}`);
        }
      }
    }
    if (caps.has('job')) {
      const job = {
        api: 1, name: 'check', moves: { x: [10, 20], y: [10, 10], s: [0, 0.5], f: [0, 1200], layer: [0, 0], z: [0, 0], dwell: [0, 0], dwellS: [0, 0] },
        layers: [{ index: 0, name: 'Cut', speed: 1200, power: 0.5, minPower: 0, passes: 1, air: false }], bed: { w: 400, h: 300 },
        start: { x: 0, y: 0 }, startFrom: 'absolute', returnHome: true,
      };
      for (const via of [...drv.transport.kinds, 'file']) {
        const device = { name: 'Check', bedW: 400, bedH: 300, baud: drv.transport.baud ?? 115200, laser: null, settings, transport: via };
        // Connected and homed, as before a real job (the checks above ended with a failed jobEnd)
        if (via !== 'file') {
          call('encodeCommand', { cmd: 'connect', device }, 2000);
          if (caps.has('home')) call('encodeCommand', { cmd: 'home' }, 2000);
        }
        const r = call('encodeJob', { ...job, device }, 10000);
        const out = r.ok ? (r.out as Record<string, unknown> | null) : null;
        if (r.ok && out && out.program !== undefined) {
          const bad = via === 'file' ? 'a file needs { data: "hex" }, not a program' : programShape(out.program);
          if (bad) errors.push(`${via}: encodeJob: ${bad}`);
          continue;
        }
        const ok = !!out && (Array.isArray(out.packets) ? out.packets.length > 0 && out.packets.every((x) => isHex(x, 1)) : isHex(out.data, 1));
        if (!ok) errors.push(`${via}: encodeJob: ${r.ok ? 'expected { data: "hex" }, { packets: ["hex", …] } or { program: [...] } with at least one byte' : r.err}`);
      }
    }
    if (!caps.has('status')) warnings.push('no status capability: the app cannot see when a job ends or where the head is');
    if (caps.has('job') && !drv.file) warnings.push('no driver.file: jobs are saved as .bin');
  } finally {
    engine.dispose();
  }
}

async function checkTool(m: PluginManifest, errors: string[], codes: Set<string>) {
  const note = (st: ToolState, what: string) => {
    for (const i of st.issues) {
      if (i.code && /^plugin-/.test(i.code)) errors.push(`${what}: ${i.code} (${i.msg})`);
      else if (i.code) codes.add(i.code);
    }
  };
  const d = await runTool(m);
  note(d, 'defaults');
  if (d.issues.some((i) => i.level === 'error')) errors.push(`defaults: ${d.issues.filter((i) => i.level === 'error').map((i) => i.code ?? i.msg).join(', ')}`);
  else if (m.type === 'analyzer' ? !d.info.length && !d.table : m.type === 'fill' ? !d.paths?.count : !d.objects && !d.image) errors.push(m.type === 'analyzer' ? 'defaults: no info or table on the sample input' : 'defaults: no result on the sample input');
  if ((await runTool(m)).geometry !== d.geometry) errors.push('defaults: two runs give different results (use a seed parameter instead of randomness or time)');
  for (const s of m.schema) {
    const steps = s.type === 'enum' ? s.options.filter(([v]) => v !== s.def).map(([v]) => ({ [s.key]: v })) : s.type === 'bool' ? [{ [s.key]: !s.def }] : [];
    for (const step of steps) note(await runTool(m, step), JSON.stringify(step));
  }
  // Declared context the app may not have (no material, nothing to laser): an issue with a text, not a crash
  if (m.type === 'analyzer' && m.context?.length) {
    const none = await runTool(m, {}, undefined, { context: Object.fromEntries(m.context.map((w) => [w, null])) });
    note(none, 'without context');
    for (const i of none.issues)
      if (i.code && !/^(plugin|net|host|check|joint)-/.test(i.code) && pluginText(m.texts, 'en', i.code) === undefined) errors.push(`without context: ${i.code} (report an issue when host.context answers null)`);
  }
}

/** Check a generator plugin: defaults (with a sample model or selection when it needs one), every choice and view */
async function checkGenerator(m: PluginManifest, errors: string[], note: (states: DialogState[], what: string) => void) {
  // A plugin that is opened with a required 3D model gets a sample model; a dialog that starts empty (a list
  // filled from the selection, or an image/model action) is filled once with a sample
  let start: Record<string, unknown>[] = m.inputs?.some((x) => x.kind === 'model3d' && !x.optional) ? [{ $model: SAMPLE_MODEL }] : [];
  let first = (await runDialog(m, start)).slice(start.length ? 1 : 0);
  const fill = m.actions?.find((a) => a.inputs?.includes('selection'));
  if (!first[0].parts.length && fill) {
    start = [...start, { $action: fill.id, $selection: SAMPLE_SELECTION }];
    first = await runDialog(m, start);
  }
  // A plugin that keeps an image (#211 stage 6) or a 3D model (dialog v7) is opened once with a sample
  const keepImg = m.actions?.find((a) => a.store && a.inputs?.some((x) => x === 'image' || x === 'selectedImage'));
  if (!first[first.length - 1].parts.length && keepImg) {
    start = [...start, { $action: keepImg.id, $image: sampleImage() }];
    first = await runDialog(m, start);
  }
  const keepModel = m.actions?.find((a) => a.store && a.inputs?.includes('model3d'));
  if (!first[first.length - 1].parts.length && keepModel) {
    start = [...start, { $action: keepModel.id, $model: SAMPLE_MODEL }];
    first = await runDialog(m, start);
  }
  note(first, 'defaults');
  const d = first[first.length - 1];
  if (d.issues.some((i) => i.level === 'error')) errors.push(`defaults: ${d.issues.filter((i) => i.level === 'error').map((i) => i.code ?? i.msg).join(', ')}`);
  const tried = fill ?? keepImg ?? keepModel;
  if (!d.parts.length) errors.push(tried ? `defaults: no parts, even after action "${tried.id}" with a sample ${fill ? 'selection' : keepImg ? 'image' : '3D model'}` : 'defaults: no parts');
  const again = (await runDialog(m, start)).pop()!;
  if (again.geometry !== d.geometry || JSON.stringify(again.info) !== JSON.stringify(d.info)) errors.push('defaults: two runs give different results (use a seed parameter instead of randomness or time)');
  // Every choice once, starting from the defaults
  const steps: Record<string, unknown>[] = [];
  for (const s of m.schema) {
    if (s.type === 'enum') for (const [v] of s.options) if (v !== s.def) steps.push({ [s.key]: v });
    if (s.type === 'bool') steps.push({ [s.key]: !s.def });
  }
  // Every view of the drawing surface once (other than the first, which every run draws)
  for (const v of m.surface?.views.slice(1) ?? []) steps.push({ $view: v.id });
  for (const step of steps) note(await runDialog(m, [...start, step]), JSON.stringify(step));
  // Declared context the app may not have (a layer without material): the plugin answers with an issue, not a crash
  if (m.context?.length) {
    const none = await runDialog(m, start, { context: Object.fromEntries(m.context.map((w) => [w, null])) });
    note(none, 'without context');
    // An error the plugin did not write a text for is a crash in its code (e.g. reading the thickness of null)
    for (const i of none[none.length - 1].issues)
      if (i.code && !/^(plugin|net|host|check|joint)-/.test(i.code) && pluginText(m.texts, 'en', i.code) === undefined) errors.push(`without context: ${i.code} (report an issue when host.context answers null)`);
  }
}

export async function checkPlugin(m: PluginManifest, opts: { net?: readonly NetAnswer[] } = {}): Promise<CheckReport> {
  const errors: string[] = [];
  if (m.network?.length) useNetAnswers(m, opts.net ?? []);
  const warnings: string[] = [];
  const codes = new Set<string>();
  const crash = /^plugin-/;
  const note = (states: DialogState[], what: string) => {
    for (const s of states) {
      for (const i of s.issues) {
        if (i.code && crash.test(i.code)) errors.push(`${what}: ${i.code} (${i.msg})`);
        else if (i.code) codes.add(i.code);
      }
    }
  };
  try {
    if (isToolType(m.type)) await checkTool(m, errors, codes);
    else if (m.type === 'driver') await checkDriver(m, errors, warnings);
    else await checkGenerator(m, errors, note);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  if (m.network?.length && errors.some((e) => /net-offline/.test(e))) errors.push('the plugin loads data from the internet: give recorded answers for its requests (net-fixtures.json next to plugin.json, see docs/plugins.md)');
  for (const c of codes) if (c !== 'plugin-text' && !c.startsWith('net-') && !c.startsWith('check-') && !c.startsWith('joint-') && !c.startsWith('hinge-') && pluginText(m.texts, 'en', c) === undefined) warnings.push(`no English text for code "${c}"`);
  for (const s of m.schema) if (pluginText(m.texts, 'en', s.key) === undefined) warnings.push(`no English label for parameter "${s.key}"`);
  if (m.type === 'driver' && pluginText(m.texts, 'en', 'name') === undefined) warnings.push('no English text "name" (firmware list in the device dialog)');
  // Drivers are chosen in the device dialog, not the toolbox: no tooltip
  if (m.type !== 'driver' && pluginText(m.texts, 'en', 'desc') === undefined) warnings.push('no English text "desc" (toolbox tooltip)');
  return { id: m.id, errors, warnings };
}
