// Automatic sound design (D2): rules turn a film's moments into sound-effect cues, which land as clips on the timeline's
// sound row (tweaks.json audio.clips, marked "auto"), where the user nudges or deletes them like any other clip.
//   whoosh   on every scene cut (scene list from the live preview / project, or the HyperFrames composition's timeline)
//   pop      on keyword captions (Phase 8 captions; see keywordTimes for what a keyword is)
//   riser    into the call to action (it ends where the CTA starts)
//   hit      when a button appears (a scene or marker named button; else at the CTA itself)
//   impact   a soft one on the logo (a scene or marker named logo / end card / outro)
// Each kind is placed at the preset's level: the clip gain is set so the sound's own peak lands at that dBFS.
// Sounds are picked from the sounds on this computer (local sound folders, downloads, your sound folder, the ready-made
// effects) by their tags and names; a kind without any matching sound is reported, never faked.
// Pure functions here (tested with injected data); the hub glue is in sound-hub.js.
import { SFX_KINDS } from './sound-settings.js';

// words that name each kind (tags, file names, titles)
export const TAGS = {
  whoosh: ['whoosh', 'woosh', 'swoosh', 'swish', 'swoop', 'sweep', 'transition', 'pass', 'by'],
  pop: ['pop', 'blip', 'bubble', 'click', 'tick', 'plop', 'boop', 'ui'],
  riser: ['riser', 'rise', 'rising', 'uplifter', 'build', 'buildup', 'tension', 'power', 'swell', 'crescendo'],
  hit: ['hit', 'impact', 'punch', 'stinger', 'slam', 'boom', 'thud', 'kick', 'snap'],
  impact: ['impact', 'soft', 'thud', 'drop', 'boom', 'low', 'sub', 'hit', 'logo'],
};
// a sound's score for a kind: its first strong word counts most; 0 = does not fit
export function kindScore(kind, item) {
  const hay = `${item.title || ''} ${(item.tags || []).join(' ')} ${item.file ? item.file.split(/[\\/]/).slice(-2).join(' ') : ''}`.toLowerCase();
  const ws = hay.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const list = TAGS[kind] || [kind];
  let s = 0;
  list.forEach((t, i) => { if (ws.includes(t)) s += i === 0 ? 10 : Math.max(1, 6 - i); });
  if (kind === 'impact' && ws.includes('soft')) s += 4;
  if (kind === 'hit' && ws.includes('soft')) s -= 3;
  if (item.kind === 'music') s = 0;
  if (item.duration && item.duration > 12) s -= 5;   // a long file is no effect
  return Math.max(0, s);
}
// the best sound for each kind (stable: the same sounds every run) → { whoosh: item|null, … }
export function pickSounds(items, kinds = SFX_KINDS) {
  const out = {};
  for (const k of kinds) {
    let best = null, bs = 0;
    for (const it of items) { const s = kindScore(k, it); if (s > bs || (s === bs && s > 0 && best && String(it.title).length < String(best.title).length)) { bs = s; best = it; } }
    out[k] = bs >= 3 ? best : null;
  }
  return out;
}

const STOP = new Set('the a an and or but of to in on at for with by from is are was were be been this that these those it its as your you our we they he she his her them their my me i not no yes so if then than too very can will just do does did have has had get got all any each more most some such only own same into over under again out up down off about'.split(' '));
export const CTA_RE = /\b(cta|call[\s_-]?to[\s_-]?action|subscribe|follow|book|order|buy|shop|sign[\s_-]?up|signup|contact|link|download|join|register|call now|learn more|whatsapp)\b/i;
const CTA_WORDS = /^(subscribe|follow|book|order|buy|shop|join|register|download|call|whatsapp|signup)$/i;
const BUTTON_RE = /\b(button|btn)\b/i, LOGO_RE = /\b(logo|outro|end[\s_-]?card|endcard|brand|ending)\b/i;
const norm = w => String(w || '').toLowerCase().normalize('NFKC').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}%$€£₹]+$/gu, '');

// Keyword caption words → their start times. A keyword is (1) a word from the keyword list given (tl_sound autosfx
// keywords, project.json sound.keywords), else (2) by rule: a word with a digit (prices, numbers, percentages), a word in
// capitals (Latin, 2+ letters), a word ending in "!". Scripts without capitals (Urdu, Arabic…) get pops only from rules
// (1) and the digit rule, so pass a keyword list for them. At most one pop per caption line, 0.5 s apart.
export function keywordTimes(words, lines = [], { keywords = null } = {}) {
  const list = Array.isArray(keywords) && keywords.length ? new Set(keywords.map(norm).filter(Boolean)) : null;
  const ws = (words || []).filter(w => w && Number.isFinite(+w.start) && w.w);
  const out = [];
  const lineOf = t => lines.findIndex(l => t >= l.start - 0.01 && t < l.end + 0.01);
  const used = new Set();
  for (const w of ws) {
    const raw = String(w.w).trim(), n = norm(raw);
    if (!n) continue;
    const hit = list ? list.has(n) : (/\d/.test(raw) || (/^[A-Z][A-Z'’-]+[!?.,]*$/.test(raw) && n.length >= 2 && !STOP.has(n)) || /!$/.test(raw));
    if (!hit) continue;
    const li = lines.length ? lineOf(+w.start) : -1;
    if (li >= 0 && used.has(li)) continue;
    if (out.length && +w.start - out[out.length - 1].t < 0.5) continue;
    if (li >= 0) used.add(li);
    out.push({ t: +(+w.start).toFixed(3), word: raw.slice(0, 40) });
  }
  return out;
}

// The cues of a film. scenes [{name, t0, t1}], words [{w, start, end}], lines [{start, end, text}], markers
// { cta: [s], buttons: [s], logo: [s] } (project.json "sound"), duration seconds.
// → [{ kind, t, rule, why }] sorted by time; t = the moment (where the cut / word / CTA is), placement decides the start.
export function planCues({ scenes = [], words = [], lines = [], markers = {}, duration = 0, keywords = null } = {}) {
  const cues = [];
  const add = (kind, t, rule, why) => { if (Number.isFinite(t) && t >= 0 && (!duration || t <= duration)) cues.push({ kind, t: +(+t).toFixed(3), rule, why: String(why).slice(0, 80) }); };
  const S = scenes.filter(s => s && Number.isFinite(+s.t0)).map(s => ({ ...s, t0: +s.t0, t1: +s.t1 })).sort((a, b) => a.t0 - b.t0);
  const nums = v => (Array.isArray(v) ? v : v == null ? [] : [v]).map(Number).filter(Number.isFinite);
  // CTA: markers, else a scene named like one, else the first CTA word in the captions
  let cta = nums(markers.cta);
  if (!cta.length) { const s = S.find(x => CTA_RE.test(x.name || '')); if (s) cta = [s.t0]; }
  if (!cta.length) { const w = (words || []).find(x => CTA_WORDS.test(norm(x.w))); if (w) cta = [+w.start]; }
  let buttons = nums(markers.buttons);
  if (!buttons.length) buttons = S.filter(x => BUTTON_RE.test(x.name || '')).map(x => x.t0);
  if (!buttons.length && cta.length) buttons = [cta[0]];
  let logo = nums(markers.logo);
  if (!logo.length) logo = S.filter(x => LOGO_RE.test(x.name || '')).map(x => x.t0);
  for (const t of cta) add('riser', t, 'cta', 'into the call to action');
  for (const t of buttons) add('hit', t, 'button', 'a button appears');
  for (const t of logo) add('impact', t, 'logo', 'the logo');
  // cuts: every scene start after the first, not at the very ends, not on top of a hit / impact
  const strong = cues.map(c => c.t);
  let lastCut = -1;
  for (const s of S) {
    if (s.t0 < 0.2 || (duration && s.t0 > duration - 0.2)) continue;
    if (s.t0 - lastCut < 0.4 || strong.some(t => Math.abs(t - s.t0) < 0.25)) continue;
    add('whoosh', s.t0, 'cut', `cut to ${s.name || 'the next scene'}`); lastCut = s.t0;
  }
  const busy = cues.map(c => c.t);
  for (const k of keywordTimes(words, lines, { keywords })) {
    if (busy.some(t => Math.abs(t - k.t) < 0.3)) continue;
    add('pop', k.t, 'keyword', `keyword «${k.word}»`);
  }
  return cues.sort((a, b) => a.t - b.t || a.kind.localeCompare(b.kind));
}

// where a sound starts for its moment: a whoosh peaks around its middle (centred on the cut, at most 0.4 s early), a
// riser ends at the CTA (its start trimmed when the film is too short for it), the rest start on the moment
export function placement(kind, t, dur) {
  const d = Math.max(0.05, +dur || 0.5);
  const r = x => Math.round(x * 1000) / 1000;
  if (kind === 'whoosh') { const lead = Math.min(0.4, d / 2); return { t: r(Math.max(0, t - lead)), trim: r(Math.max(0, lead - t)) }; }
  if (kind === 'riser') { const len = Math.min(d, 4); const start = t - len; return { t: r(Math.max(0, start)), trim: r(Math.max(0, d - len) + Math.max(0, -start)), len: r(Math.min(len, t)) }; }
  return { t, trim: 0 };
}
// dB → linear clip gain so a sound peaking at peakDb lands at levelDb (clip gain range 0..4)
export const gainFor = (levelDb, peakDb = 0) => Math.max(0.01, Math.min(4, Math.pow(10, (levelDb - (Number.isFinite(peakDb) ? Math.min(0, peakDb) : 0)) / 20)));
// lanes 0..7 for effects: the first lane where the clip overlaps nothing
export function laneFor(clips, t, len) {
  for (let lane = 0; lane < 8; lane++) {
    if (!clips.some(c => c.kind !== 'music' && (c.lane ?? 0) === lane && t < (+c.t + (+c.len || +c.dur || 0.5)) && +c.t < t + len)) return lane;
  }
  return 7;
}
