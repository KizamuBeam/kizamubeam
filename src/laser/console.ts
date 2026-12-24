// Console tab.
import { type Editor } from '../editor';
import { h } from '../dom';
import { isTauri, machine } from '../machine';
import { liveStatus } from '../gcode';
import { macroRow } from '../macroUi';
import { t } from '../i18n';
import { openDeviceDialog } from './deviceDialog';
import { device, deviceListeners, fw, notify } from './state';

// ---------- Konsole ----------

export function consoleTab(ed: Editor): HTMLElement {
  const root = h('div', { class: 'console-tab' });
  const log = h('div', { class: 'console-log' });
  const input = h('input', { type: 'text', placeholder: t('Befehl, z. B. $I oder G0 X10'), spellcheck: false }) as HTMLInputElement;
  const history: string[] = [];
  let hi = 0;
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && input.value.trim()) {
      const v = input.value.trim();
      history.push(v);
      hi = history.length;
      input.value = '';
      if (v === '?' && liveStatus(fw())) machine.realtime(0x3f);
      else machine.send(v);
    } else if (e.key === 'ArrowUp' && hi > 0) {
      e.preventDefault();
      input.value = history[--hi];
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      hi = Math.min(history.length, hi + 1);
      input.value = history[hi] ?? '';
    }
  });
  const quick = (label: string, cmd: string, title: string) => h('button', { class: 'btn', title, onclick: () => machine.send(cmd) }, label);
  const quickRow = h('div', { class: 'console-quick' });
  // Schnellknöpfe passend zur Firmware des gewählten Geräts
  const fillQuick = () => {
    quickRow.textContent = '';
    const f = fw();
    if (device.fw === 'marlin') quickRow.append(quick('M115', 'M115', t('Firmware-Version')), quick('M114', 'M114', t('Position')), quick('M503', 'M503', t('Einstellungen anzeigen')));
    else {
      if (f.unlock) quickRow.append(quick(f.unlock, f.unlock, t('Entsperren')));
      quickRow.append(quick(f.home, f.home, t('Referenzfahrt')));
      if (device.fw !== 'smoothie') quickRow.append(quick('$I', '$I', t('Version und Gerät')), quick('$$', '$$', t('Einstellungen anzeigen')));
    }
    quickRow.append(h('button', { class: 'btn', title: t('Konsole leeren'), onclick: () => (log.textContent = '') }, t('Leeren')));
  };
  fillQuick();
  deviceListeners.add(fillQuick);
  const macros = macroRow(() => device, (id) => openDeviceDialog(ed, device, undefined, 'macros', id), (m, e) => notify(m, e), true);
  deviceListeners.add(macros.refresh);
  root.append(log, h('div', { class: 'console-input' }, input), quickRow, macros.root);
  machine.on((e) => {
    if (e.type !== 'line') return;
    const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
    log.append(h('div', { class: `ln ${e.dir}` }, e.dir === 'out' ? `> ${e.line}` : e.line));
    while (log.childElementCount > 1000) log.firstChild!.remove();
    if (atEnd) log.scrollTop = log.scrollHeight;
  });
  if (!isTauri()) machine.log(t('Im Browser gibt es keine Maschinenanbindung. Vorschau und G-Code speichern funktionieren.'));
  return root;
}
