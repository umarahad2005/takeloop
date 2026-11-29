import { norm } from './util.js';
// The example films: a first-run helper copies one into the default films folder so a new user (and their Claude) can
// see the whole loop — live preview, notes, render — before writing a film of their own.
//   hello-film        (default) a canvas film with render.js and sound
//   hello-hyperframes a HyperFrames composition (live preview through the injected runtime, docs/PROJECT-CONTRACT.md §2.1)
import fs from 'node:fs';
import path from 'node:path';
import { config, saveConfig, defaultFilmsDir } from './config.js';
import { HUB_DIR, isInside } from './util.js';
import { FILM_DIR_RE } from './compat.js';

// the only names install() accepts (a request body never becomes a path)
export const EXAMPLES = Object.freeze({
  'hello-film': 'a 10-second canvas film: live preview, notes, a chunked render with sound',
  'hello-hyperframes': 'an 8-second HyperFrames composition: live preview through the HyperFrames runtime on this PC',
});
export const DEFAULT_EXAMPLE = 'hello-film';
const srcOf = name => path.join(HUB_DIR, 'examples', name);
// never carry an old .takeloop / .videohub history from the source into a new film  rebrand:keep
const SKIP = new RegExp(`^(?:node_modules|render|${FILM_DIR_RE}|out|takeloop-project\\.json)$`, 'i');

function pick(name) {
  const n = name == null || name === '' ? DEFAULT_EXAMPLE : String(name);
  if (!Object.hasOwn(EXAMPLES, n)) throw Object.assign(new Error('Unknown example: ' + n + ' (one of ' + Object.keys(EXAMPLES).join(', ') + ')'), { code: 400 });
  return n;
}
// where the copy goes: the first enabled container root, else the default films folder (added as a root)
function target() {
  const r = (config().roots || []).find(x => x.enabled !== false && x.type === 'container' && !x.session && fs.existsSync(x.path));   // a session's videos/ folder is not the workspace
  return r ? r.path : defaultFilmsDir();
}
function one(name, dir) {
  return { name, about: EXAMPLES[name], available: fs.existsSync(path.join(srcOf(name), 'index.html')), source: srcOf(name),
    target: path.join(dir, name), installed: fs.existsSync(path.join(dir, name, 'index.html')) };
}
// top-level fields describe the default example (what the Welcome panel reads); `examples` lists every one
export function info() {
  const dir = target(), list = Object.keys(EXAMPLES).map(n => one(n, dir));
  const d = list.find(e => e.name === DEFAULT_EXAMPLE);
  return { available: d.available, source: d.source, target: d.target, installed: d.installed, examples: list };
}
function copyDir(a, b) {
  fs.mkdirSync(b, { recursive: true });
  for (const e of fs.readdirSync(a, { withFileTypes: true })) {
    if (SKIP.test(e.name)) continue;
    const s = path.join(a, e.name), d = path.join(b, e.name);
    if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d, fs.constants.COPYFILE_EXCL);
  }
}
export function install(name) {
  const n = pick(name), SRC = srcOf(n);
  if (!fs.existsSync(path.join(SRC, 'index.html'))) throw Object.assign(new Error(`The example film is missing from this install (examples/${n}).`), { code: 404 });
  const dir = target();
  let dest = path.join(dir, n);
  for (let k = 2; fs.existsSync(dest); k++) dest = path.join(dir, `${n}-${k}`);
  copyDir(SRC, dest);
  // its TakeLoop settings (title, length) — never notes or versions someone left in the example folder. Kept in the repo
  // as takeloop-project.json (no dot folder: GitHub's browser upload drops names that start with a dot)
  const pj = [path.join(SRC, 'takeloop-project.json'), path.join(SRC, '.takeloop', 'project.json')].find(f => fs.existsSync(f));
  if (pj) { fs.mkdirSync(path.join(dest, '.takeloop'), { recursive: true }); fs.copyFileSync(pj, path.join(dest, '.takeloop', 'project.json')); }
  // make sure the folder it went to is a root TakeLoop scans
  const roots = config().roots || [];
  if (!roots.some(r => r.enabled !== false && isInside(dest, r.path))) saveConfig({ roots: [{ path: dir, type: 'container', enabled: true }, ...roots.filter(r => norm(r.path) !== norm(dir))] });
  return { ok: true, name: n, path: dest };
}
export function routes(route, readBody, rescan) {
  route('GET', '/api/example', () => info());
  // body {name?: 'hello-film' | 'hello-hyperframes'}; no body = hello-film
  route('POST', '/api/example/install', async req => { const b = await readBody(req).catch(() => ({})); const r = install(b && b.name); await rescan(); return r; });
}
