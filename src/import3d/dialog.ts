// Native DOM flat-part import dialog for STEP (.step/.stp) and single-part STL (.stl) files (Issue #449).
// Also exports headless importStepHeadless() for MCP import_file.
import type { Editor } from '../editor';
import { cutsThrough, PALETTE } from '../model';
import { h, setTrustedSvg } from '../dom';
import { locale, t, tn } from '../i18n';
import type { Mesh } from '../model3d/mesh';
import { runImportStep } from '../occt/client';
import { setView3dThickness } from '../view3d/panel';
import { analyzeStlMesh } from './stlAnalyze';
import { prepareFlatImport } from './layout';
import { cleanImport3dOptions, loadImport3dOptions, saveImport3dOptions } from './options';
import type { AnalyzedFlatPart, Import3dOptions, ImportedFlatModel, NonFlatReason, PartAdaptReport } from './types';

const fmt = (v: number, d = 1) => (Math.round(v * 10 ** d) / 10 ** d).toLocaleString(locale, { maximumFractionDigits: d });

function firstCutLayer(ed: Editor): number {
  if (ed.activeLayer !== null && cutsThrough(ed.layer(ed.activeLayer)) && ed.layer(ed.activeLayer).output) {
    return ed.activeLayer;
  }
  for (let i = 0; i < PALETTE.length; i++) {
    const L = ed.layer(i);
    if (cutsThrough(L) && L.output) return i;
  }
  return 0;
}

function formatNonFlatReasons(reasons: NonFlatReason[]): string {
  const parts: string[] = [];
  if (reasons.includes('steps_or_pockets')) parts.push(t('Stufen/Taschen'));
  if (reasons.includes('curved_or_sloped')) parts.push(t('Schrägen/Kurven'));
  return parts.length ? t('Nur Silhouette ({reasons})', { reasons: parts.join(', ') }) : t('Nur Silhouette');
}

function formatAdaptWarning(raw: string): string {
  if (raw === 'non-flat-unchanged') return t('Nicht flach: unverändert');
  if (raw === 'different-thickness-unchanged') return t('Andere Dicke: unverändert');
  if (raw === 'invalid-after-adjust') return t('Anpassung verworfen (Kontur-Konflikt)');
  if (raw.startsWith('oblique:')) return t('Schräge Verbindung mit „{name}“ unverändert', { name: raw.slice('oblique:'.length) });
  if (raw.startsWith('unmatched-neighbor:')) return t('Verbindung mit „{name}“ unverändert', { name: raw.slice('unmatched-neighbor:'.length) });
  if (raw.startsWith('unrecognized-joint:')) return t('Verbindung mit „{name}“ nicht erkannt (unverändert)', { name: raw.slice('unrecognized-joint:'.length) });
  return raw;
}

function formatImportNotes(model: ImportedFlatModel, placedCount: number, reports: Map<string, PartAdaptReport>): string[] {
  const notes: string[] = [];
  const silCount = model.parts.filter((p) => p.silhouetteOnly).length;
  if (silCount > 0) {
    notes.push(
      tn(
        '{n} Teil ist nicht flach (nur Außen-Silhouette übernommen).',
        '{n} Teile sind nicht flach (nur Außen-Silhouette übernommen).',
        silCount,
      ),
    );
  }
  let adjusted = 0;
  let warnParts = 0;
  for (const r of reports.values()) {
    adjusted += r.adjustedFeatures;
    if (r.warnings.length) warnParts++;
  }
  if (adjusted > 0) {
    notes.push(tn('{n} Verbindung an neue Dicke angepasst.', '{n} Verbindungen an neue Dicke angepasst.', adjusted));
  }
  if (warnParts > 0) {
    notes.push(
      tn(
        'Bei {n} Teil wurden nicht erkannte Verbindungen unverändert gelassen.',
        'Bei {n} Teilen wurden nicht erkannte Verbindungen unverändert gelassen.',
        warnParts,
      ),
    );
  }
  const skipped = model.notes.filter((n) => n.startsWith('skipped:')).length;
  if (skipped > 0 && placedCount > 0) {
    notes.push(tn('{n} leerer Körper wurde übersprungen.', '{n} leere Körper wurden übersprungen.', skipped));
  }
  return notes;
}

/** Headless STEP flat-part import for MCP `import_file` */
export async function importStepHeadless(
  ed: Editor,
  name: string,
  bytes: Uint8Array,
  rawOpts: Record<string, unknown> = {},
): Promise<{
  commonThickness: number | null;
  parts: { name: string; width: number; height: number; thickness: number; silhouetteOnly: boolean; adjustedFeatures: number; warnings: string[] }[];
  notes: string[];
}> {
  const stepText = new TextDecoder().decode(bytes);
  const model = await runImportStep(stepText, name);
  const opts = cleanImport3dOptions(rawOpts, model.commonThickness);
  if (typeof rawOpts.targetThickness === 'number' && model.commonThickness !== null) {
    opts.adaptThickness = true;
  }
  const prep = prepareFlatImport(model, opts);
  const layer = firstCutLayer(ed);
  const objs = prep.toObjs(layer);
  if (!objs.length) throw new Error(t('Keine verwertbaren Schnittkonturen in der STEP-Datei gefunden.'));

  const notes = formatImportNotes(model, objs.length, prep.reports);
  if (opts.applyView3dThickness) {
    const th = opts.adaptThickness ? opts.targetThickness : model.commonThickness;
    if (th && th >= 0.3 && th <= 50) setView3dThickness(th);
  }
  const hint = [
    tn('{name}: {n} Flachteil importiert.', '{name}: {n} Flachteile importiert.', objs.length, { name }),
    ...notes,
  ].join(' ');
  ed.placeNew(objs, hint);

  return {
    commonThickness: model.commonThickness,
    parts: prep.placed.map((p) => ({
      name: p.part.name,
      width: Math.round(p.width * 100) / 100,
      height: Math.round(p.height * 100) / 100,
      thickness: opts.adaptThickness && p.part.isFlat ? opts.targetThickness : p.part.thickness,
      silhouetteOnly: p.part.silhouetteOnly,
      adjustedFeatures: p.report.adjustedFeatures,
      warnings: [
        ...(p.part.silhouetteOnly ? [formatNonFlatReasons(p.part.nonFlatReasons)] : []),
        ...p.report.warnings.map(formatAdaptWarning),
      ],
    })),
    notes,
  };
}

/** Open the Flat-Parts Import Dialog for a STEP file (.step / .stp) */
export async function importStepDialog(ed: Editor, name: string, bytes: Uint8Array): Promise<void> {
  const stepText = new TextDecoder().decode(bytes);
  // Show lightweight progress modal while OCCT WASM loads & analyzes the STEP file
  const msg = h('p', {}, t('OpenCascade wird geladen …'));
  const loader = h('dialog', { class: 'offset-dialog' }, h('h3', {}, t('STEP-Datei wird eingelesen')), msg) as HTMLDialogElement;
  loader.addEventListener('cancel', (e) => e.preventDefault());
  document.body.append(loader);
  loader.showModal();
  try {
    const model = await runImportStep(stepText, name, (stage, current, total) => {
      if (stage === 'loading') msg.textContent = t('OpenCascade wird geladen …');
      else if (stage === 'parsing') msg.textContent = t('STEP-Struktur wird gelesen …');
      else msg.textContent = t('Analysiere Körper {i} von {n} …', { i: current, n: total });
    });
    loader.close();
    loader.remove();
    openFlatImportDialog(ed, model);
  } catch (e) {
    loader.close();
    loader.remove();
    throw e;
  }
}

/** Open the Flat-Parts Import Dialog for a single STL mesh */
export function importStlFlatDialog(ed: Editor, name: string, mesh: Mesh): void {
  const model = analyzeStlMesh(mesh, name);
  openFlatImportDialog(ed, model);
}

/** Interactive Flat-Parts Import Dialog with live 2D SVG preview, part list, warnings and Stage-3 thickness adaptation */
function openFlatImportDialog(ed: Editor, model: ImportedFlatModel) {
  let st: Import3dOptions = loadImport3dOptions(model.commonThickness);
  let targetLayer = firstCutLayer(ed);
  const selectedIds = new Set(model.parts.map((p) => p.id));
  const canAdapt = model.format === 'step' && model.commonThickness !== null && model.commonThicknessCount >= 2;

  const previewHost = h('div', { class: 'i3d-preview' });
  const previewCaption = h('div', { class: 'i3d-preview-cap' });
  const listHost = h('div', { class: 'i3d-list' });
  const summaryLine = h('div', { class: 'i3d-summary' });

  let n = 0;
  const row = (label: string, ctrl: HTMLElement, hint?: string) => [h('label', { for: ctrl.id, title: hint }, label), ctrl];

  const layoutSel = h(
    'select',
    {
      id: `i3d-${n++}`,
      onchange: () => {
        st.layout = layoutSel.value as Import3dOptions['layout'];
        update();
      },
    },
    h('option', { value: 'packed', selected: st.layout === 'packed' }, t('Kompakt nebeneinander')),
    h('option', { value: 'nest', selected: st.layout === 'nest' }, t('Verschachteln (Nesting)')),
  ) as HTMLSelectElement;

  const gapIn = h('input', {
    id: `i3d-${n++}`,
    type: 'number',
    min: '0',
    max: '100',
    step: '0.5',
    value: String(st.gap),
    onchange: () => {
      const v = Number(gapIn.value.replace(',', '.'));
      if (Number.isFinite(v)) st.gap = Math.min(100, Math.max(0, v));
      gapIn.value = String(st.gap);
      update();
    },
  }) as HTMLInputElement;

  const layerSel = h(
    'select',
    {
      id: `i3d-${n++}`,
      onchange: () => {
        targetLayer = Number(layerSel.value);
      },
    },
    ...PALETTE.map((_, i) => {
      const L = ed.layer(i);
      const label = `${String(i).padStart(2, '0')} · ${L.name}`;
      return h('option', { value: String(i), selected: i === targetLayer }, label);
    }),
  ) as HTMLSelectElement;

  const rotBox = h('input', {
    type: 'checkbox',
    checked: st.autoRotate,
    onchange: () => {
      st.autoRotate = rotBox.checked;
      update();
    },
  }) as HTMLInputElement;

  const thApplyBox = h('input', {
    type: 'checkbox',
    checked: st.applyView3dThickness,
    onchange: () => {
      st.applyView3dThickness = thApplyBox.checked;
    },
  }) as HTMLInputElement;
  const thApplyLabelText = h('span', {});

  // Stage 3: parametric thickness adaptation controls (shown when a common thickness exists across >= 2 flat STEP parts)
  const adaptBox = h('input', {
    type: 'checkbox',
    checked: st.adaptThickness,
    onchange: () => {
      st.adaptThickness = adaptBox.checked;
      update();
    },
  }) as HTMLInputElement;

  const targetThIn = h('input', {
    id: `i3d-${n++}`,
    type: 'number',
    min: '0.3',
    max: '50',
    step: '0.1',
    value: String(st.targetThickness),
    onchange: () => {
      const v = Number(targetThIn.value.replace(',', '.'));
      if (Number.isFinite(v)) st.targetThickness = Math.min(50, Math.max(0.3, v));
      targetThIn.value = String(st.targetThickness);
      update();
    },
  }) as HTMLInputElement;

  const clearIn = h('input', {
    id: `i3d-${n++}`,
    type: 'number',
    min: '-1',
    max: '5',
    step: '0.05',
    value: String(st.clearance),
    onchange: () => {
      const v = Number(clearIn.value.replace(',', '.'));
      if (Number.isFinite(v)) st.clearance = Math.min(5, Math.max(-1, v));
      clearIn.value = String(st.clearance);
      update();
    },
  }) as HTMLInputElement;

  const refSel = h(
    'select',
    {
      id: `i3d-${n++}`,
      onchange: () => {
        st.referenceMode = refSel.value as Import3dOptions['referenceMode'];
        update();
      },
    },
    h('option', { value: 'outer', selected: st.referenceMode === 'outer' }, t('Außenmaße erhalten (Wände wachsen nach innen)')),
    h('option', { value: 'center', selected: st.referenceMode === 'center' }, t('Mittelebene erhalten (symmetrisch)')),
  ) as HTMLSelectElement;

  const adaptFields = h(
    'div',
    { class: 'form' },
    ...row(t('Neue Materialdicke (mm)'), targetThIn),
    ...row(t('Spiel / Luft (mm)'), clearIn, t('Schlitze und Kerben werden um dieses Maß weiter geschnitten.')),
    ...row(t('Bezug'), refSel),
  );

  const thicknessGroup = h(
    'fieldset',
    { class: 'i3d-group' },
    h('legend', {}, t('Materialdicke')),
    h(
      'div',
      { class: 'i3d-th-info' },
      model.commonThickness !== null
        ? t('Erkannte gemeinsame Dicke: {th} mm ({n} von {all} Teilen)', {
            th: fmt(model.commonThickness, 2),
            n: model.commonThicknessCount,
            all: model.parts.length,
          })
        : t('Unterschiedliche oder nicht einheitliche Materialdicken erkannt.'),
    ),
    canAdapt
      ? h(
          'label',
          {
            class: 'i3d-check',
            title: t('Passt rechtwinklige Schlitze, Zapfenlöcher und Fingerzinken an eine neue Plattendicke an. Nicht erkannte Verbindungen bleiben unverändert.'),
          },
          adaptBox,
          ' ',
          t('Materialdicke anpassen (rechtwinklige Verbindungen)'),
        )
      : null,
    canAdapt ? adaptFields : null,
    model.commonThickness !== null
      ? h('label', { class: 'i3d-check' }, thApplyBox, ' ', thApplyLabelText)
      : null,
  );

  const layoutGroup = h(
    'fieldset',
    { class: 'i3d-group' },
    h('legend', {}, t('Anordnung & Layer')),
    h(
      'div',
      { class: 'form' },
      ...row(t('Anordnung'), layoutSel),
      ...row(t('Abstand (mm)'), gapIn),
      ...row(t('Schnitt-Layer'), layerSel),
    ),
    h('label', { class: 'i3d-check' }, rotBox, ' ', t('Auf kleinste Rechteckfläche drehen')),
  );

  const okBtn = h('button', { class: 'btn primary' }, t('Importieren')) as HTMLButtonElement;
  let lastPrep = prepareFlatImport(model, st, selectedIds);

  function renderPartList(reports: Map<string, PartAdaptReport>) {
    const toggleAllBtn = h(
      'button',
      {
        class: 'small',
        onclick: () => {
          const allOn = selectedIds.size === model.parts.length;
          selectedIds.clear();
          if (!allOn) model.parts.forEach((p) => selectedIds.add(p.id));
          update();
        },
      },
      selectedIds.size === model.parts.length ? t('Keine') : t('Alle'),
    );

    const rows = model.parts.map((part: AnalyzedFlatPart, idx: number) => {
      const rep = reports.get(part.id);
      const cb = h('input', {
        type: 'checkbox',
        checked: selectedIds.has(part.id),
        onchange: () => {
          if (cb.checked) selectedIds.add(part.id);
          else selectedIds.delete(part.id);
          update();
        },
      }) as HTMLInputElement;

      const badges: HTMLElement[] = [];
      if (part.silhouetteOnly) {
        badges.push(h('span', { class: 'i3d-badge warn' }, formatNonFlatReasons(part.nonFlatReasons)));
      }
      if (rep && rep.adjustedFeatures > 0) {
        badges.push(h('span', { class: 'i3d-badge ok' }, tn('{n} Verbindung angepasst', '{n} Verbindungen angepasst', rep.adjustedFeatures)));
      }
      if (rep) {
        for (const w of rep.warnings) {
          badges.push(h('span', { class: 'i3d-badge warn' }, formatAdaptWarning(w)));
        }
      }

      const effTh = st.adaptThickness && canAdapt && part.isFlat && Math.abs(part.thickness - (model.commonThickness ?? 0)) <= 0.15
        ? st.targetThickness
        : part.thickness;

      return h(
        'label',
        { class: 'i3d-row' },
        cb,
        h('span', { class: 'i3d-num' }, String(idx + 1)),
        h(
          'span',
          { class: 'i3d-row-main' },
          h('span', { class: 'i3d-name' }, part.name),
          h('span', { class: 'i3d-dims' }, `${fmt(part.width)} × ${fmt(part.height)} mm · ${t('Dicke')} ${fmt(effTh, 2)} mm`),
          badges.length ? h('span', { class: 'i3d-badges' }, ...badges) : null,
        ),
      );
    });

    listHost.replaceChildren(
      h('div', { class: 'i3d-list-head' }, h('span', {}, tn('{n} Teil erkannt', '{n} Teile erkannt', model.parts.length)), model.parts.length > 1 ? toggleAllBtn : null),
      h('div', { class: 'i3d-list-body' }, ...rows),
    );
  }

  function update() {
    if (canAdapt) adaptFields.style.display = st.adaptThickness ? '' : 'none';
    const effTh = st.adaptThickness && canAdapt ? st.targetThickness : model.commonThickness;
    if (effTh !== null) {
      thApplyLabelText.textContent = t('Dicke ({th} mm) als Vorgabe für 3D-Ansicht übernehmen', { th: fmt(effTh, 2) });
    }

    lastPrep = prepareFlatImport(model, st, selectedIds);
    setTrustedSvg(previewHost, lastPrep.previewSvg());
    previewCaption.textContent = lastPrep.placed.length
      ? t('Gesamtfläche: {w} × {h} mm', { w: fmt(lastPrep.totalWidth), h: fmt(lastPrep.totalHeight) })
      : t('Keine Teile ausgewählt');
    renderPartList(lastPrep.reports);

    const silCount = lastPrep.placed.filter((p) => p.part.silhouetteOnly).length;
    const partsTxt = tn('{n} Teil ausgewählt', '{n} Teile ausgewählt', lastPrep.placed.length);
    summaryLine.textContent = silCount > 0 ? `${partsTxt} · ${tn('{n} Teil nur Silhouette', '{n} Teile nur Silhouette', silCount)}` : partsTxt;
    okBtn.disabled = lastPrep.placed.length === 0;
  }

  okBtn.onclick = () => {
    if (!lastPrep.placed.length) return;
    saveImport3dOptions(st);
    const objs = lastPrep.toObjs(targetLayer);
    if (st.applyView3dThickness) {
      const th = st.adaptThickness && canAdapt ? st.targetThickness : model.commonThickness;
      if (th && th >= 0.3 && th <= 50) setView3dThickness(th);
    }
    const notes = formatImportNotes(model, objs.length, lastPrep.reports);
    const hint = [
      tn('{name}: {n} Flachteil importiert.', '{name}: {n} Flachteile importiert.', objs.length, { name: model.sourceName }),
      ...notes,
    ].join(' ');
    ed.placeNew(objs, hint);
    dlg.close();
  };

  const dlg = h(
    'dialog',
    { class: 'import3d-dialog' },
    h('h3', {}, t('Flachteile importieren — {name}', { name: model.sourceName })),
    h(
      'div',
      { class: 'i3d-body' },
      h('div', { class: 'i3d-left' }, previewHost, previewCaption),
      h('div', { class: 'i3d-right' }, listHost, thicknessGroup, layoutGroup),
    ),
    summaryLine,
    h(
      'div',
      { class: 'dialog-buttons' },
      h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
      okBtn,
    ),
  ) as HTMLDialogElement;

  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  update();
  dlg.showModal();
}
