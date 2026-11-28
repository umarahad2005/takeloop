// Settings → Dictation: which engine turns spoken notes into text (server/dictate.js), the Whisper model, the language,
// translate-to-English, and what this computer has. Saved at once, like the other switches on the page.
import { h, api, toast } from './app.js';
import { icon } from './icons.js';

const ENGINES = [['auto', 'Automatic: this computer, else the browser'], ['local', 'This computer only'], ['browser', 'Browser speech recognition (Chrome / Edge)'], ['off', 'Off']];
const MODELS = [['tiny', 'tiny · fastest, least accurate'], ['base', 'base · fast'], ['small', 'small · recommended'], ['medium', 'medium · slower, more accurate'], ['large-v3', 'large-v3 · slowest, best'], ['large-v3-turbo', 'large-v3-turbo · near large, faster']];
const LANGS = [['auto', 'Detect automatically'], ['en', 'English'], ['ur', 'Urdu'], ['tr', 'Turkish'], ['de', 'German'], ['fr', 'French'], ['es', 'Spanish'], ['ar', 'Arabic'], ['hi', 'Hindi']];

export function dictationSection(c) {
  const d = { engine: 'auto', model: 'small', language: 'auto', translate: false, ...(c.dictation || {}) };
  const opts = (list, cur) => (list.some(([v]) => v === cur) ? list : [...list, [cur, cur]]).map(([v, t]) => h('option', { value: v, selected: v === cur }, t));
  const save = async (patch, ok) => {
    const was = { ...d }; Object.assign(d, patch);
    try { const saved = await api('/api/config', { method: 'POST', body: { dictation: patch } }); Object.assign(d, saved.dictation || {}); toast(ok); refresh(false); }
    catch (err) { Object.assign(d, was); toast('Could not save: ' + err.message, true); }
  };
  const engine = h('select', { onchange: e => save({ engine: e.target.value }, 'Dictation: ' + ENGINES.find(x => x[0] === e.target.value)[1]) }, opts(ENGINES, d.engine));
  const model = h('select', { onchange: e => save({ model: e.target.value }, `Dictation model: ${e.target.value} (loaded with the next note)`) }, opts(MODELS, d.model));
  const lang = h('select', { onchange: e => save({ language: e.target.value }, 'Dictation language: ' + e.target.selectedOptions[0].textContent) }, opts(LANGS, d.language));
  const other = h('input', { placeholder: 'other code, e.g. pt', maxlength: '3', style: { width: '130px' }, 'aria-label': 'Another language code',
    onchange: e => { const v = e.target.value.trim().toLowerCase(); if (!/^[a-z]{2,3}$/.test(v)) { toast('Enter a two- or three-letter language code (ISO 639-1), e.g. pt.', true); return; } if (![...lang.options].some(o => o.value === v)) lang.append(h('option', { value: v }, v)); lang.value = v; e.target.value = ''; save({ language: v }, 'Dictation language: ' + v); } });
  const tr = h('input', { type: 'checkbox', checked: !!d.translate, onchange: e => save({ translate: e.target.checked }, e.target.checked ? 'Dictated notes are translated to English' : 'Dictated notes stay in the spoken language') });
  const statusEl = h('div', {});
  const again = h('button', { class: 'ghost sm', onclick: () => refresh(true) }, icon('refresh', { cls: 'il' }), 'Check again');
  function drawStatus(st) {
    const L = st?.local || {};
    const browser = !!(window.SpeechRecognition || window.webkitSpeechRecognition) && !/Electron\//.test(navigator.userAgent);
    statusEl.replaceChildren(
      h('div', {}, L.ok ? h('span', { class: 'green' }, icon('check', { cls: 'il' })) : h('span', { class: 'muted' }, '— '),
        L.ok ? `${L.label}${L.pythonVersion ? ' · Python ' + L.pythonVersion : ''} · on this computer, nothing leaves it` : L.pending ? 'checking…' : (L.why || 'no speech-to-text engine found')),
      st?.worker?.running ? h('div', { class: 'dim', style: { fontSize: '12px' } }, `model ${st.worker.model || d.model} loaded (closes after 5 idle minutes)`) : '',   // replaceChildren would print null as text
      h('div', { class: 'dim', style: { fontSize: '12px' } }, browser ? 'This browser has its own speech recognition: it sends the audio to the browser vendor (Google / Microsoft). Used only when there is no engine on this computer, or when chosen above.' : 'This window has no usable browser speech recognition; dictation uses the engine on this computer.'));
  }
  async function refresh(force) {
    if (force) { again.disabled = true; statusEl.replaceChildren(h('span', { class: 'dim' }, 'checking…')); }
    try { drawStatus(await api('/api/dictate/status' + (force ? '?refresh=1' : ''))); } catch (e) { statusEl.replaceChildren(h('span', { class: 'red' }, e.message)); }
    finally { again.disabled = false; }
  }
  drawStatus(c.integrations?.dictation);
  if (c.integrations?.dictation?.local?.pending) refresh(false);
  const row = (k, ...v) => [h('div', { class: 'k' }, k), h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap', alignItems: 'center' } }, ...v)];
  return [h('h2', {}, 'Dictation'),
    h('p', { class: 'sub' }, 'On the review page, hold D (or the mic button by the note box) and talk: the note is pinned to the frame and your words land in the note box when you let go. A short tap starts and stops instead; Esc cancels.'),
    h('div', { class: 'panel kv' },
      row('Engine', engine), row('Model', model, h('span', { class: 'dim', style: { fontSize: '12px' } }, 'faster-whisper downloads a model once on first use (small ≈ 460 MB)')),
      row('Language', lang, other, h('span', { class: 'dim', style: { fontSize: '12px' } }, 'a fixed language is faster: detecting it adds a second or two to each note')), row('Translate', h('label', { class: 'check-row', style: { margin: 0 } }, tr, h('span', {}, 'Translate to English (write notes in English whatever language you speak)'))),
      row('Status', statusEl, again))];
}
