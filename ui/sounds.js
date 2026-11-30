// Sounds page (Phase 9, D1): one search over the sound sources (Openverse online, the local sound folders from
// Settings → Sound, your sounds and downloads; Earshot is only detected and named, never searched), a licence filter
// (CC0 by default), a player for sounds on this computer and a Download button that keeps an online sound once in the
// workspace's sounds folder with its licence record. Titles and creators from online sources are shown as plain text (never as HTML).
import { h, api, toast } from './app.js';
import { icon, ic } from './icons.js';

const CSS = `
.snd-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0 12px}
.snd-bar input[type=search]{flex:1 1 260px;min-width:200px}
.snd-src{display:flex;flex-wrap:wrap;gap:10px;font-size:12px;color:var(--dim,#999)}
.snd-src label{display:inline-flex;gap:4px;align-items:center}
.snd-list{display:flex;flex-direction:column;gap:6px}
.snd-row{display:grid;grid-template-columns:34px 1fr auto;gap:10px;align-items:center;padding:8px 10px;border:1px solid var(--line,#333);border-radius:8px}
.snd-row .t{font-weight:600;overflow-wrap:anywhere}
.snd-row .m{font-size:12px;color:var(--dim,#999);overflow-wrap:anywhere}
.snd-tag{display:inline-block;font-size:11px;padding:0 6px;border-radius:9px;background:var(--chip,#2a2a2a);margin-right:4px}
.snd-lic{font-size:11px;padding:1px 6px;border-radius:4px;border:1px solid var(--line,#444)}
.snd-notes{font-size:12px;color:var(--dim,#999);margin:6px 0}
`;
function addCss() { if (!document.getElementById('sounds-css')) document.head.append(h('style', { id: 'sounds-css' }, CSS)); }
const dur = s => (s ? `${(+s).toFixed(1)} s` : '');

export async function soundsPage(page) {
  addCss();
  let alive = true, audio = null, info = null;
  const q = h('input', { type: 'search', placeholder: 'Search sounds: whoosh, pop, soft impact, upbeat music…', 'aria-label': 'Search sounds', onkeydown: e => { if (e.key === 'Enter') search(); } });
  const lic = h('select', { 'aria-label': 'Licence' }, h('option', { value: 'cc0' }, 'CC0 only'), h('option', { value: 'pd' }, 'CC0 + public domain'), h('option', { value: 'by' }, 'Also CC BY (credit needed)'), h('option', { value: 'any' }, 'Every licence allowed'));
  const kind = h('select', { 'aria-label': 'Kind' }, h('option', { value: '' }, 'Effects and music'), h('option', { value: 'sfx' }, 'Effects'), h('option', { value: 'music' }, 'Music'));
  const srcBox = h('div', { class: 'snd-src' });
  const list = h('div', { class: 'snd-list' }), notes = h('div', { class: 'snd-notes' }), sub = h('p', { class: 'sub' }, 'Free sounds for your films, with their licences kept.');
  page.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Sounds'), sub)),
    h('div', { class: 'snd-bar' }, q, lic, kind, h('button', { onclick: () => search() }, ic('search', 'Search'))), srcBox, notes, list);

  async function loadSources() {
    try { info = await api('/api/sound/sources'); } catch (e) { notes.textContent = 'Could not read the sound sources: ' + e.message; return; }
    if (!alive) return;
    sub.replaceChildren('Downloads go once to ', h('span', { class: 'mono' }, info.soundsDir), ' with a licence record; a film that uses one lists it in its CREDITS.md. ',
      info.settings.nonCommercial ? 'Non-commercial project: NC/ND licences are shown.' : 'NC/ND licences are hidden (Settings → Sound → non-commercial project).');
    // Earshot is detected only: no checkbox (a search never returns its sounds), just what was found and how to use it
    const earshot = s => h('span', { class: 'sub', title: s.note || '' }, s.ok ? 'Earshot: installed, not searched. Generate an effect with it and save the file in a local sound folder (Settings → Sound).' : 'Earshot: ' + (s.note || 'not installed'));
    srcBox.replaceChildren(...info.sources.map(s => s.id === 'earshot' ? earshot(s) : h('label', { title: s.note || '' }, h('input', { type: 'checkbox', value: s.id, checked: s.ok, disabled: !s.ok }), `${s.label}${s.online ? ' (online)' : ''}${s.ok ? '' : ' — ' + (s.note || 'not available')}`)));
  }
  function row(it) {
    const canPlay = it.source !== 'openverse' || it.downloaded;
    const play = h('button', { class: 'ghost sm', title: canPlay ? 'Listen' : 'Download it first to listen (nothing plays from the internet here)', disabled: !canPlay, onclick: () => listen(it) }, icon('play'));
    const tags = (it.tags || []).slice(0, 6).map(t => h('span', { class: 'snd-tag' }, t));
    const right = h('div', { class: 'row', style: { gap: '6px' } });
    if (it.source === 'openverse') right.append(h('button', { class: it.downloaded ? 'ghost sm' : 'sm', disabled: !!it.downloaded, onclick: e => download(it, e.currentTarget) }, it.downloaded ? 'Downloaded' : ic('down', 'Download')));
    if (it.url) right.append(h('a', { href: it.url, target: '_blank', rel: 'noopener noreferrer', class: 'ghost sm', title: 'The sound\'s page at its source' }, 'Source'));
    return h('div', { class: 'snd-row' }, play,
      h('div', {}, h('div', { class: 't' }, it.title), h('div', { class: 'm' }, `${it.source}${it.group ? ' · ' + it.group : ''}${it.folder ? ' · ' + it.folder : ''} · ${it.kind}${it.kindBy === 'words' ? ' (guessed)' : ''} ${dur(it.duration)}${it.creator ? ' · by ' + it.creator : ''} `, h('span', { class: 'snd-lic' }, it.licence)),
        it.attribution ? h('div', { class: 'm' }, 'Credit: ' + it.attribution) : null, tags.length ? h('div', {}, ...tags) : null),
      right);
  }
  async function search() {
    const query = q.value.trim(); if (!query) return toast('Type what to search for', true);
    const sources = [...srcBox.querySelectorAll('input:checked')].map(x => x.value);
    list.replaceChildren(h('div', { class: 'dim' }, 'searching…')); notes.textContent = '';
    try {
      const r = await api(`/api/sound/search?${new URLSearchParams({ q: query, license: lic.value, ...(kind.value ? { kind: kind.value } : {}), ...(sources.length ? { sources: sources.join(',') } : {}) })}`);
      if (!alive) return;
      notes.textContent = (r.notes || []).join(' · ');
      list.replaceChildren(...(r.items.length ? r.items.map(row) : [h('div', { class: 'empty' }, 'Nothing found.')]));
    } catch (e) { list.replaceChildren(h('div', { class: 'empty' }, 'Search failed: ' + e.message)); }
  }
  async function download(it, btn) {
    btn.disabled = true; btn.textContent = 'downloading…';
    try {
      let j = await api('/api/sound/job', { method: 'POST', body: { action: 'fetch', args: { id: it.id } } });
      while (['queued', 'running'].includes(j.state)) j = await api(`/api/sound/job/${j.id}?wait=3`);
      if (j.state !== 'done') throw new Error(j.error || j.state);
      it.downloaded = true; it.file = j.result.file; btn.textContent = 'Downloaded';
      toast(`Downloaded with its licence record (${j.result.record?.licence || 'licence'})`);
    } catch (e) { btn.disabled = false; btn.textContent = 'Download'; toast('Download failed: ' + e.message, true); }
  }
  function listen(it) {
    if (audio) { audio.pause(); audio = null; }
    const id = it.source === 'openverse' ? 'library:' + b64url(it.file || '') : it.id;
    audio = new Audio('/api/sound/play?id=' + encodeURIComponent(id));
    audio.play().catch(e => toast('Could not play: ' + e.message, true));
  }
  loadSources();
  q.focus();
  return () => { alive = false; if (audio) audio.pause(); };
}
// base64url of a UTF-8 path (the hub's library ids)
function b64url(s) { const b = new TextEncoder().encode(s); let bin = ''; for (const x of b) bin += String.fromCharCode(x); return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
