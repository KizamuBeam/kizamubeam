// Color palette and status bar.
import { $, h, numInput } from '../dom';
import { Editor } from '../editor';
import { PALETTE, layerLabel, pageName } from '../model';
import { agentStatus } from '../agentui';
import { assignLayerAsk, needsChildLayersQuestion } from '../layerAssign';
import { dec, t, tn } from '../i18n';
import { displayUnit, fmtLen, setDisplayUnit, toUnit, unitLabel } from '../units';
import { openLayerDialog } from '../layerdialog';
import { remoteHostStatus } from '../remoteHost';
import { withShortcut } from '../commandKeys';

// ---------- Palette ----------

/** How long the layer bar waits for a second click before asking about groups on several layers */
const DOUBLE_CLICK_MS = 300;

export function buildPalette(ed: Editor) {
  const root = $('#palette');
  const btns: HTMLButtonElement[] = [];
  // Groups with objects on several layers need a question (#255). Wait for a possible second click first,
  // so a double click still only opens the layer settings.
  let pending = 0;
  PALETTE.forEach((c, i) => {
    const b = h('button', {
      class: i >= 30 ? 'tool' : '',
      style: `background:${c}`,
      title: i >= 30 ? t('Werkzeug-Layer {layer} (wird nicht gelasert). Doppelklick: Layer-Einstellungen', { layer: layerLabel(i) }) : t('Layer {layer}: Auswahl zuordnen. Doppelklick: Layer-Einstellungen', { layer: layerLabel(i) }),
      // The second click of a double-click does not assign again (no extra undo step)
      onclick: (e: MouseEvent) => {
        if (e.detail >= 2) return;
        clearTimeout(pending);
        if (needsChildLayersQuestion(ed, i)) pending = window.setTimeout(() => void assignLayerAsk(ed, i), DOUBLE_CLICK_MS);
        else ed.assignLayer(i);
      },
      ondblclick: () => (clearTimeout(pending), openLayerDialog(ed, i)),
    }, layerLabel(i));
    btns.push(b);
    root.append(b);
  });
  const refresh = () => btns.forEach((b, i) => b.classList.toggle('cur', i === ed.currentLayer));
  ed.on((w) => (w === 'sel' || w === 'tool') && refresh());
  refresh();
}

// ---------- Statusleiste ----------

export function buildStatus(ed: Editor) {
  const root = $('#status');
  const coords = h('span', { class: 'coords' });
  const selInfo = h('span', {});
  const hint = h('span', { class: 'hint' });
  const snap = h('input', { type: 'checkbox', onchange: (e: Event) => ed.setSnap({ grid: (e.target as HTMLInputElement).checked }) }) as HTMLInputElement;
  const snapObj = h('input', { type: 'checkbox', onchange: (e: Event) => ed.setSnap({ objects: (e.target as HTMLInputElement).checked }) }) as HTMLInputElement;
  const step = numInput('', (v) => v > 0 && ed.setSnap({ step: v }), t('Rasterweite (mm)'), undefined, { length: true });
  step.style.width = '40px';
  const stepText = () => dec(String(Math.round(toUnit(ed.gridStep) * 10000) / 10000));
  step.value = stepText();
  const stepUnit = h('span', {}, unitLabel());
  // Quick switch of the display unit (mm/inch); the same choice is in Settings → General
  const unitBtn = h('button', {
    class: 'unit-toggle', type: 'button',
    title: t('Angezeigte Einheit umschalten (mm/Zoll). Eingaben ohne Einheit gelten in der angezeigten Einheit; „mm“ oder „in“ dahinter geht immer.'),
    onclick: () => setDisplayUnit(displayUnit() === 'mm' ? 'in' : 'mm'),
  }) as HTMLButtonElement;
  const filled = h('input', { type: 'checkbox', checked: ed.filled, onchange: (e: Event) => ed.setFilled((e.target as HTMLInputElement).checked) }) as HTMLInputElement;
  const zoom = h('span', {});
  root.append(
    coords, selInfo, hint,
    h('label', { title: t('An Knoten, Mittelpunkten, Zentren, Schnittpunkten und Linien fangen (Ctrl beim Ziehen: umkehren, Alt: stärker und Ausrichtungshilfen)') }, snapObj, t('Fang')),
    h('label', { title: t('Am Raster fangen') }, snap, t('Raster'), step, stepUnit),
    h('label', { title: withShortcut(t('Füll-Layer gefüllt anzeigen'), 'wire') }, filled, t('Gefüllt')),
    zoom,
    unitBtn,
    agentStatus(ed),
    remoteHostStatus(ed),
  );
  const refresh = () => {
    const m = ed.toMachine(ed.cursor);
    const u = unitLabel();
    coords.textContent = `x ${fmtLen(m.x)}  y ${fmtLen(m.y)} ${u}`;
    const b = ed.selBounds();
    selInfo.textContent = b
      ? `${tn('{n} Objekt', '{n} Objekte', ed.sel.length)} · ${fmtLen(b.w)} × ${fmtLen(b.h)} ${u}`
      : tn('{n} Objekt', '{n} Objekte', ed.doc.objs.length);
    if (ed.doc.pages.length > 1) {
      const name = ed.doc.pages[ed.doc.page].name;
      const pg = t('Seite {n}/{total}', { n: ed.doc.page + 1, total: ed.doc.pages.length });
      selInfo.textContent = `${name === pageName(ed.doc.page) ? pg : `${pg} (${name})`} · ${selInfo.textContent}`;
    }
    hint.textContent = ed.hint;
    snap.checked = ed.snapGrid;
    if (document.activeElement !== step) step.value = stepText();
    stepUnit.textContent = u;
    unitBtn.textContent = u;
    snapObj.checked = ed.snapObjects;
    filled.checked = ed.filled;
    zoom.textContent = `${Math.round(ed.view.zoom * 100) / 100} px/mm`;
  };
  ed.on(refresh);
  refresh();
}
