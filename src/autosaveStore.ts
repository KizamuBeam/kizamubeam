// Automatische Sicherung großer Projekte in IndexedDB. Der lokale Speicher fasst nur etwa 5 Mio. Zeichen; passte der
// Stand nicht hinein, blieb die alte Sicherung liegen und kam beim nächsten Start zurück. FLAG sagt, dass der gültige
// Stand in IndexedDB liegt.
export interface StoredTabs {
  active?: number;
  tabs?: { name?: string | null; changed?: boolean; expanded?: boolean; color?: string | null; doc: string }[];
}

const FLAG = 'kizamubeam.autosaveBig';
const DB_NAME = 'kizamubeam-autosave';
const STORE = 'state';

let loaded: StoredTabs | null = null;
/** The last state exists but could not be read: it must not be overwritten by the empty page the editor starts with */
let unreadable: string | null = null;
export const autosaveUnreadable = (): string | null => unreadable;
let pending: Promise<void> = Promise.resolve();
/** gen zählt die Wechsel zurück in den lokalen Speicher (macht wartende große Stände ungültig), puts die großen Stände */
let gen = 0,
  puts = 0;

const flagged = () => {
  try {
    return localStorage.getItem(FLAG) === '1';
  } catch {
    return false;
  }
};

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise<IDBDatabase>((res, rej) => {
    if (typeof indexedDB === 'undefined') return rej(new Error('IndexedDB'));
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  dbp.catch(() => (dbp = null));
  return dbp;
}
async function write(value: StoredTabs | null) {
  const d = await db();
  await new Promise<void>((res, rej) => {
    const tx = d.transaction(STORE, 'readwrite');
    if (value) tx.objectStore(STORE).put(value, 'tabs');
    else tx.objectStore(STORE).delete('tabs');
    tx.oncomplete = () => res();
    tx.onerror = tx.onabort = () => rej(tx.error);
  });
}

/** Vor dem Start des Editors aufrufen: der Editor liest seine Sicherung ohne zu warten */
export async function loadBigAutosave(): Promise<void> {
  if (!flagged()) return;
  try {
    const d = await db();
    loaded = await new Promise<StoredTabs | null>((res, rej) => {
      const r = d.transaction(STORE).objectStore(STORE).get('tabs');
      r.onsuccess = () => res((r.result as StoredTabs | undefined) ?? null);
      r.onerror = () => rej(r.error);
    });
  } catch (e) {
    unreadable = String((e as Error)?.message ?? e);
  }
}
/** Große Sicherung vom letzten Mal (einmalig), null = der lokale Speicher gilt */
export function takeBigAutosave(): StoredTabs | null {
  const v = loaded;
  loaded = null;
  return v;
}
/** Sichern; erst wenn der Stand sicher geschrieben ist, wird die alte Sicherung im lokalen Speicher ungültig */
export function putBigAutosave(value: StoredTabs, onStored: () => void, onError: (e: unknown) => void): void {
  if (unreadable) return onError(new Error(unreadable));
  const my = ++puts;
  const drop = gen;
  pending = pending.then(async () => {
    // Nur der neueste Stand wird geschrieben; ein geschriebener gilt, auch wenn schon der nächste wartet
    if (my !== puts || drop !== gen) return;
    try {
      await write(value);
      if (drop !== gen) return;
      localStorage.setItem(FLAG, '1');
      onStored();
    } catch (e) {
      if (drop === gen) onError(e);
    }
  });
}
/** Der Stand passt wieder in den lokalen Speicher */
export function dropBigAutosave(): void {
  if (unreadable) return;
  const my = ++gen;
  if (!flagged()) return;
  try {
    localStorage.removeItem(FLAG);
  } catch {
    /* Speicher nicht verfügbar */
  }
  pending = pending.then(() => (my === gen ? write(null) : undefined)).catch(() => {});
}
/** Vor dem Neuladen oder Beenden: laufendes Schreiben abwarten */
export const flushAutosave = (): Promise<void> => pending;
/** Tests: Zustand wie nach einem Neustart */
export function resetForTest() {
  loaded = null;
  unreadable = null;
  dbp = null;
}
