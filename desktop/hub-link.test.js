// The desktop shell's logic, without Electron (npm test never downloads or starts Electron).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir, hubPort, hubOrigin, isHubUrl, externalUrl, findNode, hubLaunch, ping, restoreBounds, backgroundColor, permissionAllowed, openArgFrom, openTarget, nextPage, launchPage, keepPageFrom, icoFromPngs, ICON_SIZES } from './hub-link.js';

const here = path.dirname(fileURLToPath(import.meta.url)), hub = path.resolve(here, '..');
const files = obj => f => { if (f in obj) return obj[f]; throw new Error('ENOENT'); };

test('the hub port is found like server/tools.js finds it', () => {
  const cfg = path.join(hub, 'data', 'config.json');
  assert.equal(hubPort({ hubDir: hub, env: {}, readFile: files({}) }), 7810);
  assert.equal(hubPort({ hubDir: hub, env: {}, readFile: files({ [cfg]: '{"port":7900}' }) }), 7900);
  assert.equal(hubPort({ hubDir: hub, env: { TAKELOOP_PORT: '7797' }, readFile: files({ [cfg]: '{"port":7900}' }) }), 7797);
  assert.equal(hubPort({ hubDir: hub, env: {}, readFile: files({ [cfg]: 'not json' }) }), 7810);
  const scratch = path.resolve('/scratch/data');
  assert.equal(dataDir(hub, { TAKELOOP_DATA_DIR: scratch }), scratch);
  assert.equal(hubPort({ hubDir: hub, env: { TAKELOOP_DATA_DIR: scratch }, readFile: files({ [path.join(scratch, 'config.json')]: '{"port":7901}' }) }), 7901);
  assert.throws(() => hubPort({ hubDir: hub, env: {}, readFile: files({ [cfg]: '{"port":70000}' }) }), /Invalid TakeLoop port/);
  assert.equal(hubOrigin(7797), 'http://127.0.0.1:7797');
});

test('only the hub address stays inside the window; only web links go to the browser', () => {
  const o = 'http://127.0.0.1:7797';
  for (const u of [o + '/', o + '/#/now', o + '/live/abc/index.html?x=1', 'blob:' + o + '/1234']) assert.equal(isHubUrl(u, o), true, u);
  for (const u of ['http://127.0.0.1:7810/', 'http://localhost:7797/', 'https://127.0.0.1:7797/', 'http://127.0.0.1.evil.test:7797/', 'file:///C:/x', 'data:text/html,hi', 'javascript:alert(1)', 'not a url'])
    assert.equal(isHubUrl(u, o), false, u);
  assert.equal(externalUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(externalUrl('http://example.com'), 'http://example.com/');
  for (const u of ['file:///C:/Windows/system32/calc.exe', 'javascript:alert(1)', 'ms-settings:privacy', 'mailto:a@b.c', 'data:text/html,x', '//no-scheme', ''])
    assert.equal(externalUrl(u), null, u);
});

test('the installed Node is found on PATH (not Electron\'s own executable)', () => {
  const win = findNode({ platform: 'win32', env: { Path: 'C:\\a;"C:\\Program Files\\nodejs"' }, exists: f => f === 'C:\\Program Files\\nodejs\\node.exe' });
  assert.equal(win, 'C:\\Program Files\\nodejs\\node.exe');
  assert.equal(findNode({ platform: 'win32', env: { PATH: '' }, exists: () => false }), null);
  assert.equal(findNode({ platform: 'darwin', env: { PATH: '/usr/bin:/bin' }, exists: f => f === '/opt/homebrew/bin/node' }), '/opt/homebrew/bin/node', 'Homebrew when PATH is short');
  assert.equal(findNode({ platform: 'linux', env: { PATH: '/home/u/.nvm/bin:/usr/bin' }, exists: f => f.startsWith('/home/u') }), '/home/u/.nvm/bin/node');
});

test('the hub is started detached and hidden, like open.cmd, without Electron variables', () => {
  const l = hubLaunch({ hubDir: hub, node: '/usr/bin/node', env: { PATH: '/usr/bin', TAKELOOP_PORT: '7797', ELECTRON_RUN_AS_NODE: '1' } });
  assert.equal(l.file, '/usr/bin/node');
  assert.deepEqual(l.args, [path.join(hub, 'server', 'hub.js')]);
  assert.equal(l.options.cwd, hub);
  assert.equal(l.options.detached, true); assert.equal(l.options.stdio, 'ignore'); assert.equal(l.options.windowsHide, true);
  assert.deepEqual(l.options.env, { PATH: '/usr/bin', TAKELOOP_PORT: '7797' });
});

test('ping tells TakeLoop, another program and nothing apart', async () => {
  const reply = (ok, body) => async () => ({ ok, json: async () => body });
  assert.deepEqual(await ping('http://127.0.0.1:1', reply(true, { ok: true, app: 'takeloop', pid: 5 })), { ok: true, app: 'takeloop', pid: 5 });
  assert.deepEqual(await ping('http://127.0.0.1:1', reply(true, { hello: 1 })), { other: true });
  assert.deepEqual(await ping('http://127.0.0.1:1', reply(false, null)), { other: true });
  assert.equal(await ping('http://127.0.0.1:1', async () => { throw new Error('ECONNREFUSED'); }), null);
});

test('the window comes back where it was, unless that place is off every screen', () => {
  const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }];
  assert.deepEqual(restoreBounds(null, screens), { width: 1440, height: 900, maximized: false });
  assert.deepEqual(restoreBounds({ x: 100, y: 50, width: 1200, height: 800, maximized: true }, screens), { x: 100, y: 50, width: 1200, height: 800, maximized: true });
  assert.deepEqual(restoreBounds({ x: 3000, y: 50, width: 1200, height: 800 }, screens), { width: 1200, height: 800, maximized: false }, 'monitor unplugged');
  assert.deepEqual(restoreBounds({ x: 10, y: 10, width: 20, height: 'x' }, screens), { x: 10, y: 10, width: 800, height: 900, maximized: false });
});

test('the window background is the design token --bg', () => {
  const css = fs.readFileSync(path.join(hub, 'ui', 'style.css'), 'utf8');
  assert.match(backgroundColor(css), /^#[0-9a-f]{6}$/i);
  assert.equal(backgroundColor(css), /--bg:\s*(#[0-9a-f]{6})/i.exec(css)[1]);
  assert.equal(backgroundColor(''), '#08090b');
});

test('the desktop shell stays optional and locked down', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')), root = JSON.parse(fs.readFileSync(path.join(hub, 'package.json'), 'utf8'));
  assert.equal(pkg.private, true); assert.equal(pkg.main, 'main.js'); assert.ok(pkg.scripts.start);
  assert.match(pkg.devDependencies.electron, /^\d+\.\d+\.\d+$/, 'Electron is pinned to an exact version');
  assert.equal(JSON.stringify(root).includes('electron'), false, 'the main install never downloads Electron');
  assert.equal(Object.keys(pkg.scripts).some(k => /install/.test(k)), false, 'nothing runs at install');
  const main = fs.readFileSync(path.join(here, 'main.js'), 'utf8');
  assert.match(main, /contextIsolation: true, nodeIntegration: false, sandbox: true/);
  assert.doesNotMatch(main, /preload|nodeIntegration: true|contextIsolation: false|sandbox: false|webSecurity: false/);
  assert.match(main, /requestSingleInstanceLock/);
  assert.match(main, /setWindowOpenHandler/);
  assert.match(main, /will-navigate/);
  assert.doesNotMatch(main, /\.kill\(|killTree|\/api\/stop/, 'closing the window never stops the hub');
  // --open= from the first start and from second launches goes through openTarget (hub pages only)
  assert.match(main, /openArgFrom\(process\.argv\)/);
  assert.match(main, /'second-instance', \(_e, argv\)/);
  assert.match(main, /openTarget\(/);
});

test('--open= picks a hub page from the command line (first start and second launches) and nothing else', () => {
  const o = 'http://127.0.0.1:7797';
  assert.equal(openArgFrom(['electron.exe', 'C:\\TakeLoop\\desktop', '--open=#/review/abc/~live']), '#/review/abc/~live');
  // Chromium reorders and adds switches in a second launch's argv; the last --open wins
  assert.equal(openArgFrom(['electron.exe', '--allow-file-access-from-files', '--open=#/now', '--original-process-start-time=1', '--open=#/plan/x']), '#/plan/x');
  for (const a of [[], null, ['electron.exe', '.'], ['--opener=#/x']]) assert.equal(openArgFrom(a), null);
  assert.equal(openTarget('#/review/abc/~live', o), o + '/#/review/abc/~live');
  assert.equal(openTarget('#/plan/abc', o), o + '/#/plan/abc');
  assert.equal(openTarget(o + '/#/files/abc/finish', o), o + '/#/files/abc/finish');
  assert.equal(openTarget(o, o), o + '/');
  for (const v of ['http://127.0.0.1:7810/#/now', 'https://example.com/', 'file:///C:/x', 'javascript:alert(1)', 'blob:' + o + '/1', '#/<script>', 'now', '', null, '#/' + 'a'.repeat(3000)])
    assert.equal(openTarget(v, o), null, String(v).slice(0, 40));
  // an open window: a new page loads; the same page, the bare hub address (open.cmd) and foreign values keep it
  assert.equal(nextPage(o + '/#/settings', '#/now', o), o + '/#/now');
  assert.equal(nextPage(o + '/#/now', '#/now', o), null);
  assert.equal(nextPage(o + '/#/settings', o, o), null);
  assert.equal(nextPage(o + '/#/settings', o + '/', o), null);
  assert.equal(nextPage('data:text/html,splash', o, o), o + '/');
  assert.equal(nextPage(o + '/#/settings', 'https://example.com/', o), null);
});

test('the shortcut icon is a PNG-in-ICO file with a directory entry per size (256 written as 0)', () => {
  const pngs = [{ size: 16, png: Buffer.from('aaaa') }, { size: 256, png: Buffer.from('bbbbbb') }], ico = icoFromPngs(pngs);
  assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)], [0, 1, 2]);
  assert.deepEqual([ico[6], ico[7], ico.readUInt16LE(10), ico.readUInt16LE(12), ico.readUInt32LE(14), ico.readUInt32LE(18)], [16, 16, 1, 32, 4, 38]);
  assert.deepEqual([ico[22], ico[23], ico.readUInt32LE(30), ico.readUInt32LE(34)], [0, 0, 6, 42]);
  assert.equal(ico.subarray(38).toString(), 'aaaabbbbbb'); assert.ok(ICON_SIZES.includes(256));
});

test('the window grants the microphone to the hub only, never the camera', () => {
  const origin = 'http://127.0.0.1:7810', hubPage = origin + '/#/review/abc', allowed = new Set(['clipboard-read', 'fullscreen', 'notifications']);
  assert.equal(permissionAllowed('media', hubPage, origin, { mediaTypes: ['audio'] }, allowed), true);
  assert.equal(permissionAllowed('media', hubPage, origin, { mediaTypes: ['audio', 'video'] }, allowed), false);
  assert.equal(permissionAllowed('media', hubPage, origin, { mediaTypes: ['video'] }, allowed), false);
  assert.equal(permissionAllowed('media', hubPage, origin, { mediaTypes: [] }, allowed), false);
  assert.equal(permissionAllowed('media', hubPage, origin, {}, allowed), false);
  assert.equal(permissionAllowed('media', origin, origin, { mediaType: 'audio' }, allowed), true, 'check handler shape');
  assert.equal(permissionAllowed('media', origin, origin, { mediaType: 'video' }, allowed), false);
  assert.equal(permissionAllowed('media', origin, origin, { mediaType: 'unknown' }, allowed), false);
  assert.equal(permissionAllowed('media', 'https://example.com/', origin, { mediaTypes: ['audio'] }, allowed), false, 'other sites get nothing');
  assert.equal(permissionAllowed('media', 'http://127.0.0.1:7799/', origin, { mediaTypes: ['audio'] }, allowed), false, 'another port is another origin');
  // a film page in the live preview's same-origin iframe (or opened as a popup) never gets the microphone
  assert.equal(permissionAllowed('media', hubPage, origin, { mediaTypes: ['audio'], isMainFrame: true, requestingUrl: hubPage }, allowed), true, 'the hub page itself');
  assert.equal(permissionAllowed('media', hubPage, origin, { mediaTypes: ['audio'], isMainFrame: false, requestingUrl: origin + '/live/abc/index.html' }, allowed), false, 'the live iframe');
  assert.equal(permissionAllowed('media', hubPage, origin, { mediaTypes: ['audio'], isMainFrame: false, requestingUrl: hubPage }, allowed), false, 'any sub-frame');
  assert.equal(permissionAllowed('media', origin + '/live/abc/', origin, { mediaTypes: ['audio'], isMainFrame: true, requestingUrl: origin + '/live/abc/' }, allowed), false, 'a film page as a popup');
  assert.equal(permissionAllowed('media', hubPage, origin, { mediaTypes: ['audio'], isMainFrame: true, requestingUrl: origin + '/__tl/x.html' }, allowed), false);
  assert.equal(permissionAllowed('media', origin, origin, { mediaType: 'audio', isMainFrame: false, requestingUrl: origin + '/live/abc/' }, allowed), false, 'check handler: the iframe');
  assert.equal(permissionAllowed('media', origin, origin, { mediaType: 'audio', isMainFrame: true, requestingUrl: origin + '/' }, allowed), true, 'check handler: the hub page');
  assert.equal(permissionAllowed('media', hubPage, origin, { mediaTypes: ['audio'], isMainFrame: true, requestingUrl: 'https://cdn.example.com/x' }, allowed), false);
  assert.equal(permissionAllowed('fullscreen', hubPage, origin, {}, allowed), true);
  assert.equal(permissionAllowed('geolocation', hubPage, origin, {}, allowed), false);
  assert.equal(permissionAllowed('display-capture', hubPage, origin, {}, allowed), false);
  const main = fs.readFileSync(path.join(here, 'main.js'), 'utf8');
  assert.match(main, /permissionAllowed\(perm, wc\.getURL\(\), origin, details, ALLOWED\)/);
  assert.doesNotMatch(main, /ALLOWED = new Set\([^)]*media/, "'media' is never allowed wholesale");
});

test('--keep-page: a window already on a TakeLoop page only comes to the front (its page follows navigate itself)', () => {
  const o = 'http://127.0.0.1:7797';
  assert.equal(keepPageFrom(['electron.exe', '.', '--keep-page', '--open=#/now']), true);
  for (const a of [['electron.exe', '--open=#/now'], null, ['--keep-pages']]) assert.equal(keepPageFrom(a), false);
  assert.equal(launchPage(o + '/#/review/a/~live', '#/review/b/~live', o, true), null, 'a note being written stays');
  assert.equal(launchPage('data:text/html,splash', '#/review/b/~live', o, true), o + '/#/review/b/~live', 'no hub page yet: go there');
  assert.equal(launchPage('chrome-error://chromewebdata/', '#/now', o, true), o + '/#/now');
  assert.equal(launchPage(o + '/#/settings', '#/now', o, false), o + '/#/now', 'without it: as before');
  const main = fs.readFileSync(path.join(here, 'main.js'), 'utf8');
  assert.match(main, /show\(want, keepPageFrom\(argv\)\)/); assert.match(main, /launchPage\(win\.webContents\.getURL\(\), value, origin, keep\)/);
});
