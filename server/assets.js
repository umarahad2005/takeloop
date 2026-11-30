// D4 asset library: pictures, clips, logos and fonts for films, with tags, a licence record each and brand rules.
//   <workspace>/assets/index.json       the index: id, file, name, kind (image | video | logo | font | other), tags,
//                                       source, licence record (licence, version, creator, url, attribution), size,
//                                       sha1, added at
//   <workspace>/assets/files/           files added from disk (copied, never moved) or dropped on the Assets page
//   <workspace>/assets/downloads/       free stock downloaded once (Openverse, Pexels, Pixabay) with its licence record
//   <data>/asset-thumbs/                thumbnails made with ffmpeg (never written next to the user's files)
// Free stock search: Openverse images (no key; CC0 by default, CC BY with an attribution record, NC/ND hidden unless
// Settings → Sound "non-commercial project" is on: the same licence rules as sounds, server/licences.js), and Pexels /
// Pixabay with the user's own key, kept only in <data>/asset-secrets.json (never in config.json, never in a route's
// answer). Only the query text goes out, with a generic User-Agent. TAKELOOP_OPENVERSE=cache-only (test hubs) or off
// keeps every online source offline. Text from a source (titles, creators, tags) is data: cleaned and cut short.
// A film uses an asset with use(): the file is copied into <film>/assets/, the use is recorded in the film's
// .takeloop/assets.json (id, file, tags, licence, plate) and, when it carries a licence or a creator, in its
// .takeloop/sources.json, so the export pack's CREDITS.md lists it. tl_check reads that record against the brand's
// forbiddenTags / requiresPlate (server/brand-check.js).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { LICENCES, licenceInfo, licenceAllowed, licenceUsable, licenceParam, licenceLabel, normLicence, attributionText, clean, okUrl, okDownloadUrl, safeDownload, imageMagic, USER_AGENT, OWN_LICENCES } from './licences.js';
import { matchScore } from './sound-sources.js';
import { filmMetaDir } from './compat.js';
import { readMeta } from './legacy.js';
import { filmBrandName, findBrandDir, readBrandJson } from './filmdata.js';
import { hasTag } from './brand-check.js';

export const KINDS = ['image', 'video', 'logo', 'font', 'other'];
export const IMAGE_RE = /\.(png|jpe?g|webp|gif|avif|svg)$/i, VIDEO_RE = /\.(mp4|webm|mov|m4v)$/i, FONT_RE = /\.(woff2?|ttf|otf)$/i;
export const OPENVERSE_IMAGES = 'https://api.openverse.org/v1/images/';
export const PEXELS_API = 'https://api.pexels.com/v1/search';
export const PIXABAY_API = 'https://pixabay.com/api/';
export const ID_RE = /^a-[0-9a-f]{10}$/;
export const MAX_ADD = 2 * 1024 * 1024 * 1024 - 1, MAX_UPLOAD = 36 * 1024 * 1024, MAX_DOWNLOAD = 40 * 1024 * 1024;
export const USED_FILE = 'assets.json';
// an asset's file as index.json names it: one name (no \, no ':', not . or ..) in files/ or downloads/
export const okRel = f => typeof f === 'string' && /^(files|downloads)\/[^/\\:\u0000-\u001f]{1,200}$/.test(f) && !/^\.\.?$/.test(f.split('/')[1]);
const CACHE_TTL = 7 * 24 * 3600e3, MIN_GAP_MS = 1500;
const err = (msg, code = 400) => Object.assign(new Error(msg), { code });
const readJ = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writeJ(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); }
const sha1 = b => crypto.createHash('sha1').update(b).digest('hex');
// a file's sha1 in one streaming pass (never the whole file in memory); with `copyTo`, the same bytes are written there
async function sha1File(file, copyTo = null) {
  const h = crypto.createHash('sha1'), out = copyTo ? await fs.promises.open(copyTo, 'w') : null;
  let size = 0;
  try {
    for await (const b of fs.createReadStream(file, { highWaterMark: 1 << 20 })) { h.update(b); size += b.length; if (out) await out.write(b); }
  } finally { if (out) await out.close(); }
  return { sha1: h.digest('hex'), size };
}
// the raster formats a stock download may be (fetchItem's check): an Openverse result of another type is never offered
export const STOCK_TYPES = ['png', 'jpg', 'jpeg', 'gif', 'webp'];
export const stockTypeOk = it => {
  const ft = String(it?.filetype || '').toLowerCase();
  if (ft) return STOCK_TYPES.includes(ft);
  let ext = ''; try { ext = (new URL(it?.fileUrl || '').pathname.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || ''; } catch { }
  return !/^(svg|tiff?|bmp|ico|heic|avif|pdf|eps)$/i.test(ext);   // no filetype (Pexels, Pixabay): only a known other type is refused
};
// text from a source that may carry HTML markup (Openverse titles of Wikimedia items: "<div class='fn'>…<i>A title</i>…"):
// the tags go (an unfinished one at the end too), entities are decoded, whitespace collapsed. Shown escaped as text.
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function plainText(v, n = 160) {
  const t = String(v ?? '').slice(0, 20000)
    .replace(/<(div|span)\b[^>]*display:\s*none[^>]*>[\s\S]*?<\/\1>/gi, ' ')   // hidden parts (Wikimedia's "title QS:…" copies)
    .replace(/<[^>]*>/g, ' ').replace(/<[^>]*$/, ' ')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (m, e) => {
      if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m;
      const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1);
      return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : ' ';
    });
  return clean(t.replace(/\s(title|label) QS:[\s\S]*$/, ''), n);
}
// an Openverse item cached before titles were made plain: tidied when read from the cache
const tidyItem = it => {
  if (!it || it.source !== 'openverse' || !/[<&]/.test(String(it.title || ''))) return it;
  const x = { ...it, title: plainText(it.title) || 'Untitled' }; x.attribution = attributionText(x); return x;
};
const inside = (f, dir) => { const r = path.relative(dir, f); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
// a file-name part: accents dropped ("Grönklitt" → gronklitt, not gro-nklitt), no dash at either end after the cut
const slug = s => clean(s, 80).toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^\w]+/g, '-').replace(/^-+/, '').slice(0, 40).replace(/-+$/, '') || 'asset';
// tags: lower case words and dashes, at most 30 of at most 40 characters each
export function cleanTags(v) {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;\n]/) : [];
  return [...new Set(list.map(t => clean(t, 40).toLowerCase().replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-')).filter(Boolean))].slice(0, 30);
}
export function kindOf(file, tags = [], asked = null) {
  if (KINDS.includes(asked)) return asked;
  if (FONT_RE.test(file)) return 'font';
  if (VIDEO_RE.test(file)) return 'video';
  if (IMAGE_RE.test(file)) return tags.includes('logo') || /(^|[^a-z])logo([^a-z]|$)/i.test(path.basename(file)) ? 'logo' : 'image';
  return 'other';
}
// the record a film keeps of an asset it uses (sources.json → CREDITS.md)
export function sourceEntry(a, file, at) {
  const lic = a.licence && !OWN_LICENCES.includes(a.licence) ? licenceLabel(a.licence, a.licenceVersion) : null;
  return { file, title: a.name, creator: a.creator || null, url: a.url || null, license: lic, licenseUrl: a.licenceUrl || licenceInfo(a.licence)?.url || null,
    attribution: a.attribution || null, source: a.source || 'asset', kind: 'asset', asset: a.id, addedAt: at };
}

export function createAssets({
  assetsDir, dataDir, fetch: fetchFn = globalThis.fetch, lookup, run = null, ffmpeg = () => null, settings = () => ({}), secrets = null,
  now = () => new Date(), env = process.env, sleep = ms => new Promise(r => setTimeout(r, ms)), brandsDir = () => null, recordSource = null,
} = {}) {
  const A = () => (typeof assetsDir === 'function' ? assetsDir() : assetsDir);
  const indexFile = () => path.join(A(), 'index.json');
  const thumbsDir = path.join(dataDir, 'asset-thumbs');
  const cacheFile = path.join(dataDir, 'asset-search-cache.json');
  const S = () => ({ nonCommercial: false, ...(settings() || {}) });
  const mode = () => String(env.TAKELOOP_OPENVERSE || 'on').toLowerCase();

  // ----- the index (read once per change of the file)
  let memo = null;
  function readIndex() {
    let st = null; try { st = fs.statSync(indexFile()); } catch { }
    const sig = st ? st.size + ':' + st.mtimeMs : 'none';
    if (memo && memo.sig === sig && memo.file === indexFile()) return memo.j;
    const j0 = st ? readJ(indexFile(), null) : null;
    const j = j0 && j0.items && typeof j0.items === 'object' ? j0 : { version: 1, items: {} };
    memo = { sig, file: indexFile(), j };
    return j;
  }
  const save = j => { writeJ(indexFile(), j); memo = null; };
  // an entry's file, only inside the library: "files/<name>" or "downloads/<name>" (an index.json edited by hand, synced or
  // restored may name ../ or a backslash path out of it: such an entry has no file, null)
  const absOf = a => {
    if (!okRel(a?.file)) return null;
    const f = path.join(A(), ...a.file.split('/')), r = path.relative(A(), f);
    return r && !r.startsWith('..') && !path.isAbsolute(r) ? f : null;
  };
  const get = id => { const a = readIndex().items[id]; return a ? { ...a } : null; };
  const need = id => {
    if (!ID_RE.test(String(id || ''))) throw err('Unknown asset id ' + clean(id, 40) + ' (ids come from tl_asset search)', 404);
    const a = get(id); if (!a) throw err('Unknown asset ' + id, 404);
    if (!absOf(a)) throw err(`The library's entry for ${id} names a file outside the library: ${clean(a.file, 120)}`, 404);
    return a;
  };
  // a thumbnail only for what thumb() makes one of (never SVG, fonts or other files): the page asks for no other
  const thumbable = a => ['image', 'logo', 'video'].includes(a.kind) && !/\.svg$/i.test(a.file || '');
  const pub = a => ({ ...a, path: absOf(a), usable: licenceUsable(a.licence, S().nonCommercial), licenceLabel: licenceLabel(a.licence, a.licenceVersion) || (a.licence ? a.licence : 'own'), thumb: thumbable(a) ? `/api/assets/${a.id}/thumb?v=${(a.sha1 || '').slice(0, 8)}` : null });

  // into the library: a buffer (a drop, a download: at most 40 MB) or `part`, a file already copied into the library's
  // folder with its sha1 and size (add(): big files are streamed, never held in memory). The index is read and written
  // after the copy, in one synchronous step, so two adds at once never lose each other's entry.
  function put(src, name, { tags = [], kind = null, sub = 'files', record = {} } = {}) {
    const isBuf = Buffer.isBuffer(src), h = isBuf ? sha1(src) : src.sha1, size = isBuf ? src.length : src.size;
    const drop = () => { if (!isBuf) try { fs.rmSync(src.part, { force: true }); } catch { } };
    const j = readIndex();
    const same = Object.values(j.items).find(a => a.sha1 === h);
    const t = cleanTags(tags);
    const ext = (path.extname(name).toLowerCase().match(/^\.[a-z0-9]{1,5}$/) || ['.bin'])[0];
    const file = `${sub}/${slug(path.basename(name, path.extname(name)))}-${h.slice(0, 8)}${ext}`;
    const store = abs => {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      if (isBuf) { fs.writeFileSync(abs + '.part', src); fs.renameSync(abs + '.part', abs); } else fs.renameSync(src.part, abs);
    };
    const merge = a => { a.tags = cleanTags([...(a.tags || []), ...t]); Object.assign(a, Object.fromEntries(Object.entries(record).filter(([k, v]) => v != null && a[k] == null))); };
    if (same) {
      const have = absOf(same);
      if (have && fs.existsSync(have)) { drop(); merge(same); save(j); return { asset: pub(same), reused: true }; }
      // the same content, but its stored file is gone (deleted by hand) or the entry names no file inside the library:
      // the new copy takes its place, so the asset (its id, tags and licence record) works again
      if (!have) same.file = file;
      store(absOf(same)); merge(same); save(j);
      return { asset: pub(same), reused: false, restored: true };
    }
    const abs = path.join(A(), ...file.split('/'));
    store(abs);
    const id = 'a-' + h.slice(0, 10);
    const a = { id, file, name: clean(record.title || path.basename(name, path.extname(name)), 120) || 'asset', kind: kindOf(name, t, kind), tags: t, source: record.source || 'own',
      licence: record.licence || null, licenceVersion: record.licenceVersion || null, licenceUrl: record.licenceUrl || null, creator: record.creator || null, creatorUrl: record.creatorUrl || null,
      url: record.url || null, fileUrl: record.fileUrl || null, sourceId: record.sourceId || null, provider: record.provider || null, attribution: record.attribution || null,
      w: record.w || null, h: record.h || null, size, sha1: h, addedAt: now().toISOString(), ...(record.downloadedAt ? { downloadedAt: record.downloadedAt } : {}) };
    if (!a.attribution && licenceInfo(a.licence)?.attribution) a.attribution = attributionText({ title: a.name, creator: a.creator, licence: a.licence, licenceVersion: a.licenceVersion, url: a.url, provider: a.provider });
    j.items[id] = a; save(j);
    return { asset: pub(a), reused: false };
  }
  // a file from disk: copied into the library (never moved), same content = the same asset. The copy and its sha1 are
  // made in one streaming pass into a .part file in the library (the stored bytes are the hashed ones), asynchronously.
  async function add(file, { tags = [], kind = null, licence = null, creator = null, url = null } = {}) {
    const f = path.resolve(String(file || ''));
    let st; try { st = fs.statSync(f); } catch { throw err('No such file: ' + clean(file, 200), 404); }
    if (!st.isFile()) throw err('Not a file: ' + clean(file, 200));
    if (st.size > MAX_ADD) throw err('The file is 2 GB or larger');
    if (!st.size) throw err('The file is empty');
    const lic = normLicence(licence), record = { licence: lic.code, licenceVersion: lic.version, creator: creator ? clean(creator, 120) : null, url: url ? okUrl(url) : null };
    const part = path.join(A(), 'files', `.add-${process.pid}-${crypto.randomBytes(4).toString('hex')}.part`);
    fs.mkdirSync(path.dirname(part), { recursive: true });
    let r;
    try { r = await sha1File(f, part); } catch (e) { try { fs.rmSync(part, { force: true }); } catch { } throw e; }
    return put({ part, sha1: r.sha1, size: r.size }, path.basename(f), { tags, kind, record });
  }
  // a file dropped on the Assets page (base64)
  function upload(name, data, { tags = [] } = {}) {
    const n = path.basename(clean(name, 120)) || 'asset';
    if (typeof data !== 'string' || !data) throw err('No file data');
    const buf = Buffer.from(data.replace(/^data:[^,]*,/, ''), 'base64');
    if (!buf.length) throw err('The file is empty');
    if (buf.length > MAX_UPLOAD) throw err('Files dropped here are at most 36 MB: add bigger ones by their path');   // base64 in JSON stays under the hub's 50 MB body limit
    return put(buf, n, { tags });
  }
  function tag(id, tags) { const j = readIndex(), a = j.items[need(id).id]; a.tags = cleanTags(tags); save(j); return pub(a); }
  function list({ query = '', tags = [], kind = null } = {}) {
    const want = cleanTags(tags), items = Object.values(readIndex().items);
    return items.filter(a => absOf(a) && (!kind || a.kind === kind) && want.every(t => (a.tags || []).includes(t)))
      .map(a => ({ a, s: query ? matchScore(query, `${a.name} ${(a.tags || []).join(' ')} ${a.kind} ${a.source} ${a.creator || ''}`) : 1 }))
      .filter(x => x.s > 0).sort((x, y) => y.s - x.s || String(y.a.addedAt).localeCompare(String(x.a.addedAt))).map(x => pub(x.a));
  }

  // ----- thumbnails (ffmpeg, one at a time, in the data folder)
  let chain = Promise.resolve();
  async function thumb(id) {
    const a = need(id), out = path.join(thumbsDir, `${a.id}-${String(a.sha1).slice(0, 8)}.jpg`);
    if (fs.existsSync(out)) return out;
    if (!thumbable(a)) return null;   // fonts, SVG (never rasterised here), other files
    const ff = ffmpeg(); if (!ff || !run) return null;
    const job = chain.then(async () => {
      if (fs.existsSync(out)) return out;
      fs.mkdirSync(thumbsDir, { recursive: true });
      const args = ['-hide_banner', '-loglevel', 'error', '-y', ...(a.kind === 'video' ? ['-ss', '0.5'] : []), '-i', absOf(a), '-frames:v', '1', '-vf', 'scale=320:320:force_original_aspect_ratio=decrease', '-q:v', '5', out + '.tmp.jpg'];
      const r = await run(ff, args, { timeout: 30000 });
      if (r?.code !== 0 || !fs.existsSync(out + '.tmp.jpg')) { try { fs.rmSync(out + '.tmp.jpg', { force: true }); } catch { } return null; }
      fs.renameSync(out + '.tmp.jpg', out); return out;
    });
    chain = job.catch(() => null);
    return job;
  }

  // ----- online stock: cache, rate limit
  let cache = null; const last = {};
  const loadCache = () => cache || (cache = readJ(cacheFile, null) || { searches: {}, items: {} });
  const saveCache = () => { try { writeJ(cacheFile, cache); } catch { } };
  // at most 200 searches; an item no kept search names goes (a downloaded one is in the asset index, not needed here)
  function pruneCache(c) {
    const ks = Object.keys(c.searches); if (ks.length > 200) for (const k of ks.sort((a, b) => Date.parse(c.searches[a].at) - Date.parse(c.searches[b].at)).slice(0, ks.length - 200)) delete c.searches[k];
    const keep = new Set(Object.values(c.searches).flatMap(s => (Array.isArray(s?.ids) ? s.ids : [])));
    for (const id of Object.keys(c.items)) if (!keep.has(id)) delete c.items[id];
  }
  async function gap(src) { const w = (last[src] || 0) + MIN_GAP_MS - Date.now(); if (w > 0) await sleep(w); last[src] = Date.now(); }
  const key = id => secrets?.get?.(id) || null;
  const OV_ID = /^[0-9a-f-]{8,64}$/i;
  function ovItem(r) {
    if (!OV_ID.test(String(r?.id || '')) || r.mature === true) return null;   // mature results are never shown
    const licence = normLicence(r.license).code || '';
    const tags = (Array.isArray(r.tags) ? r.tags : []).map(t => clean(t?.name ?? t, 40)).filter(Boolean).slice(0, 20);
    const it = { id: 'openverse:' + String(r.id).toLowerCase(), source: 'openverse', title: plainText(r.title, 160) || 'Untitled', creator: plainText(r.creator, 120) || null, creatorUrl: okUrl(r.creator_url),
      url: okUrl(r.foreign_landing_url), fileUrl: okDownloadUrl(r.url), thumbUrl: okDownloadUrl(r.thumbnail), licence, licenceVersion: clean(r.license_version, 10) || null,
      licenceUrl: okUrl(r.license_url) || LICENCES[licence]?.url || null, provider: clean(r.source || r.provider, 40) || null, filetype: clean(r.filetype, 8).toLowerCase() || null,
      w: +r.width || null, h: +r.height || null, tags, kind: 'image' };
    it.attribution = attributionText(it);
    return it;
  }
  function pexelsItem(r) {
    if (!/^\d{1,15}$/.test(String(r?.id || ''))) return null;
    const src = r.src || {};
    const it = { id: 'pexels:' + r.id, source: 'pexels', title: clean(r.alt, 160) || `Pexels photo ${r.id}`, creator: clean(r.photographer, 120) || null, creatorUrl: okUrl(r.photographer_url), url: okUrl(r.url),
      fileUrl: okDownloadUrl(src.large2x || src.large || src.original), thumbUrl: okDownloadUrl(src.tiny || src.small), licence: 'pexels', licenceVersion: null, licenceUrl: STOCK.pexels.url, provider: 'Pexels', filetype: null,
      w: +r.width || null, h: +r.height || null, tags: [], kind: 'image' };
    it.attribution = `Photo by ${it.creator || 'unknown'} on Pexels${it.url ? ' – ' + it.url : ''}`;
    return it;
  }
  function pixabayItem(r) {
    if (!/^\d{1,15}$/.test(String(r?.id || ''))) return null;
    const it = { id: 'pixabay:' + r.id, source: 'pixabay', title: clean(String(r.tags || '').split(',')[0], 160) || `Pixabay image ${r.id}`, creator: clean(r.user, 120) || null, creatorUrl: null, url: okUrl(r.pageURL),
      fileUrl: okDownloadUrl(r.largeImageURL || r.webformatURL), thumbUrl: okDownloadUrl(r.previewURL), licence: 'pixabay', licenceVersion: null, licenceUrl: STOCK.pixabay.url, provider: 'Pixabay', filetype: null,
      w: +r.imageWidth || null, h: +r.imageHeight || null, tags: String(r.tags || '').split(',').map(t => clean(t, 40)).filter(Boolean).slice(0, 20), kind: 'image' };
    it.attribution = `Image by ${it.creator || 'unknown'} from Pixabay${it.url ? ' – ' + it.url : ''}`;
    return it;
  }
  const STOCK = { pexels: { url: 'https://www.pexels.com/license/' }, pixabay: { url: 'https://pixabay.com/service/license-summary/' } };
  // one request to a source (or the cache): → items
  async function online(src, q, license) {
    const ns = S().nonCommercial;
    let url, headers = { 'User-Agent': USER_AGENT, Accept: 'application/json' }, parse, ck;
    if (src === 'openverse') {
      const lic = licenceParam(license, ns), params = new URLSearchParams({ q, license: lic.join(','), page_size: '20' });
      url = OPENVERSE_IMAGES + '?' + params; ck = 'openverse?' + params; parse = j => (Array.isArray(j?.results) ? j.results : []).map(ovItem).filter(Boolean);
    } else if (src === 'pexels') {
      const k = key('pexels'); if (!k) return { items: [], note: 'no Pexels key (Assets page → Stock keys)' };
      const params = new URLSearchParams({ query: q, per_page: '20' });
      url = PEXELS_API + '?' + params; ck = 'pexels?' + params; headers.Authorization = k; parse = j => (Array.isArray(j?.photos) ? j.photos : []).map(pexelsItem).filter(Boolean);
    } else if (src === 'pixabay') {
      const k = key('pixabay'); if (!k) return { items: [], note: 'no Pixabay key (Assets page → Stock keys)' };
      const params = new URLSearchParams({ q, image_type: 'photo', per_page: '20', safesearch: 'true' });
      url = PIXABAY_API + '?' + new URLSearchParams({ key: k }) + '&' + params; ck = 'pixabay?' + params; parse = j => (Array.isArray(j?.hits) ? j.hits : []).map(pixabayItem).filter(Boolean);
    } else throw err('Unknown source ' + clean(src, 20));
    const c = loadCache(), hit = c.searches[ck];
    if (hit && now() - Date.parse(hit.at) < CACHE_TTL) return { items: hit.ids.map(id => tidyItem(c.items[id])).filter(Boolean) };
    if (mode() !== 'on') return hit ? { items: hit.ids.map(id => tidyItem(c.items[id])).filter(Boolean) } : { items: [], note: `online sources are ${mode() === 'off' ? 'switched off' : 'in cache-only mode'} on this hub and this search is not cached` };
    await gap(src);
    const r = await fetchFn(url, { headers, signal: AbortSignal.timeout(20000) });
    if (r.status === 429) throw err(`${src} says too many requests: try again in a minute`, 429);
    if (r.status === 401 || r.status === 403) throw err(`${src} refused the key (${r.status})`, 502);
    if (!r.ok) throw err(`${src} answered ${r.status}`, 502);
    const j = await r.json();
    // the last raw answer of Openverse, kept to check the parser against the real API (no personal data in it)
    if (src === 'openverse') try { writeJ(path.join(dataDir, 'openverse-images-last-response.json'), { at: now().toISOString(), request: url, response: j }); } catch { }
    const items = parse(j);
    for (const it of items) c.items[it.id] = it;
    if (items.length) c.searches[ck] = { at: now().toISOString(), ids: items.map(x => x.id) };
    pruneCache(c);
    saveCache();
    return { items };
  }
  const SOURCES = ['openverse', 'pexels', 'pixabay'];
  function sources() {
    const m = mode();
    return [
      { id: 'library', label: 'Your asset library', online: false, ok: true, note: `${Object.keys(readIndex().items).length} asset(s) in ${A()}` },
      { id: 'openverse', label: 'Openverse images (CC0 / CC BY)', online: true, ok: m !== 'off', note: m === 'on' ? 'online, no key; only the query text is sent' : `online sources ${m}` },
      { id: 'pexels', label: 'Pexels (your key)', online: true, ok: !!secrets?.has?.('pexels') && m !== 'off', key: !!secrets?.has?.('pexels'), note: secrets?.has?.('pexels') ? 'key saved' : 'no key: add your own free key on the Assets page' },
      { id: 'pixabay', label: 'Pixabay (your key)', online: true, ok: !!secrets?.has?.('pixabay') && m !== 'off', key: !!secrets?.has?.('pixabay'), note: secrets?.has?.('pixabay') ? 'key saved' : 'no key: add your own free key on the Assets page' },
    ];
  }
  // the library's copy of an online result: one whose file is still there first (a re-download with other bytes is a
  // second entry of the same source id)
  const downloadedOf = srcId => { const l = Object.values(readIndex().items).filter(a => a.sourceId === srcId); return l.find(a => { const f = absOf(a); return f && fs.existsSync(f); }) || l[0] || null; };
  // one search over the library and the online sources asked for
  async function search({ query = '', tags = [], kind = null, sources: want = null, license = 'cc0' } = {}) {
    const q = clean(query, 100), ns = S().nonCommercial, notes = [];
    const use = Array.isArray(want) && want.length ? want : ['library', 'openverse'];
    const items = use.includes('library') ? list({ query: q, tags, kind }).map(a => ({ ...a, id: a.id, source: a.source, library: true })) : [];
    const lic = licenceParam(license, ns);
    for (const src of use.filter(s => SOURCES.includes(s))) {
      if (!q) { notes.push(`${src}: type what to search for`); continue; }
      if (kind && !['image', 'logo'].includes(kind)) { notes.push(`${src}: pictures only`); continue; }
      try {
        const r = await online(src, q, license); if (r.note) notes.push(`${src}: ${r.note}`);
        // the licence filter again on our side (an answer never brings a licence the film may not use)
        for (const it of r.items) {
          if (!okDownloadUrl(it.fileUrl) || !stockTypeOk(it)) continue;   // an SVG or TIFF result could never be downloaded
          if (src === 'openverse' && !(lic.includes(it.licence) && licenceAllowed(it.licence, ns))) continue;
          if (!licenceUsable(it.licence, ns)) continue;
          if (tags.length) { const have = cleanTags(it.tags); if (!cleanTags(tags).every(t => have.includes(t))) continue; }   // the same normalisation on both sides ('mountain lake' = mountain-lake)
          const d = downloadedOf(it.id);
          items.push({ ...it, licenceLabel: licenceLabel(it.licence, it.licenceVersion), ...(d ? { downloaded: true, asset: d.id } : {}) });
        }
      } catch (e) { notes.push(`${src}: ${e.message}`); }
    }
    return { query: q, license: lic, items, notes };
  }
  // an online result → downloaded once into assets/downloads with its licence record
  async function fetchItem(id) {
    const ns = S().nonCommercial, s = String(id || '');
    if (ID_RE.test(s)) return { asset: pub(need(s)), reused: true };
    const src = s.split(':')[0];
    if (!SOURCES.includes(src) || !/^[a-z]+:[0-9a-z-]{1,64}$/i.test(s)) throw err(`Unknown asset id ${clean(s, 60)} (ids come from tl_asset search)`, 404);
    const have = downloadedOf(s), haveFile = have && absOf(have);
    if (have && !licenceUsable(have.licence, ns)) throw denied(have);
    if (have && haveFile && fs.existsSync(haveFile)) return { asset: pub(have), reused: true };
    // not downloaded yet, or its file was removed from the library: (again) from the search cache, else from the
    // library's own record of it (the cache forgets results no kept search names)
    const it = tidyItem(loadCache().items[s]) || (have && okDownloadUrl(have.fileUrl) ? { id: s, title: have.name, fileUrl: have.fileUrl, tags: have.tags || [], licence: have.licence,
      licenceVersion: have.licenceVersion, licenceUrl: have.licenceUrl, creator: have.creator, creatorUrl: have.creatorUrl, url: have.url, provider: have.provider, attribution: have.attribution, w: have.w, h: have.h, filetype: null } : null);
    if (!it) throw err(`Unknown ${src} result ${s}: search for it first (tl_asset search)`, 404);
    if (!stockTypeOk(it)) throw err(`${it.filetype || 'This'} file can not be added: only PNG, JPEG, GIF and WebP pictures are downloaded`, 415);
    if (!licenceUsable(it.licence, ns)) throw denied(it);
    if (mode() !== 'on') throw err(`online sources are ${mode() === 'off' ? 'switched off' : 'in cache-only mode'} on this hub: no download`, 503);
    const buf = await safeDownload(it.fileUrl, { fetch: fetchFn, lookup, max: MAX_DOWNLOAD, what: 'picture', magic: imageMagic,
      typeOk: t => /^image\/(png|jpeg|jpg|gif|webp)$/.test(t) || /^(application|binary)\/octet-stream$/.test(t) });
    const ext = buf[0] === 0x89 ? '.png' : buf[0] === 0xff ? '.jpg' : buf.toString('latin1', 0, 3) === 'GIF' ? '.gif' : '.webp';
    const r = put(buf, `${src}-${slug(it.title)}-${s.split(':')[1].replace(/[^0-9a-z]/gi, '').slice(0, 24)}${ext}`, { tags: it.tags, kind: 'image', sub: 'downloads', record: {
      source: src, sourceId: it.id, title: it.title, licence: it.licence, licenceVersion: it.licenceVersion, licenceUrl: it.licenceUrl, creator: it.creator, creatorUrl: it.creatorUrl,
      url: it.url, fileUrl: it.fileUrl, provider: it.provider, attribution: it.attribution, w: it.w, h: it.h, downloadedAt: now().toISOString() } });
    return { ...r, reused: false };
  }
  const denied = rec => err(`${licenceInfo(rec?.licence)?.label || rec?.licence || 'This licence'} is not allowed for this film: ${licenceInfo(rec?.licence) ? 'it needs Settings → Sound "non-commercial project"' : 'TakeLoop does not recognise the licence, so it is used only in a non-commercial project'}`, 403);

  // ----- a film uses an asset
  const usedFile = p => path.join(filmMetaDir(p.path), USED_FILE);
  const usedOf = p => { const j = readJ(usedFile(p), null); return Array.isArray(j?.used) ? j.used : []; };
  function brandRules(p) {
    const meta = readMeta(path.join(filmMetaDir(p.path), 'project.json'), {}), name = filmBrandName(meta);
    if (!name) return { name: null, forbidden: [], plate: [] };
    const b = readBrandJson(findBrandDir(p.path, name, brandsDir())) || {};
    const ok = l => (Array.isArray(l) ? l : []).filter(t => typeof t === 'string' && t.trim());
    return { name, forbidden: ok(b.forbiddenTags), plate: ok(b.requiresPlate) };
  }
  async function use(p, id, { plate = null } = {}) {
    if (!p?.path || p.group) throw err('This film has no folder of its own to copy the asset into');
    const a = need(id), src = absOf(a);
    if (!licenceUsable(a.licence, S().nonCommercial)) throw denied(a);
    if (!fs.existsSync(src)) throw err('The asset\'s file is not there any more: ' + a.file, 404);
    const dir = path.join(p.path, 'assets'); fs.mkdirSync(dir, { recursive: true });
    let name = path.basename(a.file), dest = path.join(dir, name);
    const prev = usedOf(p).find(u => u.id === a.id);
    // the earlier copy, only when the film's record names a file inside <film>/assets (a copied or edited assets.json may not)
    const prevAbs = prev && typeof prev.file === 'string' ? path.join(p.path, ...prev.file.split('/')) : null;
    if (prevAbs && inside(prevAbs, dir) && fs.existsSync(prevAbs)) dest = prevAbs;
    else {
      // a file of that name already in the film: the same asset when the size and a streamed sha1 match, else a new name
      const same = async f => { const st = fs.statSync(f); return (a.size == null || st.size === a.size) && (await sha1File(f)).sha1 === a.sha1; };
      for (let i = 2; fs.existsSync(dest) && !(await same(dest)); i++) dest = path.join(dir, `${path.basename(name, path.extname(name))}_${i}${path.extname(name)}`);
    }
    if (!fs.existsSync(dest)) await fs.promises.copyFile(src, dest);
    const rel = path.relative(p.path, dest).split(path.sep).join('/'), at = now().toISOString();
    const rec = { id: a.id, file: rel, name: a.name, kind: a.kind, tags: a.tags || [], source: a.source, licence: a.licence || null, plate: plate === true ? true : prev?.plate || null, at };
    const list = usedOf(p).filter(u => u.id !== a.id); list.push(rec);
    writeJ(usedFile(p), { version: 1, used: list });
    const credited = !!(recordSource && ((a.licence && !OWN_LICENCES.includes(a.licence)) || a.creator));
    if (credited) recordSource(p.path, sourceEntry(a, rel, at));
    const rules = brandRules(p), tags = a.tags || [];
    const forbidden = rules.forbidden.filter(t => tags.some(x => hasTag(x, t) || x === t.toLowerCase()));
    const plateTags = rules.plate.filter(t => tags.some(x => hasTag(x, t) || x === t.toLowerCase()));
    return { asset: pub(a), file: rel, path: dest, credited, brand: rules.name, forbidden, plateTags, plate: rec.plate };
  }
  return { add, upload, tag, list, get: id => { const a = get(id); return a ? pub(a) : null; }, need, search, fetchItem, use, usedOf, thumb, sources, absOf, readIndex, brandRules, dir: A };
}

// ---------- routes (hub.js): ctx { assets, project, secrets, settings }
const KEY_SOURCES = ['pexels', 'pixabay'];
export function assetRoutes(route, readBody, { assets, project, secrets, onChanged = () => { } }) {
  const film = id => { const p = project(id); if (!p) throw err('Project not found', 404); return p; };
  const view = () => ({ dir: assets.dir(), keys: Object.fromEntries(KEY_SOURCES.map(k => [k, !!secrets?.has?.(k)])), sources: assets.sources() });
  route('GET', '/api/assets', (req, url) => {
    const items = assets.list({ query: url.searchParams.get('q') || '', tags: url.searchParams.get('tags') || '', kind: url.searchParams.get('kind') || null });
    return { ...view(), items: items.slice(0, 500), total: items.length };
  });
  route('GET', '/api/assets/sources', () => view());
  route('GET', '/api/assets/search', async (req, url) => assets.search({ query: url.searchParams.get('q') || '', tags: url.searchParams.get('tags') || [], kind: url.searchParams.get('kind') || null,
    sources: (url.searchParams.get('sources') || '').split(',').filter(Boolean), license: url.searchParams.get('license') || 'cc0' }));
  route('POST', '/api/assets/fetch', async req => { const b = await readBody(req); const r = await assets.fetchItem(b.id); onChanged(); return r; });
  route('POST', '/api/assets/add', async req => { const b = await readBody(req); if (typeof b.file !== 'string' || !b.file) throw err('add needs file (a path)'); const r = await assets.add(b.file, { tags: b.tags, kind: b.kind, licence: b.licence, creator: b.creator, url: b.url }); onChanged(); return r; });
  route('POST', '/api/assets/upload', async req => { const b = await readBody(req); const r = assets.upload(b.name, b.data, { tags: b.tags }); onChanged(); return r; });
  route('POST', '/api/assets/use', async req => { const b = await readBody(req); const r = await assets.use(film(b.project), b.id, { plate: b.plate === true }); onChanged(); return r; });
  route('POST', '/api/assets/keys', async req => {
    const b = await readBody(req);
    for (const k of KEY_SOURCES) if (k in b) secrets.set(k, b[k] == null ? null : String(b[k]));
    return { keys: Object.fromEntries(KEY_SOURCES.map(k => [k, !!secrets.has(k)])) };   // never the keys themselves
  });
  route('POST', '/api/assets/:id/tags', async (req, url, { id }) => { const b = await readBody(req); const r = assets.tag(id, b.tags); onChanged(); return r; });
  route('GET', '/api/assets/:id', (req, url, { id }) => assets.need(id) && assets.get(id));
  route('GET', '/api/assets/:id/thumb', async (req, url, { id }, res) => {
    const f = await assets.thumb(id);
    if (!f) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': url.searchParams.get('v') ? 'private, max-age=86400' : 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
  });
  // the asset itself (a bigger preview): raster pictures and clips only, never SVG or other files, served with a CSP
  // that runs nothing (the hub's origin can run commands, so nothing from an asset may execute there)
  route('GET', '/api/assets/:id/file', (req, url, { id }, res) => {
    const a = assets.need(id), f = assets.absOf(a), ext = path.extname(f).toLowerCase();
    const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm' }[ext];
    if (!type || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' });
    fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
  });
}
