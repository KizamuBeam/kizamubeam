// Path dialogs: Boolean options, close with tolerance, distance relation, corners, offset.
import { BoolBase } from '../ops';
import { type CornerMode } from '../corners';
import { Editor } from '../editor';
import { RelMode } from '../relations';
import { dec, t, tn } from '../i18n';
import { evalExpr, h, numInput } from '../dom';

// ---------- Boolesche Optionen ----------

export const BOOL_BASE_HINT: Record<BoolBase, string> = {
  selection: t('weitere Formen von der zuerst gewählten abziehen'),
  back: t('vordere Formen von der hintersten abziehen'),
  front: t('hintere Formen von der vordersten abziehen'),
};

export function openBooleanDialog(ed: Editor) {
  let base = ed.boolBase;
  let keep = ed.boolKeep;
  const radio = (value: BoolBase, label: string) =>
    h('label', {}, h('input', { type: 'radio', name: 'bool-base', value, checked: value === base, onchange: () => (base = value) }), label);
  const dlg = h(
    'dialog',
    { class: 'offset-dialog bool-dialog' },
    h('h3', {}, t('Boolesche Optionen')),
    h(
      'div',
      { class: 'form' },
      h('label', {}, t('Basis')),
      h('div', { class: 'radios column' },
        radio('selection', t('Zuerst gewählte Form')),
        radio('back', t('Hinterste Form (vordere werden abgezogen)')),
        radio('front', t('Vorderste Form (hintere werden abgezogen)')),
      ),
      h('label', { for: 'bool-keep' }, t('Originale behalten')),
      h('input', { type: 'checkbox', id: 'bool-keep', checked: keep, onchange: (e: Event) => (keep = (e.target as HTMLInputElement).checked) }),
    ),
    h('div', { class: 'note' }, t('Die Basis bestimmt beim Abziehen, wovon abgezogen wird, und bei allen Operationen die Ebene des Ergebnisses. Vorn ist, was in der Stapelreihenfolge oben liegt (zuletzt gezeichnet).')),
    h(
      'div',
      { class: 'dialog-buttons' },
      h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          ed.setBoolOptions({ base, keep });
          dlg.close();
        },
      }, t('Übernehmen')),
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  (dlg as HTMLDialogElement).showModal();
}

// ---------- Pfade mit Toleranz schließen ----------

let closeState = { tol: 1, mode: 'line' as 'line' | 'move' };

export function openCloseDialog(ed: Editor) {
  if (!ed.sel.length) return;
  const st = { ...closeState };
  const info = h('div', { class: 'note' });
  const update = () => {
    const r = ed.closeStats(st.tol);
    info.textContent = t('Offene Formen: {open} · werden geschlossen: {closed} · bleiben offen: {rest}', { open: r.open, closed: r.closed, rest: r.open - r.closed });
  };
  const val = h('input', { type: 'text', id: 'close-tol', value: dec(String(st.tol)), style: 'width: 64px' }) as HTMLInputElement;
  const slider = h('input', { type: 'range', min: '0', max: '1', step: '0.001', id: 'close-slider', style: 'flex: 1; min-width: 0' }) as HTMLInputElement;
  // logarithmisch von 0,01 bis 20 mm
  const toSlider = (v: number) => String(Math.log(v / 0.01) / Math.log(2000));
  const fromSlider = (x: number) => Math.round(0.01 * Math.pow(2000, x) * 1000) / 1000;
  slider.value = toSlider(st.tol);
  slider.oninput = () => {
    st.tol = fromSlider(Number(slider.value));
    val.value = dec(String(st.tol));
    update();
  };
  val.onchange = () => {
    const v = evalExpr(val.value);
    if (v && v > 0) {
      st.tol = v;
      slider.value = toSlider(v);
    }
    val.value = dec(String(st.tol));
    update();
  };
  const radio = (value: 'line' | 'move', label: string) =>
    h('label', {}, h('input', { type: 'radio', name: 'close-mode', value, checked: st.mode === value, onchange: () => (st.mode = value) }), label);
  const dlg = h(
    'dialog',
    { class: 'offset-dialog close-dialog' },
    h('h3', {}, t('Pfade mit Toleranz schließen')),
    h(
      'div',
      { class: 'form' },
      h('label', { for: 'close-tol' }, t('Höchstabstand (mm)')), h('div', { class: 'radios' }, slider, val),
      h('label', {}, t('Schließen durch')),
      h('div', { class: 'radios column' }, radio('line', t('Gerade einfügen')), radio('move', t('Enden zusammenziehen'))),
    ),
    info,
    h(
      'div',
      { class: 'dialog-buttons' },
      h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          closeState = st;
          dlg.close();
          ed.closeSel(st.tol, st.mode);
        },
      }, t('Übernehmen')),
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  dlg.showModal();
  update();
}

// ---------- Beziehung „Abstand“ ----------

export const REL_ICONS: Record<RelMode, string> = {
  concentric: 'relconc', equal: 'relequal', parallel: 'relpar', perpendicular: 'relperp',
  horizontal: 'relhor', vertical: 'relvert', tangent: 'reltan', distance: 'reldist',
};

/** Abstand für die Beziehung erfragen; null = abgebrochen */
export function askDistance(current: number): Promise<number | null> {
  return new Promise((resolve) => {
    let result: number | null = null;
    const val = h('input', { type: 'text', id: 'rel-dist', value: dec(String(Math.round(current * 1000) / 1000)), style: 'width: 96px' }) as HTMLInputElement;
    const ok = () => {
      const v = evalExpr(val.value);
      if (v === null || !(v >= 0)) {
        val.focus();
        return;
      }
      result = v;
      dlg.close();
    };
    val.onkeydown = (e) => {
      if (e.key === 'Enter') ok();
    };
    const dlg = h(
      'dialog',
      { class: 'offset-dialog' },
      h('h3', {}, t('Abstand')),
      h('div', { class: 'form' }, h('label', { for: 'rel-dist' }, t('Abstand (mm)')), val),
      h('div', { class: 'note' }, t('Aktuell: {v} mm. Das zweite Objekt wird verschoben.', { v: dec(current.toFixed(3)) })),
      h('div', { class: 'dialog-buttons' },
        h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
        h('button', { class: 'btn primary', onclick: ok }, t('Übernehmen'))),
    );
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(result);
    });
    dlg.addEventListener('keydown', (e) => e.stopPropagation());
    document.body.append(dlg);
    dlg.showModal();
    val.select();
    setTimeout(() => val.select(), 0);
  });
}

// ---------- Ecken runden oder fasen ----------

let cornerState = { mode: 'round' as CornerMode, r: 3 };

export function openCornerDialog(ed: Editor) {
  if (!ed.sel.length) return;
  const st = { ...cornerState };
  const n = ed.cornerCount();
  const info = h('div', { class: 'note' });
  info.textContent = n
    ? ed.tool === 'node'
      ? tn('{n} ausgewählte Ecke wird bearbeitet.', '{n} ausgewählte Ecken werden bearbeitet.', n)
      : tn('{n} Ecke in der Auswahl wird bearbeitet.', '{n} Ecken in der Auswahl werden bearbeitet.', n)
    : ed.tool === 'node'
      ? t('Erst Eckknoten auswählen (Klick, Shift+Klick oder Rahmen).')
      : t('Keine Ecken in der Auswahl: Pfade oder Formen mit Ecken auswählen.');
  const rLabel = h('label', { for: 'corner-r' });
  const setLabel = () => (rLabel.textContent = st.mode === 'chamfer' ? t('Abstand von der Ecke (mm)') : t('Radius (mm)'));
  setLabel();
  const val = h('input', { type: 'text', id: 'corner-r', value: dec(String(st.r)), style: 'width: 64px' }) as HTMLInputElement;
  val.onchange = () => {
    const v = evalExpr(val.value);
    if (v && v > 0) st.r = v;
    val.value = dec(String(st.r));
  };
  const radio = (value: CornerMode, label: string) =>
    h('label', {}, h('input', { type: 'radio', name: 'corner-mode', value, checked: st.mode === value, onchange: () => ((st.mode = value), setLabel()) }), label);
  const dlg = h(
    'dialog',
    { class: 'offset-dialog corner-dialog' },
    h('h3', {}, t('Ecken runden oder fasen')),
    h(
      'div',
      { class: 'form' },
      h('label', {}, t('Ecke')),
      h('div', { class: 'radios column' }, radio('round', t('Runden')), radio('inverse', t('Innen runden (Bogen um die Ecke)')), radio('chamfer', t('Fasen'))),
      rLabel, h('div', { class: 'radios' }, val),
    ),
    info,
    h(
      'div',
      { class: 'dialog-buttons' },
      h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
      h('button', {
        class: 'btn primary',
        disabled: !n,
        onclick: () => {
          val.onchange!(new Event('change'));
          cornerState = st;
          dlg.close();
          ed.cornerSel(st.mode, st.r);
        },
      }, t('Übernehmen')),
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  dlg.showModal();
  val.select();
}

// ---------- Offset-Dialog ----------

let offsetState = { distance: 2, direction: 'outward' as 'outward' | 'inward' | 'both', join: 'round' as 'round' | 'miter' | 'square', keep: true };

export function openOffsetDialog(ed: Editor) {
  if (!ed.sel.length) return;
  const st = { ...offsetState };
  const preview = () => ed.previewOffset({ distance: st.distance, direction: st.direction, join: st.join });
  const dist = numInput('', (v) => {
    if (v > 0) st.distance = v;
    preview();
  }, t('Abstand in mm'));
  dist.id = 'offset-distance';
  dist.value = String(st.distance);
  const radio = <T extends string>(name: string, value: T, label: string, cur: T, set: (v: T) => void) =>
    h('label', {}, h('input', { type: 'radio', name, value, checked: value === cur, onchange: () => (set(value), preview()) }), label);
  const join = h('select', { id: 'offset-join', onchange: (e: Event) => ((st.join = (e.target as HTMLSelectElement).value as typeof st.join), preview()) },
    h('option', { value: 'round', selected: st.join === 'round' }, t('Rund')),
    h('option', { value: 'miter', selected: st.join === 'miter' }, t('Spitz')),
    h('option', { value: 'square', selected: st.join === 'square' }, t('Abgeschrägt')),
  ) as HTMLSelectElement;
  const keep = h('input', { type: 'checkbox', id: 'offset-keep', checked: st.keep, onchange: (e: Event) => (st.keep = (e.target as HTMLInputElement).checked) }) as HTMLInputElement;
  const dlg = h(
    'dialog',
    { class: 'offset-dialog' },
    h('h3', {}, t('Offset')),
    h(
      'div',
      { class: 'form' },
      h('label', { for: 'offset-distance' }, t('Abstand (mm)')), dist,
      h('label', {}, t('Richtung')),
      h('div', { class: 'radios' },
        radio('dir', 'outward', t('Außen'), st.direction, (v) => (st.direction = v)),
        radio('dir', 'inward', t('Innen'), st.direction, (v) => (st.direction = v)),
        radio('dir', 'both', t('Beides'), st.direction, (v) => (st.direction = v)),
      ),
      h('label', { for: 'offset-join' }, t('Ecken')), join,
      h('label', { for: 'offset-keep' }, t('Original behalten')), keep,
    ),
    h('div', { class: 'note' }, t('Orange gestrichelt: Vorschau. Offene Linien bekommen eine geschlossene Kontur im Abstand.')),
    h(
      'div',
      { class: 'dialog-buttons' },
      h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
      h('button', {
        class: 'btn primary',
        onclick: async () => {
          const v = evalExpr(dist.value);
          if (v && v > 0) st.distance = v;
          offsetState = st;
          dlg.close();
          await ed.offsetSel({ distance: st.distance, direction: st.direction, join: st.join }, st.keep);
        },
      }, t('Übernehmen')),
    ),
  );
  dlg.addEventListener('close', () => {
    ed.previewOffset(null);
    dlg.remove();
  });
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  dlg.showModal();
  preview();
}
