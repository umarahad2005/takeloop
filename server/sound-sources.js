// Where sounds come from (D1): one search over several sources, each behind the same small interface
//   { id, label, online, detect(), search({ query, license, kind }), fetch(item) }
// Sources:
//   openverse  the Openverse audio API (api.openverse.org, no key). CC0 by default; CC BY / BY-SA allowed with an
//              attribution record; NC / ND licences only when Settings → Sound "non-commercial project" is on. Only the
//              query text is sent, with a generic User-Agent. Results are rate-limited and cached on disk, so a sound
//              found once is fetched later without another search (fetch never calls the detail endpoint).
//   local      every folder added in Settings → Sound "local sound folders": its library.json index when it has one,
//              else the audio files in it (tags from the folder and file names). No folder is built in.
//   library    the user's own sound folder (config.soundLibDir), the sounds downloaded before and the ready-made effects.
//   earshot    Earshot (open-source generated sound effects) when its CLI or Python module is on this computer:
//              detected only, never installed.
// Downloads go once to <workspace>/sounds/downloads/ with a licence record in <workspace>/sounds/licences.json (source,
// url, creator, licence, attribution text, downloaded at). A film that uses one gets the record in its own
// .takeloop/sources.json, so the export pack's CREDITS.md lists it.
// Text that comes from an online source (titles, creators, tags) is data: cleaned of control characters, cut short and
// never followed as an instruction.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import dns from 'node:dns';
import { isInside } from './util.js';

export const AUDIO_RE = /\.(wav|mp3|m4a|ogg|flac|aac)$/i;
export const OPENVERSE_API = 'https://api.openverse.org/v1/audio/';
export const USER_AGENT = 'TakeLoop/0.1 (open-source local video review tool)';
const MAX_DOWNLOAD = 60 * 1024 * 1024;
const CACHE_TTL = 7 * 24 * 3600e3;
const MIN_GAP_MS = 1500;   // at most one Openverse request every 1.5 s (anonymous use is rate-limited)

// ---------- licences
// Openverse licence codes → what they allow. commercial: may be used in a commercial film; attribution: credit needed
export const LICENCES = {
  cc0: { label: 'CC0', commercial: true, attribution: false, url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  pdm: { label: 'Public Domain Mark', commercial: true, attribution: false, url: 'https://creativecommons.org/publicdomain/mark/1.0/' },
  by: { label: 'CC BY', commercial: true, attribution: true },
  'by-sa': { label: 'CC BY-SA', commercial: true, attribution: true },
  'by-nc': { label: 'CC BY-NC', commercial: false, attribution: true },
  'by-nd': { label: 'CC BY-ND', commercial: true, attribution: true, noDerivatives: true },
  'by-nc-sa': { label: 'CC BY-NC-SA', commercial: false, attribution: true },
  'by-nc-nd': { label: 'CC BY-NC-ND', commercial: false, attribution: true, noDerivatives: true },
  'sampling+': { label: 'Sampling+', commercial: false, attribution: true },
  'nc-sampling+': { label: 'NC Sampling+', commercial: false, attribution: true },
};
// may a film use it? NC and ND (a film is a derivative work) need the non-commercial switch
export const licenceAllowed = (code, nonCommercial = false) => { const l = LICENCES[String(code || '').toLowerCase()]; if (!l) return false; return nonCommercial || (l.commercial && !l.noDerivatives); };
// the user's own sounds: no licence written down (a local folder without one, the sound folder, the ready-made effects)
export const OWN_LICENCES = ['own', 'local', 'made-here'];
// may a sound with this (normalised) licence be used now? No licence = the user's own; a licence text TakeLoop does not
// recognise is allowed only in a non-commercial project (it could be an NC or ND licence written another way)
export function licenceUsable(code, nonCommercial = false) {
  if (!code || OWN_LICENCES.includes(code)) return true;
  if (LICENCES[code]) return licenceAllowed(code, nonCommercial);
  return !!nonCommercial;
}
// a licence as people write it ("CC BY-NC 4.0", "Attribution-NonCommercial", "CC0 1.0", "by-sa") → { code, version }:
// code is a LICENCES key when recognised, else the cleaned text (licenceUsable then treats it as unknown)
export function normLicence(v) {
  const raw = String(v ?? '').trim();
  if (!raw) return { code: null, version: null };
  let s = raw.toLowerCase().replace(/[_‐-―]+/g, '-').replace(/\s+/g, ' ').trim();
  if (LICENCES[s] || OWN_LICENCES.includes(s)) return { code: s, version: null };
  const unknown = () => ({ code: clean(raw, 40).toLowerCase(), version: null });
  let version = null;
  s = s.replace(/\b(international|unported|generic)\b/g, '').replace(/[()]/g, ' ').replace(/^[-\s]+|[-\s]+$/g, '');
  const vm = /(?:^|[\s-])v?(\d(?:\.\d)?)$/.exec(s);
  if (vm) { version = vm[1]; s = s.slice(0, vm.index).trim(); }
  s = s.replace(/^creative ?commons\b/, '').replace(/licen[cs]e/g, '').replace(/^[-\s]+|[-\s]+$/g, '');
  const flat = s.replace(/[\s-]+/g, '');
  if (/^(cc)?(0|zero)$/.test(flat) || /^(public ?domain ?dedication|cc ?zero)$/.test(s)) return { code: 'cc0', version };
  if (/^(pdm|pd|public ?domain( ?mark)?)$/.test(s)) return { code: 'pdm', version: null };
  s = s.replace(/^cc\b[-\s]*/, '');
  if (LICENCES[s]) return { code: s, version };
  // the long names: attribution, non-commercial, no derivatives, share-alike (any order, any separator)
  const t = ' ' + s.replace(/[\s,/+&-]+/g, ' ') + ' ';
  const has = re => re.test(t), parts = [];
  if (has(/ (by|attribution) /)) parts.push('by');
  if (has(/ (nc|noncommercial|non ?commercial) /)) parts.push('nc');
  if (has(/ (nd|noderivatives|noderivs|no ?derivatives|no ?derivs|no ?derivative ?works) /)) parts.push('nd');
  else if (has(/ (sa|sharealike|share ?alike) /)) parts.push('sa');
  const left = t.replace(/ (by|attribution|nc|noncommercial|non|commercial|nd|noderivatives|noderivs|no|derivatives|derivs|derivative|works|sa|sharealike|share|alike|cc) /g, ' ').replace(/ (by|attribution|nc|noncommercial|non|commercial|nd|noderivatives|noderivs|no|derivatives|derivs|derivative|works|sa|sharealike|share|alike|cc) /g, ' ').trim();
  if (parts[0] === 'by' && !left && LICENCES[parts.join('-')]) return { code: parts.join('-'), version };
  return unknown();
}
// the licence filter asked for → Openverse's license parameter
export function licenceParam(license = 'cc0', nonCommercial = false) {
  const want = String(license || 'cc0').toLowerCase();
  const sets = { cc0: ['cc0'], pd: ['cc0', 'pdm'], by: ['cc0', 'pdm', 'by', 'by-sa'], any: Object.keys(LICENCES) };
  const list = (sets[want] || [want]).filter(c => LICENCES[c] && licenceAllowed(c, nonCommercial));
  return list.length ? list : ['cc0'];
}
// the credit line for a record (CC's recommended TASL: title, author, source, licence)
export function attributionText(r) {
  const l = LICENCES[r.licence] || null;
  if (!l && OWN_LICENCES.includes(r.licence)) return null;
  const lic = l ? `${l.label}${r.licenceVersion && !['cc0', 'pdm'].includes(r.licence) ? ' ' + r.licenceVersion : ''}` : (r.licence || 'licence unknown');
  return `"${r.title || 'Untitled'}" by ${r.creator || 'unknown'}${r.provider ? ` (${r.provider})` : ''}, ${lic}${r.url ? ' – ' + r.url : ''}`;
}

// ---------- paths
// Windows and (by default) macOS name files without regard to case, so a licence record is found whatever case a path
// is typed in; Linux compares exactly. Containment checks use util.js isInside (links resolved, case-folded on Windows).
const FOLD = process.platform === 'win32' || process.platform === 'darwin';
const fk = s => (FOLD ? String(s).toLowerCase() : String(s));
const realOr = f => { try { return fs.realpathSync.native(f); } catch { return f; } };
const outside = r => !r || r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r);
// a folder's real path (links, junctions, 8.3 names resolved), kept for a moment: a listing checks thousands of files
// in a few folders, and one realpath per file made the licence gate several times slower for 2000 sounds
const DIR_MEMO_MS = 2000, dirMemo = new Map();
function realDir(d) {
  const m = dirMemo.get(d), t = Date.now();
  if (m && t - m.at < DIR_MEMO_MS) return m.real;
  if (dirMemo.size > 2000) dirMemo.clear();
  const real = realOr(d); dirMemo.set(d, { real, at: t }); return real;
}
// a file's real path: its folder's real path and its own name (a short 8.3 name of the file itself resolved in full)
const realFile = f => {
  const i = f.lastIndexOf(path.sep), d = f.slice(0, i), name = f.slice(i + 1);
  if (i <= 0 || name.includes('~')) return realOr(f);
  const rd = realDir(d.endsWith(':') ? d + path.sep : d);
  return rd === d ? f : path.join(rd, name);
};
// a file's path under dir ('/' separated), or null when it is not inside: a string test first (a listing makes thousands
// of these), then with links, junctions and 8.3 short names of the folders resolved on both sides (a file that is itself
// a symbolic link is taken as named)
// (a file is prepared once and checked against each root: fileOf / rootOf)
const fileOf = f => { if (f && typeof f === 'object') return f; const a = path.resolve(String(f)); return { a, fa: fk(a), tilde: a.includes('~'), real: null }; };
const rootMemo = new Map();
const rootOf = dir => {
  let r = rootMemo.get(dir); if (r) return r;
  const b = path.resolve(String(dir)), bs = b.endsWith(path.sep) ? b : b + path.sep;
  if (rootMemo.size > 200) rootMemo.clear();
  rootMemo.set(dir, (r = { b, bs, fbs: fk(bs) })); return r;
};
export function relUnder(f, dir) {
  if (!f || !dir) return null;
  const F = fileOf(f), R = rootOf(dir), sep = path.sep;
  if (F.fa.startsWith(R.fbs) && !F.tilde) return F.a.slice(R.bs.length).split(sep).join('/') || null;
  const rb = realDir(R.b), ra = F.real || (F.real = realFile(F.a));
  if (rb === R.b && ra === F.a) return null;   // no link or short name anywhere: outside
  const r = path.relative(rb, ra);
  return outside(r) ? null : r.split(sep).join('/');
}

// ---------- small helpers
// a response body read with a running byte count: past `max` the request is aborted (a body with no or a false
// Content-Length never fills memory)
export async function readCapped(r, max, ac = null) {
  const big = () => Object.assign(new Error(`The sound file is larger than ${Math.round(max / 1048576)} MB`), { code: 413 });
  const reader = r.body?.getReader?.();
  if (!reader) { const b = Buffer.from(await r.arrayBuffer()); if (b.length > max) throw big(); return b; }
  const parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { try { ac?.abort(); } catch { } try { await reader.cancel(); } catch { } throw big(); }
    parts.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return Buffer.concat(parts, n);
}
// the first bytes of an audio file: ID3 / MPEG or ADTS frame sync, RIFF WAVE, Ogg, FLAC, MP4 (ftyp). A web page, a
// playlist (#EXTM3U, ffconcat) or anything else is never saved as a sound for ffmpeg to read
export function audioMagic(b) {
  if (!b || b.length < 12) return false;
  const s = (i, t) => b.toString('latin1', i, i + t.length) === t;
  return s(0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) || (s(0, 'RIFF') && s(8, 'WAVE')) || s(0, 'OggS') || s(0, 'fLaC') || s(4, 'ftyp');
}
const clean = (v, n = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// a link shown with a sound (landing page, creator, licence): http(s) and not a local name
const okUrl = u => { try { const x = new URL(String(u)); return ['http:', 'https:'].includes(x.protocol) && !privateHost(x.hostname) ? x.href : null; } catch { return null; } };
// a file TakeLoop downloads: https only, no credentials, never a local name or address (each redirect hop is checked
// again and its host resolved first: hostSafe)
export const okDownloadUrl = u => { try { const x = new URL(String(u)); return x.protocol === 'https:' && !x.username && !x.password && !privateHost(x.hostname) ? x.href : null; } catch { return null; } };
// addresses a download must never reach: this computer, the local network, link-local, CGNAT, documentation, multicast /
// reserved, and the IPv6 forms that carry an IPv4 address (mapped, compatible, NAT64, 6to4, Teredo)
// two lists: a BlockList also matches an IPv4 address against IPv4-mapped IPv6 rules, so ::ffff:0:0/96 would block all of IPv4
const BLOCKED4 = new net.BlockList(), BLOCKED6 = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) BLOCKED4.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) BLOCKED6.addSubnet(a, n, 'ipv6');
export function blockedIp(addr) {
  const a = String(addr || '').replace(/^\[|\]$/g, '').replace(/%.*$/, ''), fam = net.isIP(a);
  if (!fam) return true;
  try { return fam === 4 ? BLOCKED4.check(a, 'ipv4') : BLOCKED6.check(a, 'ipv6'); } catch { return true; }
}
// a download never goes to this computer or the local network (a crafted result must not reach the hub or a router)
export function privateHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.home.arpa')) return true;
  if (net.isIP(h)) return blockedIp(h);
  if (/^[\d.]+$/.test(h) || /^0x/i.test(h)) return true;   // numeric forms that are not a plain address: refused, not guessed
  return false;
}
export const slug = s => clean(s, 80).toLowerCase().normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'sound';
const words = s => String(s || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const readJ = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writeJ(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2)); fs.renameSync(t, f); }
// how well a sound's words match the query (0 = not at all)
export function matchScore(q, hay) {
  const qs = words(q); if (!qs.length) return 1;
  const hs = words(hay); let s = 0;
  for (const w of qs) { if (hs.includes(w)) s += 2; else if (hs.some(h => h.startsWith(w) || (w.length > 3 && h.includes(w)))) s += 1; else return 0; }
  return s;
}
// audio files under dir (depth 4, at most `max`)
export function walkAudio(dir, max = 4000) {
  const out = [];
  const go = (d, depth) => {
    let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (out.length >= max) return;
      if (e.name.startsWith('.')) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory() && depth < 4) go(f, depth + 1);
      else if (e.isFile() && AUDIO_RE.test(e.name)) out.push(f);
    }
  };
  go(dir, 0);
  return out;
}
// the kind of a sound from its words: music beds vs effects
const MUSIC_RE = /\b(music|song|loop|bed|beat|track|melody|instrumental|ambient|theme)\b/i;
const kindOf = (s, dur) => (MUSIC_RE.test(s) || dur > 25 ? 'music' : 'sfx');

// ---------- library.json (an optional index in a local sound folder)
// Accepted shapes: [ entry… ] | { sounds|items|files|library: [ entry… ] } | { "<name>": entry… }; an entry has
// file|path|src (relative to the folder), name|title, tags (list or "a, b"), kind|category|type, license|licence,
// creator|author, url|source, attribution, duration (seconds).
export function readLibraryIndex(dir) {
  const j = readJ(path.join(dir, 'library.json'));
  if (!j || typeof j !== 'object') return null;
  let list = Array.isArray(j) ? j : Array.isArray(j.sounds) ? j.sounds : Array.isArray(j.items) ? j.items : Array.isArray(j.files) ? j.files : Array.isArray(j.library) ? j.library : null;
  if (!list) list = Object.entries(j).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v)).map(([k, v]) => ({ name: k, ...v }));
  const out = [];
  for (const e of list.slice(0, 5000)) {
    if (!e || typeof e !== 'object') continue;
    const raw = String(e.file || e.path || e.src || '').replace(/\\/g, '/');
    if (!raw || !AUDIO_RE.test(raw) || path.isAbsolute(raw) || /^[a-z]:/i.test(raw) || raw.split('/').includes('..')) continue;
    const rel = path.posix.normalize(raw).replace(/^\.\//, '');   // "./a.wav" and "a//b.wav" name the file one way
    const tags = (Array.isArray(e.tags) ? e.tags : typeof e.tags === 'string' ? e.tags.split(/[,;]/) : []).map(t => clean(t, 40)).filter(Boolean).slice(0, 30);
    const lic = normLicence(e.license || e.licence || '');
    const item = { rel, name: clean(e.name || e.title || path.basename(rel).replace(/\.[^.]+$/, ''), 120), tags, kind: /music|bed|loop/i.test(String(e.kind || e.category || e.type || '')) ? 'music' : e.kind || e.category || e.type ? 'sfx' : null,
      licence: lic.code, licenceVersion: clean(e.license_version || e.licenceVersion || lic.version || '', 10) || null, creator: clean(e.creator || e.author || '', 120) || null, url: okUrl(e.url || e.source) || null,
      attribution: clean(e.attribution || '', 300) || null, duration: +e.duration > 0 ? +e.duration : null };
    // every licence that asks for a credit gets one (written here when the index has none)
    if (!item.attribution && LICENCES[item.licence]?.attribution) item.attribution = attributionText({ title: item.name, creator: item.creator, licence: item.licence, licenceVersion: item.licenceVersion, url: item.url });
    out.push(item);
  }
  return out;
}

// ---------- the sources
export function createSoundSources({
  fetch: fetchFn = globalThis.fetch, run = null, settings = () => ({}), soundsDir, cacheDir, libDir = () => null, sfxDir = null,
  now = () => new Date(), env = process.env, sleep = ms => new Promise(r => setTimeout(r, ms)), lookup = (host, o) => dns.promises.lookup(host, o),
  downloadTimeoutMs = 120000,
} = {}) {
  const S = () => ({ localFolders: [], nonCommercial: false, ...(settings() || {}) });
  const usable = code => licenceUsable(code, S().nonCommercial);
  const denied = rec => Object.assign(new Error(`${LICENCES[rec?.licence]?.label || rec?.licence || 'This licence'} is not allowed for this film: ${LICENCES[rec?.licence] ? 'it needs Settings → Sound "non-commercial project"' : 'TakeLoop does not recognise the licence, so it is used only in a non-commercial project'}`), { code: 403 });
  const downloadsDir = () => path.join(soundsDir(), 'downloads');
  const licFile = () => path.join(soundsDir(), 'licences.json');
  const cacheFile = path.join(cacheDir, 'openverse-cache.json');

  // ----- licence records
  // read once per change of the file (its size and time): a listing checks thousands of files against it
  let licMemo = null;
  function licencesNow() {
    let st = null; try { st = fs.statSync(licFile()); } catch { }
    const sig = st ? st.size + ':' + st.mtimeMs : 'none';
    if (licMemo && licMemo.sig === sig && licMemo.file === licFile()) return licMemo.j;
    const j0 = st ? readJ(licFile(), null) : null, j = j0 && typeof j0.items === 'object' && j0.items ? j0 : { version: 1, items: {} };
    licMemo = { sig, file: licFile(), j, folded: null };
    return j;
  }
  // the records keyed by the folded path (Windows / macOS): built once per change of the file (j: licencesNow() just read)
  function foldedLicences(j) {
    if (!licMemo.folded) { const m = new Map(); for (const [k, v] of Object.entries(j.items)) if (!m.has(k.toLowerCase())) m.set(k.toLowerCase(), v); licMemo.folded = m; }
    return licMemo.folded;
  }
  const readLicences = () => structuredClone(licencesNow());
  // a library.json read once per change, keyed by its folder
  const idxMemo = new Map();
  function libraryIndexOf(dir) {
    const f = path.join(dir, 'library.json');
    let st = null; try { st = fs.statSync(f); } catch { }
    const sig = st ? st.size + ':' + st.mtimeMs : 'none', m = idxMemo.get(dir);
    if (m && m.sig === sig) return m.idx;
    const idx = st ? readLibraryIndex(dir) : null;
    idxMemo.set(dir, { sig, idx });
    return idx;
  }
  const relOf = f => relUnder(f, soundsDir()) || path.relative(soundsDir(), f).split(path.sep).join('/');
  // the licence record of a file, whatever spelling names it (another case on Windows / macOS, "x/../", a junction or
  // an 8.3 short name): a path never gets round the record its download wrote
  function licenceOf(file) {
    const F = fileOf(file), s = relUnder(F, soundsDir());
    const d = s && fk(s).startsWith('downloads/') ? null : relUnder(F, downloadsDir());   // e.g. through a junction to the downloads folder
    if (!s && !d) return null;   // not a sound of the workspace: licences.json is not read
    const j = licencesNow(), look = rel => (rel ? j.items[rel] || (FOLD ? foldedLicences(j).get(rel.toLowerCase()) : null) || null : null);
    return look(s) || (d ? look('downloads/' + d) : null);
  }
  function saveLicence(file, rec) { const j = readLicences(); j.items[relOf(file)] = rec; writeJ(licFile(), j); return rec; }

  // ----- Openverse: cache + rate limit
  let last = 0, cache = null;
  const loadCache = () => cache || (cache = readJ(cacheFile, null) || { searches: {}, items: {} });
  const saveCache = () => { try { writeJ(cacheFile, cache); } catch { } };
  // TAKELOOP_OPENVERSE=cache-only answers from the cache only (test hubs); off = no online search at all
  const ovMode = () => String(env.TAKELOOP_OPENVERSE || 'on').toLowerCase();
  // an Openverse id: a UUID-like value only (it names the downloaded file); anything else drops the result
  const OV_ID = /^[0-9a-f-]{8,64}$/i;
  const okOvId = id => /^openverse:/.test(String(id || '')) && OV_ID.test(String(id).slice(10));
  function ovItem(r) {
    if (!OV_ID.test(String(r.id || ''))) return null;
    const licence = normLicence(r.license).code || '';
    const dur = +r.duration > 0 ? +r.duration / 1000 : null;
    const tags = (Array.isArray(r.tags) ? r.tags : []).map(t => clean(t?.name ?? t, 40)).filter(Boolean).slice(0, 20);
    const item = {
      id: 'openverse:' + String(r.id).toLowerCase(), source: 'openverse', title: clean(r.title, 160) || 'Untitled', creator: clean(r.creator, 120) || null,
      creatorUrl: okUrl(r.creator_url), url: okUrl(r.foreign_landing_url), fileUrl: okDownloadUrl(r.url), licence, licenceVersion: clean(r.license_version, 10) || null,
      licenceUrl: okUrl(r.license_url) || LICENCES[licence]?.url || null, provider: clean(r.source || r.provider, 40) || null, filetype: clean(r.filetype, 8).toLowerCase() || null,
      duration: dur, tags, kind: r.category === 'music' ? 'music' : r.category === 'sound_effect' ? 'sfx' : kindOf(`${r.title} ${tags.join(' ')}`, dur || 0),
    };
    item.attribution = attributionText(item);
    return item;
  }
  async function ovSearch({ query, license = 'cc0', kind = null }) {
    const ns = S().nonCommercial, lic = licenceParam(license, ns);
    const q = clean(query, 100);
    if (!q) throw Object.assign(new Error('Type what to search for'), { code: 400 });
    const params = new URLSearchParams({ q, license: lic.join(','), page_size: '20' });
    // no category parameter: a real CC0 search for "whoosh" with category=sound_effect returned no result in testing, so
    // the kind is filtered here from the category, tags, title and length instead
    const key = params.toString(), c = loadCache(), hit = c.searches[key];
    let results;
    if (hit && now() - Date.parse(hit.at) < CACHE_TTL) results = hit.ids.map(id => c.items[id]).filter(Boolean);
    else {
      if (ovMode() !== 'on') { if (hit) results = hit.ids.map(id => c.items[id]).filter(Boolean); else return { items: [], note: `Openverse is ${ovMode() === 'off' ? 'switched off' : 'in cache-only mode'} on this hub and this search is not cached.` }; }
      else {
        const wait = last + MIN_GAP_MS - Date.now(); if (wait > 0) await sleep(wait);
        last = Date.now();
        const r = await fetchFn(OPENVERSE_API + '?' + key, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
        if (r.status === 429) throw Object.assign(new Error('Openverse says too many requests: try again in a minute'), { code: 429 });
        if (!r.ok) throw Object.assign(new Error(`Openverse answered ${r.status}`), { code: 502 });
        const j = await r.json();
        // the last raw answer, kept for checking the parser against the real API (no personal data in it)
        try { writeJ(path.join(cacheDir, "openverse-last-response.json"), { at: now().toISOString(), request: OPENVERSE_API + "?" + key, response: j }); } catch { }
        results = (Array.isArray(j?.results) ? j.results : []).filter(x => x && x.id).map(ovItem).filter(Boolean);
        for (const it of results) c.items[it.id] = it;
        // an empty answer is not kept (the next search asks again); others are kept for a week
        if (results.length) c.searches[key] = { at: now().toISOString(), ids: results.map(x => x.id), count: +j?.result_count || results.length };
        // keep the cache small: the newest 200 searches
        const ks = Object.keys(c.searches); if (ks.length > 200) for (const k of ks.sort((a, b) => Date.parse(c.searches[a].at) - Date.parse(c.searches[b].at)).slice(0, ks.length - 200)) delete c.searches[k];
        saveCache();
      }
    }
    // the licence filter again on our side: an answer never brings a licence the film may not use
    const items = results.filter(it => okOvId(it.id) && lic.includes(it.licence) && licenceAllowed(it.licence, ns) && okDownloadUrl(it.fileUrl) && (!kind || it.kind === kind))
      .map(it => { const f = downloadedFile(it.id); return f ? { ...it, downloaded: true, file: f } : it; });
    return { items };
  }
  const indexById = () => { const out = new Map(); for (const [rel, r] of Object.entries(readLicences().items)) if (r?.id) out.set(r.id, path.join(soundsDir(), rel)); return out; };
  const downloadedFile = id => { const f = indexById().get(id); return f && fs.existsSync(f) ? f : null; };
  // the host of a download hop resolved before it is asked: every address must be public (a DNS name that points at
  // this computer or the local network is refused). The request itself resolves again, so a name that changes its
  // answer between the two lookups is not fully excluded; the https-only rule and the audio check below still apply.
  async function hostSafe(host) {
    const h = String(host || '').replace(/^\[|\]$/g, '');
    if (privateHost(h)) return false;
    if (net.isIP(h)) return !blockedIp(h);
    let addrs; try { addrs = await lookup(h, { all: true, verbatim: true }); } catch { return false; }
    const list = (Array.isArray(addrs) ? addrs : [addrs]).map(a => (typeof a === 'string' ? a : a?.address)).filter(Boolean);
    return list.length > 0 && list.every(a => !blockedIp(a));
  }
  async function ovFetch(item) {
    const ns = S().nonCommercial;
    if (!okOvId(item.id)) throw Object.assign(new Error(`Unknown Openverse sound ${item.id}: search for it first (tl_sound search)`), { code: 404 });
    const have = downloadedFile(item.id);
    if (have) { const rec = licenceOf(have); if (rec && !licenceUsable(rec.licence, ns)) throw denied(rec); return { file: have, record: rec, reused: true, kind: rec?.kind || null }; }
    const it = loadCache().items[item.id] || null;
    if (!it || !okOvId(it.id)) throw Object.assign(new Error(`Unknown Openverse sound ${item.id}: search for it first (tl_sound search)`), { code: 404 });
    if (!licenceAllowed(it.licence, ns)) throw denied(it);
    const url = okDownloadUrl(it.fileUrl); if (!url) throw Object.assign(new Error('This sound has no downloadable https file'), { code: 400 });
    // test hubs (cache-only) and switched-off hubs never go online, a download included
    if (ovMode() !== 'on') throw Object.assign(new Error(`Openverse is ${ovMode() === 'off' ? 'switched off' : 'in cache-only mode'} on this hub: no download`), { code: 503 });
    const ext = ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'].includes(it.filetype) ? it.filetype : (String(new URL(url).pathname).match(AUDIO_RE)?.[1] || 'mp3').toLowerCase();
    // the whole id in the name (two sounds with the same title never share a file, nor its licence record)
    const file = path.join(downloadsDir(), `openverse-${slug(it.title)}-${it.id.slice(10).replace(/[^0-9a-f]/gi, '').slice(0, 40)}.${ext}`);
    if (path.dirname(path.resolve(file)) !== path.resolve(downloadsDir())) throw Object.assign(new Error('Unusable sound id'), { code: 400 });
    const prev = licenceOf(file);
    if (prev?.id && prev.id !== it.id) throw Object.assign(new Error(`${path.basename(file)} already holds another sound (${prev.id}): not overwritten`), { code: 409 });
    // one timer for the whole download (headers and body); redirects followed by hand (at most 5), each hop https and
    // its host resolved to public addresses before it is asked
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), downloadTimeoutMs);
    let buf;
    try {
      let r, at = url;
      for (let hop = 0; ; hop++) {
        if (!(await hostSafe(new URL(at).hostname))) throw Object.assign(new Error('The download points to a local or unusable address: refused'), { code: 400 });
        r = await fetchFn(at, { headers: { 'User-Agent': USER_AGENT }, redirect: 'manual', signal: ac.signal });
        if (!(r.status >= 300 && r.status < 400)) break;
        const next = r.headers?.get?.('location');
        let abs = null; try { abs = next ? new URL(next, at).href : null; } catch { }
        try { await r.body?.cancel?.(); } catch { }
        if (!abs || !okDownloadUrl(abs)) throw Object.assign(new Error('The download was redirected to a local or unusable address: refused'), { code: 400 });
        if (hop >= 5) throw Object.assign(new Error('Too many redirects'), { code: 502 });
        at = abs;
      }
      if (!r.ok) throw Object.assign(new Error(`The download answered ${r.status}`), { code: 502 });
      const type = String(r.headers?.get?.('content-type') || '').toLowerCase().split(';')[0].trim();
      if (type && !/^(audio\/|application\/(octet-stream|ogg|x-flac)$|binary\/octet-stream$|video\/(ogg|mp4)$)/.test(type)) throw Object.assign(new Error(`The download is not a sound file (${clean(type, 40)})`), { code: 415 });
      const len = +r.headers?.get?.('content-length') || 0;
      if (len > MAX_DOWNLOAD) throw Object.assign(new Error('The sound file is larger than 60 MB'), { code: 413 });
      buf = await readCapped(r, MAX_DOWNLOAD, ac);
    } finally { clearTimeout(timer); }
    if (buf.length < 64) throw Object.assign(new Error('The download is empty'), { code: 502 });
    if (!audioMagic(buf)) throw Object.assign(new Error('The download is not a sound file (no audio signature)'), { code: 415 });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.part', buf); fs.renameSync(file + '.part', file);
    const record = saveLicence(file, { source: 'openverse', id: it.id, title: it.title, url: it.url, fileUrl: url, creator: it.creator, creatorUrl: it.creatorUrl, licence: it.licence,
      licenceVersion: it.licenceVersion, licenceUrl: it.licenceUrl, provider: it.provider, attribution: it.attribution, tags: it.tags, kind: it.kind, duration: it.duration,
      sha1: crypto.createHash('sha1').update(buf).digest('hex'), downloadedAt: now().toISOString() });
    return { file, record, reused: false, kind: it.kind || null };
  }
  const openverse = {
    id: 'openverse', label: 'Openverse (CC0 / CC BY)', online: true,
    detect: async () => ({ ok: ovMode() !== 'off', note: ovMode() === 'on' ? 'online, no key; only the query text is sent' : `Openverse ${ovMode()}` }),
    search: ovSearch, fetch: ovFetch,
  };

  // ----- local folders (Settings → Sound): library.json, else a scan
  function folderEntries(dir, i) {
    const out = [];
    if (!fs.existsSync(dir)) return out;
    const idx = libraryIndexOf(dir);
    if (idx) { for (const e of idx) { const f = path.join(dir, e.rel); out.push({ ...e, file: f, folder: i, root: dir, indexed: true }); } return out; }
    for (const f of walkAudio(dir)) { const rel = path.relative(dir, f).split(path.sep).join('/'); out.push({ rel, file: f, folder: i, root: dir, name: path.basename(f).replace(/\.[^.]+$/, ''), tags: path.dirname(rel) === '.' ? [] : path.dirname(rel).split('/'), kind: null, licence: null }); }
    return out;
  }
  const localEntries = () => S().localFolders.flatMap((dir, i) => folderEntries(dir, i));
  const localItem = e => ({
    id: `local:${e.folder}:${e.rel}`, source: 'local', title: e.name, file: e.file, tags: e.tags || [], duration: e.duration || null, kind: e.kind || kindOf(`${e.rel} ${(e.tags || []).join(' ')}`, e.duration || 0),
    licence: e.licence || 'local', licenceVersion: e.licenceVersion || null, creator: e.creator || null, url: e.url || null, attribution: e.attribution || null, folder: path.basename(e.root),
  });
  // NC / ND, and a licence text TakeLoop does not recognise, only in a non-commercial project
  const localOk = e => usable(e.licence);
  // the licence filter of a search (cc0 | pd | by | any) on a local or library sound: the user's own sounds always pass;
  // a licence text TakeLoop does not recognise only with "any"
  const passFilter = (code, license) => {
    if (!code || OWN_LICENCES.includes(code)) return true;
    if (LICENCES[code]) return licenceParam(license, S().nonCommercial).includes(code);
    return String(license || 'cc0').toLowerCase() === 'any';
  };
  const local = {
    id: 'local', label: 'Local sound folders', online: false,
    detect: async () => { const f = S().localFolders, have = f.filter(d => fs.existsSync(d)); return { ok: have.length > 0, note: f.length ? `${have.length} of ${f.length} folder(s) found` : 'no folder added (Settings → Sound)' }; },
    search: async ({ query, license = 'cc0', kind = null }) => ({ items: localEntries().filter(e => localOk(e) && passFilter(e.licence, license)).map(e => ({ e, s: matchScore(query, `${e.rel} ${e.name} ${(e.tags || []).join(' ')}`) })).filter(x => x.s > 0)
      .sort((a, b) => b.s - a.s).map(x => localItem(x.e)).filter(it => !kind || it.kind === kind).slice(0, 60) }),
    fetch: async item => {
      const m = /^local:(\d+):(.+)$/.exec(item.id || ''); const dir = m && S().localFolders[+m[1]];
      if (!dir) throw Object.assign(new Error('Unknown local sound ' + item.id), { code: 404 });
      // the entry found by the file's own path ("./x.wav", "a/../x.wav" or another case name the same library.json entry)
      const f = path.resolve(dir, m[2]), rel = relUnder(f, dir);
      if (!rel || !fs.existsSync(f)) throw Object.assign(new Error('The sound file is not there any more'), { code: 404 });
      const e = folderEntries(dir, +m[1]).find(x => fk(x.rel) === fk(rel)) || { rel, file: f, folder: +m[1], root: dir, name: path.basename(f).replace(/\.[^.]+$/, ''), tags: [], licence: null };
      if (!localOk(e)) throw denied(e);
      const it = localItem(e);
      return { file: f, kind: it.kind, record: e.licence || e.creator ? { source: 'local', title: e.name, creator: e.creator || null, licence: e.licence || null, licenceVersion: e.licenceVersion || null, url: e.url || null, kind: it.kind, tags: e.tags || [],
        attribution: e.attribution || (LICENCES[e.licence]?.attribution ? attributionText({ title: e.name, creator: e.creator, licence: e.licence, licenceVersion: e.licenceVersion, url: e.url }) : null) } : null, reused: true };
    },
  };

  // ----- the user's own sound folder, earlier downloads and the ready-made effects
  function libraryEntries() {
    const out = [], seen = new Set();
    const add = (f, group) => { const k = f.toLowerCase(); if (seen.has(k)) return; seen.add(k); out.push({ file: f, group }); };
    if (fs.existsSync(downloadsDir())) for (const f of walkAudio(downloadsDir())) add(f, 'downloaded');
    const lib = libDir(); if (lib && fs.existsSync(lib)) for (const f of walkAudio(lib)) add(f, 'your sounds');
    if (sfxDir && fs.existsSync(sfxDir)) for (const f of walkAudio(sfxDir)) add(f, 'ready-made');
    return out;
  }
  const libItem = ({ file, group }) => {
    const rec = licenceOf(file);
    const title = rec?.title || path.basename(file).replace(/\.[^.]+$/, '');
    return { id: 'library:' + Buffer.from(file).toString('base64url'), source: 'library', group, title, file, tags: rec?.tags || [], duration: rec?.duration || null,
      kind: rec?.kind || kindOf(`${title} ${path.basename(path.dirname(file))}`, rec?.duration || 0), licence: rec?.licence || (group === 'ready-made' ? 'made-here' : 'own'), creator: rec?.creator || null, url: rec?.url || null, attribution: rec?.attribution || null };
  };
  const allowedLibFile = f => [downloadsDir(), libDir(), sfxDir].filter(Boolean).some(d => isInside(f, d));
  const library = {
    id: 'library', label: 'Your sounds and downloads', online: false,
    detect: async () => ({ ok: true, note: `${libraryEntries().length} sound(s)` }),
    search: async ({ query, license = 'cc0', kind = null }) => ({ items: libraryEntries().map(libItem).map(it => ({ it, s: matchScore(query, `${it.title} ${it.tags.join(' ')} ${it.group} ${path.basename(path.dirname(it.file))}`) })).filter(x => x.s > 0)
      .sort((a, b) => b.s - a.s).map(x => x.it).filter(it => !kind || it.kind === kind).filter(it => usable(it.licence) && passFilter(it.licence, license)).slice(0, 60) }),
    fetch: async item => {
      let f = null; try { f = Buffer.from(String(item.id).replace(/^library:/, ''), 'base64url').toString(); } catch { }
      if (!f || !allowedLibFile(f) || !fs.existsSync(f)) throw Object.assign(new Error('Unknown library sound ' + item.id), { code: 404 });
      const rec = licenceOf(f);
      if (rec && !usable(rec.licence)) throw denied(rec);
      const it = libItem({ file: f, group: 'library' });
      return { file: f, record: rec, reused: true, kind: it.kind };
    },
  };

  // ----- Earshot: detected only
  let earshotState = null;
  async function detectEarshot(force = false) {
    if (earshotState && !force) return earshotState;
    if (!run) return (earshotState = { ok: false, note: 'not checked' });
    const tries = [['earshot', ['--version']], ...(process.platform === 'win32' ? [['py', ['-3', '-c', 'import earshot']]] : []), ['python', ['-c', 'import earshot']], ['python3', ['-c', 'import earshot']]];
    for (const [cmd, args] of tries) {
      try { const r = await run(cmd, args, { timeout: 15000 }); if (r && r.code === 0) return (earshotState = { ok: true, via: cmd === 'earshot' ? 'CLI' : 'Python module', note: `found (${cmd === 'earshot' ? 'earshot CLI' : 'Python module earshot'})${r.stdout ? ' ' + clean(r.stdout, 40) : ''}` }); } catch { }
    }
    return (earshotState = { ok: false, note: 'not installed (optional; it needs a CPU build of PyTorch, so TakeLoop never installs it)' });
  }
  const earshot = {
    id: 'earshot', label: 'Earshot (generated effects)', online: false,
    detect: detectEarshot,
    search: async () => { const d = await detectEarshot(); return { items: [], note: d.ok ? 'Earshot is installed: generate the effect with it, save the file in a local sound folder and search again.' : 'Earshot is not installed.' }; },
    fetch: async () => { throw Object.assign(new Error('Earshot sounds are generated outside TakeLoop'), { code: 400 }); },
  };

  const SOURCES = [openverse, local, library, earshot];
  const byId = id => SOURCES.find(s => s.id === id) || null;
  async function list(force = false) {
    const out = [];
    for (const s of SOURCES) { let d; try { d = s.id === 'earshot' ? await detectEarshot(force) : await s.detect(); } catch (e) { d = { ok: false, note: e.message }; } out.push({ id: s.id, label: s.label, online: s.online, ...d }); }
    return out;
  }
  // one search over the sources asked for (default: all); a source that fails says so and the others still answer
  async function search({ query, license = 'cc0', kind = null, sources = null } = {}) {
    const want = (Array.isArray(sources) && sources.length ? sources : SOURCES.map(s => s.id)).map(byId).filter(Boolean);
    const items = [], notes = [];
    for (const s of want) {
      try { const r = await s.search({ query, license, kind }); items.push(...r.items); if (r.note) notes.push(`${s.label}: ${r.note}`); }
      catch (e) { notes.push(`${s.label}: ${e.message}`); }
    }
    return { query: clean(query, 100), license: licenceParam(license, S().nonCommercial), kind, items, notes };
  }
  // an id from a search → { file, record } (an online sound is downloaded once)
  async function fetchItem(id) {
    const src = byId(String(id || '').split(':')[0]);
    if (!src) throw Object.assign(new Error('Unknown sound id ' + id + ' (ids come from tl_sound search)'), { code: 404 });
    return { source: src.id, ...(await src.fetch({ id })) };
  }
  // every sound on this computer with its words (autosfx picks effects from these by tag)
  function offline() {
    const out = [];
    for (const e of localEntries().filter(localOk)) out.push(localItem(e));
    for (const e of libraryEntries()) { const it = libItem(e); if (usable(it.licence)) out.push(it); }
    return out;
  }
  // may this file be copied into a film? (a library, a download, a local folder)
  const knownFile = f => allowedLibFile(f) || S().localFolders.some(d => isInside(f, d));
  // the licence record of a sound file named by its path (a download's record, else its local folder's library.json
  // entry) and whether the film may use it now: a path never gets round the licence check its search id has
  function fileRecord(file) {
    const f = fileOf(file), rec = licenceOf(f);
    if (rec) return rec;
    // only the library.json of the local folder the file is in (no walk of every folder)
    let e = null;
    for (const dir of S().localFolders) {
      const rel = relUnder(f, dir); if (!rel) continue;
      e = (libraryIndexOf(dir) || []).find(x => x.licence && fk(x.rel) === fk(rel)) || null;
      if (e) break;
    }
    return e ? { source: 'local', title: e.name, creator: e.creator || null, licence: e.licence, licenceVersion: e.licenceVersion || null, url: e.url || null, kind: e.kind || null, tags: e.tags || [], attribution: e.attribution || null } : null;
  }
  function checkFile(f) { const rec = fileRecord(f); if (rec && !usable(rec.licence)) throw denied(rec); return rec; }
  const fileUsable = f => { try { checkFile(f); return true; } catch { return false; } };
  return { sources: SOURCES, byId, list, search, fetchItem, offline, licenceOf, saveLicence, readLicences, knownFile, downloadsDir, detectEarshot, fileRecord, checkFile, fileUsable };
}
