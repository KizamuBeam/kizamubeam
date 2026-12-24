// Layer panel (Cuts / Layers).
import { $, h, numInput, speedInput } from '../dom';
import { Editor } from '../editor';
import { Layer, PALETTE, cleanEffect, layerLabel } from '../model';
import { displaySpeedUnit, onDisplaySpeedUnit, speedToDisplay } from '../units';
import { getFillPattern } from '../plugins/fills';
import { openLayerDefaultsDialog } from '../layerDefaultsDialog';
import { openLayerDialog } from '../layerdialog';
import { t, tn } from '../i18n';
import { fmtNum, openAdjustDialog } from './imageDialogs';
import { imageLayerFields } from '../imageLayerFields';

// ---------- Layer-Panel ----------

export function buildLayers(ed: Editor) {
  const root = $('#layers');
  const render = () => {
    const used = ed.layerOrder();
    if (ed.activeLayer === null || !used.includes(ed.activeLayer)) ed.activeLayer = used[0] ?? null;
    root.replaceChildren();
    // Zahnrad für die Layer-Vorgaben (#265): rechts in der Knopfleiste, im leeren Projekt allein darin
    const gear = () => h('button', { type: 'button', class: 'layer-gear', title: t('Layer-Vorgaben …'), 'aria-label': t('Layer-Vorgaben …'), icon: 'gear', onclick: () => openLayerDefaultsDialog(ed) });
    if (!used.length) {
      root.append(h('div', { class: 'empty' }, t('Noch keine Objekte. Zeichne links eine Form oder einen Text, oder importiere ein Bild (Ctrl+I). Die Farbe unten bestimmt den Layer.')));
      root.append(h('div', { class: 'layer-tools' }, gear()));
      return;
    }
    const table = h(
      'table',
      { class: 'layers' },
      h('tr', {}, ...[t('Nr.'), t('Layer'), t('Modus'), t('Speed'), t('Leist.'), t('Air'), t('Aus'), t('Zeig.')].map((s) => h('th', {}, s))),
    );
    // One row per layer: images on it use the same settings as its shapes
    for (const i of used) {
      const L = ed.layer(i);
      const parts = ed.layerParts(i);
      {
        const imgTag = h('span', { class: 'mode-img', title: t('Auf diesem Layer liegen Bilder; sie nutzen dieselben Einstellungen') }, parts.vec ? t('+ Bild') : t('Bild'));
        const mode = h('span', { class: 'mode-cell' },
          parts.vec || !parts.img
            ? h('select', { onchange: (e: Event) => ed.updateLayer(i, { mode: (e.target as HTMLSelectElement).value as Layer['mode'] }) },
                h('option', { value: 'line', selected: L.mode === 'line' }, t('Linie')),
                h('option', { value: 'fill', selected: L.mode === 'fill' }, t('Füllen')),
              )
            : null,
          parts.img ? imgTag : null,
        );
        const out = h('input', { type: 'checkbox', checked: L.output, onchange: (e: Event) => ed.updateLayer(i, { output: (e.target as HTMLInputElement).checked }) });
        const show = h('input', { type: 'checkbox', checked: L.show, onchange: (e: Event) => ed.updateLayer(i, { show: (e.target as HTMLInputElement).checked }) });
        const air = h('input', { type: 'checkbox', checked: L.air, title: t('Air Assist'), onchange: (e: Event) => ed.updateLayer(i, { air: (e.target as HTMLInputElement).checked }) });
        const row = h(
          'tr',
          { class: ed.activeLayer === i ? 'active' : '', title: t('Doppelklick: Layer-Einstellungen') },
          h('td', {}, h('span', { class: 'swatch', style: `background:${PALETTE[i]}` }, layerLabel(i))),
          h('td', {}, L.name),
          h('td', {}, mode),
          h('td', {}, `${speedToDisplay(L.speed)} ${displaySpeedUnit()}`),
          h('td', {}, `${L.power}%`),
          h('td', {}, air),
          h('td', {}, out),
          h('td', {}, show),
        );
        row.addEventListener('click', (e) => {
          if ((e.target as HTMLElement).closest('select,input')) return;
          ed.activeLayer = i;
          ed.currentLayer = i;
          render();
          ed.emit('tool');
        });
        // Wie in LightBurn: Doppelklick öffnet die Einstellungen
        row.addEventListener('dblclick', (e) => {
          if ((e.target as HTMLElement).closest('select,input')) return;
          openLayerDialog(ed, i);
        });
        table.append(row);
      }
    }
    root.append(table);
    const a = ed.activeLayer!;
    root.append(
      h(
        'div',
        { class: 'layer-tools' },
        h('button', { title: t('Nach oben (früher ausgeben)'), onclick: () => ed.moveLayer(a, -1) }, '▲'),
        h('button', { title: t('Nach unten (später ausgeben)'), onclick: () => ed.moveLayer(a, 1) }, '▼'),
        h('button', { onclick: () => ed.selectLayer(a) }, t('Formen auswählen')),
        h('button', { title: t('Alle Einstellungen dieses Layers (Doppelklick auf den Layer)'), onclick: () => openLayerDialog(ed, a) }, t('Einstellungen …')),
        gear(),
      ),
    );
    const L = ed.layer(a);
    const ap = ed.layerParts(a);
    const name = h('input', { type: 'text', value: L.name, onchange: (e: Event) => ed.updateLayer(a, { name: (e.target as HTMLInputElement).value }) });
    const head = [h('label', {}, h('span', { class: 'swatch', style: `background:${PALETTE[a]}` }, layerLabel(a)), ' ', t('Name')), name];
    const num = (key: 'speed' | 'power' | 'minPower' | 'passes' | 'interval', min: number, max: number, int = false) => {
      if (key === 'speed') return speedInput('', () => ed.layer(a).speed, (v) => ed.updateLayer(a, { speed: v }), t('Geschwindigkeit'));
      const el = numInput('', (v) => {
        const c = Math.max(min, Math.min(max, int ? Math.round(v) : v));
        ed.updateLayer(a, { [key]: c } as Partial<Layer>);
      });
      el.value = String(L[key]);
      return el;
    };
    root.append(
      h(
        'div',
        { class: 'form' },
        ...head,
        h('label', {}, `${t('Geschwindigkeit')} (${displaySpeedUnit()})`), num('speed', 1, 100000),
        h('label', {}, t('Max. Leistung (%)')), num('power', 0, 100),
        h('label', {}, t('Min. Leistung (%)')), num('minPower', 0, 100),
        h('label', {}, t('Durchgänge')), num('passes', 1, 100, true),
        ...(L.mode === 'fill' && ap.vec ? [h('label', {}, t('Zeilenabstand (mm)')), num('interval', 0.01, 5)] : []),
        h('span', { class: 'checks' },
          h('label', { class: 'check', title: t('Luftunterstützung während dieses Layers (M8/M7, aus mit M9)') },
            h('input', { type: 'checkbox', checked: L.air, onchange: (e: Event) => ed.updateLayer(a, { air: (e.target as HTMLInputElement).checked }) }), t('Air Assist')),
        ),
        // Images use the layer's settings; below only what is specific to images (interval comes from Fill when shown above)
        ...(ap.img
          ? [h('div', { class: 'form-title' }, t('Bilder')), ...imageLayerFields(ed, a, false, undefined, L.mode === 'fill' && ap.vec ? null : { get: () => ed.layer(a), set: (p) => ed.updateLayer(a, p) })]
          : []),
      ),
    );
    if (ap.img) root.append(h('div', { class: 'layer-tools' }, h('button', { onclick: () => openAdjustDialog(ed, a) }, t('Bild anpassen …'))));
    if (ap.vec) root.append(h('div', { class: 'note' }, layerSummary(L)));
  };
  onDisplaySpeedUnit(() => schedule());
  ed.on((w) => (w === 'doc' || w === 'sel') && schedule());
  let pending = false;
  // Während eines Ziehvorgangs nicht bei jeder Bewegung neu aufbauen
  const schedule = () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      if (!isEditingIn(root)) render();
    });
  };
  root.addEventListener('focusout', () => setTimeout(schedule, 0));
  render();
}

/**
 * True while the user is typing or choosing in a field inside `root`, so a
 * rebuild would throw away the unfinished input. Buttons and checkboxes apply
 * their change immediately and must not hold back the refresh.
 */
function isEditingIn(root: HTMLElement): boolean {
  const el = document.activeElement;
  if (!el || !root.contains(el)) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return !['checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'range', 'file'].includes(el.type);
  return (el as HTMLElement).isContentEditable;
}

/** Kurzfassung der weiteren Einstellungen aus dem Layer-Dialog */
function layerSummary(L: Layer): string {
  const parts: string[] = [];
  if (L.kerf) parts.push(t('Kerf {kerf} mm', { kerf: fmtNum(L.kerf) }));
  if (L.mode === 'line' && L.tabs.enabled) parts.push(L.tabs.useCount ? tn('{n} Steg je Form', '{n} Stege je Form', L.tabs.count) : t('Stege alle {spacing} mm', { spacing: fmtNum(L.tabs.spacing) }));
  if (L.mode === 'fill' && L.fillStyle === 'offset') parts.push(t('Kontur folgend'));
  else if (L.mode === 'fill' && L.fillStyle === 'effect') {
    const ef = cleanEffect(L.effect);
    parts.push(t('Effekt: {name}', { name: getFillPattern(ef.pattern)?.name ?? ef.pattern }));
  }
  else if (L.mode === 'fill') {
    if (L.angle) parts.push(t('Winkel {angle}°', { angle: fmtNum(L.angle) }));
    if (L.crossHatch) parts.push(t('Kreuzschraffur'));
    if (!L.bidirectional) parts.push(t('nur eine Richtung'));
  }
  if (L.mode === 'line') {
    if (L.perf?.enabled) parts.push(t('Perforation'));
    if (L.lead?.leadIn || L.lead?.leadOut) parts.push(t('Anschnitt'));
    if (L.lead?.overcut) parts.push(t('Überschnitt {mm} mm', { mm: fmtNum(L.lead.overcut) }));
    if (L.ramp?.enabled) parts.push(t('Leistungsrampe'));
  }
  if (L.zOffset || L.zStep) parts.push(t('Z-Versatz'));
  const subs = L.sub?.filter((s) => s.output).length ?? 0;
  if (subs) parts.push(t('Sub-Layer: {n}', { n: subs }));
  return parts.length ? t('Außerdem: {list}.', { list: parts.join(', ') }) : t('Kerf, Haltestege, Scanwinkel und mehr: Doppelklick auf den Layer.');
}
