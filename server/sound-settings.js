// Sound settings (config.json "sound") and the sound presets. Pure: no imports, so config.js, autosfx.js, soundmix.js
// and the tests read the same table.
//
// A preset carries the levels the automatic sound design places its cues at and how the final mix treats them:
//   levels    peak level in dBFS of each kind of cue (the clip gain is set so the sound's own peak lands there)
//   music     peak level of a music bed placed with tl_sound place (kind music)
//   duck      how far speech pushes music and effects down: db, attack / release in milliseconds
//   loudness  the final mix's integrated loudness target (LUFS) and its true-peak ceiling (dBTP)
// "Punchy social" holds the values proven on short social films: whoosh -8..-10 (placed at -9), pops -12, riser -10,
// duck 5 dB under speech (30 / 300 ms), music -7 dB, final -14 LUFS.
export const PRESETS = Object.freeze({
  'punchy-social': Object.freeze({
    id: 'punchy-social', label: 'Punchy social',
    levels: Object.freeze({ whoosh: -9, pop: -12, riser: -10, hit: -9, impact: -11 }),
    music: -7, duck: Object.freeze({ db: 5, attack: 30, release: 300 }), loudness: Object.freeze({ lufs: -14, truePeak: -1.5 }),
  }),
  calm: Object.freeze({
    id: 'calm', label: 'Calm',
    levels: Object.freeze({ whoosh: -16, pop: -18, riser: -16, hit: -15, impact: -16 }),
    music: -12, duck: Object.freeze({ db: 8, attack: 60, release: 600 }), loudness: Object.freeze({ lufs: -16, truePeak: -1.5 }),
  }),
});
export const DEFAULT_PRESET = 'punchy-social';
export const SFX_KINDS = ['whoosh', 'pop', 'riser', 'hit', 'impact'];
// a preset by id or label ("Punchy social", "punchy-social", "punchy_social"); unknown → null
export function presetOf(name) {
  if (!name) return null;
  const k = String(name).trim().toLowerCase().replace(/[\s_]+/g, '-');
  return PRESETS[k] || Object.values(PRESETS).find(p => p.label.toLowerCase() === String(name).trim().toLowerCase()) || null;
}

export const SOUND_DEFAULTS = Object.freeze({ nonCommercial: false, preset: DEFAULT_PRESET });
// a folder the settings keep: an absolute path (C:\…, /…, \\server\…) of at most 400 characters
export const okSoundFolder = f => { const t = typeof f === 'string' ? f.trim() : ''; return !!t && t.length <= 400 && (/^[A-Za-z]:[\\/]/.test(t) || t.startsWith('/') || t.startsWith('\\\\')); };
// the stored shape: localFolders = absolute folder paths (at most 20, no duplicates), a known preset, a boolean switch
export function soundSettings(s) {
  const o = s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  const seen = new Set(), folders = [];
  for (const f of Array.isArray(o.localFolders) ? o.localFolders : []) {
    if (typeof f !== 'string') continue;
    const t = f.trim();
    if (!okSoundFolder(t)) continue;
    const k = t.replace(/[\\/]+$/, '').toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k); folders.push(t);
    if (folders.length >= 20) break;
  }
  return { localFolders: folders, nonCommercial: o.nonCommercial === true, preset: presetOf(o.preset)?.id || DEFAULT_PRESET };
}
