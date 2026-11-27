// The example films: info() keeps the Welcome panel's fields for hello-film and lists every example; install() copies the
// one asked for (default hello-film) and refuses names that are not examples. Runs in a child process with its own data
// and workspace folders, so it never touches the shared .test-tmp films folder or a real config.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const EX = pathToFileURL(path.join(import.meta.dirname, 'example.js')).href;

function run(code) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-example-'));   // removed by the caller after its checks
  const env = { ...process.env, TAKELOOP_DATA_DIR: path.join(tmp, 'data'), TAKELOOP_BASE_DIR: path.join(tmp, 'base'), TAKELOOP_NO_WINDOW: '1' };
  const script = `const ex = await import(${JSON.stringify(EX)}); const out = await (async () => { ${code} })(); console.log(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  if (r.status !== 0) fs.rmSync(tmp, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  return { out: JSON.parse(r.stdout.trim().split('\n').pop()), tmp };
}

test('info keeps the default example at the top level and lists both examples', () => {
  const { out, tmp } = run('return ex.info();');
  try {
    assert.equal(path.basename(out.target), 'hello-film');
    assert.equal(out.available, true);
    assert.equal(out.installed, false);
    assert.deepEqual(out.examples.map(e => e.name), ['hello-film', 'hello-hyperframes']);
    assert.ok(out.examples.every(e => e.available && !e.installed));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('install copies the HyperFrames example with its settings, and the default is still hello-film', () => {
  const { out, tmp } = run(`const a = ex.install('hello-hyperframes'), b = ex.install(), c = ex.install('hello-hyperframes');
    let bad = null; try { ex.install('../hello-film'); } catch (e) { bad = e.code; }
    return { a, b, c, bad, info: ex.info() };`);
  try {
    assert.equal(out.a.name, 'hello-hyperframes');
    assert.ok(fs.existsSync(path.join(out.a.path, 'index.html')));
    assert.ok(fs.existsSync(path.join(out.a.path, 'compositions', 'scenes.html')));
    assert.ok(fs.existsSync(path.join(out.a.path, 'render.js')));
    assert.ok(fs.existsSync(path.join(out.a.path, '.takeloop', 'project.json')));
    assert.equal(fs.existsSync(path.join(out.a.path, 'takeloop-project.json')), false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out.a.path, '.takeloop', 'project.json'), 'utf8')).title, 'Hello, HyperFrames');
    assert.equal(out.b.name, 'hello-film');
    assert.equal(path.basename(out.c.path), 'hello-hyperframes-2');
    assert.equal(out.bad, 400);
    assert.equal(out.info.installed, true);
    assert.ok(out.info.examples.every(e => e.installed));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('the HyperFrames example is a root composition with GSAP from a pinned CDN URL and no media files', async () => {
  const { isHyperframesPage, readRootAttrs } = await import('./hyperframes.js');
  const dir = path.join(import.meta.dirname, '..', 'examples', 'hello-hyperframes'), html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.equal(isHyperframesPage(html), true);
  assert.deepEqual(readRootAttrs(html), { id: 'main', width: 1920, height: 1080, duration: 8, fps: 30 });
  assert.match(html, /<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/gsap@\d+\.\d+\.\d+\/dist\/gsap\.min\.js"><\/script>/);
  const files = fs.readdirSync(dir, { recursive: true }).map(String);
  assert.ok(!files.some(f => /gsap|\.(mp4|webm|mov|mp3|wav|m4a|png|jpe?g|webp|woff2?|ttf)$/i.test(f)), files.join(', '));
  assert.equal(fs.existsSync(path.join(dir, 'package.json')), false);   // no pinned hyperframes version: any copy on the PC plays it
});

test('the HyperFrames example renders with a copy of the template render.js (family A)', () => {
  const root = path.join(import.meta.dirname, '..');
  const ex = fs.readFileSync(path.join(root, 'examples', 'hello-hyperframes', 'render.js'), 'utf8');
  assert.equal(ex, fs.readFileSync(path.join(root, 'templates', 'hyperframes-film', 'render.js'), 'utf8'), 'copy templates/hyperframes-film/render.js into examples/hello-hyperframes again');
  assert.match(ex, /\bCH\s*=\s*\d+/); assert.match(ex, /process\.env\.ONLY\b/); assert.match(ex, /chunks/);   // what makes it family A (scan.js)
});
