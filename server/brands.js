// Brand kits (docs/PROJECT-CONTRACT.md "Brand kits"): <workspace>/brands/<name>/brand.json plus its logo files. A film
// names one in its project.json ("brand": "<name>"); its page gets window.__brand (server/filmdata.js). TakeLoop ships
// only a neutral demo brand (brands/demo in the TakeLoop folder), copied into the workspace the first time the brands
// folder is needed (never over an existing folder; a demo the user deleted is not brought back).
// Not to be confused with server/brand.js, which holds TakeLoop's own names.
import fs from 'node:fs';
import path from 'node:path';
import { baseDir } from './config.js';
import { HUB_DIR, sendFileRange } from './util.js';
import { NAME_RE, COLOR_RE, COLOR_KEY_RE, FONT_FAMILY_RE, validLogoFile, readBrandJson, brandFile } from './filmdata.js';

export const DEMO_DIR = path.join(HUB_DIR, 'brands', 'demo');
export const brandsDir = () => path.join(baseDir(), 'brands');
export const REQUIRED_COLORS = ['primary', 'background', 'text'];
export const CAPTION_POSITIONS = ['top', 'center', 'bottom'];
const KNOWN = new Set(['name', 'description', 'colors', 'fonts', 'logo', 'captionStyle', 'safeMargins', 'pronounce', 'music', 'sound', 'forbiddenTags', 'requiresPlate']);
const err = (message, code = 400) => Object.assign(new Error(message), { code });

// ---------- the validator: { ok, errors: [{path, message}], warnings: [{path, message}] }
// dir (optional): the brand folder, to check that the logo files exist
export function validateBrand(b, dir = null) {
  const errors = [], warnings = [];
  const E = (p, m) => errors.push({ path: p, message: m }), W = (p, m) => warnings.push({ path: p, message: m });
  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(b)) { E('', 'brand.json must be a JSON object'); return { ok: false, errors, warnings }; }
  if (typeof b.name !== 'string' || !b.name.trim()) E('name', 'required: the brand\'s display name (text)');
  else if (b.name.length > 60) E('name', 'at most 60 characters');
  if (b.description != null && typeof b.description !== 'string') E('description', 'must be text');
  // colors
  if (!isObj(b.colors)) E('colors', 'required: an object of colours, e.g. { "primary": "#3355ff", "background": "#0f1220", "text": "#ffffff" }');
  else {
    for (const k of REQUIRED_COLORS) if (!(k in b.colors)) E('colors.' + k, 'required colour is missing');
    for (const [k, v] of Object.entries(b.colors)) {
      if (!COLOR_KEY_RE.test(k)) E('colors.' + k, 'colour names: letters and digits, starting with a letter');
      else if (typeof v !== 'string' || !COLOR_RE.test(v.trim())) E('colors.' + k, `"${v}" is not a colour (#rgb, #rrggbb, #rrggbbaa, rgb(), rgba(), hsl() or hsla())`);
    }
  }
  // fonts: { display, body } — a Google Fonts family name, or { family, weights: [400, 700] }
  if (b.fonts != null) {
    if (!isObj(b.fonts)) E('fonts', 'must be an object: { "display": "Space Grotesk", "body": { "family": "Inter", "weights": [400, 600] } }');
    else for (const [k, v] of Object.entries(b.fonts)) {
      const fam = isObj(v) ? v.family : v;
      if (typeof fam !== 'string' || !FONT_FAMILY_RE.test(fam.trim())) E(`fonts.${k}`, 'a Google Fonts family name (letters, digits and spaces), e.g. "Inter"');
      if (isObj(v) && v.weights != null && (!Array.isArray(v.weights) || !v.weights.length || v.weights.some(w => !Number.isInteger(w) || w < 100 || w > 900 || w % 100))) E(`fonts.${k}.weights`, 'a list of weights 100-900 in steps of 100, e.g. [400, 700]');
    }
    if (isObj(b.fonts) && !b.fonts.display) W('fonts.display', 'no display font: templates use their own');
  } else W('fonts', 'no fonts: templates use their own');
  // logo
  if (b.logo != null) {
    if (!isObj(b.logo)) E('logo', 'must be an object: { "file": "logo.svg", "darkFile": "logo-dark.svg" }');
    else for (const k of ['file', 'darkFile']) {
      if (b.logo[k] == null) { if (k === 'file') E('logo.file', 'required when logo is given'); continue; }
      if (!validLogoFile(b.logo[k])) E('logo.' + k, 'a .svg, .png, .webp or .jpg file inside the brand folder (relative path, no "..")');
      else if (dir && !fs.existsSync(path.join(dir, b.logo[k]))) E('logo.' + k, `file not found in the brand folder: ${b.logo[k]}`);
    }
  } else W('logo', 'no logo');
  // captionStyle
  if (b.captionStyle != null) {
    const c = b.captionStyle;
    if (!isObj(c)) E('captionStyle', 'must be an object: { font, size, color, highlight, background, position, box, maxChars, wordsPerLine, highlightWord }');
    else {
      if (c.font != null && (typeof c.font !== 'string' || !FONT_FAMILY_RE.test(c.font.trim()))) E('captionStyle.font', 'a Google Fonts family name');
      if (c.size != null && (typeof c.size !== 'number' || c.size < 8 || c.size > 400)) E('captionStyle.size', 'a number of pixels (8-400) at 1080 px frame width');
      for (const k of ['color', 'highlight', 'background']) if (c[k] != null && (typeof c[k] !== 'string' || !COLOR_RE.test(c[k].trim()))) E('captionStyle.' + k, `"${c[k]}" is not a colour`);
      if (c.position != null && !CAPTION_POSITIONS.includes(c.position)) E('captionStyle.position', 'one of ' + CAPTION_POSITIONS.join(', '));
      // captions drawn by the page (server/captions.js, engine-hooks/captions.js)
      if (c.box != null && !['plate', 'line', 'none'].includes(c.box)) E('captionStyle.box', 'one of plate (one box behind the caption), line (a box per row), none');
      const range = (k, lo, hi, int, what) => { if (c[k] != null && (typeof c[k] !== 'number' || !Number.isFinite(c[k]) || c[k] < lo || c[k] > hi || (int && !Number.isInteger(c[k])))) E('captionStyle.' + k, what); };
      range('maxChars', 8, 120, true, 'characters per caption line, 8-120');
      range('wordsPerLine', 0, 30, true, 'words per caption line, 0-30 (0 = by characters only)');
      range('weight', 100, 900, true, 'a font weight 100-900');
      range('outline', 0, 20, false, 'an outline width in pixels at 1080 px, 0-20');
      range('lineHeight', 0.8, 4, false, 'a line height as a multiple of the size, 0.8-4');
      range('maxWidth', 0.3, 1, false, 'the widest a caption gets, as a fraction of the safe area (0.3-1)');
      if (c.highlightWord != null && typeof c.highlightWord !== 'boolean') E('captionStyle.highlightWord', 'true or false (colour the word being spoken)');
      if (c.fallback != null && (!Array.isArray(c.fallback) || c.fallback.some(f => typeof f !== 'string' || !FONT_FAMILY_RE.test(f.trim())))) E('captionStyle.fallback', 'a list of font family names tried after font, e.g. ["Noto Nastaliq Urdu"]');
    }
  }
  // safeMargins: fractions of the frame (0-0.4)
  if (b.safeMargins != null) {
    if (!isObj(b.safeMargins)) E('safeMargins', 'must be an object: { "top": 0.08, "right": 0.06, "bottom": 0.12, "left": 0.06 } (fractions of the frame)');
    else for (const [k, v] of Object.entries(b.safeMargins)) {
      if (!['top', 'right', 'bottom', 'left'].includes(k)) E('safeMargins.' + k, 'only top, right, bottom and left');
      else if (typeof v !== 'number' || v < 0 || v > 0.4) E('safeMargins.' + k, 'a fraction of the frame between 0 and 0.4');
    }
  }
  if (b.pronounce != null) {
    if (!isObj(b.pronounce)) E('pronounce', 'must be an object: { "word": "how it is said" }');
    else for (const [k, v] of Object.entries(b.pronounce)) if (typeof v !== 'string' || !v.trim() || !k.trim()) E('pronounce.' + k, 'each entry: a word and how it is said (text)');
  }
  if (b.music != null && typeof b.music !== 'boolean') E('music', 'true or false');
  if (b.sound != null) {
    if (!isObj(b.sound)) E('sound', 'must be an object: { "preset": "calm" }');
    else if (b.sound.preset != null && (typeof b.sound.preset !== 'string' || !/^[a-z0-9-]{1,32}$/.test(b.sound.preset))) E('sound.preset', 'a preset name: lower-case letters, digits and "-"');
  }
  for (const k of ['forbiddenTags', 'requiresPlate']) {
    if (b[k] == null) continue;
    if (!Array.isArray(b[k]) || b[k].some(t => typeof t !== 'string' || !t.trim() || t.length > 40)) E(k, 'a list of short tags (text, at most 40 characters each)');
  }
  for (const k of Object.keys(b)) if (!KNOWN.has(k)) W(k, 'not a brand.json key TakeLoop knows (kept as it is)');
  return { ok: !errors.length, errors, warnings };
}
export const problemsText = v => v.errors.map(e => (e.path ? e.path + ': ' : '') + e.message).join('; ');

// ---------- the workspace's brands folder
function copyDir(a, b) {
  fs.mkdirSync(b, { recursive: true });
  for (const e of fs.readdirSync(a, { withFileTypes: true })) {
    const s = path.join(a, e.name), d = path.join(b, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d, fs.constants.COPYFILE_EXCL);
  }
}
// the brands folder, with the demo brand copied in the first time (the folder did not exist yet)
export function ensureBrands(dir = brandsDir()) {
  if (fs.existsSync(dir)) return { dir, seeded: false };
  fs.mkdirSync(dir, { recursive: true });
  let seeded = false;
  if (fs.existsSync(path.join(DEMO_DIR, 'brand.json')) && !fs.existsSync(path.join(dir, 'demo'))) { copyDir(DEMO_DIR, path.join(dir, 'demo')); seeded = true; }
  return { dir, seeded };
}
export const checkName = name => { const n = String(name ?? '').trim().toLowerCase(); if (!NAME_RE.test(n)) throw err(`Brand names are folder names: lower-case letters, digits and "-" (got "${name}")`); return n; };

// one brand as the tools and the UI see it (absolute logo paths for the agent; the UI uses /api/brands/<name>/file/...)
export function brandInfo(name, dir = brandsDir()) {
  const n = checkName(name), folder = path.join(dir, n);
  if (!fs.existsSync(path.join(folder, 'brand.json'))) return null;
  let raw = null, parseError = null;
  try { raw = JSON.parse(fs.readFileSync(path.join(folder, 'brand.json'), 'utf8').replace(/^﻿/, '')); } catch (e) { parseError = e.message; }
  const v = parseError ? { ok: false, errors: [{ path: '', message: 'brand.json is not valid JSON: ' + parseError }], warnings: [] } : validateBrand(raw, folder);
  const logoPath = k => raw?.logo && validLogoFile(raw.logo[k]) ? path.join(folder, raw.logo[k]) : null;
  return { name: n, folder, brand: raw, ok: v.ok, errors: v.errors, warnings: v.warnings,
    logoPath: logoPath('file'), darkLogoPath: logoPath('darkFile') || logoPath('file'),
    mtime: (() => { try { return Math.round(fs.statSync(path.join(folder, 'brand.json')).mtimeMs); } catch { return 0; } })() };
}
export function listBrands() {
  const { dir } = ensureBrands();
  let es = []; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { }
  const brands = es.filter(e => e.isDirectory() && NAME_RE.test(e.name)).map(e => { try { return brandInfo(e.name, dir); } catch { return null; } }).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  return { dir, brands };
}
export function getBrand(name) { ensureBrands(); const b = brandInfo(name); if (!b) throw err(`No brand "${name}" in ${brandsDir()} (brands: ${listBrands().brands.map(x => x.name).join(', ') || 'none'})`, 404); return b; }

// save brand.json (refused with every problem when it does not validate)
export function saveBrand(name, brand) {
  const b = getBrand(name);
  const v = validateBrand(brand, b.folder);
  if (!v.ok) throw err('brand.json not saved: ' + problemsText(v));
  const file = path.join(b.folder, 'brand.json'), tmp = file + '.tltmp';
  fs.writeFileSync(tmp, JSON.stringify(brand, null, 2) + '\n'); fs.renameSync(tmp, file);
  return brandInfo(b.name);
}
// a new brand: a copy of an existing one (default: the demo shipped with TakeLoop), renamed; never over a folder
export function createBrand(name, { from = null, title = null } = {}) {
  const n = checkName(name), { dir } = ensureBrands(), dest = path.join(dir, n);
  if (fs.existsSync(dest)) throw err(`A brand folder "${n}" already exists`, 409);
  const src = from ? getBrand(from).folder : DEMO_DIR;
  if (!fs.existsSync(path.join(src, 'brand.json'))) throw err('The demo brand is missing from this install (brands/demo)', 404);
  copyDir(src, dest);
  const b = readBrandJson(dest) || {};
  b.name = title || n.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  fs.writeFileSync(path.join(dest, 'brand.json'), JSON.stringify(b, null, 2) + '\n');
  return brandInfo(n);
}

// ---------- HTTP (hub.js registers these with one line)
// ctx.onChanged(name): a brand changed (open live previews of films using it reload)
export function routes(route, readBody, ctx = {}) {
  const pub = b => ({ ...b, logoUrl: b.logoPath ? `/api/brands/${b.name}/file/${encodeURIComponent(path.basename(b.logoPath))}?v=${b.mtime}` : null,
    darkLogoUrl: b.darkLogoPath ? `/api/brands/${b.name}/file/${encodeURIComponent(path.basename(b.darkLogoPath))}?v=${b.mtime}` : null });
  route('GET', '/api/brands', () => { const l = listBrands(); return { dir: l.dir, brands: l.brands.map(pub) }; });
  route('POST', '/api/brands', async req => { const b = await readBody(req); const r = createBrand(b?.name, { from: b?.from || null, title: b?.title || null }); return pub(r); });
  route('POST', '/api/brands/validate', async req => validateBrand(await readBody(req)));
  route('GET', '/api/brands/:name', (req, url, { name }) => pub(getBrand(name)));
  route('PUT', '/api/brands/:name', async (req, url, { name }) => { const r = saveBrand(name, await readBody(req)); try { ctx.onChanged?.(r.name); } catch { } return pub(r); });
  route('POST', '/api/brands/:name/open-folder', async (req, url, { name }) => { const b = getBrand(name); await ctx.reveal?.(b.folder); return { ok: true, folder: b.folder }; });
  route('GET', '/api/brands/:name/file/(?<rest>.+)', (req, url, { name, rest }, res) => {
    const b = getBrand(name), f = brandFile(b.folder, rest);
    if (!f) throw err('not found', 404);
    const type = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }[path.extname(f).toLowerCase()] || 'application/octet-stream';
    sendFileRange(req, res, f, fs.statSync(f), type);
  });
}
