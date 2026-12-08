import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAutoOpen, refuseRoot, filmFolderFor, isIntermediate, routes, SHOW_EVERY_MS, pagePart } from './autoopen.js';
import { idOf } from './util.js';
const ROOT = path.resolve('.test-tmp');
const tmp = () => { const d = path.join(ROOT, 'autoopen-' + randomUUID()); fs.mkdirSync(d, { recursive: true }); return d; };
const put = (f, t = 'x') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); return f; };

// a fake hub: config with roots, a scan that lists every 'project' root (and each sub-folder of a 'container' root)
function fakeHub({ roots = [], autoOpen = true, clock } = {}) {
  let cfg = { roots: [...roots], autoOpen, agentName: 'Claude' }, projects = [], scans = 0;
  const shows = [], showInfo = [], registered = [], versions = new Map(), logs = [];
  const deps = {
    config: () => cfg, saveConfig: patch => (cfg = { ...cfg, ...patch }), baseDir: () => path.join(ROOT, 'no-such-workspace'),
    scan: async () => { scans++; projects = cfg.roots.filter(r => r.enabled !== false).flatMap(r => r.type === 'project' ? [r.path] : fs.readdirSync(r.path).map(n => path.join(r.path, n)).filter(p => fs.statSync(p).isDirectory()))
      .map(p => ({ id: idOf(p), name: path.basename(p), title: path.basename(p), path: p, latest: null })); return { scanning: false }; },
    index: () => ({ projects, scanning: false }), project: id => projects.find(p => p.id === id) || null,
    versions: p => versions.get(p.id) || [],
    register: async (p, b) => { const list = versions.get(p.id) || []; const v = list.length + 1; const rel = path.relative(p.path, b.file).replace(/\\/g, '/'); list.push({ v, file: rel, created: new Date().toISOString() }); versions.set(p.id, list); registered.push({ p: p.id, ...b, v }); return { v, file: rel }; },
    liveInfo: async () => ({ ok: true }), show: async (hash, info) => { shows.push(hash); showInfo.push(info); return 'window'; }, log: s => logs.push(s), now: clock || Date.now,
    guard: { home: path.join(ROOT, 'fake-home-' + randomUUID()), hubDir: path.join(ROOT, 'fake-hub'), dataDir: path.join(ROOT, 'fake-data'), win: true },
  };
  return { deps, shows, showInfo, registered, logs, get cfg() { return cfg; }, get scans() { return scans; } };
}

test('film folder: nearest folder with film code up to the working folder, else the video folder (or its parent for out/)', () => {
  const d = tmp(); put(path.join(d, 'film', 'package.json'), '{}');
  const v = put(path.join(d, 'film', 'out', 'final.mp4'));
  assert.equal(filmFolderFor(v, { cwd: d }), path.join(d, 'film'));
  assert.equal(filmFolderFor(v), path.join(d, 'film'), 'an out/ folder belongs to the film above it');
  const loose = put(path.join(d, 'clips', 'a.mp4'));
  assert.equal(filmFolderFor(loose, { cwd: d }), path.join(d, 'clips'));
  assert.equal(filmFolderFor(path.join(d, 'film')), path.join(d, 'film'));
  assert.equal(filmFolderFor('relative/a.mp4'), null);
  assert.equal(isIntermediate(path.join(d, 'chunks', 'c_001.mp4')), true);
});

test('root guard: never a drive, the home folder or above, top-level user folders, system folders, the install, data or workspace', () => {
  const home = path.resolve('/Users/me'), o = { home, hubDir: path.resolve('/apps/TakeLoop'), dataDir: path.resolve('/apps/TakeLoop/data'), workspace: path.resolve('/Users/me/Documents/TakeLoop'), win: true, env: { SystemRoot: path.resolve('/Windows') } };
  assert.match(refuseRoot(path.parse(home).root, o), /root/);
  assert.match(refuseRoot(home, o), /home/); assert.match(refuseRoot(path.dirname(home), o), /home/);
  assert.match(refuseRoot(path.join(home, 'Downloads'), o), /top-level/);
  assert.match(refuseRoot(path.resolve('/Windows/System32'), o), /system/);
  assert.match(refuseRoot(path.resolve('/apps/TakeLoop/examples/x'), o), /program folder/);
  assert.match(refuseRoot(path.resolve('/Users/me/Documents/TakeLoop'), o), /workspace/);
  assert.equal(refuseRoot(path.join(home, 'Downloads', 'reel'), o), null);
  assert.match(refuseRoot(path.resolve('/work'), { ...o, roots: [{ path: path.resolve('/work/films'), enabled: true }] }), /holds a watched folder/);
  assert.match(refuseRoot(path.resolve('/work/off/film'), { ...o, roots: [{ path: path.resolve('/work/off'), enabled: false }] }), /switched off/);
  assert.match(refuseRoot(path.resolve('/opt/film'), { ...o, win: false }), /outside the home/);
  assert.equal(refuseRoot(path.join(home, 'film'), { ...o, win: false }), null);
});

test('a video outside every watched folder: the film folder becomes a project root, the video v1, the film is shown', async () => {
  const d = tmp(), film = path.join(d, 'promo'); put(path.join(film, 'package.json'), '{}');
  const v = put(path.join(film, 'out.mp4')), h = fakeHub();
  const a = createAutoOpen(h.deps), r = a.autoOpen({ path: film, file: v, kind: 'video', session: 'abc', cwd: film });
  assert.equal(r.accepted, true); assert.equal(r.show, true); assert.equal(r.film, film);
  const done = await r.done;
  assert.equal(done.ok, true, done.error); assert.equal(done.added, true); assert.equal(done.v, 1);
  assert.deepEqual(h.cfg.roots, [{ path: film, type: 'project', enabled: true }]);
  assert.equal(h.registered[0].session.id, 'abc'); assert.equal(h.registered[0].kind, 'final'); assert.equal(h.registered[0].keepNotes, true, 'never settles the open notes');
  assert.deepEqual(h.shows, [`#/review/${idOf(film)}/out.mp4`]);
  assert.ok(h.logs.some(s => /^show promo/.test(s)));
  // the same file again within 2 minutes: no new version (path + mtime), no second show
  const again = await a.autoOpen({ path: film, file: v, kind: 'video', cwd: film }).done;
  assert.equal(again.duplicate, true); assert.equal(again.how, 'debounced'); assert.equal(h.registered.length, 1); assert.equal(h.shows.length, 1);
  assert.equal(a.recent().length, 2);
});

test('debounce: decided at once (two calls in a row show once), per film, and again after 2 minutes', async () => {
  let t = 1e12; const d = tmp(), film = path.join(d, 'f'); put(path.join(film, 'index.html'), '<div data-composition-id="m">');
  const other = path.join(d, 'g'); put(path.join(other, 'render.js'));
  const h = fakeHub({ roots: [{ path: d, type: 'container', enabled: true }], clock: () => t });
  const a = createAutoOpen(h.deps);
  const r1 = a.autoOpen({ path: film, kind: 'code' }), r2 = a.autoOpen({ path: film, kind: 'code' });
  assert.equal(r1.show, true); assert.equal(r2.show, false);
  await Promise.all([r1.done, r2.done]); assert.deepEqual(h.shows, [`#/review/${idOf(film)}/~live`]);
  assert.equal((await a.autoOpen({ path: other, kind: 'code' }).done).how, 'window', 'another film is not held back');
  t += SHOW_EVERY_MS - 1; assert.equal(a.autoOpen({ path: film, kind: 'code' }).show, false);
  t += 2; assert.equal(a.autoOpen({ path: film, kind: 'code' }).show, true);
  assert.deepEqual(h.cfg.roots.length, 1, 'inside a watched folder: no root added');
});

test('a re-rendered file (newer than its version) is registered again', async () => {
  const d = tmp(), film = path.join(d, 'f'), v = put(path.join(film, 'out.mp4')), h = fakeHub();
  const a = createAutoOpen(h.deps);
  assert.equal((await a.autoOpen({ path: film, file: v }).done).v, 1);
  const later = new Date(Date.now() + 5000); fs.utimesSync(v, later, later);
  assert.equal((await a.autoOpen({ path: film, file: v }).done).v, 2);
});

test('off in Settings, intermediates, relative paths and refused folders do nothing', async () => {
  const d = tmp(), film = path.join(d, 'f'), v = put(path.join(film, 'out.mp4'));
  const off = fakeHub({ autoOpen: false });
  assert.equal(createAutoOpen(off.deps).autoOpen({ path: film, file: v }).skipped, 'off');
  const h = fakeHub(), a = createAutoOpen(h.deps);
  assert.equal(a.autoOpen({ path: film, file: put(path.join(film, 'chunks', 'c_001.mp4')) }).skipped, 'not a finished video');
  assert.equal(a.autoOpen({ path: 'rel/x' }).skipped, 'no absolute path');
  // the guard's home folder itself: refused, nothing added, nothing shown, the next call may try again
  const h2 = fakeHub(); h2.deps.guard.home = film;
  const a2 = createAutoOpen(h2.deps), r = await a2.autoOpen({ path: film, file: v }).done;
  assert.equal(r.ok, false); assert.match(r.error, /will not watch/); assert.deepEqual(h2.cfg.roots, []); assert.deepEqual(h2.shows, []);
  assert.equal(a2.autoOpen({ path: film, file: v }).show, true);
});

test('adopt: a folder with nothing TakeLoop lists is taken off again; routes answer at once', async () => {
  const d = tmp(), empty = path.join(d, 'empty'); fs.mkdirSync(empty);
  const h = fakeHub(); h.deps.scan = async () => ({ scanning: false });   // the scan lists nothing
  await assert.rejects(createAutoOpen(h.deps).adopt({ path: empty }), /No film was found/);
  assert.deepEqual(h.cfg.roots, []);
  const table = {}, h3 = fakeHub(); const film = path.join(d, 'x'); put(path.join(film, 'render.js'));
  routes((m, p, fn) => { table[m + ' ' + p] = fn; }, async req => req.body, h3.deps);
  const res = await table['POST /api/adopt']({ body: { path: film } });
  assert.equal(res.added, true); assert.equal(res.id, idOf(film));
  const ao = await table['POST /api/auto-open']({ body: { path: film, kind: 'code' } });
  assert.equal(ao.accepted, true); assert.equal('done' in ao, false);
  await new Promise(r => setTimeout(r, 50));
  assert.equal((await table['GET /api/auto-open']()).recent.length, 1);
});

test("the page address of a file with ( ) ! ' * passes /api/show's check; the show names the film for the 'New video ready' toast", async () => {
  assert.equal(pagePart("my film (v2)!'*.mp4"), 'my%20film%20%28v2%29%21%27%2A.mp4');
  assert.equal(decodeURIComponent(pagePart("a (1).mp4")), 'a (1).mp4');
  const d = tmp(), film = path.join(d, 'promo two'); put(path.join(film, 'package.json'), '{}');
  const v = put(path.join(film, 'cut (v2).mp4')), h = fakeHub();
  const done = await createAutoOpen(h.deps).autoOpen({ path: film, file: v, kind: 'video', cwd: film }).done;
  assert.equal(done.ok, true, done.error);
  assert.match(h.shows[0], /^#\/[\w\-/~%.]*$/, "the hub's /api/show page check");
  assert.equal(h.shows[0], `#/review/${idOf(film)}/cut%20%28v2%29.mp4`);
  assert.deepEqual(h.showInfo[0], { film: 'promo two' });
});

test('a real install never watches a developer scratch folder; a test hub (scratch data folder) may', () => {
  // the repositories live under the home folder, as on a real machine (on Linux and macOS a folder outside the home
  // folder and the usual mount points is refused for that reason alone)
  const root = path.parse(process.cwd()).root, home = path.join(root, 'home', 'me');
  const film = path.join(home, 'dev', 'repo', '.claude', 'worktrees', 'x', '.test-tmp', 'e2e', 'films', 'f');
  const o = { home, hubDir: path.join(root, 'apps', 'takeloop'), tmp: path.join(root, 'tmp') };
  assert.match(refuseRoot(film, { ...o, dataDir: path.join(root, 'apps', 'takeloop', 'data') }), /scratch/);
  assert.equal(refuseRoot(film, { ...o, dataDir: path.join(home, 'dev', 'repo', '.test-tmp', 'data') }), null);
  assert.equal(refuseRoot(path.join(home, 'work', 'app', 'videos'), { ...o, dataDir: path.join(root, 'apps', 'takeloop', 'data') }), null);
});
