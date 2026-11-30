// E2 "Share for review": a static review bundle other people open without TakeLoop, and the import of their comments.
//   <outputs | session videos/_exports>/<film title>-review[_N]/
//     index.html            a self-contained player (server/share-player.html: vanilla HTML/JS/CSS, no CDN), the film's
//                           notes and the bundle's settings inlined as JSON (works from file:// and any static host)
//     video.mp4             the chosen version (the newest by default), copied
//     README.txt            what the viewer does
//   <same folder>.zip        optional, the same files
// The viewer adds time-stamped comments with their name; they are kept in their browser and downloaded as
// review-comments.json (schema in docs/PROJECT-CONTRACT.md "Review bundles"). An optional comment endpoint (https, never
// a local or private address, so never TakeLoop) can be written into the bundle; it is off unless asked for.
// Nothing in TakeLoop becomes reachable from outside: the bundle is plain files.
// "Import comments" validates the file strictly (size, schema, the film's id, times within the film, text lengths) and
// turns each comment into a normal open note labelled as external reviewer text. Imported text is data: escaped wherever
// it is shown, never an instruction. A comment imported once is never imported again (its key is kept in the film's
// .takeloop/review-imports.json, so a deleted note does not come back either).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chooseSource } from './export.js';
import { privateHost, clean } from './licences.js';
import { writeZip } from './zip.js';
import { isInside } from './util.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PLAYER_FILE = path.join(HERE, 'share-player.html');
export const FORMAT = 'takeloop-review-comments';
export const LIMITS = Object.freeze({ fileBytes: 512 * 1024, comments: 200, name: 60, text: 1000, id: 64, maxT: 24 * 3600 });
export const MAX_ZIP_BYTES = 1536 * 1024 * 1024;
export const SHARES_FILE = 'shares.json', IMPORTS_FILE = 'review-imports.json';
export const EXTERNAL_LABEL = name => `From reviewer ${name} (external, imported)`;

const readJ = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writeJ(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2)); fs.renameSync(t, f); }
const fileTitle = s => String(s || 'film').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80) || 'film';

// JSON that is safe inside <script type="application/json">: no "</script", no "<!--", no line separators
export const scriptJson = v => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

// an optional comment endpoint: https, no credentials, not this computer or the local network (so never TakeLoop)
export function okEndpoint(u) {
  if (u == null || u === '') return null;
  let x; try { x = new URL(String(u)); } catch { throw Object.assign(new Error('The comment endpoint is not a valid URL'), { code: 400 }); }
  if (x.protocol !== 'https:' || x.username || x.password) throw Object.assign(new Error('The comment endpoint must be an https URL without a user name or password'), { code: 400 });
  if (privateHost(x.hostname)) throw Object.assign(new Error('The comment endpoint may not point at this computer or the local network (TakeLoop is never reachable from outside)'), { code: 400 });
  return x.href;
}

// the notes as read-only markers: time, kind, status and text only (never pictures, paths or replies). Comments imported
// from earlier reviewers (n.external) stay out: one reviewer's name and words are not passed on to the next.
export function bundleNotes(notes) {
  return (notes || []).filter(n => n && !n.external && Number.isFinite(+n.t)).map(n => ({ t: +(+n.t).toFixed(2), t2: n.t2 != null && Number.isFinite(+n.t2) ? +(+n.t2).toFixed(2) : null, kind: String(n.kind || 'general').slice(0, 20), status: String(n.status || 'open').slice(0, 20), text: String(n.text || '').slice(0, 2000) }))
    .sort((a, b) => a.t - b.t).slice(0, 500);
}
// the bundle's Content-Security-Policy: inline script and style only, the video next to the page, no other request
// (connect-src only to the comment endpoint's origin when one was set). media-src also names the file: scheme: opened by
// double-click (file://), some browsers give each file its own opaque origin, so 'self' alone may not match the
// video.mp4 beside the page (only Chrome was checked); on a web host file: matches nothing.
export function playerCsp(endpoint = null) {
  let connect = "'none'"; try { if (endpoint) connect = new URL(endpoint).origin; } catch { }
  return `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src 'self' file:; img-src 'self' blob:; connect-src ${connect}; base-uri 'none'; form-action 'none'`;
}
export function playerHtml(data, template = fs.readFileSync(PLAYER_FILE, 'utf8')) {
  const at = template.indexOf('/*__TL_REVIEW_DATA__*/');
  if (at < 0) throw new Error('share-player.html has no data placeholder');
  let html = template.slice(0, at) + scriptJson(data) + template.slice(at + '/*__TL_REVIEW_DATA__*/'.length);
  const cs = html.indexOf('<meta charset="utf-8">');
  if (cs >= 0) { const end = cs + '<meta charset="utf-8">'.length; html = html.slice(0, end) + `\n<meta http-equiv="Content-Security-Policy" content="${playerCsp(data?.config?.endpoint)}">` + html.slice(end); }
  return html;
}

// ---------- build
// a free bundle name in parent: neither the folder nor (with a zip) "<folder>.zip" exists, so an earlier bundle's zip
// that was kept after its folder was deleted is never overwritten. The folder is made here (claimed).
export function claimBundleFolder(parent, name, zip = false) {
  fs.mkdirSync(parent, { recursive: true });
  for (let i = 1; i < 1000; i++) {
    const d = path.join(parent, i === 1 ? name : `${name}_${i}`);
    if (zip && (fs.existsSync(d + '.zip') || fs.existsSync(d + '.zip.part'))) continue;
    try { fs.mkdirSync(d); return d; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw new Error('No free folder name for the review bundle in ' + parent);
}
// p: the film (scan record), opts: { version?, zip?, endpoint? }, deps: { notes: p => [...], versions: p => [...],
// metaDir: p => dir, parentDir: async p => folder for the bundle, now }
export async function buildBundle(p, opts = {}, deps) {
  const { notes, versions, metaDir, parentDir, now = () => new Date(), writeZip: zipWriter = writeZip, maxZipBytes = MAX_ZIP_BYTES } = deps;
  const version = opts.version == null || opts.version === '' ? null : +opts.version;
  if (version != null && !Number.isInteger(version)) throw Object.assign(new Error('version must be a version number'), { code: 400 });
  const endpoint = okEndpoint(opts.endpoint);
  const outs = p.outputs || [];
  // a version's file is shared only when it is inside the film's folder or is one of the film's scanned outputs: a
  // versions.json that came with a copied folder may name any file on the computer (or ../ out of the film)
  const fileOf = rel => {
    const f = path.isAbsolute(rel) ? rel : outs.find(o => o.rel === rel)?.path || path.join(p.path, rel);
    if (!fs.existsSync(f)) return null;
    return isInside(f, p.path) || outs.some(o => o.path && isInside(f, o.path)) ? f : null;
  };
  const src = chooseSource({ preset: { id: 'master', master: true }, versions: versions(p) || [], outputs: outs, formats: [], version, latest: p.latest, exists: rel => !!fileOf(rel) });
  if (!src) throw Object.assign(new Error(version != null ? `This film has no video v${version}.` : 'This film has no rendered video yet: render it first, then share it for review.'), { code: 409 });
  const abs = fileOf(src.rel);
  if (!abs) throw Object.assign(new Error('The chosen video is outside the film\'s folder and its outputs: it is not shared.'), { code: 409 });
  if (!/\.mp4$/i.test(abs)) throw Object.assign(new Error(`The chosen video is not an MP4 (${path.basename(abs)}): browsers play MP4 everywhere; export one first.`), { code: 409 });
  const st = fs.statSync(abs), out = outs.find(o => o.rel === src.rel) || {};
  const createdAt = now().toISOString();
  const bundle = crypto.randomBytes(6).toString('hex');
  const title = p.title || p.name || 'film';
  const data = {
    app: 'takeloop', kind: 'review-bundle', version: 1, bundle, createdAt,
    film: { id: p.id, title, version: src.v || null, duration: Number.isFinite(+out.dur) ? +(+out.dur).toFixed(2) : null, w: out.w || null, h: out.h || null },
    notes: bundleNotes(notes(p)), config: { endpoint },
  };
  // the size is checked before anything is written (a refused zip leaves no copy of the video behind)
  if (opts.zip && st.size > maxZipBytes) throw Object.assign(new Error('The video is too large for a zip (over 1.5 GB): share the folder instead.'), { code: 413 });
  const html = playerHtml(data);
  const dir = claimBundleFolder(await parentDir(p), `${fileTitle(title)}-review`, !!opts.zip);
  const video = path.join(dir, 'video.mp4');
  let zip = null;
  try {
    await fs.promises.copyFile(abs, video);
    await fs.promises.writeFile(path.join(dir, 'index.html'), html, 'utf8');
    const readme = [`Review: ${title}`, '', 'Open index.html in a browser (double-click it, or put this folder on any static web host).',
      'Watch the video, pause where you want to comment, type your name and the comment, press Add.',
      'Orange marks are notes the film\'s owner already wrote; green marks are your comments.',
      'When you are done, press "Download review-comments.json" and send that file back to the film\'s owner.', ''].join('\r\n');
    await fs.promises.writeFile(path.join(dir, 'README.txt'), readme, 'utf8');
    if (opts.zip) {
      const target = dir + '.zip';
      const base = path.basename(dir);
      // the video is streamed from the bundle's own copy (never read into memory); the two small text files are in memory
      await zipWriter(target, [{ name: `${base}/index.html`, data: Buffer.from(html, 'utf8') }, { name: `${base}/README.txt`, data: Buffer.from(readme) }, { name: `${base}/video.mp4`, file: video }], { now: now() });
      zip = target;
    }
  } catch (e) {
    // nothing half made stays behind: the folder this call claimed, and the zip (or its .part) this call was writing
    // (the claimed name had no zip before, see claimBundleFolder)
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => { });
    if (opts.zip) for (const f of [dir + '.zip', dir + '.zip.part']) await fs.promises.rm(f, { force: true }).catch(() => { });
    throw e;
  }
  const rec = { id: bundle, dir, zip, video: src.rel, version: src.v || null, duration: data.film.duration, notes: data.notes.length, endpoint: endpoint || null, createdAt };
  const f = path.join(metaDir(p), SHARES_FILE), list = readJ(f, []);
  writeJ(f, [...(Array.isArray(list) ? list : []), rec].slice(-50));
  return rec;
}
export const sharesOf = (p, metaDir) => { const l = readJ(path.join(metaDir(p), SHARES_FILE), []); return Array.isArray(l) ? l : []; };

// ---------- import
// strict validation of a review-comments.json text → { film, comments } or an error listing what is wrong
export function parseComments(text, { filmId = null, duration = null } = {}) {
  const fail = (msg, extra) => Object.assign(new Error(msg), { code: 400, ...extra });
  if (typeof text !== 'string') throw fail('No file content');
  if (Buffer.byteLength(text, 'utf8') > LIMITS.fileBytes) throw fail(`The file is larger than ${LIMITS.fileBytes / 1024} KB: not a review-comments.json`);
  let j; try { j = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw fail('The file is not valid JSON'); }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw fail('The file is not a review-comments.json (no object)');
  if (j.format !== FORMAT) throw fail(`The file is not a review-comments.json (format must be "${FORMAT}")`);
  if (j.version !== 1) throw fail('Unknown review-comments.json version (TakeLoop reads version 1)');
  const film = j.film && typeof j.film === 'object' && !Array.isArray(j.film) ? j.film : null;
  if (!film) throw fail('The file names no film');
  if (filmId && film.id !== filmId) throw fail('These comments are for another film (its id does not match this film)');
  if (!Array.isArray(j.comments)) throw fail('The file has no comments list');
  if (j.comments.length > LIMITS.comments) throw fail(`Too many comments (${j.comments.length}; at most ${LIMITS.comments} per file)`);
  // the length comes from TakeLoop's own records only (never the file's film.duration, which the sender controls);
  // without one, t is still capped at 24 hours
  const dur = Number.isFinite(+duration) && +duration > 0 ? +duration : null;
  const problems = [], out = [];
  j.comments.forEach((c, i) => {
    const at = `comment ${i + 1}`;
    if (!c || typeof c !== 'object' || Array.isArray(c)) return problems.push(`${at}: not an object`);
    if (typeof c.t !== 'number' || !Number.isFinite(c.t) || c.t < 0) return problems.push(`${at}: t must be a number of seconds`);
    if (dur != null && c.t > dur + 0.5) return problems.push(`${at}: t ${c.t} s is after the end of the film (${dur} s)`);
    if (c.t > LIMITS.maxT) return problems.push(`${at}: t ${c.t} s is longer than 24 hours`);
    if (typeof c.name !== 'string' || !clean(c.name, 1000)) return problems.push(`${at}: no name`);
    if (c.name.trim().length > LIMITS.name) return problems.push(`${at}: name longer than ${LIMITS.name} characters`);
    if (typeof c.text !== 'string' || !c.text.trim()) return problems.push(`${at}: no text`);
    if (c.text.length > LIMITS.text) return problems.push(`${at}: text longer than ${LIMITS.text} characters`);
    if (c.id != null && (typeof c.id !== 'string' || !/^[\w-]{1,64}$/.test(c.id))) return problems.push(`${at}: id must be letters, digits, "-" or "_" (at most 64)`);
    // the text keeps its line breaks (control and bidi characters go); the name is one clean line
    const text = String(c.text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, LIMITS.text);
    out.push({ id: c.id || null, t: Math.round(c.t * 100) / 100, name: clean(c.name, LIMITS.name), text, at: typeof c.at === 'string' ? clean(c.at, 40) : null });
  });
  if (problems.length) throw fail(`The file has ${problems.length} problem${problems.length === 1 ? '' : 's'}: ${problems.slice(0, 8).join('; ')}${problems.length > 8 ? ' …' : ''}`, { problems });
  return { film: { id: typeof film.id === 'string' ? film.id.slice(0, 40) : null, bundle: typeof film.bundle === 'string' && /^[0-9a-f]{6,32}$/.test(film.bundle) ? film.bundle : null }, comments: out };
}
// a comment's import key: the film and the comment's own id (random per comment in the player), so a copy of the file
// with another or no bundle id is still the same comment; a comment without an id is keyed by its content
const hashKey = v => crypto.createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 20);
export const commentKey = (filmId, c) => (c.id ? hashKey(['id', filmId || '', c.id]) : hashKey(['text', filmId || '', c.t, c.name, c.text]));
const legacyKey = (bundle, c) => hashKey([bundle || '', c.id || '', c.t, c.name, c.text]);   // the first key format of this branch

// text → notes. deps: { metaDir, addNote: async (p, body) => note, now }. One import at a time per film (a double click,
// or the page and tl_share_import together, would otherwise both read the same ledger and import each comment twice).
const importing = new Map();
export function importComments(p, text, deps) {
  const prev = importing.get(p.id) || Promise.resolve();
  const run = prev.then(() => importOnce(p, text, deps));
  const tail = run.catch(() => { });
  importing.set(p.id, tail);
  tail.then(() => { if (importing.get(p.id) === tail) importing.delete(p.id); });
  return run;
}
async function importOnce(p, text, deps) {
  const { metaDir, addNote, now = () => new Date() } = deps;
  const shares = sharesOf(p, metaDir);
  // the film's length: the bundle's own (when this film made it), else the film's
  const pre = parseComments(text, { filmId: p.id });
  const share = pre.film.bundle ? shares.find(s => s.id === pre.film.bundle) : null;
  const dur = share?.duration || p.filmDur || (p.outputs || []).find(o => o.rel === p.latest)?.dur || null;
  const { film, comments } = parseComments(text, { filmId: p.id, duration: dur });
  const f = path.join(metaDir(p), IMPORTS_FILE), led = readJ(f, null);
  const keys = led && typeof led.keys === 'object' && led.keys ? led.keys : {};
  // the note points at the video the bundle carried when it is still a version of the film; otherwise at no file
  const file = share && (p.outputs || []).some(o => o.rel === share.video) ? share.video : null;
  const created = [], skipped = [];
  for (const c of comments) {
    const k = commentKey(p.id, c), seen = keys[k] || keys[legacyKey(film.bundle, c)];
    if (seen) { skipped.push({ key: k, note: seen.note }); continue; }
    const note = await addNote(p, { t: c.t, kind: 'general', file, text: `${EXTERNAL_LABEL(c.name)}: ${c.text}`,
      external: { by: 'reviewer', name: c.name, comment: c.id, bundle: film.bundle, at: c.at, importedAt: now().toISOString() } });
    keys[k] = { note: note.id, at: now().toISOString() };
    created.push(note);
    writeJ(f, { version: 1, keys });   // after every note: a crash halfway never imports a comment twice
  }
  if (!created.length) writeJ(f, { version: 1, keys });
  return { created: created.length, skipped: skipped.length, notes: created.map(n => n.id), bundle: film.bundle, total: comments.length };
}
