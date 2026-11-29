// Templates (docs/PROJECT-CONTRACT.md "Templates"): a film folder plus template.json, from which a new film is made with
// a form. Built-in starters ship in templates/gallery/ of the TakeLoop folder (read-only); the user's own live in
// <workspace>/templates/<name>/ (tl_template save_as writes there; one with the same name as a built-in wins).
//   template.json: { name, description, kind: "hyperframes"|"canvas", fields: [{ id, type, label, default, maxChars?, required? }],
//                    formats?: [{ id, w, h, label? }], brandSlot: true|false, preview: { t } }
// A new film gets the template's files, vars.json (every field's value) and .takeloop/project.json { title, brand,
// formats, template }. Its page reads window.__vars and window.__brand (server/filmdata.js).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { baseDir, config, defaultFilmsDir, saveConfig } from './config.js';
import { sessionInto } from './session-dir.js';
import { HUB_DIR, DATA_DIR, idOf, isInside, norm, sendFileRange } from './util.js';
import { FILM_DIR_RE, filmMetaDir } from './compat.js';
import { readMeta } from './legacy.js';
import { NAME_RE, VARS_FILE, readVars, dataHtml, brandForPage, readBrandJson, brandFile } from './filmdata.js';
import { parseFormats, formatProblems, formatHtml, pickFormat } from './formats.js';
import { injectHyperframes, readRootAttrs } from './hyperframes.js';
import { brandsDir, ensureBrands, getBrand } from './brands.js';
import { privateHost, isUncPath, resolvesPrivate } from './netcheck.js';
import { TEMPLATE_DIR, isBatchDir } from './batch-shape.js';
import dns from 'node:dns';

export const GALLERY_DIR = path.join(HUB_DIR, 'templates', 'gallery');
export const templatesDir = () => path.join(baseDir(), 'templates');
export const FIELD_TYPES = ['text', 'number', 'date', 'image', 'video', 'audio', 'color'];
export const KINDS = ['hyperframes', 'canvas'];
const FIELD_ID_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;
export const MEDIA_EXT = { image: /\.(png|jpe?g|webp|gif|svg|avif)$/i, video: /\.(mp4|webm|mov|m4v)$/i, audio: /\.(wav|mp3|m4a|ogg|aac|flac)$/i };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const err = (message, code = 400) => Object.assign(new Error(message), { code });
export const isUrl = v => typeof v === 'string' && /^https?:\/\/[^\s]+$/i.test(v);
// never copied into a new film or a saved template: TakeLoop's own per-film data, renders, caches, test output
export const SKIP = new RegExp(`^(?:node_modules|render|${FILM_DIR_RE}|out|snaps|qa|tmp|temp|profiles?|chunks.*|\\.hyperframes|\\.git|takeloop-project\\.json|template\\.json|thumb\\.jpg|batch\\.json|batch-example\\.csv|${VARS_FILE.replace('.', '\\.')})$`, 'i');

// ---------- template.json
export function validateTemplate(t) {
  const errors = [];
  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(t)) return ['template.json must be a JSON object'];
  if (typeof t.name !== 'string' || !t.name.trim()) errors.push('name: required (text)');
  if (t.description != null && typeof t.description !== 'string') errors.push('description: text');
  if (!KINDS.includes(t.kind)) errors.push(`kind: one of ${KINDS.join(', ')}`);
  if (!Array.isArray(t.fields)) errors.push('fields: a list of { id, type, label, default, maxChars? }');
  else {
    const seen = new Set();
    t.fields.forEach((f, i) => {
      const at = `fields[${i}]`;
      if (!isObj(f)) { errors.push(`${at}: an object`); return; }
      if (!FIELD_ID_RE.test(String(f.id || ''))) errors.push(`${at}.id "${f.id}": letters, digits and _, starting with a letter`);
      else if (seen.has(f.id)) errors.push(`${at}.id "${f.id}" is repeated`);
      seen.add(f.id);
      if (!FIELD_TYPES.includes(f.type)) errors.push(`${at}.type: one of ${FIELD_TYPES.join(', ')}`);
      if (f.label != null && typeof f.label !== 'string') errors.push(`${at}.label: text`);
      if (f.maxChars != null && (!Number.isInteger(f.maxChars) || f.maxChars < 1 || f.maxChars > 2000)) errors.push(`${at}.maxChars: a whole number 1-2000`);
      if (f.required != null && typeof f.required !== 'boolean') errors.push(`${at}.required: true or false`);
      if (f.default != null && FIELD_TYPES.includes(f.type)) { const e = fieldProblem(f, f.default, { allowAbsolute: false }); if (e) errors.push(`${at}.default: ${e}`); }
    });
  }
  if (t.formats != null) errors.push(...formatProblems(t.formats));
  if (t.brandSlot != null && typeof t.brandSlot !== 'boolean') errors.push('brandSlot: true or false');
  if (t.preview != null && (!isObj(t.preview) || typeof t.preview.t !== 'number' || t.preview.t < 0)) errors.push('preview: { "t": seconds }');
  return errors;
}
// what is wrong with one field value (null = fine). A media field may also be an http(s) URL (the page loads it).
export function fieldProblem(f, v, { allowAbsolute = true } = {}) {
  if (v == null || v === '') return null;   // empty: the page uses its own default
  switch (f.type) {
    case 'text': if (typeof v !== 'string') return 'text expected'; if (f.maxChars && [...v].length > f.maxChars) return `at most ${f.maxChars} characters (has ${[...v].length})`; return null;
    case 'number': return typeof v === 'number' && Number.isFinite(v) ? null : 'a number expected';
    case 'date': return typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) ? null : 'a date as YYYY-MM-DD';
    case 'color': return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? null : 'a colour as #rrggbb';
    default: {   // image / video / audio: a file inside the film (relative), or an absolute path that is copied in
      if (typeof v !== 'string') return 'a file path expected';
      if (isUrl(v)) {
        let u; try { u = new URL(v); } catch { return 'not a valid URL'; }
        // the film page (live preview, render browser) would load it from this computer or the local network
        if (privateHost(u.hostname) || u.username || u.password) return 'a link to this computer or the local network is refused (public https links only)';
        return MEDIA_EXT[f.type].test(u.pathname) ? null : `a ${f.type} file (${MEDIA_EXT[f.type].source.replace(/\\|\$|\/i/g, '')})`;
      }
      if (isUncPath(v)) return 'a network path (\\\\server\\share) is refused: copy the file to this computer';
      if (!MEDIA_EXT[f.type].test(v)) return `a ${f.type} file (${MEDIA_EXT[f.type].source.replace(/\\|\$|\/i/g, '')})`;
      if (path.isAbsolute(v)) return allowAbsolute ? null : 'a path relative to the film folder';
      if (v.split(/[\\/]/).includes('..')) return 'a path inside the film folder (no "..")';
      return null;
    }
  }
}

export function readTemplateDir(dir, source) {
  let t = null; try { t = JSON.parse(fs.readFileSync(path.join(dir, 'template.json'), 'utf8').replace(/^﻿/, '')); } catch (e) { return { id: path.basename(dir), source, dir, ok: false, errors: ['template.json: ' + e.message] }; }
  const errors = validateTemplate(t);
  const formats = parseFormats(t);
  let root = null; try { root = readRootAttrs(fs.readFileSync(path.join(dir, 'index.html'), 'utf8')); } catch { }
  return { id: path.basename(dir), source, dir, ok: !errors.length, errors, template: t, name: t.name, description: t.description || '', kind: t.kind,
    fields: Array.isArray(t.fields) ? t.fields : [], formats, brandSlot: t.brandSlot !== false, preview: { t: +t.preview?.t || 0 },
    size: root ? { w: root.width || 1920, h: root.height || 1080 } : null, dur: root?.duration || null };
}
function dirsIn(root) { try { return fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory() && NAME_RE.test(e.name) && fs.existsSync(path.join(root, e.name, 'template.json'))).map(e => path.join(root, e.name)); } catch { return []; } }
export function listTemplates() {
  const map = new Map();
  for (const d of dirsIn(GALLERY_DIR)) map.set(path.basename(d), readTemplateDir(d, 'built-in'));
  for (const d of dirsIn(templatesDir())) map.set(path.basename(d), readTemplateDir(d, 'workspace'));
  return { dir: templatesDir(), gallery: GALLERY_DIR, templates: [...map.values()].sort((a, b) => (a.source === b.source ? 0 : a.source === 'built-in' ? -1 : 1) || a.id.localeCompare(b.id)) };
}
export function getTemplate(id) {
  const n = String(id ?? '').trim().toLowerCase();
  if (!NAME_RE.test(n)) throw err(`Template names are folder names: lower-case letters, digits and "-" (got "${id}")`);
  const t = listTemplates().templates.find(x => x.id === n);
  if (!t) throw err(`No template "${id}" (templates: ${listTemplates().templates.map(x => x.id).join(', ') || 'none'})`, 404);
  return t;
}
export const defaultsOf = t => Object.fromEntries(t.fields.map(f => [f.id, f.default ?? '']));

// ---------- copying
// overwrite: replace files already there (regenerating a batch row film, server/batch.js); nothing is ever deleted
export function copyDir(a, b, skip = SKIP, { overwrite = false } = {}) {
  fs.mkdirSync(b, { recursive: true });
  for (const e of fs.readdirSync(a, { withFileTypes: true })) {
    if (skip.test(e.name) || e.isSymbolicLink() || /\.(tltmp|vhtmp)$/i.test(e.name)) continue;
    const s = path.join(a, e.name), d = path.join(b, e.name);
    if (e.isDirectory()) copyDir(s, d, skip, { overwrite });
    else if (overwrite && fs.existsSync(d) && sameBytes(s, d)) continue;   // unchanged: keep its time (the live watcher stays quiet)
    else fs.copyFileSync(s, d, overwrite ? 0 : fs.constants.COPYFILE_EXCL);
  }
}
export function isFileAt(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }
// the same content? Compared in chunks (a large video value is never read whole, twice, per rebuilt row); stops at the
// first difference
export function sameBytes(a, b, { chunk = 1 << 20 } = {}) {
  let fa = null, fb = null;
  try {
    const x = fs.statSync(a), y = fs.statSync(b);
    if (!x.isFile() || !y.isFile() || x.size !== y.size) return false;
    fa = fs.openSync(a, 'r'); fb = fs.openSync(b, 'r');
    const ba = Buffer.alloc(Math.max(1, Math.min(chunk, x.size))), bb = Buffer.alloc(ba.length);
    for (let pos = 0; pos < x.size;) {
      const want = Math.min(ba.length, x.size - pos);
      if (readFull(fa, ba, want, pos) !== want || readFull(fb, bb, want, pos) !== want || !ba.subarray(0, want).equals(bb.subarray(0, want))) return false;
      pos += want;
    }
    return true;
  } catch { return false; }
  finally { for (const fd of [fa, fb]) if (fd != null) try { fs.closeSync(fd); } catch { } }
}
// fs.readSync may return fewer bytes than asked: read until `want` bytes or the end
function readFull(fd, buf, want, pos) { let n = 0; while (n < want) { const k = fs.readSync(fd, buf, n, want - n, pos + n); if (!k) break; n += k; } return n; }
// a template's source as content (relative path + bytes of every file a film gets, plus template.json): the same files
// give the same hash on any PC and after a copy. Batches compare it to find rows made from an older template.
// The bytes are read again only when the list of files with their sizes and times changed (a batch page asks on every
// job event, and a template's media can be large); a file changed in the last 2 s is always read again (a same-size
// edit within the file system's time resolution).
const hashCache = new Map();   // folder → { key, hash }
export function templateSourceHash(dir, { now = Date.now() } = {}) {
  const files = [];
  const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.isSymbolicLink() || /\.(tltmp|vhtmp)$/i.test(e.name)) continue;
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) { if (!SKIP.test(e.name)) walk(path.join(d, e.name), r); }
    else if (!SKIP.test(e.name) || (!rel && e.name === 'template.json')) files.push({ r, st: fs.statSync(path.join(d, e.name)) });
  } };
  walk(dir, '');
  files.sort((a, b) => (a.r < b.r ? -1 : a.r > b.r ? 1 : 0));
  const key = files.map(f => `${f.r}:${f.st.size}:${f.st.mtimeMs}:${f.st.ctimeMs}`).join('\n'), ck = norm(dir), hit = hashCache.get(ck);
  const fresh = files.some(f => now - Math.max(f.st.mtimeMs, f.st.ctimeMs) < 2000);
  if (hit && hit.key === key && !fresh) return hit.hash;
  const h = crypto.createHash('sha1');
  for (const { r } of files) { h.update(r + '\0'); h.update(fs.readFileSync(path.join(dir, r))); h.update('\0'); }
  const hash = h.digest('hex').slice(0, 16);
  if (hashCache.size > 200) hashCache.clear();
  hashCache.set(ck, { key, hash });
  return hash;
}
export const slugify = s => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '') || 'film';
export function freeDir(parent, slug) { let d = path.join(parent, slug); for (let k = 2; fs.existsSync(d); k++) d = path.join(parent, `${slug}-${k}`); return d; }
// where new films go: the first enabled container root, else the default films folder (added as a root), like example.js
export function filmsTarget() {
  const r = (config().roots || []).find(x => x.enabled !== false && x.type === 'container' && !x.session && fs.existsSync(x.path));   // a session's videos/ folder is not the workspace
  return r ? r.path : defaultFilmsDir();
}

// the field values of a new film or an edit: defaults, then the given values; absolute media paths are copied into
// <film>/assets/. Throws with every problem.
export function resolveVars(t, given, filmDir, { copy = true, base = null } = {}) {
  const vars = { ...(base || defaultsOf(t)) }, problems = [];
  const known = new Map(t.fields.map(f => [f.id, f]));
  for (const [k, v] of Object.entries(given || {})) {
    const f = known.get(k);
    if (!f) { problems.push(`${k}: not a field of "${t.id}" (fields: ${[...known.keys()].join(', ')})`); continue; }
    let val = f.type === 'number' && typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : v;
    const e = fieldProblem(f, val);
    if (e) { problems.push(`${k}: ${e}`); continue; }
    if (copy && typeof val === 'string' && MEDIA_EXT[f.type] && path.isAbsolute(val)) {
      if (!fs.existsSync(val) || !fs.statSync(val).isFile()) { problems.push(`${k}: file not found: ${val}`); continue; }
      const dir = path.join(filmDir, 'assets'); fs.mkdirSync(dir, { recursive: true });
      const ext = path.extname(val), stem = slugify(path.basename(val, ext)) || f.id;
      let dest = path.join(dir, stem + ext.toLowerCase()); for (let n = 2; fs.existsSync(dest) && !sameBytes(val, dest); n++) dest = path.join(dir, `${stem}-${n}${ext.toLowerCase()}`);
      if (!fs.existsSync(dest)) fs.copyFileSync(val, dest, fs.constants.COPYFILE_EXCL);   // the same file again (a regenerated batch row): reused
      val = path.relative(filmDir, dest).replace(/\\/g, '/');
    }
    vars[k] = val;
  }
  if (problems.length) throw err('Field values refused: ' + problems.join('; '));
  return vars;
}

// a new film from a template: <films>/<slug> (never over a folder: -2, -3 …). Returns { path, id, title, … }.
// id: a template id, or a template read with readTemplateDir (a batch's own copy, server/batch.js). parent: the folder
// the film goes in (default: the films folder); root: the folder registered as a scan root when none covers it yet;
// meta: more keys for .takeloop/project.json (a batch row: { batch, batchRow }).
export function createFilm(id, { vars = {}, brand = undefined, formats = undefined, title = null, slug = null, parent: into = null, root = null, meta: extra = null } = {}) {
  const t = typeof id === 'object' && id ? id : getTemplate(id);
  if (!t.ok) throw err(`Template "${t.id}" has problems: ${t.errors.join('; ')}`);
  // check the inputs before anything is written
  let brandName = null;
  if (brand === undefined || brand === '') brandName = t.brandSlot ? (ensureBrands(), fs.existsSync(path.join(brandsDir(), 'demo', 'brand.json')) ? 'demo' : null) : null;
  else if (brand !== null) brandName = getBrand(brand).name;
  const fl = formats === undefined ? t.formats : formats;
  const fErr = fl ? formatProblems(fl) : []; if (fErr.length) throw err(fErr.join('; '));
  resolveVars(t, vars, null, { copy: false });   // values only: the media copy runs once the folder exists
  const filmTitle = String(title || vars.title || vars.event || vars.name || t.name).slice(0, 120);
  const parent = into || filmsTarget();
  fs.mkdirSync(parent, { recursive: true });
  const dest = freeDir(parent, slugify(slug || filmTitle));
  copyDir(t.dir, dest);
  let values;
  try { values = resolveVars(t, vars, dest); }
  catch (e) { fs.rmSync(dest, { recursive: true, force: true }); throw e; }   // our own fresh folder, nothing of the user's
  fs.writeFileSync(path.join(dest, VARS_FILE), JSON.stringify(values, null, 2) + '\n');
  const metaDir = filmMetaDir(dest); fs.mkdirSync(metaDir, { recursive: true });
  const meta = { title: filmTitle, status: 'in-progress', template: t.id, ...(extra || {}), ...(brandName ? { brand: brandName } : {}), ...(fl && fl.length ? { formats: parseFormats({ formats: fl }) } : {}), updated: new Date().toISOString() };
  fs.writeFileSync(path.join(metaDir, 'project.json'), JSON.stringify(meta, null, 2) + '\n');
  // the folder it went to is a root TakeLoop scans
  const roots = config().roots || [];
  const rootDir = root || parent;
  if (!roots.some(r => r.enabled !== false && isInside(dest, r.path))) saveConfig({ roots: [{ path: rootDir, type: 'container', enabled: true }, ...roots.filter(r => norm(r.path) !== norm(rootDir))] });
  return { ok: true, id: idOf(dest), path: dest, title: filmTitle, template: t.id, brand: brandName, formats: meta.formats || null, vars: values };
}

// a film made from a template, made again from it in place (a batch row after its template or values changed): the
// template's files are copied over the film's (unchanged ones untouched), vars.json is written; .takeloop (notes,
// versions), render/, videos and anything else in the folder stay. Nothing is deleted.
// title: the film's new title (a batch row whose values changed). Every value is checked, and every absolute media file
// must be there, before anything is written: a refused rebuild leaves the film as it was.
export function rebuildFilm(id, dir, { vars = {}, title = null } = {}) {
  const t = typeof id === 'object' && id ? id : getTemplate(id);
  if (!t.ok) throw err(`Template "${t.id}" has problems: ${t.errors.join('; ')}`);
  resolveVars(t, vars, null, { copy: false });
  const gone = Object.entries(vars || {}).filter(([k, v]) => { const f = t.fields.find(x => x.id === k); return f && MEDIA_EXT[f.type] && typeof v === 'string' && path.isAbsolute(v) && !isFileAt(v); });
  if (gone.length) throw err('Field values refused: ' + gone.map(([k, v]) => `${k}: file not found: ${v}`).join('; '));
  copyDir(t.dir, dir, SKIP, { overwrite: true });
  const values = resolveVars(t, vars, dir);
  const file = path.join(dir, VARS_FILE), tmp = file + '.tltmp';
  fs.writeFileSync(tmp, JSON.stringify(values, null, 2) + '\n'); fs.renameSync(tmp, file);
  const mf = path.join(filmMetaDir(dir), 'project.json'), meta = readMeta(mf, {});
  fs.mkdirSync(path.dirname(mf), { recursive: true });
  fs.writeFileSync(mf, JSON.stringify({ ...meta, ...(title ? { title: String(title).slice(0, 120) } : {}), updated: new Date().toISOString() }, null, 2) + '\n');
  return { ok: true, id: idOf(dir), path: dir, vars: values };
}

// a batch row film (server/batch.js): project.json names its batch and the folder it sits in is that batch. Its values
// live in batch.json; the batch's own template copy (<batch>/_template) gives its fields. null: not a batch row.
export function batchRowOf(filmPath, meta = null) {
  const m = meta || readMeta(path.join(filmMetaDir(filmPath), 'project.json'), {});
  if (!m.batch) return null;
  const dir = path.dirname(filmPath);
  if (path.basename(dir).toLowerCase() !== String(m.batch).toLowerCase() || !isBatchDir(dir)) return null;
  return { batch: path.basename(dir), row: m.batchRow || null, dir, templateDir: path.join(dir, TEMPLATE_DIR) };
}
// the field values of a film made from a template (the template's fields, the film's vars.json; a batch row: the fields
// of its batch's template copy)
export function filmFields(p) {
  const meta = readMeta(path.join(filmMetaDir(p.path), 'project.json'), {});
  const row = batchRowOf(p.path, meta);
  let t = null;
  try { t = row ? readTemplateDir(row.templateDir, 'batch') : meta.template ? getTemplate(meta.template) : null; } catch { }
  if (t && !t.ok && !t.fields?.length) t = null;
  const vars = readVars(p.path);
  const fields = t ? t.fields : Object.keys(vars).map(k => ({ id: k, type: typeof vars[k] === 'number' ? 'number' : 'text', label: k }));
  return { template: meta.template || null, templateFound: !!t, brand: meta.brand || null, fields, vars, ...(row ? { batch: row.batch, batchRow: row.row } : {}) };
}
export function saveFilmVars(p, given) {
  const f = filmFields(p);
  // a batch row's values are the batch's (batch.json): an edit here would render under the row's old output name and be
  // undone by the next re-render
  if (f.batch) throw err(`This film is row ${f.batchRow || '?'} of the batch "${f.batch}": change its values on the batch page (#/batches/${f.batch}) or with tl_batch({action:"set_rows", batch:"${f.batch}", rows:[{id:"${f.batchRow || 'r1'}", values:{...}}]}).`, 409);
  const t = { id: f.template || 'film', fields: f.fields };
  const vars = resolveVars(t, given, p.path, { base: { ...defaultsOf(t), ...f.vars } });
  const file = path.join(p.path, VARS_FILE), tmp = file + '.tltmp';
  fs.writeFileSync(tmp, JSON.stringify(vars, null, 2) + '\n'); fs.renameSync(tmp, file);
  return { ...f, vars };
}

// a film folder → <workspace>/templates/<name>: its code and inputs, never renders, TakeLoop's data, caches or videos
// outside assets/. template.json: the film's own template's fields when it was made from one, else one text field per
// vars.json key.
export function saveAsTemplate(p, name, { description = null, title = null } = {}) {
  const n = String(name ?? '').trim().toLowerCase();
  if (!NAME_RE.test(n)) throw err(`Template names are folder names: lower-case letters, digits and "-" (got "${name}")`);
  if (!p?.path || p.group || p.studio) throw err('Only a film folder can become a template');
  const dest = path.join(templatesDir(), n);
  if (fs.existsSync(dest)) throw err(`A template "${n}" already exists in ${templatesDir()}`, 409);
  const meta = readMeta(path.join(filmMetaDir(p.path), 'project.json'), {});
  const kind = p.filmType === 'hyperframes' ? 'hyperframes' : 'canvas';
  const loose = /\.(mp4|mov|webm|mkv|m4v)$/i;
  fs.mkdirSync(templatesDir(), { recursive: true });
  const walk = (a, b, top) => {
    fs.mkdirSync(b, { recursive: true });
    for (const e of fs.readdirSync(a, { withFileTypes: true })) {
      if (SKIP.test(e.name) || e.isSymbolicLink() || /\.(tltmp|vhtmp)$/i.test(e.name) || /\.vhorig\.wav$/i.test(e.name)) continue;
      const s = path.join(a, e.name), d = path.join(b, e.name);
      if (e.isDirectory()) walk(s, d, top && e.name.toLowerCase() === 'assets' ? false : top);
      else if (top && loose.test(e.name)) continue;   // renders and test videos; source media lives in assets/
      else fs.copyFileSync(s, d, fs.constants.COPYFILE_EXCL);
    }
  };
  walk(p.path, dest, true);
  let fields = [];
  try { if (meta.template) fields = getTemplate(meta.template).fields; } catch { }
  const vars = readVars(p.path);
  if (!fields.length) fields = Object.keys(vars).filter(k => /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(k)).map(k => ({ id: k, type: typeof vars[k] === 'number' ? 'number' : 'text', label: k.replace(/_/g, ' ') }));
  fields = fields.map(f => ({ ...f, default: vars[f.id] ?? f.default ?? '' }));
  const formats = parseFormats(meta);
  let dur = null; try { dur = readRootAttrs(fs.readFileSync(path.join(p.path, 'index.html'), 'utf8'))?.duration || null; } catch { }
  const tj = { name: title || meta.title || p.title || n, description: description || `Made from the film "${meta.title || p.title || p.name}".`, kind, fields, ...(formats.length ? { formats } : {}), brandSlot: !!meta.brand || fields.length > 0, preview: { t: +((dur || 6) / 3).toFixed(2) } };
  fs.writeFileSync(path.join(dest, 'template.json'), JSON.stringify(tj, null, 2) + '\n');
  return { ok: true, id: n, path: dest, template: tj };
}

// ---------- the template's page, played straight from its folder (gallery thumbnails): /tpl/<name>/<file>
// ?f=<format id> picks one of its formats, ?brand=<name> the brand (default: demo when it is in the workspace), ?v=<base64url
// JSON> field values over the defaults (a batch row's preview frame before its film exists; text-like values only)
export function previewVars(t, v) {
  const out = defaultsOf(t);
  if (!v) return out;
  let given = null; try { given = JSON.parse(Buffer.from(String(v), 'base64url').toString('utf8')); } catch { return out; }
  if (!given || typeof given !== 'object' || Array.isArray(given)) return out;
  for (const f of t.fields) {
    const x = given[f.id];
    if (x == null || x === '' || (typeof x !== 'string' && typeof x !== 'number')) continue;
    if (MEDIA_EXT[f.type] && !isUrl(x)) continue;   // a file on this PC is not served from the template's folder
    if (!fieldProblem(f, x)) out[f.id] = x;
  }
  return out;
}
function previewData(t, url) {
  const bq = url.searchParams.get('brand');
  let dir = null;
  if (t.brandSlot && bq !== '') { ensureBrands(); const n = NAME_RE.test(bq || '') ? bq : 'demo'; const d = path.join(brandsDir(), n); if (fs.existsSync(path.join(d, 'brand.json'))) dir = d; }
  const raw = readBrandJson(dir);
  return { brand: raw ? brandForPage(raw, `/tpl/${t.id}/__brand/`) : null, brandDir: raw ? dir : null, vars: previewVars(t, url.searchParams.get('v')) };
}
export function serveTemplate(req, res, url, id, rel) {
  const t = getTemplate(id);
  let name = rel || 'index.html'; try { name = decodeURIComponent(name); } catch { }
  const d = previewData(t, url);
  if (name.startsWith('__brand/')) { const bf = brandFile(d.brandDir, name.slice(8)); if (!bf) { res.writeHead(404); return res.end(); } return sendFileRange(req, res, bf, fs.statSync(bf), mime(bf), { 'Cache-Control': 'no-store' }); }
  const f = path.resolve(t.dir, name);
  if (!isInside(f, t.dir) || SKIP.test(path.basename(f)) && path.basename(f) !== 'index.html') { res.writeHead(403); return res.end(); }
  let st; try { st = fs.statSync(f); } catch { res.writeHead(404); return res.end(); }
  if (!st.isFile()) { res.writeHead(404); return res.end(); }
  if (/\.html?$/i.test(f)) {
    let html = fs.readFileSync(f, 'utf8');
    const isPage = req.headers?.['sec-fetch-dest'] !== 'empty' && norm(f) === norm(path.join(t.dir, 'index.html'));
    if (isPage) {
      let fmt = null; try { fmt = t.formats.length ? pickFormat(t.formats, url.searchParams.get('f') || null) : null; } catch { fmt = t.formats[0] || null; }
      if (t.kind === 'hyperframes') html = injectHyperframes(html);
      if (fmt) html = formatHtml(html, fmt, { hyperframes: t.kind === 'hyperframes' });
      html = dataHtml(html, d);
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(html);
  }
  sendFileRange(req, res, f, st, mime(f), { 'Cache-Control': 'no-store' });
}
const mime = f => ({ '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.webm': 'video/webm' })[path.extname(f).toLowerCase()] || 'application/octet-stream';

// a template's revision (its files' sizes and times): the thumbnail is shot again when it changed
function templateRevision(t, brandDir) {
  const parts = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) { if (!SKIP.test(e.name)) walk(f); } else { try { const s = fs.statSync(f); parts.push(f + ':' + s.size + ':' + Math.round(s.mtimeMs)); } catch { } } } };
  try { walk(t.dir); } catch { }
  if (brandDir) try { const s = fs.statSync(path.join(brandDir, 'brand.json')); parts.push('brand:' + brandDir + ':' + Math.round(s.mtimeMs)); } catch { }
  return crypto.createHash('sha1').update(parts.sort().join('\n')).digest('hex').slice(0, 16);
}

// a gallery thumbnail: one frame (preview.t) shot from /tpl/<name>/ by the note-picture browser (server/hfshot.js), kept in
// <data>/template-thumbs until the template (or its brand) changes. Canvas templates have none (the page shows a card).
const THUMB_DIR = path.join(DATA_DIR, 'template-thumbs');
const thumbJobs = new Map();
export async function templateThumb(id, url, shoot) {
  const t = getTemplate(id);
  if (t.kind !== 'hyperframes') throw err('Only HyperFrames templates have a live thumbnail', 404);
  let fmt = null; try { fmt = t.formats.length ? pickFormat(t.formats, url.searchParams.get('f') || null) : null; } catch { fmt = t.formats[0] || null; }
  const d = previewData(t, url), size = fmt ? { w: fmt.w, h: fmt.h } : t.size || { w: 1920, h: 1080 };
  const rev = templateRevision(t, d.brandDir), bn = d.brandDir ? path.basename(d.brandDir) : 'none';
  // a batch row's frame (?v=): its own folder, keyed by the values too, so the gallery's tidy-up below never removes it
  const vq = url.searchParams.get('v'), vh = vq ? crypto.createHash('sha1').update(JSON.stringify(d.vars)).digest('hex').slice(0, 12) : null;
  const file = vh ? path.join(THUMB_DIR, 'rows', `${t.id}-${fmt ? fmt.id : 'own'}-${bn}-${rev}-${vh}.jpg`) : path.join(THUMB_DIR, `${t.id}-${fmt ? fmt.id : 'own'}-${bn}-${rev}.jpg`);
  if (fs.existsSync(file)) return file;
  if (thumbJobs.has(file)) return thumbJobs.get(file);
  const q = new URLSearchParams(); if (fmt) q.set('f', fmt.id); if (url.searchParams.has('brand')) q.set('brand', url.searchParams.get('brand')); if (vq) q.set('v', vq);
  const info = { ok: true, type: 'hyperframes', url: `/tpl/${t.id}/index.html${q.toString() ? '?' + q : ''}`, w: size.w, h: size.h, revision: rev, dur: t.dur || 10, durFrom: t.dur ? 'composition' : 'default' };
  const job = (async () => {
    const [buf] = await shoot({ id: 'tpl-' + t.id, path: t.dir, title: t.name }, [{ t: t.preview.t || Math.min(1, (t.dur || 3) / 3) }], { quality: 80, info });
    if (!buf) throw err('The thumbnail could not be shot', 500);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!vh) for (const old of fs.readdirSync(THUMB_DIR)) if (old.startsWith(`${t.id}-${fmt ? fmt.id : 'own'}-${bn}-`)) try { fs.unlinkSync(path.join(THUMB_DIR, old)); } catch { }
    fs.writeFileSync(file, buf);
    if (vh) pruneRowThumbs(path.dirname(file), file);
    return file;
  })().finally(() => thumbJobs.delete(file));
  thumbJobs.set(file, job);
  return job;
}

// batch row frames are keyed by their values, so every edit makes a new one: keep the newest ROW_THUMBS_KEEP and none
// older than a week (keep: the frame just written)
export const ROW_THUMBS_KEEP = 200, ROW_THUMBS_DAYS = 7;
export function pruneRowThumbs(dir, keep = null, { now = Date.now(), max = ROW_THUMBS_KEEP } = {}) {
  let files = [];
  try { files = fs.readdirSync(dir).filter(n => /\.jpg$/i.test(n)).map(n => { const f = path.join(dir, n); try { return { f, t: fs.statSync(f).mtimeMs }; } catch { return null; } }).filter(Boolean); } catch { return 0; }
  files.sort((a, b) => b.t - a.t);
  let n = 0;
  files.forEach((x, i) => { if (keep && norm(x.f) === norm(keep)) return; if (i >= max || now - x.t > ROW_THUMBS_DAYS * 864e5) { try { fs.unlinkSync(x.f); n++; } catch { } } });
  return n;
}

// media links among given field values whose host name leads to this computer or the local network (fieldProblem
// judges only literal addresses; this looks the names up, each once). → [problem]. lookup: dns.promises.lookup or a
// stand-in (tests).
export async function privateLinkProblems(fields, given, { lookup = dns.promises.lookup } = {}) {
  const out = [], seen = new Map();
  for (const f of fields || []) {
    const v = given?.[f.id];
    if (!MEDIA_EXT[f.type] || !isUrl(v)) continue;
    let host; try { host = new URL(v).hostname; } catch { continue; }
    if (!seen.has(host)) seen.set(host, await resolvesPrivate(host, lookup));
    if (seen.get(host) === true) out.push(`${f.id}: a link to this computer or the local network is refused (the name ${host} leads there)`);
  }
  return out;
}
async function refusePrivateLinks(fields, given) {
  const p = await privateLinkProblems(fields, given);
  if (p.length) throw err('Field values refused: ' + p.join('; '));
}

// ---------- HTTP (hub.js registers these with one line). ctx: { project(id), rescan(), shoot(p, shots, opts) }
export function routes(route, readBody, ctx = {}) {
  const pub = t => { const { dir, template, ...rest } = t; return { ...rest, dir }; };
  route('GET', '/api/templates', () => { const l = listTemplates(); return { ...l, templates: l.templates.map(pub) }; });
  route('POST', '/api/templates/:name/create', async (req, url, { name }) => {
    const b = await readBody(req);
    await refusePrivateLinks(getTemplate(name).fields, b?.vars);
    const r = createFilm(name, { vars: b?.vars || {}, brand: b?.brand, formats: b?.formats, title: b?.title || null, slug: b?.slug || null, parent: sessionInto(b?.into, config().roots) });
    await ctx.rescan?.();
    return r;
  });
  route('POST', '/api/templates/save-as', async req => {
    const b = await readBody(req), p = ctx.project?.(b?.project);
    if (!p) throw err('Project not found', 404);
    return saveAsTemplate(p, b?.name, { description: b?.description || null, title: b?.title || null });
  });
  // films made from a template (project.json "template"), newest first: the Templates page lists them to edit their
  // fields. Batch row films are left out: their values are changed on the batch page (server/batch.js set_rows).
  route('GET', '/api/templates/films', () => (ctx.projects?.() || []).filter(p => p.path && !p.group && !p.studio).map(p => {
    const m = readMeta(path.join(filmMetaDir(p.path), 'project.json'), {});
    return m.template && !batchRowOf(p.path, m) ? { id: p.id, title: p.title || p.name, path: p.path, template: m.template, brand: m.brand || null, formats: parseFormats(m), updated: m.updated || null } : null;
  }).filter(Boolean).sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || ''))));
  route('GET', '/api/templates/:name', (req, url, { name }) => pub(getTemplate(name)));
  route('GET', '/api/templates/:name/thumb', async (req, url, { name }, res) => {
    ctx.setPort?.(req?.socket?.localPort);   // the shot opens this same hub, on the port the request came in on
    const f = await templateThumb(name, url, ctx.shoot);
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }); res.end(fs.readFileSync(f));
  });
  route('GET', '/tpl/:name/(?<rest>.*)', (req, url, { name, rest }, res) => serveTemplate(req, res, url, name, rest));
  route('GET', '/api/project/:id/vars', (req, url, { id }) => { const p = ctx.project?.(id); if (!p) throw err('Project not found', 404); return filmFields(p); });
  route('PUT', '/api/project/:id/vars', async (req, url, { id }) => {
    const p = ctx.project?.(id); if (!p) throw err('Project not found', 404);
    const given = (await readBody(req))?.vars || {}, f = filmFields(p);
    if (!f.batch) await refusePrivateLinks(f.fields, given);
    return saveFilmVars(p, given);
  });
}
