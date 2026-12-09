// File → Print (Ctrl+P): the design at 1:1 on paper for checking sizes before lasering. Builds a PDF with one sheet
// per tile (rulers in both directions, labels, overlap lines for gluing large designs together) and opens it in the
// system's PDF program, where printing at 100 % keeps the scale; or saves the PDF. Layout logic: printLayout.ts.
import type { Editor } from './editor';
import { h } from './dom';
import { dec, t, tn } from './i18n';
import type { Obj } from './model';
import { segments } from './curves';
import { bytesToBase64, exportItems, layerInfos, saveDataUrl } from './files';
import { buildPdf, ExportItem, ExportPage, itemsBounds } from './vecexport';
import {
  Box,
  cleanPrintOptions,
  loadPrintOptions,
  PRINT_DEFAULTS,
  PRINT_PAPER_MM,
  printLayout,
  PrintLayout,
  PrintOptions,
  savePrintOptions,
  sheetItems,
  tileFrame,
} from './printLayout';

const isTauri = () => '__TAURI_INTERNALS__' in window;

interface PrintSource {
  name: string;
  items: ExportItem[];
  box: Box | null;
}

function sourceObjs(ed: Editor, o: PrintOptions, notes: Set<string>): { name: string; objs: Obj[] }[] {
  const doc = ed.doc;
  if (o.scope === 'selection') {
    if (ed.sel.length) return [{ name: doc.pages[doc.page].name, objs: ed.sel }];
    notes.add(t('Nichts ausgewählt: Die aktuelle Seite wird gedruckt.'));
  }
  return o.scope === 'all' ? doc.pages : [doc.pages[doc.page]];
}

/** Design items per project page: visible layers with output, in world mm; with "bed" plus the work area frame */
async function printSources(ed: Editor, o: PrintOptions, notes: Set<string>): Promise<PrintSource[]> {
  const out: PrintSource[] = [];
  for (const p of sourceObjs(ed, o, notes)) {
    const items = await exportItems(ed, p.objs, true, notes, {
      images: o.images ? 'embed' : 'omit',
      imageDpi: 300,
      imageSource: 'original',
      fills: o.fills,
      hiddenLayers: false,
      nonOutput: 'omit',
      realText: false,
    });
    let box = itemsBounds(items);
    if (o.bed) {
      const { w, h: bh } = ed.doc.bed;
      items.push({ kind: 'path', layer: 0, group: 'sheet', fill: false, color: [120, 120, 120], width: 0.2, subs: [{ closed: true, nodes: [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: bh }, { x: 0, y: bh }] }] });
      box = itemsBounds(items);
    }
    out.push({ name: p.name, items, box });
  }
  return out;
}

const layoutOf = (src: PrintSource, o: PrintOptions): PrintLayout | null =>
  src.box ? printLayout(src.box, PRINT_PAPER_MM[o.paper], o.orientation, o.margin, o.overlap) : null;

/** The print PDF: every project page in scope split into sheets */
export function buildPrintPdf(ed: Editor, sources: PrintSource[], o: PrintOptions): { bytes: Uint8Array; sheets: number } | null {
  const project = ed.tab?.name || 'KizamuBeam';
  const pages: ExportPage[] = [];
  const all = sources.map((s) => ({ s, L: layoutOf(s, o) })).filter((x): x is { s: PrintSource; L: PrintLayout } => !!x.L);
  const total = all.reduce((n, x) => n + x.L.tiles.length, 0);
  if (!total) return null;
  let nr = 0;
  for (const { s, L } of all) {
    for (const tile of L.tiles) {
      nr++;
      const where = sources.length > 1 ? `${s.name} · ` : '';
      const sheet = L.tiles.length > 1 ? t('Blatt {label} ({nr}/{total})', { label: tile.label, nr, total }) : t('Blatt {nr}/{total}', { nr, total });
      const title = `${project} · ${where}${sheet} · ${t('Maßstab 1:1')}`;
      const hint = t('Mit 100 % bzw. „Tatsächliche Größe“ drucken, nicht „An Seite anpassen“. Danach die Lineale nachmessen.');
      pages.push({
        name: L.tiles.length > 1 ? `${s.name} ${tile.label}` : s.name,
        items: s.items,
        frame: tileFrame(L, tile),
        clip: L.area,
        overlay: sheetItems(L, tile, { title, hint, neighbours: true }),
      });
    }
  }
  const bytes = buildPdf(pages, {
    bed: ed.doc.bed,
    layers: layerInfos(ed),
    title: `${project} – ${t('Druck 1:1')}`,
    stroke: 0.15,
    colors: o.colors,
    groups: [{ id: 'sheet', name: t('Druckbogen') }],
  });
  return { bytes, sheets: total };
}

/** Opens the PDF in the system's PDF program (desktop) or a new browser tab */
async function openPdf(name: string, bytes: Uint8Array) {
  if (isTauri()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke<string>('print_open_pdf', { name, base64: bytesToBase64(bytes) });
    return;
  }
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
  window.open(url, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const PAPER_LABEL: Record<PrintOptions['paper'], string> = { a5: 'A5', a4: 'A4', a3: 'A3', letter: 'US Letter', legal: 'US Legal' };

/** File → Print … */
export function openPrintDialog(ed: Editor) {
  let st: PrintOptions = loadPrintOptions();
  let sources: PrintSource[] = [];
  let notes = new Set<string>();
  let gen = 0;
  const refresh: (() => void)[] = [];
  let n = 0;

  const select = <K extends keyof PrintOptions>(key: K, choices: () => [string, string][], reload = false) => {
    const el = h('select', {
      id: `prn-${n++}`,
      onchange: () => {
        (st as unknown as Record<string, unknown>)[key] = el.value;
        void update(reload);
      },
    });
    refresh.push(() => {
      el.replaceChildren(...choices().map(([v, label]) => h('option', { value: v }, label)));
      el.value = String(st[key]);
    });
    return el;
  };
  const check = <K extends keyof PrintOptions>(key: K, label: string, reload = false) => {
    const box = h('input', { type: 'checkbox', onchange: () => (((st as unknown as Record<string, unknown>)[key] = box.checked), void update(reload)) }) as HTMLInputElement;
    refresh.push(() => (box.checked = st[key] as boolean));
    return h('label', { class: 'pdfx-check' }, box, ' ' + label);
  };
  const number = <K extends keyof PrintOptions>(key: K, min: number, max: number) => {
    const el = h('input', { type: 'number', min: String(min), max: String(max), step: '1', id: `prn-${n++}` }) as HTMLInputElement;
    el.onchange = () => {
      const v = Number(el.value.replace(',', '.'));
      if (Number.isFinite(v)) (st as unknown as Record<string, unknown>)[key] = Math.min(max, Math.max(min, v));
      void update();
    };
    refresh.push(() => (el.value = String(st[key])));
    return el;
  };
  const row = (label: string, control: HTMLElement, hint?: string) => [h('label', { for: control.id, title: hint }, label), control];

  const pagesN = ed.doc.pages.length;
  const hasSel = ed.sel.length > 0;
  const form = h(
    'div',
    { class: 'form' },
    ...row(t('Umfang'), select('scope', () => [
      ['page', t('Aktuelle Seite')],
      ['selection', hasSel ? t('Nur Auswahl') : t('Nur Auswahl (nichts ausgewählt)')],
      ['all', pagesN > 1 ? t('Alle Seiten ({n})', { n: pagesN }) : t('Alle Seiten')],
    ], true)),
    ...row(t('Papier'), select('paper', () => (Object.keys(PRINT_PAPER_MM) as PrintOptions['paper'][]).map((k) => [k, PAPER_LABEL[k]]))),
    ...row(t('Ausrichtung'), select('orientation', () => [
      ['auto', t('Automatisch (wenigste Blätter)')],
      ['portrait', t('Hochformat')],
      ['landscape', t('Querformat')],
    ])),
    ...row(t('Rand (mm)'), number('margin', 0, 40), t('Abstand zum Papierrand; die meisten Drucker drucken die äußeren 3–6 mm nicht.')),
    ...row(t('Überlappung (mm)'), number('overlap', 0, 50), t('So viel wiederholt jedes Blatt vom Nachbarblatt, damit sich große Designs zusammenkleben lassen.')),
    ...row(t('Farben'), select('colors', () => [
      ['black', t('Alles schwarz')],
      ['layer', t('Layerfarben')],
    ])),
    ...row(t('Füllungen'), select('fills', () => [
      ['outline', t('Alles als Kontur')],
      ['layer', t('Wie im Layer')],
    ], true)),
  );
  const checks = h('div', {}, check('images', t('Bilder mitdrucken'), true), check('bed', t('Arbeitsbereich mitdrucken (Lage auf dem Bett)'), true));
  const info = h('div', { class: 'print-info' });
  const canvas = h('canvas', { class: 'print-preview', width: '480', height: '300' }) as HTMLCanvasElement;
  const tip = h('div', { class: 'note' }, t('Im Druckdialog „Tatsächliche Größe“ bzw. Skalierung 100 % wählen. Nur ausgeblendete Layer und Layer ohne Ausgabe fehlen.'));

  function draw() {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth || 480,
      ch = canvas.clientHeight || 300;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    const src = sources.find((s) => s.box);
    const L = src && layoutOf(src, st);
    if (!src || !L) return;
    const fr0 = tileFrame(L, L.tiles[0]);
    // World extent of all sheets, sheet edges included
    const wx0 = -fr0.dx,
      wy0 = -fr0.dy;
    const stepX = L.area.w - L.overlap,
      stepY = L.area.h - L.overlap;
    const ww = (L.cols - 1) * stepX + L.sheet.w,
      wh = (L.rows - 1) * stepY + L.sheet.h;
    const pad = 8;
    const k = Math.min((cw - 2 * pad) / ww, (ch - 2 * pad) / wh);
    const ox = pad + (cw - 2 * pad - ww * k) / 2 - wx0 * k,
      oy = pad + (ch - 2 * pad - wh * k) / 2 - wy0 * k;
    const X = (x: number) => ox + x * k,
      Y = (y: number) => oy + y * k;
    const css = getComputedStyle(canvas);
    for (const tile of L.tiles) {
      const f = tileFrame(L, tile);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#999';
      ctx.lineWidth = 1;
      ctx.fillRect(X(-f.dx), Y(-f.dy), L.sheet.w * k, L.sheet.h * k);
      ctx.strokeRect(X(-f.dx) + 0.5, Y(-f.dy) + 0.5, L.sheet.w * k - 1, L.sheet.h * k - 1);
    }
    for (const tile of L.tiles) {
      ctx.strokeStyle = '#4a90d9';
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(X(tile.x), Y(tile.y), L.area.w * k, L.area.h * k);
      ctx.setLineDash([]);
      if (L.tiles.length > 1) {
        ctx.fillStyle = '#4a90d9';
        ctx.font = `600 ${Math.max(10, Math.min(18, L.area.h * k * 0.12))}px ${css.fontFamily}`;
        ctx.fillText(tile.label, X(tile.x) + 4, Y(tile.y) + Math.max(12, Math.min(20, L.area.h * k * 0.14)));
      }
    }
    ctx.strokeStyle = '#222';
    ctx.lineWidth = 1;
    for (const it of src.items) {
      if (it.kind !== 'path' && it.kind !== 'text') {
        if (it.kind === 'image') {
          const m = it.m;
          ctx.strokeStyle = '#888';
          ctx.beginPath();
          ctx.moveTo(X(m[4]), Y(m[5]));
          ctx.lineTo(X(m[0] + m[4]), Y(m[1] + m[5]));
          ctx.lineTo(X(m[0] + m[2] + m[4]), Y(m[1] + m[3] + m[5]));
          ctx.lineTo(X(m[2] + m[4]), Y(m[3] + m[5]));
          ctx.closePath();
          ctx.stroke();
          ctx.strokeStyle = '#222';
        }
        continue;
      }
      const subs = it.kind === 'path' ? it.subs : it.outline;
      ctx.beginPath();
      for (const sp of subs) {
        if (!sp.nodes.length) continue;
        ctx.moveTo(X(sp.nodes[0].x), Y(sp.nodes[0].y));
        for (const s of segments(sp)) {
          if (s.curve) ctx.bezierCurveTo(X(s.c1.x), Y(s.c1.y), X(s.c2.x), Y(s.c2.y), X(s.b.x), Y(s.b.y));
          else ctx.lineTo(X(s.b.x), Y(s.b.y));
        }
        if (sp.closed) ctx.closePath();
      }
      ctx.stroke();
    }
  }

  const printBtn = h('button', { class: 'btn primary' }, t('Drucken …')) as HTMLButtonElement;
  const saveBtn = h('button', { class: 'btn' }, t('Als PDF speichern …')) as HTMLButtonElement;
  const busy = h('span', { class: 'muted' });

  function describe() {
    const counted = sources.map((s) => layoutOf(s, st)).filter((L): L is PrintLayout => !!L);
    const total = counted.reduce((a, L) => a + L.tiles.length, 0);
    printBtn.disabled = saveBtn.disabled = total === 0;
    if (!total) {
      info.textContent = t('Nichts zu drucken: Auf den gewählten Seiten sind keine sichtbaren Objekte mit Ausgabe.');
      return;
    }
    const first = counted[0];
    const src = sources.find((s) => s.box)!;
    const size = t('Design {w} × {h} mm', { w: dec(src.box!.w.toFixed(1)), h: dec(src.box!.h.toFixed(1)) });
    const orient = first.landscape ? t('Querformat') : t('Hochformat');
    const parts = [
      size,
      tn('{n} Blatt', '{n} Blätter', total),
      first.tiles.length > 1 ? t('Raster {cols} × {rows}', { cols: first.cols, rows: first.rows }) : '',
      orient,
    ].filter(Boolean);
    info.textContent = [parts.join(' · '), ...notes].join(' ');
  }

  async function update(reload = false) {
    for (const r of refresh) r();
    if (reload) {
      const my = ++gen;
      busy.textContent = t('Wird vorbereitet …');
      const nn = new Set<string>();
      const s = await printSources(ed, st, nn);
      if (my !== gen) return;
      sources = s;
      notes = nn;
      busy.textContent = '';
    }
    describe();
    draw();
  }

  const run = async (how: 'print' | 'save') => {
    printBtn.disabled = saveBtn.disabled = true;
    busy.textContent = t('Wird vorbereitet …');
    try {
      st = cleanPrintOptions(st);
      savePrintOptions(st);
      const r = buildPrintPdf(ed, sources, st);
      if (!r) return;
      const name = `${ed.tab?.name || 'KizamuBeam'} ${t('Druck')}`;
      if (how === 'print') {
        await openPdf(name, r.bytes);
        ed.hint = tn('Druck-PDF mit {n} Blatt geöffnet. Beim Drucken „Tatsächliche Größe“ bzw. 100 % wählen.', 'Druck-PDF mit {n} Blättern geöffnet. Beim Drucken „Tatsächliche Größe“ bzw. 100 % wählen.', r.sheets);
      } else {
        const ok = await saveDataUrl(`${name}.pdf`, 'PDF', 'pdf', 'data:application/pdf;base64,' + bytesToBase64(r.bytes));
        if (!ok) return;
        ed.hint = tn('Druck-PDF mit {n} Blatt gespeichert.', 'Druck-PDF mit {n} Blättern gespeichert.', r.sheets);
      }
      ed.emit('tool');
      dlg.close();
    } catch (e) {
      busy.textContent = t('Fehler: {msg}', { msg: String((e as Error)?.message ?? e) });
      return;
    } finally {
      printBtn.disabled = saveBtn.disabled = false;
      if (busy.textContent === t('Wird vorbereitet …')) busy.textContent = '';
    }
  };
  printBtn.onclick = () => void run('print');
  saveBtn.onclick = () => void run('save');

  const dlg = h(
    'dialog',
    { class: 'pdf-export-dialog print-dialog' },
    h('h3', {}, t('Drucken (Maßstab 1:1)')),
    h('fieldset', { class: 'pdfx-group' }, h('legend', {}, t('Einstellungen')), form, checks),
    canvas,
    info,
    tip,
    h(
      'div',
      { class: 'dialog-buttons' },
      h('button', {
        class: 'btn',
        style: 'margin-right: auto',
        title: t('Alle Einstellungen auf die Standardwerte setzen'),
        onclick: () => {
          st = { ...PRINT_DEFAULTS };
          void update(true);
        },
      }, t('Zurücksetzen')),
      busy,
      h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
      saveBtn,
      printBtn,
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  dlg.showModal();
  void update(true);
}
