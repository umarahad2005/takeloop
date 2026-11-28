import './test-env.js';   // first: keeps a lone `node --test` run out of the install's data/ folder
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { filmMetaDir } from './compat.js';

const source = fs.readFileSync(new URL('./hub.js', import.meta.url), 'utf8');
const DATA_DIR = path.resolve('.test-tmp', 'hub-paths', 'isolated-data');
const HUB_DIR = path.resolve('.test-tmp', 'hub-paths', 'program');

test('group metadata, live thumbnails and temporary guard state respect the data directory override', () => {
  const code = ['function projectMetaPath', 'const LIVE_THUMBS =', 'const TEMP_FILE ='].map(prefix => source.split(/\r?\n/).find(line => line.startsWith(prefix))).join('\n');
  const ctx = vm.createContext({ path, DATA_DIR, HUB_DIR, filmMetaDir });
  vm.runInContext(code + '\nglobalThis.paths = {projectMetaPath,LIVE_THUMBS,TEMP_FILE};', ctx);
  assert.equal(ctx.paths.projectMetaPath({ group: 'film', id: 'group-id' }), path.join(DATA_DIR, 'meta', 'group-id.json'));
  assert.equal(ctx.paths.projectMetaPath({ path: HUB_DIR }), path.join(HUB_DIR, '.takeloop', 'project.json'));
  assert.equal(ctx.paths.LIVE_THUMBS, path.join(DATA_DIR, 'thumbs'));
  assert.equal(ctx.paths.TEMP_FILE, path.join(DATA_DIR, 'guard-temp.json'));
});

test('guard settings routes read and clear temporary overrides only in the configured data directory', async () => {
  const handlers = new Map(), reads = [], removed = [];
  const code = source.split(/\r?\n/).filter(line => /^route\('(GET|POST)', '\/api\/guard\/settings'/.test(line)).join('\n');
  vm.runInNewContext(code, { path, DATA_DIR, HUB_DIR, route: (method, route, fn) => handlers.set(method + route, fn),
    readJson: f => { reads.push(f); return { until: 'later' }; }, fs: { unlinkSync: f => removed.push(f) },
    os: { totalmem: () => 2 ** 30, cpus: () => [] }, guardSettings: async () => ({}), readBody: async b => b, saveGuardSettings: async b => b });
  await handlers.get('GET/api/guard/settings')();
  const patch = { CapActive: 75 }; assert.equal(await handlers.get('POST/api/guard/settings')(patch), patch);
  assert.deepEqual(reads, [path.join(DATA_DIR, 'guard-temp.json')]); assert.deepEqual(removed, reads);
});

test('integration status reports the selected browser override rather than a cached default, and the HyperFrames runtime', async () => {
  const code = source.slice(source.indexOf('async function integrations()'), source.indexOf('function projectMetaPath'));
  const hf = { ok: true, version: '0.9.72', path: '/npx/hyperframes/dist', source: 'npx', why: null };
  const { chooseWindow } = await import('./window.js');
  const shell = { available: true, electronPath: '/hub/desktop/node_modules/electron/dist/electron', reason: null };
  const ctx = vm.createContext({ path, config: () => ({ window: 'browser' }), fs: { existsSync: () => true }, TOOLS: { ffmpeg: 'ffmpeg', edge: '/default/edge' }, findBrowser: () => ({ path: '/selected/browser' }), hyperframesStatus: async () => hf,
    dictate: { status: async ({ wait }) => ({ engine: 'local', wait }) },
    HUB_DIR, desktopShell: ({ hubDir }) => { assert.equal(hubDir, HUB_DIR); return shell; }, chooseWindow });
  vm.runInContext(code, ctx);
  const got = await ctx.integrations();
  assert.equal(got.browser, '/selected/browser');
  assert.deepEqual({ ...got.hyperframes }, hf);
  assert.equal(got.dictation.engine, 'local'); assert.ok(got.dictation.wait < 10e3, 'Settings never waits long for the dictation check');
  ctx.dictate.status = async () => { throw new Error('no python'); };
  assert.equal((await ctx.integrations()).dictation.local.ok, false);
  assert.deepEqual({ ...got.desktop }, { ok: true, path: shell.electronPath, why: null, use: 'browser' }, 'the desktop window: installed, and Settings chose the browser');
  ctx.hyperframesStatus = async () => { throw new Error('boom'); };
  assert.equal((await ctx.integrations()).hyperframes.ok, false, 'a failing lookup never breaks Settings');
});

test('the Files tab shows a file in its folder only when the path from the page stays inside the film', async () => {
  const { resolveInFilm } = await import('./film-files.js');
  const { isInside } = await import('./util.js');
  const films = path.resolve('.test-tmp', 'hub-paths', 'films-' + process.pid + '-' + Date.now()), dir = path.join(films, 'watch'), other = path.join(films, 'other');
  fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true }); fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(dir, 'scenes', 'a.js'), 'x'); fs.writeFileSync(path.join(other, 'b.js'), 'x');
  const start = source.indexOf("route('POST', '/api/project/:id/open-folder'"), code = source.slice(start, source.indexOf('\n});', start) + 4);
  const handlers = new Map(), shown = [];
  const p = { id: 'w', path: dir, outputs: [] };
  vm.runInNewContext(code, { route: (m, r, fn) => handlers.set(m + r, fn), project: () => p, readBody: async b => b, resolveInFilm, isInside, path, fs,
    allowedFile: f => isInside(f, films), process: { env: {} }, reveal: async (t, o) => { shown.push([t, o.select]); } });
  const open = async body => JSON.parse(JSON.stringify(await handlers.get('POST/api/project/:id/open-folder')(body, null, { id: 'w' })));   // (objects from the vm context)
  assert.deepEqual(await open({ rel: 'scenes/a.js' }), { ok: true, path: path.join(dir, 'scenes', 'a.js'), select: true });
  assert.deepEqual(await open({}), { ok: true, path: dir, select: false }, 'no path: the film folder itself');
  for (const rel of ['../other/b.js', 'scenes/../../other/b.js', path.join(other, 'b.js'), '']) await assert.rejects(open({ rel }), e => e.code === 403, rel);
  await assert.rejects(open({ rel: 'scenes/missing.js' }), e => e.code === 403);
  let junction = false; try { fs.symlinkSync(other, path.join(dir, 'leak'), 'junction'); junction = true; } catch { }
  if (junction) await assert.rejects(open({ rel: 'leak/b.js' }), e => e.code === 403, 'a junction leading out of the film');
  assert.equal(shown.length, 2);
});

test('showPage (/api/show and auto-open): open pages get navigate, the desktop window only comes to the front (--keep-page); else a window opens', async () => {
  const start = source.indexOf('async function showPage('), end = source.slice(start).search(/\r?\n\}\r?\n/), code = source.slice(start, start + end) + '\n}\n';
  assert.ok(start > 0, 'hub.js has showPage');
  assert.match(source, /autoOpen\.routes\(route, readBody, \{ show: async \(hash, info\) => \(await showPage\(hash, \{ auto:/, 'auto-open shows through showPage');
  assert.match(source, /route\('POST', '\/api\/show'[\s\S]{0,400}return showPage\(hash \|\| ''\);/, '/api/show shows through showPage');
  const make = ({ clients = 0, use = 'desktop', env = {} } = {}) => {
    const sent = [], opened = [];
    const ctx = vm.createContext({ process: { env: { TAKELOOP_GUARD: 'off', ...env } }, ensureGuard: async () => { }, port: 7797, config: () => ({ window: use }), HUB_DIR,
      clients: new Set(Array.from({ length: clients }, (_, i) => i)), broadcast: (ev, data) => sent.push([ev, data]), chooseWindow: () => ({ use }),
      openTakeLoop: async (url, opts) => { opened.push({ url, extraArgs: opts.extraArgs || [] }); return { how: 'opened', window: use }; }, console });
    vm.runInContext(code + '\nglobalThis.showPage = showPage;', ctx);
    return { show: ctx.showPage, sent, opened };
  };
  let h = make({ clients: 1 });
  let r = await h.show('#/review/f1/cut.mp4', { auto: { film: 'Promo' } });
  assert.deepEqual({ ...r }, { ok: true, how: 'window', via: 'desktop' });
  assert.deepEqual(JSON.parse(JSON.stringify(h.sent)), [['navigate', { hash: '#/review/f1/cut.mp4', auto: true, film: 'Promo' }]]);
  await new Promise(res => setTimeout(res, 0));
  assert.deepEqual(JSON.parse(JSON.stringify(h.opened)), [{ url: 'http://127.0.0.1:7797/#/review/f1/cut.mp4', extraArgs: ['--keep-page'] }]);
  h = make({ clients: 1, use: 'browser' }); r = await h.show('#/now');
  assert.equal(r.how, 'window'); assert.equal(h.opened.length, 0); assert.deepEqual(JSON.parse(JSON.stringify(h.sent)), [['navigate', { hash: '#/now' }]], 'tl_live: no auto flag');
  h = make({ clients: 0 }); r = await h.show('#/review/f1/~live', { auto: { film: 'x' } });
  assert.equal(r.how, 'opened'); assert.equal(r.via, 'desktop'); assert.deepEqual(JSON.parse(JSON.stringify(h.opened)), [{ url: 'http://127.0.0.1:7797/#/review/f1/~live', extraArgs: [] }]);
  h = make({ clients: 0, env: { TAKELOOP_NO_WINDOW: '1' } }); r = await h.show('#/now');
  assert.equal(r.how, 'none'); assert.equal(h.opened.length, 0);
  h = make({ clients: 2, env: { TAKELOOP_NO_WINDOW: '1' } }); r = await h.show('#/now');
  assert.equal(r.how, 'window'); assert.equal(h.opened.length, 0, 'no Electron in test hubs');
});
