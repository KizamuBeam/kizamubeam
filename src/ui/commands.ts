// Commands shared by menu, bars and shortcuts: shape builder, language, variable text, shortcut list.
import { $ } from '../dom';
import { version as APP_VERSION } from '../../package.json';
import { Action } from '../toolbars';
import { Editor } from '../editor';
import { LangPref, setLangPref, t, tn } from '../i18n';
import { confirmAsync } from '../confirmDialog';
import { flushAutosave } from '../autosaveStore';
import { nightlyBuild } from '../updateDialog';

export async function beginShapeBuilder(ed: Editor): Promise<void> {
  if (ed.tool === 'builder' && ed.builderSession) return;
  if (!ed.sel.length) return;
  if (!await confirmAsync(t('Formerstellung als lokalen Test starten? Die erste Bearbeitung erstellt unabhängige Pfade und setzt die erhaltenen Originale auf „Nicht lasern“. Parametrische Originale bleiben editierbar; Ergebnisse aktualisieren sich nicht automatisch. Offene Linien und Lückenerkennung sind noch nicht unterstützt.'))) return;
  await ed.startShapeBuilder();
}

// ---------- Sprache ----------

/** Sprachwahl speichern; die Oberfläche wird dafür neu aufgebaut (Neuladen), die Zeichnung bleibt. */
export async function changeLanguage(ed: Editor, p: LangPref): Promise<void> {
  if (!setLangPref(p)) return;
  if (await confirmAsync(t('Für den Sprachwechsel wird die Oberfläche neu geladen. Die Zeichnung bleibt erhalten, der Rückgängig-Verlauf nicht. Jetzt neu laden?'))) {
    ed.saveNow();
    await flushAutosave();
    location.reload();
  } else ed.hint = t('Die neue Sprache gilt ab dem nächsten Start.');
  ed.emit('tool');
}

/** Feste Texte aus index.html */
export function translateStatic() {
  document.title = nightlyBuild ? `KizamuBeam ${APP_VERSION}` : 'KizamuBeam';
  ($('#texteditor textarea') as HTMLTextAreaElement).placeholder = t('Text eingeben …');
  $('#texteditor .hint').textContent = t('Enter: neue Zeile · Ctrl+Enter oder Esc: fertig');
}


/** Commands that can get a shortcut, in toolbar order (Settings → Mouse and keyboard) */
export let shortcutCommands: KeyCommand[] = [];
/** Filled by buildBars once the bars know their actions */
export const setShortcutCommands = (list: KeyCommand[]) => {
  shortcutCommands = list;
};
export type KeyCommand = Pick<Action, 'id' | 'cat' | 'label' | 'run' | 'enabled'>;
export const OUTSIDE_DIALOGS = new Set(['new', 'open', 'save', 'saveas']);
/** Commands offered by the main menu (filled by buildMenu) */
export const menuCommands = new Set<string>();

export function bakeVarText(ed: Editor) {
  const n = ed.bakeVarText();
  ed.hint = n
    ? tn('{n} Objekt festgeschrieben: der aktuelle Inhalt ist jetzt fester Text.', '{n} Objekte festgeschrieben: der aktuelle Inhalt ist jetzt fester Text.', n)
    : t('Keine Objekte mit variablem Text ausgewählt.');
  ed.emit('tool');
}
