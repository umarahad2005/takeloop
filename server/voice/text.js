// Voice-over text helpers (no I/O): the brand's pronunciation list, the speaking rate, and the mispronunciation check
// (the script against what speech-to-text heard in the voice-over, word by word).

// ---------- pronunciation: brand.json "pronounce": { "word": "how it is said" } before the text goes to TTS
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LETTER = '\\p{L}\\p{M}\\p{N}';
// → { text, applied: [{ word, spelling, count, at }] } (at: where each substituted spelling starts in text, in UTF-16
// characters: the check names the list's word only there). Whole words only (letters of any script around it stop a match),
// case-insensitive, longest entry first so "Take Loop Pro" wins over "Take Loop".
export function applyPronounce(text, pronounce) {
  let out = String(text ?? '');
  const applied = [];
  if (!pronounce || typeof pronounce !== 'object' || Array.isArray(pronounce)) return { text: out, applied };
  const entries = Object.entries(pronounce).filter(([k, v]) => typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim()).sort((a, b) => b[0].length - a[0].length);
  // placeholders keep a replaced spelling from being matched again by a shorter entry
  const keep = [];
  for (const [word, spelling] of entries) {
    const re = new RegExp(`(?<![${LETTER}])${esc(word.trim().normalize('NFC'))}(?![${LETTER}])`, 'giu');
    let n = 0;
    const entry = { word: word.trim(), spelling: spelling.trim(), count: 0, at: [] };
    out = out.normalize('NFC').replace(re, () => { n++; keep.push(entry); return `\u0000${keep.length - 1}\u0000`; });
    if (n) { entry.count = n; applied.push(entry); }
  }
  // the placeholders become the spellings; where each one starts in the final text is recorded
  let res = '', last = 0;
  for (const m of out.matchAll(/\u0000(\d+)\u0000/g)) { const e = keep[+m[1]]; res += out.slice(last, m.index); e.at.push(res.length); res += e.spelling; last = m.index + m[0].length; }
  res += out.slice(last);
  for (const x of applied) x.at.sort((a, b) => a - b);
  return { text: res, applied };
}

// ---------- speaking rate: percent faster than the voice's own pace. Default +0 %; 0..+5 % unless asked otherwise
// (allowAny: -50..+100). Accepts 3, "3", "+3%", "-2 %". → { pct, edge: "+3%" }
export const RATE_MIN = 0, RATE_MAX = 5;
export function parseRate(v, { allowAny = false } = {}) {
  let n = 0;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && v.trim()) { const m = /^\s*([+-]?\d+(?:\.\d+)?)\s*%?\s*$/.exec(v); if (!m) throw Object.assign(new Error(`rate "${v}" is not a percentage like "+3%"`), { code: 400 }); n = +m[1]; }
  if (!Number.isFinite(n)) n = 0;
  const [lo, hi] = allowAny ? [-50, 100] : [RATE_MIN, RATE_MAX];
  const pct = Math.round(Math.max(lo, Math.min(hi, n)));
  return { pct, clamped: pct !== Math.round(n), edge: (pct < 0 ? '-' : '+') + Math.abs(pct) + '%' };
}

// ---------- normalising words for comparison: Unicode NFKC, case, punctuation, Arabic-script diacritics and letter variants
const DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۭ࣓-ࣿ]/g;   // harakat, Quranic marks, superscript alef
const INVISIBLE = /[ـ​-‏‪-‮⁦-⁩؜﻿]/g;      // tatweel, ZWNJ/ZWJ, bidi marks
const FOLD = [
  [/[يىیېئ]/g, 'ی'],   // ي ى ی ې ئ → ی
  [/[كک]/g, 'ک'],                    // ك ک → ک
  [/[هہھەةۃ]/g, 'ه'],   // ه ہ ھ ە ة ۃ → ه
  [/[أإآٱ]/g, 'ا'],         // أ إ آ ٱ → ا
  [/ؤ/g, 'و'],                             // ؤ → و
  [/ۓ/g, 'ے'],                             // ۓ → ے
];
export function normWord(w) {
  let s = String(w ?? '').normalize('NFKC').toLowerCase().replace(DIACRITICS, '').replace(INVISIBLE, '');
  for (const [re, to] of FOLD) s = s.replace(re, to);
  s = s.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6F0));
  return s.replace(/[\p{P}\p{S}]/gu, '').trim();
}
// where each token of tokens(text) stands in text: [{ start, end }] (UTF-16 offsets; same order and filter as tokens())
export function tokenOffsets(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(/\S+/g)) if (normWord(m[0])) out.push({ start: m.index, end: m.index + m[0].length });
  return out;
}
export const tokens = text => String(text ?? '').split(/\s+/).map(raw => ({ raw: raw.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '') || raw, norm: normWord(raw) })).filter(t => t.norm);

// character similarity 0..1 (1 - edit distance / longer length)
export function similarity(a, b) {
  if (a === b) return 1;
  const A = [...a], B = [...b];
  if (!A.length || !B.length) return 0;
  let prev = Array.from({ length: B.length + 1 }, (_, j) => j);
  for (let i = 1; i <= A.length; i++) {
    const cur = [i];
    for (let j = 1; j <= B.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[B.length] / Math.max(A.length, B.length);
}

// Word alignment by edit distance (substitution cost = 1 - similarity; also one script word heard as two, or two as one,
// since speech-to-text splits and joins Urdu compounds differently). expected: tokens(script); heard: [{w, start, end, p}].
// → ops [{ type: 'ok'|'close'|'changed'|'missing'|'extra', e: [indexes], h: [indexes], sim }]
export const CLOSE_AT = 0.75;
// the comparison runs on the hub's thread: script words x heard words is capped (a 5000-character script against about
// eight minutes of speech fits; longer voice-overs are checked take by take)
export const MAX_CELLS = 4e6;
export function alignWords(expected, heard) {
  const E = expected.map(t => t.norm), H = heard.map(w => normWord(w.w));
  const n = E.length, m = H.length, INF = 1e9;
  if ((n + 1) * (m + 1) > MAX_CELLS) throw Object.assign(new Error(`The script (${n} words) and the voice-over (${m} words heard) are too long to compare at once: split the voice-over into shorter takes (name).`), { code: 413 });
  const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(INF)), B = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(null));
  D[0][0] = 0;
  const sub = (a, b) => 1 - similarity(a, b);
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    if (i === 0 && j === 0) continue;
    const c = [];
    if (i > 0 && j > 0) c.push([D[i - 1][j - 1] + sub(E[i - 1], H[j - 1]) * 1.2, 's11']);
    // a join / split only when the joined words really read the same (else it would swallow a missing word)
    if (i > 1 && j > 0) { const d = sub(E[i - 2] + E[i - 1], H[j - 1]); if (d <= 1 - CLOSE_AT) c.push([D[i - 2][j - 1] + d * 1.2 + 0.1, 's21']); }
    if (i > 0 && j > 1) { const d = sub(E[i - 1], H[j - 2] + H[j - 1]); if (d <= 1 - CLOSE_AT) c.push([D[i - 1][j - 2] + d * 1.2 + 0.1, 's12']); }
    if (i > 0) c.push([D[i - 1][j] + 1, 'del']);
    if (j > 0) c.push([D[i][j - 1] + 1, 'ins']);
    let best = c[0]; for (const x of c) if (x[0] < best[0]) best = x;
    D[i][j] = best[0]; B[i][j] = best[1];
  }
  const ops = [];
  for (let i = n, j = m; i > 0 || j > 0;) {
    const b = B[i][j];
    if (b === 's11') { const s = similarity(E[i - 1], H[j - 1]); ops.push({ type: s === 1 ? 'ok' : s >= CLOSE_AT ? 'close' : 'changed', e: [i - 1], h: [j - 1], sim: +s.toFixed(3) }); i--; j--; }
    else if (b === 's21') { const s = similarity(E[i - 2] + E[i - 1], H[j - 1]); ops.push({ type: s >= CLOSE_AT ? (s === 1 ? 'ok' : 'close') : 'changed', e: [i - 2, i - 1], h: [j - 1], sim: +s.toFixed(3) }); i -= 2; j--; }
    else if (b === 's12') { const s = similarity(E[i - 1], H[j - 2] + H[j - 1]); ops.push({ type: s >= CLOSE_AT ? (s === 1 ? 'ok' : 'close') : 'changed', e: [i - 1], h: [j - 2, j - 1], sim: +s.toFixed(3) }); i--; j -= 2; }
    else if (b === 'del') { ops.push({ type: 'missing', e: [i - 1], h: [], sim: 0 }); i--; }
    else { ops.push({ type: 'extra', e: [], h: [j - 1], sim: 0 }); j--; }
  }
  return ops.reverse();
}

// The mispronunciation report: the script (what TTS was asked to say, after the pronunciation list) against the words
// heard back. Flags missing and changed words, and words heard with a probability under lowP; each with its time.
// A 'close' match (one letter off) of a short word, or one heard with little certainty, is flagged too: that is what a
// one-sound slip of a TTS voice looks like. pronounce: the brand's list; applied: the entries speak substituted
// ([{ word, spelling }], the take's "pronounced"): a flag on a substituted spelling names the list's word.
export const CLOSE_SHORT = 5, CLOSE_P = 0.7;
export function pronunciationReport(script, heard, { lowP = 0.4, pronounce = null, applied = null } = {}) {
  const exp = tokens(script), hw = (heard || []).filter(w => w && String(w.w || '').trim());
  const ops = alignWords(exp, hw), flags = [];
  const timeOf = (op, k) => {
    if (op.h.length) { const a = hw[op.h[0]], b = hw[op.h[op.h.length - 1]]; return { t: a.start, end: b.end, p: Math.min(...op.h.map(x => +hw[x].p || 0)) }; }
    for (let q = k + 1; q < ops.length; q++) if (ops[q].h.length) return { t: hw[ops[q].h[0]].start, end: hw[ops[q].h[0]].start, p: null };
    for (let q = k - 1; q >= 0; q--) if (ops[q].h.length) { const e = hw[ops[q].h[ops[q].h.length - 1]].end; return { t: e, end: e, p: null }; }
    return { t: 0, end: 0, p: null };
  };
  const known = new Set(Object.keys(pronounce && typeof pronounce === 'object' ? pronounce : {}).map(normWord));
  let ok = 0;
  ops.forEach((op, k) => {
    const word = op.e.map(i => exp[i].raw).join(' '), said = op.h.map(i => hw[i].w).join(' '), tm = timeOf(op, k);
    if (op.type === 'ok' || op.type === 'close') {
      ok += op.e.length;
      // one script word heard as one other word (a compound heard split or joined is a spelling habit, not a slip)
      const short = Math.min(...op.e.map(i => [...exp[i].norm].length)) <= CLOSE_SHORT, one = op.e.length === 1 && op.h.length === 1;
      if (op.type === 'close' && one && (short || (tm.p != null && tm.p < CLOSE_P))) flags.push({ type: 'close', low: true, _e: op.e, word, heard: said, t: +tm.t.toFixed(2), end: +tm.end.toFixed(2), p: tm.p, sim: op.sim });
      else if (tm.p != null && tm.p < lowP) flags.push({ type: 'unclear', _e: op.e, word, heard: said, t: +tm.t.toFixed(2), end: +tm.end.toFixed(2), p: tm.p });
      return;
    }
    if (op.type === 'extra') { if (said.length > 1) flags.push({ type: 'extra', word: '', heard: said, t: +tm.t.toFixed(2), end: +tm.end.toFixed(2), p: tm.p }); return; }
    flags.push({ type: op.type, _e: op.e, word, heard: said, t: +tm.t.toFixed(2), end: +tm.end.toFixed(2), p: tm.p, sim: op.sim });
  });
  // a flag inside a spelling the pronounce list put there names the list's word (several flags in one spelling merge).
  // The spans: where speak substituted it (applied[].at, positions in the spoken script); a take saved without them
  // (older) falls back to the first `count` places where the spelling's words stand whole and in order.
  const spanAt = new Array(exp.length).fill(null), tokAt = tokenOffsets(script);
  for (const x of Array.isArray(applied) ? applied : []) {
    if (!x || typeof x.word !== 'string' || typeof x.spelling !== 'string') continue;
    const st = tokens(x.spelling).map(t => t.norm);
    if (!st.length) continue;
    const mark = k => {
      if (k < 0 || k + st.length > exp.length || spanAt[k] || !st.every((t, q) => exp[k + q].norm === t)) return false;
      for (let q = 0; q < st.length; q++) spanAt[k + q] = { word: x.word, spelling: x.spelling, at: k };
      return true;
    };
    if (Array.isArray(x.at) && x.at.length) { for (const c of x.at) if (Number.isFinite(c)) mark(tokAt.findIndex(o => o.end > c)); continue; }
    let left = Number.isFinite(x.count) && x.count > 0 ? x.count : Infinity;
    for (let k = 0; k + st.length <= exp.length && left > 0; k++) if (mark(k)) left--;
  }
  const out = [];
  for (const f of flags) {
    const e = f._e || []; delete f._e;
    const sub = e.length && spanAt[e[0]] && e.every(i => spanAt[i] && spanAt[i].at === spanAt[e[0]].at) ? spanAt[e[0]] : null;
    if (sub) {
      const prev = out[out.length - 1];
      if (prev?.listed === sub.word && prev.spanAt === sub.at) { prev.end = Math.max(prev.end, f.end); if (f.heard) prev.heard = [prev.heard, f.heard].filter(Boolean).join(' '); if (!f.low) { prev.low = undefined; prev.type = f.type; } continue; }
      out.push({ ...f, word: sub.word, spelled: sub.spelling, listed: sub.word, spanAt: sub.at });
    } else out.push(f);
  }
  for (const f of out) {
    if (!f.word) continue;
    f.suggest = f.listed || known.has(normWord(f.word)) ? `already in the brand's pronounce list${f.spelled ? ` ("${f.word}" → "${f.spelled}")` : ''}: try another spelling there` : `add to brand.json "pronounce": { "${f.word}": "<a spelling TTS says right>" }`;
    delete f.listed; delete f.spanAt; if (!f.low) delete f.low;
  }
  return { words: exp.length, heard: hw.length, matched: ok, score: exp.length ? +(ok / exp.length).toFixed(3) : 1, flags: out, ops: ops.length };
}

// the language of a voice name: "ur-PK-UzmaNeural" → "ur", "en_US-lessac-medium" → "en"; Kokoro's "af_heart" → "en"
const KOKORO_LANG = { a: 'en', b: 'en', e: 'es', f: 'fr', h: 'hi', i: 'it', j: 'ja', p: 'pt', z: 'zh' };
export function langOfVoice(voice) {
  const v = String(voice || '');
  let m = /^([a-z]{2,3})[-_][A-Z]{2}\b/.exec(v); if (m) return m[1];
  m = /^([abefhijpz])[fm]_[a-z]+$/.exec(v); if (m) return KOKORO_LANG[m[1]];
  return null;
}
