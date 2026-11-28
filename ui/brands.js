// The Brands page (#/brands, #/brands/<name>): the brand kits in <workspace>/brands (server/brands.js). A list of brands
// (colour swatches, fonts, logo) and a form for the selected one's brand.json, checked by the hub as you type
// (POST /api/brands/validate) and saved with PUT /api/brands/<name> (refused while it has problems). "New brand" copies
// the demo brand; "Open folder" shows the brand folder (logo files are replaced there).
import { h, api, toast } from './app.js';
import { icon, ic } from './icons.js';

const CSS = `
.br-count { margin-left: 8px; font-size: 13px; font-weight: 600; color: var(--t3); vertical-align: middle; }
.brands-layout { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 18px; align-items: start; }
.br-list { display: flex; flex-direction: column; gap: 8px; }
.br-item { text-align: left; display: flex; flex-direction: column; gap: 8px; padding: 12px; border-radius: var(--r3); background: var(--s1); border: 1px solid var(--line); white-space: normal; }
.br-item.on { border-color: var(--accent); background: var(--s2); }
.br-item .br-top { display: flex; align-items: center; gap: 8px; }
.br-item .br-name { font-weight: 650; }
.br-sw { display: flex; gap: 4px; flex-wrap: wrap; }
.br-sw i { width: 18px; height: 18px; border-radius: 5px; box-shadow: inset 0 0 0 1px rgba(255,255,255,.15); display: inline-block; }
.br-logo { height: 28px; max-width: 100%; object-fit: contain; object-position: left; }
.br-logo-box { display: flex; gap: 10px; flex-wrap: wrap; }
.br-logo-box > div { padding: 12px 16px; border-radius: var(--r2); display: flex; align-items: center; min-height: 64px; }
.br-logo-box img { height: 40px; }
.br-form { display: flex; flex-direction: column; gap: 14px; }
.br-sec h3 { margin: 0 0 8px; font-size: 13px; color: var(--t2); text-transform: uppercase; letter-spacing: .06em; }
.br-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px 14px; }
.br-f { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; color: var(--t2); }
.br-f input[type=text], .br-f input:not([type]), .br-f input[type=number], .br-f select, .br-f textarea { width: 100%; box-sizing: border-box; color: var(--t1); }
.br-color { display: flex; gap: 6px; align-items: center; }
.br-color input[type=color] { width: 34px; height: 30px; padding: 0; border: 1px solid var(--line2); border-radius: 6px; background: none; }
.br-err { color: var(--chg); font-size: 12px; }
.br-errs { border-color: rgba(242,131,107,.45); }
.br-errs li { color: var(--chg); }
.br-warn li { color: var(--t3); }
.br-font-prev { padding: 14px 16px; border-radius: var(--r2); line-height: 1.25; }
.br-cap { display: inline-block; padding: 6px 14px; border-radius: 8px; }
.br-actions { display: flex; gap: 8px; align-items: center; position: sticky; bottom: 0; padding: 10px 0; background: var(--bg); }
@media (max-width: 900px) { .brands-layout { grid-template-columns: 1fr; } }
`;
function addCss() { if (!document.getElementById('brands-css')) document.head.append(h('style', { id: 'brands-css' }, CSS)); }

const fam = v => v && typeof v === 'object' ? v.family : (v || '');
const weights = v => v && typeof v === 'object' && Array.isArray(v.weights) ? v.weights.join(', ') : '';
// the Google Fonts stylesheet for a preview (names re-checked: they go into a URL)
function fontLink(families) {
  const ok = families.filter(f => f && /^[A-Za-z0-9][A-Za-z0-9 ]{0,62}$/.test(f));
  if (!ok.length) return null;
  return h('link', { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?' + [...new Set(ok)].map(f => 'family=' + f.replace(/ /g, '+') + ':wght@400;700').join('&') + '&display=swap' });
}
export function swatches(colors) { return h('div', { class: 'br-sw' }, Object.entries(colors || {}).slice(0, 8).map(([k, v]) => h('i', { title: `${k} ${v}`, style: { background: v } }))); }

export async function brandsPage(page, nameArg = null) {
  addCss();
  let data = null, sel = nameArg, draft = null, checkTimer = 0, alive = true;
  const count = h('span', { class: 'br-count' }), sub = h('p', { class: 'sub' }, 'Brand kits: colours, fonts, logo and rules your films use.');
  page.append(h('div', { class: 'page-head' },
    h('div', {}, h('h1', {}, 'Brands', count), sub), h('span', { class: 'spacer' }),
    h('button', { onclick: newBrand }, ic('plus', 'New brand'))));
  const list = h('div', { class: 'br-list', role: 'list' }), view = h('div', { class: 'br-view' });
  page.append(h('div', { class: 'brands-layout' }, list, view));

  async function load() {
    try { data = await api('/api/brands'); } catch (e) { list.replaceChildren(h('div', { class: 'empty' }, 'Could not read the brands: ' + e.message)); return; }
    if (!alive) return;
    count.textContent = String(data.brands.length);
    sub.replaceChildren('Brand kits in ', h('span', { class: 'mono' }, data.dir), '. A film uses one through its settings (tl_project brand) or a template.');
    if (!sel || !data.brands.some(b => b.name === sel)) sel = data.brands[0]?.name || null;
    drawList(); drawView();
  }
  function drawList() {
    list.replaceChildren(...data.brands.map(b => h('button', { class: 'br-item' + (b.name === sel ? ' on' : ''), role: 'listitem', onclick: () => { sel = b.name; history.replaceState(null, '', '#/brands/' + encodeURIComponent(b.name)); drawList(); drawView(); } },
      h('div', { class: 'br-top' }, h('span', { class: 'br-name' }, b.brand?.name || b.name), h('span', { class: 'dim mono' }, b.name), h('span', { class: 'spacer' }), b.ok ? null : h('span', { class: 'badge', title: b.errors.map(e => e.path + ': ' + e.message).join('\n') }, icon('warn'), 'problems')),
      b.darkLogoUrl ? h('img', { class: 'br-logo', src: b.darkLogoUrl, alt: (b.brand?.name || b.name) + ' logo' }) : null,
      swatches(b.brand?.colors),
      h('div', { class: 'dim', style: { fontSize: '12px' } }, [fam(b.brand?.fonts?.display), fam(b.brand?.fonts?.body)].filter(Boolean).join(' · ') || 'no fonts'))));
    if (!data.brands.length) list.append(h('div', { class: 'empty' }, 'No brands yet. "New brand" makes one from the demo brand.'));
  }

  // ---------- the form: every brand.json key TakeLoop knows; other keys are kept as they are
  function drawView() {
    const b = data.brands.find(x => x.name === sel);
    if (!b) { view.replaceChildren(h('div', { class: 'empty' }, 'Pick a brand.')); return; }
    draft = JSON.parse(JSON.stringify(b.brand || {}));
    const errBox = h('div'), saveBtn = h('button', { class: 'primary', onclick: save }, ic('check', 'Save brand.json'));
    const fieldErr = new Map();   // path → element showing its error
    const errFor = p => { const e = h('div', { class: 'br-err', hidden: true }); fieldErr.set(p, e); return e; };
    const set = (pathArr, v) => {
      let o = draft; for (let i = 0; i < pathArr.length - 1; i++) { if (!o[pathArr[i]] || typeof o[pathArr[i]] !== 'object') o[pathArr[i]] = {}; o = o[pathArr[i]]; }
      const k = pathArr[pathArr.length - 1];
      if (v === undefined || v === '') delete o[k]; else o[k] = v;
      changed();
    };
    const text = (label, pathArr, value, attrs = {}) => h('label', { class: 'br-f' }, label,
      h('input', { type: 'text', value: value ?? '', ...attrs, oninput: e => set(pathArr, e.target.value) }), errFor(pathArr.join('.')));
    const num = (label, pathArr, value, attrs = {}) => h('label', { class: 'br-f' }, label,
      h('input', { type: 'number', value: value ?? '', ...attrs, oninput: e => set(pathArr, e.target.value === '' ? undefined : +e.target.value) }), errFor(pathArr.join('.')));
    const color = (label, pathArr, value) => {
      const t = h('input', { type: 'text', value: value ?? '', placeholder: '#rrggbb', oninput: e => { set(pathArr, e.target.value.trim()); if (/^#[0-9a-f]{6}$/i.test(e.target.value.trim())) c.value = e.target.value.trim(); } });
      const c = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(value || '') ? value : '#000000', oninput: e => { t.value = e.target.value; set(pathArr, e.target.value); } });
      return h('label', { class: 'br-f' }, label, h('div', { class: 'br-color' }, c, t), errFor(pathArr.join('.')));
    };
    const list = (label, pathArr, value) => h('label', { class: 'br-f' }, label,
      h('input', { type: 'text', value: (value || []).join(', '), placeholder: 'comma separated', oninput: e => { const a = e.target.value.split(',').map(s => s.trim()).filter(Boolean); set(pathArr, a.length ? a : undefined); } }), errFor(pathArr.join('.')));
    const fontField = (label, key) => {
      const v = draft.fonts?.[key];
      const setFont = (family, ws) => { const w = ws.split(',').map(s => +s.trim()).filter(Boolean); set(['fonts', key], family ? (w.length ? { family, weights: w } : family) : undefined); drawFontPrev(); };
      const f = h('input', { type: 'text', value: fam(v), placeholder: 'Google Fonts family, e.g. Inter', oninput: () => setFont(f.value.trim(), w.value) });
      const w = h('input', { type: 'text', value: weights(v), placeholder: 'weights, e.g. 400, 700', oninput: () => setFont(f.value.trim(), w.value) });
      return h('label', { class: 'br-f' }, label, f, w, errFor('fonts.' + key), errFor('fonts.' + key + '.weights'));
    };
    // colours: the known ones first, then the brand's others, then "add"
    const colorsBox = h('div', { class: 'br-grid' });
    const drawColors = () => {
      const keys = [...new Set(['primary', 'secondary', 'accent', 'background', 'text', ...Object.keys(draft.colors || {})])];
      colorsBox.replaceChildren(...keys.map(k => color(k, ['colors', k], draft.colors?.[k])),
        h('div', { class: 'br-f' }, 'Add a colour', h('div', { class: 'br-color' }, h('input', { type: 'text', placeholder: 'name, e.g. surface', id: 'br-newc', onkeydown: e => { if (e.key === 'Enter') addColor(); } }), h('button', { onclick: addColor }, 'Add'))));
    };
    function addColor() { const i = document.getElementById('br-newc'); const k = i.value.trim(); if (!/^[a-zA-Z][a-zA-Z0-9]{0,31}$/.test(k)) return toast('Colour names: letters and digits', true); set(['colors', k], '#888888'); drawColors(); }
    drawColors();
    const fontPrev = h('div', { class: 'br-font-prev', style: { background: draft.colors?.background || '#111', color: draft.colors?.text || '#fff' } });
    function drawFontPrev() {
      const d = fam(draft.fonts?.display), bo = fam(draft.fonts?.body), cs = draft.captionStyle || {};
      fontPrev.replaceChildren(fontLink([d, bo, cs.font]) || '',
        h('div', { style: { fontFamily: `"${d}", sans-serif`, fontSize: '30px', fontWeight: 700 } }, draft.name || b.name),
        h('div', { style: { fontFamily: `"${bo}", sans-serif`, fontSize: '15px', opacity: .85, marginTop: '4px' } }, 'The quick brown fox jumps over the lazy dog. 0123456789'),
        h('div', { style: { marginTop: '12px' } }, h('span', { class: 'br-cap', style: { fontFamily: `"${cs.font || bo}", sans-serif`, color: cs.color || '#fff', background: cs.background || 'rgba(0,0,0,.6)', fontWeight: 600 } }, 'A caption with a ', h('span', { style: { color: cs.highlight || cs.color || '#fff' } }, 'highlighted'), ' word')));
      fontPrev.style.background = draft.colors?.background || '#111'; fontPrev.style.color = draft.colors?.text || '#fff';
    }
    drawFontPrev();
    const pron = h('textarea', { rows: 3, placeholder: 'one per line: word = how it is said', oninput: e => {
      const o = {}; for (const line of e.target.value.split('\n')) { const m = line.split('='); if (m.length >= 2 && m[0].trim()) o[m[0].trim()] = m.slice(1).join('=').trim(); }
      set(['pronounce'], Object.keys(o).length ? o : undefined);
    } }, Object.entries(draft.pronounce || {}).map(([k, v]) => `${k} = ${v}`).join('\n'));
    const cs = draft.captionStyle || {}, sm = draft.safeMargins || {};
    view.replaceChildren(h('div', { class: 'br-form' },
      h('div', { class: 'panel br-sec' }, h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginBottom: '8px' } },
        h('h2', { style: { margin: 0 } }, draft.name || b.name), h('span', { class: 'dim mono' }, b.folder), h('span', { class: 'spacer' }),
        h('button', { onclick: () => api(`/api/brands/${encodeURIComponent(b.name)}/open-folder`, { method: 'POST' }).catch(e => toast(e.message, true)) }, ic('folder', 'Open folder'))),
        h('div', { class: 'br-grid' }, text('Name', ['name'], draft.name), text('Description', ['description'], draft.description))),
      h('div', { class: 'panel br-sec' }, h('h3', {}, 'Colours'), colorsBox),
      h('div', { class: 'panel br-sec' }, h('h3', {}, 'Fonts (Google Fonts)'), h('div', { class: 'br-grid' }, fontField('Display (titles)', 'display'), fontField('Body', 'body')), h('div', { style: { marginTop: '10px' } }, fontPrev)),
      h('div', { class: 'panel br-sec' }, h('h3', {}, 'Logo'),
        h('div', { class: 'br-logo-box', style: { marginBottom: '10px' } },
          h('div', { style: { background: '#f4f5f7' } }, b.logoUrl ? h('img', { src: b.logoUrl, alt: 'logo on light' }) : h('span', { class: 'dim' }, 'no logo')),
          h('div', { style: { background: draft.colors?.background || '#111' } }, b.darkLogoUrl ? h('img', { src: b.darkLogoUrl, alt: 'logo on dark' }) : h('span', { class: 'dim' }, 'no logo'))),
        h('div', { class: 'br-grid' }, text('Logo file (on light backgrounds)', ['logo', 'file'], draft.logo?.file, { placeholder: 'logo.svg' }), text('Logo file on dark backgrounds (optional)', ['logo', 'darkFile'], draft.logo?.darkFile, { placeholder: 'logo-dark.svg' })),
        h('div', { class: 'dim', style: { fontSize: '12px', marginTop: '6px' } }, 'Put the files in the brand folder ("Open folder"); .svg, .png, .webp or .jpg.')),
      h('div', { class: 'panel br-sec' }, h('h3', {}, 'Captions'), h('div', { class: 'br-grid' },
        text('Font', ['captionStyle', 'font'], cs.font), num('Size (px at 1080 wide)', ['captionStyle', 'size'], cs.size, { min: 8, max: 400 }),
        color('Colour', ['captionStyle', 'color'], cs.color), color('Highlight', ['captionStyle', 'highlight'], cs.highlight),
        text('Background', ['captionStyle', 'background'], cs.background, { placeholder: '#000000 or rgba(0,0,0,0.6)' }),
        h('label', { class: 'br-f' }, 'Position', h('select', { onchange: e => set(['captionStyle', 'position'], e.target.value || undefined) }, ['', 'top', 'center', 'bottom'].map(p => h('option', { value: p, selected: (cs.position || '') === p }, p || '—'))), errFor('captionStyle.position')))),
      h('div', { class: 'panel br-sec' }, h('h3', {}, 'Safe margins (fraction of the frame)'), h('div', { class: 'br-grid' },
        ...['top', 'right', 'bottom', 'left'].map(k => num(k, ['safeMargins', k], sm[k], { step: 0.01, min: 0, max: 0.4 })))),
      h('div', { class: 'panel br-sec' }, h('h3', {}, 'Voice and sound'), h('div', { class: 'br-grid' },
        h('label', { class: 'br-f' }, 'Pronunciation', pron, errFor('pronounce')),
        h('label', { class: 'br-f' }, 'Music', h('label', { class: 'row', style: { gap: '6px', alignItems: 'center', color: 'var(--t1)' } }, h('input', { type: 'checkbox', checked: draft.music !== false, onchange: e => set(['music'], e.target.checked) }), 'music allowed (off = voice only)')),
        text('Sound preset', ['sound', 'preset'], draft.sound?.preset, { placeholder: 'e.g. calm' }))),
      h('div', { class: 'panel br-sec' }, h('h3', {}, 'Rules (checked by tl_check, heuristic)'), h('div', { class: 'br-grid' },
        list('Forbidden tags (never in asset names or alt text)', ['forbiddenTags'], draft.forbiddenTags),
        list('Must sit in a plate (data-plate / class "plate")', ['requiresPlate'], draft.requiresPlate))),
      errBox,
      h('div', { class: 'br-actions' }, saveBtn, h('button', { class: 'ghost', onclick: () => drawView() }, 'Undo changes'), h('span', { class: 'dim', id: 'br-state' }, ''))));
    function changed() { const st = document.getElementById('br-state'); if (st) st.textContent = 'not saved'; clearTimeout(checkTimer); checkTimer = setTimeout(check, 300); }
    async function check() {
      let v; try { v = await api('/api/brands/validate', { method: 'POST', body: draft }); } catch { return; }
      show(v);
    }
    function show(v) {
      for (const [, e] of fieldErr) { e.hidden = true; e.textContent = ''; }
      const loose = [];
      for (const e of v.errors || []) { const el = fieldErr.get(e.path); if (el) { el.hidden = false; el.textContent = e.message; } else loose.push(e); }
      errBox.replaceChildren(...(loose.length ? [h('ul', { class: 'panel br-errs' }, loose.map(e => h('li', {}, (e.path ? e.path + ': ' : '') + e.message)))] : []),
        ...((v.warnings || []).length ? [h('ul', { class: 'panel br-warn' }, v.warnings.map(w => h('li', {}, w.path + ': ' + w.message)))] : []));
      saveBtn.disabled = !v.ok;
    }
    async function save() {
      saveBtn.disabled = true;
      try { await api('/api/brands/' + encodeURIComponent(b.name), { method: 'PUT', body: draft }); toast('Brand saved: open previews of its films reload'); await load(); }
      catch (e) { toast(e.message, true); saveBtn.disabled = false; }
    }
    show({ ok: b.ok, errors: b.errors, warnings: b.warnings });
  }

  // "New brand": an inline form (no window.prompt: the desktop window has none)
  const newBox = h('div', { class: 'panel', hidden: true, style: { marginBottom: '14px' } });
  page.insertBefore(newBox, page.children[1]);
  function newBrand() {
    if (!newBox.hidden) { newBox.hidden = true; return; }
    const inp = h('input', { type: 'text', value: 'my-brand', 'aria-label': 'Folder name of the new brand', onkeydown: e => { if (e.key === 'Enter') create(inp.value); } });
    newBox.replaceChildren(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
      h('span', {}, 'Folder name (lower case, digits and "-"):'), inp, h('button', { class: 'primary', onclick: () => create(inp.value) }, 'Make brand'), h('button', { class: 'ghost', onclick: () => { newBox.hidden = true; } }, 'Cancel'),
      h('span', { class: 'dim' }, 'It starts as a copy of the demo brand.')));
    newBox.hidden = false; inp.focus(); inp.select();
  }
  async function create(name) {
    if (!name || !name.trim()) return;
    newBox.hidden = true;
    try { const r = await api('/api/brands', { method: 'POST', body: { name: name.trim().toLowerCase() } }); sel = r.name; history.replaceState(null, '', '#/brands/' + encodeURIComponent(r.name)); toast('Brand made: ' + r.folder); await load(); }
    catch (e) { toast(e.message, true); }
  }
  await load();
  return () => { alive = false; clearTimeout(checkTimer); };
}
