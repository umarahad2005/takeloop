import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createSoundSources, licenceParam, licenceAllowed, attributionText, privateHost, readLibraryIndex, matchScore, USER_AGENT, OPENVERSE_API, normLicence, licenceUsable, readCapped, audioMagic, audioExt, slug, blockedIp, okDownloadUrl } from './sound-sources.js';

const root = path.resolve(import.meta.dirname, '..');
const scratch = name => { const d = path.join(root, '.test-tmp', 'sound-sources', name + '-' + process.pid + '-' + Math.random().toString(36).slice(2, 7)); fs.mkdirSync(d, { recursive: true }); return d; };
// a synthetic Openverse answer in the API's documented shape (fields the parser reads)
const OV = (n = 3) => ({ result_count: n, page_count: 1, page_size: 20, page: 1, results: [
  { id: 'aaaaaaaa-1111-2222-3333-444444444444', title: 'Whoosh\u0007 fast', foreign_landing_url: 'https://example.org/sounds/1', url: 'https://cdn.example.org/1.mp3', creator: 'someone', creator_url: 'https://example.org/u/someone', license: 'cc0', license_version: '1.0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/', provider: 'freesound', source: 'freesound', category: 'sound_effect', filetype: 'mp3', duration: 1200, tags: [{ name: 'whoosh' }, { name: 'transition' }] },
  { id: 'bbbbbbbb-1111-2222-3333-444444444444', title: 'Swish by', foreign_landing_url: 'https://example.org/sounds/2', url: 'https://cdn.example.org/2.wav', creator: 'other', license: 'by', license_version: '4.0', provider: 'freesound', source: 'freesound', category: 'sound_effect', filetype: 'wav', duration: 800, tags: [{ name: 'swish' }] },
  { id: 'cccccccc-1111-2222-3333-444444444444', title: 'NC whoosh', foreign_landing_url: 'https://example.org/sounds/3', url: 'https://cdn.example.org/3.mp3', creator: 'nc', license: 'by-nc', license_version: '4.0', category: 'sound_effect', filetype: 'mp3', duration: 900, tags: [] },
].slice(0, n) });
// n bytes that start like an MP3 file (ID3 tag), so the audio signature check passes
const mp3 = (n = 2000, fill = 7) => { const b = Buffer.alloc(n, fill); b.write('ID3', 0, 'latin1'); return b; };
const audioRes = (buf, headers = {}) => new Response(buf, { status: 200, headers: { 'content-type': 'audio/mpeg', ...headers } });
function mockFetch(answers = {}) {
  const calls = [];
  const f = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const u = String(url);
    if (u.startsWith(OPENVERSE_API)) return { ok: true, status: 200, url: u, json: async () => answers.search || OV() };
    if (answers.redirect && !u.includes('127.0.0.1')) return new Response(null, { status: 302, headers: { location: answers.redirect } });
    if (u.includes('127.0.0.1')) throw new Error('a request reached a local address');
    return audioRes(mp3(2000), { 'content-length': '2000' });
  };
  f.calls = calls;
  return f;
}
// DNS answers for the tests (never a real lookup): every name is public unless the test says otherwise
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const make = (dir, over = {}) => {
  const settings = { localFolders: [], nonCommercial: false, ...(over.settings || {}) };
  const sleeps = [];
  const s = createSoundSources({ fetch: over.fetch || mockFetch(), settings: () => settings, soundsDir: () => path.join(dir, 'sounds'), cacheDir: path.join(dir, 'cache'), libDir: () => path.join(dir, 'lib'), sfxDir: path.join(dir, 'sfx'), env: over.env || {}, run: over.run || null, sleep: async ms => { sleeps.push(ms); }, lookup: over.lookup || publicLookup });
  return { s, settings, sleeps };
};

test('licences: CC0 by default; BY allowed with attribution; NC/ND only for a non-commercial project', () => {
  assert.deepEqual(licenceParam(), ['cc0']);
  assert.deepEqual(licenceParam('by'), ['cc0', 'pdm', 'by', 'by-sa']);
  assert.ok(!licenceParam('any').some(c => /nc|nd|sampling/.test(c)), 'any hides NC/ND without the switch');
  assert.ok(licenceParam('any', true).includes('by-nc'));
  assert.equal(licenceAllowed('by-nd'), false); assert.equal(licenceAllowed('by-nd', true), true); assert.equal(licenceAllowed('unknown', true), false);
  assert.equal(attributionText({ title: 'T', creator: 'C', licence: 'by', licenceVersion: '4.0', url: 'https://x.org/1', provider: 'freesound' }), '"T" by C (freesound), CC BY 4.0 – https://x.org/1');
});

test('openverse search: query + licence sent (no category) with a generic User-Agent; results parsed, cleaned and filtered', async () => {
  const dir = scratch('search'), fetch = mockFetch(), { s } = make(dir, { fetch });
  const r = await s.search({ query: 'whoosh', kind: 'sfx', sources: ['openverse'] });
  assert.equal(fetch.calls.length, 1);
  const u = new URL(fetch.calls[0].url);
  assert.equal(u.origin + u.pathname, OPENVERSE_API.replace(/\/$/, '/'));
  assert.equal(u.searchParams.get('q'), 'whoosh'); assert.equal(u.searchParams.get('license'), 'cc0'); assert.equal(u.searchParams.get('category'), null, 'kind is filtered locally');
  assert.equal(fetch.calls[0].opts.headers['User-Agent'], USER_AGENT);
  assert.ok(!/@|\\|\/Users\/|home/i.test(JSON.stringify(fetch.calls[0])), 'nothing personal in the request');
  // the mock answers every licence: only CC0 stays (the filter applies on our side too)
  assert.deepEqual(r.items.map(i => i.licence), ['cc0']);
  const it = r.items[0];
  assert.equal(it.title, 'Whoosh fast', 'control characters removed');
  assert.equal(it.duration, 1.2); assert.deepEqual(it.tags, ['whoosh', 'transition']); assert.equal(it.kind, 'sfx');
  assert.match(it.attribution, /"Whoosh fast" by someone \(freesound\), CC0/);
  const by = await s.search({ query: 'whoosh', license: 'by', sources: ['openverse'] });
  assert.deepEqual(by.items.map(i => i.licence).sort(), ['by', 'cc0']);
});

test('openverse: cached answers make no new request; rate limit waits between requests; cache-only mode', async () => {
  const dir = scratch('cache'), fetch = mockFetch(), { s, sleeps } = make(dir, { fetch });
  await s.search({ query: 'pop', sources: ['openverse'] });
  await s.search({ query: 'pop', sources: ['openverse'] });
  assert.equal(fetch.calls.length, 1, 'second search from the cache');
  await s.search({ query: 'riser', sources: ['openverse'] });
  assert.equal(fetch.calls.length, 2);
  assert.ok(sleeps.length === 1 && sleeps[0] > 0 && sleeps[0] <= 1500, 'waited before the second request');
  assert.ok(fs.existsSync(path.join(dir, 'cache', 'openverse-cache.json')));
  const f2 = mockFetch(), c = make(dir, { fetch: f2, env: { TAKELOOP_OPENVERSE: 'cache-only' } }).s;
  assert.equal((await c.search({ query: 'pop', sources: ['openverse'] })).items.length, 1, 'cached search answered from disk');
  const miss = await c.search({ query: 'boom', sources: ['openverse'] });
  assert.equal(miss.items.length, 0); assert.match(miss.notes.join(' '), /cache-only/);
  assert.equal(f2.calls.length, 0, 'cache-only never fetches');
});

test('fetch: downloads once into sounds/downloads with a licence record, reused; local addresses refused', async () => {
  const dir = scratch('fetch'), fetch = mockFetch(), { s } = make(dir, { fetch });
  const r = await s.search({ query: 'whoosh', sources: ['openverse'] });
  const got = await s.fetchItem(r.items[0].id);
  assert.ok(got.file.startsWith(path.join(dir, 'sounds', 'downloads')));
  assert.match(path.basename(got.file), /^openverse-whoosh-fast-aaaaaaaa111122223333444444444444\.mp3$/);
  assert.equal(fs.statSync(got.file).size, 2000);
  const lic = JSON.parse(fs.readFileSync(path.join(dir, 'sounds', 'licences.json'), 'utf8'));
  const rec = lic.items['downloads/' + path.basename(got.file)];
  assert.equal(rec.source, 'openverse'); assert.equal(rec.licence, 'cc0'); assert.equal(rec.creator, 'someone'); assert.equal(rec.url, 'https://example.org/sounds/1');
  assert.ok(rec.attribution && rec.downloadedAt && rec.sha1);
  const n = fetch.calls.length;
  const again = await s.fetchItem(r.items[0].id);
  assert.equal(again.reused, true); assert.equal(fetch.calls.length, n, 'no second download');
  assert.equal((await s.search({ query: 'whoosh', sources: ['openverse'] })).items[0].downloaded, true);
  // an unknown id never reaches the detail endpoint
  await assert.rejects(s.fetchItem('openverse:zzzz'), e => e.code === 404);
  assert.equal(fetch.calls.length, n);
  // a download redirected to this computer is refused
  const bad = make(scratch('redir'), { fetch: mockFetch({ redirect: 'http://127.0.0.1:7810/api' }) }).s;
  const rr = await bad.search({ query: 'whoosh', sources: ['openverse'] });
  await assert.rejects(bad.fetchItem(rr.items[0].id), /redirected to a local/);
  // a redirect to another public host is followed (manual hops)
  const hop = mockFetch({ redirect: 'https://cdn2.example.org/x.mp3' }), ok = make(scratch('hop'), { fetch: async (url, o) => (String(url).startsWith('https://cdn2.') ? audioRes(mp3(500, 1)) : hop(url, o)) }).s;
  const hr = await ok.search({ query: 'whoosh', sources: ['openverse'] });
  assert.equal(fs.statSync((await ok.fetchItem(hr.items[0].id)).file).size, 500);
  for (const h of ['localhost', '127.0.0.1', '10.0.0.2', '192.168.1.1', '172.20.0.1', '::1', 'fe80::1', 'printer.local']) assert.ok(privateHost(h), h);
  assert.ok(!privateHost('cdn.example.org'));
});

test('local folders: library.json index (tags, licence) or a scan; NC entries hidden; ids resolve to the file', async () => {
  const dir = scratch('local'), a = path.join(dir, 'libA'), b = path.join(dir, 'libB');
  for (const f of ['fx/whoosh_short.wav', 'fx/pop1.wav', 'fx/nc.wav']) { fs.mkdirSync(path.dirname(path.join(a, f)), { recursive: true }); fs.writeFileSync(path.join(a, f), 'x'); }
  fs.writeFileSync(path.join(a, 'library.json'), JSON.stringify({ sounds: [
    { file: 'fx/whoosh_short.wav', name: 'Air swipe', tags: 'whoosh, transition', license: 'CC0', duration: 0.6 },
    { file: 'fx/pop1.wav', title: 'Bubble', tags: ['pop'], kind: 'sfx' },
    { file: 'fx/nc.wav', title: 'NC whoosh', license: 'by-nc' },
    { file: '../outside.wav', title: 'escape' },
  ] }));
  fs.mkdirSync(path.join(b, 'Risers'), { recursive: true }); fs.writeFileSync(path.join(b, 'Risers', 'big rise.mp3'), 'x'); fs.writeFileSync(path.join(b, 'notes.txt'), 'x');
  const idx = readLibraryIndex(a);
  assert.equal(idx.length, 3, 'the path out of the folder is dropped');
  assert.deepEqual(idx[0].tags, ['whoosh', 'transition']); assert.equal(idx[0].licence, 'cc0');
  const { s, settings } = make(dir, { settings: { localFolders: [a, b] } });
  const w = await s.search({ query: 'whoosh', sources: ['local'] });
  assert.deepEqual(w.items.map(i => i.title), ['Air swipe'], 'NC hidden, tags searched');
  const r = await s.search({ query: 'rise', sources: ['local'] });
  assert.equal(r.items[0].title, 'big rise'); assert.deepEqual(r.items[0].tags, ['Risers']);
  const got = await s.fetchItem(r.items[0].id);
  assert.equal(got.file, path.join(b, 'Risers', 'big rise.mp3'));
  assert.ok(s.knownFile(got.file)); assert.ok(!s.knownFile(path.join(dir, 'elsewhere.wav')));
  settings.nonCommercial = true;
  assert.equal((await s.search({ query: 'whoosh', license: 'any', sources: ['local'] })).items.length, 2);
  await assert.rejects(s.fetchItem('local:0:../outside.wav'), e => e.code === 404);
});

test('earshot is detected, never installed; sources list says what is there', async () => {
  const dir = scratch('earshot'), seen = [];
  const run = async (cmd, args) => { seen.push([cmd, ...args].join(' ')); return cmd === 'python' ? { code: 0, stdout: '' } : { code: 1, stdout: '' }; };
  const { s } = make(dir, { run });
  const list = await s.list();
  const e = list.find(x => x.id === 'earshot');
  assert.equal(e.ok, true); assert.match(e.note, /Python module/);
  assert.ok(seen.every(c => !/pip|install/.test(c)), 'nothing installed');
  assert.deepEqual(list.map(x => x.id), ['openverse', 'local', 'library', 'earshot']);
  const none = make(scratch('earshot2'), { run: async () => ({ code: 1 }) }).s;
  assert.equal((await none.list()).find(x => x.id === 'earshot').ok, false);
  assert.ok(matchScore('soft impact', 'Soft Impact low') > 0); assert.equal(matchScore('riser', 'whoosh'), 0);
});

// ---------- reviewer findings (Phase 9 review)
test('licence text as people write it: version stripped, long names mapped; an unknown licence is not allowed in a commercial film', () => {
  const n = v => { const r = normLicence(v); return [r.code, r.version]; };
  assert.deepEqual(n('CC BY-NC 4.0'), ['by-nc', '4.0']);
  assert.deepEqual(n('CC BY 4.0'), ['by', '4.0']);
  assert.deepEqual(n('CC-BY-NC-ND'), ['by-nc-nd', null]);
  assert.deepEqual(n('Attribution-NonCommercial'), ['by-nc', null]);
  assert.deepEqual(n('Attribution-NoDerivatives 4.0 International'), ['by-nd', '4.0']);
  assert.deepEqual(n('Attribution-ShareAlike'), ['by-sa', null]);
  assert.deepEqual(n('CC0 1.0'), ['cc0', '1.0']);
  assert.deepEqual(n('Public Domain'), ['pdm', null]);
  assert.deepEqual(n('by-nc'), ['by-nc', null]);
  assert.deepEqual(n('nc-sampling+'), ['nc-sampling+', null]);
  assert.equal(n('Royalty free (bought)')[0], 'royalty free (bought)', 'unknown text kept as it is');
  assert.equal(licenceUsable('royalty free (bought)'), false, 'unknown: not in a commercial film');
  assert.equal(licenceUsable('royalty free (bought)', true), true, 'unknown: allowed in a non-commercial project');
  assert.equal(licenceUsable(null), true, 'no licence written = the user\'s own sound');
  assert.equal(licenceUsable('by-nc-4.0'), false, 'an unnormalised NC code is never allowed by accident');
});

test('local library.json: NC licences written with a version or long name stay hidden and cannot be fetched; CC BY gets an attribution', async () => {
  const dir = scratch('nc-local'), a = path.join(dir, 'zaps');
  fs.mkdirSync(a, { recursive: true });
  for (const f of ['a.wav', 'b.wav', 'c.wav', 'd.wav', 'e.wav']) fs.writeFileSync(path.join(a, f), 'x');
  fs.writeFileSync(path.join(a, 'library.json'), JSON.stringify([
    { file: 'a.wav', name: 'zap one', license: 'by-nc', tags: ['zap'] },
    { file: 'b.wav', name: 'zap two', license: 'CC BY-NC 4.0', creator: 'Someone', tags: ['zap'] },
    { file: 'c.wav', name: 'zap three', license: 'CC-BY-NC-ND', tags: ['zap'] },
    { file: 'd.wav', name: 'zap four', license: 'CC BY 4.0', creator: 'Maker', tags: ['zap'] },
    { file: 'e.wav', name: 'zap five', license: 'Attribution-NonCommercial', tags: ['zap'] },
  ]));
  const { s, settings } = make(dir, { settings: { localFolders: [a] } });
  const r = await s.search({ query: 'zap', license: 'by', sources: ['local'] });
  assert.deepEqual(r.items.map(i => i.title), ['zap four'], 'only the CC BY sound');
  assert.equal(r.items[0].licence, 'by'); assert.equal(r.items[0].licenceVersion, '4.0');
  assert.match(r.items[0].attribution, /"zap four" by Maker, CC BY 4\.0/);
  await assert.rejects(s.fetchItem('local:0:b.wav'), e => e.code === 403);
  await assert.rejects(s.fetchItem('local:0:e.wav'), e => e.code === 403);
  const ok = await s.fetchItem('local:0:d.wav');
  assert.equal(ok.record.licence, 'by'); assert.match(ok.record.attribution, /CC BY 4\.0/);
  assert.deepEqual(s.offline().map(i => i.title), ['zap four'], 'autosfx never picks an NC sound');
  assert.throws(() => s.checkFile(path.join(a, 'b.wav')), e => e.code === 403, 'a path gets the same check');
  settings.nonCommercial = true;
  assert.equal((await s.search({ query: 'zap', license: 'any', sources: ['local'] })).items.length, 5);
  assert.equal((await s.fetchItem('local:0:b.wav')).record.licence, 'by-nc');
});

test('an NC download made while "non-commercial project" was on is unusable once it is off (offline, reuse, library id, path)', async () => {
  const dir = scratch('nc-download'), { s, settings } = make(dir, { settings: { nonCommercial: false } });
  const id = 'openverse:00000003-test';
  const file = path.join(dir, 'sounds', 'downloads', 'openverse-whoosh-nc-00000003.wav');
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x');
  fs.writeFileSync(path.join(dir, 'sounds', 'licences.json'), JSON.stringify({ version: 1, items: { 'downloads/openverse-whoosh-nc-00000003.wav': { source: 'openverse', id: 'openverse:00000003-aaaa', title: 'Whoosh', licence: 'by-nc', licenceVersion: '4.0', tags: ['whoosh', 'swoosh'], kind: 'sfx' } } }));
  assert.deepEqual(s.offline(), [], 'autosfx cannot pick it');
  assert.equal((await s.search({ query: 'whoosh', sources: ['library'] })).items.length, 0);
  await assert.rejects(s.fetchItem('openverse:00000003-aaaa'), e => e.code === 403, 'the reuse path checks the licence too');
  await assert.rejects(s.fetchItem(id), e => e.code === 404, 'an id that is not a UUID is unknown');
  await assert.rejects(s.fetchItem('library:' + Buffer.from(file).toString('base64url')), e => e.code === 403);
  assert.throws(() => s.checkFile(file), e => e.code === 403);
  assert.equal(s.fileUsable(file), false);
  settings.nonCommercial = true;
  assert.equal(s.offline().length, 1);
  assert.equal((await s.fetchItem('openverse:00000003-aaaa')).reused, true);
});

test('openverse ids: a result whose id could leave downloads/ is dropped; a bad id is never fetched', async () => {
  const dir = scratch('ov-id'), bad = OV(1); bad.results.push({ ...bad.results[0], id: 'a/../../' }, { ...bad.results[0], id: '..\\..\\x' });
  const fetch = mockFetch({ search: bad }), { s } = make(dir, { fetch });
  const r = await s.search({ query: 'whoosh', sources: ['openverse'] });
  assert.deepEqual(r.items.map(i => i.id), ['openverse:aaaaaaaa-1111-2222-3333-444444444444']);
  const cache = JSON.parse(fs.readFileSync(path.join(dir, 'cache', 'openverse-cache.json'), 'utf8'));
  assert.ok(Object.keys(cache.items).every(k => /^openverse:[0-9a-f-]+$/.test(k)), 'nothing unsafe cached');
  const n = fetch.calls.length;
  await assert.rejects(s.fetchItem('openverse:a/../../'), e => e.code === 404);
  await assert.rejects(s.fetchItem('openverse:..'), e => e.code === 404);
  assert.equal(fetch.calls.length, n, 'no request for a bad id');
  assert.ok(!fs.existsSync(path.join(dir, 'sounds', '.mp3')));
});

test('downloads: a body with no Content-Length is cut off at the cap; a web page or playlist is never saved as a sound', async () => {
  // the cap holds memory: the stream is cancelled as soon as the count passes max (no Content-Length needed)
  let pulled = 0, cancelled = false;
  const stream = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1000)); }, cancel() { cancelled = true; } });
  const ac = new AbortController();
  await assert.rejects(readCapped(new Response(stream), 5000, ac), e => e.code === 413);
  assert.ok(pulled <= 8, 'stopped reading right after the cap, read ' + pulled); assert.ok(cancelled); assert.ok(ac.signal.aborted);
  assert.equal((await readCapped(new Response(Buffer.alloc(3000)), 5000)).length, 3000);
  assert.ok(audioMagic(mp3(64))); assert.ok(audioMagic(Buffer.concat([Buffer.from('RIFF0000WAVE'), Buffer.alloc(40)]))); assert.ok(audioMagic(Buffer.concat([Buffer.from([0xff, 0xfb]), Buffer.alloc(40)])));
  assert.ok(!audioMagic(Buffer.from('<!doctype html><html>' + ' '.repeat(80)))); assert.ok(!audioMagic(Buffer.from('#EXTM3U\n' + ' '.repeat(80))));
  // through fetch: HTML (by type, and by content with a sound type) refused, nothing written
  for (const [body, type] of [['<html>' + 'x'.repeat(2000), 'text/html'], ['#EXTM3U\nfile:///etc/x\n' + ' '.repeat(2000), 'audio/mpeg']]) {
    const dir = scratch('type'), { s } = make(dir, { fetch: async (u, o) => (String(u).startsWith(OPENVERSE_API) ? mockFetch()(u, o) : new Response(body, { headers: { 'content-type': type } })) });
    const r = await s.search({ query: 'whoosh', sources: ['openverse'] });
    await assert.rejects(s.fetchItem(r.items[0].id), e => e.code === 415);
    assert.ok(!fs.existsSync(path.join(dir, 'sounds', 'downloads')) || !fs.readdirSync(path.join(dir, 'sounds', 'downloads')).length);
  }
});

test('downloads: https only, each hop resolved to public addresses (a DNS name pointing at this computer is refused); cache-only never downloads', async () => {
  // a result with a plain http file is not offered
  const http = OV(1); http.results[0].url = 'http://cdn.example.org/1.mp3';
  assert.equal((await make(scratch('http'), { fetch: mockFetch({ search: http }) }).s.search({ query: 'whoosh', sources: ['openverse'] })).items.length, 0);
  assert.equal(okDownloadUrl('http://cdn.example.org/a.mp3'), null); assert.equal(okDownloadUrl('https://user:pw@cdn.example.org/a.mp3'), null);
  // a redirect to plain http (a public host) is refused
  const r1 = make(scratch('redir-http'), { fetch: mockFetch({ redirect: 'http://cdn2.example.org/x.mp3' }) }).s;
  await assert.rejects(r1.fetchItem((await r1.search({ query: 'whoosh', sources: ['openverse'] })).items[0].id), /redirected to a local or unusable/);
  // a public-looking name that resolves to 127.0.0.1 (or a private / mapped address): refused before any request
  for (const address of ['127.0.0.1', '192.168.1.20', '::ffff:7f00:1', '::7f00:1', '100.64.0.9']) {
    const f = mockFetch(), { s } = make(scratch('rebind'), { fetch: f, lookup: async () => [{ address, family: address.includes(':') ? 6 : 4 }] });
    const id = (await s.search({ query: 'whoosh', sources: ['openverse'] })).items[0].id;
    await assert.rejects(s.fetchItem(id), /local or unusable/, address);
    assert.ok(f.calls.every(c => c.url.startsWith(OPENVERSE_API)), 'no download request for ' + address);
  }
  for (const h of ['::7f00:1', '[::7f00:1]', '::ffff:127.0.0.1', '100.64.1.1', '0.0.0.0', '2130706433']) assert.ok(privateHost(h), h);
  assert.ok(!blockedIp('93.184.216.34')); assert.ok(!blockedIp('2606:4700::1'));
  // cache-only (test hubs): a cached, allowed sound is not downloaded
  const dir = scratch('cache-only-fetch'), on = make(dir).s;
  const id = (await on.search({ query: 'whoosh', sources: ['openverse'] })).items[0].id;
  const f2 = mockFetch(), off = make(dir, { fetch: f2, env: { TAKELOOP_OPENVERSE: 'cache-only' } }).s;
  await assert.rejects(off.fetchItem(id), e => e.code === 503 && /cache-only/.test(e.message));
  assert.equal(f2.calls.length, 0, 'cache-only never goes online');
});

// the same file named another way: another case (Windows / macOS), "./", "a/../", a junction
const FOLD = process.platform === 'win32' || process.platform === 'darwin';
const upper = (f, from) => from + f.slice(from.length).toUpperCase();

test('an NC download named another way (case, "..", a junction, a library id of the variant) is still refused and keeps its record', async () => {
  const dir = scratch('nc-variants'), { s, settings } = make(dir, { settings: { nonCommercial: false } });
  const sounds = path.join(dir, 'sounds'), file = path.join(sounds, 'downloads', 'openverse-whoosh-nc-11111111.wav');
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x');
  fs.writeFileSync(path.join(sounds, 'licences.json'), JSON.stringify({ version: 1, items: { 'downloads/openverse-whoosh-nc-11111111.wav': { source: 'openverse', id: 'openverse:11111111-aaaa', title: 'Whoosh', licence: 'by-nc', creator: 'Someone', attribution: 'credit' } } }));
  const variants = [path.join(sounds, 'downloads', '..', 'downloads', '.', 'openverse-whoosh-nc-11111111.wav'), sounds + path.sep + 'downloads' + path.sep + '..' + path.sep + 'downloads' + path.sep + 'openverse-whoosh-nc-11111111.wav'];
  if (FOLD) variants.push(upper(file, dir), path.join(sounds, 'DOWNLOADS', 'openverse-whoosh-nc-11111111.wav'), path.join(sounds, 'downloads', 'OPENVERSE-WHOOSH-NC-11111111.WAV'));
  // the 8.3 short name Windows gives the path (only where the volume makes short names; this one may not)
  if (process.platform === 'win32') {
    const r = spawnSync('cmd.exe', ['/d', '/s', '/c', 'for %I in ("' + file + '") do @echo %~sI'], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true });
    const short = String(r.stdout || '').trim();
    if (short && short !== file && short.includes('~') && fs.existsSync(short)) variants.push(short);
  }
  // a junction (a symlink elsewhere) to the downloads folder
  const alias = path.join(dir, 'alias');
  try { fs.symlinkSync(path.join(sounds, 'downloads'), alias, 'junction'); variants.push(path.join(alias, 'openverse-whoosh-nc-11111111.wav')); } catch { }
  for (const v of variants) {
    assert.ok(fs.existsSync(v), 'the variant names the file: ' + v);
    assert.equal(s.fileRecord(v)?.licence, 'by-nc', 'record found for ' + v);
    assert.throws(() => s.checkFile(v), e => e.code === 403, v);
    assert.equal(s.fileUsable(v), false, v);
    await assert.rejects(s.fetchItem('library:' + Buffer.from(v).toString('base64url')), e => e.code === 403, 'library id of ' + v);
  }
  // allowed again once the project is non-commercial, and the record (for the credit) comes with it
  settings.nonCommercial = true;
  for (const v of variants) assert.equal((await s.fetchItem('library:' + Buffer.from(v).toString('base64url'))).record?.attribution, 'credit', v);
});

test('local fetch: an id that names a library.json entry another way ("./", "a/../", case) gets that entry\'s licence', async () => {
  const dir = scratch('local-variants'), a = path.join(dir, 'fx');
  fs.mkdirSync(path.join(a, 'sub'), { recursive: true });
  for (const f of ['sub/whoosh-nc.wav', 'sub/swish-by.wav', 'dot.wav']) fs.writeFileSync(path.join(a, f), 'x');
  fs.writeFileSync(path.join(a, 'library.json'), JSON.stringify([
    { file: 'sub/whoosh-nc.wav', name: 'whoosh nc', license: 'CC BY-NC 4.0', kind: 'sfx' },
    { file: 'sub/swish-by.wav', name: 'swish', license: 'CC BY 4.0', creator: 'Maker', kind: 'sfx' },
    { file: './dot.wav', name: 'dot', license: 'CC BY-NC 4.0' },
  ]));
  const { s, settings } = make(dir, { settings: { localFolders: [a] } });
  const ids = ['local:0:sub/whoosh-nc.wav', 'local:0:./sub/whoosh-nc.wav', 'local:0:sub/../sub/whoosh-nc.wav', 'local:0:sub//whoosh-nc.wav', 'local:0:dot.wav', 'local:0:./dot.wav'];
  if (FOLD) ids.push('local:0:sub/WHOOSH-NC.wav', 'local:0:SUB/whoosh-nc.WAV');
  for (const id of ids) await assert.rejects(s.fetchItem(id), e => e.code === 403, id);
  for (const id of ['local:0:./sub/swish-by.wav', 'local:0:sub/../sub/swish-by.wav', ...(FOLD ? ['local:0:SUB/SWISH-BY.wav'] : [])]) {
    const got = await s.fetchItem(id);
    assert.equal(got.record?.licence, 'by', id); assert.match(got.record.attribution, /"swish" by Maker, CC BY 4\.0/, id);
  }
  await assert.rejects(s.fetchItem('local:0:sub/../../outside.wav'), e => e.code === 404);
  settings.nonCommercial = true;
  assert.equal((await s.fetchItem('local:0:./sub/whoosh-nc.wav')).record.licence, 'by-nc');
});

test('search: the licence filter covers local folders and the library too; the user\'s own sounds always pass', async () => {
  const dir = scratch('filter'), a = path.join(dir, 'fx');
  fs.mkdirSync(a, { recursive: true });
  for (const f of ['pop-cc0.wav', 'pop-by.wav', 'pop-nc.wav', 'pop-own.wav', 'pop-odd.wav']) fs.writeFileSync(path.join(a, f), 'x');
  fs.writeFileSync(path.join(a, 'library.json'), JSON.stringify([
    { file: 'pop-cc0.wav', name: 'pop cc0', license: 'CC0' }, { file: 'pop-by.wav', name: 'pop by', license: 'CC BY 4.0' }, { file: 'pop-nc.wav', name: 'pop nc', license: 'by-nc' },
    { file: 'pop-own.wav', name: 'pop own' }, { file: 'pop-odd.wav', name: 'pop odd', license: 'Some custom licence' },
  ]));
  const dl = path.join(dir, 'sounds', 'downloads');
  fs.mkdirSync(dl, { recursive: true }); fs.writeFileSync(path.join(dl, 'pop-dl-by.wav'), 'x'); fs.writeFileSync(path.join(dl, 'pop-dl-cc0.wav'), 'x');
  fs.writeFileSync(path.join(dir, 'sounds', 'licences.json'), JSON.stringify({ version: 1, items: { 'downloads/pop-dl-by.wav': { title: 'pop dl by', licence: 'by' }, 'downloads/pop-dl-cc0.wav': { title: 'pop dl cc0', licence: 'cc0' } } }));
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true }); fs.writeFileSync(path.join(dir, 'lib', 'pop-mine.wav'), 'x');
  const { s, settings } = make(dir, { settings: { localFolders: [a] } });
  const titles = async (license, sources) => (await s.search({ query: 'pop', license, sources })).items.map(i => i.title).sort();
  assert.deepEqual(await titles('cc0', ['local']), ['pop cc0', 'pop own']);
  assert.deepEqual(await titles('by', ['local']), ['pop by', 'pop cc0', 'pop own']);
  assert.deepEqual(await titles('cc0', ['library']), ['pop dl cc0', 'pop-mine']);
  assert.deepEqual(await titles('by', ['library']), ['pop dl by', 'pop dl cc0', 'pop-mine']);
  settings.nonCommercial = true;
  assert.deepEqual(await titles('cc0', ['local']), ['pop cc0', 'pop own'], 'the non-commercial switch does not widen an asked filter');
  assert.deepEqual(await titles('any', ['local']), ['pop by', 'pop cc0', 'pop nc', 'pop odd', 'pop own']);
  // autosfx (offline) is not a search: every sound the settings allow
  assert.equal(s.offline().filter(i => /^pop/.test(i.title)).length, 8);
});

test('openverse downloads: two sounds with the same title and the same first id characters get their own file and record', async () => {
  const two = OV(1); two.results.push({ ...two.results[0], id: 'aaaaaaaa-9999-2222-3333-444444444444', creator: 'second', url: 'https://cdn.example.org/9.mp3' });
  const dir = scratch('collide'), { s } = make(dir, { fetch: mockFetch({ search: two }) });
  const items = (await s.search({ query: 'whoosh', sources: ['openverse'] })).items;
  assert.equal(items.length, 2);
  const f1 = (await s.fetchItem(items[0].id)).file, f2 = (await s.fetchItem(items[1].id)).file;
  assert.notEqual(f1, f2);
  const lic = JSON.parse(fs.readFileSync(path.join(dir, 'sounds', 'licences.json'), 'utf8')).items;
  assert.deepEqual(Object.values(lic).map(r => r.creator).sort(), ['second', 'someone']);
  assert.equal(s.licenceOf(f1).creator, 'someone'); assert.equal(s.licenceOf(f2).creator, 'second');
});

// a synthetic answer in the shape a real Openverse CC0 audio search gave: Freesound results with category null, an MP3
// preview on the file host's CDN, the full file only behind Freesound's own API (alt_files)
const OV_REAL_SHAPE = { result_count: 240, page_count: 12, page_size: 20, page: 1, results: [
  { id: 'eeeeeeee-1111-4222-8333-444444444444', title: 'Rain on a window', foreign_landing_url: 'https://freesound.example/people/someone/sounds/1', url: 'https://cdn.freesound.example/previews/1/1_2-hq.mp3', creator: 'someone', license: 'cc0', license_version: '1.0', provider: 'freesound', source: 'freesound', category: null, genres: null, filetype: 'wav', filesize: 204912, duration: 150000, alt_files: [{ url: 'https://freesound.example/apiv2/sounds/1/download/', filetype: 'wav' }], tags: [{ name: 'rain' }, { name: 'ambient' }, { name: 'loop' }] },
  { id: 'ffffffff-1111-4222-8333-444444444444', title: 'Calm piano music', foreign_landing_url: 'https://freesound.example/people/other/sounds/2', url: 'https://cdn.freesound.example/previews/2/2_3-hq.mp3', creator: 'other', license: 'cc0', license_version: '1.0', provider: 'freesound', source: 'freesound', category: null, filetype: 'mp3', duration: 12000, tags: [{ name: 'piano' }] },
] };

test('openverse results without a category: a long ambience is an effect, music only by its words; kind filtering keeps them', async () => {
  const dir = scratch('nocat'), fetch = mockFetch({ search: OV_REAL_SHAPE }), { s } = make(dir, { fetch });
  const all = await s.search({ query: 'rain', sources: ['openverse'] });
  assert.deepEqual(all.items.map(i => [i.title, i.kind]), [['Rain on a window', 'sfx'], ['Calm piano music', 'music']]);
  const sfx = await s.search({ query: 'rain', kind: 'sfx', sources: ['openverse'] });
  assert.deepEqual(sfx.items.map(i => i.title), ['Rain on a window'], 'a 150 s rain recording tagged ambient / loop is not hidden from an effects search');
});

test('openverse fetch names the file from its own bytes (a "wav" result served as an MP3 preview is saved as .mp3)', async () => {
  const dir = scratch('ext'), fetch = mockFetch({ search: OV_REAL_SHAPE }), { s } = make(dir, { fetch });
  await s.search({ query: 'rain', sources: ['openverse'] });
  const r = await s.fetchItem('openverse:eeeeeeee-1111-4222-8333-444444444444');
  assert.match(path.basename(r.file), /^openverse-rain-on-a-window-eeeeeeee.*\.mp3$/);
  assert.equal(r.record.licence, 'cc0'); assert.equal(r.record.fileUrl, 'https://cdn.freesound.example/previews/1/1_2-hq.mp3');
  assert.equal(audioExt(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt ')])), 'wav');
  assert.equal(audioExt(Buffer.concat([Buffer.from('OggS'), Buffer.alloc(12)])), 'ogg');
  assert.equal(audioExt(Buffer.from('<html><body>no</body></html>')), null);
  assert.equal(slug('Lac de Grönklitt – été'), 'lac-de-gronklitt-ete', 'accents dropped, not split');
  assert.ok(!slug('a'.repeat(47) + ' b').endsWith('-'), 'no dash left at the cut');
});

test('openverse fetch: a file host that refuses (403) is named in the error; nothing is saved, no licence record', async () => {
  const dir = scratch('refused'), base = mockFetch({ search: OV_REAL_SHAPE });
  const fetch = async (url, o) => (String(url).startsWith(OPENVERSE_API) ? base(url, o) : new Response(null, { status: 403, headers: { 'content-length': '0' } }));
  const { s } = make(dir, { fetch });
  await s.search({ query: 'rain', sources: ['openverse'] });
  await assert.rejects(s.fetchItem('openverse:eeeeeeee-1111-4222-8333-444444444444'), e => /cdn\.freesound\.example answered 403 \(it refused the download\): nothing was saved; try another result/.test(e.message) && e.status === 403);
  assert.ok(!fs.existsSync(path.join(dir, 'sounds', 'downloads')) || fs.readdirSync(path.join(dir, 'sounds', 'downloads')).length === 0, 'no file, no .part');
  assert.ok(!fs.existsSync(path.join(dir, 'sounds', 'licences.json')), 'no licence record');
});

test('openverse cache written before kindBy: the old kind is guessed again from the words and never saved as the record\'s kind', async () => {
  const dir = scratch('ov-oldcache'), key = new URLSearchParams({ q: 'rain', license: 'cc0', page_size: '20' }).toString();
  const old = (id, title, tags, dur) => ({ id: 'openverse:' + id, source: 'openverse', title, creator: 'someone', url: 'https://example.org/s/' + id, fileUrl: `https://cdn.example.org/${id}.mp3`,
    licence: 'cc0', licenceVersion: '1.0', licenceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', provider: 'freesound', filetype: 'mp3', duration: dur, tags, kind: 'music', attribution: title });
  const items = [old('dddddddd-1111-2222-3333-444444444444', 'Rain on a tin roof', ['rain', 'ambient'], 240), old('eeeeeeee-1111-2222-3333-444444444444', 'Calm piano loop', ['piano'], 60)];
  fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'cache', 'openverse-cache.json'), JSON.stringify({ searches: { [key]: { at: new Date().toISOString(), ids: items.map(i => i.id), count: 2 } }, items: Object.fromEntries(items.map(i => [i.id, i])) }));
  const fetch = mockFetch(), { s } = make(dir, { fetch, env: { TAKELOOP_OPENVERSE: 'on' } });
  const sfx = await s.search({ query: 'rain', kind: 'sfx', sources: ['openverse'] });
  assert.deepEqual(sfx.items.map(i => i.title), ['Rain on a tin roof'], 'the long rain recording is an effect by its words');
  assert.equal(sfx.items[0].kindBy, 'words');
  assert.deepEqual((await s.search({ query: 'rain', kind: 'music', sources: ['openverse'] })).items.map(i => i.title), ['Calm piano loop']);
  assert.equal(fetch.calls.length, 0, 'the fresh cached search is answered from disk');
  const got = await s.fetchItem(sfx.items[0].id);
  assert.equal(got.kind, null); assert.equal(got.record.kind, null); assert.equal(got.record.kindGuess, 'sfx');
  // a cached "music" guess for the piano loop is not a fact either
  const piano = await s.fetchItem('openverse:eeeeeeee-1111-2222-3333-444444444444');
  assert.equal(piano.record.kind, null); assert.equal(piano.record.kindGuess, 'music');
});

test('openverse fetch: a name already holding another sound is refused before any download, whatever extension it has', async () => {
  const dir = scratch('ov-409'), fetch = mockFetch(), { s } = make(dir, { fetch });
  const r = await s.search({ query: 'whoosh', sources: ['openverse'] }), it = r.items[0];
  const rel = `downloads/openverse-${slug(it.title)}-${it.id.slice(10).replace(/[^0-9a-f]/gi, '')}.wav`;
  fs.mkdirSync(path.join(dir, 'sounds', 'downloads'), { recursive: true }); fs.writeFileSync(path.join(dir, 'sounds', rel), 'x');
  fs.writeFileSync(path.join(dir, 'sounds', 'licences.json'), JSON.stringify({ version: 1, items: { [rel]: { source: 'openverse', id: 'openverse:ffffffff-0000-0000-0000-000000000000', title: 'Other', licence: 'cc0' } } }));
  const n = fetch.calls.length;
  await assert.rejects(s.fetchItem(it.id), e => e.code === 409 && /already holds another sound/.test(e.message));
  assert.equal(fetch.calls.length, n, 'no download before the refusal');
  // the same extension the bytes would give (the mock serves an MP3): refused before the download too
  const rel2 = rel.replace(/\.wav$/, '.mp3'); fs.renameSync(path.join(dir, 'sounds', rel), path.join(dir, 'sounds', rel2));
  fs.writeFileSync(path.join(dir, 'sounds', 'licences.json'), JSON.stringify({ version: 1, items: { [rel2]: { source: 'openverse', id: 'openverse:ffffffff-0000-0000-0000-000000000000', title: 'Other', licence: 'cc0' } } }));
  await assert.rejects(s.fetchItem(it.id), e => e.code === 409);
  assert.equal(fetch.calls.length, n, 'no download before the refusal');
  assert.equal(fs.readFileSync(path.join(dir, 'sounds', rel2), 'utf8'), 'x', 'the other sound is kept');
});

test('openverse fetch: a file already at the name without this sound\'s record is never overwritten; the same bytes are kept and get the record', async () => {
  const dir = scratch('ov-norec'), fetch = mockFetch(), { s } = make(dir, { fetch });
  const it = (await s.search({ query: 'whoosh', sources: ['openverse'] })).items[0];
  const rel = `downloads/openverse-${slug(it.title)}-${it.id.slice(10).replace(/[^0-9a-f]/gi, '')}.mp3`, f = path.join(dir, 'sounds', rel);
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'put here by hand');
  await assert.rejects(s.fetchItem(it.id), e => e.code === 409 && /without this sound's licence record/.test(e.message));
  assert.equal(fs.readFileSync(f, 'utf8'), 'put here by hand', 'kept');
  assert.ok(!fs.existsSync(path.join(dir, 'sounds', 'licences.json')), 'no record written');
  // a record with no id (written by hand) is no owner either
  fs.writeFileSync(path.join(dir, 'sounds', 'licences.json'), JSON.stringify({ version: 1, items: { [rel]: { source: 'local', title: 'Mine', licence: 'cc0' } } }));
  await assert.rejects(s.fetchItem(it.id), e => e.code === 409);
  // the very bytes the download brings: kept, and the record written (a category gives the source's kind, kindBy)
  fs.rmSync(path.join(dir, 'sounds', 'licences.json')); fs.writeFileSync(f, mp3(2000));
  const got = await s.fetchItem(it.id);
  assert.equal(got.file, f); assert.equal(got.kind, 'sfx'); assert.equal(got.record.kindBy, 'category'); assert.equal(got.record.id, it.id);
  assert.equal(s.licenceOf(f).kind, 'sfx', 'a kind from the category stays the source\'s');
});

test('openverse licence record written before kindBy: its kind is a guess (null for place), guessed again from the words', async () => {
  const dir = scratch('ov-oldrec'), { s } = make(dir), rel = 'downloads/openverse-rain-on-leaves-5a5a5a5a.mp3', f = path.join(dir, 'sounds', rel);
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, mp3(2000));
  fs.writeFileSync(path.join(dir, 'sounds', 'licences.json'), JSON.stringify({ version: 1, items: { [rel]: { source: 'openverse', id: 'openverse:5a5a5a5a-0000-4000-8000-000000000000', title: 'Rain on leaves', licence: 'cc0', tags: ['rain'], kind: 'music', duration: 240 } } }));
  const rec = s.fileRecord(f);
  assert.deepEqual([rec.kind, rec.kindGuess, rec.kindBy], [null, 'sfx', 'words']);
  const reused = await s.fetchItem('openverse:5a5a5a5a-0000-4000-8000-000000000000');
  assert.equal(reused.reused, true); assert.equal(reused.kind, null);
  const lib = (await s.search({ query: 'rain', sources: ['library'] })).items[0];
  assert.deepEqual([lib.kind, lib.kindBy], ['sfx', 'words'], 'the library shows the same guess as the search, marked');
  assert.equal((await s.fetchItem(lib.id)).kind, null, 'a guess is never handed to place as the source\'s kind');
});
