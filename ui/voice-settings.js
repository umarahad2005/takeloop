// Settings → Voice: which provider speaks voice-overs (server/voice), the default voice per language, the speech-to-text
// model for word timings, the ElevenLabs API key (sent once, never shown again: the hub only says whether one is saved)
// and what this computer has. Saved at once, like the other switches on the page.
import { h, api, toast } from './app.js';
import { icon } from './icons.js';

const PROVIDERS = [['auto', 'Automatic: edge-tts when installed, else a local voice'], ['edge-tts', 'edge-tts (online, unofficial Microsoft service)'], ['piper', 'Piper (local)'], ['kokoro', 'Kokoro (local)'], ['elevenlabs', 'ElevenLabs (your API key)']];
const MODELS = [['auto', 'Same as dictation'], ['base', 'base · fast'], ['small', 'small · recommended'], ['medium', 'medium · better for Urdu, slower'], ['large-v3', 'large-v3 · best, slowest']];
const LANGS = [['auto', 'From the voice / script'], ['ur', 'Urdu'], ['en', 'English'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['tr', 'Turkish'], ['de', 'German'], ['fr', 'French'], ['es', 'Spanish']];
const VOICE_LANGS = [['ur', 'Urdu'], ['en', 'English'], ['ar', 'Arabic']];

export function voiceSection(c) {
  const v = { provider: 'auto', voices: {}, alignModel: 'auto', language: 'auto', ...(c.voice || {}) };
  const opts = (list, cur) => (list.some(([x]) => x === cur) ? list : [...list, [cur, cur]]).map(([x, t]) => h('option', { value: x, selected: x === cur }, t));
  const save = async (patch, ok) => {
    try { const saved = await api('/api/config', { method: 'POST', body: { voice: patch } }); Object.assign(v, saved.voice || {}); toast(ok); refresh(false); }
    catch (err) { toast('Could not save: ' + err.message, true); }
  };
  const prov = h('select', { onchange: e => save({ provider: e.target.value }, 'Voice provider: ' + e.target.selectedOptions[0].textContent) }, opts(PROVIDERS, v.provider));
  const model = h('select', { onchange: e => save({ alignModel: e.target.value }, 'Word-timing model: ' + e.target.value) }, opts(MODELS, v.alignModel));
  const lang = h('select', { onchange: e => save({ language: e.target.value }, 'Voice-over language: ' + e.target.selectedOptions[0].textContent) }, opts(LANGS, v.language));
  // default voices: the provider's built-in list (no network call)
  const voiceRow = h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap', alignItems: 'center' } });
  async function drawVoices(providerId) {
    voiceRow.replaceChildren();
    for (const [code, label] of VOICE_LANGS) {
      let list = null; try { list = await api(`/api/voice/voices?lang=${code}${providerId ? '&provider=' + encodeURIComponent(providerId) : ''}`); } catch { }
      const cur = v.voices[code] || '';
      const sel = h('select', { 'aria-label': label + ' voice', onchange: e => save({ voices: { [code]: e.target.value } }, `${label} voice: ${e.target.value || 'the provider\'s default'}`) },
        h('option', { value: '', selected: !cur }, `${label}: default${list?.default ? ' (' + list.default + ')' : ''}`),
        ...(list?.voices || []).map(x => h('option', { value: x.id, selected: x.id === cur }, `${label}: ${x.label} · ${x.id}`)),
        ...(cur && !(list?.voices || []).some(x => x.id === cur) ? [h('option', { value: cur, selected: true }, `${label}: ${cur}`)] : []));
      voiceRow.append(sel);
    }
  }
  // the ElevenLabs key: a password field; after saving only "saved" shows
  const keyIn = h('input', { type: 'password', autocomplete: 'off', placeholder: 'ElevenLabs API key', style: { width: '260px' }, 'aria-label': 'ElevenLabs API key' });
  const keyState = h('span', { class: 'dim', style: { fontSize: '12px' } });
  const keySave = h('button', { class: 'ghost sm', onclick: async () => {
    const k = keyIn.value.trim(); if (!k) return toast('Paste the key first.', true);
    try { await api('/api/voice/key', { method: 'POST', body: { provider: 'elevenlabs', key: k } }); keyIn.value = ''; toast('ElevenLabs key saved on this computer'); refresh(true); } catch (e) { toast(e.message, true); }
  } }, 'Save key');
  const keyDel = h('button', { class: 'ghost sm', onclick: async () => { try { await api('/api/voice/key', { method: 'POST', body: { provider: 'elevenlabs', key: null } }); toast('ElevenLabs key removed'); refresh(true); } catch (e) { toast(e.message, true); } } }, 'Remove');
  const statusEl = h('div', {});
  const again = h('button', { class: 'ghost sm', onclick: () => refresh(true) }, icon('refresh', { cls: 'il' }), 'Check again');
  function drawStatus(st) {
    if (!st) return;
    keyState.textContent = st.keys?.elevenlabs?.set ? 'a key is saved (••••••••, never shown again)' : 'no key saved';
    keyDel.hidden = !st.keys?.elevenlabs?.set;
    statusEl.replaceChildren(...st.providers.map(p => h('div', {}, p.ok ? h('span', { class: 'green' }, icon('check', { cls: 'il' })) : h('span', { class: 'muted' }, '— '),
      `${p.label}${p.version ? ' ' + p.version : ''}: ${p.ok ? (p.online ? p.note : 'on this computer') : p.why}`, st.default === p.id ? h('b', {}, ' · used by default') : '')),
    h('div', { class: 'dim', style: { fontSize: '12px' } }, `Word timings and the mispronunciation check: ${st.wordTimings?.ok ? st.wordTimings.label + ' (on this computer)' : (st.wordTimings?.why || 'faster-whisper is needed (pip install faster-whisper)')}`));
  }
  async function refresh(force) {
    if (force) { again.disabled = true; statusEl.replaceChildren(h('span', { class: 'dim' }, 'checking…')); }
    try { const st = await api('/api/voice/status' + (force ? '?refresh=1' : '')); drawStatus(st); drawVoices(v.provider === 'auto' ? st.default : v.provider); } catch (e) { statusEl.replaceChildren(h('span', { class: 'red' }, e.message)); }
    finally { again.disabled = false; }
  }
  statusEl.replaceChildren(h('span', { class: 'dim' }, 'checking…'));
  setTimeout(() => refresh(false), 0);
  const row = (k, ...x) => [h('div', { class: 'k' }, k), h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap', alignItems: 'center' } }, ...x)];
  return [h('h2', {}, 'Voice'),
    h('p', { class: 'sub' }, 'Voice-overs from a script (the agent\'s tl_voice): a TTS voice reads it, faster-whisper on this computer times every word for the captions and hears the voice back to flag mispronounced words. edge-tts sends the script to Microsoft (an online, unofficial service); Piper and Kokoro stay on this computer.'),
    h('div', { class: 'panel kv' },
      row('Provider', prov), row('Default voices', voiceRow), row('Language', lang),
      row('Word timings', model, h('span', { class: 'dim', style: { fontSize: '12px' } }, 'the model also used to hear the voice back (Urdu: small or medium)')),
      row('ElevenLabs', keyIn, keySave, keyDel, keyState),
      row('Status', statusEl, again))];
}
