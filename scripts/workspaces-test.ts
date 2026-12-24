// Tests for workspaces: filter rule, stored data, custom workspaces, sharing, and that every function has a
// deliberate tag. Run: npm run test:workspaces
import './core-fixtures-env';
import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
await import('./builtin-generators');
const { TAGS, GROUP_TAGS, HIDDEN_WINDOWS, tagOf } = await import('../src/workspaces/tags');
const m = await import('../src/workspaces/model');
const { appList } = await import('../src/apps');
const { GENERATORS } = await import('../src/generators/index');

let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n${(e as Error).stack}`);
  }
}

const genGroup = (id: string) => GENERATORS.find((g) => g.id === id)?.tile?.group;
const tag = (k: string) => tagOf(k, genGroup);
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const ui = readdirSync(new URL('../src/ui/', import.meta.url)).filter((f) => f.endsWith('.ts')).map((f) => read(`../src/ui/${f}`)).join('\n');

test('every toolbar action has a tag', () => {
  const ids = new Set<string>();
  for (const x of read('../src/ui/bars.ts').matchAll(/\{\s*id: '([^']+)', cat:/g)) ids.add(x[1]);
  for (const x of read('../src/ui/bars.ts').matchAll(/tool\('([^']+)', '[^']+'/g)) ids.add(`tool:${x[1]}`);
  assert.ok(ids.size > 100, `only ${ids.size} actions found`);
  const missing = [...ids].filter((id) => !tag(id));
  assert.deepEqual(missing, [], `add these to src/workspaces/tags.ts: ${missing.join(' ')}`);
});

test('every menu command and menu key has a tag', () => {
  const menu = read('../src/ui/menu.ts');
  const keys = new Set<string>();
  for (const x of menu.matchAll(/\[t\('(?:[^'\\]|\\.)*'\), '([a-z0-9:-]+)'/g)) keys.add(x[1]);
  for (const x of menu.matchAll(/, '([a-z0-9-]+)'\],?\s*$/gm)) keys.add(x[1]);
  assert.ok(keys.size > 80, `only ${keys.size} menu keys found`);
  const missing = [...keys].filter((k) => !tag(k));
  assert.deepEqual(missing, [], `add these to src/workspaces/tags.ts: ${missing.join(' ')}`);
});

test('every toolbox tile has a tag (own or through its group)', () => {
  const missing = appList().filter((a) => !tag(a.id) && !GROUP_TAGS[a.group]).map((a) => a.id);
  assert.deepEqual(missing, []);
  for (const g of ['mech', 'box', 'model3d', 'join', 'arrange', 'text', 'image', 'laser', 'cad', 'decor', 'games', 'signs', 'measure']) assert.ok(GROUP_TAGS[g], g);
});

test('tags only use known values; the first job is possible in Beginner', () => {
  for (const [k, v] of Object.entries(TAGS)) {
    assert.ok(v.level === 'basic' || v.level === 'advanced', k);
    assert.ok(v.focus === undefined || v.focus === 'deco' || v.focus === 'tech', k);
  }
  for (const k of ['new', 'open', 'save', 'import', 'tool:rect', 'tool:text', 'preview', 'frame', 'start', 'setup', 'cmdsearch', 'workspaces', 'apps']) assert.equal(TAGS[k]?.level, 'basic', k);
  assert.equal(tag('rel:parallel')?.focus, 'tech');
  assert.ok(ui.includes("'cmdsearch'"));
});

test('filter rule of the built-in workspaces', () => {
  const basic = { level: 'basic' } as const, adv = { level: 'advanced' } as const;
  const deco = { level: 'advanced', focus: 'deco' } as const, tech = { level: 'advanced', focus: 'tech' } as const;
  const rows: [string, boolean[]][] = [
    ['beginner', [true, false, false, false]],
    ['deco', [true, true, true, false]],
    ['tech', [true, true, false, true]],
    ['all', [true, true, true, true]],
  ];
  for (const [id, exp] of rows) assert.deepEqual([basic, adv, deco, tech].map((tg) => m.baseShows(id as never, tg)), exp, id);
  const rec = m.builtinRecord('beginner');
  assert.equal(m.isVisibleIn(rec, 'whatever', null), true, 'untagged keys are always visible');
  assert.equal(m.isVisibleIn(rec, 'nest', TAGS.nest), false);
  assert.ok(m.setVisible(rec, 'nest', TAGS.nest, true));
  assert.deepEqual(rec.cur.show, ['nest']);
  assert.equal(m.isVisibleIn(rec, 'nest', TAGS.nest), true);
  assert.ok(!m.setVisible(rec, 'nest', TAGS.nest, true), 'no change');
  assert.ok(m.setVisible(rec, 'nest', TAGS.nest, false));
  assert.deepEqual(rec.cur.show, []);
  assert.deepEqual(rec.cur.hide, [], 'back to the base: no override left');
  assert.ok(m.setVisible(rec, 'new', TAGS.new, false));
  assert.deepEqual(rec.cur.hide, ['new']);
  assert.equal(m.simpleDialogsIn(rec), true);
  assert.equal(m.simpleDialogsIn(m.builtinRecord('all')), false);
});

test('stored data: broken input falls back, built-ins always exist, order kept', () => {
  for (const raw of [null, '', '{', '[]', '{"v":2}', JSON.stringify({ v: 1, list: 'x' })]) {
    const st = m.parseStore(raw, 'beginner');
    assert.deepEqual(st.list.map((r) => r.id), ['beginner', 'deco', 'tech', 'all'], String(raw));
    assert.equal(st.current, 'beginner');
  }
  const st = m.newStore('deco');
  const custom = m.addCustom(st, '  Meine   Schilder ', st.list[1])!;
  assert.equal(custom.name, 'Meine Schilder');
  assert.equal(custom.id, 'custom-1');
  custom.cur.layout = '{"v":1}';
  st.current = custom.id;
  st.uses.trace = 2;
  const back = m.parseStore(JSON.stringify(st), 'all');
  assert.equal(back.current, 'custom-1');
  assert.equal(back.list.find((r) => r.id === 'custom-1')?.cur.layout, '{"v":1}');
  assert.equal(back.uses.trace, 2);
  // Foreign or broken records are dropped
  const bad = m.parseStore(JSON.stringify({ v: 1, current: 'evil', list: [{ id: 'evil', base: 'all', name: 'x' }, { id: 'custom-2', base: 'nope', name: 'x' }, { id: 'custom-3', base: 'tech', name: '' }, { id: 'deco', base: 'tech' }] }), 'tech');
  assert.deepEqual(bad.list.map((r) => r.id), ['beginner', 'deco', 'tech', 'all']);
  assert.equal(bad.list.find((r) => r.id === 'deco')?.base, 'deco');
  assert.equal(bad.current, 'tech');
  // Show wins over hide; non-strings dropped
  const mixed = m.parseStore(JSON.stringify({ v: 1, current: 'all', list: [{ id: 'all', base: 'all', cur: { show: ['a', 1, 'a'], hide: ['a', 'b'] } }] }), 'all');
  assert.deepEqual(mixed.list.find((r) => r.id === 'all')?.cur, { show: ['a'], hide: ['b'] });
});

test('custom workspaces: reset, save, rebase, rename, delete', () => {
  const st = m.newStore('beginner');
  const rec = m.addCustom(st, 'Kurs', m.findRecord(st, 'beginner')!)!;
  assert.equal(rec.base, 'beginner');
  m.setVisible(rec, 'nest', TAGS.nest, true);
  m.resetRecord(rec);
  assert.deepEqual(rec.cur.show, [], 'reset goes back to the saved state');
  m.setVisible(rec, 'nest', TAGS.nest, true);
  m.setVisible(rec, 'trace', TAGS.trace, true);
  m.saveRecord(rec);
  m.setVisible(rec, 'nest', TAGS.nest, false);
  m.resetRecord(rec);
  assert.deepEqual(rec.cur.show.sort(), ['nest', 'trace']);
  // On the Decorative base trace is visible anyway: only nest stays explicit
  m.rebase(rec, 'deco', (k) => TAGS[k] ?? null);
  assert.equal(rec.base, 'deco');
  assert.deepEqual(rec.cur.show, []);
  assert.equal(m.isVisibleIn(rec, 'trace', TAGS.trace), true);
  assert.equal(m.isVisibleIn(rec, 'nest', TAGS.nest), true);
  assert.ok(m.renameCustom(rec, 'Kurs 2'));
  assert.ok(!m.renameCustom(rec, '   '));
  assert.ok(!m.renameCustom(m.findRecord(st, 'all')!, 'x'), 'built-ins keep their name');
  st.current = rec.id;
  assert.ok(m.removeCustom(st, rec.id));
  assert.equal(st.current, 'all');
  assert.ok(!m.removeCustom(st, 'deco'));
});

test('sharing: export and import round trip, foreign files rejected', () => {
  const st = m.newStore('all');
  const rec = m.addCustom(st, 'Becher', m.findRecord(st, 'tech')!)!;
  m.setVisible(rec, 'trace', TAGS.trace, true);
  rec.cur.toolbars = '{"x":1}';
  rec.cur.simple = true;
  const text = m.exportWorkspace(rec, 'Becher');
  const f = m.parseWorkspaceFile(text)!;
  assert.equal(f.name, 'Becher');
  assert.equal(f.base, 'tech');
  assert.deepEqual(f.snap.show, ['trace']);
  assert.equal(f.snap.toolbars, '{"x":1}');
  assert.equal(f.snap.simple, true);
  const added = m.addFromFile(st, f);
  assert.equal(added.name, 'Becher (2)');
  assert.deepEqual(added.saved.show, ['trace']);
  assert.equal(m.parseWorkspaceFile('{"format":"other","name":"x","base":"all"}'), null);
  assert.equal(m.parseWorkspaceFile('{"name":"x","base":"pro"}'), null);
  assert.equal(m.parseWorkspaceFile('not json'), null);
  assert.equal(m.parseWorkspaceFile({ name: 'x', base: 'deco', layout: 'y'.repeat(600 * 1024) })?.snap.layout, undefined, 'oversized state dropped');
});

test('hidden windows of the built-ins are real window ids', () => {
  const ids = new Set<string>();
  for (const f of readdirSync(new URL('../src/', import.meta.url), { recursive: true }) as string[]) {
    if (!f.endsWith('.ts')) continue;
    for (const x of read(`../src/${f}`).matchAll(/dockWindow\('([a-z0-9-]+)'/g)) ids.add(x[1]);
  }
  for (const [ws, list] of Object.entries(HIDDEN_WINDOWS)) for (const id of list) assert.ok(ids.has(id), `${ws}: ${id}`);
});

if (failed) {
  console.log(`\n${failed} test(s) failed`);
  process.exit(1);
}
console.log('\nall workspace tests passed');
