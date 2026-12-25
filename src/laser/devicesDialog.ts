// Device list dialog.
import { Device, fwLabel, newDevice, originLabel } from '../gcode';
import { type Editor } from '../editor';
import { confirmAsync } from '../confirmDialog';
import { h } from '../dom';
import { lbDeviceToPreset, readLightBurnDevices } from '../lbdev';
import { machine } from '../machine';
import { pickBinaryFile } from '../files';
import { presetList } from '../packs';
import { presetPicker } from '../packsDialog';
import { t, tn } from '../i18n';
import { openDeviceDialog } from './deviceDialog';
import { openNetDiscovery } from './netDiscoveryDialog';
import { candidateName, candidatePatch } from '../netDiscovery';
import { device, deviceChanged, deviceEditBlocked, selectDevice, store } from './state';

// ---------- Geräteliste ----------

/** Geräte verwalten: aus Vorlagen anlegen, bearbeiten, kopieren, löschen, auswählen */
export function openDevicesDialog(ed: Editor) {
  if (deviceEditBlocked()) return;
  const list = h('table', { class: 'devices' });
  const fill = () => {
    list.textContent = '';
    list.append(h('tr', {}, h('th', {}), h('th', {}, t('Name')), h('th', {}, t('Steuerung')), h('th', {}, t('Bereich (mm)')), h('th', {})));
    for (const d of store.devices) {
      const radio = h('input', {
        type: 'radio', name: 'cur-device', checked: d === device, title: t('Dieses Gerät verwenden'),
        disabled: machine.connected || machine.connecting,
        onchange: () => (selectDevice(ed, d.id), fill()),
      });
      const btn = (label: string, title: string, f: () => void, disabled = false) => h('button', { class: 'btn', title, disabled, onclick: f }, label);
      list.append(h('tr', { class: d === device ? 'active' : '' },
        h('td', {}, radio),
        h('td', {}, d.name),
        h('td', {}, fwLabel(d.fw)),
        h('td', {}, `${d.bedW} × ${d.bedH}`),
        h('td', {}, h('div', { class: 'actions' },
          btn(t('Bearbeiten'), t('Einstellungen dieses Geräts'), () => openDeviceDialog(ed, d, fill)),
          btn(t('Kopieren'), t('Als neues Gerät kopieren'), () => {
            if (deviceEditBlocked()) return;
            store.devices.push({ ...d, rotary: { ...d.rotary }, id: newDevice(d).id, name: t('{name} (Kopie)', { name: d.name }) });
            deviceChanged();
            fill();
          }),
          btn(t('Löschen'), store.devices.length < 2 ? t('Das letzte Gerät kann nicht gelöscht werden') : t('Gerät löschen'), async () => {
            if (deviceEditBlocked()) return;
            if (!await confirmAsync(t('Gerät „{name}“ löschen?', { name: d.name }))) return;
            // Während der Rückfrage kann sich etwas geändert haben (Verbindung, Liste)
            if (deviceEditBlocked() || !store.devices.includes(d)) return;
            store.devices = store.devices.filter((x) => x !== d);
            if (d === device) selectDevice(ed, store.devices[0].id);
            deviceChanged();
            fill();
          }, store.devices.length < 2 || (d === device && (machine.connected || machine.connecting))),
        )),
      ));
    }
  };
  const presets = presetList();
  const { select: presetSel, details: presetInfo } = presetPicker(presets);
  const add = () => {
    if (deviceEditBlocked()) return;
    const d = newDevice(presets[Number(presetSel.value)].preset);
    store.devices.push(d);
    deviceChanged();
    fill();
    openDeviceDialog(ed, d, fill);
  };
  const importLightBurn = async () => {
    if (deviceEditBlocked()) return;
    const file = await pickBinaryFile(t('LightBurn-Gerätedateien'), ['lbdev', 'lbzip']);
    if (!file) return;
    let lbs;
    try {
      lbs = readLightBurnDevices(file.name, file.bytes);
    } catch (e) {
      alert(t('{name} konnte nicht importiert werden: {message}', { name: file.name, message: (e as Error).message }));
      return;
    }
    const notes: string[] = [];
    let last: Device | null = null;
    for (const lb of lbs) {
      const { preset, notes: n } = lbDeviceToPreset(lb);
      last = newDevice(preset);
      store.devices.push(last);
      if (n.includes('driver')) notes.push(t('„{name}“: Die Steuerung „{driver}“ kennt KizamuBeam nicht, das Gerät wurde als GRBL angelegt.', { name: lb.name, driver: lb.driver }));
      if (n.includes('origin')) notes.push(t('„{name}“: Der Nullpunkt der Steuerung liegt {corner}, das wurde aus LightBurn übernommen. Bitte Fahrtrichtungen vor dem ersten Job prüfen.', { name: lb.name, corner: originLabel(preset.origin ?? 'bottom-left').toLowerCase() }));
      if (n.includes('scanOffset')) notes.push(t('„{name}“: Die Scan-Versatz-Tabelle aus LightBurn wurde übernommen ({n} Zeilen), ist aber ausgeschaltet. Bitte in den Geräteeinstellungen prüfen und einschalten.', { name: lb.name, n: preset.scanOffset?.rows.length ?? 0 }));
    }
    deviceChanged();
    fill();
    const msg = tn('{n} Gerät aus LightBurn importiert.', '{n} Geräte aus LightBurn importiert.', lbs.length, { n: lbs.length });
    alert([msg, ...notes, t('Bitte die Einstellungen vor dem ersten Job prüfen.')].join('\n\n'));
    if (lbs.length === 1 && last) openDeviceDialog(ed, last, fill);
  };
  const dlg = h('dialog', { class: 'devices-dialog' },
    h('h3', {}, t('Geräte')),
    list,
    h('div', { class: 'conn-row' }, h('label', {}, t('Neues Gerät aus Vorlage')), presetSel, h('button', { class: 'btn primary', onclick: add }, t('Hinzufügen'))),
    h('div', { class: 'conn-row' },
      h('label', {}, t('Im Netzwerk')),
      h('button', {
        class: 'btn', title: t('GRBL-, grblHAL-, FluidNC- und Ruida-Steuerungen im lokalen Netzwerk suchen und als Gerät anlegen'),
        onclick: () => openNetDiscovery({
          pickLabel: (_c, known) => (known ? t('Bearbeiten') : t('Als Gerät anlegen')),
          onPick: (c, known) => {
            if (known) return openDeviceDialog(ed, known, fill);
            if (deviceEditBlocked()) return;
            const d = newDevice({ ...candidatePatch(c), name: candidateName(c) });
            store.devices.push(d);
            deviceChanged();
            fill();
            openDeviceDialog(ed, d, fill);
          },
        }),
      }, t('Laser im Netzwerk suchen …')),
    ),
    h('div', { class: 'conn-row' },
      h('label', {}, t('Aus LightBurn')),
      h('button', { class: 'btn', title: t('Gerätedatei aus LightBurn (.lbdev oder .lbzip) importieren, wie sie Hersteller anbieten'), onclick: importLightBurn }, t('Gerätedatei importieren …')),
    ),
    presetInfo,
    h('div', { class: 'note' }, t('Die Maße der Vorlagen stammen aus den Herstellerangaben. Bitte vor dem ersten Job prüfen, am einfachsten mit „Von der Maschine lesen“ in den Geräteeinstellungen (FluidNC, GRBL, grblHAL).')),
    h('div', { class: 'dialog-buttons' }, h('button', { class: 'btn', onclick: () => dlg.close() }, t('Schließen'))),
  );
  fill();
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  dlg.showModal();
}
