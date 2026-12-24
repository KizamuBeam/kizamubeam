// Workspaces: data model, the filter rule and the file format for sharing. A workspace is based on one of the
// four built-in ones (Beginner, Decorative, Technical, Everything), remembers its own changes (functions shown or
// hidden on top of the base, window layout, toolbars, toolbox state, simple dialogs) and can be reset to the state
// it was saved with. No DOM, so the tests run in Node (scripts/workspaces-test.ts).
import type { Tag } from './tags';

export type BuiltinId = 'beginner' | 'deco' | 'tech' | 'all';
export const BUILTINS: readonly BuiltinId[] = ['beginner', 'deco', 'tech', 'all'];
export const isBuiltin = (v: unknown): v is BuiltinId => typeof v === 'string' && (BUILTINS as readonly string[]).includes(v);

/** What a workspace remembers; layout, toolbars and apps are the stored values of their own storage keys */
export interface Snap {
  /** Functions shown although the base hides them */
  show: string[];
  /** Functions hidden although the base shows them */
  hide: string[];
  layout?: string;
  toolbars?: string;
  apps?: string;
  /** Simple dialogs (advanced options folded away); unset = default of the base */
  simple?: boolean;
}

export interface WsRecord {
  /** Built-in id, or custom-N */
  id: string;
  /** Own name (custom workspaces only) */
  name?: string;
  base: BuiltinId;
  /** Current state, follows every change */
  cur: Snap;
  /** State the workspace was saved with; Reset goes back to it (built-ins: empty) */
  saved: Snap;
}

export interface WsStore {
  v: 1;
  current: string;
  list: WsRecord[];
  /** How often a hidden function was used through the command search (for the offer to show it) */
  uses: Record<string, number>;
}

export const emptySnap = (): Snap => ({ show: [], hide: [] });
const cloneSnap = (s: Snap): Snap => ({ ...s, show: [...s.show], hide: [...s.hide] });

/** Does the base workspace show a function with this tag? */
export function baseShows(base: BuiltinId, tag: Tag): boolean {
  if (base === 'all') return true;
  if (base === 'beginner') return tag.level === 'basic';
  return !tag.focus || tag.focus === base;
}

/** Is a function visible in this workspace? tag null = not filtered (always visible) */
export function isVisibleIn(rec: WsRecord, key: string, tag: Tag | null): boolean {
  if (!tag) return true;
  if (rec.cur.show.includes(key)) return true;
  if (rec.cur.hide.includes(key)) return false;
  return baseShows(rec.base, tag);
}

/** Show or hide a function on top of the base; returns false when nothing changed */
export function setVisible(rec: WsRecord, key: string, tag: Tag | null, on: boolean): boolean {
  if (!tag || isVisibleIn(rec, key, tag) === on) return false;
  rec.cur.show = rec.cur.show.filter((k) => k !== key);
  rec.cur.hide = rec.cur.hide.filter((k) => k !== key);
  if (baseShows(rec.base, tag) !== on) (on ? rec.cur.show : rec.cur.hide).push(key);
  return true;
}

export const simpleDialogsIn = (rec: WsRecord) => rec.cur.simple ?? rec.base === 'beginner';

export const builtinRecord = (id: BuiltinId): WsRecord => ({ id, base: id, cur: emptySnap(), saved: emptySnap() });

export function newStore(current: string): WsStore {
  return { v: 1, current: isBuiltin(current) ? current : 'all', list: BUILTINS.map(builtinRecord), uses: {} };
}

const MAX_KEYS = 2000;
const MAX_STATE = 512 * 1024;
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 120))].slice(0, MAX_KEYS) : [];
const state = (v: unknown): string | undefined => (typeof v === 'string' && v.length <= MAX_STATE ? v : undefined);

function parseSnap(v: unknown): Snap {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const s: Snap = { show: strList(o.show), hide: strList(o.hide) };
  for (const k of ['layout', 'toolbars', 'apps'] as const) {
    const x = state(o[k]);
    if (x !== undefined) s[k] = x;
  }
  if (typeof o.simple === 'boolean') s.simple = o.simple;
  s.hide = s.hide.filter((k) => !s.show.includes(k));
  return s;
}

const CUSTOM_ID = /^custom-\d{1,6}$/;
const cleanName = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 60) : '');

/** Stored data (kizamubeam.workspaces); anything broken falls back to the built-ins */
export function parseStore(raw: string | null, fallbackCurrent: string): WsStore {
  let o: Record<string, unknown> | null = null;
  try {
    const v = raw ? JSON.parse(raw) : null;
    o = v && typeof v === 'object' && v.v === 1 ? v : null;
  } catch {
    o = null;
  }
  if (!o) return newStore(fallbackCurrent);
  const list: WsRecord[] = [];
  for (const r of Array.isArray(o.list) ? o.list : []) {
    if (!r || typeof r !== 'object') continue;
    const id = (r as WsRecord).id;
    const base = (r as WsRecord).base;
    if (list.some((x) => x.id === id) || !isBuiltin(base)) continue;
    if (isBuiltin(id) && id === base) list.push({ id, base, cur: parseSnap((r as WsRecord).cur), saved: emptySnap() });
    else if (typeof id === 'string' && CUSTOM_ID.test(id)) {
      const name = cleanName((r as WsRecord).name);
      if (name) list.push({ id, name, base, cur: parseSnap((r as WsRecord).cur), saved: parseSnap((r as WsRecord).saved) });
    }
  }
  for (const id of BUILTINS) if (!list.some((x) => x.id === id)) list.push(builtinRecord(id));
  const order = (r: WsRecord) => (isBuiltin(r.id) ? BUILTINS.indexOf(r.id) : BUILTINS.length);
  list.sort((a, b) => order(a) - order(b));
  const uses: Record<string, number> = {};
  if (o.uses && typeof o.uses === 'object')
    for (const [k, n] of Object.entries(o.uses as Record<string, unknown>)) if (typeof n === 'number' && n > 0 && k.length <= 120) uses[k] = Math.min(99, Math.floor(n));
  const current = typeof o.current === 'string' && list.some((x) => x.id === o!.current) ? o.current : isBuiltin(fallbackCurrent) ? fallbackCurrent : 'all';
  return { v: 1, current, list, uses };
}

export const findRecord = (st: WsStore, id: string) => st.list.find((r) => r.id === id);
export const currentRecord = (st: WsStore) => findRecord(st, st.current) ?? st.list.find((r) => r.id === 'all')!;

function nextCustomId(st: WsStore): string {
  let n = 1;
  while (st.list.some((r) => r.id === `custom-${n}`)) n++;
  return `custom-${n}`;
}

/** New custom workspace as a copy of another one's current state */
export function addCustom(st: WsStore, name: string, from: WsRecord): WsRecord | null {
  const clean = cleanName(name);
  if (!clean) return null;
  const rec: WsRecord = { id: nextCustomId(st), name: clean, base: from.base, cur: cloneSnap(from.cur), saved: cloneSnap(from.cur) };
  st.list.push(rec);
  return rec;
}

export function renameCustom(rec: WsRecord, name: string): boolean {
  const clean = cleanName(name);
  if (isBuiltin(rec.id) || !clean) return false;
  rec.name = clean;
  return true;
}

/** Changing the base keeps the explicit show/hide choices that still differ from the new base */
export function rebase(rec: WsRecord, base: BuiltinId, tagOf: (key: string) => Tag | null): void {
  if (isBuiltin(rec.id)) return;
  const visible = new Map<string, boolean>();
  for (const k of rec.cur.show) visible.set(k, true);
  for (const k of rec.cur.hide) visible.set(k, false);
  rec.base = base;
  rec.cur.show = [];
  rec.cur.hide = [];
  for (const [k, on] of visible) setVisible(rec, k, tagOf(k), on);
}

/** Back to the saved state (built-ins: no changes, default layout and toolbars) */
export function resetRecord(rec: WsRecord): void {
  rec.cur = cloneSnap(rec.saved);
}

/** Save the current state as the one Reset returns to (custom workspaces) */
export function saveRecord(rec: WsRecord): void {
  if (!isBuiltin(rec.id)) rec.saved = cloneSnap(rec.cur);
}

export function removeCustom(st: WsStore, id: string): boolean {
  if (isBuiltin(id)) return false;
  const before = st.list.length;
  st.list = st.list.filter((r) => r.id !== id);
  if (st.current === id) st.current = 'all';
  return st.list.length < before;
}

// ---------- Sharing (.kzw files and extension packs) ----------

export const WORKSPACE_FORMAT = 'kizamubeam-workspace';
export const WORKSPACE_EXT = 'kzw';

export interface WorkspaceFile {
  name: string;
  base: BuiltinId;
  description?: string;
  snap: Snap;
}

export function exportWorkspace(rec: WsRecord, name: string): string {
  const { show, hide, layout, toolbars, apps, simple } = rec.cur;
  return JSON.stringify({ format: WORKSPACE_FORMAT, formatVersion: 1, name, base: rec.base, show, hide, layout, toolbars, apps, simple }, null, 1);
}

/** A shared workspace (file or entry of an extension pack); null when it is not one */
export function parseWorkspaceFile(v: unknown): WorkspaceFile | null {
  let o: Record<string, unknown> | null = null;
  try {
    const x = typeof v === 'string' ? JSON.parse(v) : v;
    o = x && typeof x === 'object' ? (x as Record<string, unknown>) : null;
  } catch {
    return null;
  }
  if (!o || (o.format !== undefined && o.format !== WORKSPACE_FORMAT)) return null;
  const name = cleanName(o.name);
  if (!name || !isBuiltin(o.base)) return null;
  const description = typeof o.description === 'string' ? o.description.trim().slice(0, 300) : '';
  return { name, base: o.base, ...(description ? { description } : {}), snap: parseSnap(o) };
}

/** Adds a shared workspace as a new custom one (a name that exists gets a number) */
export function addFromFile(st: WsStore, f: WorkspaceFile): WsRecord {
  let name = f.name;
  for (let n = 2; st.list.some((r) => r.name === name); n++) name = `${f.name} (${n})`;
  const rec: WsRecord = { id: nextCustomId(st), name, base: f.base, cur: cloneSnap(f.snap), saved: cloneSnap(f.snap) };
  st.list.push(rec);
  return rec;
}
