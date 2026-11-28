// "Export…" on Film details: the export pack dialog (server/export.js through POST/GET /api/project/:id/export).
// Pick platform presets, the version and the cover second; the pack is written to <outputs>/<date>/<film>/ one step
// at a time (it waits while a render runs). Loaded on click (app.js imports it dynamically), so a fault here never
// blanks the app.
import { h, api, toast } from './app.js';
import { ic } from './icons.js';
import { agentName } from './agent.js';

const vOf = name => { const m = /_v(\d+)\.[^.]+$/i.exec(name || ''); return m ? +m[1] : null; };

export async function openExportDialog(p) {
  const { presets, defaults } = await api('/api/export/presets?project=' + encodeURIComponent(p.id));
  const chosen = new Set(defaults);
  const versions = [...new Set((p.outputs || []).filter(o => ['final', 'web'].includes(o.role) && !o.format).map(o => vOf(o.name)).filter(v => v != null))].sort((a, b) => b - a);
  if (!(p.outputs || []).some(o => ['final', 'web'].includes(o.role))) { toast('This film has no rendered video yet: render it first, then export.', true); return; }
  let version = '', coverT = '';
  const close = () => bg.remove();
  const body = h('div', { class: 'xp-body', style: { minWidth: 'min(520px, 86vw)' } });
  const foot = h('div', { class: 'row' });
  const bg = h('div', { class: 'modal-bg' }, h('div', { class: 'modal' }, h('h1', {}, 'Export pack'), body, foot));

  const sizeOf = x => x.master ? 'the film\'s own size' : `${x.w}×${x.h}`;
  const rows = presets.map(x => h('label', { class: 'row', style: { gap: '8px', alignItems: 'flex-start', margin: '4px 0' } },
    h('input', { type: 'checkbox', checked: chosen.has(x.id), onchange: e => { e.target.checked ? chosen.add(x.id) : chosen.delete(x.id); go.disabled = !chosen.size; } }),
    h('div', {}, h('b', {}, x.label), h('div', { class: 'dim', style: { fontSize: '12.5px' } }, [sizeOf(x), x.fpsMax ? `up to ${x.fpsMax} fps` : null, x.maxSec ? `about ${x.maxSec} s at most` : null].filter(Boolean).join(' · ')))));
  const verSel = h('select', { onchange: e => { version = e.target.value; } }, h('option', { value: '' }, 'Newest'), versions.map(v => h('option', { value: String(v) }, 'v' + v)));
  const coverIn = h('input', { type: 'number', min: '0', step: '0.1', placeholder: 'a third of the way in', style: { width: '170px' }, oninput: e => { coverT = e.target.value; } });
  body.append(
    h('div', { class: 'rsec' }, 'Platforms'), ...rows,
    h('div', { class: 'rsec' }, 'Video and cover'),
    h('div', { class: 'row', style: { gap: '14px', flexWrap: 'wrap', alignItems: 'center' } },
      h('label', { class: 'row', style: { gap: '6px', alignItems: 'center' } }, h('span', { class: 'dim' }, 'Version'), verSel),
      h('label', { class: 'row', style: { gap: '6px', alignItems: 'center' } }, h('span', { class: 'dim' }, 'Cover at second'), coverIn)),
    h('p', { class: 'dim', style: { fontSize: '12.5px' } },
      `Written to the outputs folder (day folder, then the film's name; an existing folder is never overwritten): one MP4 per platform, cover.jpg, captions (.srt) from the film's words files, caption.md, CREDITS.md and export.json. A film whose shape does not match a platform is letterboxed, never cropped. caption.md is a template: ask ${agentName()} to fill in the post text, hashtags and alt text.`));
  const go = h('button', { class: 'primary' }, ic('upload', 'Export'));
  foot.append(h('span', { class: 'spacer' }), h('button', { onclick: close }, 'Cancel'), go);
  (document.fullscreenElement || document.body).append(bg);

  go.onclick = async () => {
    go.disabled = true;
    let st;
    try { st = await api(`/api/project/${p.id}/export`, { method: 'POST', body: { presets: [...chosen], version: version || null, cover: coverT !== '' ? { t: +coverT } : null } }); }
    catch (e) { toast('Could not start the export: ' + e.message, true); go.disabled = false; return; }
    const line = h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, ic('hourglass', 'Exporting…'));
    body.replaceChildren(line); foot.replaceChildren(h('span', { class: 'spacer' }), h('button', { onclick: close }, 'Close (it keeps going)'));
    while (st && ['queued', 'running'].includes(st.state) && bg.isConnected) {
      line.replaceChildren(...ic('hourglass', st.step ? `Exporting: ${st.step}` : 'Exporting…'));
      try { st = await api(`/api/project/${p.id}/export?wait=2`); } catch (e) { line.replaceChildren(...ic('warn', 'Lost contact with TakeLoop: ' + e.message)); return; }
    }
    if (!bg.isConnected) { if (st?.state === 'done') toast('Export pack written: ' + st.dir); return; }
    if (st.state === 'failed') { body.replaceChildren(h('p', { class: 'err' }, 'The export failed: ' + st.error)); return; }
    const m = st.manifest || {};
    body.replaceChildren(...[
      h('p', {}, h('b', {}, 'Written to '), h('span', { class: 'mono', style: { wordBreak: 'break-all' } }, st.dir)),
      h('ul', { style: { margin: '6px 0', paddingLeft: '18px' } }, (m.presets || []).map(x => h('li', {}, `${x.file} · ${x.w}×${x.h} · from ${x.from}${x.fit === 'letterbox' ? ' · letterboxed' : ''}`)),
        m.cover ? h('li', {}, `cover.jpg at ${m.cover.t} s`) : null,
        (m.captions || []).map(c => h('li', {}, `${c.file} · ${c.cues} lines`)),
        h('li', {}, 'caption.md (template), CREDITS.md, export.json')),
      st.warnings?.length ? h('div', { class: 'panel', style: { padding: '6px 10px' } }, st.warnings.map(w => h('div', { style: { fontSize: '12.5px' } }, ...ic('warn', w)))) : null].filter(Boolean));   // replaceChildren(null) would print "null"
    foot.replaceChildren(h('span', { class: 'spacer' }),
      h('button', { onclick: () => api(`/api/project/${p.id}/export/reveal`, { method: 'POST' }).catch(e => toast(e.message, true)) }, ic('folder', 'Show folder')),
      h('button', { class: 'primary', onclick: close }, 'Done'));
  };
}
