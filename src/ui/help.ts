// About dialog and keyboard help.
import logoDark from '../assets/brand/logo-stacked-dark.png';
import logoLight from '../assets/brand/logo-stacked.png';
import { version as APP_VERSION } from '../../package.json';
import { bindingLabel, bindings } from '../commandKeys';
import { h } from '../dom';
import { loadRightPan } from '../editor/pointer';
import { nightlyBuild, nightlyWarning } from '../updateDialog';
import { t } from '../i18n';
import { shortcutCommands } from './commands';
import { isDark } from './theme';

export function showAbout() {
  const dlg = h(
    'dialog',
    { class: 'about' },
    h('img', { src: isDark() ? logoDark : logoLight, alt: 'KizamuBeam' }),
    h('p', {}, t('Version {version}', { version: APP_VERSION })),
    nightlyBuild ? h('p', { class: 'note' }, nightlyWarning()) : null,
    h('p', {}, t('„Kizamu“ (刻む) ist japanisch und heißt einritzen, gravieren, fein schneiden.')),
    h('p', {}, t('© 2026 Hanjo Winter · github.com/negurvulkan')),
    h('p', { class: 'note' }, t('Entwickelt mit Unterstützung von Claude Code.')),
    h('p', { class: 'note' }, t('Freie Software unter der GNU General Public License, Version 3 oder neuer.')),
    h('p', {}, h('button', { class: 'btn', onclick: () => dlg.close() }, t('Schließen'))),
  );
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

/** Keys and mouse actions with a fixed meaning (shortcut overview and Settings → Mouse and keyboard) */
export function fixedKeyRows(): [string, string][] {
  return [
    ['Esc', t('Auswahlwerkzeug / Auswahl aufheben')],
    [t('Entf'), t('Löschen')],
    [t('Klick auf Auswahl'), t('Zwischen Skalieren und Drehen wechseln')],
    [t('Shift / Ctrl beim Ziehen'), t('Proportional bzw. frei / von der Mitte')],
    [t('Pfeiltasten'), t('1 mm verschieben (Shift 10 mm, Alt 0,1 mm)')],
    [loadRightPan() ? t('Leertaste + Ziehen, Mitteltaste, rechte Maustaste') : t('Leertaste + Ziehen, Mitteltaste'), t('Ansicht verschieben')],
    [t('Mausrad'), t('Zoomen')],
    [t('Knoten: D I L C E S'), t('Löschen, Einfügen, Gerade, Kurve, Ecke, Glatt')],
    [t('Ctrl beim Ziehen'), t('Fangen vorübergehend umkehren (aus, wenn eingeschaltet)')],
    [t('Alt beim Ziehen'), t('Stärker fangen und Ausrichtungshilfen an anderen Objekten')],
    [t('Aus dem Lineal ziehen'), t('Hilfslinie auf eigener Ebene, wird nie gelasert (verschieben durch Ziehen, zurück ins Lineal: löschen)')],
    [t('Palette'), t('Farbe anklicken = Auswahl diesem Layer zuordnen')],
  ];
}

/** Shortcut overview (F1): every command with a shortcut, then the fixed keys */
function helpRows(): [string, string][] {
  const commands = shortcutCommands.filter((c) => bindings(c.id).length).map((c): [string, string] => [
    bindings(c.id).map(bindingLabel).join(' / '),
    // Import also explains drag and paste
    c.id === 'import' ? t('Importieren (Bilder, SVG, DXF, PDF, AI, 3D-Modelle); Dateien auch auf die Arbeitsfläche ziehen oder mit Ctrl+V einfügen') : c.label.split(': ')[0],
  ]);
  return [...commands, ...fixedKeyRows()];
}

export function showHelp() {
  const rows = helpRows();
  const dlg = h(
    'dialog',
    {},
    h('h3', {}, t('Tastenkürzel')),
    h('table', {}, ...rows.map(([k, d]) => h('tr', {}, h('td', {}, h('kbd', {}, k)), h('td', {}, d)))),
    h('p', {}, h('button', { class: 'btn', onclick: () => dlg.close() }, t('Schließen'))),
  );
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
