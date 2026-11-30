// Assets page (Phase 10, D4): the asset library in <workspace>/assets (pictures, clips, logos, fonts) with tags you can
// edit, a licence badge each and thumbnails; add files from disk (copied, never moved) or drop them on the page; free
// stock search (Openverse images; Pexels / Pixabay with your own key) with a Download button that keeps a picture once
// in the library with its licence record. Every asset can be dragged into an agent's chat (its path) or copied as a
// tl_asset use call. Titles, creators and tags from online sources are shown as plain text (never as HTML); previews
// of online results load from the source only when "Load previews" is on.
import { h, api, toast } from './app.js';
import { icon, ic } from './icons.js';

const CSS = `
.as-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0}
.as-bar input[type=search]{flex:1 1 240px;min-width:180px}
.as-src{display:flex;flex-wrap:wrap;gap:10px;font-size:12px;color:var(--dim,#999);margin-bottom:6px}
.as-src label{display:inline-flex;gap:4px;align-items:center}
.as-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px}
.as-card{border:1px solid var(--line,#333);border-radius:8px;overflow:hidden;display:flex;flex-direction:column;background:var(--panel,transparent)}
.as-card[draggable=true]{cursor:grab}
.as-thumb{height:120px;background:var(--chip,#222) center/contain no-repeat;display:flex;align-items:center;justify-content:center;color:var(--dim,#999)}
.as-body{padding:8px;display:flex;flex-direction:column;gap:4px;font-size:12px}
.as-body .t{font-weight:600;font-size:13px;overflow-wrap:anywhere}
.as-body .m{color:var(--dim,#999);overflow-wrap:anywhere}
.as-body input{width:100%;font-size:12px}
.as-lic{display:inline-block;font-size:11px;padding:0 6px;border-radius:4px;border:1px solid var(--line,#444)}
.as-lic.bad{border-color:var(--red,#c44);color:var(--red,#c44)}
.as-row{display:flex;gap:4px;flex-wrap:wrap}
.as-drop{border:2px dashed var(--line,#444);border-radius:8px;padding:10px;text-align:center;color:var(--dim,#999);font-size:12px;margin:8px 0}
.as-drop.on{border-color:var(--accent,#5b8def);color:inherit}
.as-notes{font-size:12px;color:var(--dim,#999);margin:4px 0}
.as-keys{display:flex;flex-wrap:wrap;gap:12px;align-items:center;font-size:12px}
.as-keys label{display:inline-flex;gap:6px;align-items:center}
`;
function addCss() { if (!document.getElementById('assets-css')) document.head.append(h('style', { id: 'assets-css' }, CSS)); }
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } } };
const KB = b => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round((b || 0) / 1024)) + ' KB');

export async function assetsPage(page) {
  addCss();
  let alive = true, info = null;
  const q = h('input', { type: 'search', placeholder: 'Search assets: logo, mountain lake, texture…', 'aria-label': 'Search assets', onkeydown: e => { if (e.key === 'Enter') search(); } });
  const kind = h('select', { 'aria-label': 'Kind' }, h('option', { value: '' }, 'Every kind'), ...['image', 'video', 'logo', 'font', 'other'].map(k => h('option', { value: k }, k)));
  const tagsIn = h('input', { type: 'text', placeholder: 'tags (comma)', 'aria-label': 'Only assets with these tags', style: { width: '150px' } });
  const lic = h('select', { 'aria-label': 'Licence of online results' }, h('option', { value: 'cc0' }, 'CC0 only'), h('option', { value: 'pd' }, 'CC0 + public domain'), h('option', { value: 'by' }, 'Also CC BY (credit needed)'), h('option', { value: 'any' }, 'Every licence allowed'));
  const previews = h('input', { type: 'checkbox', checked: !!store.get('takeloop-assets-previews'), onchange: e => store.set('takeloop-assets-previews', e.target.checked) });
  const srcBox = h('div', { class: 'as-src' });
  const sub = h('p', { class: 'sub' }, 'Pictures, clips, logos and fonts for your films, each with its tags and licence.');
  const grid = h('div', { class: 'as-grid' }), online = h('div', { class: 'as-grid' }), notes = h('div', { class: 'as-notes' });
  const libHead = h('h2', {}, 'Library'), onHead = h('h2', { hidden: true }, 'Free stock');
  // add from disk: a path (copied, never moved) or files dropped here
  const addPath = h('input', { type: 'text', placeholder: 'A file on this computer (absolute path)', 'aria-label': 'File to add', style: { flex: '1 1 300px' } });
  const addTags = h('input', { type: 'text', placeholder: 'tags (comma)', 'aria-label': 'Tags for the new asset', style: { width: '160px' } });
  const drop = h('div', { class: 'as-drop' }, 'Drop picture, clip or font files here to copy them into the library (up to 36 MB each; bigger files by their path).');
  const keysBox = h('div', { class: 'as-keys' });
  page.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Assets'), sub)),
    h('div', { class: 'as-bar' }, q, kind, tagsIn, lic, h('button', { onclick: () => search() }, ic('search', 'Search'))), srcBox,
    h('div', { class: 'as-src' }, h('label', { title: 'Online result previews load from the source\'s own servers: off keeps the page from contacting them' }, previews, 'Load previews of online results')),
    notes, libHead, grid, onHead, online,
    h('h2', {}, 'Add to the library'), h('div', { class: 'as-bar' }, addPath, addTags, h('button', { onclick: () => addFile() }, ic('plus', 'Add (copy)'))), drop,
    h('h2', {}, 'Stock keys'), h('p', { class: 'sub' }, 'Pexels and Pixabay need a free key of your own. It is kept only in TakeLoop\'s data folder on this computer and never shown again; only your search words are sent to them.'), keysBox);

  async function load() {
    try { info = await api('/api/assets?' + new URLSearchParams({ q: q.value.trim(), kind: kind.value, tags: tagsIn.value })); } catch (e) { notes.textContent = 'Could not read the asset library: ' + e.message; return; }
    if (!alive) return;
    sub.replaceChildren('The library is ', h('span', { class: 'mono' }, info.dir), '. A film that uses an asset copies it into its own assets/ folder; its licence goes into the film\'s CREDITS.md and tl_check checks the brand\'s rules. NC/ND licences show only with Settings → Sound → non-commercial project.');
    const checked = new Set([...srcBox.querySelectorAll('input:checked')].map(x => x.value));
    srcBox.replaceChildren(...info.sources.map(s => h('label', { title: s.note || '' }, h('input', { type: 'checkbox', value: s.id, checked: checked.size ? checked.has(s.id) : (s.id === 'library'), disabled: !s.ok }), `${s.label}${s.ok ? '' : ' — ' + (s.note || 'not available')}`)));
    libHead.textContent = `Library · ${info.total}`;
    grid.replaceChildren(...(info.items.length ? info.items.map(card) : [h('div', { class: 'empty' }, q.value || tagsIn.value || kind.value ? 'No asset matches.' : 'No assets yet: add a file below, drop one here, or search free stock.')]));
    drawKeys();
  }
  function card(a) {
    const thumb = h('div', { class: 'as-thumb' }, icon(a.kind === 'video' ? 'video' : a.kind === 'font' ? 'text' : a.kind === 'other' ? 'file' : 'image'));
    if (a.thumb) { const img = new Image();   // the server names no thumbnail for SVG, fonts and other files
      img.onload = () => { thumb.style.backgroundImage = `url(${img.src})`; thumb.replaceChildren(); }; img.src = a.thumb; }
    const tags = h('input', { type: 'text', value: (a.tags || []).join(', '), 'aria-label': `Tags of ${a.name}`, title: 'Tags (comma separated): Enter or leave the box to save',
      onkeydown: e => { if (e.key === 'Enter') e.target.blur(); }, onchange: async e => { try { const r = await api(`/api/assets/${a.id}/tags`, { method: 'POST', body: { tags: e.target.value } }); e.target.value = r.tags.join(', '); a.tags = r.tags; toast('Tags saved'); } catch (er) { toast('Could not save the tags: ' + er.message, true); } } });
    const copy = (text, what) => navigator.clipboard?.writeText(text).then(() => toast(`${what} copied`), () => toast('Could not copy', true));
    const el = h('div', { class: 'as-card', draggable: 'true', title: 'Drag into your agent\'s chat to give it the file\'s path', ondragstart: e => { e.dataTransfer.setData('text/plain', a.path); e.dataTransfer.effectAllowed = 'copy'; } },
      thumb, h('div', { class: 'as-body' }, h('div', { class: 't' }, a.name),
        h('div', { class: 'm' }, `${a.kind} · ${a.source} · ${KB(a.size)}${a.w ? ` · ${a.w}×${a.h}` : ''}${a.creator ? ' · by ' + a.creator : ''}`),
        h('div', {}, h('span', { class: 'as-lic' + (a.usable ? '' : ' bad'), title: a.usable ? (a.attribution ? 'Credit: ' + a.attribution : 'May be used in a film') : 'Not usable now: needs Settings → Sound → non-commercial project' }, a.licenceLabel), ' ', h('span', { class: 'm mono' }, a.id)),
        tags,
        h('div', { class: 'as-row' }, h('button', { class: 'ghost sm', onclick: () => copy(a.path, 'Path') }, 'Copy path'), h('button', { class: 'ghost sm', title: 'An instruction for your agent', onclick: () => copy(`tl_asset({action:"use", project:"<film>", id:"${a.id}"})`, 'tl_asset call') }, 'Copy use'),
          a.url ? h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer', class: 'ghost sm', title: 'The asset\'s page at its source' }, 'Source') : null)));
    return el;
  }
  function result(it) {
    const thumb = h('div', { class: 'as-thumb' }, icon('image'));
    if (previews.checked && it.thumbUrl) { const img = new Image(); img.referrerPolicy = 'no-referrer'; img.onload = () => { thumb.style.backgroundImage = `url(${img.src})`; thumb.replaceChildren(); }; img.src = it.thumbUrl; }
    const btn = h('button', { class: it.downloaded ? 'ghost sm' : 'sm', disabled: !!it.downloaded, onclick: e => download(it, e.currentTarget) }, it.downloaded ? 'In the library' : ic('down', 'Download'));
    return h('div', { class: 'as-card' }, thumb, h('div', { class: 'as-body' }, h('div', { class: 't' }, it.title),
      h('div', { class: 'm' }, `${it.source}${it.provider ? ' / ' + it.provider : ''}${it.w ? ` · ${it.w}×${it.h}` : ''}${it.creator ? ' · by ' + it.creator : ''}`),
      h('div', {}, h('span', { class: 'as-lic' }, it.licenceLabel || it.licence)), it.attribution ? h('div', { class: 'm' }, 'Credit: ' + it.attribution) : null,
      h('div', { class: 'as-row' }, btn, it.url ? h('a', { href: it.url, target: '_blank', rel: 'noopener noreferrer', class: 'ghost sm' }, 'Source') : null)));
  }
  async function search() {
    await load();
    const sources = [...srcBox.querySelectorAll('input:checked')].map(x => x.value).filter(s => s !== 'library');
    onHead.hidden = !sources.length; online.replaceChildren(); notes.textContent = '';
    if (!sources.length) return;
    if (!q.value.trim()) { notes.textContent = 'Type what to search for in the free stock sources.'; return; }
    online.replaceChildren(h('div', { class: 'dim' }, 'searching…'));
    try {
      const r = await api('/api/assets/search?' + new URLSearchParams({ q: q.value.trim(), license: lic.value, sources: sources.join(','), ...(kind.value ? { kind: kind.value } : {}), ...(tagsIn.value ? { tags: tagsIn.value } : {}) }));
      if (!alive) return;
      notes.textContent = (r.notes || []).join(' · ');
      const items = r.items.filter(x => !x.library);
      onHead.textContent = `Free stock · ${items.length}`;
      online.replaceChildren(...(items.length ? items.map(result) : [h('div', { class: 'empty' }, 'Nothing found.')]));
    } catch (e) { online.replaceChildren(h('div', { class: 'empty' }, 'Search failed: ' + e.message)); }
  }
  async function download(it, btn) {
    btn.disabled = true; btn.textContent = 'downloading…';
    try { const r = await api('/api/assets/fetch', { method: 'POST', body: { id: it.id } }); btn.textContent = 'In the library'; toast(`Kept in the library with its licence record (${r.asset.licenceLabel})`); load(); }
    catch (e) { btn.disabled = false; btn.textContent = 'Download'; toast('Download failed: ' + e.message, true); }
  }
  async function addFile() {
    const f = addPath.value.trim(); if (!f) return toast('Type or paste the file\'s path first.', true);
    try { const r = await api('/api/assets/add', { method: 'POST', body: { file: f, tags: addTags.value } }); toast(r.reused ? 'Already in the library: tags added' : r.restored ? 'Restored: the library had lost this file' : 'Copied into the library'); addPath.value = ''; load(); }
    catch (e) { toast('Could not add it: ' + e.message, true); }
  }
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('on'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('on'));
  drop.addEventListener('drop', async e => {
    e.preventDefault(); drop.classList.remove('on');
    for (const file of [...(e.dataTransfer?.files || [])].slice(0, 20)) {
      if (file.size > 36 * 1048576) { toast(`${file.name} is over 36 MB: add it by its path`, true); continue; }
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(file); });
      try { await api('/api/assets/upload', { method: 'POST', body: { name: file.name, data, tags: addTags.value } }); toast(`${file.name} copied into the library`); } catch (er) { toast(`${file.name}: ${er.message}`, true); }
    }
    load();
  });
  function drawKeys() {
    keysBox.replaceChildren(...['pexels', 'pixabay'].map(k => {
      const has = !!info?.keys?.[k];
      const inp = h('input', { type: 'password', autocomplete: 'off', placeholder: has ? '•••••••• (saved)' : 'your key', 'aria-label': `${k} key`, style: { width: '200px' } });
      return h('label', {}, k === 'pexels' ? 'Pexels' : 'Pixabay', inp,
        h('button', { class: 'ghost sm', onclick: async () => { if (!inp.value.trim()) return toast('Paste the key first.', true); try { await api('/api/assets/keys', { method: 'POST', body: { [k]: inp.value.trim() } }); inp.value = ''; toast('Key saved'); load(); } catch (e) { toast(e.message, true); } } }, 'Save'),
        has ? h('button', { class: 'ghost sm', onclick: async () => { await api('/api/assets/keys', { method: 'POST', body: { [k]: null } }); toast('Key removed'); load(); } }, 'Remove') : null);
    }));
  }
  load();
  q.focus();
  return () => { alive = false; };
}
