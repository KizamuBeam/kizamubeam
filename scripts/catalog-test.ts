// Tests für den Katalog der Erweiterungen: bauen, signieren, Signatur und Prüfsummen prüfen, Zustände.
// Aufruf: npm run test:catalog
import './core-fixtures-env';
import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { etc, getPublicKeyAsync, signAsync } from '@noble/ed25519';
const g = globalThis as Record<string, unknown>;
const mem = new Map<string, string>([['kizamubeam.lang', 'de']]);
g.localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
const C = await import('../src/catalog');
const P = await import('../src/packs');

let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n${(e as Error).stack}`);
  }
}

const secret = etc.hexToBytes('11'.repeat(32));
const pub = etc.bytesToHex(await getPublicKeyAsync(secret));
const sign = async (text: string) => Buffer.from(await signAsync(new TextEncoder().encode(text), secret)).toString('base64');
const pack = (version: string, extra: Record<string, unknown> = {}) => JSON.stringify({
  format: 'kizamubeam-pack', id: 'de.test.katalog', version, name: { de: 'Katalogtest', en: 'Catalogue test' },
  devices: [{ name: 'Testlaser', fw: 'grbl', bedW: 300, bedH: 200 }], ...extra,
});

await test('Eingetragener Schlüssel ist leer (noch nicht eingerichtet) oder ein Ed25519-Schlüssel (hex, 32 Byte)', async () => {
  assert.match(C.CATALOG_PUBKEY, /^([0-9a-f]{64})?$/);
  if (!C.CATALOG_PUBKEY) await assert.rejects(() => C.fetchCatalog(), /keinen Schlüssel/);
});

await test('buildCatalog: Einträge mit Prüfsumme; Dateiname muss zur Kennung passen', async () => {
  const text = pack('1.0.0');
  const cat = C.parseCatalog(await C.buildCatalog([['de.test.katalog.kzp', text]], '2026-10-20T00:00:00Z'));
  assert.equal(cat.packs.length, 1);
  const e = cat.packs[0];
  assert.equal(e.sha256, await C.sha256Hex(text));
  assert.deepEqual([e.devices, e.templates, e.materials], [1, 0, 0]);
  assert.equal(e.file, 'de.test.katalog.kzp');
  await assert.rejects(() => C.buildCatalog([['falsch.kzp', text]], ''), /heißen/);
  await assert.rejects(() => C.buildCatalog([['de.test.katalog.kzp', '{']], ''), /JSON/);
});

await test('buildCatalog: alle Pakete in packs/ sind gültig', async () => {
  const dir = new URL('../packs/', import.meta.url);
  const names = readdirSync(dir).filter((f) => f.endsWith('.kzp'));
  assert.ok(names.length > 0);
  await C.buildCatalog(names.map((n) => [n, readFileSync(new URL(n, dir), 'utf8')]), '');
});

await test('verifyCatalog: echte Signatur ja, geänderter Text, falscher Schlüssel oder Unsinn nein', async () => {
  const text = await C.buildCatalog([['de.test.katalog.kzp', pack('1.0.0')]], '');
  const sig = await sign(text);
  assert.equal(await C.verifyCatalog(text, sig, pub), true);
  assert.equal(await C.verifyCatalog(text.replace('1.0.0', '9.9.9'), sig, pub), false);
  assert.equal(await C.verifyCatalog(text, sig, C.CATALOG_PUBKEY), false);
  assert.equal(await C.verifyCatalog(text, 'kaputt', pub), false);
  assert.equal(await C.verifyCatalog(text, sig, ''), false);
});

await test('buildCatalog: plugin packs carry plugin count, runtimes, protocol, code size and source', async () => {
  const { buildPluginPack } = await import('./plugin-pack.mjs');
  const text: string = buildPluginPack('plugins/hole-plate');
  const cat = C.parseCatalog(await C.buildCatalog([['org.kizamubeam.hole-plate.kzp', text]], '', { 'org.kizamubeam.hole-plate': 'https://github.com/KizamuBeam/kizamubeam/tree/main/plugins/hole-plate' }));
  const e = cat.packs[0];
  assert.equal(e.plugins, 1);
  assert.deepEqual(e.runtimes, ['wasm']);
  assert.equal(e.pluginApi, 1);
  assert.ok(e.codeSize! > 100_000);
  assert.match(e.source!, /plugins\/hole-plate$/);
  // A newer plugin protocol than this app knows: shown, but not installable
  assert.equal(C.catalogState({ ...e, minApp: undefined, pluginApi: 99 }, undefined, '9.0.0'), 'needs-app');
  assert.equal(C.catalogState({ ...e, minApp: undefined }, undefined, '9.0.0'), 'install');
  // Older catalogues without plugin fields
  const old = C.parseCatalog(JSON.stringify({ format: 'kizamubeam-catalog', packs: [{ ...e, plugins: undefined, runtimes: undefined, pluginApi: undefined, codeSize: undefined, source: 'http://x' }] }));
  assert.equal(old.packs[0].plugins, 0);
  assert.equal(old.packs[0].source, undefined);
});

await test('plugin icon and preview: files next to the catalogue, loaded with checksum and format check', async () => {
  const { buildPluginPack } = await import('./plugin-pack.mjs');
  const { png, jpegHeader, dataUrl } = await import('./test-images');
  const raw = JSON.parse(buildPluginPack('plugins/hole-plate'));
  const icon = png(64, 64);
  const preview = jpegHeader(800, 450);
  raw.plugins[0].iconImage = dataUrl(icon);
  raw.plugins[0].previewImage = dataUrl(preview, 'image/jpeg');
  const text = JSON.stringify(raw);
  const files = C.catalogImageFiles(text);
  assert.deepEqual(files.map((f) => f.file), ['org.kizamubeam.hole-plate.icon.png', 'org.kizamubeam.hole-plate.preview.jpg']);
  assert.deepEqual(Buffer.from(files[0].bytes), icon);
  const catText = await C.buildCatalog([['org.kizamubeam.hole-plate.kzp', text]], '');
  const e = C.parseCatalog(catText).packs[0];
  assert.equal(e.icon!.file, 'org.kizamubeam.hole-plate.icon.png');
  assert.equal(e.icon!.size, icon.length);
  assert.equal(e.preview!.file, 'org.kizamubeam.hole-plate.preview.jpg');
  // A pack without pictures has no entries, and broken entries are dropped
  assert.equal(C.parseCatalog(await C.buildCatalog([['de.test.katalog.kzp', pack('1.0.0')]], '')).packs[0].icon, undefined);
  const odd = C.parseCatalog(JSON.stringify({ format: 'kizamubeam-catalog', packs: [{ ...e, icon: { file: '../x.png', sha256: e.icon!.sha256 }, preview: { file: 'a.gif', sha256: e.preview!.sha256 } }] })).packs[0];
  assert.equal(odd.icon, undefined);
  assert.equal(odd.preview, undefined);
  // Loading: the right bytes give a data: URL, changed bytes or a missing file give nothing
  const served = new Map<string, Buffer>([['https://img.test/c/org.kizamubeam.hole-plate.icon.png', icon], ['https://img.test/c/org.kizamubeam.hole-plate.preview.jpg', preview]]);
  const fetched: string[] = [];
  g.fetch = async (u: string) => {
    fetched.push(u);
    const b = served.get(u);
    return { ok: !!b, status: b ? 200 : 404, arrayBuffer: async () => new Uint8Array(b ?? []).buffer };
  };
  const url = 'https://img.test/c/catalog.json';
  assert.equal(await C.fetchCatalogImage(e, 'icon', url), dataUrl(icon));
  assert.equal(await C.fetchCatalogImage(e, 'preview', url), dataUrl(preview, 'image/jpeg'));
  assert.equal(await C.fetchCatalogImage(e, 'icon', url), dataUrl(icon));
  assert.equal(fetched.length, 2, 'kept per checksum');
  const other = { ...e, icon: { ...e.icon!, sha256: 'b'.repeat(64) } };
  assert.equal(await C.fetchCatalogImage(other, 'icon', url), null, 'checksum differs');
  served.delete('https://img.test/c/org.kizamubeam.hole-plate.preview.jpg');
  assert.equal(await C.fetchCatalogImage({ ...e, preview: { ...e.preview!, sha256: 'c'.repeat(64) } }, 'preview', url), null, 'missing file');
  assert.equal(await C.fetchCatalogImage({ ...e, icon: undefined }, 'icon', url), null);
});

await test('parseCatalog: fehlerhafte Einträge fallen weg, falsches Format wird abgelehnt', () => {
  const ok = { id: 'a.b', version: '1.0.0', name: 'A', file: 'a.b.kzp', sha256: 'a'.repeat(64) };
  const cat = C.parseCatalog(JSON.stringify({ format: 'kizamubeam-catalog', packs: [ok, { ...ok, file: '../x.kzp' }, { ...ok, sha256: 'xyz' }, { ...ok, name: '' }, null] }));
  assert.equal(cat.packs.length, 1);
  assert.throws(() => C.parseCatalog('{"format":"anders","packs":[]}'), /Kein KizamuBeam-Katalog/);
});

await test('catalogState: installieren, aktualisieren, installiert, neuer installiert, App zu alt', () => {
  const e = C.parseCatalog(JSON.stringify({ format: 'kizamubeam-catalog', packs: [{ id: 'de.test.katalog', version: '1.1.0', minApp: '1.2.0', name: 'x', file: 'de.test.katalog.kzp', sha256: 'a'.repeat(64) }] })).packs[0];
  const v = (s: string) => P.parsePack(pack(s));
  assert.equal(C.catalogState(e, undefined, '1.2.1'), 'install');
  assert.equal(C.catalogState(e, v('1.0.0'), '1.2.1'), 'update');
  assert.equal(C.catalogState(e, v('1.1.0'), '1.2.1'), 'installed');
  assert.equal(C.catalogState(e, v('2.0.0'), '1.2.1'), 'newer-installed');
  assert.equal(C.catalogState(e, undefined, '1.1.9'), 'needs-app');
});

await test('fetchCatalog + fetchCatalogPack: Signatur und Prüfsumme werden geprüft', async () => {
  const text = pack('1.0.0');
  const catText = await C.buildCatalog([['de.test.katalog.kzp', text]], '');
  const files = new Map<string, string>([
    ['https://x.test/c/catalog.json', catText],
    ['https://x.test/c/catalog.json.sig', await sign(catText)],
    ['https://x.test/c/de.test.katalog.kzp', text],
  ]);
  g.fetch = async (u: string) => ({ ok: files.has(u), status: files.has(u) ? 200 : 404, text: async () => files.get(u) ?? '' });
  const cat = await C.fetchCatalog('https://x.test/c/catalog.json', pub);
  assert.equal(await C.fetchCatalogPack(cat.packs[0], 'https://x.test/c/catalog.json'), text);
  // Paket auf dem Server ausgetauscht → Prüfsumme passt nicht
  files.set('https://x.test/c/de.test.katalog.kzp', pack('1.0.0', { author: 'jemand' }));
  await assert.rejects(() => C.fetchCatalogPack(cat.packs[0], 'https://x.test/c/catalog.json'), /Prüfsumme/);
  // Katalog ausgetauscht → Signatur passt nicht
  files.set('https://x.test/c/catalog.json', catText.replace('"1.0.0"', '"1.0.1"'));
  await assert.rejects(() => C.fetchCatalog('https://x.test/c/catalog.json', pub), /Signatur/);
  files.delete('https://x.test/c/catalog.json.sig');
  await assert.rejects(() => C.fetchCatalog('https://x.test/c/catalog.json', pub), /nicht erreichbar/);
});

await test('fetchCatalog: falls back to the next mirror, packages come from the mirror that answered', async () => {
  const text = pack('1.0.0');
  const catText = await C.buildCatalog([['de.test.katalog.kzp', text]], '');
  const files = new Map<string, string>([
    ['https://bad.test/catalog.json', catText.replace('"1.0.0"', '"9.0.0"')],
    ['https://bad.test/catalog.json.sig', await sign(catText)],
    ['https://b.test/c/catalog.json', catText],
    ['https://b.test/c/catalog.json.sig', await sign(catText)],
    ['https://b.test/c/de.test.katalog.kzp', text],
  ]);
  g.fetch = async (u: string) => ({ ok: files.has(u), status: files.has(u) ? 200 : 404, text: async () => files.get(u) ?? '' });
  const cat = await C.fetchCatalog(['https://gone.test/catalog.json', 'https://bad.test/catalog.json', 'https://b.test/c/catalog.json'], pub);
  assert.equal(cat.packs[0].id, 'de.test.katalog');
  assert.equal(await C.fetchCatalogPack(cat.packs[0]), text);
  // nothing usable: a wrong signature is reported rather than "not reachable"
  await assert.rejects(() => C.fetchCatalog(['https://gone.test/catalog.json', 'https://bad.test/catalog.json'], pub), /Signatur/);
  await assert.rejects(() => C.fetchCatalog(['https://gone.test/catalog.json'], pub), /nicht erreichbar/);
});

await test('fetchCatalog: merges multiple independent catalog sources and resolves each pack from its source', async () => {
  const p1 = pack('1.0.0').replace('"de.test.katalog"', '"de.test.packs"');
  const p2 = pack('2.0.0').replace('"de.test.katalog"', '"de.test.plugins"');
  const c1 = await C.buildCatalog([['de.test.packs.kzp', p1]], '2026-01-01T00:00:00Z');
  const c2 = await C.buildCatalog([['de.test.plugins.kzp', p2]], '2026-02-01T00:00:00Z');
  const files = new Map<string, string>([
    ['https://packs.test/catalog.json', c1],
    ['https://packs.test/catalog.json.sig', await sign(c1)],
    ['https://packs.test/de.test.packs.kzp', p1],
    ['https://plugins.test/catalog.json', c2],
    ['https://plugins.test/catalog.json.sig', await sign(c2)],
    ['https://plugins.test/de.test.plugins.kzp', p2],
  ]);
  g.fetch = async (u: string) => ({ ok: files.has(u), status: files.has(u) ? 200 : 404, text: async () => files.get(u) ?? '' });
  const cat = await C.fetchCatalog(
    [
      ['https://packs.test/catalog.json'],
      ['https://plugins.test/catalog.json'],
      ['https://missing-devices.test/catalog.json'],
    ],
    pub,
  );
  assert.equal(cat.generated, '2026-02-01T00:00:00Z');
  assert.deepEqual(cat.packs.map((x) => x.id), ['de.test.packs', 'de.test.plugins']);
  assert.equal(await C.fetchCatalogPack(cat.packs[0]), p1);
  assert.equal(await C.fetchCatalogPack(cat.packs[1]), p2);
});

await test('fetchCatalogPack: meldet Lade- und Prüffortschritt über Chunks (inkl. geteiltem UTF-8) und Fallback', async () => {
  const text = pack('1.0.0', { description: 'Größe mit Umlauten: äöüß €' });
  const bytes = new TextEncoder().encode(text);
  const catText = await C.buildCatalog([['de.test.katalog.kzp', text]], '');
  const entry = C.parseCatalog(catText).packs[0];

  // Split intentionally inside a multi-byte UTF-8 sequence
  const umlautIdx = bytes.findIndex((b) => b >= 0x80);
  assert.ok(umlautIdx > 0, 'expected multi-byte UTF-8 byte');
  const parts = [bytes.slice(0, umlautIdx + 1), bytes.slice(umlautIdx + 1, umlautIdx + 8), bytes.slice(umlautIdx + 8)];

  const events: { phase: string; loaded: number; total: number }[] = [];
  g.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: {
      getReader() {
        let i = 0;
        return {
          async read() {
            if (i >= parts.length) return { done: true, value: undefined };
            return { done: false, value: parts[i++] };
          },
        };
      },
    },
    text: async () => {
      throw new Error('should read stream instead of text()');
    },
  });
  const got = await C.fetchCatalogPack(entry, 'https://x.test/c/catalog.json', (p) => events.push({ ...p }));
  assert.equal(got, text);
  assert.equal(events[0].phase, 'download');
  assert.equal(events[0].loaded, 0);
  assert.equal(events[0].total, bytes.length);
  const downloadLoaded = events.filter((e) => e.phase === 'download').map((e) => e.loaded);
  assert.equal(downloadLoaded.at(-1), bytes.length);
  for (let i = 1; i < downloadLoaded.length; i++) assert.ok(downloadLoaded[i] >= downloadLoaded[i - 1]);
  assert.deepEqual(events.at(-1), { phase: 'verify', loaded: bytes.length, total: bytes.length });

  // Older catalog entry without size: falls back to Content-Length, or 0 when absent
  const noSizeEvents: { phase: string; loaded: number; total: number }[] = [];
  g.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: (h: string) => (h.toLowerCase() === 'content-length' ? String(bytes.length) : null) },
    body: {
      getReader() {
        let sent = false;
        return {
          async read() {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: bytes };
          },
        };
      },
    },
  });
  await C.fetchCatalogPack({ ...entry, size: 0 }, 'https://x.test/c/catalog.json', (p) => noSizeEvents.push({ ...p }));
  assert.equal(noSizeEvents[0].total, 0);
  assert.equal(noSizeEvents.find((e) => e.phase === 'download' && e.loaded === bytes.length)?.total, bytes.length);

  // Unknown total (no size and no Content-Length) + text() fallback
  const fallbackEvents: { phase: string; loaded: number; total: number }[] = [];
  g.fetch = async () => ({ ok: true, status: 200, text: async () => text });
  await C.fetchCatalogPack({ ...entry, size: 0 }, 'https://x.test/c/catalog.json', (p) => fallbackEvents.push({ ...p }));
  assert.deepEqual(fallbackEvents, [
    { phase: 'download', loaded: 0, total: 0 },
    { phase: 'download', loaded: bytes.length, total: bytes.length },
    { phase: 'verify', loaded: bytes.length, total: bytes.length },
  ]);
});

await test('buildCatalog & parseCatalog: Plugin-Kategorien und freie Kategorie-Labels bleiben erhalten', async () => {
  const { createHash } = await import('node:crypto');
  const code = `globalThis.plugin = { validate: () => [], generate: () => ({ parts: [], info: [] }) };`;
  const sha = createHash('sha256').update(code, 'utf8').digest('hex');
  const p = JSON.stringify({
    format: 'kizamubeam-pack',
    formatVersion: 2,
    id: 'de.test.cats',
    version: '1.0.0',
    name: { en: 'Categorized plugin', de: 'Kategorisiertes Plugin' },
    plugins: [
      {
        id: 'de.test.cats.a',
        type: 'generator',
        api: 1,
        version: 1,
        kind: 'part',
        runtime: 'js',
        code,
        sha256: sha,
        category: 'games',
        params: [],
        texts: { en: { name: 'A' }, de: { name: 'A' } },
      },
      {
        id: 'de.test.cats.b',
        type: 'generator',
        api: 1,
        version: 1,
        kind: 'part',
        runtime: 'js',
        code,
        sha256: sha,
        category: 'audio-gear',
        params: [],
        texts: {
          en: { name: 'B', 'category.label': 'Audio Gear' },
          de: { name: 'B', 'category.label': 'Audiotechnik' },
        },
      },
    ],
  });
  const catText = await C.buildCatalog([['de.test.cats.kzp', p]], '2026-03-01T00:00:00Z');
  const parsed = C.parseCatalog(catText);
  assert.equal(parsed.packs.length, 1);
  assert.deepEqual(parsed.packs[0].categories, ['audio-gear', 'games']);
  assert.deepEqual(parsed.packs[0].categoryLabels, { 'audio-gear': { en: 'Audio Gear', de: 'Audiotechnik' } });

  // Malformed or reserved category ids in an untrusted catalog are stripped silently
  const dirty = JSON.parse(catText);
  dirty.packs[0].categories.push('pack', 'INVALID');
  const cleaned = C.parseCatalog(JSON.stringify(dirty));
  assert.deepEqual(cleaned.packs[0].categories, ['audio-gear', 'games']);
});

if (failed) {
  console.log(`\n${failed} Test(s) fehlgeschlagen`);
  process.exit(1);
}
console.log('\nAlle Tests bestanden');
