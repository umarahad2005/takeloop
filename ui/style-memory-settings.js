// Settings → Style memory (Phase 10, C4): the lines TakeLoop learnt from the notes you closed (approved), with edit and
// delete, a Rebuild button for STYLE.md and the switch that turns the memory off. Only text you wrote in TakeLoop is kept,
// on this computer (<workspace>/style-memory.json); notes imported from reviewers never are. Lines are plain text.
import { h, api, toast } from './app.js';

export function styleMemorySection(c) {
  let on = c.styleMemory !== false;
  const box = h('div', { class: 'panel', style: { padding: '6px 10px' } });
  const style = h('pre', { class: 'mono', style: { whiteSpace: 'pre-wrap', maxHeight: '260px', overflow: 'auto', fontSize: '12px', margin: '6px 0 0' } });
  const toggle = h('input', { type: 'checkbox', checked: on, onchange: async e => {
    try { await api('/api/config', { method: 'POST', body: { styleMemory: e.target.checked } }); on = e.target.checked; toast(on ? 'Style memory on: closed notes are learnt' : 'Style memory off: nothing new is recorded'); }
    catch (er) { e.target.checked = on; toast('Could not save: ' + er.message, true); }
  } });
  async function draw() {
    let d; try { d = await api('/api/style-memory'); } catch (e) { box.replaceChildren(h('div', { class: 'empty' }, 'Could not read the style memory: ' + e.message)); return; }
    style.textContent = d.style?.text || 'No STYLE.md yet: it is written when you close (approve) a note.';
    if (!d.lines.length) { box.replaceChildren(h('div', { class: 'empty' }, 'No lines yet. Each note you approve adds its text and the agent\'s reply here.')); return; }
    box.replaceChildren(h('table', { class: 't' }, d.lines.slice(0, 300).map(l => {
      const txt = h('input', { type: 'text', value: l.text, 'aria-label': 'Note text', style: { width: '100%' }, onkeydown: e => { if (e.key === 'Enter') e.target.blur(); },
        onchange: async e => { try { await api(`/api/style-memory/line/${l.id}`, { method: 'POST', body: { text: e.target.value } }); toast('Line saved; STYLE.md rebuilt'); draw(); } catch (er) { toast(er.message, true); } } });
      return h('tr', {}, h('td', { style: { width: '55%' } }, txt, l.reply ? h('div', { class: 'dim', style: { fontSize: '12px' } }, 'Fix: ' + l.reply) : null),
        h('td', { class: 'muted' }, l.filmTitle || l.film), h('td', { class: 'muted' }, l.brand || '—'), h('td', { class: 'num dim' }, String(l.at || '').slice(0, 10)),
        h('td', { class: 'num' }, h('button', { class: 'ghost sm danger', title: 'Delete this line', onclick: async () => { try { await api(`/api/style-memory/line/${l.id}/delete`, { method: 'POST' }); toast('Line deleted; STYLE.md rebuilt'); draw(); } catch (er) { toast(er.message, true); } } }, 'Delete')));
    })));
  }
  draw();
  return [h('h2', {}, 'Style memory'),
    h('div', { class: 'sub' }, 'TakeLoop learns your taste from the notes you close: their text and the agent\'s fix are kept on this computer, repeated themes (text size, motion, colour, pacing, audio, captions…) are counted into STYLE.md, and agents read it before each film (tl_workspace). Notes imported from reviewers are never kept.'),
    h('label', { class: 'check-row' }, toggle, h('span', {}, h('b', {}, 'Learn from closed notes'))),
    box,
    h('div', { class: 'row', style: { marginTop: '6px', gap: '8px' } }, h('button', { class: 'ghost sm', onclick: async () => { try { const r = await api('/api/style-memory/rebuild', { method: 'POST' }); toast(`STYLE.md rebuilt from ${r.lines} line${r.lines === 1 ? '' : 's'}`); draw(); } catch (e) { toast(e.message, true); } } }, 'Rebuild STYLE.md')),
    h('details', {}, h('summary', {}, 'STYLE.md (what agents read)'), style)];
}
