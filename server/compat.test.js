// Switching from VideoHub: a film's .videohub folder and the render settings' VIDEOHUB_* names keep working; the old
// port, data and workspace variables never point TakeLoop at VideoHub's hub or folders.
import './test-env.js';   // first: keeps a lone `node --test` run out of the install's data/ folder
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { filmMetaDir, applyLegacyEnv, LEGACY_ENV_KEYS, withLegacyEnv, legacyEnvName, isFilmDirName, FILM_DIR_RE } from './compat.js';
import { BRAND } from './brand.js';
import { dataDir, hubPort } from '../desktop/hub-link.js';

const root = path.resolve('.test-tmp', 'compat');
const film = name => { const d = path.join(root, name); fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); return d; };

test('a new film gets .takeloop; a VideoHub film keeps its .videohub; .takeloop wins when both exist', () => {
  const fresh = film('fresh');
  assert.equal(filmMetaDir(fresh), path.join(fresh, '.takeloop'));
  const old = film('old');
  fs.mkdirSync(path.join(old, '.videohub')); fs.writeFileSync(path.join(old, '.videohub', 'notes.json'), '[]');
  assert.equal(filmMetaDir(old), path.join(old, '.videohub'));
  assert.ok(fs.existsSync(path.join(old, '.videohub', 'notes.json')), 'never moved or renamed');
  const both = film('both');
  fs.mkdirSync(path.join(both, '.videohub')); fs.mkdirSync(path.join(both, '.takeloop'));
  assert.equal(filmMetaDir(both), path.join(both, '.takeloop'));
  assert.equal(BRAND.filmDir, '.takeloop');
});

test('a .takeloop made next to a VideoHub film with history does not hide it; one with history of its own wins', () => {
  const f = film('both-history');
  fs.mkdirSync(path.join(f, '.videohub')); fs.writeFileSync(path.join(f, '.videohub', 'notes.json'), '[]');
  fs.mkdirSync(path.join(f, '.takeloop'));
  assert.equal(filmMetaDir(f), path.join(f, '.videohub'), 'empty .takeloop');
  fs.writeFileSync(path.join(f, '.takeloop', 'project.json'), '{"live":{"fps":30}}');
  assert.equal(filmMetaDir(f), path.join(f, '.videohub'), '.takeloop with only project.json');
  fs.writeFileSync(path.join(f, '.takeloop', 'versions.json'), '[]');
  assert.equal(filmMetaDir(f), path.join(f, '.takeloop'), '.takeloop with history of its own');
});

test('notes of a VideoHub film are read from its .videohub folder', async () => {
  const { vhDir } = await import('./notes.js');
  const old = film('notes-old');
  fs.mkdirSync(path.join(old, '.videohub'));
  assert.equal(vhDir({ id: 'x', path: old }), path.join(old, '.videohub'));
  assert.equal(vhDir({ id: 'x', path: film('notes-new') }), path.join(root, 'notes-new', '.takeloop'));
});

test('the walkers skip both folder names, nothing else', () => {
  const re = new RegExp(`^${FILM_DIR_RE}$`, 'i');
  for (const n of ['.takeloop', '.videohub', '.TakeLoop']) assert.ok(re.test(n) && isFilmDirName(n.toLowerCase()), n);
  for (const n of ['takeloop', 'xtakeloop', '.takeloop2', 'videohub']) assert.equal(re.test(n), false, n);
});

test('render settings under the VIDEOHUB_* name count only when the TAKELOOP_* one is unset', () => {
  const env = applyLegacyEnv({ VIDEOHUB_ENCODER: 'nvenc', VIDEOHUB_BROWSER: 'old', TAKELOOP_BROWSER: 'new', VIDEOHUB_GUARD: 'off', VIDEOHUB_TRANSPORT: 'png', PATH: 'p' });
  assert.equal(env.TAKELOOP_ENCODER, 'nvenc');
  assert.equal(env.TAKELOOP_BROWSER, 'new');
  assert.equal(env.TAKELOOP_GUARD, 'off');
  assert.equal(env.TAKELOOP_TRANSPORT, 'png');
  assert.equal(env.PATH, 'p');
  assert.equal(legacyEnvName('TAKELOOP_ENCODER'), 'VIDEOHUB_ENCODER');
  assert.equal(legacyEnvName('PATH'), 'PATH');
});

test("VideoHub's port, data, workspace and install variables are never taken over", () => {
  const identity = ['PORT', 'DATA_DIR', 'BASE_DIR', 'DIR', 'HOME'];
  for (const k of identity) assert.ok(!LEGACY_ENV_KEYS.includes(k), k);
  const env = applyLegacyEnv(Object.fromEntries(identity.map(k => ['VIDEOHUB_' + k, 'videohub'])));
  for (const k of identity) assert.equal(env['TAKELOOP_' + k], undefined, k);
});

test('render scripts get both names, the TakeLoop value winning', () => {
  const env = withLegacyEnv({ TAKELOOP_JOB: 'j1', TAKELOOP_ENCODER: 'x264', VIDEOHUB_ENCODER: 'nvenc', FPS: '30' });
  assert.equal(env.VIDEOHUB_JOB, 'j1');
  assert.equal(env.VIDEOHUB_ENCODER, 'x264');
  assert.equal(env.VIDEOHUB_FPS, undefined);
});

test('the desktop shell ignores the old port and data variables', () => {
  const hub = path.join(root, 'hub'), scratch = path.join(root, 'scratch-data');
  assert.equal(dataDir(hub, { VIDEOHUB_DATA_DIR: scratch }), path.join(hub, 'data'));
  assert.equal(dataDir(hub, { TAKELOOP_DATA_DIR: scratch }), scratch);
  assert.equal(hubPort({ hubDir: hub, env: { VIDEOHUB_PORT: '7798' }, readFile: () => '{}' }), BRAND.port);
  assert.equal(hubPort({ hubDir: hub, env: { VIDEOHUB_PORT: '7798', TAKELOOP_PORT: '7799' }, readFile: () => '{}' }), 7799);
});

test('the agent tools talk only to a TakeLoop hub, never to another program on the port', async () => {
  const { hubPing } = await import('./tools.js');
  const base = 'http://127.0.0.1:7797', reply = (status, body) => async () => ({ ok: status === 200, status, json: async () => body });
  assert.equal(await hubPing(base, reply(200, { ok: true, app: BRAND.slug, pid: 1 })), true);
  assert.equal(await hubPing(base, reply(200, { ok: true })), 'other', 'a VideoHub hub answers without app: takeloop');
  assert.equal(await hubPing(base, reply(200, { ok: true, app: 'videohub' })), 'other');
  assert.equal(await hubPing(base, async () => ({ ok: true, status: 200, json: async () => { throw new Error('not json'); } })), 'other');
  assert.equal(await hubPing(base, reply(404, null)), 'other');
  assert.equal(await hubPing(base, async () => { throw new Error('ECONNREFUSED'); }), false);
});
