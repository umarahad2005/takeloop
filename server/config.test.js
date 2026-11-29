import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ENCODERS } from './encoders.js';
import { BRAND } from './brand.js';
import { dictationSettings, DEFAULTS as DICTATION } from './dictate.js';
import { voiceSettings, DEFAULTS as VOICE } from './voice/settings.js';
import { soundSettings, SOUND_DEFAULTS, okSoundFolder } from './sound-settings.js';
const fixture = (...parts) => path.resolve('.test-tmp', 'config-fixture', ...parts);

// config.js with in-memory files: never writes data/config.json
function load(saved = { port: 7810, roots: [{ path: fixture('films'), type: 'container', enabled: true }] }, env = { TAKELOOP_BASE_DIR: fixture('base') }) {
  const code = fs.readFileSync(new URL('./config.js', import.meta.url), 'utf8').replace(/^import .+;\r?$/gm, '').replace(/\bexport /g, '');
  const written = [];
  const ctx = { fs: { existsSync: () => false, readdirSync: () => [], mkdirSync() { } }, path, norm: p => path.resolve(p), DATA_DIR: fixture('data'), DESKTOP: fixture('desk'), DOCUMENTS: fixture('docs'), ENCODERS, BRAND, BRAND, dictationSettings, DICTATION, voiceSettings, VOICE, soundSettings, SOUND_DEFAULTS, okSoundFolder,
    process: { env }, readJson: () => saved && JSON.parse(JSON.stringify(saved)), writeJson: (f, d) => written.push(JSON.parse(JSON.stringify(d))) };
  vm.createContext(ctx); vm.runInContext(code + '\nglobalThis.api = { config, saveConfig, baseDir, defaultFilmsDir };', ctx);
  return { ...ctx.api, written };
}

test('a bad POST /api/config body cannot break the roots or port', () => {
  const c = load();
  let r = c.saveConfig({ roots: 'oops', port: 'abc' });
  assert.equal(r.roots.length, 1); assert.equal(r.roots[0].path, fixture('films')); assert.equal(r.port, 7810);
  r = c.saveConfig({ roots: [{ path: fixture('a'), type: 'weird' }, { nope: 1 }, null, { path: 3 }, { path: fixture('b'), type: 'media', enabled: false }], port: '7799' });
  assert.deepEqual(JSON.parse(JSON.stringify(r.roots)), [{ path: fixture('a'), type: 'container', enabled: true }, { path: fixture('b'), type: 'media', enabled: false }]);
  assert.equal(r.port, 7799);
  r = c.saveConfig(null); assert.equal(r.roots.length, 2); assert.equal(c.written.length, 3);
});

test('baseDir: environment, then saved workspace, then Documents/TakeLoop; folder defaults follow it', () => {
  let c = load({ baseDir: fixture('Work', 'VH'), roots: [] }, {}); c.config();
  assert.equal(c.baseDir(), fixture('Work', 'VH')); assert.equal(c.config().outputsDir, fixture('Work', 'VH', 'outputs'));
  assert.equal(c.config().thumbstudio, undefined); assert.equal(c.defaultFilmsDir(), fixture('Work', 'VH', 'films'));
  c = load({ baseDir: fixture('Work', 'VH'), roots: [] }, { TAKELOOP_BASE_DIR: fixture('scratch') }); c.config(); assert.equal(c.baseDir(), fixture('scratch'));
  c = load({ roots: [] }, {}); c.config(); assert.equal(c.baseDir(), fixture('docs', 'TakeLoop'));
  c = load({ baseDir: path.join('relative', 'bad'), roots: [] }, {}); c.config(); assert.equal(c.baseDir(), fixture('docs', 'TakeLoop'));
  // first run without setup: the same defaults, and the workspace is written down
  c = load(null, {}); const f = c.config();
  assert.equal(f.baseDir, fixture('docs', 'TakeLoop')); assert.equal(f.roots[0].path, fixture('docs', 'TakeLoop', 'films'));
  assert.equal(f.render.encoder, 'auto'); assert.equal(c.written.length, 1);
});

test('an existing config keeps its values: explicit folders win over the workspace, saveConfig cannot move the workspace', () => {
  const saved = { port: 7810, baseDir: fixture('VH'), outputsDir: fixture('Old outputs'), archiveDir: fixture('Arch'), thumbstudio: { globalDir: fixture('Th') }, render: { encoder: 'x264' }, roots: [{ path: fixture('films'), type: 'container', enabled: true }] };
  const c = load(saved, {}), r = c.config();
  assert.equal(r.outputsDir, fixture('Old outputs')); assert.equal(r.archiveDir, fixture('Arch'));
  assert.equal(r.soundLibDir, fixture('VH', 'sounds')); assert.equal(r.render.encoder, 'x264'); assert.equal(r.roots.length, 1); assert.equal(c.written.length, 0);
  let s = c.saveConfig({ baseDir: fixture('elsewhere'), render: { encoder: 'amf' } });
  assert.equal(s.baseDir, fixture('VH')); assert.equal(s.render.encoder, 'amf'); assert.equal(s.outputsDir, fixture('Old outputs'));
  s = c.saveConfig({ render: { encoder: 'warp9' } }); assert.equal(s.render.encoder, 'auto');
  // an install from before baseDir: no key is added, Documents\TakeLoop as before
  const old = load({ port: 7810, outputsDir: fixture('o'), roots: [] }, {}); assert.equal(old.config().baseDir, undefined); assert.equal(old.baseDir(), fixture('docs', 'TakeLoop'));
});

test('agentActivity: on unless explicitly switched off', () => {
  const c = load({ port: 7810, roots: [] }, {});
  assert.equal(c.config().agentActivity, true);
  assert.equal(c.saveConfig({ agentActivity: false }).agentActivity, false);
  assert.equal(c.saveConfig({ agentName: 'X' }).agentActivity, false, 'other saves keep it');
  assert.equal(c.saveConfig({ agentActivity: 'yes' }).agentActivity, true);
  assert.equal(load({ port: 7810, roots: [], agentActivity: false }, {}).config().agentActivity, false);
});

test('window: auto by default, desktop or browser when chosen, an existing choice is kept', () => {
  const c = load({ port: 7810, roots: [] }, {});
  assert.equal(c.config().window, 'auto');
  assert.equal(c.saveConfig({ window: 'desktop' }).window, 'desktop');
  assert.equal(c.saveConfig({ agentName: 'X' }).window, 'desktop', 'other saves keep it');
  assert.equal(c.saveConfig({ window: 'tab' }).window, 'auto');
  assert.equal(load({ port: 7810, roots: [], window: 'browser' }, {}).config().window, 'browser');
});

test('autoOpen: on unless explicitly switched off', () => {
  const c = load({ port: 7810, roots: [] }, {});
  assert.equal(c.config().autoOpen, true);
  assert.equal(c.saveConfig({ autoOpen: false }).autoOpen, false);
  assert.equal(c.saveConfig({ agentName: 'X' }).autoOpen, false, 'other saves keep it');
  assert.equal(load({ port: 7810, roots: [], autoOpen: false }, {}).config().autoOpen, false);
});

test('an old thumbstudio key (Thumbnail Studio was removed) is kept on disk and ignored, whatever its shape', () => {
  for (const old of [{ globalDir: fixture('Th'), templatesDir: 5 }, 5, null, 'x', []]) {
    const c = load({ port: 7810, thumbstudio: old, roots: [{ path: fixture('films'), type: 'container', enabled: true }] }, {});
    const r = c.config(); assert.equal(r.roots.length, 1); assert.equal(r.port, 7810);
    const s = c.saveConfig({ port: 7799, thumbstudio: { globalDir: 3 } }); assert.equal(s.port, 7799); assert.equal(s.roots.length, 1);
  }
});

test('updates settings: check on and auto off by default; saving one keeps the other', () => {
  const c = load();
  assert.deepEqual({ ...c.config().updates }, { check: true, auto: false });
  assert.deepEqual({ ...c.saveConfig({ updates: { auto: true } }).updates }, { check: true, auto: true });
  assert.deepEqual({ ...c.saveConfig({ updates: { check: false } }).updates }, { check: false, auto: true });
  assert.deepEqual({ ...c.saveConfig({ updates: { auto: 'yes' } }).updates }, { check: false, auto: false });
});

test('sound settings: defaults, a partial save keeps the rest, a relative folder refused out loud', () => {
  const c = load();
  assert.deepEqual(JSON.parse(JSON.stringify(c.config().sound)), { localFolders: [], nonCommercial: false, preset: 'punchy-social' });
  let r = c.saveConfig({ sound: { nonCommercial: true } });
  assert.equal(r.sound.nonCommercial, true); assert.equal(r.sound.preset, 'punchy-social');
  // a relative folder is not dropped silently (the UI said "added" while the list lost it): the save is refused
  assert.throws(() => c.saveConfig({ sound: { localFolders: [fixture('sfx'), 'sounds-rel'], preset: 'calm' } }), e => e.code === 400 && /sounds-rel/.test(e.message));
  assert.deepEqual(JSON.parse(JSON.stringify(c.config().sound.localFolders)), [], 'nothing saved');
  r = c.saveConfig({ sound: { localFolders: [fixture('sfx')], preset: 'calm' } });
  assert.deepEqual(JSON.parse(JSON.stringify(r.sound)), { localFolders: [fixture('sfx')], nonCommercial: true, preset: 'calm' });
  // a stored list read back still drops what it cannot keep (soundSettings never throws on load)
  assert.deepEqual(soundSettings({ localFolders: [fixture('x'), 'rel', 5] }).localFolders, [fixture('x')]);
});
