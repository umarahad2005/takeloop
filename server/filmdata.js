// A film's data from outside its code: the brand kit it names (window.__brand) and the template field values
// (window.__vars). docs/PROJECT-CONTRACT.md "Brand kits" and "Templates".
// Pure helpers plus small file reads (no hub state, no config): the HyperFrames render template imports this file from the
// TakeLoop folder, exactly like formats.js, so the live preview, note pictures, tl_check frames and the render all put
// the same data into the page.
//
//  - window.__brand: the brand.json of <brands>/<name>/ with logo.url / logo.darkUrl added (served under <logoBase>,
//    /live/<id>/__brand/ in the hub, /__brand/ in the render script's own server); colours also as CSS variables
//    (--brand-<colour>, --brand-font-display, --brand-font-body) and the brand's Google Fonts as a <link>.
//  - window.__vars: the film's vars.json (an object), also as window.__hfVariables, the top-level variable overrides
//    the HyperFrames runtime reads (window.__hyperframes.getVariables() merges them over data-composition-variables).
//  - window.__captions: the film's caption lines with word times and the caption style (server/captions.js), with the
//    caption runtime (engine-hooks/captions.js) inlined after it: the page draws the captions itself.
import fs from 'node:fs';
import path from 'node:path';
import { captionsForPage, runtimeSource } from './captions.js';
import { filmMetaDir } from './compat.js';

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;            // brand and template names: folder names, never paths
export const COLOR_KEY_RE = /^[a-zA-Z][a-zA-Z0-9]{0,31}$/;
export const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*(,\s*[\d.]+%?\s*)?\)|hsla?\(\s*[\d.]+(deg)?\s*,\s*[\d.]+%\s*,\s*[\d.]+%\s*(,\s*[\d.]+%?\s*)?\)|transparent)$/;
export const FONT_FAMILY_RE = /^[A-Za-z0-9][A-Za-z0-9 ]{0,62}$/;   // a Google Fonts family name ("Space Grotesk")
export const VARS_FILE = 'vars.json';
const LOGO_FILE_RE = /^[\w][\w .-]*(\/[\w][\w .-]*)*\.(svg|png|webp|jpe?g)$/i;
export const validLogoFile = f => typeof f === 'string' && LOGO_FILE_RE.test(f) && !f.split('/').includes('..');

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch { return null; } };

// the brand a film names in its project.json ("brand": "<name>"), null for none or a bad name
export function filmBrandName(meta) { const n = meta && typeof meta.brand === 'string' ? meta.brand.trim().toLowerCase() : ''; return NAME_RE.test(n) ? n : null; }

// Where a brand kit lives: <brandsDir>/<name>/brand.json. brandsDir: the hub's (<workspace>/brands), else
// TAKELOOP_BRANDS_DIR (the render queue sets it), else a "brands" folder next to or up to three folders above the film
// (<workspace>/films/<film> → <workspace>/brands). null when none has the brand.
export function findBrandDir(filmDir, name, brandsDir = null, env = process.env) {
  if (!NAME_RE.test(String(name || ''))) return null;
  const tries = [brandsDir, env.TAKELOOP_BRANDS_DIR].filter(Boolean).map(d => path.join(d, name));
  for (let d = path.resolve(filmDir || '.'), i = 0; i < 4; i++) { tries.push(path.join(d, 'brands', name)); const up = path.dirname(d); if (up === d) break; d = up; }
  return tries.find(d => fs.existsSync(path.join(d, 'brand.json'))) || null;
}
export const readBrandJson = dir => { const b = dir ? readJson(path.join(dir, 'brand.json')) : null; return b && typeof b === 'object' && !Array.isArray(b) ? b : null; };

// the film's field values: vars.json (an object), else {}
export function readVars(filmDir) { const v = readJson(path.join(filmDir, VARS_FILE)); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }

// the brand as the page sees it: logo URLs under logoBase (a URL path ending in /), file names kept as they are
export function brandForPage(brand, logoBase = '/__brand/') {
  if (!brand) return null;
  const out = JSON.parse(JSON.stringify(brand));
  if (out.logo && typeof out.logo === 'object') {
    const url = f => validLogoFile(f) ? logoBase + f.split('/').map(encodeURIComponent).join('/') : null;
    out.logo = { ...out.logo, url: url(out.logo.file), darkUrl: url(out.logo.darkFile) || url(out.logo.file) };
  }
  return out;
}

// The Google Fonts stylesheet for the brand's fonts (display, body, captionStyle.font): only names and weights that
// passed the checks reach the URL. null when the brand names no font.
export function fontsHref(brand) {
  const fams = new Map();
  const add = (family, weights) => {
    if (typeof family !== 'string' || !FONT_FAMILY_RE.test(family.trim())) return;
    const ws = (Array.isArray(weights) ? weights : [400, 700]).map(Number).filter(w => Number.isInteger(w) && w >= 100 && w <= 900 && w % 100 === 0);
    const set = fams.get(family.trim()) || new Set(); (ws.length ? ws : [400]).forEach(w => set.add(w)); fams.set(family.trim(), set);
  };
  const f = brand?.fonts || {};
  for (const k of Object.keys(f)) { const v = f[k]; if (v && typeof v === 'object') add(v.family, v.weights); else add(v, null); }
  if (brand?.captionStyle?.font) add(brand.captionStyle.font, [400, 700]);
  if (!fams.size) return null;
  return 'https://fonts.googleapis.com/css2?' + [...fams].map(([fam, ws]) => 'family=' + fam.replace(/ /g, '+') + ':wght@' + [...ws].sort((a, b) => a - b).join(';')).join('&') + '&display=block';
}
const fontOf = v => v && typeof v === 'object' ? v.family : v;

// :root CSS variables of the brand: --brand-<colour key> and the two font stacks (values re-checked here: they end up
// inside a <style>)
export function brandCss(brand) {
  if (!brand) return '';
  const decl = [];
  for (const [k, v] of Object.entries(brand.colors || {})) if (COLOR_KEY_RE.test(k) && typeof v === 'string' && COLOR_RE.test(v.trim())) decl.push(`--brand-${k.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}:${v.trim()}`);
  for (const k of ['display', 'body']) { const fam = fontOf(brand.fonts?.[k]); if (typeof fam === 'string' && FONT_FAMILY_RE.test(fam.trim())) decl.push(`--brand-font-${k}:"${fam.trim()}"`); }
  return decl.length ? `:root{${decl.join(';')}}` : '';
}

const js = v => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
// The page's HTML with the brand and the vars: an inline script at the very start of <head> (after a format tag when
// there is one, before every script of the page), and the brand's CSS variables and font link just before </head> (after
// the page's own styles, so they win over the page's defaults). brand: brandForPage's result or null; vars: an object
// or null (no vars.json and no template = nothing set); captions: captionsForPage's result or null (with captions the
// caption runtime follows the data, inline: engine-hooks/captions.js).
export function dataHtml(html, { brand = null, vars = null, captions = null } = {}) {
  html = String(html ?? '');
  if (!brand && !vars && !captions) return html;
  const parts = [];
  if (brand) parts.push(`window.__brand=${js(brand)};`);
  if (vars) parts.push(`window.__vars=${js(vars)};window.__hfVariables=window.__vars;`);
  if (captions) parts.push(`window.__captions=${js(captions)};`);
  const rt = captions ? runtimeSource().replace(/<\/(script)/gi, '<\\/$1') : '';
  const tag = `<script data-takeloop="data">${parts.join('')}</script>` + (rt ? `<script data-takeloop="captions">${rt}</script>` : '');
  const fm = html.match(/<script data-takeloop="format">[\s\S]*?<\/script>/), hm = html.match(/<head\b[^>]*>/i);
  if (fm) html = html.slice(0, fm.index + fm[0].length) + tag + html.slice(fm.index + fm[0].length);
  else if (hm) html = html.slice(0, hm.index + hm[0].length) + tag + html.slice(hm.index + hm[0].length);
  else { const m = html.match(/<html\b[^>]*>/i); html = m ? html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length) : tag + html; }
  if (brand) {
    const href = fontsHref(brand), css = brandCss(brand);
    const tail = (href ? `<link rel="stylesheet" href="${href.replace(/&/g, '&amp;')}" data-takeloop="brand-fonts">` : '') + (css ? `<style data-takeloop="brand">${css}</style>` : '');
    if (tail) { const hi = html.search(/<\/head\s*>/i); html = hi >= 0 ? html.slice(0, hi) + tail + html.slice(hi) : html.replace(tag, tag + tail); }
  }
  return html;
}

// Everything the page of a film gets: { brand, vars, captions, brandDir }. filmDir: the film folder; meta: its
// project.json; logoBase: where the brand's files are served. A film without a brand, vars.json or captions gets nulls.
export function filmData(filmDir, meta, { logoBase = '/__brand/', brandsDir = null, env = process.env } = {}) {
  const name = filmBrandName(meta);
  const brandDir = name ? findBrandDir(filmDir, name, brandsDir, env) : null;
  const raw = readBrandJson(brandDir);
  const hasVars = fs.existsSync(path.join(filmDir, VARS_FILE)) || !!meta?.template;
  let captions = null;
  try { captions = captionsForPage(filmDir, { meta: meta || {}, metaDir: filmMetaDir(filmDir), brand: raw }); } catch { }
  return { brand: raw ? brandForPage(raw, logoBase) : null, vars: hasVars ? readVars(filmDir) : null, captions, brandDir: raw ? brandDir : null };
}

// A request for <base>/__brand/<file>: the file inside the brand folder (logo, fonts the brand ships), else null.
export function brandFile(brandDir, rel) {
  if (!brandDir || typeof rel !== 'string') return null;
  let name = rel; try { name = decodeURIComponent(rel); } catch { }
  if (!name || name.split(/[\\/]/).some(s => s === '..' || s === '') || /^[a-zA-Z]:/.test(name) || name.startsWith('/')) return null;
  const root = path.resolve(brandDir), f = path.resolve(root, name);
  if (!f.startsWith(root + path.sep)) return null;
  if (!/\.(svg|png|webp|jpe?g|woff2?|ttf|otf)$/i.test(f)) return null;
  try { return fs.statSync(f).isFile() ? f : null; } catch { return null; }
}
