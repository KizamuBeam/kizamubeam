// Command search (Help → Find command, Ctrl+Shift+P): finds every menu entry, toolbar action, toolbox tile (with
// plugins and templates) and setting by name, menu path or search words, in the interface language and German.
// It ignores the workspace on purpose: functions the workspace hides are found too, marked, and can be run once or
// shown for good. Hits show their shortcut and menu path, so the search also teaches where things are.
import { h, showDialog } from './dom';
import { t, tn } from './i18n';
import { commandKey } from './commandKeys';
import { fold } from './apps';
import { allActions, isButtonAction } from './toolbars';
import { toolboxEntries } from './appsPanel';
import { settingsSections, visible as settingVisible } from './settings/registry';
import { openSettings } from './settings/dialog';
import { confirmAsync } from './confirmDialog';
import { countHiddenUse, isVisible, recordName, activeWorkspace, setFunctionVisible, tagOf } from './workspaces';

export interface CommandEntry {
  /** Workspace key (workspaces/tags.ts); unset = never hidden */
  key?: string;
  /** Shortcut id (commandKeys.ts) */
  command?: string;
  label: string;
  /** Menu path, e.g. ['Werkzeuge', 'Pfad'] */
  path: string[];
  run: () => void;
  enabled?: () => boolean;
  /** Entry that only makes sense at times (e.g. „Leave isolation“) */
  available?: () => boolean;
}

const menuEntries: CommandEntry[] = [];

/** Menu entries register themselves when the menu is built */
export function registerCommand(e: CommandEntry) {
  menuEntries.push(e);
}

/** Every entry: the menu first, then toolbar actions and toolbox tiles the menu does not offer, then settings */
export function commandEntries(): CommandEntry[] {
  const out = menuEntries.filter((e) => !e.available || e.available());
  const commands = new Set(out.map((e) => e.command).filter(Boolean));
  const keys = new Set(out.map((e) => e.key).filter(Boolean));
  for (const a of allActions()) {
    if (!isButtonAction(a) || commands.has(a.id) || keys.has(a.id)) continue;
    out.push({ key: a.id, command: a.id, label: a.label, path: [a.cat], run: a.run, enabled: a.enabled });
    keys.add(a.id);
  }
  for (const tile of toolboxEntries()) {
    if (keys.has(tile.key)) continue;
    // Plugins the user installed are never hidden; the app's own tools and core generators follow the workspace
    out.push({ key: tile.fromPack && !tile.core ? undefined : tile.key, label: tile.name, path: [t('Werkzeugkasten')], run: () => void tile.run() });
    keys.add(tile.key);
  }
  for (const s of settingsSections())
    for (const f of s.fields) {
      if (!('label' in f) || !f.label || !settingVisible(f)) continue;
      out.push({ label: f.label, path: [t('Einstellungen'), s.title], run: () => void openSettings(s.id, 'id' in f ? f.id : undefined) });
    }
  return out;
}

/** Hits for a query: every word must occur in name, path or shortcut; hits in the name first */
export function searchCommands(list: CommandEntry[], query: string): CommandEntry[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored: [number, CommandEntry][] = [];
  for (const e of list) {
    const name = fold(e.label);
    const hay = `${name} ${fold(e.path.join(' '))} ${e.command ? fold(commandKey(e.command)) : ''}`;
    if (!words.every((w) => hay.includes(w))) continue;
    const score = name.startsWith(words[0]) ? 0 : words.every((w) => name.includes(w)) ? 1 : 2;
    scored.push([score, e]);
  }
  return scored.sort((a, b) => a[0] - b[0]).map(([, e]) => e);
}

const hiddenHere = (e: CommandEntry) => !!e.key && !isVisible(e.key);

/** Run an entry; a hidden one counts, and on the third use the search offers to show it for good */
async function runEntry(e: CommandEntry) {
  if (e.enabled && !e.enabled()) return;
  e.run();
  if (e.key && hiddenHere(e) && countHiddenUse(e.key)) {
    const ws = recordName(activeWorkspace());
    if (await confirmAsync(t('„{name}“ ist im Arbeitsbereich „{ws}“ ausgeblendet und wurde jetzt dreimal über die Suche benutzt. Dauerhaft einblenden?', { name: e.label, ws }), { ok: t('Einblenden') }))
      setFunctionVisible(e.key, true);
  }
}

const MAX_HITS = 60;

export function openCommandSearch() {
  if (document.querySelector('dialog.cmd-search')) return;
  const all = commandEntries();
  const input = h('input', { type: 'search', class: 'cmd-input', placeholder: t('Befehl, Werkzeug oder Einstellung suchen …'), 'aria-label': t('Befehl suchen') }) as HTMLInputElement;
  const list = h('div', { class: 'cmd-list', role: 'listbox' });
  const count = h('div', { class: 'cmd-count' });
  let hits: CommandEntry[] = [];
  let sel = 0;
  const dlg = h('dialog', { class: 'cmd-search' }, input, count, list,
    h('div', { class: 'cmd-foot' }, t('Enter: ausführen · ↑↓: wählen · Esc: schließen'))) as HTMLDialogElement;

  const row = (e: CommandEntry, i: number) => {
    const hidden = hiddenHere(e);
    const disabled = !!e.enabled && !e.enabled();
    const key = e.command ? commandKey(e.command) : '';
    const el = h('div', {
      class: `cmd-row${i === sel ? ' on' : ''}${disabled ? ' off' : ''}${hidden ? ' hidden-ws' : ''}`, role: 'option', 'aria-selected': String(i === sel),
      onclick: () => { dlg.close(); void runEntry(e); },
      onmousemove: () => { if (sel !== i) { sel = i; mark(); } },
    },
    h('span', { class: 'cmd-label' }, e.label),
    h('span', { class: 'cmd-path' }, e.path.join(' › ')),
    hidden ? h('span', { class: 'cmd-hidden', title: t('Im aktuellen Arbeitsbereich ausgeblendet') }, t('ausgeblendet')) : null,
    hidden && e.key && tagOf(e.key)
      ? h('button', {
          type: 'button', class: 'btn small cmd-show', title: t('Im aktuellen Arbeitsbereich dauerhaft einblenden'),
          onclick: (ev: Event) => { ev.stopPropagation(); setFunctionVisible(e.key!, true); render(); },
        }, t('Einblenden'))
      : null,
    key ? h('kbd', {}, key) : null);
    return el;
  };
  const mark = () => {
    [...list.children].forEach((el, i) => {
      el.classList.toggle('on', i === sel);
      el.setAttribute('aria-selected', String(i === sel));
    });
    (list.children[sel] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' });
  };
  const render = () => {
    const q = input.value.trim();
    hits = q ? searchCommands(all, q) : [];
    sel = Math.min(sel, Math.max(0, hits.length - 1));
    count.textContent = !q ? t('Tippe, um alle Befehle, Werkzeuge und Einstellungen zu durchsuchen – auch ausgeblendete.')
      : hits.length ? tn('{n} Treffer|eins', '{n} Treffer', hits.length) : t('Nichts gefunden.');
    list.replaceChildren(...hits.slice(0, MAX_HITS).map(row));
  };
  input.addEventListener('input', () => ((sel = 0), render()));
  input.addEventListener('keydown', (e) => {
    const n = Math.min(hits.length, MAX_HITS);
    if (e.key === 'ArrowDown' && n) { e.preventDefault(); sel = (sel + 1) % n; mark(); }
    else if (e.key === 'ArrowUp' && n) { e.preventDefault(); sel = (sel - 1 + n) % n; mark(); }
    else if (e.key === 'Escape') { e.preventDefault(); dlg.close(); }
    else if (e.key === 'Enter' && hits[sel]) { e.preventDefault(); const hit = hits[sel]; dlg.close(); void runEntry(hit); }
  });
  render();
  showDialog(dlg);
  input.focus();
}
