import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createAssets, plainText, cleanTags, kindOf, sourceEntry, OPENVERSE_IMAGES, PEXELS_API, PIXABAY_API, ID_RE, assetRoutes, stockTypeOk, MAX_ADD, MAX_UPLOAD } from './assets.js';
import { licenceUsable, licenceAllowed, imageMagic, STOCK_LICENCES, licenceLabel } from './licences.js';
import { assetRuleItems, brandCheckItems, elementsNaming, isPlate } from './brand-check.js';
import { createSecrets } from './voice/index.js';
import { creditsMd } from './export.js';

const root = path.resolve(import.meta.dirname, '..');
const scratch = name => { const d = path.join(root, '.test-tmp', 'assets', name + '-' + process.pid + '-' + Math.random().toString(36).slice(2, 7)); fs.mkdirSync(d, { recursive: true }); return d; };
// a few bytes that start like a PNG (the picture signature check passes)
const png = (n = 300, fill = 3) => { const b = Buffer.alloc(n, fill); b[0] = 0x89; b.write('PNG', 1, 'latin1'); return b; };
// synthetic answers in the documented shapes of the three APIs (only the fields the parsers read)
const OV = { result_count: 3, results: [
  { id: 'aaaaaaaa-1111-2222-3333-444444444444', title: 'Lake\u0007 at dawn', foreign_landing_url: 'https://example.org/p/1', url: 'https://cdn.example.org/1.jpg', thumbnail: 'https://api.example.org/thumb/1', creator: 'someone', license: 'cc0', license_version: '1.0', provider: 'example', filetype: 'jpg', width: 1200, height: 800, tags: [{ name: 'lake' }, { name: 'nature' }] },
  { id: 'bbbbbbbb-1111-2222-3333-444444444444', title: 'Hill', foreign_landing_url: 'https://example.org/p/2', url: 'https://cdn.example.org/2.png', creator: 'other', license: 'by', license_version: '4.0', provider: 'example', filetype: 'png', tags: [] },
  { id: 'cccccccc-1111-2222-3333-444444444444', title: 'NC field', foreign_landing_url: 'https://example.org/p/3', url: 'https://cdn.example.org/3.jpg', creator: 'nc', license: 'by-nc', license_version: '4.0', tags: [] },
  { id: 'dddddddd-1111-2222-3333-444444444444', title: 'Mature', url: 'https://cdn.example.org/4.jpg', license: 'cc0', mature: true, tags: [] },
] };
const PEX = { photos: [{ id: 101, width: 4000, height: 3000, url: 'https://www.pexels.example/photo/101', photographer: 'Pat', photographer_url: 'https://www.pexels.example/@pat', alt: 'Blue sea', src: { large2x: 'https://images.pexels.example/101.jpg', tiny: 'https://images.pexels.example/101t.jpg' } }] };
const PIX = { hits: [{ id: 202, pageURL: 'https://pixabay.example/photos/202', tags: 'forest, trees', previewURL: 'https://cdn.pixabay.example/202p.jpg', largeImageURL: 'https://cdn.pixabay.example/202.jpg', user: 'Kim', imageWidth: 1920, imageHeight: 1280 }] };
function mockFetch() {
  const calls = [];
  const f = async (url, opts = {}) => {
    const u = String(url); calls.push({ url: u, opts });
    if (u.startsWith(OPENVERSE_IMAGES)) return new Response(JSON.stringify(OV), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.startsWith(PEXELS_API)) return new Response(JSON.stringify(PEX), { status: 200 });
    if (u.startsWith(PIXABAY_API)) return new Response(JSON.stringify(PIX), { status: 200 });
    if (u.includes('127.0.0.1')) throw new Error('a request reached a local address');
    return new Response(png(400), { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': '400' } });
  };
  f.calls = calls; return f;
}
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
function make(dir, over = {}) {
  const secrets = createSecrets(dir, 'asset-secrets.json');
  const fetch = mockFetch();
  const rec = [];
  const a = createAssets({ assetsDir: path.join(dir, 'ws', 'assets'), dataDir: path.join(dir, 'data'), fetch, lookup: publicLookup, secrets, env: { TAKELOOP_OPENVERSE: 'on' }, sleep: async () => { },
    recordSource: (filmDir, e) => rec.push({ filmDir, e }), brandsDir: () => path.join(dir, 'ws', 'brands'), ...over });
  return { a, fetch, secrets, rec };
}
function film(dir, brand = null) {
  const f = path.join(dir, 'films', 'demo-film'); fs.mkdirSync(path.join(f, '.takeloop'), { recursive: true });
  fs.writeFileSync(path.join(f, '.takeloop', 'project.json'), JSON.stringify(brand ? { brand } : {}));
  return { id: 'f00000000001', path: f, title: 'Demo film' };
}
function brand(dir, name, rules) { const b = path.join(dir, 'ws', 'brands', name); fs.mkdirSync(b, { recursive: true }); fs.writeFileSync(path.join(b, 'brand.json'), JSON.stringify({ name, ...rules })); return b; }

test('tags and kinds are cleaned from what people type', () => {
  assert.deepEqual(cleanTags(' Logo, Product Shot;logo,\u0007x'), ['logo', 'product-shot', 'x']);
  assert.equal(kindOf('a/b/brand-logo.png'), 'logo');
  assert.equal(kindOf('x.png', ['logo']), 'logo');
  assert.equal(kindOf('x.webm'), 'video');
  assert.equal(kindOf('x.woff2'), 'font');
  assert.equal(kindOf('x.psd'), 'other');
});

test('add copies a file into the library (never moves it), dedupes by content, tags and search work', async () => {
  const dir = scratch('add'), { a } = make(dir);
  const src = path.join(dir, 'mine', 'Sunset Photo.png'); fs.mkdirSync(path.dirname(src), { recursive: true }); fs.writeFileSync(src, png());
  const r = await a.add(src, { tags: ['Sunset', 'warm'] });
  assert.ok(fs.existsSync(src), 'the original stays');
  assert.match(r.asset.id, ID_RE);
  assert.ok(r.asset.path.startsWith(path.join(dir, 'ws', 'assets', 'files')));
  assert.equal(r.asset.kind, 'image'); assert.deepEqual(r.asset.tags, ['sunset', 'warm']); assert.equal(r.asset.usable, true);
  const again = await a.add(src, { tags: ['beach'] });
  assert.deepEqual(fs.readdirSync(path.join(dir, 'ws', 'assets', 'files')).filter(n => n.endsWith('.part')), [], 'the duplicate copy is removed');
  assert.equal(again.reused, true); assert.equal(again.asset.id, r.asset.id); assert.deepEqual(again.asset.tags, ['sunset', 'warm', 'beach']);
  assert.equal(a.list({ query: 'sunset' }).length, 1);
  assert.equal(a.list({ query: 'mountain' }).length, 0);
  assert.equal(a.list({ tags: ['warm', 'beach'] }).length, 1);
  assert.equal(a.list({ kind: 'video' }).length, 0);
  assert.deepEqual(a.tag(r.asset.id, ['x', 'Y']).tags, ['x', 'y']);
  assert.throws(() => a.tag('a-zzz', []), /Unknown asset/);
  await assert.rejects(a.add(path.join(dir, 'nope.png')), /No such file/);
  const up = a.upload('drop.png', png(200, 9).toString('base64'), { tags: 'dropped' });
  assert.equal(up.asset.tags[0], 'dropped');
});

test('Openverse image search: CC0 by default, the licence filter again on our side, mature and NC hidden, cached', async () => {
  const dir = scratch('ov'), { a, fetch } = make(dir);
  const r = await a.search({ query: 'lake', sources: ['openverse'] });
  assert.equal(fetch.calls.length, 1);
  const u = new URL(fetch.calls[0].url);
  assert.equal(u.searchParams.get('license'), 'cc0');
  assert.match(fetch.calls[0].opts.headers['User-Agent'], /^TakeLoop\//);
  assert.deepEqual(r.items.map(x => x.title), ['Lake at dawn']);   // CC BY not asked for, NC never, mature never; control chars cleaned
  assert.equal(r.items[0].licence, 'cc0');
  const by = await a.search({ query: 'lake', sources: ['openverse'], license: 'by' });
  assert.deepEqual(by.items.map(x => x.licence).sort(), ['by', 'cc0']);
  assert.ok(by.items.find(x => x.licence === 'by').attribution.includes('CC BY 4.0'));
  await a.search({ query: 'lake', sources: ['openverse'] });
  assert.equal(fetch.calls.length, 2, 'the same search again comes from the cache');
  // cache-only mode: no request, and an uncached search says so
  const off = make(scratch('ov-off'), { env: { TAKELOOP_OPENVERSE: 'cache-only' } });
  const r2 = await off.a.search({ query: 'lake', sources: ['openverse'] });
  assert.equal(off.fetch.calls.length, 0); assert.equal(r2.items.length, 0); assert.match(r2.notes.join(' '), /cache-only/);
});

test('non-commercial switch shows NC results; licence rules are the shared ones', async () => {
  const dir = scratch('nc'), { a } = make(dir, { settings: () => ({ nonCommercial: true }) });
  const r = await a.search({ query: 'field', sources: ['openverse'], license: 'any' });
  assert.ok(r.items.some(x => x.licence === 'by-nc'));
  assert.equal(licenceUsable('pexels'), true); assert.equal(licenceAllowed('pixabay'), true);
  assert.equal(licenceLabel('pexels'), STOCK_LICENCES.pexels.label);
  assert.equal(licenceUsable('by-nc', false), false);
});

test('Pexels / Pixabay need the user\'s key, kept in the data folder only and never answered', async () => {
  const dir = scratch('stock'), { a, fetch, secrets } = make(dir);
  let r = await a.search({ query: 'sea', sources: ['pexels', 'pixabay'] });
  assert.equal(fetch.calls.length, 0); assert.match(r.notes.join(' '), /no Pexels key/);
  secrets.set('pexels', 'pexels-test-key-0123456789abcdef'); secrets.set('pixabay', 'pixabay-test-key-0123456789');
  r = await a.search({ query: 'sea', sources: ['pexels', 'pixabay'] });
  assert.equal(fetch.calls.find(c => c.url.startsWith(PEXELS_API)).opts.headers.Authorization, 'pexels-test-key-0123456789abcdef');
  assert.ok(fetch.calls.find(c => c.url.startsWith(PIXABAY_API)).url.includes('key=pixabay-test-key'));
  assert.deepEqual(r.items.map(x => x.source).sort(), ['pexels', 'pixabay']);
  assert.equal(r.items.find(x => x.source === 'pexels').licence, 'pexels');
  // the routes never send a key back
  const routes = [], route = (m, p, fn) => routes.push({ m, p, fn });
  assetRoutes(route, async req => req.body, { assets: a, project: () => null, secrets });
  const keysRoute = routes.find(x => x.p === '/api/assets/keys'), listRoute = routes.find(x => x.p === '/api/assets' && x.m === 'GET');
  const out = await keysRoute.fn({ body: { pexels: null } });
  assert.deepEqual(out, { keys: { pexels: false, pixabay: true } });
  const view = JSON.stringify(await listRoute.fn({}, new URL('http://x/api/assets')));
  assert.ok(!view.includes('pixabay-test-key'), 'no key in the listing');
  assert.ok(!fs.readFileSync(path.join(dir, 'asset-secrets.json'), 'utf8').includes('pexels-test-key'), 'removed key is gone');
});

test('fetch downloads once into assets/downloads with a licence record; a local address is refused', async () => {
  const dir = scratch('fetch'), { a, fetch } = make(dir);
  const r = await a.search({ query: 'lake', sources: ['openverse'], license: 'by' });
  const it = r.items.find(x => x.licence === 'by');
  const f = await a.fetchItem(it.id);
  assert.equal(f.reused, false);
  assert.ok(f.asset.path.includes(path.join('assets', 'downloads')));
  assert.equal(f.asset.licence, 'by'); assert.equal(f.asset.source, 'openverse'); assert.ok(f.asset.attribution); assert.ok(f.asset.downloadedAt);
  const n = fetch.calls.length;
  const again = await a.fetchItem(it.id);
  assert.equal(again.reused, true); assert.equal(fetch.calls.length, n, 'no second download');
  const s2 = await a.search({ query: 'lake', sources: ['openverse'], license: 'by' });
  assert.equal(s2.items.find(x => x.id === it.id).downloaded, true);
  // a result whose file points at this computer is never downloaded
  const bad = make(scratch('fetch-bad'), { lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
  await bad.a.search({ query: 'lake', sources: ['openverse'] });
  await assert.rejects(bad.a.fetchItem('openverse:aaaaaaaa-1111-2222-3333-444444444444'), /local or unusable/);
  await assert.rejects(a.fetchItem('openverse:ffffffff-0000-0000-0000-000000000000'), /search for it first/);
  assert.equal(imageMagic(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), false);
});

test('use copies into the film, records assets.json and sources.json, and says what the brand rules want', async () => {
  const dir = scratch('use'), { a, rec } = make(dir);
  brand(dir, 'acme', { forbiddenTags: ['watermark'], requiresPlate: ['product-shot'] });
  const p = film(dir, 'acme');
  const src = path.join(dir, 'in', 'shot.png'); fs.mkdirSync(path.dirname(src), { recursive: true }); fs.writeFileSync(src, png());
  const { asset } = await a.add(src, { tags: ['product-shot', 'watermark'], licence: 'CC BY 4.0', creator: 'Someone' });
  const u = await a.use(p, asset.id);
  assert.equal(u.file, 'assets/' + path.basename(asset.path));
  assert.ok(fs.existsSync(path.join(p.path, 'assets', path.basename(asset.path))));
  assert.deepEqual(u.forbidden, ['watermark']); assert.deepEqual(u.plateTags, ['product-shot']);
  const used = JSON.parse(fs.readFileSync(path.join(p.path, '.takeloop', 'assets.json'), 'utf8')).used;
  assert.equal(used.length, 1); assert.equal(used[0].id, asset.id); assert.deepEqual(used[0].tags, ['product-shot', 'watermark']);
  assert.equal(rec.length, 1); assert.equal(rec[0].e.kind, 'asset'); assert.equal(rec[0].e.license, 'CC BY 4.0');
  // used again: one record, the same file
  await a.use(p, asset.id, { plate: true });
  const used2 = JSON.parse(fs.readFileSync(path.join(p.path, '.takeloop', 'assets.json'), 'utf8')).used;
  assert.equal(used2.length, 1); assert.equal(used2[0].plate, true);
  // CREDITS.md keeps the attribution of an asset
  const md = creditsMd('Demo', [sourceEntry({ ...asset, attribution: '"shot" by Someone, CC BY 4.0' }, u.file, 'now')]);
  assert.match(md, /Credit: "shot" by Someone, CC BY 4\.0/);
  // an NC asset is refused while the non-commercial switch is off
  const nc = path.join(dir, 'in', 'nc.png'); fs.writeFileSync(nc, png(310, 5));
  const ncA = (await a.add(nc, { licence: 'CC BY-NC 4.0' })).asset;
  assert.equal(ncA.usable, false);
  await assert.rejects(a.use(p, ncA.id), /non-commercial/);
});

test('tl_check brand rules: a forbidden-tag asset fails, a requiresPlate asset without the plate marker warns', async () => {
  const dir = scratch('rules'), { a } = make(dir);
  const bdir = path.join(dir, 'ws', 'brands');
  brand(dir, 'acme', { forbiddenTags: ['watermark'], requiresPlate: ['product-shot'] });
  const p = film(dir, 'acme');
  const mk = async (name, tags) => { const f = path.join(dir, 'in', name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, png(300 + name.length, name.length)); return (await a.add(f, { tags })).asset; };
  const bad = await mk('stock.png', ['watermark']), shot = await mk('icon.png', ['product-shot']), fine = await mk('sky.png', ['sky']);
  for (const x of [bad, shot, fine]) await a.use(p, x.id);
  const idx = id => a.get(id);
  const html = name => fs.writeFileSync(path.join(p.path, 'index.html'), name);
  html(`<html><body><div class="full"><img src="assets/${path.basename(shot.path)}"></div><img src="assets/${path.basename(fine.path)}"></body></html>`);
  let items = brandCheckItems(p, { brand: 'acme' }, { brandsDir: bdir, metaDir: path.join(p.path, '.takeloop'), assetIndex: idx });
  const get = id => items.find(i => i.id === id);
  assert.equal(get('brand-asset-forbidden').status, 'fail');
  assert.match(get('brand-asset-forbidden').detail, /watermark/);
  assert.equal(get('brand-asset-plate').status, 'warn');
  // the plate marker on the element around it: pass
  html(`<html><body><figure data-tl-plate><img src="assets/${path.basename(shot.path)}"></figure></body></html>`);
  items = brandCheckItems(p, { brand: 'acme' }, { brandsDir: bdir, metaDir: path.join(p.path, '.takeloop'), assetIndex: idx });
  assert.equal(items.find(i => i.id === 'brand-asset-plate').status, 'pass');
  // not in the HTML (added from script): the use record's plate:true declares it
  html('<html><body><canvas></canvas></body></html>');
  items = brandCheckItems(p, { brand: 'acme' }, { brandsDir: bdir, metaDir: path.join(p.path, '.takeloop'), assetIndex: idx });
  assert.equal(items.find(i => i.id === 'brand-asset-plate').status, 'warn');
  await a.use(p, shot.id, { plate: true });
  items = brandCheckItems(p, { brand: 'acme' }, { brandsDir: bdir, metaDir: path.join(p.path, '.takeloop'), assetIndex: idx });
  assert.equal(items.find(i => i.id === 'brand-asset-plate').status, 'pass');
  // a tag added in the library after the film used the asset still counts
  a.tag(fine.id, ['sky', 'watermark']);
  items = assetRuleItems(p, 'acme', ['watermark'], [], { metaDir: path.join(p.path, '.takeloop'), assetIndex: idx, html: [] });
  assert.match(items[0].detail, /uses 2/);
  // and a tag removed in the library no longer counts (the library's current tags win over the ones saved at use)
  a.tag(fine.id, ['sky']);
  items = assetRuleItems(p, 'acme', ['watermark'], [], { metaDir: path.join(p.path, '.takeloop'), assetIndex: idx, html: [] });
  assert.match(items[0].detail, /uses 1/); assert.doesNotMatch(items[0].detail, /sky/);
  a.tag(fine.id, ['sky', 'watermark']);
  // the film's copy removed (the asset replaced): no longer counted
  fs.rmSync(path.join(p.path, ...a.usedOf(p).find(u => u.id === bad.id).file.split('/')));
  items = assetRuleItems(p, 'acme', ['watermark'], [], { metaDir: path.join(p.path, '.takeloop'), assetIndex: idx, html: [] });
  assert.match(items[0].detail, /uses 1/);
  // helpers
  assert.equal(isPlate('<div data-plate>'), true); assert.equal(isPlate('<div class="card plate">'), true); assert.equal(isPlate('<div class="plateau">'), false);
  assert.equal(elementsNaming('<div style="background:url(assets/x.png)"></div><script>"x.png"</script>', 'x.png').length, 1);
});

test('Openverse results that could never be downloaded (SVG, TIFF) are left out; a cached one is refused before any request', async () => {
  const dir = scratch('ov-types');
  const ov = { results: [
    { id: 'eeeeeeee-1111-2222-3333-444444444444', title: 'Map outline', url: 'https://cdn.example.org/map.svg', license: 'cc0', filetype: 'svg', tags: [] },
    { id: 'ffffffff-1111-2222-3333-444444444444', title: 'Scan', url: 'https://cdn.example.org/scan.tif', license: 'cc0', filetype: 'tiff', tags: [] },
    { id: 'abababab-1111-2222-3333-444444444444', title: 'No type, svg file', url: 'https://cdn.example.org/x.svg', license: 'cc0', tags: [] },
    { id: '12121212-1111-2222-3333-444444444444', title: 'Photo', url: 'https://cdn.example.org/ok.jpg', license: 'cc0', filetype: 'jpg', tags: [] },
    { id: '34343434-1111-2222-3333-444444444444', title: 'Photo without type', url: 'https://cdn.example.org/ok', license: 'cc0', tags: [] },
  ] };
  const calls = [];
  const { a } = make(dir, { fetch: async url => { calls.push(String(url)); return new Response(JSON.stringify(ov), { status: 200 }); } });
  const r = await a.search({ query: 'outline', sources: ['openverse'] });
  assert.deepEqual(r.items.map(x => x.title).sort(), ['Photo', 'Photo without type']);
  assert.equal(stockTypeOk({ filetype: 'webp' }), true); assert.equal(stockTypeOk({ filetype: 'svg' }), false); assert.equal(stockTypeOk({ fileUrl: 'https://x.example/a.tiff' }), false);
  const n = calls.length;
  await assert.rejects(a.fetchItem('openverse:eeeeeeee-1111-2222-3333-444444444444'), e => e.code === 415 && /PNG, JPEG, GIF and WebP/.test(e.message));
  assert.equal(calls.length, n, 'no download was tried');
});

test('the online search cache drops the items no kept search names', async () => {
  const dir = scratch('ov-cache'), { a } = make(dir);
  const f = path.join(dir, 'data', 'asset-search-cache.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ searches: {}, items: { 'openverse:99999999-0000-0000-0000-000000000000': { id: 'openverse:99999999-0000-0000-0000-000000000000', title: 'orphan' } } }));
  await a.search({ query: 'lake', sources: ['openverse'], license: 'by' });
  const c = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(c.items['openverse:99999999-0000-0000-0000-000000000000'], undefined, 'the orphan item is gone');
  const named = new Set(Object.values(c.searches).flatMap(s => s.ids));
  assert.ok(Object.keys(c.items).length > 0 && Object.keys(c.items).every(id => named.has(id)));
});

test('add streams big files (hash = stored bytes), an SVG gets no thumbnail URL, a name clash in the film gets a new name', async () => {
  const dir = scratch('stream'), { a } = make(dir);
  const big = path.join(dir, 'in', 'clip.mp4'); fs.mkdirSync(path.dirname(big), { recursive: true });
  const buf = crypto.randomBytes(3 * 1024 * 1024 + 123); fs.writeFileSync(big, buf);
  const r = await a.add(big);
  assert.equal(r.asset.size, buf.length);
  assert.equal(r.asset.sha1, crypto.createHash('sha1').update(buf).digest('hex'));
  assert.ok(fs.readFileSync(r.asset.path).equals(buf), 'the stored file is the hashed one');
  assert.ok(MAX_ADD <= 2 ** 31 - 1, 'below what readFileSync could ever be asked for');
  // a dropped file arrives base64 in JSON: the largest one allowed stays under the hub's 50 MB body limit
  assert.ok(Math.ceil(MAX_UPLOAD / 3) * 4 + 4096 < 50 << 20);
  const svg = path.join(dir, 'in', 'logo-mark.svg'); fs.writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const s = await a.add(svg);
  assert.equal(s.asset.kind, 'logo'); assert.equal(s.asset.thumb, null);
  assert.match(r.asset.thumb, /^\/api\/assets\/a-[0-9a-f]{10}\/thumb\?v=/);
  assert.equal(a.list().find(x => x.id === s.asset.id).thumb, null);
  // in the film: a different file already has that name → <name>_2
  const p = film(dir);
  fs.mkdirSync(path.join(p.path, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(p.path, 'assets', path.basename(r.asset.path)), 'another file');
  const u = await a.use(p, r.asset.id);
  assert.match(u.file, /_2\.mp4$/);
  assert.ok(fs.readFileSync(u.path).equals(buf));
  const again = await a.use(p, r.asset.id);
  assert.equal(again.file, u.file, 'used again: the same copy');
});

test('an asset whose stored file was removed is restored by adding (or fetching) the same content again', async () => {
  const dir = scratch('restore'), { a } = make(dir);
  const src = path.join(dir, 'in', 'green.png'); fs.mkdirSync(path.dirname(src), { recursive: true }); fs.writeFileSync(src, png(500, 7));
  const first = await a.add(src, { tags: ['green'] });
  fs.rmSync(first.asset.path);
  const p = film(dir);
  await assert.rejects(a.use(p, first.asset.id), /not there any more/);
  const again = await a.add(src, { tags: ['plant'] });
  assert.equal(again.reused, false); assert.equal(again.restored, true);
  assert.equal(again.asset.id, first.asset.id, 'the same asset (id, record) works again');
  assert.ok(fs.existsSync(again.asset.path)); assert.deepEqual(again.asset.tags, ['green', 'plant']);
  assert.equal((await a.use(p, first.asset.id)).file, 'assets/' + path.basename(again.asset.path));
  assert.equal((await a.add(src)).reused, true, 'with its file back it is reused as before');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'ws', 'assets', 'files')).filter(f => f.endsWith('.part')), []);
  // a downloaded stock picture: fetched again, from the library's own record when the search cache forgot it
  await a.search({ query: 'lake', sources: ['openverse'], license: 'by' });
  const id = 'openverse:bbbbbbbb-1111-2222-3333-444444444444';
  const d = await a.fetchItem(id);
  fs.rmSync(d.asset.path);
  fs.writeFileSync(path.join(dir, 'data', 'asset-search-cache.json'), JSON.stringify({ searches: {}, items: {} }));
  const { a: b } = make(dir);   // a fresh instance: reads the emptied cache
  const d2 = await b.fetchItem(id);
  assert.equal(d2.reused, false); assert.equal(d2.restored, true); assert.equal(d2.asset.id, d.asset.id);
  assert.ok(fs.existsSync(d2.asset.path));
  assert.equal((await b.fetchItem(id)).reused, true);
});

test('an index entry or a film record naming a file outside the library / the film is never served or copied', async () => {
  const dir = scratch('outside'), { a } = make(dir);
  fs.writeFileSync(path.join(dir, 'secret.png'), png());
  const src = path.join(dir, 'in', 'ok.png'); fs.mkdirSync(path.dirname(src), { recursive: true }); fs.writeFileSync(src, png(320, 9));
  const ok = await a.add(src);
  const idx = path.join(dir, 'ws', 'assets', 'index.json'), j = JSON.parse(fs.readFileSync(idx, 'utf8'));
  const base = { ...j.items[ok.asset.id] };
  j.items['a-1111111111'] = { ...base, id: 'a-1111111111', sha1: '1'.repeat(40), file: '../../secret.png' };
  j.items['a-2222222222'] = { ...base, id: 'a-2222222222', sha1: '2'.repeat(40), file: 'files/..\\..\\secret.png' };
  j.items['a-3333333333'] = { ...base, id: 'a-3333333333', sha1: '3'.repeat(40), file: 'files/..' };
  fs.writeFileSync(idx, JSON.stringify(j));
  for (const id of ['a-1111111111', 'a-2222222222', 'a-3333333333']) {
    assert.throws(() => a.need(id), e => e.code === 404);
    await assert.rejects(a.use(film(dir), id), e => e.code === 404);
    await assert.rejects(a.thumb(id), e => e.code === 404);
  }
  assert.deepEqual(a.list().map(x => x.id), [ok.asset.id], 'the bad entries are not listed');
  // the route answers 404 (never the file outside)
  const routes = {}; assetRoutes((m, p, fn) => { routes[m + ' ' + p] = fn; }, async () => ({}), { assets: a, project: () => null, secrets: null });
  const res = { writeHead() { throw new Error('nothing may be served'); }, end() { } };
  assert.throws(() => routes['GET /api/assets/:id/file'](null, new URL('http://x/'), { id: 'a-2222222222' }, res), e => e.code === 404);
  // a film's assets.json whose earlier use names a file outside <film>/assets: a fresh copy in assets/ instead
  const p = film(dir);
  fs.writeFileSync(path.join(p.path, 'notes.png'), png(320, 9));
  fs.writeFileSync(path.join(p.path, '.takeloop', 'assets.json'), JSON.stringify({ version: 1, used: [{ id: ok.asset.id, file: 'notes.png' }] }));
  const u = await a.use(p, ok.asset.id);
  assert.match(u.file, /^assets\//);
});

test('stock tag filter and titles: multi-word tags match, HTML in Openverse titles is plain text (also in a cached answer)', async () => {
  const dir = scratch('ov-html');
  const ov = { results: [
    { id: '56565656-1111-2222-3333-444444444444', title: "<div class='fn'> <div style='font-weight:bold;display:inline-block;'><div style='display:inline-block' dir='ltr' lang='en'><i>A Synthetic Lake &amp; Hill <span class='x'><a href='https://example.org/e'><img alt='Edit'></a></span></i></div></div><div style='display: none;'>title QS:P1476,en:'A Synthetic Lake <span>x</span>'</div> <div style='display: none;'>label QS:Len,'A Synthetic Lake'</div></div>",
      url: 'https://cdn.example.org/s.jpg', foreign_landing_url: 'https://example.org/p/s', license: 'by', license_version: '4.0', creator: '<a href="https://example.org/u">Some One</a>', provider: 'example', filetype: 'jpg', tags: [{ name: 'sample tag' }, { name: 'lake' }] },
    { id: '78787878-1111-2222-3333-444444444444', title: "<span class='x'>Cut short <span class='mw-va", url: 'https://cdn.example.org/t.jpg', license: 'by', filetype: 'jpg', tags: [] },
  ] };
  const fetch = async url => (String(url).startsWith(OPENVERSE_IMAGES) ? new Response(JSON.stringify(ov), { status: 200 }) : new Response(png(400), { status: 200, headers: { 'content-type': 'image/jpeg' } }));
  const { a } = make(dir, { fetch });
  const r = await a.search({ query: 'synthetic', license: 'by', sources: ['openverse'], tags: ['sample tag'] });
  assert.deepEqual(r.items.map(x => x.title), ['A Synthetic Lake & Hill']);
  assert.equal(plainText('It&#39;s &#x27;a&#x27; &lt;b&gt; <b>x</b> &bogus;'), "It's 'a' <b> x &bogus;");
  assert.equal(r.items[0].creator, 'Some One');
  assert.ok(!/[<>]/.test(r.items[0].attribution) && r.items[0].attribution.startsWith('"A Synthetic Lake & Hill" by Some One'), r.items[0].attribution);
  assert.equal((await a.search({ query: 'synthetic', license: 'by', sources: ['openverse'], tags: ['Sample-Tag', 'lake'] })).items.length, 1);
  assert.equal((await a.search({ query: 'synthetic', license: 'by', sources: ['openverse'] })).items.find(x => x.id.startsWith('openverse:7878')).title, 'Cut short');
  // an answer cached before this fix (raw markup in the title): tidied when read
  const cf = path.join(dir, 'data', 'asset-search-cache.json'), c = JSON.parse(fs.readFileSync(cf, 'utf8'));
  for (const it of Object.values(c.items)) { it.title = ov.results.find(x => it.id.endsWith(x.id)).title; it.attribution = `"${it.title}" by x`; }
  fs.writeFileSync(cf, JSON.stringify(c));
  const { a: b } = make(dir, { fetch, env: { TAKELOOP_OPENVERSE: 'cache-only' } });
  const r2 = await b.search({ query: 'synthetic', license: 'by', sources: ['openverse'] });
  assert.ok(r2.items.length === 2 && r2.items.every(x => !/[<>]/.test(x.title + x.attribution)));
  const { a: c2 } = make(dir, { fetch });
  const f = await c2.fetchItem('openverse:56565656-1111-2222-3333-444444444444');
  assert.equal(f.asset.name, 'A Synthetic Lake & Hill');
  assert.ok(!/div|style/.test(path.basename(f.asset.path)), path.basename(f.asset.path));
});

test('a real-shaped Flickr result: accented title gives a clean file name; a refusing host is named and nothing is added', async () => {
  const dir = scratch('flickr');
  const ans = { result_count: 1, results: [{ id: '99999999-1111-4222-8333-444444444444', title: 'Mountain Lake @Grönklitt', foreign_landing_url: 'https://www.flickr.example/photos/x/1', url: 'https://live.staticflickr.example/1/1_b.jpg', creator: 'someone', license: 'cc0', license_version: '1.0', provider: 'flickr', source: 'flickr', filetype: null, width: 1024, height: 683, tags: [] }] };
  let refuse = false;
  const fetch = async u => (String(u).startsWith(OPENVERSE_IMAGES) ? new Response(JSON.stringify(ans), { status: 200 })
    : refuse ? new Response(null, { status: 403 }) : new Response(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 1)]), { status: 200, headers: { 'content-type': 'image/jpeg' } }));
  const { a } = make(dir, { fetch });
  await a.search({ query: 'mountain lake', sources: ['openverse'] });
  refuse = true;
  await assert.rejects(a.fetchItem('openverse:99999999-1111-4222-8333-444444444444'), /live\.staticflickr\.example answered 403 \(it refused the download\)/);
  assert.equal(a.list({}).length, 0, 'nothing added to the library');
  refuse = false;
  const f = await a.fetchItem('openverse:99999999-1111-4222-8333-444444444444');
  assert.match(path.basename(f.asset.path), /^openverse-mountain-lake-gronklitt-[0-9a-z]+-[0-9a-f]{8}\.jpg$/);
});
