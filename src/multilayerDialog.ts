import type { Editor } from './editor';
import { h } from './dom';
import { boundsOf } from './geom';
import { t } from './i18n';
import { objLabel } from './objectsPanel';
import { assemblyForObject, defaultPlate, eligiblePlates, hasClosedContour, makeAssembly, plateAnchor } from './multilayer';
import { DEFAULT_LOOK, layerLook } from './view3d/looks';
import { lookEditor } from './view3d/lookui';
import { library } from './materials';
import type { MultiLayerPlate, Obj } from './model';
import { cutsThrough } from './model';

const rootsById = (ed: Editor) => new Map(ed.doc.pages.flatMap((p) => p.objs).map((o) => [o.id, o]));

/** Assistent für eine frei gestaltete Baugruppe; die Auswahl bleibt unverändert. */
export function openMultiLayerDialog(ed: Editor) {
  const isCut = (layer: number) => cutsThrough(ed.layer(layer));
  const selAssemblies = new Set(ed.sel.map((o) => assemblyForObject(ed.doc, o.id)).filter((a): a is NonNullable<typeof a> => !!a));
  if (selAssemblies.size > 1) {
    ed.hint = t('Mehrlagenarbeit: geschlossene Formen oder Gruppen auswählen, die noch zu keiner Mehrlagenarbeit gehören.');
    ed.emit('tool');
    return;
  }
  const existing = selAssemblies.size === 1 ? [...selAssemblies][0] : undefined;
  const byId = rootsById(ed);
  const selected = existing ? existing.plates.map((p) => byId.get(p.object)).filter((o): o is Obj => !!o) : ed.sel;
  if (!selected.length || (!existing && (!selected.every((o) => hasClosedContour(o, isCut)) || selected.some((o) => assemblyForObject(ed.doc, o.id))))) {
    ed.hint = t('Mehrlagenarbeit: geschlossene Formen oder Gruppen auswählen, die noch zu keiner Mehrlagenarbeit gehören.');
    ed.emit('tool');
    return;
  }
  const makePlate = (o: Obj): MultiLayerPlate =>
    defaultPlate(o.id, objLabel(o), layerLook(ed.layer(o.layer), (id) => library.get(id)?.material, DEFAULT_LOOK), plateAnchor(o));
  let plates: MultiLayerPlate[] = existing
    ? existing.plates.filter((p) => byId.has(p.object)).map((p) => ({ ...p, look: { ...p.look } }))
    : selected.map(makePlate);
  let preferredAddId: number | undefined = existing
    ? ed.sel.find((o) => !assemblyForObject(ed.doc, o.id) && hasClosedContour(o, isCut))?.id
    : undefined;

  const formatOption = (o: Obj, pageName: string) => {
    const b = boundsOf([o]);
    const size = b ? ` (${Math.round(b.w)} × ${Math.round(b.h)} mm)` : '';
    const page = ed.doc.pages.length > 1 ? ` · ${pageName}` : '';
    return `${objLabel(o)} · ${ed.layer(o.layer).name}${size}${page}`;
  };

  const list = h('div', { class: 'multilayer-list' });
  const picker = h('select', { class: 'multilayer-picker', 'aria-label': t('Objekt oder Gruppe zum Hinzufügen auswählen') }) as HTMLSelectElement;
  const addBtn = h('button', { class: 'btn', type: 'button' }, `+ ${t('Platte hinzufügen')}`) as HTMLButtonElement;

  const redrawPicker = () => {
    const prev = preferredAddId ?? (picker.value ? Number(picker.value) : undefined);
    preferredAddId = undefined;
    const candidates = eligiblePlates(ed.doc, isCut, new Set(plates.map((p) => p.object)), existing?.id);
    if (!candidates.length) {
      picker.replaceChildren(h('option', { value: '', disabled: true, selected: true }, t('Keine weiteren geeigneten Objekte')));
      picker.disabled = true;
      addBtn.disabled = true;
      return;
    }
    picker.replaceChildren(...candidates.map(({ obj, pageName }) =>
      h('option', { value: String(obj.id) }, formatOption(obj, pageName)),
    ));
    if (prev !== undefined && candidates.some((c) => c.obj.id === prev)) picker.value = String(prev);
    picker.disabled = false;
    addBtn.disabled = false;
  };

  const redraw = () => {
    list.replaceChildren(...plates.map((p, i) => {
      const name = h('input', { type: 'text', value: p.name, class: 'multilayer-name', 'aria-label': t('Name der Platte') }) as HTMLInputElement;
      name.oninput = () => (p.name = name.value);
      const thickness = h('input', { type: 'number', min: '0.3', max: '50', step: '0.1', value: String(p.thickness), class: 'multilayer-thickness', 'aria-label': t('Materialdicke') }) as HTMLInputElement;
      thickness.oninput = () => (p.thickness = Math.max(0.3, Math.min(50, Number(thickness.value) || 3)));
      const up = h('button', { class: 'small', type: 'button', disabled: i === plates.length - 1, title: t('Eine Ebene höher') }, '↑') as HTMLButtonElement;
      up.onclick = () => { [plates[i], plates[i + 1]] = [plates[i + 1], plates[i]]; redraw(); };
      const down = h('button', { class: 'small', type: 'button', disabled: i === 0, title: t('Eine Ebene tiefer') }, '↓') as HTMLButtonElement;
      down.onclick = () => { [plates[i], plates[i - 1]] = [plates[i - 1], plates[i]]; redraw(); };
      const remove = h('button', { class: 'small', type: 'button', disabled: plates.length <= 1, title: t('Platte entfernen'), 'aria-label': t('Platte entfernen') }, '×') as HTMLButtonElement;
      remove.onclick = () => { plates.splice(i, 1); redraw(); };
      const look = lookEditor(() => p.look, (v) => { p.look = v ?? DEFAULT_LOOK; }, p.name);
      return h('div', { class: 'multilayer-row' }, h('span', { class: 'muted' }, String(i + 1)), name, h('label', {}, t('Dicke'), thickness, ' mm'), look, down, up, remove);
    }));
    redrawPicker();
  };

  addBtn.onclick = () => {
    const id = Number(picker.value);
    const obj = byId.get(id);
    if (!obj || plates.some((p) => p.object === id)) return;
    plates.push(makePlate(obj));
    redraw();
  };

  redraw();
  const ok = h('button', { class: 'btn primary', onclick: () => {
    if (!plates.length || plates.some((p) => !p.name.trim() || !(p.thickness >= 0.3 && p.thickness <= 50))) return;
    ed.snapshot(existing ? t('Mehrlagenarbeit bearbeiten') : t('Mehrlagenarbeit erstellen'));
    if (existing) existing.plates = plates;
    else (ed.doc.multiLayerAssemblies ??= []).push(makeAssembly(plates));
    ed.emit('doc');
    dlg.close();
  } }, existing ? t('Übernehmen') : t('Erstellen')) as HTMLButtonElement;
  const dlg = h('dialog', { class: 'offset-dialog multilayer-dialog' },
    h('h3', {}, existing ? t('Mehrlagenarbeit bearbeiten') : t('Mehrlagenarbeit erstellen')),
    h('p', { class: 'note' }, t('Die Liste läuft von unten nach oben. Die Formen bleiben editierbar; die 3D-Ansicht zeigt sie bündig gestapelt.')),
    list,
    h('div', { class: 'multilayer-add' }, picker, addBtn),
    h('div', { class: 'dialog-buttons' }, h('button', { class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')), ok),
  ) as HTMLDialogElement;
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}
