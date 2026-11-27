// HyperFrames films: page detection, root attributes, injection and finding the runtime on this PC (fake file system).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import crypto from 'node:crypto';
import { isHyperframesPage, readRootAttrs, hyperframesRoot, isHyperframesFilm, definesRenderOut, injectHyperframes, locateRuntime, verifyRuntime, pinnedVersion, satisfiesPin, parseFps, compareVersions, npxCacheDirs, hyperframesStatus, HF_ENV, RUNTIME_MISSING, undeclaredFonts } from './hyperframes.js';

const COMPOSITION = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <script>/* a string that looks like markup: '<div data-composition-id="fake">' */</script>
    <!-- <div data-composition-id="commented" data-width="1"> -->
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="18" data-width="1280" data-height="720">
      <div id="a1" class="clip" data-start="0" data-duration="3">One</div>
      <div id="sub" data-composition-id="sub" data-composition-src="compositions/sub.html" data-width="1280" data-height="720"></div>
      <video id="clip2" class="clip" src="assets/clip.mp4" data-start="5" data-duration="3" data-media-start="1.25" muted></video>
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["main"] = gsap.timeline({ paused: true });
    </script>
  </body>
</html>`;
const SUB_COMPOSITION = `<template>
  <style>#root{position:absolute}</style>
  <div id="root" data-composition-id="sub" data-width="1280" data-height="720"><p>sub</p></div>
  <script>window.__timelines["sub"] = gsap.timeline({ paused: true });</script>
</template>`;

test('a root data-composition-id makes a HyperFrames page; one inside <template>, a script or a comment does not', () => {
  assert.equal(isHyperframesPage(COMPOSITION), true);
  assert.equal(isHyperframesPage(SUB_COMPOSITION), false);
  assert.equal(isHyperframesPage('<html><body><canvas></canvas><script>window.renderOut=t=>{}</script></body></html>'), false);
  assert.equal(isHyperframesPage('<script>document.body.innerHTML = `<div data-composition-id="x">`</script>'), false);
  assert.equal(isHyperframesPage('<!-- <div data-composition-id="x"> -->'), false);
  assert.equal(isHyperframesPage('<template><template></template><div data-composition-id="x"></div></template>'), false, 'nested templates');
  assert.equal(isHyperframesPage('<div data-composition-id=""></div>'), false, 'an empty id is no composition');
  assert.equal(isHyperframesPage(null), false);
  assert.equal(isHyperframesPage('<div data-composition-id=solo data-width=640></div>'), true, 'unquoted attributes');
});

test('readRootAttrs takes id, size, length and fps from the root (fps defaults to 30)', () => {
  assert.deepEqual(readRootAttrs(COMPOSITION), { id: 'main', width: 1280, height: 720, duration: 18, fps: 30 });
  assert.deepEqual(readRootAttrs(`<section data-fps='60' data-composition-id='intro' data-duration='7.5'></section>`), { id: 'intro', width: null, height: null, duration: 7.5, fps: 60 });
  assert.equal(readRootAttrs(SUB_COMPOSITION), null);
  assert.equal(readRootAttrs('<div data-composition-id="a" data-duration="nope" data-fps="-3"></div>').fps, 30);
});

test('injection: runtime before </head>, bridge before the last </body>; idempotent; other pages unchanged', () => {
  const out = injectHyperframes(COMPOSITION, { query: 'p=abc123abc123' });
  const rt = out.indexOf('<script src="/__tl/hf-runtime.js?p=abc123abc123"'), br = out.indexOf('<script src="/__tl/hf-bridge.js"');
  assert.ok(rt > 0 && rt < out.indexOf('</head>'), 'runtime in head');
  assert.ok(br > out.indexOf('window.__timelines["main"]') && br < out.indexOf('</body>'), 'bridge after the page scripts');
  assert.equal(injectHyperframes(out, { query: 'p=abc123abc123' }), out, 'a second pass adds nothing');
  assert.equal(injectHyperframes(SUB_COMPOSITION), SUB_COMPOSITION);
  const plain = '<html><head></head><body><canvas></canvas></body></html>';
  assert.equal(injectHyperframes(plain), plain);
  const bare = injectHyperframes('<div data-composition-id="x"></div>');
  assert.ok(bare.startsWith('<script src="/__tl/hf-runtime.js"') && bare.trimEnd().endsWith('</script>'), 'no head/body: prepended and appended');
});

test('HF_ENV turns telemetry off for every CLI spawn', () => {
  assert.deepEqual({ ...HF_ENV }, { HYPERFRAMES_NO_TELEMETRY: '1', DO_NOT_TRACK: '1' });
  assert.ok(Object.isFrozen(HF_ENV));
});

test('versions: pinned from dependencies or scripts, compared as semver', () => {
  assert.deepEqual(pinnedVersion({ scripts: { dev: 'npx --yes hyperframes@0.9.61 preview' } }), { version: '0.9.61', range: '' });
  assert.deepEqual(pinnedVersion({ devDependencies: { hyperframes: '^0.9.70' } }), { version: '0.9.70', range: '^' });
  assert.deepEqual(pinnedVersion({ dependencies: { hyperframes: '~1.2.3' } }), { version: '1.2.3', range: '~' });
  assert.deepEqual(pinnedVersion({ dependencies: { hyperframes: '=0.9.72' } }), { version: '0.9.72', range: '' });
  assert.equal(pinnedVersion({ dependencies: { hyperframes: 'latest' } }), null);
  assert.equal(pinnedVersion(null), null);
  assert.ok(compareVersions('0.9.72', '0.9.8') > 0, 'numeric, not string order');
  assert.ok(compareVersions('1.0.0', '1.0.0-beta.1') > 0);
  assert.equal(compareVersions('0.9.52', '0.9.52'), 0);
});

test('a ^ or ~ pin is a range: any copy that satisfies it counts as the pinned one', () => {
  const caret0 = { version: '0.9.72', range: '^' }, tilde = { version: '0.9.72', range: '~' }, exact = { version: '0.9.72', range: '' };
  assert.equal(satisfiesPin('0.9.75', caret0), true); assert.equal(satisfiesPin('0.10.0', caret0), false, '^0.y keeps the minor');
  assert.equal(satisfiesPin('0.9.71', caret0), false, 'older than the pin'); assert.equal(satisfiesPin('0.9.80-beta.1', caret0), false, 'pre-release');
  assert.equal(satisfiesPin('0.9.99', tilde), true); assert.equal(satisfiesPin('0.9.75', exact), false); assert.equal(satisfiesPin('0.9.72', exact), true);
  assert.equal(satisfiesPin('1.4.0', { version: '1.2.3', range: '^' }), true); assert.equal(satisfiesPin('2.0.0', { version: '1.2.3', range: '^' }), false);
  assert.equal(satisfiesPin('1.3.0', { version: '1.2.3', range: '~' }), false);
});

test('data-fps is read the way the runtime reads it: integer or integer fraction, else 30', () => {
  assert.equal(parseFps('24'), 24); assert.equal(parseFps('60'), 60); assert.equal(parseFps(' 25 '), 25);
  assert.equal(parseFps('30000/1001'), 30000 / 1001);
  assert.equal(parseFps('29.97'), 30, 'a decimal is ambiguous to the runtime: it steps on 30');
  for (const v of ['', null, undefined, 'abc', '-3', '0', '30/0', '1/2', '500', '1.5/1']) assert.equal(parseFps(v), 30, String(v));
  const at = fps => readRootAttrs(`<div data-composition-id="m" data-duration="2" data-fps="${fps}"></div>`).fps;
  assert.equal(at('30000/1001'), 30000 / 1001); assert.equal(at('29.97'), 30); assert.equal(at('24'), 24); assert.equal(at('60'), 60);
});

// ---------- a fake file system
const RUNTIME_SRC = 'window.__player={renderSeek(){}};/* fake runtime */';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const manifestFor = (src, extra = {}) => JSON.stringify({ version: '0.1.0', sha256: sha(src), artifacts: { iife: 'hyperframe.runtime.iife.js' },
  contract: { globals: { player: '__player', playerReady: '__playerReady', renderReady: '__renderReady', timelines: '__timelines' } }, ...extra });
function fakeFs(files) {
  const map = new Map(Object.entries(files).map(([k, v]) => [path.resolve(k).toLowerCase(), v]));
  const dirs = new Map();
  for (const k of Object.keys(files)) {
    let f = path.resolve(k);
    for (;;) { const d = path.dirname(f); if (d === f) break; const key = d.toLowerCase(); if (!dirs.has(key)) dirs.set(key, new Set()); dirs.get(key).add(path.basename(f)); f = d; }
  }
  const enoent = f => Object.assign(new Error('ENOENT ' + f), { code: 'ENOENT' });
  const reads = [];
  return {
    reads,
    readFile: async (f, enc) => { const k = path.resolve(f).toLowerCase(); reads.push(k); if (!map.has(k)) throw enoent(f); const v = map.get(k); return enc ? v : Buffer.from(v); },
    readdir: async d => { const k = path.resolve(d).toLowerCase(); if (!dirs.has(k)) throw enoent(d); return [...dirs.get(k)]; },
    stat: async f => { const k = path.resolve(f).toLowerCase(); if (map.has(k)) return { isFile: () => true, size: map.get(k).length, mtimeMs: 1 }; if (dirs.has(k)) return { isFile: () => false, size: 0, mtimeMs: 1 }; throw enoent(f); },
  };
}
const HOME = path.resolve('/fakehome');
const NPX = path.join(HOME, 'AppData', 'Local', 'npm-cache', '_npx');
const pkg = (dir, version, src = RUNTIME_SRC, manifest = manifestFor(src)) => ({
  [path.join(dir, 'package.json')]: JSON.stringify({ name: 'hyperframes', version }),
  [path.join(dir, 'dist', 'hyperframe.runtime.iife.js')]: src,
  [path.join(dir, 'dist', 'hyperframe.manifest.json')]: manifest,
});
const npxPkg = (hash, version, ...rest) => pkg(path.join(NPX, hash, 'node_modules', 'hyperframes'), version, ...rest);
const FILM = path.resolve('/films/demo');
const deps = files => ({ ...fakeFs(files), homedir: HOME, env: { LOCALAPPDATA: path.join(HOME, 'AppData', 'Local') }, platform: 'win32' });

test('npx cache folders per platform (npm_config_cache first)', () => {
  assert.deepEqual(npxCacheDirs({ homedir: HOME, env: { LOCALAPPDATA: path.join(HOME, 'AppData', 'Local') }, platform: 'win32' }), [NPX, path.join(HOME, '.npm', '_npx')]);
  assert.deepEqual(npxCacheDirs({ homedir: '/home/u', env: { npm_config_cache: '/cache' }, platform: 'linux' }), [path.join('/cache', '_npx'), path.join('/home/u', '.npm', '_npx')]);
});

test('runtime order 1: the film\'s own node_modules/hyperframes wins', async () => {
  const d = deps({ ...pkg(path.join(FILM, 'node_modules', 'hyperframes'), '0.9.40'), ...npxPkg('aaa', '0.9.72'), [path.join(FILM, 'package.json')]: '{}' });
  const r = await locateRuntime({ filmDir: FILM, deps: d });
  assert.equal(r.ok, true); assert.equal(r.source, 'film'); assert.equal(r.version, '0.9.40');
  assert.equal(r.dir, path.join(FILM, 'node_modules', 'hyperframes', 'dist'));
  assert.equal(r.runtimeFile, path.join(r.dir, 'hyperframe.runtime.iife.js'));
  assert.equal(r.manifest.contract.globals.player, '__player');
});

test('runtime order 2: the version the film pins, from the npx cache', async () => {
  const d = deps({ ...npxPkg('aaa', '0.9.72'), ...npxPkg('bbb', '0.9.61'), ...npxPkg('ccc', '0.9.52'),
    [path.join(FILM, 'package.json')]: JSON.stringify({ scripts: { dev: 'npx --yes hyperframes@0.9.61 preview' } }) });
  const r = await locateRuntime({ filmDir: FILM, deps: d });
  assert.equal(r.source, 'pinned'); assert.equal(r.version, '0.9.61'); assert.equal(r.pinned, '0.9.61'); assert.ok(!r.pinMissing);
});

test('runtime order 3: a pin that is not on this PC falls through to the newest npx copy (reported, not a failure)', async () => {
  const d = deps({ ...npxPkg('ccc', '0.9.52'), ...npxPkg('aaa', '0.9.72'), ...npxPkg('ddd', '0.9.8'),
    [path.join(FILM, 'package.json')]: JSON.stringify({ scripts: { dev: 'npx --yes hyperframes@0.9.61 preview' } }) });
  const r = await locateRuntime({ filmDir: FILM, deps: d });
  assert.equal(r.ok, true); assert.equal(r.source, 'npx'); assert.equal(r.version, '0.9.72', 'semver order, not string order');
  assert.equal(r.pinMissing, true); assert.equal(r.pinned, '0.9.61');
});

test('a range pin (^0.9.72) is satisfied by a newer cached copy: used as the pinned one, not reported missing', async () => {
  const film = JSON.stringify({ devDependencies: { hyperframes: '^0.9.72' } });
  const r = await locateRuntime({ filmDir: FILM, deps: deps({ ...npxPkg('aaa', '0.9.75'), ...npxPkg('bbb', '0.9.52'), ...npxPkg('ccc', '0.10.1'), [path.join(FILM, 'package.json')]: film }) });
  assert.equal(r.ok, true); assert.equal(r.source, 'pinned'); assert.equal(r.version, '0.9.75', 'the newest copy in the range');
  assert.ok(!r.pinMissing); assert.equal(r.pinned, '^0.9.72');
  const r2 = await locateRuntime({ filmDir: FILM, deps: deps({ ...npxPkg('bbb', '0.9.52'), [path.join(FILM, 'package.json')]: film }) });
  assert.equal(r2.source, 'npx'); assert.equal(r2.pinMissing, true, 'nothing in the range');
});

test('one malformed copy (manifest null, iife not a string or outside dist/) never stops the lookup', async () => {
  const nul = npxPkg('n99', '0.9.99', RUNTIME_SRC, 'null');
  const odd = npxPkg('n98', '0.9.98', RUNTIME_SRC, manifestFor(RUNTIME_SRC, { artifacts: { iife: 42 } }));
  const esc = npxPkg('n97', '0.9.97', RUNTIME_SRC, manifestFor(RUNTIME_SRC, { artifacts: { iife: '../package.json' } }));
  const r = await locateRuntime({ deps: deps({ ...nul, ...odd, ...esc, ...npxPkg('good', '0.9.72') }) });
  assert.equal(r.ok, true, r.reason); assert.equal(r.version, '0.9.98', 'a non-string iife falls back to the default file name');
  const r2 = await locateRuntime({ deps: deps({ ...nul, ...esc, ...npxPkg('good', '0.9.72') }) });
  assert.equal(r2.ok, true, r2.reason); assert.equal(r2.version, '0.9.72');
  assert.deepEqual(r2.tried.map(t => t.reason), ['manifest is not an object', 'manifest names a runtime file outside its folder', null]);
  // a dependency that throws inside verifyRuntime (not just a missing file) is that copy's reason, and the next one is tried
  const d = deps({ ...npxPkg('boom', '0.9.99'), ...npxPkg('good', '0.9.72') });
  const stat = d.stat; d.stat = async f => { if (f.includes('boom') && f.endsWith('.js')) return null; return stat(f); };
  const r3 = await locateRuntime({ deps: d });
  assert.equal(r3.ok, true, r3.reason); assert.equal(r3.version, '0.9.72'); assert.equal(r3.tried[0].ok, false);
  // the configured folder is still tried after a broken npx copy
  const cfgPkg = path.resolve('/tools/hyperframes');
  const r4 = await locateRuntime({ config: { hyperframes: { runtimeDir: cfgPkg } }, deps: deps({ ...nul, ...pkg(cfgPkg, '0.9.60') }) });
  assert.equal(r4.ok, true); assert.equal(r4.source, 'config');
});

test('a runtime file over the size cap is not hashed', async () => {
  const d = deps(npxPkg('big', '0.9.72'));
  const stat = d.stat; d.stat = async f => { const st = await stat(f); return f.endsWith('.iife.js') ? { ...st, size: 64 * 1024 * 1024 } : st; };
  const r = await locateRuntime({ deps: d });
  assert.equal(r.ok, false); assert.equal(r.tried[0].reason, 'runtime file is too large');
});

test('runtime order 4: config.hyperframes.runtimeDir (package or dist folder) when nothing else is there', async () => {
  const cfgPkg = path.resolve('/tools/hyperframes');
  for (const runtimeDir of [cfgPkg, path.join(cfgPkg, 'dist')]) {
    const r = await locateRuntime({ filmDir: FILM, config: { hyperframes: { runtimeDir } }, deps: deps(pkg(cfgPkg, '0.9.98')) });
    assert.equal(r.ok, true, runtimeDir); assert.equal(r.source, 'config'); assert.equal(r.version, '0.9.98'); assert.equal(r.dir, path.join(cfgPkg, 'dist'));
  }
});

test('a configured runtimeDir beats the newest npx copy when it fits the pin (or there is none), else stays last', async () => {
  const cfgPkg = path.resolve('/tools/hyperframes');
  const config = { hyperframes: { runtimeDir: cfgPkg } };
  // no pin: the configured folder wins over a newer npx copy
  const r1 = await locateRuntime({ config, deps: deps({ ...npxPkg('aaa', '0.9.99'), ...pkg(cfgPkg, '0.9.60') }) });
  assert.equal(r1.source, 'config'); assert.equal(r1.version, '0.9.60');
  const r1f = await locateRuntime({ filmDir: FILM, config, deps: deps({ ...npxPkg('aaa', '0.9.99'), ...pkg(cfgPkg, '0.9.60'), [path.join(FILM, 'package.json')]: '{}' }) });
  assert.equal(r1f.source, 'config'); assert.ok(!r1f.pinMissing);
  // a pin the configured copy satisfies (and no cached copy does): config, not the newest npx copy
  const pinned = { [path.join(FILM, 'package.json')]: JSON.stringify({ devDependencies: { hyperframes: '^0.9.60' } }) };
  const r2 = await locateRuntime({ filmDir: FILM, config, deps: deps({ ...npxPkg('aaa', '0.10.2'), ...pkg(cfgPkg, '0.9.61'), ...pinned }) });
  assert.equal(r2.source, 'config'); assert.equal(r2.version, '0.9.61'); assert.ok(!r2.pinMissing);
  // a cached copy in the pin still comes first (existing order)
  const r3 = await locateRuntime({ filmDir: FILM, config, deps: deps({ ...npxPkg('bbb', '0.9.70'), ...pkg(cfgPkg, '0.9.61'), ...pinned }) });
  assert.equal(r3.source, 'pinned'); assert.equal(r3.version, '0.9.70');
  // the configured copy misses the pin: the newest npx copy first, the configured one only when nothing else works
  const r4 = await locateRuntime({ filmDir: FILM, config, deps: deps({ ...npxPkg('aaa', '0.10.2'), ...pkg(cfgPkg, '0.8.0'), ...pinned }) });
  assert.equal(r4.source, 'npx'); assert.equal(r4.version, '0.10.2'); assert.equal(r4.pinMissing, true);
  const r5 = await locateRuntime({ filmDir: FILM, config, deps: deps({ ...pkg(cfgPkg, '0.8.0'), ...pinned }) });
  assert.equal(r5.source, 'config'); assert.equal(r5.pinMissing, true);
  assert.equal(r5.tried.filter(t => t.source === 'config').length, 1, 'the configured folder is checked once');
});

test('a copy whose runtime does not match its manifest sha256, or lacks the contract globals, is skipped', async () => {
  const bad = npxPkg('new', '0.9.99', RUNTIME_SRC, manifestFor('something else'));
  const noGlobals = npxPkg('mid', '0.9.90', RUNTIME_SRC, manifestFor(RUNTIME_SRC, { contract: { globals: {} } }));
  const r = await locateRuntime({ deps: deps({ ...bad, ...noGlobals, ...npxPkg('old', '0.9.52') }) });
  assert.equal(r.version, '0.9.52');
  assert.deepEqual(r.tried.map(t => [t.ok, t.reason]), [[false, 'runtime sha256 does not match its manifest'], [false, 'manifest contract lacks the player/renderReady globals'], [true, null]]);
  const v = await verifyRuntime(path.join(NPX, 'new', 'node_modules', 'hyperframes'), deps(bad));
  assert.equal(v.ok, false);
});

test('nothing found: {ok:false} with the reason the user can act on; never throws', async () => {
  const r = await locateRuntime({ filmDir: FILM, deps: deps({}) });
  assert.equal(r.ok, false); assert.equal(r.reason, RUNTIME_MISSING);
  assert.match(r.reason, /npx hyperframes --version/); assert.match(r.reason, /Settings → HyperFrames path/);
  const broken = { ...deps({}), readdir: async () => { throw new Error('boom'); }, readFile: () => { throw new Error('sync boom'); } };
  const r2 = await locateRuntime({ filmDir: FILM, deps: broken });
  assert.equal(r2.ok, false);
  const s = await hyperframesStatus({}, deps({}));
  assert.deepEqual(s, { ok: false, version: null, path: null, source: null, why: RUNTIME_MISSING });
  const s2 = await hyperframesStatus({}, deps(npxPkg('aaa', '0.9.72')));
  assert.equal(s2.ok, true); assert.equal(s2.version, '0.9.72'); assert.equal(s2.source, 'npx');
});

test('the runtime file is hashed once per size and mtime', async () => {
  const d = deps(npxPkg('hash1', '0.9.72'));
  await locateRuntime({ deps: d }); await locateRuntime({ deps: d });
  const iife = d.reads.filter(f => f.endsWith('hyperframe.runtime.iife.js'));
  assert.equal(iife.length, 1);
});

test('a page with its own window.renderOut is a canvas film even with a root data-composition-id: never injected', () => {
  const both = '<html><head></head><body data-composition-id="main" data-duration="4"><canvas></canvas><script>window.renderOut = t => {}; window.READY = true;</script></body></html>';
  assert.notEqual(readRootAttrs(both), null, 'the root is still read as such');
  assert.equal(hyperframesRoot(both), null); assert.equal(isHyperframesFilm(both), false);
  assert.equal(injectHyperframes(both, { query: 'p=x' }), both);
  assert.equal(isHyperframesFilm('<div data-composition-id="m"></div><script>function renderOut(t) {}</script>'), false);
  assert.equal(definesRenderOut('<script>if (window.renderOut === undefined) {}</script>'), false, 'a comparison is not a definition');
  assert.deepEqual(hyperframesRoot(COMPOSITION), readRootAttrs(COMPOSITION));
});

test('fonts: a family named without its own @font-face or a Google Fonts link is reported (the CLI injects its fonts; TakeLoop does not)', async () => {
  const files = new Map(Object.entries({
    'index.html': '<html><head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700&amp;family=JetBrains+Mono&display=swap"><link rel="stylesheet" href="style.css"></head>'
      + '<body><div data-composition-id="main" data-duration="2" style="font-family: &quot;Inter&quot;, sans-serif"><div data-composition-id="s" data-composition-src="compositions/s.html"></div></div></body></html>',
    'style.css': '@font-face { font-family: "Brand Sans"; src: url(assets/brand.woff2); } h1 { font-family: "Brand Sans", system-ui; } p { font-family: Arial, sans-serif; }',
    'compositions/s.html': '<template><div data-composition-id="s"><style>.t { font-family: "JetBrains Mono", monospace } .u { font-family: Lato, serif } .v { font-family: var(--f) }</style></div></template>',
  }));
  const dir = path.resolve('/film');
  const readFile = async f => { const k = path.relative(dir, f).replace(/\\/g, '/'); if (!files.has(k)) throw new Error('ENOENT'); return files.get(k); };
  assert.deepEqual(await undeclaredFonts(dir, 'index.html', null, { readFile }), [{ family: 'Lato', file: 'compositions/s.html' }]);
  files.set('index.html', files.get('index.html').replace('fonts.googleapis.com/css2?family=Inter:wght@400;700&amp;family=JetBrains+Mono', 'example.com/x'));
  assert.deepEqual(await undeclaredFonts(dir, 'index.html', null, { readFile }), [], 'a font stylesheet from another host: unknowable, nothing reported');
});
