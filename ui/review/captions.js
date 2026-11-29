// The Captions row of the review timeline (server/captions.js): the caption lines the page draws, from the film's
// voice/captions.json (edited) or voice/words.json. Click a line = jump there (timeline.js); double-click = this small
// editor: the line's text and its start / end, saved to voice/captions.json (PUT /api/project/<id>/captions). The live
// preview reloads by itself (the hub watches the film's files) and the export pack's .srt uses the same lines.
import { h, api, toast } from '../app.js';

import { editedLines, lineProblem, r2 } from './captions-core.js';

// ctx: { id (film), timeline, host() → the element the editor floats in, time() → the playhead, seek(t) }
export function createCaptions(ctx) {
  let data = null, pop = null, alive = true;
  async function load() {
    try { data = await api(`/api/project/${ctx.id}/captions`); } catch { data = null; }
    if (!alive) return;
    ctx.timeline.setCaptions(data?.ok ? data.lines : null, data?.dir || 'ltr');
  }
  function close() { pop?.remove(); pop = null; }
  async function save(lines, msg) {
    try {
      data = await api(`/api/project/${ctx.id}/captions`, { method: 'PUT', body: lines === 'reset' ? { reset: true } : { lines } });
      ctx.timeline.setCaptions(data?.ok ? data.lines : null, data?.dir || 'ltr');
      toast(msg); close(); return true;
    } catch (e) { toast('Captions not saved: ' + e.message, true); return false; }
  }
  function open(i, at = null) {
    if (!data?.ok || !data.lines[i]) return;
    close();
    const l = data.lines[i], rtl = data.dir === 'rtl';
    const text = h('textarea', { rows: 2, dir: rtl ? 'rtl' : 'ltr', lang: data.lang || '', class: 'cap-text', style: { width: '100%', font: rtl ? '20px/2 "Noto Nastaliq Urdu", "Noto Naskh Arabic", Tahoma, serif' : '14px/1.4 "Segoe UI", sans-serif', resize: 'vertical' } }, l.text);
    text.value = l.text;
    const num = v => h('input', { type: 'number', step: '0.01', min: '0', value: String(v), style: { width: '90px' } });
    const start = num(l.start), end = num(l.end);
    const here = (inp) => h('button', { class: 'ghost sm', title: 'The playhead\'s time', onclick: () => { inp.value = String(r2(ctx.time())); } }, '⌖ playhead');
    const msg = h('div', { class: 'dim', style: { fontSize: '12px', minHeight: '16px' } });
    const ok = h('button', { class: 'primary sm', onclick: async () => {
      const s = +start.value, e = +end.value, why = lineProblem(text.value, s, e);
      if (why) { msg.textContent = why; msg.className = 'red'; return; }
      if (await save(editedLines(data.lines, i, { text: text.value, start: s, end: e }), `Caption ${i + 1} saved: the preview reloads with it`)) ctx.seek?.(s + 0.001);
    } }, 'Save');
    const del = h('button', { class: 'ghost sm', onclick: () => save(editedLines(data.lines, i, { remove: true }), `Caption ${i + 1} removed`) }, 'Remove');
    const reset = data.edited ? h('button', { class: 'ghost sm', title: 'Drop every edit: the lines are grouped from the word timings again', onclick: () => save('reset', 'Captions back to the word timings') }, 'Reset all') : null;
    pop = h('div', { class: 'cap-edit', role: 'dialog', 'aria-label': `Edit caption ${i + 1}`, style: { position: 'fixed', zIndex: 60, width: '380px', background: '#1d1f27', border: '1px solid #3a3d4a', borderRadius: '8px', padding: '10px', boxShadow: '0 8px 30px rgba(0,0,0,.5)', display: 'grid', gap: '8px' } },
      h('b', {}, `Caption ${i + 1} of ${data.lines.length}`), text,
      h('div', { class: 'row', style: { gap: '6px', alignItems: 'center', flexWrap: 'wrap' } }, 'Start', start, here(start)),
      h('div', { class: 'row', style: { gap: '6px', alignItems: 'center', flexWrap: 'wrap' } }, 'End', end, here(end)),
      msg,
      h('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end' } }, reset, del, h('button', { class: 'ghost sm', onclick: close }, 'Cancel'), ok));
    pop.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') close(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ok.click(); });
    document.body.append(pop);
    const x = Math.min(innerWidth - 400, Math.max(8, (at?.x ?? innerWidth / 2) - 190)), y = Math.max(8, (at?.y ?? innerHeight / 2) - pop.offsetHeight - 14);
    pop.style.left = x + 'px'; pop.style.top = y + 'px';
    text.focus(); text.select();
  }
  load();
  return { load, open, close, data: () => data, destroy() { alive = false; close(); } };
}
