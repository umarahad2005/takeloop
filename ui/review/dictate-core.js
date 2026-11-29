// Note dictation, the parts without a page (ui/review/dictate.js draws the button and the recording strip):
// which engine answers, how a press is read (hold = push-to-talk, tap = start/stop), recorder format, text joining.
export const HOLD_MS = 350;          // a press at least this long is push-to-talk; a shorter one starts toggle mode
export const MAX_SEC = 120;          // the hub refuses longer recordings (server/dictate.js MAX_SEC)
export const KEY = 'd';              // V is the Note tool, Space is play / pause (held inside a note box, Space dictates too)
export const PARTIAL_MS = 700;       // how often the live text asks for the words heard so far (one request at a time)
export const INSTALL_HINT = 'pip install faster-whisper';

export const pressKind = heldMs => heldMs >= HOLD_MS ? 'hold' : 'tap';

// "the title is late" + "and too small" → "the title is late and too small"; a finished sentence keeps its full stop
export function appendText(existing, add) {
  const a = String(existing || ''), b = String(add || '').trim();
  if (!b) return a;
  if (!a.trim()) return b;
  return /\s$/.test(a) ? a + b : a + ' ' + b;
}

// the first recorder format this browser has (Chrome/Edge/Electron: webm/opus; Safari: mp4)
export const MIME_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
export function pickMime(isSupported) {
  for (const m of MIME_TYPES) { try { if (isSupported(m)) return m; } catch { } }
  return '';
}

// status: GET /api/dictate/status. env: { speech: the page has (webkit)SpeechRecognition, electron: the desktop window }
// → 'local' (this PC transcribes) · 'browser' (Chrome's Web Speech: audio goes to the browser vendor) · 'off' · 'none' · 'pending'
export function chooseEngine(status, { speech = false, electron = false } = {}) {
  if (!status) return 'pending';
  const set = status.settings?.engine || 'auto';
  if (set === 'off' || status.engine === 'off') return 'off';
  if (status.engine === 'local') return 'local';
  if (status.engine === 'pending') return 'pending';
  // Electron has a SpeechRecognition object that cannot reach a speech service: only when chosen explicitly
  if (status.engine === 'browser' && speech && (set === 'browser' || !electron)) return 'browser';
  return 'none';
}
// what to tell someone whose computer has no engine
export function noEngineText(status, { speech = false, electron = false } = {}) {
  const set = status?.settings?.engine || 'auto';
  const lines = [`Dictation turns speech into note text on this computer with faster-whisper. Install it once (Python 3.9+): ${status?.hint || INSTALL_HINT}, then reopen this page (Settings → Dictation → Check again).`];
  if (set === 'browser' && !speech) lines.push('Settings chose the browser engine, but this browser has no speech recognition (Chrome and Edge do).');
  else if (speech && electron) lines.push('The desktop window cannot use the browser engine; open TakeLoop in Chrome or Edge for that.');
  else if (speech && set === 'local') lines.push('Settings → Dictation can also use this browser\'s speech recognition (the audio then goes to the browser vendor\'s service).');
  return lines;
}

// Web Speech wants a BCP-47 tag; Whisper's codes are bare
const SPEECH_TAGS = { en: 'en-US', ur: 'ur-PK', tr: 'tr-TR', de: 'de-DE', fr: 'fr-FR', es: 'es-ES', ar: 'ar-SA', hi: 'hi-IN', pt: 'pt-BR', it: 'it-IT', nl: 'nl-NL', ja: 'ja-JP', zh: 'zh-CN', ru: 'ru-RU', ko: 'ko-KR' };
export function speechLang(language, fallback = 'en-US') {
  const l = String(language || 'auto').toLowerCase();
  return l === 'auto' ? fallback || 'en-US' : SPEECH_TAGS[l] || l;
}

// microphone level 0…1 from an analyser's byte time-domain samples (128 = silence), eased for the meter
export function levelOf(samples) {
  if (!samples?.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) { const v = (samples[i] - 128) / 128; sum += v * v; }
  return Math.min(1, Math.sqrt(sum / samples.length) * 3.2);
}
export const clock = sec => { const s = Math.max(0, Math.floor(sec)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
// the hub's error answer as one line
export const errorText = (body, status) => (body?.error || `Transcription failed (HTTP ${status})`) + (body?.hint ? ` · ${body.hint}` : '');

// Live text from rough passes that each read only the trailing window of the recording (server/dictate.js
// PARTIAL_WINDOW): the segments heard before the window's start stay as they were, the window's own replace the rest.
// A segment that crosses the window's start keeps its share of words before the cut (by time, so a word at the seam
// can be doubled or lost, never a whole segment) and from then on ends at the cut.
// segs: what the page has ([{start, end, text}], seconds of the recording); r: the hub's answer ({ text, windowFrom,
// segments }). An answer without segments (an older hub) is the whole text. → { segs, text }
export function mergeLive(segs, r) {
  if (!r || typeof r.text !== 'string') return { segs: segs || [], text: (segs || []).map(s => s.text).join(' ') };
  if (!Array.isArray(r.segments)) return { segs: [{ start: 0, end: Infinity, text: r.text.trim() }], text: r.text.trim() };
  const from = +r.windowFrom || 0, keep = [];
  const heard = r.segments.filter(s => s && String(s.text || '').trim());
  // a window pass that heard nothing (a pause, or whisper dropping a repeat) never erases what the window had
  if (from > 0 && !heard.length && (segs || []).some(s => s.end > from && String(s.text || '').trim())) { const old = segs || []; return { segs: old, text: old.map(s => s.text).join(' ').replace(/\s+/g, ' ').trim() }; }
  if (from > 0) for (const s of segs || []) {
    if (!(s.start < from) || !Number.isFinite(s.end)) continue;
    if (s.end <= from + 0.05) { keep.push(s); continue; }
    const words = String(s.text || '').split(/\s+/).filter(Boolean), n = Math.round(words.length * (from - s.start) / Math.max(0.01, s.end - s.start));
    if (n > 0) keep.push({ start: s.start, end: from, text: words.slice(0, n).join(' ') });
  }
  const next = [...keep, ...r.segments.filter(s => s && String(s.text || '').trim()).map(s => ({ start: +s.start, end: +s.end, text: String(s.text).trim() }))];
  return { segs: next, text: next.map(s => s.text).join(' ').replace(/\s+/g, ' ').trim() };
}
