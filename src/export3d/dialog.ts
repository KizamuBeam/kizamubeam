// 3D export dialog (File → Export → 3D model STEP / STL, and 3D view toolbar button)
// plus shared buildExport3dResult() entry point used by both the dialog and MCP save_document.
import type { Editor } from '../editor';
import { h } from '../dom';
import { t, tn } from '../i18n';
import { exportHint, saveBinary, saveFilesToFolder, saveZip } from '../files';
import { getView3dSnapshot, loadView3dThickness } from '../view3d/panel';
import { collectExportModelAsync, ExportModel, listAssemblies } from './collect';
import {
  cleanExport3dOptions,
  EXPORT3D_DEFAULTS,
  Export3dFormat,
  Export3dOptions,
  loadExport3dOptions,
  resetExport3dOptions,
  sanitizeFileName,
  saveExport3dOptions,
} from './options';
import { buildPerPartStl, buildSingleStl } from './stl';
import { exportStep } from './stepClient';
import type { StepProgressCallback } from './stepCore';

const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

function formatNotes(rawNotes: string[]): string[] {
  const polyParts: string[] = [];
  const skippedParts: string[] = [];
  for (const n of rawNotes) {
    if (n.startsWith('polygon-fallback:')) polyParts.push(n.slice('polygon-fallback:'.length));
    else if (n.startsWith('skipped:')) skippedParts.push(n.slice('skipped:'.length));
  }
  const out: string[] = [];
  if (polyParts.length) {
    out.push(
      tn(
        'Kontur von „{names}“ wurde als Polygonzug exportiert.',
        'Konturen von {names} wurden als Polygonzüge exportiert.',
        polyParts.length,
        { names: polyParts.slice(0, 3).join(', ') + (polyParts.length > 3 ? ' …' : '') },
      ),
    );
  }
  if (skippedParts.length) {
    out.push(
      tn(
        'Teil „{names}“ konnte nicht als Volumenkörper erzeugt werden und wurde übersprungen.',
        'Teile {names} konnten nicht als Volumenkörper erzeugt werden und wurden übersprungen.',
        skippedParts.length,
        { names: skippedParts.slice(0, 3).join(', ') + (skippedParts.length > 3 ? ' …' : '') },
      ),
    );
  }
  return out;
}

export interface BuiltExport3d {
  files: { name: string; bytes: Uint8Array }[];
  notes: string[];
  model: ExportModel;
  opts: Export3dOptions;
}

/**
 * Build single-file or per-part 3D export bytes (STEP or STL) for the given editor and options.
 * Shared by the interactive export dialog and MCP `save_document`.
 */
export async function buildExport3d(
  ed: Editor,
  rawOpts: Partial<Export3dOptions> | Record<string, unknown>,
  onProgress?: StepProgressCallback,
): Promise<BuiltExport3d> {
  const defaultTh = loadView3dThickness();
  const opts = cleanExport3dOptions(rawOpts, defaultTh);
  const snapshot = opts.useViewArrangement ? getView3dSnapshot(ed) : null;
  const model = await collectExportModelAsync(ed, opts, snapshot);
  if (!model.parts.length) {
    throw new Error(t('Keine exportierbaren 3D-Teile im gewählten Umfang gefunden.'));
  }

  const perPart = opts.fileMode !== 'single';
  const baseName = sanitizeFileName(model.suggestedName || ed.tab?.name || 'export', 'export');

  if (opts.format === 'stl') {
    const files = perPart
      ? buildPerPartStl(model.parts, opts.unit, opts.stlFormat)
      : [{ name: `${baseName}.stl`, bytes: buildSingleStl(model.parts, opts.unit, opts.stlFormat) }];
    return { files, notes: [], model, opts };
  }

  const res = await exportStep(
    {
      parts: model.parts,
      rootName: model.suggestedName || ed.tab?.name || 'KizamuBeam',
      unit: opts.unit,
      schema: opts.stepSchema,
      includeColors: opts.includeColors,
      perPart,
    },
    onProgress,
  );
  if (!perPart && res.files.length === 1) {
    res.files[0].name = `${baseName}.step`;
  }
  return { files: res.files, notes: formatNotes(res.notes), model, opts };
}

/** Single-file convenience helper for MCP `save_document` (.step / .stp / .stl) */
export async function buildExport3dSingleBytes(
  ed: Editor,
  format: Export3dFormat,
  rawOpts: Record<string, unknown> = {},
): Promise<{ bytes: Uint8Array; notes: string[]; partCount: number }> {
  const defaultScope = ed.sel.length > 0 ? 'selection' : listAssemblies(ed).length > 0 ? 'assembly' : 'page';
  const merged = {
    scope: defaultScope,
    ...rawOpts,
    format,
    fileMode: 'single',
    useViewArrangement: false,
  };
  const r = await buildExport3d(ed, merged);
  return { bytes: r.files[0].bytes, notes: r.notes, partCount: r.model.logicalPartCount };
}

type Choice<T extends string> = [T, string][];

/** Datei → Exportieren → Als 3D-Modell (STEP / STL) … (und Button in der 3D-Ansicht) */
export function export3d(ed: Editor) {
  const defaultTh = loadView3dThickness();
  const assemblies = listAssemblies(ed);
  const hasSel = ed.sel.length > 0;
  const viewSnap = getView3dSnapshot(ed);
  const hasViewArrange = !!viewSnap?.active;
  const desktop = isTauri();

  let st: Export3dOptions = loadExport3dOptions(defaultTh);
  // Sensible initial scope when the remembered scope would be empty
  if (st.scope === 'assembly' && !assemblies.length) st.scope = hasSel ? 'selection' : 'page';
  if (st.scope === 'selection' && !hasSel) st.scope = assemblies.length ? 'assembly' : 'page';
  // If exactly one assembly is selected (or only one exists), preselect it
  const selectedAsms = assemblies.filter((a) => a.selected);
  if (selectedAsms.length === 1) st.assemblyId = selectedAsms[0].id;
  else if (assemblies.length === 1) st.assemblyId = assemblies[0].id;
  if (!desktop && st.fileMode === 'perPartFolder') st.fileMode = 'perPartZip';

  const refresh: (() => void)[] = [];
  let n = 0;

  const select = <K extends keyof Export3dOptions>(key: K, choices: () => Choice<Export3dOptions[K] & string>) => {
    const el = h('select', {
      id: `e3d-${n++}`,
      onchange: () => {
        (st[key] as string) = el.value;
        update();
      },
    }) as HTMLSelectElement;
    refresh.push(() => {
      const list = choices();
      el.replaceChildren(...list.map(([v, label]) => h('option', { value: v }, label)));
      if (list.some(([v]) => v === st[key])) el.value = st[key] as string;
      else if (list.length) {
        (st[key] as string) = list[0][0];
        el.value = list[0][0];
      }
    });
    return el;
  };

  const check = <K extends keyof Export3dOptions>(key: K, label: string, hint?: string) => {
    const box = h('input', {
      type: 'checkbox',
      onchange: () => {
        (st[key] as boolean) = box.checked;
        update();
      },
    }) as HTMLInputElement;
    refresh.push(() => (box.checked = st[key] as boolean));
    return h('label', { class: 'e3d-check', title: hint }, box, ' ' + label);
  };

  const numberIn = <K extends keyof Export3dOptions>(key: K, min: number, max: number, step: number) => {
    const el = h('input', { type: 'number', min: String(min), max: String(max), step: String(step), id: `e3d-${n++}` }) as HTMLInputElement;
    el.onchange = () => {
      const v = Number(el.value.replace(',', '.'));
      if (Number.isFinite(v)) (st[key] as number) = Math.min(max, Math.max(min, v));
      update();
    };
    refresh.push(() => (el.value = String(st[key])));
    return el;
  };

  const row = (label: string, control: HTMLElement, hint?: string) => [h('label', { for: control.id, title: hint }, label), control];
  const group = (title: string, ...children: (Node | Node[])[]) => h('fieldset', { class: 'e3d-group' }, h('legend', {}, title), ...children.flat());

  const formatSel = select('format', () => [
    ['step', t('STEP (.step) — CAD-Volumenmodell')],
    ['stl', t('STL (.stl) — Dreiecksnetz')],
  ]);

  const fileModeSel = select('fileMode', () => {
    const out: Choice<Export3dOptions['fileMode']> = [['single', t('Eine Datei (ganzes Modell)')]];
    if (desktop) out.push(['perPartFolder', t('Eine Datei pro Teil (Ordner wählen …)')]);
    out.push(['perPartZip', t('Eine Datei pro Teil (ZIP-Archiv)')]);
    return out;
  });

  const unitSel = select('unit', () => [
    ['mm', t('Millimeter (mm)')],
    ['cm', t('Zentimeter (cm)')],
    ['inch', t('Zoll (in)')],
  ]);

  const scopeSel = select('scope', () => [
    ['assembly', assemblies.length ? t('Baugruppe ({n})', { n: assemblies.length }) : t('Baugruppe (keine vorhanden)')],
    ['selection', hasSel ? t('Auswahl') : t('Auswahl (nichts ausgewählt)')],
    ['page', t('Aktuelle Seite')],
  ]);

  const asmSel = select('assemblyId', () => {
    const out: Choice<string> = [];
    if (assemblies.length > 1) {
      out.push(['', selectedAsms.length ? t('Ausgewählte Baugruppen ({n})', { n: selectedAsms.length }) : t('Alle Baugruppen ({n})', { n: assemblies.length })]);
    }
    for (const a of assemblies) {
      out.push([a.id, `${a.name} (${tn('{n} Teil', '{n} Teile', a.partCount)})`]);
    }
    if (!out.length) out.push(['', t('Keine Baugruppe auf der Seite')]);
    return out;
  });
  const asmRow = row(t('Baugruppe'), asmSel);

  const layoutSel = select('layout', () => [
    ['assembled', t('Zusammengebaut (wie 3D-Ansicht)')],
    ['flat', t('Flach nebeneinander (Z = 0)')],
  ]);

  const thInput = numberIn('fallbackThickness', 0.3, 50, 0.1);
  const thRow = row(
    t('Materialdicke (mm)'),
    thInput,
    t('Für freie oder verbundene Teile ohne eigene Generator-Dicke (Standard aus der 3D-Ansicht)'),
  );

  const centerCheck = check('centerOrigin', t('Auf Ursprung (0, 0, 0) zentrieren'), t('Zentriert das Modell um X = 0, Y = 0 und setzt den tiefsten Punkt auf Z = 0.'));
  const arrangeCheck = check(
    'useViewArrangement',
    t('Aktuelle 3D-Anordnung übernehmen'),
    t('Übernimmt ausgeblendete, verschobene oder gedrehte Teile sowie die Explosion aus der 3D-Ansicht.'),
  );
  const stockCheck = check(
    'includeStock',
    t('Rohplatten mitnehmen'),
    t('Schließt geschlossene Schnittkonturen auf Layern ohne Ausgabe mit ein.'),
  );

  // Format-specific options
  const stepSchemaSel = select('stepSchema', () => [
    ['AP214', t('AP214 (Standard, mit Farben & Namen)')],
    ['AP242', t('AP242 (modernes CAD-Protokoll)')],
  ]);
  const stepSchemaRow = row(t('STEP-Schema'), stepSchemaSel);
  const stepColorsCheck = check('includeColors', t('Material-/Layerfarben mitnehmen'), t('Speichert die Material- oder Layerfarbe jedes Teils im STEP-Modell.'));

  const stlFormatSel = select('stlFormat', () => [
    ['binary', t('Binär (kompakt, Standard)')],
    ['ascii', t('ASCII (lesbar, mit Teilenamen)')],
  ]);
  const stlFormatRow = row(t('STL-Kodierung'), stlFormatSel);

  const formatGroup = group(
    t('Format & Ausgabe'),
    h('div', { class: 'form' }, ...row(t('Format'), formatSel), ...row(t('Dateien'), fileModeSel), ...row(t('Einheit'), unitSel)),
  );

  const scopeGroup = group(
    t('Umfang & Lage'),
    h('div', { class: 'form' }, ...row(t('Umfang'), scopeSel), ...asmRow, ...row(t('Anordnung'), layoutSel), ...thRow),
    centerCheck,
    arrangeCheck,
    stockCheck,
  );

  const detailsGroup = group(
    t('Format-Optionen'),
    h('div', { class: 'form' }, ...stepSchemaRow, ...stlFormatRow),
    stepColorsCheck,
  );

  const summary = h('div', { class: 'e3d-summary' }, t('Wird berechnet …'));
  const busy = h('span', { class: 'muted' });
  const ok = h('button', { class: 'btn primary' }, t('Exportieren')) as HTMLButtonElement;

  let previewSeq = 0;
  let lastCount = 0;
  let exporting = false;

  async function refreshPreview() {
    const seq = ++previewSeq;
    try {
      const snap = st.useViewArrangement ? viewSnap : null;
      const model = await collectExportModelAsync(ed, st, snap);
      if (seq !== previewSeq) return;
      lastCount = model.logicalPartCount;
      for (const el of thRow) el.style.display = model.usesFallbackThickness ? '' : 'none';
      stockCheck.style.display = model.hasStock ? '' : 'none';
      if (model.logicalPartCount > 0) {
        const partsTxt = tn('{n} Teil', '{n} Teile', model.logicalPartCount);
        const asmTxt = model.assemblyCount > 0 ? ` (${tn('{n} Baugruppe', '{n} Baugruppen', model.assemblyCount)})` : '';
        summary.textContent = t('{parts} · Gravuren werden ausgelassen.', { parts: partsTxt + asmTxt });
        summary.classList.remove('e3d-empty');
      } else {
        summary.textContent = t('Keine exportierbaren Teile im gewählten Umfang gefunden.');
        summary.classList.add('e3d-empty');
      }
      if (!exporting) ok.disabled = lastCount === 0;
    } catch (e) {
      if (seq !== previewSeq) return;
      lastCount = 0;
      summary.textContent = e instanceof Error ? e.message : String(e);
      summary.classList.add('e3d-empty');
      if (!exporting) ok.disabled = true;
    }
  }

  function update() {
    for (const r of refresh) r();
    const isStep = st.format === 'step';
    for (const el of asmRow) el.style.display = st.scope === 'assembly' && assemblies.length > 0 ? '' : 'none';
    for (const el of stepSchemaRow) el.style.display = isStep ? '' : 'none';
    stepColorsCheck.style.display = isStep ? '' : 'none';
    for (const el of stlFormatRow) el.style.display = isStep ? 'none' : '';
    arrangeCheck.style.display = hasViewArrange && st.layout === 'assembled' ? '' : 'none';
    void refreshPreview();
  }

  ok.onclick = async () => {
    if (exporting || lastCount === 0) return;
    exporting = true;
    ok.disabled = true;
    busy.textContent = st.format === 'step' ? t('OpenCascade wird vorbereitet …') : t('Wird exportiert …');
    try {
      saveExport3dOptions(st);
      const built = await buildExport3d(ed, st, (stage, current, total) => {
        if (stage === 'loading') busy.textContent = t('OpenCascade wird geladen …');
        else if (stage === 'building') busy.textContent = t('Erzeuge Teil {i} von {n} …', { i: current, n: total });
        else busy.textContent = t('STEP-Datei wird geschrieben …');
      });

      const fmtLabel = st.format.toUpperCase();
      let saved = false;
      if (st.fileMode === 'single') {
        const f = built.files[0];
        saved = await saveBinary(f.name, fmtLabel, st.format, f.bytes);
      } else if (st.fileMode === 'perPartFolder' && desktop) {
        const dir = await saveFilesToFolder(built.files);
        saved = dir !== null;
      } else {
        const baseName = sanitizeFileName(built.model.suggestedName || ed.tab?.name || 'export', 'export');
        saved = await saveZip(`${baseName}-${st.format}.zip`, built.files);
      }

      if (saved) {
        const what =
          st.fileMode === 'single'
            ? fmtLabel
            : t('{fmt} ({n} Dateien)', { fmt: fmtLabel, n: built.files.length });
        exportHint(ed, what, built.notes);
        dlg.close();
      }
    } catch (e) {
      summary.textContent = t('Export fehlgeschlagen: {msg}', { msg: e instanceof Error ? e.message : String(e) });
      summary.classList.add('e3d-empty');
    } finally {
      exporting = false;
      busy.textContent = '';
      ok.disabled = lastCount === 0;
    }
  };

  const dlg = h(
    'dialog',
    { class: 'export3d-dialog' },
    h('h3', {}, t('Als 3D-Modell (STEP / STL) exportieren')),
    formatGroup,
    scopeGroup,
    detailsGroup,
    summary,
    h(
      'div',
      { class: 'dialog-buttons' },
      h(
        'button',
        {
          class: 'btn',
          style: 'margin-right: auto',
          title: t('Alle Einstellungen auf die Standardwerte setzen und die gemerkten vergessen'),
          onclick: () => {
            resetExport3dOptions();
            st = {
              ...EXPORT3D_DEFAULTS,
              fallbackThickness: defaultTh,
              scope: assemblies.length ? 'assembly' : hasSel ? 'selection' : 'page',
              assemblyId: selectedAsms.length === 1 ? selectedAsms[0].id : assemblies.length === 1 ? assemblies[0].id : '',
            };
            update();
          },
        },
        t('Zurücksetzen'),
      ),
      busy,
      h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
      ok,
    ),
  ) as HTMLDialogElement;

  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  update();
  dlg.showModal();
}
