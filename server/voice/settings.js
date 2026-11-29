// Settings → Voice (config.json "voice"): the default provider, the default voice per language and the speech-to-text
// model used for word timings. No secrets here: the ElevenLabs key lives in its own file in the data folder
// (server/voice/index.js), because GET /api/config returns the whole config.
export const PROVIDER_IDS = ['edge-tts', 'piper', 'kokoro', 'elevenlabs'];
export const ALIGN_MODELS = ['auto', 'tiny', 'base', 'small', 'medium', 'large-v3', 'large-v3-turbo'];
export const DEFAULTS = Object.freeze({ provider: 'auto', voices: {}, alignModel: 'auto', language: 'auto' });
const VOICE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
export function voiceSettings(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const voices = {};
  if (r.voices && typeof r.voices === 'object' && !Array.isArray(r.voices)) for (const [k, v] of Object.entries(r.voices)) if (/^[a-z]{2,3}$/.test(k) && typeof v === 'string' && VOICE_RE.test(v.trim())) voices[k] = v.trim();
  const lang = String(r.language ?? '').trim().toLowerCase();
  return {
    provider: r.provider === 'auto' || PROVIDER_IDS.includes(r.provider) ? r.provider : DEFAULTS.provider,
    voices,
    alignModel: ALIGN_MODELS.includes(r.alignModel) ? r.alignModel : DEFAULTS.alignModel,
    language: lang === 'auto' || /^[a-z]{2,3}$/.test(lang) ? lang : DEFAULTS.language,
  };
}
