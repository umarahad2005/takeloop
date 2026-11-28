import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { desktopShell, chooseWindow, openTakeLoop } from './window.js';

const hub = path.resolve('/fake/TakeLoop');
const pkg = path.join(hub, 'desktop', 'node_modules', 'electron'), exe = path.join(pkg, 'dist', 'electron.exe');
// a desktop folder in some state of installation: files that exist and path.txt's text
function fs({ main = true, electron = true, pathTxt = 'electron.exe', binary = true } = {}) {
  const files = new Set([main && path.join(hub, 'desktop', 'main.js'), electron && path.join(pkg, 'package.json'), binary && exe].filter(Boolean));
  return { exists: f => files.has(f), read: f => f === path.join(pkg, 'path.txt') && electron ? pathTxt : null };
}
const installed = desktopShell({ hubDir: hub, ...fs() }), missing = desktopShell({ hubDir: hub, ...fs({ electron: false }) });
function fakeSpawn({ fail = false } = {}) {
  const calls = [];
  const spawn = (file, args, opts) => {
    calls.push({ file, args, opts }); const c = new EventEmitter(); c.unref = () => { calls.at(-1).unref = true; };
    setImmediate(() => fail ? c.emit('error', new Error('spawn EACCES')) : c.emit('spawn')); return c;
  };
  return { spawn, calls };
}

test('the desktop shell is available only with Electron and its downloaded program in desktop/node_modules', () => {
  assert.equal(installed.available, true); assert.equal(installed.electronPath, exe); assert.equal(installed.mainJs, path.join(hub, 'desktop', 'main.js'));
  assert.equal(missing.available, false); assert.match(missing.reason, /npm install/);
  const noBinary = desktopShell({ hubDir: hub, ...fs({ binary: false }) }); assert.equal(noBinary.available, false); assert.match(noBinary.reason, /not downloaded/);
  assert.equal(desktopShell({ hubDir: hub, ...fs({ pathTxt: '' }) }).available, false);
  assert.match(desktopShell({ hubDir: hub, ...fs({ main: false }) }).reason, /no desktop folder/);
});

test('config.window: auto and desktop use the installed desktop window, browser never does', () => {
  assert.equal(chooseWindow({ config: {}, shell: installed }).use, 'desktop');
  assert.equal(chooseWindow({ config: { window: 'desktop' }, shell: installed }).use, 'desktop');
  assert.equal(chooseWindow({ config: { window: 'browser' }, shell: installed }).use, 'browser');
  assert.equal(chooseWindow({ config: { window: 'desktop' }, shell: missing }).use, 'browser');
  assert.equal(chooseWindow({ config: { window: 'weird' }, shell: installed }).want, 'auto');
});

test('openTakeLoop starts Electron detached with --open and a clean environment, or falls back to the browser window', async () => {
  const url = 'http://127.0.0.1:7799/#/review/abc/~live', opened = [], platform = { openUrlWindow: async u => { opened.push(u); } };
  const env = { PATH: 'x', TAKELOOP_PORT: '7799', ELECTRON_RUN_AS_NODE: '1', TAKELOOP_DESKTOP_USER_DATA: path.resolve('/scratch/profile') };
  let s = fakeSpawn(), r = await openTakeLoop(url, { config: {}, hubDir: hub, env, platform, spawn: s.spawn, shell: installed });
  assert.deepEqual(r, { how: 'desktop', window: 'desktop' }); assert.deepEqual(opened, []);
  assert.equal(s.calls[0].file, exe); assert.deepEqual(s.calls[0].args, [path.join(hub, 'desktop'), '--user-data-dir=' + path.resolve('/scratch/profile'), '--open=' + url]);
  assert.equal(s.calls[0].opts.detached, true); assert.equal(s.calls[0].opts.stdio, 'ignore'); assert.equal(s.calls[0].opts.windowsHide, false); assert.equal(s.calls[0].unref, true);
  assert.equal(s.calls[0].opts.env.ELECTRON_RUN_AS_NODE, undefined); assert.equal(s.calls[0].opts.env.TAKELOOP_PORT, '7799');
  // not installed, chosen browser, or Electron failed to start: the browser app window
  for (const [config, shell, fail] of [[{}, missing, false], [{ window: 'browser' }, installed, false], [{}, installed, true]]) {
    opened.length = 0; s = fakeSpawn({ fail }); r = await openTakeLoop(url, { config, hubDir: hub, env: { PATH: 'x' }, platform, spawn: s.spawn, shell });
    assert.equal(r.how, 'browser'); assert.deepEqual(opened, [url]);
  }
  r = await openTakeLoop(url, { config: { window: 'desktop' }, hubDir: hub, env: {}, platform, spawn: fakeSpawn().spawn, shell: missing }); assert.match(r.reason, /npm install/);
  // test hubs: no Electron is started (the browser path's platform checks TAKELOOP_NO_WINDOW itself)
  s = fakeSpawn(); r = await openTakeLoop(url, { config: {}, hubDir: hub, env: { TAKELOOP_NO_WINDOW: '1' }, platform, spawn: s.spawn, shell: installed });
  assert.equal(r.how, 'none'); assert.equal(s.calls.length, 0);
});
