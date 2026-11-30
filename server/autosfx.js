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
// ---------- a new run over the cues of an earlier one (the film's .takeloop/autosfx.json)
// The record keeps, for every automatic cue placed, its clip id, its moment (kind, rule, at) and a fingerprint of what the
// user can change on the timeline. On a new run: a recorded cue whose clip is gone was deleted by the user (a tombstone:
// that moment gets no cue again); a cue whose clip differs from its fingerprint (moved, muted, re-levelled, trimmed,
// another lane or sound) was touched by the user and stays exactly as it is, its moment taken; the untouched ones are
// placed again (the same clip, id and all, when nothing about it changed). An automatic clip the record does not know
// (a copy the user made on the timeline) is the user's own and stays. Automatic clips from a run before this record
// existed count as untouched. A stale record (none of its cues among the clips while the clips hold automatic cues it
// does not know, or tweaks.json is gone: restored from a backup, rewritten, or the record not written after a run) is
// ignored, tombstones and all, as if there were none. A tombstone or touched cue matched by a planned one takes that
// moment as its own (the record follows a cut that drifts a little on each edit). reset: start over (every automatic cue
// replaced, the record forgotten).
export const CUE_NEAR = 0.3;   // s: a planned moment this close to a recorded one of the same kind and rule is the same cue
const FP_KEYS = ['src', 't', 'gain', 'mute', 'lane', 'trim', 'len', 'fin', 'fout', 'loop'];
export const cueFingerprint = c => JSON.stringify(FP_KEYS.map(k => (c && c[k] !== undefined ? c[k] : null)));
const sameCue = (a, b) => a.kind === b.kind && a.rule === b.rule && Number.isFinite(+a.at) && Number.isFinite(+b.at) && Math.abs(+a.at - +b.at) <= CUE_NEAR;
const cueOf = e => ({ kind: String(e.kind || ''), rule: String(e.rule || ''), at: +e.at });
// current clips + the record → what stays before the new cues are placed
// clipsLost: tweaks.json is gone or holds no clip list (the clips cannot tell what the user deleted)
export function autoState(clips = [], record = null, { reset = false, clipsLost = false } = {}) {
  let rec = !reset && record && typeof record === 'object' ? record : {};
  const all = (clips || []).filter(c => c && typeof c === 'object');
  const byId = new Map(all.filter(c => c.id).map(c => [c.id, c]));
  const recCues = (Array.isArray(rec.cues) ? rec.cues : []).filter(e => e && e.id && e.kind);
  const unknownAuto = all.filter(c => c.auto && !recCues.some(e => e.id === c.id)).length;
  const stale = recCues.length > 0 && !recCues.some(e => byId.has(e.id)) && (clipsLost || unknownAuto >= recCues.length);
  if (stale) rec = {};
  const known = Array.isArray(rec.cues), recIds = new Set(known ? recCues.map(e => e.id) : []);
  const mine = c => !c.auto || (known && !recIds.has(c.id));   // the user's own clip (a copy of a cue included)
  const removed = (Array.isArray(rec.removed) ? rec.removed : []).filter(e => e && e.kind).map(cueOf);
  const touched = [], untouched = new Map();
  for (const e of known ? recCues : []) {
    if (!e || !e.id || !e.kind) continue;
    const c = byId.get(e.id);
    if (!c) { removed.push(cueOf(e)); continue; }   // the user deleted it
    if (!c.auto) continue;                           // no longer an automatic cue: the user's own clip
    if (e.touched || cueFingerprint(c) !== e.fp) touched.push({ ...cueOf(e), id: c.id, touched: true });
    else untouched.set(c.id, { ...cueOf(e), id: c.id, clip: c });
  }
  const touchedIds = new Set(touched.map(e => e.id));
  // kept: the user's own clips and the automatic cues the user changed; every other automatic clip is placed again
  const keep = all.filter(c => mine(c) || touchedIds.has(c.id));
  return { keep, removed, touched, untouched, userKept: all.filter(mine).length, stale };
}
// what a planned cue meets: 'deleted' (a tombstone), 'touched' (the user's changed cue is that moment), or the earlier
// untouched clip of the same moment (placed again; reused as it is when its fingerprint matches the new one). Each
// recorded cue answers one planned cue; a tombstone or touched cue keeps the planned moment (now) for the next record.
// All the planned cues of a run are matched at once (cueFates), per kind and rule, keeping their order in time: the most
// pairs, then the least total distance, a live cue (touched or untouched) before a tombstone at the same distance. So
// when every cut shifts a little, each planned cue meets its own recorded one, never a neighbour's tombstone.
export function cueFates(state, planned) {
  const P = planned.map((p, i) => ({ i, cue: cueOf({ ...p, at: p.at ?? p.t }) }));   // planCues gives the moment as t
  const R = [...state.removed.map(e => ({ e, fate: 'deleted' })), ...state.touched.map(e => ({ e, fate: 'touched' })),
    ...[...state.untouched.values()].map(e => ({ e, fate: 'again' }))].filter(r => !r.e.used && Number.isFinite(+r.e.at));
  const out = planned.map(() => ({ fate: 'new' }));
  const key = c => `${c.kind}|${c.rule}`;
  for (const k of new Set(P.map(x => key(x.cue)))) {
    const ps = P.filter(x => key(x.cue) === k).sort((a, b) => a.cue.at - b.cue.at || a.i - b.i);
    const rs = R.filter(r => key(r.e) === k).sort((a, b) => +a.e.at - +b.e.at || (a.fate === 'deleted') - (b.fate === 'deleted'));
    if (!rs.length) continue;
    // best[i][j]: the best matching of ps[i..] with rs[j..] (pairs n, cost d: ms apart ×2, +1 for a tombstone)
    const n = ps.length, m = rs.length, best = Array.from({ length: n + 1 }, () => Array(m + 1).fill(null));
    const better = (a, b) => !b || a.n > b.n || (a.n === b.n && a.d < b.d);
    for (let i = n; i >= 0; i--) for (let j = m; j >= 0; j--) {
      if (i === n || j === m) { best[i][j] = { n: 0, d: 0, step: null }; continue; }
      let b = { ...best[i + 1][j], step: 'p' };
      const s = best[i][j + 1]; if (better(s, b)) b = { ...s, step: 'r' };
      if (sameCue(ps[i].cue, rs[j].e)) {
        const x = best[i + 1][j + 1], d = x.d + Math.round(Math.abs(ps[i].cue.at - +rs[j].e.at) * 1000) * 2 + (rs[j].fate === 'deleted' ? 1 : 0);
        const pair = { n: x.n + 1, d, step: 'pair' }; if (better(pair, b)) b = pair;
      }
      best[i][j] = b;
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      const st = best[i][j].step;
      if (st === 'p') { i++; continue; }
      if (st === 'r') { j++; continue; }
      const { e, fate } = rs[j], at = ps[i].cue.at; e.used = true;
      if (fate === 'deleted') { e.now = at; out[ps[i].i] = { fate }; }
      else if (fate === 'touched') { e.now = at; out[ps[i].i] = { fate, id: e.id }; }
      else out[ps[i].i] = { fate, old: e.clip };
      i++; j++;
    }
  }
  return out;
}
export const cueFate = (state, planned) => cueFates(state, [planned])[0];
// the record written after a run: the cues placed now (by id, with their fingerprint) and the touched ones; tombstones kept
export function autoRecord(state, placed, at = new Date().toISOString()) {
  const tomb = [], atOf = e => (Number.isFinite(e.now) ? e.now : e.at);
  for (const e of state.removed) { const x = cueOf({ ...e, at: atOf(e) }); if (!tomb.some(y => y.kind === x.kind && y.rule === x.rule && y.at === x.at)) tomb.push(x); }
  return { version: 1, at,
    cues: [...placed.map(({ clip, cue }) => ({ id: clip.id, ...cueOf({ kind: cue.kind, rule: cue.rule, at: cue.t }), fp: cueFingerprint(clip) })),
      ...state.touched.map(e => ({ id: e.id, kind: e.kind, rule: e.rule, at: atOf(e), touched: true }))],
    removed: tomb.slice(-300) };
}

// the clips after a run: the kept ones, then the planned cues in order ({ clip, len, same, old }). The clips placed again
// as they were (same) hold their lanes first, so a new cue earlier in the list never lands on one of them; the others
// take a free lane, the one their earlier clip had (old) when it is free
export function layLanes(keep, plan) {
  const taken = [...keep, ...plan.filter(x => x.same).map(x => x.clip)];
  for (const x of plan) if (!x.same) { x.clip.lane = laneFor(taken, x.clip.t, x.len, x.old?.lane); taken.push(x.clip); }
  return [...keep, ...plan.map(x => x.clip)];
}
// lanes 0..7 for effects: the first lane where the clip overlaps nothing
// prefer: a lane to keep when it is free (a cue placed again stays on the lane it had)
export function laneFor(clips, t, len, prefer = null) {
  const free = lane => !clips.some(c => c.kind !== 'music' && (c.lane ?? 0) === lane && t < (+c.t + (+c.len || +c.dur || 0.5)) && +c.t < t + len);
  if (Number.isInteger(prefer) && prefer >= 0 && prefer < 8 && free(prefer)) return prefer;
  for (let lane = 0; lane < 8; lane++) if (free(lane)) return lane;
  return 7;
}
