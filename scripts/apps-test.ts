// Tests für den Werkzeugkasten (Kacheln, Gruppen, Suche). Aufruf: npm run test:apps
import './core-fixtures-env';
import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
await import('./builtin-generators');
const { appGroups, appList, buildToolboxGroups, fold, isNewIn, isValidPluginCategory, pluginCategoryGroups, pushRecent, resolvePluginCategory, searchApps } = await import('../src/apps');
const { ICONS } = await import('../src/icons');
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

const apps = appList();
const ui = [new URL('../src/ui.ts', import.meta.url), ...readdirSync(new URL('../src/ui/', import.meta.url)).filter((f) => f.endsWith('.ts')).sort().map((f) => new URL(`../src/ui/${f}`, import.meta.url))].map((u) => readFileSync(u, 'utf8')).join('\n');
// Aktionen der Funktionsleisten mit ihrem Symbol: { id: 'gear', cat: W, icon: 'gear', … } bzw. tool('joint', 'joint', …)
const actionIcons = new Map<string, string | undefined>();
for (const m of ui.matchAll(/\{\s*id: '([^']+)', cat: \w+,(?: icon: '([^']+)')?/g)) actionIcons.set(m[1], m[2]);
for (const m of ui.matchAll(/tool\('([^']+)', '([^']+)'/g)) actionIcons.set(`tool:${m[1]}`, m[2]);
// Generators with a tile get their action from the registry (ui.ts maps GENERATORS, #341)
for (const g of GENERATORS) if (g.tile) actionIcons.set(g.id, g.icon);

test('Kennungen eindeutig, Gruppen bekannt, Texte vorhanden', () => {
  const ids = apps.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length);
  const groups = new Set(appGroups().map((g) => g.id));
  for (const a of apps) {
    assert.ok(groups.has(a.group), a.id);
    assert.ok(a.name && a.desc && a.keys, a.id);
    assert.ok(!a.keys.includes('|'), `Kontext im angezeigten Text: ${a.id}`);
  }
  for (const g of appGroups()) assert.ok(apps.some((a) => a.group === g.id), `leere Gruppe ${g.id}`);
});

test('Jede Kachel hat eine Aktion mit Symbol', () => {
  for (const a of apps) {
    assert.ok(actionIcons.has(a.id), `keine Aktion „${a.id}“ in ui.ts`);
    const icon = actionIcons.get(a.id);
    assert.ok(icon && ICONS[icon], `Aktion „${a.id}“ ohne bekanntes Symbol`);
  }
  for (const g of appGroups()) assert.ok(ICONS[g.icon], g.id);
});

test('Ohne Suchtext alle, sonst passende Treffer', () => {
  assert.equal(searchApps(apps, '  ').length, apps.length);
  const ids = (q: string) => searchApps(apps, q).map((a) => a.id);
  assert.deepEqual(ids('zahnrad').slice(0, 1), ['gear']);
  assert.ok(ids('box').includes('box') && ids('box').includes('insert') && ids('box').includes('lidhinge'));
  assert.equal(ids('box')[0], 'box', 'Treffer im Namen zuerst');
  assert.deepEqual(ids('nichtsdergleichen'), []);
});

test('Suche findet auch englische Wörter und ignoriert Umlaute', () => {
  const ids = (q: string) => searchApps(apps, q).map((a) => a.id);
  assert.ok(ids('gear').includes('gear'));
  assert.ok(ids('kerf').includes('calibrate'));
  assert.ok(ids('living hinge').includes('hinge'));
  assert.ok(ids('Gehause').includes('box'));
  assert.ok(ids('FUGE').includes('calibrate'));
  assert.equal(fold('Schlüssel Größe'), 'schlussel grosse');
});

test('Mehrere Wörter müssen alle passen', () => {
  const ids = searchApps(apps, 'kopien kreis').map((a) => a.id);
  assert.deepEqual(ids, ['circarray']);
});

test('NEU gilt für die aktuelle und die zwei vorigen Nebenversionen', () => {
  assert.equal(isNewIn(undefined, '1.7.0-beta'), false);
  assert.equal(isNewIn('1.7.0', '1.7.0-beta'), true);
  assert.equal(isNewIn('1.5.0', '1.7.0-beta'), true);
  assert.equal(isNewIn('1.4.0', '1.7.0-beta'), false);
  assert.equal(isNewIn('1.8.0', '1.7.0'), false, 'aus der Zukunft');
  assert.equal(isNewIn('1.9.0', '2.0.0'), false, 'neue Hauptversion');
  assert.equal(isNewIn('kaputt', '1.7.0'), false);
  for (const a of apps) if (a.since) assert.match(a.since, /^\d+\.\d+\.\d+$/, a.id);
});

test('Zuletzt benutzt: vorne, ohne Doppelte, begrenzt', () => {
  assert.deepEqual(pushRecent(['a', 'b', 'c'], 'b'), ['b', 'a', 'c']);
  assert.deepEqual(pushRecent(['a', 'b', 'c'], 'd', 3), ['d', 'a', 'b']);
  assert.deepEqual(pushRecent([], 'x'), ['x']);
});

const { upgradeBar } = await import('../src/toolbars');

test('Gespeicherte Leisten: Generatoren und Verbindungen wandern in den Werkzeugkasten', () => {
  // v11 kept only tool:pencil from the v6 vector tools and adds curvature;
  // v13 folds line/pencil/curvature into grp:draw (the arc rides along inside the group);
  // v14 adds tool:shaper behind the curvature so the v13 triple stays contiguous for the fold.
  // QR code and laser positioning leave the bar, and the Toolbox button moves to its own section at the end
  const v3 = ['tool:select', 'tool:text', 'qr', 'grp:gen', 'apps', '|', 'grp:bool', 'nest', 'tool:joint', 'lidhinge', 'hinge'];
  assert.deepEqual(upgradeBar('tools', v3, 3), ['grp:select', 'tool:text', '|', 'grp:bool', 'nest', 'grp:relate', 'tool:measure', 'tool:pencil', 'tool:curvature', 'tool:shaper', '|', 'apps']);
  // v2 (ohne Werkzeugkasten-Knopf): erst einfügen, dann die Generatoren-Gruppe entfernen
  assert.deepEqual(upgradeBar('tools', ['qr', 'grp:gen', '|', 'tool:joint', 'lidhinge', 'hinge'], 2), ['qr', 'apps', '|', 'grp:relate', 'tool:measure', 'tool:pencil', 'tool:curvature', 'tool:shaper']);
  // v4 nahm die Geräteeinstellungen heraus, v10 setzt sie vor „Prüfen“ wieder ein (#235)
  assert.deepEqual(upgradeBar('main', ['check', 'preview', 'devsettings', '|', 'group'], 3), ['devsettings', 'check', 'preview', '|', 'group', 'camera-overlays', 'isolate']);
  // selbst umgestellt: bleibt
  const own = ['grp:gen', 'tool:select', 'apps', 'hinge', 'tool:joint'];
  assert.deepEqual(upgradeBar('tools', own, 3), ['grp:gen', 'grp:select', 'apps', 'hinge', 'tool:joint', 'grp:relate', 'tool:measure', 'tool:pencil', 'tool:curvature', 'tool:shaper']);
  assert.deepEqual(upgradeBar('main', ['devsettings', 'check'], 3), ['devsettings', 'check', 'camera-overlays', 'isolate']);
  // schon aktuell (v11): v12 ersetzt nur tool:select durch grp:select, v13 faltet die Zeichenfolge zu grp:draw, v14 hängt tool:shaper an (kein Krümmungs-Anker)
  assert.deepEqual(upgradeBar('tools', ['grp:gen', 'apps'], 11), ['grp:gen', 'apps', 'tool:shaper']);
  // v4 → v5: Beziehungen und Messen kommen hinter Verschachteln dazu
  assert.deepEqual(upgradeBar('tools', ['tool:select', 'nest', 'apps'], 4), ['grp:select', 'nest', 'grp:relate', 'tool:measure', 'apps', 'tool:pencil', 'tool:curvature', 'tool:shaper']);
});

test('Vektorwerkzeuge: Bleistift und Shaper kommen dazu, ohne Verlust der Benutzerreihenfolge', () => {
  const before = ['tool:select', 'tool:node', '|', 'tool:line', 'custom-action', 'apps'];
  const after = upgradeBar('tools', before, 5);
  assert.deepEqual(before, ['tool:select', 'tool:node', '|', 'tool:line', 'custom-action', 'apps']);
  assert.deepEqual(after, ['grp:select', 'tool:node', '|', 'grp:draw', 'tool:shaper', 'custom-action', 'apps']);
  assert.deepEqual(after.filter((id) => before.includes(id) || id === 'grp:select' || id === 'grp:draw' || id === 'tool:shaper'), ['grp:select', 'tool:node', '|', 'grp:draw', 'tool:shaper', 'custom-action', 'apps']);
  assert.deepEqual(upgradeBar('tools', after, 14), after, 'einmal gehoben, bleibt stabil');
  // v12 bars saved after #332 still carry single draw tools: v13 folds them into grp:draw, v14 adds the shaper behind the curvature
  assert.deepEqual(upgradeBar('tools', ['grp:select', 'tool:node', '|', 'tool:line', 'tool:pencil', 'tool:curvature', 'tool:rect'], 12), ['grp:select', 'tool:node', '|', 'grp:draw', 'tool:shaper', 'tool:rect']);
  const removed = after.filter((id) => id !== 'grp:draw');
  assert.deepEqual(upgradeBar('tools', removed, 14), removed, 'bewusst entfernte Gruppe bleibt entfernt');
  const removedShaper = after.filter((id) => id !== 'tool:shaper');
  assert.deepEqual(upgradeBar('tools', removedShaper, 14), removedShaper, 'bewusst entfernter Shaper bleibt entfernt');
  assert.deepEqual(upgradeBar('main', ['save', 'undo'], 5), ['save', 'undo', 'camera-overlays', 'isolate', 'devsettings']);
});

test('v12: schlanke Werkzeugleiste aus der v10-Standardbelegung', () => {
  const defaults = /initToolbars\(\s*list,\s*\{([\s\S]*?)\n\s*\},/.exec(ui)![1];
  const bar = (name: string) => [...new RegExp(`${name}: \\[([\\s\\S]*?)\\]`).exec(defaults)![1].matchAll(/'([^']+)'|SEP/g)].map((m) => m[1] ?? '|');
  const v10 = [
    'tool:select', 'tool:node', 'vectorfit', 'shape-builder', 'isolate', '|', 'tool:line', 'tool:pencil', 'tool:rect', 'tool:ellipse', 'tool:polygon', 'tool:text', 'qr', 'apps', '|',
    'grp:bool', 'outline', 'offset', 'warp', 'grp:path', 'grp:array', 'nest', '|', 'grp:relate', 'tool:measure', 'laserpos',
  ];
  assert.deepEqual(upgradeBar('tools', v10, 10), bar('tools'));
  for (const id of ['qr', 'nest', 'warp', 'laserpos', 'vectorfit', 'shape-builder', 'outline', 'offset', 'isolate']) assert.ok(!bar('tools').includes(id), id);
  assert.equal(bar('tools').filter((x) => x !== '|').length, 15);
  // isolate joins group/ungroup in the main bar
  const mainV10 = ['undo', '|', 'group', 'ungroup', 'grp:transform', 'tolines'];
  assert.deepEqual(upgradeBar('main', mainV10, 10), ['undo', '|', 'group', 'ungroup', 'isolate', 'grp:transform', 'tolines']);
  assert.ok(bar('main').includes('isolate'));
  // customized sequences stay as they are, only curvature and the shaper are appended
  const own = ['tool:select', 'qr', 'tool:text', 'nest', 'laserpos'];
  assert.deepEqual(upgradeBar('tools', own, 10), ['grp:select', 'qr', 'tool:text', 'nest', 'laserpos', 'tool:curvature', 'tool:shaper']);
  // the removed buttons are still reachable: Toolbox tiles, button groups or the Laser window
  const tiles = new Set(apps.map((a) => a.id));
  for (const id of ['qr', 'nest', 'warp']) assert.ok(tiles.has(id), id);
  const items = (g: string) => new RegExp(`id: '${g}'[^\\n]*items: \\[([^\\]]*)\\]`).exec(ui)![1];
  assert.match(items('grp:bool'), /'shape-builder'/);
  assert.match(items('grp:path'), /'vectorfit'/);
  assert.match(items('grp:contour'), /'offset', 'outline', 'contouroffset'/);
  assert.match(items('grp:draw'), /'tool:line', 'tool:pencil', 'tool:curvature', 'tool:arc'/);
  // contour group: outer contour has its own icon, not the union cloud of the Boolean group
  assert.equal(actionIcons.get('outline'), 'outline');
  assert.notEqual(ICONS.outline, ICONS.union);
  assert.match(readFileSync(new URL('../src/laser/move.ts', import.meta.url), 'utf8'), /onclick: \(\) => togglePositionPick\(ed\)/);
});

test('Vektorwerkzeuge: eigene Symbole und sichtbare Standardbelegung', () => {
  const defaults = /initToolbars\(\s*list,\s*\{([\s\S]*?)\n\s*\},/.exec(ui)![1];
  for (const [id, icon] of [['tool:node', 'node'], ['tool:lasso', 'lasso'], ['tool:pencil', 'pencil'], ['tool:shaper', 'shaper'], ['vectorfit', 'vectorfit'], ['shape-builder', 'shapeBuilder'], ['isolate', 'isolate']]) {
    assert.equal(actionIcons.get(id), icon);
    assert.ok(ICONS[icon]?.includes('viewBox="0 0 24 24"'), icon);
    assert.ok(defaults.includes(`'${id}'`) || new RegExp(`items: \\[[^\\]]*'${id}'`).test(ui), id);
  }
  assert.equal(new Set(['node', 'pencil', 'shaper', 'vectorfit', 'shapeBuilder', 'isolate', 'isolateExit'].map(icon => ICONS[icon])).size, 7);
  assert.notEqual(ICONS.pencil, ICONS.line);
  assert.notEqual(ICONS.shaper, ICONS.pencil);
  assert.notEqual(ICONS.lasso, ICONS.select);
  assert.notEqual(ICONS.isolate, ICONS.select);
});

test('Standardleisten ohne Generatoren-Gruppe und Verbindungswerkzeuge', () => {
  const m = /initToolbars\(\s*list,\s*\{([\s\S]*?)\n\s*\},/.exec(ui);
  assert.ok(m, 'Standardbelegung in ui.ts nicht gefunden');
  for (const id of ['grp:gen', 'tool:joint', 'lidhinge', 'hinge']) assert.ok(!m[1].includes(`'${id}'`), id);
  assert.ok(m[1].includes(`'apps'`));
  // Geräteeinstellungen haben seit #235 wieder einen eigenen Knopf in der Hauptleiste
  assert.ok(m[1].includes(`'devsettings'`));
});

test('Plugin-Kategorien: Standardkategorien, freie Kategorien und Gruppenzusammenführung', () => {
  // Every built-in plugin category has a known icon and non-empty labels
  for (const g of pluginCategoryGroups()) {
    assert.ok(ICONS[g.icon], `unbekanntes Symbol für Plugin-Kategorie ${g.id}: ${g.icon}`);
    assert.ok(g.label && g.chip, g.id);
    assert.ok(!g.chip.includes('|'), `Kontext im angezeigten Chip: ${g.id}`);
  }

  // Validation rejects reserved and malformed ids
  assert.equal(isValidPluginCategory('box'), true);
  assert.equal(isValidPluginCategory('games'), true);
  assert.equal(isValidPluginCategory('my-custom-2'), true);
  assert.equal(isValidPluginCategory('pack'), false);
  assert.equal(isValidPluginCategory('all'), false);
  assert.equal(isValidPluginCategory('fav'), false);
  assert.equal(isValidPluginCategory('recent'), false);
  assert.equal(isValidPluginCategory('Box'), false);
  assert.equal(isValidPluginCategory('a'), false);

  // Without plugins: only core 9 groups + 'pack' (no empty plugin categories)
  const emptyGroups = buildToolboxGroups([], ICONS);
  assert.equal(emptyGroups.length, appGroups().length + 1);
  assert.equal(emptyGroups.at(-1)!.id, 'pack');

  // With built-in core, built-in plugin standard, and two plugins sharing one custom category
  const built = buildToolboxGroups(
    [
      { category: 'box' },
      { category: 'games' },
      { category: 'electronics' },
      { category: 'electronics', categoryLabel: 'Elektronik', categoryChip: 'Elektronik', categoryIcon: 'gear' },
      { category: 'audio-parts', categoryLabel: 'Audio & Musik', categoryIcon: 'nonexistent-icon' },
      { category: undefined },
    ],
    ICONS,
  );
  const ids = built.map((g) => g.id);
  assert.ok(ids.includes('games'), 'belegte Standard-Plugin-Kategorie erscheint');
  assert.ok(!ids.includes('decor'), 'unbelegte Standard-Plugin-Kategorie bleibt ausgeblendet');
  assert.ok(ids.includes('electronics') && ids.includes('audio-parts'));
  assert.equal(ids.filter((x) => x === 'electronics').length, 1, 'doppelte freie Kategorie wird zusammengeführt');
  assert.ok(ids.indexOf('games') < ids.indexOf('audio-parts'), 'Standardkategorien vor freien Kategorien');
  assert.ok(ids.indexOf('audio-parts') < ids.indexOf('electronics'), 'freie Kategorien alphabetisch nach Label');
  assert.equal(ids.at(-1), 'pack');

  const elec = built.find((g) => g.id === 'electronics')!;
  assert.equal(elec.label, 'Elektronik');
  assert.equal(elec.icon, 'gear');
  const audio = built.find((g) => g.id === 'audio-parts')!;
  assert.equal(audio.icon, 'packs', 'unbekanntes categoryIcon fällt auf packs zurück');
  assert.equal(resolvePluginCategory({ category: 'pack' }, ICONS), null);
});

if (failed) {
  console.log(`${failed} Test(s) fehlgeschlagen`);
  process.exit(1);
}
console.log('Alle Tests bestanden');
