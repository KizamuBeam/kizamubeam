// Analyzer plugins in the editor: what the analysed objects hand to the plugin (paths in mm, image metadata and
// optionally gray pixels, the layers with their settings), the context it declares (job estimate, electricity
// tariff, material, work area) and the dialog with fields, a preview, info rows and a table. Nothing in the
// document changes. The MCP tool run_extension_tool uses the same input.
import type { Editor } from '../editor';
import { select } from '../arrayDialogs';
import { h } from '../dom';
import { cleanLayerType, IDENT, isCutLayer, leaves, mul, type Mat, type Obj } from '../model';
import { boundsOf, shapeSubs, subsToPath2D } from '../geom';
import { transformSubs } from '../importers';
import { saveText } from '../files';
import { estimateFor } from '../laser';
import { locale, t } from '../i18n';
import { normalizeParams } from '../generators/index';
import type { Params } from '../generators/types';
import { LIMITS, toBase64, type PluginAnalyzeInput, type PluginAnalyzeLayer, type PluginAnalyzeObject } from './contract';
import { editorContext, layerMaterial } from './context';
import type { AnalyzerScope } from './manifest';
import type { PluginTool, ToolContext, ToolResult } from './tool';
import { analyzable, lastParams, saveLastParams, toolFields } from './toolDialog';

/** What an analyzer looks at: its input and the top-level objects per page (for the job estimate) */
export interface AnalyzeTarget {
  input: PluginAnalyzeInput;
  tops: { page: number; objs: Obj[] }[];
}

/** Pixels per image for tone statistics when the plugin does not ask for the pixels themselves */
const STAT_PIXELS = 1_000_000;

export const analyzerScopes = (tool: PluginTool): AnalyzerScope[] => tool.manifest.scopes ?? ['selection'];

/** The scope the dialog starts with: the manifest's first, or the next one when it needs a selection that is missing */
export function startScope(ed: Editor, tool: PluginTool): AnalyzerScope {
  const scopes = analyzerScopes(tool);
  if (scopes[0] !== 'selection' || ed.sel.some((o) => analyzable(tool, o))) return scopes[0];
  return scopes.find((s) => s !== 'selection') ?? scopes[0];
}

/** Leaves of objects with the matrix of their parent group */
function* withParents(objs: Obj[], parent: Mat = IDENT): Generator<[Obj, Mat]> {
  for (const o of objs) {
    if (o.shape.kind === 'group') yield* withParents(o.shape.children, mul(parent, o.m));
    else yield [o, parent];
  }
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Collect the input of an analyzer: the selection (`sel`, groups flattened to leaves), the current page or every
 * page. Returns a message instead when there is nothing to analyse, an image is not loaded yet or the limits
 * (LIMITS.objects, LIMITS.nodes) are exceeded.
 */
export async function analyzeTarget(ed: Editor, tool: PluginTool, scope: AnalyzerScope, sel: Obj[] = ed.sel): Promise<AnalyzeTarget | string> {
  const m = tool.manifest;
  const accepts = m.accepts ?? ['paths'];
  const usable = (o: Obj) => analyzable(tool, o);
  const tops =
    scope === 'selection'
      ? [{ page: ed.doc.page, objs: sel.filter(usable) }]
      : scope === 'page'
        ? [{ page: ed.doc.page, objs: ed.doc.objs.filter(usable) }]
        : ed.doc.pages.map((pg, page) => ({ page, objs: pg.objs.filter(usable) }));
  const found = tops.flatMap(({ page, objs }) => [...withParents(objs)].filter(([o]) => accepts.includes(o.shape.kind === 'image' ? 'images' : 'paths')).map(([o, parent]) => ({ o, parent, page })));
  if (!found.length) return t('Keine passenden Objekte zum Analysieren.');
  const tooMuch = t('Zu viel zum Analysieren: höchstens {objects} Objekte und {nodes} Knoten.', { objects: LIMITS.objects, nodes: LIMITS.nodes });
  if (found.length > LIMITS.objects) return tooMuch;
  const images = found.filter((x) => x.o.shape.kind === 'image').length;
  // The pixels of all images together stay within the limit of one image
  const budget = m.imagePixels ? Math.max(1, Math.floor(LIMITS.imagePixels / Math.max(1, images))) : STAT_PIXELS;
  const objects: PluginAnalyzeObject[] = [];
  let nodes = 0;
  for (const { o, parent, page } of found) {
    const b = boundsOf([o], parent);
    const out: PluginAnalyzeObject = {
      id: String(o.id),
      kind: o.shape.kind === 'image' ? 'image' : o.shape.kind === 'text' ? 'text' : o.shape.kind === 'gen' ? 'gen' : 'path',
      layer: o.layer,
      ...(scope === 'document' ? { page } : {}),
      bounds: b ? { x0: r3(b.x), y0: r3(b.y), x1: r3(b.x + b.w), y1: r3(b.y + b.h) } : { x0: 0, y0: 0, x1: 0, y1: 0 },
    };
    const s = o.shape;
    if (s.kind === 'image') {
      const px = ed.imagePixels(o, budget);
      if (!px) return t('Das Bild ist noch nicht geladen.');
      // Transparent pixels count as white: they are not lasered
      const n = px.w * px.h;
      const gray = new Uint8ClampedArray(n);
      let sum = 0, dark = 0;
      for (let i = 0; i < n; i++) {
        const a = px.rgba[i * 4 + 3] / 255;
        const v = (0.299 * px.rgba[i * 4] + 0.587 * px.rgba[i * 4 + 1] + 0.114 * px.rgba[i * 4 + 2]) * a + 255 * (1 - a);
        gray[i] = v;
        sum += gray[i];
        if (gray[i] < 128) dark++;
      }
      const w = mul(parent, o.m);
      const widthMm = s.w * Math.hypot(w[0], w[1]), heightMm = s.h * Math.hypot(w[2], w[3]);
      out.image = {
        widthMm: r3(widthMm), heightMm: r3(heightMm), pxW: s.pxW, pxH: s.pxH,
        dpi: widthMm > 0 ? Math.round((s.pxW / (widthMm / 25.4)) * 10) / 10 : 0,
        darkShare: Math.round((dark / n) * 1e4) / 1e4, meanGray: Math.round((sum / n) * 100) / 100,
        ...(m.imagePixels ? { gray: { width: px.w, height: px.h, data: toBase64(gray) } } : {}),
      };
    } else {
      const src = s.kind === 'text' ? await ed.withTextOutlines([o]) : [o];
      out.subs = [...leaves(src, parent)].flatMap(([l, lm]) => (l.shape.kind === 'image' || l.shape.kind === 'text' ? [] : transformSubs(shapeSubs(l.shape).filter((sp) => sp.nodes.length >= 2), lm)));
      nodes += out.subs.reduce((k, sp) => k + sp.nodes.length, 0);
      if (nodes > LIMITS.nodes) return tooMuch;
    }
    objects.push(out);
  }
  const layers = [...new Set(objects.map((o) => o.layer))].sort((a, b) => a - b).map((i): PluginAnalyzeLayer => {
    const L = ed.layer(i);
    const mat = layerMaterial(ed, i);
    const fill = L.mode === 'fill' || objects.some((o) => o.layer === i && o.kind === 'image');
    return {
      index: i, name: L.name, output: L.output, mode: L.mode,
      layerType: cleanLayerType(L.layerType) ?? (isCutLayer(L) ? 'cut' : 'engrave'),
      speed: L.speed, power: L.power, minPower: L.minPower, passes: L.passes,
      interval: fill ? L.interval : null, air: L.air,
      material: mat ? { name: mat.name, thickness: mat.thickness, kerf: mat.kerf } : null,
    };
  });
  return { input: { scope, objects, layers }, tops: tops.filter((x) => x.objs.length) };
}

/**
 * The context the analyzer declares; the job estimate is built from the analysed objects through the Preview's
 * pipeline (makeJob → buildJob, so the document's job graph applies)
 */
export async function analyzeContext(ed: Editor, tool: PluginTool, target: AnalyzeTarget): Promise<ToolContext> {
  const ctx: ToolContext = {};
  // A job that cannot be built (e.g. a broken job graph) has no estimate, like a job with nothing to laser
  for (const w of tool.manifest.context ?? []) ctx[w] = w === 'estimate' ? await estimateFor(ed, target.tops).catch(() => null) : editorContext(ed, w);
  return ctx;
}

/** A number of a table in the interface language */
const cellText = (c: string | number) => (typeof c === 'number' ? c.toLocaleString(locale, { maximumFractionDigits: 6 }) : c);

/** Info rows and the table as tab-separated text (for the clipboard), numbers in the interface language */
export function resultTsv(r: Pick<ToolResult, 'info' | 'table'>): string {
  const clean = (s: string) => s.replace(/[\t\r\n]+/g, ' ');
  const lines = r.info.map(([k, v]) => `${clean(k)}\t${clean(v)}`);
  if (r.table) {
    if (lines.length) lines.push('');
    lines.push(r.table.columns.map(clean).join('\t'), ...r.table.rows.map((row) => row.map((c) => clean(cellText(c))).join('\t')));
  }
  return lines.join('\n') + '\n';
}

/** The table as CSV (RFC 4180: comma, CRLF, quotes where needed) with a UTF-8 byte order mark; numbers with a dot */
export function tableCsv(tb: NonNullable<ToolResult['table']>): string {
  const q = (c: string | number) => {
    const s = String(c);
    return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + [tb.columns, ...tb.rows].map((r) => r.map(q).join(',')).join('\r\n') + '\r\n';
}

const MARK_COLORS = { error: '#c0392b', warn: '#d68910', info: '#2f6fe8' } as const;

/** Open the dialog of an analyzer; it analyses the selection, the current page or the document and changes nothing */
export async function openAnalyzer(ed: Editor, tool: PluginTool) {
  const scopes = analyzerScopes(tool);
  let scope = startScope(ed, tool);
  // The selection when the dialog opened (the dialog is modal: the document does not change meanwhile)
  const sel = [...ed.sel];
  const p = lastParams(tool);
  const form = toolFields(tool, p, () => update());
  const scopeNames: Record<AnalyzerScope, string> = { selection: t('Auswahl'), page: t('Aktuelle Seite'), document: t('Ganzes Dokument') };
  const scopeRow =
    scopes.length > 1
      ? [
          h('label', { for: 'analyze-scope' }, t('Umfang')),
          select('analyze-scope', scope, scopes.map((s): [AnalyzerScope, string] => [s, scopeNames[s]]), (v) => {
            scope = v;
            update();
          }),
        ]
      : [];
  // Input and context per scope, collected once (the estimate builds the job)
  const targets = new Map<AnalyzerScope, Promise<AnalyzeTarget | string>>();
  const contexts = new Map<AnalyzerScope, Promise<ToolContext>>();
  const targetOf = (s: AnalyzerScope) => targets.get(s) ?? (targets.set(s, analyzeTarget(ed, tool, s, sel)), targets.get(s)!);
  const estimates = !!tool.manifest.context?.includes('estimate');

  const canvas = h('canvas', { class: 'gen-preview', width: 240, height: 240 }) as HTMLCanvasElement;
  const infoEl = h('div', { class: 'gen-info' });
  const tableEl = h('div', { class: 'analyze-table' });
  const issuesEl = h('div', { class: 'gen-issues' });
  let shown: AnalyzeTarget | null = null;
  let result: ToolResult | null = null;
  let busy = t('Wird berechnet …');
  let progress = '';
  let seq = 0, timer = 0;

  const draw = () => {
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const objs = shown?.input.objects ?? [];
    if (!objs.length) return;
    const css = getComputedStyle(canvas);
    const x0 = Math.min(...objs.map((o) => o.bounds.x0)), x1 = Math.max(...objs.map((o) => o.bounds.x1));
    const y0 = Math.min(...objs.map((o) => o.bounds.y0)), y1 = Math.max(...objs.map((o) => o.bounds.y1));
    const k = Math.min((canvas.width - 12) / Math.max(1e-6, x1 - x0), (canvas.height - 12) / Math.max(1e-6, y1 - y0));
    ctx.setTransform(k, 0, 0, k, canvas.width / 2 - ((x0 + x1) / 2) * k, canvas.height / 2 - ((y0 + y1) / 2) * k);
    const marks = new Map((result?.marks ?? []).map((x) => [x.id, x.level]));
    for (const o of objs) {
      const mark = marks.get(o.id);
      const color = mark ? MARK_COLORS[mark] : css.color || '#333';
      ctx.lineWidth = (mark ? 2 : 1) / k;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      const b = o.bounds;
      if (o.image) {
        // Images as their box in their mean tone
        const g = Math.round(o.image.meanGray);
        ctx.globalAlpha = 1;
        ctx.fillStyle = `rgb(${g},${g},${g})`;
        ctx.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
        ctx.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
        continue;
      }
      const path = subsToPath2D(o.subs ?? []);
      if (mark) {
        ctx.globalAlpha = 0.25;
        ctx.fill(path, 'evenodd');
      }
      ctx.globalAlpha = mark ? 1 : 0.6;
      ctx.stroke(path);
    }
    ctx.globalAlpha = 1;
  };

  const show = () => {
    issuesEl.replaceChildren(
      ...(!result ? [h('div', { class: 'muted' }, busy + progress), h('button', { class: 'btn small', onclick: () => tool.cancel() }, t('Berechnung abbrechen'))] : []),
      ...(result?.issues ?? []).map((i) => h('div', { class: i.level === 'error' ? 'error' : 'warn' }, i.msg)),
      ...(result?.issues.some((i) => i.code === 'plugin-cancelled' || i.code === 'plugin-timeout') ? [h('button', { class: 'btn small', onclick: () => compute() }, t('Neu berechnen'))] : []),
    );
    infoEl.replaceChildren(...(result?.info ?? []).map(([k, v]) => h('div', {}, h('span', { class: 'muted' }, k), ' ', v)));
    const tb = result?.table;
    tableEl.hidden = !tb;
    tableEl.replaceChildren(
      ...(tb
        ? [
            h('table', { class: 'devices' },
              h('thead', {}, h('tr', {}, ...tb.columns.map((c) => h('th', {}, c)))),
              h('tbody', {}, ...tb.rows.map((row) => h('tr', {}, ...row.map((c) => h('td', typeof c === 'number' ? { class: 'num' } : {}, cellText(c)))))),
            ),
          ]
        : []),
    );
    form.mark(result?.issues ?? []);
    copyBtn.disabled = !result || (!result.info.length && !tb);
    csvBtn.hidden = !tb;
    draw();
  };
  const compute = () => {
    const my = ++seq;
    const s = scope;
    result = null;
    progress = '';
    busy = t('Wird berechnet …');
    show();
    void (async () => {
      const target = await targetOf(s);
      if (my !== seq) return;
      if (typeof target === 'string') {
        shown = null;
        result = { issues: [{ level: 'error', msg: target }], info: [] };
        show();
        return;
      }
      shown = target;
      let ctx = contexts.get(s);
      if (!ctx) {
        contexts.set(s, (ctx = analyzeContext(ed, tool, target)));
        if (estimates) busy = t('Schätze Job …');
        show();
      }
      const c = await ctx;
      if (my !== seq) return;
      busy = t('Wird berechnet …');
      show();
      const r = await tool.run(normalizeParams(tool, p), target.input, c);
      if (my !== seq) return;
      result = r;
      show();
    })();
  };
  const update = () => {
    form.show(normalizeParams(tool, p));
    clearTimeout(timer);
    // A running call is stopped: only the newest parameters count
    if (!result) tool.cancel();
    timer = window.setTimeout(compute, 250);
  };
  tool.onProgress = (done, text) => {
    progress = ` ${Math.round(done * 100)} %${text ? ` · ${text}` : ''}`;
    if (!result) show();
  };

  const copyBtn = h('button', { class: 'btn' }, t('Kopieren')) as HTMLButtonElement;
  copyBtn.onclick = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(resultTsv(result));
      copyBtn.textContent = t('Kopiert');
      setTimeout(() => (copyBtn.textContent = t('Kopieren')), 1500);
    } catch {
      /* no clipboard access */
    }
  };
  const csvBtn = h('button', {
    class: 'btn',
    onclick: () => {
      if (result?.table) void saveText(`${tool.name.replace(/[\\/:*?"<>|]+/g, '-') || 'table'}.csv`, t('CSV-Tabelle'), 'csv', 'text/csv', tableCsv(result.table));
    },
  }, t('Als CSV speichern')) as HTMLButtonElement;
  const dlg = h(
    'dialog',
    { class: 'offset-dialog gen-dialog' },
    h('h3', {}, tool.name),
    tool.desc ? h('p', { class: 'muted' }, tool.desc) : null,
    // Same layout as the tool dialog: fields left, preview and info right, the table below; the foot stays
    h('div', { class: 'gen-body' },
      h('div', { class: 'qr-layout gen-main' },
        h('div', { class: 'gen-fields' }, ...form.els(scopeRow)),
        h('div', { class: 'gen-side' }, canvas, infoEl),
      ),
      tableEl,
    ),
    h('div', { class: 'gen-foot' },
      issuesEl,
      h('div', { class: 'dialog-buttons' }, copyBtn, csvBtn, h('button', { class: 'btn primary', onclick: () => dlg.close() }, t('Schließen'))),
    ),
  );
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  dlg.addEventListener('close', () => {
    clearTimeout(timer);
    seq++;
    if (!result) tool.cancel();
    tool.onProgress = undefined;
    tool.closeSession();
    saveLastParams(tool, p);
    dlg.remove();
  });
  document.body.append(dlg);
  dlg.showModal();
  tool.openSession(normalizeParams(tool, p));
  update();
}

/** Run an analyzer once without the dialog (MCP): the report, or a message when there is nothing to analyse */
export async function runAnalyzer(ed: Editor, tool: PluginTool, p: Params, scope: AnalyzerScope, sel: Obj[]): Promise<ToolResult | string> {
  const target = await analyzeTarget(ed, tool, scope, sel);
  if (typeof target === 'string') return target;
  return tool.run(p, target.input, await analyzeContext(ed, tool, target));
}
