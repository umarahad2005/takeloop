// HyperFrames films (HTML + one paused GSAP timeline per composition, rendered by the HyperFrames runtime).
// A folder whose index.html has a root element with data-composition-id (not inside a <template>: those are
// sub-compositions) is film type 'hyperframes'. The page does not load the runtime itself (the HyperFrames CLI's file
// server injects it), so TakeLoop finds a local copy of the runtime and injects it plus engine-hooks/hf-bridge.js
// when it serves the page (live.js). See docs/takeloop/spike-hyperframes/REPORT.md.
//
// Licence: the runtime is Apache-2.0 and is only READ from the user's own install (film node_modules, npx cache or a
// configured folder); it is never copied into this repo. GSAP is not open source: the compositions load it from a CDN,
// TakeLoop never bundles it.
//
// Everything here is async or pure, never throws to callers, and takes its file system and folders as injectable
// dependencies (tests pass a fake).
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

// any spawn of the hyperframes CLI (lint/check/render) gets these; never run `hyperframes events`
export const HF_ENV = Object.freeze({ HYPERFRAMES_NO_TELEMETRY: '1', DO_NOT_TRACK: '1' });
// TakeLoop's template render script (templates/hyperframes-film/render.js) renders chunks of this many frames;
// jobs.js recipe() and scan.js describe() both use it, so notes get the same chunk numbers the renders use
export const HF_CHUNK_FRAMES = 60;
export const RUNTIME_MISSING = 'HyperFrames runtime not found: run npx hyperframes --version once (with HYPERFRAMES_NO_TELEMETRY=1 and DO_NOT_TRACK=1 set), or set Settings → HyperFrames path';
export const DEFAULT_FPS = 30;
// the headless browser flags every HyperFrames frame is made with: the render (templates/hyperframes-film/render.js keeps
// the same list, checked by a test) and the note pictures / Save frame (hfshot.js), so a note picture at t matches the
// rendered frame at t. --disable-gpu: GPU rasterisation gave run-to-run differences in large animated text; software
// raster is deterministic. TAKELOOP_HF_GPU=1 keeps the GPU (faster for WebGL-heavy films).
export const HF_BROWSER_ARGS = Object.freeze(['--force-color-profile=srgb', '--hide-scrollbars', '--mute-audio', '--force-device-scale-factor=1', '--no-first-run',
  '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows', '--font-render-hinting=none']);
export const hfBrowserArgs = (env = process.env) => [...HF_BROWSER_ARGS, ...(env.TAKELOOP_HF_GPU === '1' ? [] : ['--disable-gpu'])];

// ---------- the page
// the HTML with <template>, <script>, <style> and comments blanked out (same length, so offsets stay valid)
function visibleMarkup(html) {
  let s = String(html || '');
  const blank = m => ' '.repeat(m.length);
  s = s.replace(/<!--[\s\S]*?(?:-->|$)/g, blank)
    .replace(/<script\b[\s\S]*?(?:<\/script\s*>|$)/gi, blank)
    .replace(/<style\b[\s\S]*?(?:<\/style\s*>|$)/gi, blank);
  // innermost templates first, so a template inside a template goes too
  for (let i = 0, prev = null; i < 8 && prev !== s; i++) { prev = s; s = s.replace(/<template\b(?:(?!<template\b)[\s\S])*?<\/template\s*>/gi, blank); }
  s = s.replace(/<template\b[\s\S]*$/i, blank);   // an unclosed template hides the rest
  return s;
}
const ATTR_RE = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
function attrsOf(tag) {
  const out = {}; const body = tag.replace(/^<[\w-]+/, '').replace(/\/?>$/, '');
  for (const m of body.matchAll(ATTR_RE)) { const k = m[1].toLowerCase(); if (!(k in out)) out[k] = m[2] ?? m[3] ?? m[4] ?? ''; }
  return out;
}
// the first element outside <template>/<script>/<style>/comments that carries data-composition-id
function rootTag(html) {
  const s = visibleMarkup(html);
  const m = /<[a-zA-Z][\w-]*\b[^>]*?\sdata-composition-id(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?[^>]*>/i.exec(s);
  return m ? attrsOf(m[0]) : null;
}
export function isHyperframesPage(html) {
  try { const a = rootTag(html); return !!(a && String(a['data-composition-id'] || '').trim()); } catch { return false; }
}
const posNum = v => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? n : null; };
// data-fps read the way the HyperFrames runtime reads it (0.9.52 / 0.9.72): an integer ("24") or an integer fraction
// ("30000/1001" = 29.97), between 1 and 240; anything else (a decimal such as "29.97", junk, unset) is DEFAULT_FPS, which
// is what the runtime then steps on. engine-hooks/hf-bridge.js compFps has the same rule.
export function parseFps(v) {
  const s = String(v ?? '').trim(); let n = NaN, d = 1;
  if (s.includes('/')) { const parts = s.split('/'); if (parts.length === 2) { n = Number(parts[0]); d = Number(parts[1]); } }
  else if (/^-?\d+$/.test(s)) n = Number(s);
  if (!(Number.isInteger(n) && Number.isInteger(d) && n > 0 && d > 0)) return DEFAULT_FPS;
  const f = n / d; return f >= 1 && f <= 240 ? f : DEFAULT_FPS;
}
// { id, width, height, duration, fps } of the root composition, or null when the page is not a HyperFrames page.
// width/height/duration are null when the root does not say; fps is data-fps as the runtime reads it (parseFps), else 30.
export function readRootAttrs(html) {
  let a; try { a = rootTag(html); } catch { a = null; }
  if (!a || !String(a['data-composition-id'] || '').trim()) return null;
  const w = posNum(a['data-width']), h = posNum(a['data-height']);
  return { id: String(a['data-composition-id']).trim(), width: w ? Math.round(w) : null, height: h ? Math.round(h) : null,
    duration: posNum(a['data-duration']), fps: parseFps(a['data-fps']) };
}

// A canvas film that defines its own window.renderOut is never a HyperFrames film, even when its root also carries
// data-composition-id: its hook draws the frames, and the bridge would replace it and wait for timelines that never
// come. hyperframesRoot reads the page's own markup (injectHyperframes uses it); hyperframesFilmRoot also reads the
// local scripts the page loads (<script src="film.js">, as the canvas films in examples/ and templates/ do, the modules
// they import and the film's src/ folder: filmDefinesRenderOut), and the scan
// (filmType) and liveInfo go through it, so every decision point agrees (live.js serve injects only into a film the scan
// typed 'hyperframes').
const RENDER_OUT_RE = /\b(?:window|globalThis|self)\.renderOut\s*=(?!=)|\bfunction\s+renderOut\s*\(/;
export const definesRenderOut = html => RENDER_OUT_RE.test(String(html || ''));
// the root attributes (readRootAttrs) when the page is a HyperFrames film, else null
export function hyperframesRoot(html) {
  const a = readRootAttrs(html);
  return a && !definesRenderOut(html) ? a : null;
}
export const isHyperframesFilm = html => !!hyperframesRoot(html);
// local scripts a page loads: relative to the page, '/x.js' from the film folder; never a URL (CDN GSAP) or a file
// outside the film. Quoted or unquoted src (<script src=film.js>); a cache-busting query or hash (film.js?v=2) is
// allowed and dropped (not captured).
export const LINKED_JS_RE = /<script\b[^>]*\ssrc=(?:"([^"':?#]+\.m?js)[^"]*"|'([^"':?#]+\.m?js)[^']*'|([^\s"'>:?#]+\.m?js))/gi;
// static relative imports inside a linked module: import x from './a.js', import './a.js', export ... from './a.js'
const IMPORT_RE = /(?:^|[;\s}])(?:import|export)\b(?:[^'";]*?\bfrom)?\s*["'](\.{1,2}\/[^"'?#]+\.m?js)(?:[?#][^"']*)?["']/g;
const inFilm = (film, f) => f === film || f.startsWith(film + path.sep);
const IMPORT_DEPTH = 3, MAX_SCRIPTS = 40, MAX_SRC_FILES = 400;
// Does the film define its own window.renderOut anywhere a canvas film may put it? One detector for the scan (filmType),
// liveInfo and the live hook check: the page's linked local scripts (quoted or not), the modules they import (relative,
// static, at most IMPORT_DEPTH levels and MAX_SCRIPTS files, inside the film folder) and the film's src/ folder (the Vite
// layout: a bounded async walk). Async, never throws.
// `test` decides what counts (default definesRenderOut; the live hook check also takes a call of window.renderOut).
export async function filmDefinesRenderOut(filmDir, pageFile, html, { readFile = f => fsp.readFile(f, 'utf8'), readdir = d => fsp.readdir(d, { withFileTypes: true }), test = definesRenderOut } = {}) {
  const film = path.resolve(filmDir), seen = new Set();
  const queue = [];
  for (const m of String(html || '').matchAll(LINKED_JS_RE)) {
    const rel = m[1] || m[2] || m[3];
    const f = rel.startsWith('/') ? path.join(film, rel) : path.resolve(path.dirname(pageFile), rel);
    queue.push({ f, depth: 0 });
  }
  while (queue.length && seen.size < MAX_SCRIPTS) {
    const { f, depth } = queue.shift();
    if (!inFilm(film, f) || seen.has(f)) continue;
    seen.add(f);
    let js; try { js = await readFile(f); } catch { continue; }
    if (test(String(js))) return true;
    if (depth < IMPORT_DEPTH) for (const m of String(js).matchAll(IMPORT_RE)) queue.push({ f: path.resolve(path.dirname(f), m[1]), depth: depth + 1 });
  }
  const stack = [path.join(film, 'src')]; let n = 0;
  while (stack.length && n < MAX_SRC_FILES) {
    const d = stack.pop(); let es = []; try { es = await readdir(d); } catch { continue; }
    for (const e of es) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') stack.push(f); }
      else if (/\.m?js$/i.test(e.name) && ++n <= MAX_SRC_FILES && !seen.has(f)) { try { if (test(String(await readFile(f)))) return true; } catch { } }
    }
  }
  return false;
}
// the root attributes when <filmDir>/<page> is a HyperFrames film (its markup and the local scripts it loads define no
// renderOut), else null. Async, never throws; `html` saves a read when the caller has the page already.
export async function hyperframesFilmRoot(filmDir, page = 'index.html', html = null, { readFile = f => fsp.readFile(f, 'utf8'), readdir } = {}) {
  try {
    const file = path.resolve(filmDir, page);
    if (html == null) html = await readFile(file);
    const a = hyperframesRoot(html); if (!a) return null;
    return (await filmDefinesRenderOut(filmDir, file, html, { readFile, ...(readdir ? { readdir } : {}) })) ? null : a;
  } catch { return null; }
}

// Fonts. The HyperFrames CLI injects @font-face rules for the families it knows when it serves or renders a page
// (deterministic font injection); TakeLoop serves the page as written, plus the runtime and the bridge. A family the
// film names without its own @font-face or a font stylesheet link (Google Fonts) falls back to another font in TakeLoop's
// preview and render, and differs from 'hyperframes render'. undeclaredFonts lists those families (the first family of
// each font-family stack, generic and common system families aside) in the root page, its local stylesheets and its
// sub-compositions. Async, bounded, never throws; [] when a font stylesheet from another host is linked (unknowable).
const GENERIC_FONTS = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded',
  'emoji', 'math', 'fangsong', 'inherit', 'initial', 'unset', 'revert', 'revert-layer', '-apple-system', 'blinkmacsystemfont', 'var',
  'arial', 'helvetica', 'times new roman', 'times', 'georgia', 'verdana', 'courier new', 'courier', 'tahoma', 'trebuchet ms', 'segoe ui', 'impact']);
const fontName = v => v.trim().replace(/^["']|["']$/g, '').trim();
export function fontsIn(text) {
  const t = String(text || '').replace(/&quot;/g, '"');   // a style attribute written by a tool
  const declared = new Set(), used = new Set(); let remote = false;
  for (const m of t.matchAll(/@font-face\s*\{([^}]*)\}/gi)) { const f = /font-family\s*:\s*([^;}]+)/i.exec(m[1]); if (f) declared.add(fontName(f[1]).toLowerCase()); }
  for (const m of t.matchAll(/fonts\.googleapis\.com\/css2?\?([^"')\s>]+)/gi)) {
    for (const q of m[1].replace(/&amp;/g, '&').split('&')) if (/^family=/i.test(q)) for (const fam of decodeURIComponent(q.slice(7).replace(/\+/g, ' ')).split('|')) declared.add(fam.split(':')[0].trim().toLowerCase());
  }
  for (const m of t.matchAll(/<link\b[^>]*>/gi)) if (/rel=["']?stylesheet/i.test(m[0]) && /href=["']?https?:/i.test(m[0]) && !/fonts\.googleapis\.com|cdn\.jsdelivr\.net\/npm\/gsap/i.test(m[0])) remote = true;
  if (/@import\s+(?:url\()?["']?https?:(?![^"')]*fonts\.googleapis\.com)/i.test(t)) remote = true;
  const bare = t.replace(/@font-face\s*\{[^}]*\}/gi, '');
  for (const m of bare.matchAll(/font-family\s*:\s*([^;}{<>]+)/gi)) {
    const first = fontName(m[1].split(',')[0].split(/["']\s*$/)[0]);
    if (!first || /[=()]/.test(first) || GENERIC_FONTS.has(first.toLowerCase()) || /^var\b/i.test(first)) continue;
    used.add(first);
  }
  return { declared, used, remote };
}
const LINKED_CSS_RE = /<link\b[^>]*\bhref=["']?([^"'\s>:?#]+\.css)/gi;
const SUB_RE = /data-composition-src=["']?([^"'\s>:?#]+\.html?)/gi;
export async function undeclaredFonts(filmDir, page = 'index.html', html = null, { readFile = f => fsp.readFile(f, 'utf8') } = {}) {
  try {
    const film = path.resolve(filmDir), seen = new Set(), all = { declared: new Set(), used: new Map(), remote: false };
    const queue = [{ f: path.resolve(film, page), text: html }];
    while (queue.length && seen.size < 40) {
      const { f, text: given } = queue.shift();
      if (!inFilm(film, f) || seen.has(f)) continue;
      seen.add(f);
      let text = given; if (text == null) { try { text = await readFile(f); } catch { continue; } }
      text = String(text);
      const r = fontsIn(text);
      for (const d of r.declared) all.declared.add(d);
      for (const u of r.used) if (!all.used.has(u)) all.used.set(u, path.relative(film, f).replace(/\\/g, '/'));
      if (r.remote) all.remote = true;
      const dir = path.dirname(f);
      for (const m of text.matchAll(LINKED_CSS_RE)) queue.push({ f: m[1].startsWith('/') ? path.join(film, m[1]) : path.resolve(dir, m[1]) });
      for (const m of text.matchAll(/@import\s+(?:url\()?["']?([^"')\s:?#]+\.css)/gi)) queue.push({ f: path.resolve(dir, m[1]) });
      if (/\.html?$/i.test(f)) for (const m of text.matchAll(SUB_RE)) queue.push({ f: m[1].startsWith('/') ? path.join(film, m[1]) : path.resolve(film, m[1]) });
    }
    if (all.remote) return [];
    return [...all.used].filter(([fam]) => !all.declared.has(fam.toLowerCase())).map(([family, file]) => ({ family, file }));
  } catch { return []; }
}

// the two tags TakeLoop adds to a root HyperFrames page: runtime at the end of <head>, bridge at the end of <body>.
// `query` (e.g. "p=<project id>") tells the runtime route which film's runtime to serve. Idempotent; pages that are
// not root HyperFrames pages (sub-compositions in <template>, plain pages, canvas films with their own renderOut) come
// back unchanged. Callers inject only into the one page the film is played from (a sub-composition file without a
// <template> wrapper looks like a root page here).
export const RUNTIME_PATH = '/__tl/hf-runtime.js', BRIDGE_PATH = '/__tl/hf-bridge.js';
export function injectHyperframes(html, { query = '' } = {}) {
  html = String(html ?? '');
  if (!isHyperframesFilm(html) || html.includes(RUNTIME_PATH)) return html;
  const q = query ? '?' + query : '';
  const head = `<script src="${RUNTIME_PATH}${q}" data-takeloop="hf-runtime"></script>\n`;
  const body = `<script src="${BRIDGE_PATH}" data-takeloop="hf-bridge"></script>\n`;
  const hi = html.search(/<\/head\s*>/i);
  html = hi >= 0 ? html.slice(0, hi) + head + html.slice(hi) : head + html;
  const bm = [...html.matchAll(/<\/body\s*>/gi)].pop();
  html = bm ? html.slice(0, bm.index) + body + html.slice(bm.index) : html + body;
  return html;
}

// ---------- the runtime
const realDeps = () => ({
  readFile: (f, enc) => fsp.readFile(f, enc),
  readdir: d => fsp.readdir(d),
  stat: f => fsp.stat(f),
  homedir: os.homedir(),
  env: process.env,
  platform: process.platform,
});
// where npx keeps its packages: npm_config_cache, else npm's default cache (%LOCALAPPDATA%\npm-cache on Windows,
// ~/.npm elsewhere); every candidate is tried, missing ones are skipped
export function npxCacheDirs(deps = realDeps()) {
  const env = deps.env || {}, home = deps.homedir || '';
  const dirs = [];
  if (env.npm_config_cache) dirs.push(path.join(env.npm_config_cache, '_npx'));
  if (deps.platform === 'win32') {
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'npm-cache', '_npx'));
    if (home) dirs.push(path.join(home, 'AppData', 'Local', 'npm-cache', '_npx'));
  }
  if (home) dirs.push(path.join(home, '.npm', '_npx'));
  const seen = new Set(); return dirs.filter(d => { const k = d.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}
const semverParts = v => { const m = /^(\d+)\.(\d+)\.(\d+)(?:-([\w.]+))?/.exec(String(v || '')); return m ? [+m[1], +m[2], +m[3], m[4] || null] : null; };
export function compareVersions(a, b) {
  const x = semverParts(a), y = semverParts(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  if (x[3] === y[3]) return 0;
  return x[3] === null ? 1 : y[3] === null ? -1 : (x[3] < y[3] ? -1 : 1);   // a release is newer than its pre-release
}
// the version a film pins: package.json dependencies (exact x.y.z, or a ^/~ range) or `hyperframes@x.y.z` in its
// scripts → { version, range } (range '' = exact, '^' or '~'), or null
export function pinnedVersion(pkg) {
  if (!pkg || typeof pkg !== 'object') return null;
  for (const k of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const v = pkg[k]?.hyperframes; const m = typeof v === 'string' && /^([\^~=v])?\s*(\d+\.\d+\.\d+(?:-[\w.]+)?)$/.exec(v.trim());
    if (m) return { version: m[2], range: m[1] === '^' || m[1] === '~' ? m[1] : '' };
  }
  const m = /\bhyperframes@(\d+\.\d+\.\d+(?:-[\w.]+)?)/.exec(JSON.stringify(pkg.scripts || {}));
  return m ? { version: m[1], range: '' } : null;
}
// does `version` satisfy the pin? exact: equal. ~x.y.z: same x.y. ^x.y.z: same x when x >= 1, same 0.y when x = 0 and
// y >= 1, else exactly 0.0.z. Both ranges also need >= x.y.z; a pre-release satisfies only an exact pin.
export function satisfiesPin(version, pin) {
  if (!pin || !version) return false;
  if (!pin.range) return String(version) === pin.version;
  const v = semverParts(version), p = semverParts(pin.version);
  if (!v || !p || v[3] !== null || compareVersions(version, pin.version) < 0) return false;
  if (pin.range === '~') return v[0] === p[0] && v[1] === p[1];
  if (p[0] > 0) return v[0] === p[0];
  if (p[1] > 0) return v[0] === 0 && v[1] === p[1];
  return v[0] === 0 && v[1] === 0 && v[2] === p[2];
}
// the pin as the film wrote it ("0.9.72", "^0.9.72")
const pinLabel = pin => pin ? pin.range + pin.version : null;

const hashCache = new Map();   // runtime file -> { key: size:mtime, sha }
async function sha256File(file, st, deps) {
  const key = st.size + ':' + Math.round(st.mtimeMs || 0);
  const c = hashCache.get(file); if (c && c.key === key) return c.sha;
  const buf = await deps.readFile(file);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  hashCache.set(file, { key, sha }); return sha;
}
// is `dir` a usable runtime? `dir` may be the package folder or its dist/ folder.
// The manifest's sha256 must match the runtime file and its contract must name the globals the bridge uses.
export const MAX_RUNTIME_BYTES = 32 * 1024 * 1024;   // a runtime file larger than this is not hashed (not a real runtime)
export async function verifyRuntime(dir, deps = realDeps()) {
  const tries = [dir, path.join(dir, 'dist')];
  let lastReason = 'no hyperframe.manifest.json';
  for (const d of tries) {
    let manifest;
    try { manifest = JSON.parse(await deps.readFile(path.join(d, 'hyperframe.manifest.json'), 'utf8')); } catch { continue; }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) { lastReason = 'manifest is not an object'; continue; }
    // the runtime file the manifest names, confined to the manifest's folder
    const iife = typeof manifest.artifacts?.iife === 'string' && manifest.artifacts.iife.trim() ? manifest.artifacts.iife : 'hyperframe.runtime.iife.js';
    const base = path.resolve(d), runtimeFile = path.resolve(base, iife);
    if (!runtimeFile.startsWith(base + path.sep)) { lastReason = 'manifest names a runtime file outside its folder'; continue; }
    let st; try { st = await deps.stat(runtimeFile); } catch { lastReason = 'runtime file missing: ' + runtimeFile; continue; }
    if (typeof st.isFile === 'function' && !st.isFile()) { lastReason = 'runtime is not a file'; continue; }
    if (+st.size > MAX_RUNTIME_BYTES) { lastReason = 'runtime file is too large'; continue; }
    if (!/^[0-9a-f]{64}$/i.test(String(manifest.sha256 || ''))) { lastReason = 'manifest has no sha256'; continue; }
    let sha; try { sha = await sha256File(runtimeFile, st, deps); } catch { lastReason = 'runtime file unreadable'; continue; }
    if (sha.toLowerCase() !== String(manifest.sha256).toLowerCase()) { lastReason = 'runtime sha256 does not match its manifest'; continue; }
    const g = (manifest.contract && typeof manifest.contract === 'object' && manifest.contract.globals) || {};
    if (g.player !== '__player' || !g.renderReady) { lastReason = 'manifest contract lacks the player/renderReady globals'; continue; }
    // the package version (the manifest's own "version" is the runtime contract version, not the CLI's)
    let version = null;
    for (const pj of [path.join(d, '..', 'package.json'), path.join(d, 'package.json')]) {
      try { const pk = JSON.parse(await deps.readFile(pj, 'utf8')); if (pk?.name === 'hyperframes' && pk.version) { version = String(pk.version); break; } } catch { }
    }
    return { ok: true, dir: d, version, runtimeFile, manifest };
  }
  return { ok: false, reason: lastReason };
}
// every hyperframes package in the npx cache: [{ pkgDir, version }]
async function npxCopies(deps) {
  const out = [];
  for (const base of npxCacheDirs(deps)) {
    let ents = []; try { ents = await deps.readdir(base); } catch { continue; }
    for (const e of ents) {
      const pkgDir = path.join(base, String(e), 'node_modules', 'hyperframes');
      try { const pk = JSON.parse(await deps.readFile(path.join(pkgDir, 'package.json'), 'utf8')); if (pk?.version) out.push({ pkgDir, version: String(pk.version) }); } catch { }
    }
  }
  return out.sort((a, b) => compareVersions(b.version, a.version));
}

// Finds the runtime for a film, in this order:
//   1. film   : <film>/node_modules/hyperframes/dist
//   2. pinned : the version the film's package.json pins (hyperframes@x), found in the npx cache
//   3. config : config.hyperframes.runtimeDir (the package folder or its dist/), when it satisfies the pin or there is none
//   4. npx    : the newest npx-cache copy
//   5. config : the configured folder even though it misses the pin (reported as pinMissing)
// → { ok:true, dir, version, runtimeFile, manifest, source, pinned, pinMissing, tried } or { ok:false, reason, tried }.
// Cached (60 s when found, 5 s when not, so "run npx once" works without a restart); never throws.
const cache = new Map();
const OK_TTL = 60e3, MISS_TTL = 5e3;
export function clearRuntimeCache() { cache.clear(); }
export async function locateRuntime({ filmDir = null, config = null, deps = null, fresh = false } = {}) {
  const d = deps || realDeps();
  const cfgDir = config?.hyperframes?.runtimeDir || null;
  const key = JSON.stringify([filmDir ? path.resolve(filmDir).toLowerCase() : null, cfgDir]);
  const now = Date.now(), hit = !deps && !fresh && cache.get(key);
  if (hit && hit.until > now) return hit.promise;
  const promise = locate0(filmDir, cfgDir, d).catch(e => ({ ok: false, reason: 'HyperFrames runtime lookup failed: ' + (e?.message || e), tried: [] }));
  if (!deps) {
    cache.set(key, { promise, until: now + MISS_TTL });
    promise.then(r => { const c = cache.get(key); if (c && c.promise === promise) c.until = Date.now() + (r.ok ? OK_TTL : MISS_TTL); });
  }
  return promise;
}
async function locate0(filmDir, cfgDir, d) {
  const tried = [];
  // one malformed copy never stops the lookup: its error becomes its reason and the next candidate is tried
  const attempt = async (source, dir, extra = {}) => {
    let r; try { r = await verifyRuntime(dir, d); } catch (e) { r = { ok: false, reason: String(e?.message || e) }; }
    tried.push({ source, dir, ok: r.ok, reason: r.ok ? null : r.reason });
    return r.ok ? { ...r, source, ...extra } : null;
  };
  let pin = null;
  if (filmDir) {
    const own = path.join(filmDir, 'node_modules', 'hyperframes');
    try { await d.stat(own); const r = await attempt('film', path.join(own, 'dist')); if (r) return { ...r, tried }; } catch { }
    try { pin = pinnedVersion(JSON.parse(await d.readFile(path.join(filmDir, 'package.json'), 'utf8'))); } catch { }
  }
  const copies = await npxCopies(d);   // newest first: a range pin takes the newest copy that satisfies it
  const pinned = pinLabel(pin);
  // pinMissing: the copy used does not satisfy the film's pin (exact version or ^/~ range)
  const withPin = r => pin ? { ...r, pinned, pinMissing: !satisfiesPin(r.version, pin) } : r;
  if (pin) for (const c of copies.filter(c => satisfiesPin(c.version, pin))) { const r = await attempt('pinned', path.join(c.pkgDir, 'dist'), { pinned }); if (r) return { ...r, tried }; }
  // the folder set in Settings → HyperFrames path is the user's choice: it beats the newest npx copy whenever it fits
  // the film's pin (or the film pins nothing); a configured copy outside the pin stays the last resort
  const cfg = cfgDir ? await attempt('config', cfgDir) : null;
  if (cfg && (!pin || satisfiesPin(cfg.version, pin))) return { ...withPin(cfg), tried };
  for (const c of copies) { const r = await attempt('npx', path.join(c.pkgDir, 'dist')); if (r) return { ...withPin(r), tried }; }
  if (cfg) return { ...withPin(cfg), tried };
  return { ok: false, reason: RUNTIME_MISSING, tried, pinned };
}

// what Settings → Optional parts shows (no film: the configured folder, then the newest npx copy)
export async function hyperframesStatus(config, deps) {
  const r = await locateRuntime({ config, deps });
  return r.ok ? { ok: true, version: r.version, path: r.dir, source: r.source, why: null }
    : { ok: false, version: null, path: null, source: null, why: r.reason };
}
