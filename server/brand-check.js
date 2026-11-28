// tl_check's brand rules (docs/PROJECT-CONTRACT.md "Brand kits"): for a film whose project.json names a brand kit.
// A HEURISTIC, read from the film's files without a browser:
//  - forbiddenTags: a tag found as a word in an asset file name (assets/, images/, media/, img/, footage/, the film's
//    top folder) or in alt / title / aria-label / data-tags text of the film's HTML → warn;
//  - requiresPlate: an <img>/<video> whose file name or alt text carries such a tag must sit inside an element with
//    data-plate or class "plate" (in the same file, by nesting) → warn when it does not.
// It does not see pictures the page adds from script, nor what a picture shows. A brand that is named but missing → warn.
import fs from 'node:fs';
import path from 'node:path';
import { filmBrandName, findBrandDir, readBrandJson, VARS_FILE } from './filmdata.js';

const ASSET_DIRS = ['assets', 'images', 'img', 'media', 'footage', 'photos', '.'];
const MEDIA = /\.(png|jpe?g|webp|gif|svg|avif|mp4|webm|mov|m4v)$/i;
const words = s => String(s || '').toLowerCase().replace(/\.[a-z0-9]+$/i, '').split(/[^a-z0-9]+/).filter(Boolean);
// a tag ("product-shot", "watermark") is found when all its words appear in a row
export function hasTag(text, tag) {
  const w = words(text), t = words(tag);
  if (!t.length) return false;
  for (let i = 0; i + t.length <= w.length; i++) if (t.every((x, k) => w[i + k] === x)) return true;
  return false;
}
function assetFiles(dir) {
  const out = [];
  for (const d of ASSET_DIRS) {
    const root = path.join(dir, d), stack = [[root, 0]];
    while (stack.length) {
      const [cur, depth] = stack.pop(); let es = []; try { es = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
      for (const e of es) {
        if (e.isSymbolicLink() || e.name.startsWith('.') || /^(node_modules|render|out|snaps|qa|tmp)$/i.test(e.name)) continue;
        const f = path.join(cur, e.name);
        if (e.isDirectory()) { if (d !== '.' && depth < 3) stack.push([f, depth + 1]); }
        else if (MEDIA.test(e.name)) out.push(path.relative(dir, f).replace(/\\/g, '/'));
      }
    }
  }
  return [...new Set(out)];
}
function htmlFiles(dir) {
  const out = [], stack = [[dir, 0]];
  while (stack.length) {
    const [cur, depth] = stack.pop(); let es = []; try { es = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of es) {
      if (e.isSymbolicLink() || e.name.startsWith('.') || /^(node_modules|render|out|snaps|qa|tmp)$/i.test(e.name)) continue;
      const f = path.join(cur, e.name);
      if (e.isDirectory()) { if (depth < 3) stack.push([f, depth + 1]); } else if (/\.html?$/i.test(e.name) && out.length < 60) out.push(f);
    }
  }
  return out;
}
const attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i').exec(tag); return m ? m[2] : ''; };
// <img>/<video> tags with the chain of elements around them (a small tag-stack parse, good enough for templates)
function mediaWithParents(html) {
  const out = [], stack = [], VOID = /^(img|br|hr|meta|link|input|source|area|base|col|embed|param|track|wbr)$/i;
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g; let m;
  while ((m = re.exec(html))) {
    if (!m[2]) continue;
    const name = m[2].toLowerCase(), tag = m[0];
    if (m[1]) { const i = stack.map(x => x.name).lastIndexOf(name); if (i >= 0) stack.length = i; continue; }
    if (name === 'img' || name === 'video') out.push({ tag, parents: stack.map(x => x.tag) });
    if (!VOID.test(name) && !/\/>$/.test(tag) && name !== 'script' && name !== 'style') stack.push({ name, tag });
    if (name === 'script' || name === 'style') { const end = html.indexOf('</' + name, re.lastIndex); if (end > 0) re.lastIndex = end; }
  }
  return out;
}
const isPlate = tag => /\sdata-plate(\s|=|>|\/)/i.test(tag) || /\bclass\s*=\s*(["'])[^"']*\bplate\b[^"']*\1/i.test(tag);

// A film with a brand or template fields whose own render script was copied before brand kits existed: the live preview
// shows window.__brand / window.__vars, its render would not. (A film without a render script renders with TakeLoop's
// template, which has them.)
export function renderScriptItem(p, meta) {
  if (!filmBrandName(meta) && !meta?.template && !fs.existsSync(path.join(p.path, VARS_FILE))) return null;
  const script = [meta?.render?.script, 'render.js', 'render.mjs'].filter(Boolean).map(f => path.resolve(p.path, f)).find(f => { try { return fs.statSync(f).isFile(); } catch { return false; } });
  if (!script) return null;
  let src = ''; try { src = fs.readFileSync(script, 'utf8'); } catch { return null; }
  if (src.includes('filmdata')) return null;
  return { id: 'brand-render', status: 'warn', detail: `${path.basename(script)} predates brand kits and templates: the live preview shows window.__brand / window.__vars, the render would not. Copy templates/hyperframes-film/render.js (HyperFrames) or templates/new-film/render.js (canvas) from the TakeLoop folder again.` };
}

// the check items for a film (none when it names no brand). p: { path }, meta: its project.json
export function brandCheckItems(p, meta, { brandsDir = null } = {}) {
  const name = filmBrandName(meta);
  if (!name) return [];
  const dir = findBrandDir(p.path, name, brandsDir), brand = readBrandJson(dir);
  if (!brand) return [{ id: 'brand', status: 'warn', detail: `the film names the brand "${name}", but no brands/${name}/brand.json was found: the page gets no window.__brand` }];
  const forbidden = (brand.forbiddenTags || []).filter(t => typeof t === 'string' && t.trim());
  const plate = (brand.requiresPlate || []).filter(t => typeof t === 'string' && t.trim());
  const items = [], found = [];
  if (forbidden.length) {
    for (const f of assetFiles(p.path)) for (const t of forbidden) if (hasTag(path.basename(f), t)) found.push(`"${t}" in the file name ${f}`);
    let vars = {}; try { vars = JSON.parse(fs.readFileSync(path.join(p.path, VARS_FILE), 'utf8')); } catch { }
    for (const [k, v] of Object.entries(vars || {})) if (typeof v === 'string' && MEDIA.test(v)) for (const t of forbidden) if (hasTag(path.basename(v), t)) found.push(`"${t}" in the field ${k} (${v})`);
  }
  const misplaced = [];
  for (const file of htmlFiles(p.path)) {
    let html = ''; try { html = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const rel = path.relative(p.path, file).replace(/\\/g, '/');
    if (forbidden.length) for (const m of html.matchAll(/<[a-zA-Z][^>]*\s(?:alt|title|aria-label|data-tags)\s*=\s*(["'])([\s\S]*?)\1[^>]*>/g)) for (const t of forbidden) if (hasTag(m[2], t)) found.push(`"${t}" in the text "${m[2].slice(0, 60)}" (${rel})`);
    if (plate.length) for (const { tag, parents } of mediaWithParents(html)) {
      const label = `${attr(tag, 'src')} ${attr(tag, 'alt')} ${attr(tag, 'data-tags')}`;
      const t = plate.find(x => hasTag(label, x));
      if (t && !isPlate(tag) && !parents.some(isPlate)) misplaced.push(`"${t}": ${(attr(tag, 'src') || attr(tag, 'alt') || tag.slice(0, 40))} (${rel})`);
    }
  }
  const uniq = a => [...new Set(a)];
  if (forbidden.length) items.push(found.length ? { id: 'brand-forbidden', status: 'warn', detail: `brand "${name}" forbids ${uniq(found).length} thing${uniq(found).length === 1 ? '' : 's'} found here (heuristic: file names and alt text): ${uniq(found).slice(0, 6).join('; ')}` }
    : { id: 'brand-forbidden', status: 'pass', detail: `no forbidden tag of brand "${name}" (${forbidden.join(', ')}) in asset file names or alt text (heuristic)` });
  if (plate.length) items.push(misplaced.length ? { id: 'brand-plate', status: 'warn', detail: `brand "${name}": ${uniq(misplaced).length} picture${uniq(misplaced).length === 1 ? '' : 's'} that must sit in a plate (an element with data-plate or class "plate") do not: ${uniq(misplaced).slice(0, 6).join('; ')} (heuristic)` }
    : { id: 'brand-plate', status: 'pass', detail: `every picture tagged ${plate.join(', ')} in the film's HTML sits in a plate (heuristic: pictures added from script are not seen)` });
  if (!items.length) items.push({ id: 'brand', status: 'pass', detail: `brand "${name}" found; it has no forbiddenTags / requiresPlate rules` });
  return items;
}
