// Workspace dialogs: switcher in the menu bar, Window → Workspace → Manage, save as, reset, and the first-start
// question „What would you like to laser?“ (asked once, before the laser setup assistant).
import type { Editor } from '../editor';
import { h, showDialog } from '../dom';
import { t } from '../i18n';
import { confirmAsync } from '../confirmDialog';
import { openText, saveText } from '../files';
import { commandEntries } from '../commandSearch';
import { packWorkspaces } from '../packs';
import { addSettingsFields } from '../settings/registry';
import { BUILTINS, WORKSPACE_EXT, exportWorkspace, isBuiltin, isVisibleIn, parseWorkspaceFile, simpleDialogsIn, type BuiltinId, type WsRecord } from './model';
import {
  WORKSPACE_ASKED_KEY, activeWorkspace, builtinDescription, builtinName, deleteWorkspace, duplicateWorkspace, importWorkspace, isNewUser, onWorkspaceChange,
  rebaseWorkspace, recordName, renameWorkspace, resetWorkspace, saveWorkspaceAs, setFunctionVisible, setSimpleDialogs, storeWorkspace, switchWorkspace,
  tagOf, workspaceById, workspaceForExport, workspaces,
} from './index';

const BUILTIN_ICON: Record<BuiltinId, string> = { beginner: 'learn', deco: 'decor', tech: 'gear', all: 'workspace' };

// ---------- Small text prompt ----------

function askName(title: string, initial: string, ok: string): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    const input = h('input', { type: 'text', value: initial, maxlength: 60, 'aria-label': t('Name') }) as HTMLInputElement;
    const dlg = h('dialog', { class: 'ws-ask' },
      h('h3', {}, title),
      h('div', { class: 'form' }, h('label', {}, t('Name')), input),
      h('div', { class: 'dialog-buttons' },
        h('span', { style: 'flex:1' }),
        h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, t('Abbrechen')),
        h('button', { type: 'button', class: 'btn primary', onclick: () => { result = input.value.trim() || null; dlg.close(); } }, ok)),
    ) as HTMLDialogElement;
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); result = input.value.trim() || null; dlg.close(); } });
    showDialog(dlg, () => resolve(result));
    input.select();
  });
}

export async function saveWorkspaceAsAsk(): Promise<void> {
  const name = await askName(t('Als neuen Arbeitsbereich speichern'), t('Mein Arbeitsbereich'), t('Speichern'));
  if (name) saveWorkspaceAs(name);
}

export async function resetWorkspaceAsk(id = activeWorkspace().id): Promise<void> {
  const rec = workspaceById(id);
  if (!rec) return;
  const msg = isBuiltin(rec.id)
    ? t('Arbeitsbereich „{name}“ zurücksetzen? Eingeblendete und ausgeblendete Funktionen, Fenster, Leisten und Werkzeugkasten kommen in den Ausgangszustand.', { name: recordName(rec) })
    : t('Arbeitsbereich „{name}“ auf den zuletzt gespeicherten Stand zurücksetzen?', { name: recordName(rec) });
  if (await confirmAsync(msg, { ok: t('Zurücksetzen') })) resetWorkspace(rec.id);
}

// ---------- Switcher in the menu bar ----------

export function mountWorkspaceSwitcher() {
  const bar = document.getElementById('menubar');
  if (!bar) return;
  const label = h('span', { class: 'ws-name' });
  const btn = h('button', { type: 'button', class: 'ws-btn', 'aria-haspopup': 'menu', title: t('Arbeitsbereich wechseln') }, h('span', { class: 'ws-icon', icon: 'workspace', 'aria-hidden': 'true' }), label, h('span', { class: 'submenu-arrow' }, '▾'));
  const list = h('div', { class: 'menu-items ws-items', role: 'menu' });
  const box = h('div', { class: 'menu ws-switch' }, btn, list);
  const close = () => box.classList.remove('open');
  const entry = (text: string, run: () => void, checked?: boolean) =>
    h('button', { type: 'button', role: 'menuitem', onclick: () => { close(); run(); } }, h('span', { class: 'check-mark' }, checked ? '✓' : ''), h('span', {}, text));
  const fill = () => {
    const cur = activeWorkspace();
    label.textContent = recordName(cur);
    list.replaceChildren(
      ...workspaces().map((r) => entry(recordName(r), () => switchWorkspace(r.id), r === cur)),
      h('hr'),
      entry(t('Als neuen Arbeitsbereich speichern …'), () => void saveWorkspaceAsAsk()),
      entry(t('„{name}“ zurücksetzen', { name: recordName(cur) }), () => void resetWorkspaceAsk()),
      entry(t('Arbeitsbereiche verwalten …'), () => openWorkspaceDialog()),
    );
    list.classList.add('with-checks');
  };
  btn.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    if (box.classList.toggle('open')) fill();
  });
  document.addEventListener('mousedown', (e) => { if (!box.contains(e.target as Node)) close(); });
  onWorkspaceChange(fill);
  fill();
  bar.append(box);
}

// ---------- Manage ----------

export function openWorkspaceDialog(startId = activeWorkspace().id) {
  if (document.querySelector('dialog.ws-dialog')) return;
  let selId = startId;
  const side = h('div', { class: 'ws-side' });
  const main = h('div', { class: 'ws-main' });
  const dlg = h('dialog', { class: 'ws-dialog' },
    h('h3', {}, t('Arbeitsbereiche')),
    h('p', { class: 'note' }, t('Ein Arbeitsbereich legt fest, welche Funktionen Menüs, Leisten und Werkzeugkasten zeigen, und merkt sich Fenster, Leisten und Werkzeugkasten. Ausgeblendetes bleibt über Hilfe → Befehl suchen (Ctrl+Shift+P) erreichbar; selbst installierte Plugins sind immer zu sehen.')),
    h('div', { class: 'ws-cols' }, side, main),
    h('div', { class: 'dialog-buttons' }, h('span', { style: 'flex:1' }), h('button', { type: 'button', class: 'btn primary', onclick: () => dlg.close() }, t('Schließen'))),
  ) as HTMLDialogElement;

  // Functions that a workspace can show or hide, grouped by their first menu (or toolbar category)
  const functions = (() => {
    const seen = new Set<string>();
    const out: { key: string; label: string; path: string[] }[] = [];
    for (const e of commandEntries()) {
      if (!e.key || seen.has(e.key) || !tagOf(e.key)) continue;
      seen.add(e.key);
      out.push({ key: e.key, label: e.label, path: e.path });
    }
    return out;
  })();
  let query = '';

  const renderSide = () => {
    const cur = activeWorkspace();
    const item = (r: WsRecord) =>
      h('button', { type: 'button', class: `ws-item${r.id === selId ? ' on' : ''}`, onclick: () => ((selId = r.id), render()) },
        h('span', { class: 'ws-item-name' }, recordName(r)),
        r === cur ? h('span', { class: 'ws-cur' }, t('aktiv')) : null);
    const packs = packWorkspaces();
    side.replaceChildren(
      h('div', { class: 'ws-group' }, t('Mitgeliefert')), ...workspaces().filter((r) => isBuiltin(r.id)).map(item),
      h('div', { class: 'ws-group' }, t('Eigene')), ...workspaces().filter((r) => !isBuiltin(r.id)).map(item),
      h('button', { type: 'button', class: 'btn small', onclick: () => void importFromFile() }, t('Aus Datei importieren …')),
      ...(packs.length
        ? [h('div', { class: 'ws-group' }, t('Aus Erweiterungen')), ...packs.map((p) =>
            h('button', { type: 'button', class: 'ws-item ws-pack', title: p.ws.description ?? '', onclick: () => { const r = importWorkspace(p.ws); selId = r.id; render(); } },
              h('span', { class: 'ws-item-name' }, p.ws.name), h('span', { class: 'ws-cur' }, t('übernehmen'))))]
        : []),
    );
  };

  const importFromFile = async () => {
    const res = await openText(t('KizamuBeam-Arbeitsbereich'), [WORKSPACE_EXT, 'json']);
    if (!res) return;
    const f = parseWorkspaceFile(res[1]);
    if (!f) {
      side.append(h('p', { class: 'error' }, t('„{file}“ ist kein KizamuBeam-Arbeitsbereich.', { file: res[0] })));
      return;
    }
    selId = importWorkspace(f).id;
    render();
  };

  const renderMain = () => {
    const rec = workspaceById(selId) ?? activeWorkspace();
    selId = rec.id;
    const custom = !isBuiltin(rec.id);
    const isCur = rec === activeWorkspace();
    const nameIn = h('input', { type: 'text', value: recordName(rec), maxlength: 60, 'aria-label': t('Name'),
      onchange: (e: Event) => { if (!renameWorkspace(rec.id, (e.target as HTMLInputElement).value)) (e.target as HTMLInputElement).value = recordName(rec); renderSide(); } }) as HTMLInputElement;
    const baseSel = h('select', { 'aria-label': t('Grundlage'), onchange: (e: Event) => { rebaseWorkspace(rec.id, (e.target as HTMLSelectElement).value as BuiltinId); render(); } },
      ...BUILTINS.map((b) => h('option', { value: b, selected: rec.base === b }, builtinName(b))));
    const simple = h('label', { class: 'check', title: t('Seltene Optionen in großen Dialogen (z. B. Layer-Einstellungen) unter „Erweitert“ zuklappen') },
      h('input', { type: 'checkbox', checked: simpleDialogsIn(rec), onchange: (e: Event) => setSimpleDialogs((e.target as HTMLInputElement).checked, rec) }), t('Einfache Dialoge'));
    const search = h('input', { type: 'search', class: 'ws-filter', placeholder: t('Funktionen filtern …'), value: query, 'aria-label': t('Funktionen filtern'),
      oninput: (e: Event) => { query = (e.target as HTMLInputElement).value; renderFunctions(); } }) as HTMLInputElement;
    const fnBox = h('div', { class: 'ws-functions' });
    const count = h('span', { class: 'note' });
    const renderFunctions = () => {
      const q = query.trim().toLowerCase();
      const groups = new Map<string, HTMLElement[]>();
      let shown = 0;
      for (const f of functions) {
        const on = isVisibleIn(rec, f.key, tagOf(f.key));
        if (on) shown++;
        if (q && !`${f.label} ${f.path.join(' ')}`.toLowerCase().includes(q)) continue;
        const el = h('label', { class: 'check', title: f.path.join(' › ') },
          h('input', { type: 'checkbox', checked: on, onchange: (e: Event) => { setFunctionVisible(f.key, (e.target as HTMLInputElement).checked, rec); renderFunctions(); } }), f.label);
        const g = f.path[0] ?? '';
        groups.set(g, [...(groups.get(g) ?? []), el]);
      }
      count.textContent = t('{n} von {total} Funktionen sichtbar', { n: shown, total: functions.length });
      fnBox.replaceChildren(...[...groups].map(([g, els]) => h('div', { class: 'ws-fgroup' }, h('div', { class: 'ws-group' }, g), ...els)));
    };
    renderFunctions();
    main.replaceChildren(
      h('div', { class: 'ws-props' },
        h('label', {}, t('Name')), custom ? nameIn : h('strong', {}, recordName(rec)),
        h('label', {}, t('Grundlage')), custom ? baseSel : h('span', { class: 'note' }, builtinDescription(rec.id as BuiltinId)),
        h('span', {}), simple,
      ),
      h('div', { class: 'ws-fhead' }, h('strong', {}, t('Sichtbare Funktionen')), count, search),
      fnBox,
      h('div', { class: 'ws-actions' },
        isCur ? h('span', { class: 'note' }, t('Dieser Arbeitsbereich ist aktiv.'))
          : h('button', { type: 'button', class: 'btn primary', onclick: () => { switchWorkspace(rec.id); render(); } }, t('Verwenden')),
        h('button', { type: 'button', class: 'btn', onclick: async () => { const n = await askName(t('Arbeitsbereich duplizieren'), t('{name} (Kopie)', { name: recordName(rec) }), t('Duplizieren')); if (n) { const r = duplicateWorkspace(rec.id, n); if (r) selId = r.id; render(); } } }, t('Duplizieren …')),
        custom ? h('button', { type: 'button', class: 'btn', title: t('Aktuellen Stand als Ausgangszustand für „Zurücksetzen“ merken'), onclick: () => { storeWorkspace(rec.id); render(); } }, t('Stand speichern')) : null,
        h('button', { type: 'button', class: 'btn', onclick: async () => { await resetWorkspaceAsk(rec.id); render(); } }, t('Zurücksetzen')),
        h('button', { type: 'button', class: 'btn', onclick: () => { const r = workspaceForExport(rec.id); if (r) void saveText(`${recordName(r)}.${WORKSPACE_EXT}`, t('KizamuBeam-Arbeitsbereich'), WORKSPACE_EXT, 'application/json', exportWorkspace(r, recordName(r))); } }, t('Exportieren …')),
        custom ? h('button', { type: 'button', class: 'btn danger', onclick: async () => { if (await confirmAsync(t('Arbeitsbereich „{name}“ löschen?', { name: recordName(rec) }), { ok: t('Löschen') })) { deleteWorkspace(rec.id); selId = activeWorkspace().id; render(); } } }, t('Löschen')) : null,
      ),
    );
  };

  const render = () => { renderSide(); renderMain(); };
  render();
  const off = onWorkspaceChange(renderSide);
  showDialog(dlg, off);
}

// ---------- First start ----------

/** First start on this computer: ask which workspace to use, then continue (laser setup assistant) */
export function maybeAskWorkspace(ed: Editor, then: () => void) {
  let asked = true;
  try {
    asked = !!localStorage.getItem(WORKSPACE_ASKED_KEY);
    localStorage.setItem(WORKSPACE_ASKED_KEY, '1');
  } catch {
    asked = true;
  }
  if (asked || !('__TAURI_INTERNALS__' in window)) return then();
  if (!isNewUser()) {
    // Existing users keep everything (workspace „Everything“); one hint that workspaces exist
    ed.hint = t('Neu: Arbeitsbereiche. Oben rechts in der Menüleiste lässt sich die Oberfläche z. B. auf „Einstieg“ oder „Deko“ verkleinern.');
    ed.emit('tool');
    return then();
  }
  openFirstStart(then);
}

export function openFirstStart(then: () => void = () => {}) {
  let choice: BuiltinId = 'beginner';
  let confirmed = false; // closing with Esc or × keeps the current workspace
  const card = (id: BuiltinId, title: string, examples: string) =>
    h('button', { type: 'button', class: `ws-card${id === choice ? ' on' : ''}`, 'data-ws': id, onclick: (e: Event) => { choice = id; dlg.querySelectorAll('.ws-card').forEach((c) => c.classList.toggle('on', c === e.currentTarget)); } },
      h('span', { class: 'ws-card-icon', icon: BUILTIN_ICON[id], 'aria-hidden': 'true' }),
      h('strong', {}, title),
      h('span', { class: 'ws-card-desc' }, builtinDescription(id)),
      h('span', { class: 'ws-card-ex' }, examples));
  const dlg = h('dialog', { class: 'ws-first' },
    h('h3', {}, t('Willkommen! Was möchtest du lasern?')),
    h('p', { class: 'note' }, t('KizamuBeam zeigt dann nur, was du dafür brauchst. Alles andere bleibt über die Befehlssuche (Ctrl+Shift+P) erreichbar, und oben rechts lässt sich der Arbeitsbereich jederzeit wechseln.')),
    h('div', { class: 'ws-cards' },
      card('beginner', t('Ich fange gerade an'), t('Namensschild · Foto auf Holz · erster Schnitt')),
      card('deco', t('Deko und Geschenke'), t('Schilder · Fotos · Ornamente · Muster')),
      card('tech', t('Technik und Konstruktion'), t('Boxen · Zahnräder · Gehäuse · Steckmodelle')),
      card('all', t('Alles zeigen'), t('Die volle Oberfläche, wie du sie vielleicht schon kennst'))),
    h('div', { class: 'dialog-buttons' }, h('span', { style: 'flex:1' }),
      h('button', { type: 'button', class: 'btn primary', onclick: () => { confirmed = true; dlg.close(); } }, t('Los geht’s'))),
  ) as HTMLDialogElement;
  showDialog(dlg, () => { if (confirmed) switchWorkspace(choice); then(); });
}

// ---------- Settings → Appearance ----------

export function registerWorkspaceSettings() {
  addSettingsFields('appearance', [
    {
      kind: 'select', id: 'appearance.workspace', group: t('Arbeitsbereich'), label: t('Arbeitsbereich'),
      keywords: t('Einstieg Anfänger Deko Technik Alles Oberfläche einfach Workspace'),
      hint: t('Welche Funktionen Menüs, Leisten und Werkzeugkasten zeigen. Fenster → Arbeitsbereich → Arbeitsbereich wechseln … stellt einzelne Funktionen ein.'),
      options: () => workspaces().map((r): [string, string] => [r.id, recordName(r)]),
      get: () => activeWorkspace().id,
      set: (v) => void switchWorkspace(v),
    },
    {
      kind: 'toggle', id: 'appearance.simpleDialogs', group: t('Arbeitsbereich'), label: t('Einfache Dialoge'),
      keywords: t('Erweitert zuklappen Layer Anfänger'),
      hint: t('Seltene Optionen in großen Dialogen (z. B. Layer-Einstellungen) unter „Erweitert“ zuklappen. Gilt für den aktuellen Arbeitsbereich.'),
      get: () => simpleDialogsIn(activeWorkspace()),
      set: (v) => setSimpleDialogs(v),
    },
  ]);
}
