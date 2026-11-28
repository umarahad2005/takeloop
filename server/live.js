import { norm } from './util.js';
// Live preview: play a film straight from its code, no render. Our films draw any moment with
// window.renderOut(t) on fixed-size canvases and set window.READY; render.js only screenshots that.
// Here the hub serves the project's page at /live/<id>/..., says where its audio is, and tells open
// players when the code changed so they can reload in place.
import fs from 'node:fs';
import path from 'node:path';
import { probe, isInside, sendFileRange, HUB_DIR, TOOLS } from './util.js';
import { config } from './config.js';
import { hyperframesFilmRoot, injectHyperframes, locateRuntime, filmDefinesRenderOut, LINKED_JS_RE, undeclaredFonts } from './hyperframes.js';
import { ensureMix, MIX_REL, OTHER_MIXES, NO_SOUND } from './hfaudio.js';
import { readMeta } from './legacy.js';
import { vhDir } from './notes.js';
import { recipe } from './jobs.js';
import { sourceRevision, invalidateSource, watchSource } from './source-revision.js';
import { FILM_DIR_RE } from './compat.js';
import { parseFormats, pickFormat, formatHtml } from './formats.js';
import { filmData, dataHtml, brandFile, filmBrandName, findBrandDir } from './filmdata.js';
import { brandsDir } from './brands.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream', '.hdr': 'application/octet-stream', '.ktx2': 'image/ktx2',
  '.glsl': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
};
const AUDIO = /\.(wav|mp3|m4a|ogg|aac|flac)$/i;
// at any depth: a studio scene keeps its notes in scenes\<name>\.takeloop, and saving a note reloaded the live preview
// (the per-film folder under its current or legacy name: FILM_DIR_RE in compat.js)
const SKIP = new RegExp(String.raw`(^|[\\/])(render|snaps|out|node_modules|${FILM_DIR_RE}|chunks[^\\/]*|tmp|profiles?|\.git|\.hyperframes|vh2d|vhaudio)([\\/]|$)`, 'i');   // .hyperframes: the HyperFrames CLI's own cache and check reports (tl_check runs it); vh2d/vhaudio: pictures and sounds added in TakeLoop (the editors show them already)

const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

// the page render.js opens (PAGE env, a goto(.../x.html) or path.resolve('x.html')), else index.html
function pageOf(p, rc, meta) {
  if (meta.live?.page) return meta.live.page;
  if (rc.env?.PAGE) return rc.env.PAGE;
  const js = read(path.resolve(p.path, rc.script || 'render.js'));   // resolve: the queue may run TakeLoop's template by its full path (jobs.js recipe)
  const m = js.match(/PAGE\s*=\s*process\.env\.PAGE\s*\|\|\s*['"]([\w.\-/]+\.html)['"]/) || js.match(/goto\([^)]*?\/([\w\-]+\.html)/) || js.match(/resolve\(\s*['"]([\w\-]+\.html)['"]/);
  if (m && fs.existsSync(path.join(p.path, m[1]))) return m[1];
  return fs.existsSync(path.join(p.path, 'index.html')) ? 'index.html' : null;
}

// does the page (or the scripts next to it) define window.renderOut?
// liveCapable's cheap sync check (cached per code revision). liveInfo asks hookOf instead: the same detector the scan
// uses (hyperframes.js filmDefinesRenderOut: linked scripts quoted or not, the modules they import, src/), async.
function hasHook(p, page) {
  const html = read(path.join(p.path, page)); if (html.includes('renderOut')) return true;
  // scripts the page loads from its own folder (e.g. <script type=module src=main.js>, quoted or not)
  for (const m of html.matchAll(LINKED_JS_RE)) {
    const rel = m[1] || m[2] || m[3];
    if (read(rel.startsWith('/') ? path.join(p.path, rel) : path.join(p.path, path.dirname(page), rel)).includes('window.renderOut')) return true;
  }
  const stack = [path.join(p.path, 'src')]; let n = 0;
  while (stack.length && n < 400) {
    const d = stack.pop(); let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of es) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) stack.push(f);
      else if (/\.m?js$/.test(e.name) && ++n < 400 && read(f).includes('window.renderOut')) return true;
    }
  }
  return false;
}

// newest code file of a project (its folder, src/; a studio scene's own folder): a live thumbnail older than this is redrawn
export const codeStamp = p => sourceRevision(p).stamp;
export const codeRevision = (p, opts) => sourceRevision(p, opts).revision;   // { fresh: true } walks now (cards use the cached one)
// can this project play live? A cheap check for the cards, cached until its code changes
const capCache = new Map();
export function liveCapable(p) {
  if (p.group || p.rootType === 'media') return false;
  const stamp = codeRevision(p), c = capCache.get(p.id);
  if (c && c.stamp === stamp) return c.ok;
  let ok = false;
  try {
    if (p.studio) ok = read(path.join(p.studio, 'engine', 'runtime.js')).includes('window.renderOut');
    // a HyperFrames film plays through the injected runtime + bridge (whether the runtime is on this PC is liveInfo's job);
    // a page with its own renderOut hook plays as a canvas film first, whatever its root carries
    else if (p.filmType === 'hyperframes') ok = true;
    else {
      const meta = readMeta(path.join(vhDir(p), 'project.json'), {});
      const page = pageOf(p, { script: meta.render?.script || p.render?.script || 'render.js', env: meta.render?.env || {} }, meta);
      ok = !!page && hasHook(p, page);
    }
  } catch { }
  capCache.set(p.id, { stamp, ok }); return ok;
}

// the film's sound: a mix in audio/, else the inputs of render.mux, else any audio file, else the last render's track
export function audioOf(p, meta) {
  if (meta.live?.audio) { const f = path.resolve(p.path, meta.live.audio); if (fs.existsSync(f)) return f; }
  for (const c of ['audio/mix.wav', 'audio/mix.mp3', 'audio/final.wav', 'audio/master.wav', 'mix.wav', 'audio/mix.m4a']) { const f = path.join(p.path, c); if (fs.existsSync(f)) return f; }
  const mux = meta.render?.mux;
  if (Array.isArray(mux)) for (let i = 0; i < mux.length - 1; i++) if (mux[i] === '-i' && AUDIO.test(mux[i + 1])) { const f = path.resolve(p.path, mux[i + 1]); if (fs.existsSync(f)) return f; }
  const pool = [];
  for (const dir of ['audio', '.']) { let es = []; try { es = fs.readdirSync(path.join(p.path, dir)); } catch { } for (const e of es) if (AUDIO.test(e)) { const f = path.join(p.path, dir, e); try { pool.push({ f, size: fs.statSync(f).size, mix: /mix|final|master/i.test(e) ? 2 : /vo|voice|narration|ses/i.test(e) ? 1 : 0 }); } catch { } } }
  pool.sort((a, b) => b.mix - a.mix || b.size - a.size);
  if (pool.length) return pool[0].f;
  const fin = (p.outputs || []).filter(o => o.role === 'final' || o.role === 'web').sort((a, b) => b.mtime - a.mtime)[0];
  return fin?.path || null;
}

function sizeOf(p, rc, page) {
  // the page's own data (otomasyon films: data.js window.DATA = {"width":1080,"height":1920,...})
  if (page) for (const f of ['data.js', 'data.json']) {
    const m = read(path.join(p.path, path.dirname(page), f)).match(/"width"\s*:\s*(\d{3,4})\s*,\s*"height"\s*:\s*(\d{3,4})/);
    if (m) return { w: +m[1], h: +m[2] };
  }
  const js = read(path.resolve(p.path, rc.script || 'render.js'));
  // VW = 1920, or VW = +(process.env.VW || 1920) (a script that renders formats, G1)
  const w = js.match(/\bVW\s*=\s*(?:\+?\(?\s*process\.env\.VW\s*\|\|\s*)?(\d{3,4})/), h = js.match(/\bVH\s*=\s*(?:\+?\(?\s*process\.env\.VH\s*\|\|\s*)?(\d{3,4})/);
  return { w: w ? +w[1] : 1920, h: h ? +h[1] : 1080 };
}

// does the page define (or call) window.renderOut, in its markup, its linked scripts, their imports or src/? Async.
const hookTest = js => js.includes('window.renderOut') || /\bfunction\s+renderOut\s*\(|\b(?:globalThis|self)\.renderOut\s*=/.test(js);
async function hookOf(p, page) {
  const file = path.join(p.path, page);
  let html = ''; try { html = await fs.promises.readFile(file, 'utf8'); } catch { return false; }
  return html.includes('renderOut') || filmDefinesRenderOut(p.path, file, html, { test: hookTest });
}

const rootOf = p => p.studio || p.path;   // where the page's files are served from
async function studioInfo(p) {
  const engine = read(path.join(p.studio, 'engine', 'runtime.js'));
  if (!engine.includes('window.renderOut')) return { ok: false, reason: 'The studio engine (engine/runtime.js) does not define window.renderOut.' };
  const audio = path.join(p.outDir, 'audio.wav'), hasAudio = fs.existsSync(audio);
  let dur = 0, durFrom = 'page';
  if (hasAudio) { try { dur = (await probe(audio)).dur || 0; durFrom = 'audio'; } catch { } }
  // fps, length and size come from the page itself (window.__config) once it loads
  return { ok: true, page: 'engine/index.html', url: `/live/${p.id}/engine/index.html?scene=${encodeURIComponent(p.name)}`, fps: 60, dur: dur || 10, durFrom, w: 1920, h: 1080,
    audio: hasAudio ? '/media?p=' + encodeURIComponent(audio) : null, audioPath: hasAudio ? audio : null, audioName: hasAudio ? `out/${p.name}/audio.wav` : null, chunkSec: null, studio: true };
}
// HyperFrames film: fps / length / size from the root composition's data-* attributes; the runtime must be on this PC
// (server/hyperframes.js locateRuntime). Sound: live.audio, else the same mixes the render uses (hfaudio.js MIX_REL and
// OTHER_MIXES, in that order), never "any audio file" or the last render's track. A film with none yet gets its
// composition's <audio>/<video> tracks mixed into audio/mix.wav in the background (startLiveMix, from the /live route
// and the code watcher); the watcher then sees the new file and open players reload with sound. A mix TakeLoop made is
// rebuilt when the composition's sound changes. undeclaredFonts: families with no @font-face or font link (tl_live says).
async function hyperframesInfo(p, meta, rc, page, attrs) {
  const rt = await locateRuntime({ filmDir: p.path, config: config() });
  if (!rt.ok) return { ok: false, type: 'hyperframes', page, reason: rt.reason };
  let audio = null;
  if (meta.live?.audio) { const f = path.resolve(p.path, meta.live.audio); if (fs.existsSync(f)) audio = f; }
  if (!audio) for (const c of [MIX_REL, ...OTHER_MIXES]) { const f = path.join(p.path, c); if (fs.existsSync(f)) { audio = f; break; } }
  let dur = attrs.duration || 0, durFrom = dur ? 'composition' : null;
  if (!dur && +meta.live?.dur) { dur = +meta.live.dur; durFrom = 'saved'; }
  if (!dur && +rc.env?.DUR) { dur = +rc.env.DUR; durFrom = 'saved'; }
  if (!dur) { dur = 60; durFrom = 'default'; }   // the page's own length arrives with READY (VH_CONFIG)
  // families with no @font-face / font link: a fallback font here, unlike 'hyperframes render' (hyperframes.js undeclaredFonts)
  const fonts = await undeclaredFonts(p.path, page);
  return { ok: true, type: 'hyperframes', undeclaredFonts: fonts, revision: codeRevision(p, { fresh: true }), page, url: `/live/${p.id}/${page.split('/').map(encodeURIComponent).join('/')}`,
    fps: attrs.fps, dur: +(+dur).toFixed(3), durFrom, w: attrs.width || 1920, h: attrs.height || 1080, compositionId: attrs.id,
    audio: audio ? '/media?p=' + encodeURIComponent(audio) : null, audioPath: audio, audioName: audio ? path.relative(p.path, audio) : null, chunkSec: rc.chunkSec || null,
    runtime: { version: rt.version, source: rt.source, dir: rt.dir, pinned: rt.pinned || null, pinMissing: !!rt.pinMissing } };
}
// Formats (G1, server/formats.js): a film with "formats" plays in one of them (`format`, else the default one): its size
// is the format's, and the page URL carries ?format=<id>, for which serve() puts window.__format into the page (and a
// HyperFrames root's data-width / data-height). An unknown id (an old choice in the browser) plays the default format.
export async function liveInfo(p, { format = null } = {}) {
  let info = await liveInfo0(p);
  if (p.studio || !info?.ok) return info;
  const meta = readMeta(path.join(vhDir(p), 'project.json'), {});
  info = withBrandStamp(p, meta, info);
  const formats = parseFormats(meta);
  if (!formats.length) return info;
  let f = formats[0]; try { f = pickFormat(formats, format); } catch { }
  return { ...info, w: f.w, h: f.h, format: f.id, ...(formats.length > 1 ? { formats } : {}), url: info.url + (info.url.includes('?') ? '&' : '?') + 'format=' + encodeURIComponent(f.id) };
}
// a film with a brand kit (server/brands.js): its page URL carries the brand.json time (?tlb=), so an edited brand opens
// the page again (players, note pictures) although the film's own code did not change
function withBrandStamp(p, meta, info) {
  const name = filmBrandName(meta); if (!name) return info;
  const dir = findBrandDir(p.path, name, brandsDir());
  let m = 0; try { m = Math.round(fs.statSync(path.join(dir, 'brand.json')).mtimeMs); } catch { }
  return { ...info, brand: name, ...(dir ? {} : { brandMissing: true }), url: info.url + (info.url.includes('?') ? '&' : '?') + 'tlb=' + m };
}
async function liveInfo0(p) {
  if (p.studio) return { ...await studioInfo(p), revision: codeRevision(p, { fresh: true }) };
  const meta = readMeta(path.join(vhDir(p), 'project.json'), {});
  const rc = await recipe(p);
  {
    const hfPage = meta.live?.page || 'index.html';
    let html = ''; try { html = await fs.promises.readFile(path.join(p.path, hfPage), 'utf8'); } catch { }
    const attrs = html ? await hyperframesFilmRoot(p.path, hfPage, html) : null;   // a canvas page with its own renderOut (inline or in its scripts) goes on below
    // one source of truth with the scan (scan.js hyperframesOf reads index.html) and serve(), which injects the runtime
    // only into a film the scan typed 'hyperframes': a HyperFrames live.page in a film whose index.html is not one would
    // wait on READY forever, so it is refused with what to do
    if (attrs && p.filmType === 'hyperframes') return hyperframesInfo(p, meta, rc, hfPage, attrs);
    if (attrs && hfPage !== 'index.html') return { ok: false, page: hfPage, reason: `"${hfPage}" is a HyperFrames composition, but this film's index.html is not one: TakeLoop plays and renders a HyperFrames film from index.html as its root composition. Make index.html the root composition (and remove live.page from the film's settings).` };
  }
  const page = pageOf(p, rc, meta);
  if (!page) return { ok: false, reason: 'This project has no page to play (index.html, or the page its render script opens).' };
  if (!await hookOf(p, page)) return { ok: false, page, reason: `"${page}" does not define window.renderOut(t); the live preview needs that hook (see docs/PROJECT-CONTRACT.md).` };
  const js = read(path.resolve(p.path, rc.script || 'render.js'));
  const fpsM = js.match(/\bFPS\s*=\s*(\d+)/);
  const fps = +(meta.live?.fps || (rc.fps !== 60 ? rc.fps : null) || (fpsM ? fpsM[1] : 0) || 60);
  const audio = audioOf(p, meta);
  let dur = +(meta.live?.dur || rc.env?.DUR || 0), durFrom = dur ? 'saved' : null;
  if (!dur && audio) { try { dur = (await probe(audio)).dur || 0; durFrom = 'audio'; } catch { } }
  if (!dur) { const last = (p.outputs || []).filter(o => o.dur).sort((a, b) => b.mtime - a.mtime)[0]; if (last) { dur = last.dur; durFrom = 'last video'; } }
  if (!dur) { dur = 60; durFrom = 'default'; }
  const { w, h } = sizeOf(p, rc, page);
  return { ok: true, revision: codeRevision(p, { fresh: true }), page, url: `/live/${p.id}/${page.split('/').map(encodeURIComponent).join('/')}`, fps, dur: +(+dur).toFixed(3), durFrom, w, h,
    audio: audio ? '/media?p=' + encodeURIComponent(audio) : null, audioPath: audio, audioName: audio ? path.relative(p.path, audio) : null, chunkSec: rc.chunkSec || null };
}

// GET /live/<id>/<file>: the project's own files, never cached (a reload must pick up Claude's edits)
export function serve(req, res, p, rel) {
  let name = rel || 'index.html'; try { name = decodeURIComponent(name); } catch { }   // a literal % in a file name
  const base = rootOf(p), f = path.resolve(base, name);
  // the film's brand kit files (its logo): /live/<id>/__brand/<file> from <workspace>/brands/<brand>/ (server/filmdata.js)
  if (!p.studio && /^__brand\//.test(name)) {
    const bf = brandFile(filmData(p.path, readMeta(path.join(vhDir(p), 'project.json'), {}), { brandsDir: brandsDir() }).brandDir, name.slice(8));
    if (!bf) { res.writeHead(404); return res.end('404'); }
    return sendFileRange(req, res, bf, fs.statSync(bf), MIME[path.extname(bf).toLowerCase()] || 'application/octet-stream', { 'Cache-Control': 'no-store' });
  }
  if (!isInside(f, base)) { res.writeHead(403); return res.end(); }
  let st; try { st = fs.statSync(f); } catch { res.writeHead(404); return res.end('404'); }
  const file = st.isDirectory() ? path.join(f, 'index.html') : f;
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end('404'); }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  // pages may use absolute paths (an importmap to /node_modules/...): point them into this project, and remember
  // the project in a cookie so other absolute requests from the page (fetch('/data/..')) still find their files
  const head = { 'Content-Type': type, 'Cache-Control': 'no-store', 'Set-Cookie': `vhlive=${p.id}; Path=/; SameSite=Strict` };
  if (/\.html?$/i.test(file)) {
    const pre = `/live/${p.id}/`;
    let html = fs.readFileSync(file, 'utf8');
    html = html.replace(/(<script[^>]*type=["']importmap["'][^>]*>)([\s\S]*?)(<\/script>)/gi, (m, a, json, c) => a + json.replace(/"\/(?!\/)/g, '"' + pre) + c)
      .replace(/(\s(?:src|href)=["'])\/(?!\/)/gi, '$1' + pre);
    // the page the live preview opens gets the HyperFrames runtime and the bridge (after the rewrite above: these stay
    // absolute /__tl/ paths). Only that page: a sub-composition file without a <template> wrapper looks like a root page,
    // and the runtime fetch()es it to mount it (Sec-Fetch-Dest: empty), where a second runtime must never arrive.
    const isPage = req.headers?.['sec-fetch-dest'] !== 'empty';
    if (!p.studio && p.filmType === 'hyperframes' && isPage && norm(file) === norm(path.resolve(base, livePageOf(p)))) html = injectHyperframes(html, { query: 'p=' + p.id });
    // a format (G1): the page the player opened with ?format=<id> gets window.__format before any of its scripts (after
    // the runtime injection, so the format's tag comes first in <head>); never a document the page fetches itself
    const fq = !p.studio && isPage ? formatQuery(req) : null;
    if (fq) { const f = formatOf(p, fq); if (f) html = formatHtml(html, f, { hyperframes: p.filmType === 'hyperframes' && norm(file) === norm(path.resolve(base, livePageOf(p))) }); }
    // brand kit and template fields (window.__brand, window.__vars; server/filmdata.js), after the format's tag
    if (!p.studio && isPage) { const d = filmData(p.path, readMeta(path.join(vhDir(p), 'project.json'), {}), { logoBase: `/live/${p.id}/__brand/`, brandsDir: brandsDir() }); html = dataHtml(html, d); }
    res.writeHead(200, head); return res.end(html);
  }
  let fst = st; if (st.isDirectory()) { try { fst = fs.statSync(file); } catch { res.writeHead(404); return res.end('404'); } }
  sendFileRange(req, res, file, fst, type, { 'Cache-Control': head['Cache-Control'], 'Set-Cookie': head['Set-Cookie'] });   // range requests: <video>/<audio> seek
}

const formatQuery = req => { try { return new URL(req.url || '/', 'http://x').searchParams.get('format'); } catch { return null; } };
const formatOf = (p, id) => { try { return pickFormat(parseFormats(readMeta(path.join(vhDir(p), 'project.json'), {})), id); } catch { return null; } };
// the page a HyperFrames film plays from (liveInfo uses the same)
const livePageOf = p => { try { return readMeta(path.join(vhDir(p), 'project.json'), {}).live?.page || 'index.html'; } catch { return 'index.html'; } };

// A HyperFrames film's live sound: audio/mix.wav built from its composition's clips in the background (never awaited,
// one at a time per film; hfaudio.js serialises it with the queue's own builds). Called from the /live route and from the
// code watcher (hub.js), so an edit to the composition's sound (a data-volume, a clip moved) is heard in the preview
// without a render. ensureMix is a no-op when the mix is up to date ('fresh') and leaves a mix it did not make alone
// ('kept'); a film playing another sound file (live.audio, a mix of its own) is not touched at all. A film without any
// sound clip gets no file.
// First mix (none before): the code watcher sees audio/mix.wav appear and open players reload with sound. A rebuilt mix:
// the rename is quiet (not a code change) and onRebuilt(result) tells the open players to load the new sound.
// Calls while a build runs ask for one more pass after it (the edit may have landed after the build read the markup).
// Reasons a film stays silent ('skipped', 'failed') are logged once per film and reason.
const liveMixes = new Map(), liveMixAgain = new Map(), liveMixSaid = new Map();
const isOwnMix = (p, file) => !!file && norm(path.resolve(p.path, file)) === norm(path.resolve(p.path, MIX_REL));
export function startLiveMix(p, info, { onRebuilt = null, ensure = ensureMix } = {}) {
  if (!p || p.studio || info?.type !== 'hyperframes') return null;
  if (info.audio && !isOwnMix(p, info.audioPath)) return null;   // live.audio or a mix of the film's own: never rebuilt here
  if (liveMixes.has(p.id)) { liveMixAgain.set(p.id, { info, onRebuilt }); return liveMixes.get(p.id); }
  const existed = fs.existsSync(path.join(p.path, MIX_REL));
  const job = ensure(p.path, { page: info.page || 'index.html', ffmpeg: TOOLS.ffmpeg, ffprobe: TOOLS.ffprobe, onlyWithSound: true,
    ...(existed ? { beforeReplace: f => quietFile(f) } : {}) })   // a first mix is a new file: the watcher reloads the players
    .then(r => {
      if (r?.action === 'failed' || (r?.action === 'skipped' && r.reason !== NO_SOUND)) {   // a film without sound clips is not news
        const said = r.action + ':' + r.reason;
        if (liveMixSaid.get(p.id) !== said) { liveMixSaid.set(p.id, said); console.error('[live] HyperFrames sound:', r.reason); }
      } else liveMixSaid.delete(p.id);
      if (r?.action === 'built' && existed) try { onRebuilt?.(r); } catch { }
      return r;
    })
    .catch(() => null).finally(() => {
      liveMixes.delete(p.id);
      const again = liveMixAgain.get(p.id); liveMixAgain.delete(p.id);
      if (again) startLiveMix(p, again.info, { ...again, ensure });
    });
  liveMixes.set(p.id, job); return job;
}

// GET /__tl/hf-bridge.js and /__tl/hf-runtime.js: the bridge from engine-hooks, the runtime from the film's own install
// (located per film: `p` is the project from ?p=, the Referer or the vhlive cookie, else null = the newest copy)
export const HF_BRIDGE_FILE = path.join(HUB_DIR, 'engine-hooks', 'hf-bridge.js');
export async function serveHf(req, res, which, p) {
  const head = { 'Cache-Control': 'no-store', 'Content-Type': 'text/javascript; charset=utf-8' };
  let file = null, why = null;
  if (which === 'bridge') file = HF_BRIDGE_FILE;
  else {
    const rt = await locateRuntime({ filmDir: p && !p.studio ? p.path : null, config: config() });
    if (rt.ok) { file = rt.runtimeFile; head['X-TakeLoop-HF-Version'] = String(rt.version || ''); head['X-TakeLoop-HF-Source'] = rt.source; }
    else why = rt.reason;
  }
  let st = null; if (file) { try { st = await fs.promises.stat(file); } catch { why = why || 'file missing: ' + file; } }
  if (!st) {   // a script the page still runs: the review player shows the reason instead of waiting for READY
    res.writeHead(200, { ...head, 'X-TakeLoop-Error': '1' });
    return res.end('window.__vhError = window.HF_ERROR = ' + JSON.stringify(why || 'not found') + ';\n');
  }
  sendFileRange(req, res, file, st, head['Content-Type'], head);
}

// code changes → open live players reload. One watcher per project, started when a player asks for the info.
const watchers = new Map();
// files TakeLoop writes itself (the mix with the scene editor's sound levels): not a code change, for a few seconds
const quiet = new Map();
export function quietFile(file, ms = 4000) { quiet.set(norm(file), Date.now() + ms); }
export function watch(p, onChange) {
  if (watchers.has(p.id)) return;
  let timer = null, files = new Set();
  // On Windows fs.watch also reports files being READ (last-access time): serving the page's own files made the
  // preview reload itself ("Code changed" with nothing changed). Only a newer modification time counts.
  const root = rootOf(p), since = Date.now(), mtimes = new Map();
  const reallyChanged = name => {
    let m; try { m = fs.statSync(path.join(root, name)).mtimeMs; } catch { return true; }   // deleted or renamed: a change
    const prev = mtimes.has(name) ? mtimes.get(name) : since; mtimes.set(name, m);
    return m > prev;
  };
  try {
    const w = fs.watch(root, { recursive: true }, (ev, name) => {
      if (!name || SKIP.test(name) || /(^|[\\/])tweaks\.json$/i.test(name) || !/\.(m?js|html|css|json|glsl|frag|vert|png|jpe?g|webp|svg|wav|mp3|woff2?|ttf|otf|glb|gltf|bin)$/i.test(name)) return;
      if (/\.(vhtmp|vhorig\.wav)$/i.test(name) || (quiet.get(norm(path.resolve(root, name))) || 0) > Date.now()) return;
      if (!reallyChanged(name)) return;
      invalidateSource(p);
      files.add(name.replace(/\\/g, '/')); clearTimeout(timer);
      timer = setTimeout(() => { onChange({ project: p.id, files: [...files].slice(0, 20) }); files = new Set(); }, 600);
    });
    w.on('error', () => { watchers.delete(p.id); watchSource(p, false); invalidateSource(p); });
    watchers.set(p.id, w); watchSource(p);
  } catch { }
}
