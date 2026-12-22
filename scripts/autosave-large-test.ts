// Automatic save of large projects (autosaveStore.ts, editor/tabs.ts): a project too large for localStorage must
// come back after a restart, not an older state or an empty page.
import './core-fixtures-env';
import assert from 'node:assert/strict';

// localStorage with a quota like the WebView's (about 5 million characters)
const mem = new Map<string, string>();
const QUOTA = 5_000_000;
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => {
    const used = [...mem].reduce((n, [key, val]) => n + (key === k ? 0 : val.length), 0);
    if (used + v.length > QUOTA) throw new Error('QuotaExceededError');
    mem.set(k, v);
  },
  removeItem: (k: string) => void mem.delete(k),
};
// Small stand-in for IndexedDB, with slow and broken cases
const disk = new Map<string, unknown>();
let openFails = false, writeFails = false, delay = 1;
const later = (f: () => void) => void setTimeout(f, delay);
(globalThis as { indexedDB?: unknown }).indexedDB = { open: () => {
  const r: Record<string, unknown> = {};
  later(() => {
    if (openFails) return ((r.error = new Error('locked')), (r.onerror as () => void)());
    r.result = { createObjectStore() {}, transaction: () => {
      const t: Record<string, unknown> = { error: new Error('full') };
      const ops: (() => void)[] = [];
      later(() => { if (writeFails && ops.length) return (t.onabort as () => void)?.(); ops.forEach((f) => f()); (t.oncomplete as () => void)?.(); });
      t.objectStore = () => ({ put: (v: unknown, k: string) => void ops.push(() => disk.set(k, structuredClone(v))), delete: (k: string) => void ops.push(() => disk.delete(k)),
        get: (k: string) => { const g: Record<string, unknown> = {}; later(() => ((g.result = disk.get(k)), (g.onsuccess as () => void)())); return g; } });
      return t;
    } };
    (r.onsuccess as () => void)();
  });
  return r;
} };

const { Editor } = await import('../src/editor');
const { History } = await import('../src/history');
const { newDoc, translate } = await import('../src/model');
const { makeTab } = await import('../src/editor/tabs');
const S = await import('../src/autosaveStore');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function editor() {
  const ed = Object.create(Editor.prototype) as InstanceType<typeof Editor>;
  Object.assign(ed, { doc: newDoc(), sel: [], history: new History(), listeners: new Set(), hint: '', tabs: [], tabIndex: 0 });
  ed.emit = () => {};
  return ed;
}
function project(n: number) {
  const doc = newDoc();
  doc.objs = Array.from({ length: n }, (_, i) => ({ id: i + 1, m: translate(i % 500, Math.floor(i / 500)), layer: 0, shape: { kind: 'rect', w: 0.5, h: 0.5, r: 0 } })) as never;
  return doc;
}
const restart = async () => {
  S.resetForTest();
  await S.loadBigAutosave();
  const ed = editor();
  ed.restore();
  return ed;
};

// An older, small state is already saved
const small = editor();
small.doc = project(10);
small.tabs = [makeTab(small.doc, 'small', false)];
small.saveNow();
await S.flushAutosave();
assert.equal((await restart()).doc.objs.length, 10);

// A project far beyond the quota
const big = editor();
big.doc = project(120_000);
big.tabs = [makeTab(big.doc, 'big', true)];
assert.ok(JSON.stringify(big.doc).length > QUOTA, 'test project must not fit into localStorage');
big.saveNow();
await S.flushAutosave();
let back = await restart();
assert.equal(back.doc.objs.length, 120_000, 'the large project comes back, not the older small one');
assert.equal(back.tabs[0].name, 'big');
console.log('ok large project survives a restart');

// Back to a small project: localStorage is used again and the large state does not come back
back.doc = project(5);
back.tabs = [makeTab(back.doc, 'again small', true)];
back.tabIndex = 0;
back.saveNow();
await S.flushAutosave();
back = await restart();
assert.equal(back.doc.objs.length, 5);
assert.equal(mem.has('kizamubeam.autosaveBig'), false);
console.log('ok small project after a large one');

// Store module: slow writes, failures, unreadable store
const tab = (doc: string) => ({ active: 0, tabs: [{ name: 'x', doc }] });
const seen: string[] = [];
const put = (doc: string) => S.putBigAutosave(tab(doc), () => seen.push('ok ' + doc), (e) => seen.push('err ' + (e as Error).message));
const onDisk = () => (disk.get('tabs') as { tabs: { doc: string }[] } | undefined)?.tabs[0].doc;

put('A'); await S.flushAutosave(); // store open, as in a running program
delay = 20; seen.length = 0;
put('B'); await wait(5); put('C'); put('D'); await wait(25);
assert.equal(mem.get('kizamubeam.autosaveBig'), '1', 'the first finished write is already valid');
await S.flushAutosave(); assert.equal(onDisk(), 'D'); assert.deepEqual(seen, ['ok B', 'ok D']);
console.log('ok slow writes: newest wins');

put('E'); await wait(5); S.dropBigAutosave(); await S.flushAutosave(); await wait(60);
assert.equal(mem.has('kizamubeam.autosaveBig'), false); assert.equal(onDisk(), undefined, 'no large state comes back later');
console.log('ok a small project is not overruled by a late large write');

delay = 1; put('F'); await S.flushAutosave(); writeFails = true; seen.length = 0; put('G'); await S.flushAutosave();
assert.deepEqual(seen, ['err full']); assert.equal(onDisk(), 'F'); writeFails = false;
console.log('ok a failed write is reported and keeps the last good state');

openFails = true; S.resetForTest();
await S.loadBigAutosave();
assert.equal(S.takeBigAutosave(), null); assert.match(S.autosaveUnreadable()!, /locked/);
openFails = false; seen.length = 0;
S.dropBigAutosave(); put('EMPTY'); await S.flushAutosave(); await wait(20);
assert.equal(onDisk(), 'F'); assert.equal(mem.get('kizamubeam.autosaveBig'), '1'); assert.deepEqual(seen, ['err locked']);
S.resetForTest(); await S.loadBigAutosave(); assert.equal(S.takeBigAutosave()!.tabs![0].doc, 'F', 'there again after the next start');
console.log('ok an unreadable store is left alone and readable again after a restart');
