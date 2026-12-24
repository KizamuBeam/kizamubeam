// Current workspace at run time: which functions menus, bars and the toolbox show, switching (each workspace keeps
// its own window layout, toolbars and toolbox state), changes on top of the base, and the stored data
// („kizamubeam.workspaces“). The dialogs are in workspaces/ui.ts; the model and file format in workspaces/model.ts.
import { GENERATORS } from '../generators/index';
import { reloadLayout } from '../dock';
import { reloadToolbars, refreshBars } from '../toolbars';
import { setToolbarItemFilter } from '../toolbars/filter';
import { t } from '../i18n';
import { HIDDEN_WINDOWS, tagOf as tagWith, type Tag } from './tags';
import {
  addCustom, addFromFile, currentRecord, findRecord, isBuiltin, isVisibleIn, parseStore, rebase, removeCustom, renameCustom, resetRecord, saveRecord,
  setVisible, simpleDialogsIn, type BuiltinId, type WorkspaceFile, type WsRecord, type WsStore,
} from './model';

export const WORKSPACES_KEY = 'kizamubeam.workspaces';
/** First-start question asked (this computer only) */
export const WORKSPACE_ASKED_KEY = 'kizamubeam.workspaceAsked';
/** The storage keys a workspace carries with it */
const STATE_KEYS = { layout: 'kizamubeam.layout', toolbars: 'kizamubeam.toolbars', apps: 'kizamubeam.apps' } as const;

const getItem = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const setItem = (k: string, v: string | undefined) => {
  try {
    if (v === undefined) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* storage not available */
  }
};

const generatorGroup = (id: string) => GENERATORS.find((g) => g.id === id)?.tile?.group;
/** Tag of a function (null = never filtered) */
export const tagOf = (key: string): Tag | null => tagWith(key, generatorGroup);

/** Read before the window stores its first layout: nothing stored yet means a first start on this computer */
const newUser = getItem(WORKSPACES_KEY) === null && ['kizamubeam.layout', 'kizamubeam.toolbars', 'kizamubeam.devices', 'kizamubeam.apps'].every((k) => getItem(k) === null);
export const isNewUser = () => newUser;

let store: WsStore = parseStore(getItem(WORKSPACES_KEY), 'all');
const listeners = new Set<() => void>();

export const builtinName = (id: BuiltinId): string =>
  ({ beginner: t('Einstieg|Arbeitsbereich'), deco: t('Deko|Arbeitsbereich'), tech: t('Technik|Arbeitsbereich'), all: t('Alles|Arbeitsbereich') })[id];
export const builtinDescription = (id: BuiltinId): string =>
  ({
    beginner: t('Nur die Grundwerkzeuge: zeichnen, Text, Bilder, Layer und der Weg zum ersten Auftrag.'),
    deco: t('Bilder, Effekte, Muster und Schrift für Schilder, Geschenke und Deko.'),
    tech: t('Konstruieren, Verbindungen, Boxen, Mechanik, 3D-Ansicht und Prüfen.'),
    all: t('Alle Funktionen wie bisher.'),
  })[id];
export const recordName = (r: WsRecord) => r.name ?? (isBuiltin(r.id) ? builtinName(r.id) : r.id);

export const workspaces = (): readonly WsRecord[] => store.list;
export const activeWorkspace = (): WsRecord => currentRecord(store);
export const workspaceById = (id: string) => findRecord(store, id);
export const simpleDialogs = () => simpleDialogsIn(activeWorkspace());

/** Is a function visible in the current workspace? Unknown keys are always visible. */
export const isVisible = (key: string) => isVisibleIn(activeWorkspace(), key, tagOf(key));
export function onWorkspaceChange(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

function persist() {
  setItem(WORKSPACES_KEY, JSON.stringify(store));
}

function changed() {
  persist();
  setToolbarItemFilter(activeWorkspace().base === 'all' && !activeWorkspace().cur.hide.length ? null : isVisible);
  refreshBars();
  for (const f of listeners) f();
}

/** Remember what the current workspace looks like right now (window layout, bars, toolbox) */
function capture(rec: WsRecord) {
  for (const k of ['layout', 'toolbars', 'apps'] as const) {
    const v = getItem(STATE_KEYS[k]);
    if (v === null) delete rec.cur[k];
    else rec.cur[k] = v;
  }
}

/** Put a workspace's layout, bars and toolbox into their storage keys and rebuild them */
function restore(rec: WsRecord) {
  for (const k of ['layout', 'toolbars', 'apps'] as const) setItem(STATE_KEYS[k], rec.cur[k]);
  reloadLayout(HIDDEN_WINDOWS[rec.base] ?? []);
  reloadToolbars();
}

/** Start-up: apply the filter of the stored workspace (layout and bars are already in their keys) */
export function initWorkspaces() {
  store = parseStore(getItem(WORKSPACES_KEY), store.current);
  setToolbarItemFilter(activeWorkspace().base === 'all' && !activeWorkspace().cur.hide.length ? null : isVisible);
}

export function switchWorkspace(id: string): boolean {
  const next = findRecord(store, id);
  if (!next) return false;
  const cur = activeWorkspace();
  if (next !== cur) {
    capture(cur);
    store.current = next.id;
    restore(next);
  }
  changed();
  return true;
}

/** Show or hide one function in the current workspace */
export function setFunctionVisible(key: string, on: boolean, rec: WsRecord = activeWorkspace()) {
  if (setVisible(rec, key, tagOf(key), on)) changed();
}

export function setSimpleDialogs(on: boolean, rec: WsRecord = activeWorkspace()) {
  rec.cur.simple = on;
  changed();
}

/** Back to the saved state; for the current workspace also its layout, bars and toolbox */
export function resetWorkspace(id: string = store.current) {
  const rec = findRecord(store, id);
  if (!rec) return;
  resetRecord(rec);
  if (rec === activeWorkspace()) restore(rec);
  changed();
}

/** Save the current workspace (with its layout, bars and toolbox) under a new name and switch to it */
export function saveWorkspaceAs(name: string): WsRecord | null {
  const cur = activeWorkspace();
  capture(cur);
  const rec = addCustom(store, name, cur);
  if (!rec) return null;
  store.current = rec.id;
  changed();
  return rec;
}

/** Make the current state of a custom workspace the one Reset returns to */
export function storeWorkspace(id: string = store.current) {
  const rec = findRecord(store, id);
  if (!rec) return;
  if (rec === activeWorkspace()) capture(rec);
  saveRecord(rec);
  changed();
}

export function duplicateWorkspace(id: string, name: string): WsRecord | null {
  const from = findRecord(store, id);
  if (!from) return null;
  if (from === activeWorkspace()) capture(from);
  const rec = addCustom(store, name, from);
  if (rec) changed();
  return rec;
}

export function renameWorkspace(id: string, name: string): boolean {
  const rec = findRecord(store, id);
  const ok = !!rec && renameCustom(rec, name);
  if (ok) changed();
  return ok;
}

export function rebaseWorkspace(id: string, base: BuiltinId) {
  const rec = findRecord(store, id);
  if (!rec || isBuiltin(rec.id)) return;
  rebase(rec, base, tagOf);
  changed();
}

export function deleteWorkspace(id: string): boolean {
  const wasCurrent = store.current === id;
  if (!removeCustom(store, id)) return false;
  if (wasCurrent) restore(activeWorkspace());
  changed();
  return true;
}

/** Add a shared workspace (file, extension pack) as a new custom one */
export function importWorkspace(f: WorkspaceFile): WsRecord {
  const rec = addFromFile(store, f);
  changed();
  return rec;
}

/** Current state for an export (with the live layout, bars and toolbox when it is the current workspace) */
export function workspaceForExport(id: string): WsRecord | undefined {
  const rec = findRecord(store, id);
  if (rec && rec === activeWorkspace()) capture(rec);
  return rec;
}

/** A hidden function was used through the search; true on the third use (time to offer showing it) */
export function countHiddenUse(key: string): boolean {
  const n = (store.uses[key] ?? 0) + 1;
  store.uses[key] = n;
  persist();
  return n === 3;
}
