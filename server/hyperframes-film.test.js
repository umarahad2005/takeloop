// A HyperFrames film in the hub: the scan lists it as film type 'hyperframes', live.js injects the runtime and the
// bridge into its root page only, serves both scripts, answers media range requests, and liveInfo / tl_live say why
// when the runtime is missing. The runtime comes from a fake npx cache (never the real one on this PC).
import './test-env.js';   // first: keeps a lone `node --test` run out of the install's data/ folder
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Writable } from 'node:stream';
import { spawnSync } from 'node:child_process';

const root = path.resolve('.test-tmp', 'hf-film');
fs.rmSync(root, { recursive: true, force: true });
const fakeHome = path.join(root, 'home'), npxCache = path.join(root, 'npm-cache');
fs.mkdirSync(fakeHome, { recursive: true });
// every place locateRuntime looks for an npx cache points into this test's folder
Object.assign(process.env, { npm_config_cache: npxCache, LOCALAPPDATA: path.join(fakeHome, 'AppData', 'Local'), USERPROFILE: fakeHome, HOME: fakeHome });

const { describeProject } = await import('./scan.js');
const live = await import('./live.js');
const { clearRuntimeCache, RUNTIME_MISSING } = await import('./hyperframes.js');

const COMPOSITION = `<!doctype html>
<html><head><meta charset="utf-8"><script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script><link rel="stylesheet" href="/style.css"></head>
<body>
  <div id="root" data-composition-id="main" data-duration="12" data-width="1080" data-height="1920" data-fps="25">
    <div id="sub" data-composition-id="sub" data-composition-src="compositions/sub.html"></div>
    <video src="assets/clip.mp4" data-start="2" data-duration="3" muted></video>
  </div>
  <script>window.__timelines = { main: gsap.timeline({ paused: true }) };</script>
</body></html>`;
const SUB = `<template><div data-composition-id="sub" data-width="1080" data-height="1920"></div></template>`;
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
function film(name, files) {
  const d = path.join(root, 'films', name);
  for (const [rel, s] of Object.entries(files)) write(path.join(d, rel), s);
  return d;
}
const hfDir = film('demo', { 'index.html': COMPOSITION, 'compositions/sub.html': SUB, 'package.json': JSON.stringify({ scripts: { dev: 'npx --yes hyperframes@0.9.61 preview' } }) });
// media for the range test lives in its own folder, so the scan test never needs ffprobe
const mediaDir = film('media', { 'assets/clip.mp4': Buffer.alloc(1000, 7) });
const canvasDir = film('canvas', { 'index.html': '<html><body><canvas></canvas><script>window.renderOut = t => {}; window.READY = true;</script></body></html>' });
const proj = (dir, extra = {}) => ({ id: crypto.createHash('sha1').update(dir).digest('hex').slice(0, 12), name: path.basename(dir), path: dir, root: path.dirname(dir), rootType: 'container', ...extra });

function installRuntime(version) {
  const dist = path.join(npxCache, '_npx', 'abc' + version.replace(/\./g, ''), 'node_modules', 'hyperframes', 'dist');
  const src = `/* fake hyperframes runtime ${version} */ window.__player = null;`;
  write(path.join(dist, 'hyperframe.runtime.iife.js'), src);
  write(path.join(dist, 'hyperframe.manifest.json'), JSON.stringify({ sha256: crypto.createHash('sha256').update(src).digest('hex'), artifacts: { iife: 'hyperframe.runtime.iife.js' }, contract: { globals: { player: '__player', renderReady: '__renderReady', timelines: '__timelines' } } }));
  write(path.join(dist, '..', 'package.json'), JSON.stringify({ name: 'hyperframes', version }));
  clearRuntimeCache();
  return src;
}

function fakeRes() {
  const chunks = [];
  const w = new Writable({ write(c, e, cb) { chunks.push(Buffer.from(c)); cb(); } });
  w.status = 0; w.headers = {}; w.headersSent = false;
  w.writeHead = (code, h = {}) => { w.status = code; w.headers = h; w.headersSent = true; return w; };
  const end = w.end.bind(w);
  w.end = (d, ...rest) => { if (d && typeof d !== 'function') chunks.push(Buffer.from(d)); return end(...rest.filter(x => typeof x === 'function')); };
  w.done = new Promise(r => w.on('finish', r));
  w.text = () => Buffer.concat(chunks).toString('utf8');
  w.bytes = () => Buffer.concat(chunks);
  return w;
}
const req = (headers = {}) => ({ method: 'GET', headers });
async function get(p, rel, headers) { const res = fakeRes(); live.serve(req(headers), res, p, rel); await res.done; return res; }

test('scan: a folder whose index.html has a root data-composition-id is film type hyperframes, with its size, length and fps', async () => {
  const d = await describeProject(proj(hfDir));
  assert.equal(d.filmType, 'hyperframes');
  assert.equal(d.family, 'hyperframes', 'no render.js: listed as a HyperFrames film');
  assert.deepEqual(d.hyperframes, { id: 'main', width: 1080, height: 1920, duration: 12, fps: 25 });
  assert.equal(d.render.w, 1080); assert.equal(d.render.h, 1920); assert.equal(d.render.fps, 25);
  assert.equal(d.filmDur, 12);
  // no render.js: the template's chunk layout (jobs.js recipe: 60-frame chunks at the root's fps), so notes get chunk numbers
  assert.equal(d.render.chunkFrames, 60); assert.equal(d.render.chunkSec, 60 / 25); assert.equal(d.render.family, 'A'); assert.equal(d.render.supportsOnly, true);
  assert.equal(d.render.script, null, "the template is never named as the film's own script (recipe would stop using it)");
  const c = await describeProject(proj(canvasDir));
  assert.equal(c.filmType, null); assert.equal(c.hyperframes, null);
  assert.equal(live.liveCapable(d), true, 'playable live even without window.renderOut in its own code');
  assert.equal(live.liveCapable({ ...proj(hfDir), id: d.id + '-untyped' }), false, 'without the hyperframes film type only a renderOut hook makes a page live');
});

test('live: only the root page gets the runtime (in <head>) and the bridge (end of <body>), after the absolute-path rewrite', async () => {
  const p = proj(hfDir, { filmType: 'hyperframes' });
  const res = await get(p, 'index.html');
  assert.equal(res.status, 200);
  const html = res.text();
  assert.ok(html.includes(`<script src="/__tl/hf-runtime.js?p=${p.id}"`), 'runtime tag keeps its absolute /__tl/ path');
  assert.ok(html.includes('<script src="/__tl/hf-bridge.js"'));
  assert.ok(html.indexOf('/__tl/hf-runtime.js') < html.indexOf('</head>'));
  assert.ok(html.indexOf('/__tl/hf-bridge.js') > html.indexOf('window.__timelines') && html.indexOf('/__tl/hf-bridge.js') < html.indexOf('</body>'));
  assert.ok(html.includes(`href="/live/${p.id}/style.css"`), 'the page\'s own absolute paths still point into the film');
  assert.ok(!html.includes(`/live/${p.id}/__tl/`));
  const sub = await get(p, 'compositions/sub.html');
  assert.equal(sub.text(), SUB, 'a sub-composition is served unchanged');
  const canvas = await get(proj(canvasDir), 'index.html');
  assert.ok(!canvas.text().includes('/__tl/'), 'canvas films are untouched');
});

test('live: media answers range requests (206, 416) and whole-file requests', async () => {
  const p = proj(mediaDir);
  const part = await get(p, 'assets/clip.mp4', { range: 'bytes=100-199' });
  assert.equal(part.status, 206); assert.equal(part.headers['Content-Range'], 'bytes 100-199/1000'); assert.equal(part.bytes().length, 100);
  assert.equal(part.headers['Content-Type'], 'video/mp4'); assert.equal(part.headers['Accept-Ranges'], 'bytes'); assert.equal(part.headers['Cache-Control'], 'no-store');
  const tail = await get(p, 'assets/clip.mp4', { range: 'bytes=-10' });
  assert.equal(tail.status, 206); assert.equal(tail.bytes().length, 10);
  const bad = await get(p, 'assets/clip.mp4', { range: 'bytes=5000-' });
  assert.equal(bad.status, 416);
  const whole = await get(p, 'assets/clip.mp4');
  assert.equal(whole.status, 200); assert.equal(whole.bytes().length, 1000);
});

test('liveInfo without a runtime: a clear reason instead of a crash; the runtime route says it to the page', async () => {
  clearRuntimeCache();
  const p = proj(hfDir, { filmType: 'hyperframes' });
  const li = await live.liveInfo(p);
  assert.equal(li.ok, false); assert.equal(li.type, 'hyperframes'); assert.equal(li.reason, RUNTIME_MISSING);
  const res = fakeRes(); await live.serveHf(req(), res, 'runtime', p); await res.done;
  assert.equal(res.status, 200); assert.match(res.headers['Content-Type'], /javascript/);
  assert.match(res.text(), /window\.__vhError = window\.HF_ERROR = "HyperFrames runtime not found/);
});

test('liveInfo with a runtime: fps / length / size from the root, no renderOut check; both /__tl/ scripts are JavaScript', async () => {
  const src = installRuntime('0.9.72');
  const p = proj(hfDir, { filmType: 'hyperframes' });
  const li = await live.liveInfo(p);
  assert.equal(li.ok, true, li.reason);
  assert.equal(li.type, 'hyperframes'); assert.equal(li.page, 'index.html'); assert.equal(li.url, `/live/${p.id}/index.html`);
  assert.equal(li.fps, 25); assert.equal(li.dur, 12); assert.equal(li.durFrom, 'composition'); assert.equal(li.w, 1080); assert.equal(li.h, 1920);
  assert.equal(li.audio, null, 'no audio/mix: no sound (never a random audio file)');
  assert.deepEqual({ version: li.runtime.version, source: li.runtime.source, pinned: li.runtime.pinned, pinMissing: li.runtime.pinMissing }, { version: '0.9.72', source: 'npx', pinned: '0.9.61', pinMissing: true });
  const rt = fakeRes(); await live.serveHf(req(), rt, 'runtime', p); await rt.done;
  assert.equal(rt.status, 200); assert.match(rt.headers['Content-Type'], /javascript/); assert.equal(rt.text(), src); assert.equal(rt.headers['X-TakeLoop-HF-Version'], '0.9.72');
  const br = fakeRes(); await live.serveHf(req(), br, 'bridge', null); await br.done;
  assert.equal(br.status, 200); assert.match(br.headers['Content-Type'], /javascript/);
  const bridge = br.text();
  for (const name of ['window.READY', 'renderOutAsync', 'renderOut', 'VH_CONFIG', '__player', 'renderSeek', '__hfWaitForSeekCompletion']) assert.ok(bridge.includes(name), name);
  assert.equal(bridge, fs.readFileSync(live.HF_BRIDGE_FILE, 'utf8'));
});

test('a canvas film with its own renderOut and a root data-composition-id stays a canvas film everywhere', async () => {
  installRuntime('0.9.72');
  // the hook in a script the page loads (examples/hello-film's shape), and inline
  const linked = film('both-linked', { 'index.html': '<html><head></head><body data-composition-id="main" data-duration="4"><canvas></canvas><script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script><script src="film.js"></script></body></html>',
    'film.js': '(function () { window.renderOut = function (t) { }; window.READY = true; })();' });
  const dl = await describeProject(proj(linked));
  assert.equal(dl.filmType, null, 'renderOut in film.js'); assert.equal(dl.hyperframes, null);
  const pl = proj(linked, { filmType: null, outputs: [] });
  assert.equal(live.liveCapable(pl), true);
  const ll = await live.liveInfo(pl); assert.equal(ll.ok, true, ll.reason); assert.notEqual(ll.type, 'hyperframes');
  assert.ok(!(await get(pl, 'index.html')).text().includes('/__tl/'), 'no runtime or bridge injected');
  const both = film('both', { 'index.html': '<html><head></head><body data-composition-id="main" data-duration="4"><canvas></canvas><script>window.renderOut = t => {}; window.READY = true;</script></body></html>' });
  const d = await describeProject(proj(both));
  assert.equal(d.filmType, null); assert.equal(d.hyperframes, null);
  const p = proj(both, { filmType: null, outputs: [] });
  assert.equal(live.liveCapable(p), true, 'its own hook plays it');
  const li = await live.liveInfo(p);
  assert.equal(li.ok, true, li.reason); assert.notEqual(li.type, 'hyperframes'); assert.equal(li.runtime, undefined);
  assert.ok(!(await get(p, 'index.html')).text().includes('/__tl/'), 'no runtime or bridge injected');
});

test('a linked script with a cache-busting query (film.js?v=2) that defines renderOut keeps the film a canvas film', async () => {
  const d = film('both-linked-query', { 'index.html': '<html><head></head><body data-composition-id="main" data-duration="4"><canvas></canvas><script src="film.js?v=2"></script><script src="./more.js#x"></script></body></html>',
    'film.js': 'window.renderOut = function (t) { }; window.READY = true;', 'more.js': '' });
  const desc = await describeProject(proj(d));
  assert.equal(desc.filmType, null); assert.equal(desc.hyperframes, null);
});

test('renderOut in a script with an unquoted src, a module the linked one imports, or src/ keeps the film a canvas film', async () => {
  installRuntime('0.9.72');
  const ROOT = body => '<html><head></head><body data-composition-id="main" data-duration="4"><canvas></canvas>' + body + '</body></html>';
  const cases = {
    unquoted: { 'index.html': ROOT('<script src=film.js></script>'), 'film.js': 'window.renderOut = function (t) { }; window.READY = true;' },
    imported: { 'index.html': ROOT('<script type=module src=/src/main.js></script>'), 'src/main.js': "import { boot } from './app/boot.js';\nimport './film.js';\nboot();",
      'src/app/boot.js': 'export const boot = () => {};', 'src/film.js': "import '../lib/draw.js';", 'lib/draw.js': 'window.renderOut = (t) => {}; window.READY = true;' },
    vite: { 'index.html': ROOT('<script type="module" src="/main.ts"></script>'), 'src/deep/film.mjs': 'window.renderOut = t => {};' },
  };
  for (const [name, files] of Object.entries(cases)) {
    const d = film('canvas-' + name, files);
    const desc = await describeProject(proj(d));
    assert.equal(desc.filmType, null, name + ': not typed hyperframes'); assert.equal(desc.hyperframes, null, name);
    const li = await live.liveInfo(proj(d, { filmType: null, outputs: [] }));
    assert.equal(li.ok, true, name + ': ' + li.reason); assert.notEqual(li.type, 'hyperframes', name);
  }
  // an import that leaves the film folder is never read; a HyperFrames film with a plain linked script stays one
  const out = film('hf-import-outside', { 'index.html': COMPOSITION.replace('</body>', '<script type=module src=app.js></script></body>'), 'app.js': "import '../canvas-unquoted/film.js';" });
  assert.equal((await describeProject(proj(out))).filmType, 'hyperframes');
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0 && spawnSync('ffprobe', ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0;
test('live sound follows the composition: a stamped mix is rebuilt after a data-volume edit; another sound file is never touched', { skip: !hasFfmpeg && 'ffmpeg not on PATH' }, async () => {
  const d = film('hf-live-mix', { 'index.html': '' });
  spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', path.join(d, 'tone.wav')], { windowsHide: true });
  const page = v => '<div data-composition-id="m" data-duration="2"><audio id="music" src="tone.wav" data-start="0" data-volume="' + v + '"></audio></div>';
  write(path.join(d, 'index.html'), page(0.8));
  const p = proj(d, { filmType: 'hyperframes' }), mix = path.join(d, 'audio', 'mix.wav');
  const stampVolume = () => JSON.parse(fs.readFileSync(path.join(d, '.takeloop', 'hfaudio.json'), 'utf8')).tracks[0].volume;
  let rebuilt = 0;
  const first = await live.startLiveMix(p, { type: 'hyperframes', page: 'index.html', audio: null, audioPath: null }, { onRebuilt: () => rebuilt++ });
  assert.equal(first.action, 'built', JSON.stringify(first)); assert.equal(stampVolume(), 0.8); assert.equal(rebuilt, 0, 'a first mix reaches the players through the code watcher');
  // the film now plays its mix (audioName comes back as audio\mix.wav on Windows): an edit to the volume rebuilds it
  write(path.join(d, 'index.html'), page(0.2));
  const playing = { type: 'hyperframes', page: 'index.html', audio: '/media?p=x', audioPath: path.join(d, 'audio\\mix.wav'.replace(/\\/g, path.sep)) };
  const again = await live.startLiveMix(p, playing, { onRebuilt: () => rebuilt++ });
  assert.equal(again.action, 'built'); assert.equal(stampVolume(), 0.2); assert.equal(rebuilt, 1, 'open players are told to load the new sound');
  assert.equal((await live.startLiveMix(p, playing)).action, 'fresh', 'nothing changed: nothing rebuilt');
  // a film playing another file (live.audio, its own final.wav): never rebuilt from the live route
  write(path.join(d, 'index.html'), page(0.5));
  assert.equal(live.startLiveMix(p, { ...playing, audioPath: path.join(d, 'audio', 'final.wav') }), null);
  assert.equal(stampVolume(), 0.2);
  // an edit while a build runs: one more pass after it, with the newest markup
  const one = live.startLiveMix(p, playing); write(path.join(d, 'index.html'), page(0.3)); live.startLiveMix(p, playing);
  await one; for (let i = 0; i < 100 && stampVolume() !== 0.3; i++) await new Promise(r => setTimeout(r, 50));
  assert.equal(stampVolume(), 0.3);
  assert.ok(fs.existsSync(mix));
});

test('a HyperFrames live.page in a film whose index.html is not one: refused with what to do, never a silent READY wait', async () => {
  installRuntime('0.9.72');
  const d = film('hf-other-page', { 'index.html': '<html><body><p>landing</p></body></html>', 'film.html': COMPOSITION, '.takeloop/project.json': JSON.stringify({ live: { page: 'film.html' } }) });
  const desc = await describeProject(proj(d));
  assert.equal(desc.filmType, null, 'the scan reads index.html');
  const li = await live.liveInfo(proj(d, { filmType: null, outputs: [] }));
  assert.equal(li.ok, false); assert.equal(li.page, 'film.html'); assert.match(li.reason, /index\.html as its root composition/);
});

test('injection reaches only the page the film plays from, never a sub-composition file the runtime fetches', async () => {
  const bare = '<html><body><div data-composition-id="sub2" data-duration="2"><p>no template</p></div><script>window.__timelines["sub2"] = gsap.timeline({ paused: true });</script></body></html>';
  const d = film('bare-sub', { 'index.html': COMPOSITION, 'compositions/bare.html': bare });
  const p = proj(d, { filmType: 'hyperframes' });
  assert.equal((await get(p, 'compositions/bare.html')).text(), bare, 'a template-less sub-composition is served as written');
  assert.ok((await get(p, 'index.html')).text().includes('/__tl/hf-runtime.js'));
  assert.ok(!(await get(p, 'index.html', { 'sec-fetch-dest': 'empty' })).text().includes('/__tl/'), 'a fetch() of the page itself is not injected');
  const odd = await get(p, 'a%zz.html'); assert.equal(odd.status, 404, 'a malformed escape is a missing file, not a crash');
});

test('scan: source footage in assets/ of a HyperFrames film is never listed as its output', async () => {
  const d = film('hf-assets', { 'index.html': COMPOSITION, 'assets/footage/wiki.mp4': Buffer.alloc(2000, 3) });
  const desc = await describeProject(proj(d));
  assert.equal(desc.filmType, 'hyperframes');
  assert.deepEqual(desc.outputs, []); assert.equal(desc.latest, null);
});
