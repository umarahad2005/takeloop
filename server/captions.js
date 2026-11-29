// Captions of a film (docs/PROJECT-CONTRACT.md "Voice-over and captions"): lines with word times, drawn by the PAGE
// (engine-hooks/captions.js) in the live preview and in the render, listed on the review timeline's Captions row and
// written as .srt by the export pack. One source for all of them:
//   <film>/voice/captions.json   the lines as the user edited them ({ version, lang, edited: true, lines: [{ text, start,
//                                end, words: [{ w, start, end }] }] }), written only by an edit (Captions row, tl_voice)
//   <film>/voice/words.json      the word timings of the voice-over ([{ w, start, end, p }], tl_voice align), grouped
//                                into lines here with the brand's caption style (maxChars, wordsPerLine)
//   <film>/words.json            a film's own word file (same shape): only when project.json opts in with
//                                "captions": true (older films with a root word file keep their look and their export)
// project.json "captions": false turns them off for the page (the export still writes the .srt).
// Pure helpers plus small synchronous file reads: render scripts import this through server/filmdata.js.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ZONES_FILE = path.join(HERE, '..', 'ui', 'safezones', 'zones.json');
export const VOICE_DIR = 'voice', CAPTIONS_FILE = 'captions.json', WORDS_FILE = 'words.json';
export const RUNTIME_FILE = path.join(HERE, '..', 'engine-hooks', 'captions.js');
export const BOX_KINDS = ['plate', 'line', 'none'];
export const POSITIONS = ['top', 'center', 'bottom'];
// right-to-left languages (ISO 639-1/-3)
export const RTL_LANGS = new Set(['ur', 'ar', 'fa', 'ps', 'sd', 'ug', 'he', 'yi', 'dv', 'ckb', 'ks', 'pa-arab']);
const URDU_ONLY = /[ٹڈڑںھہۃے]/;   // ٹ ڈ ڑ ں ھ ہ ۃ ے
// font families per language, best first: a Google Fonts family the page loads (google), then fallbacks installed on many
// computers. Nastaliq is the usual Urdu style; Naskh reads fine but looks like Arabic print.
export const FONT_FALLBACKS = {
  ur: { google: 'Noto Nastaliq Urdu', list: ['Noto Nastaliq Urdu', 'Jameel Noori Nastaleeq', 'Urdu Typesetting', 'Noto Naskh Arabic', 'serif'] },
  ar: { google: 'Noto Naskh Arabic', list: ['Noto Naskh Arabic', 'Amiri', 'Arabic Typesetting', 'Segoe UI', 'Tahoma', 'serif'] },
  fa: { google: 'Vazirmatn', list: ['Vazirmatn', 'Noto Naskh Arabic', 'Segoe UI', 'Tahoma', 'sans-serif'] },
  he: { google: 'Noto Sans Hebrew', list: ['Noto Sans Hebrew', 'Segoe UI', 'Arial', 'sans-serif'] },
  hi: { google: 'Noto Sans Devanagari', list: ['Noto Sans Devanagari', 'Nirmala UI', 'Mangal', 'sans-serif'] },
  default: { google: null, list: ['Inter', 'Segoe UI', 'Noto Sans', 'Helvetica Neue', 'Arial', 'sans-serif'] },
};
export const FAMILY_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{0,62}$/;
export const DEFAULT_STYLE = Object.freeze({ font: null, size: 64, weight: 700, color: '#ffffff', highlight: '#ffd23d', background: 'rgba(0,0,0,0.6)',
  box: 'plate', position: 'bottom', maxChars: 32, wordsPerLine: 0, highlightWord: true, outline: 0, lineHeight: null, maxWidth: 0.9 });
const LIMIT = { size: [8, 400], weight: [100, 900], maxChars: [8, 120], wordsPerLine: [0, 30], outline: [0, 20], lineHeight: [0.8, 4], maxWidth: [0.3, 1] };

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch { return null; } };
const r3 = n => Math.round(n * 1000) / 1000;
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

// ---------- language and direction
export const langCode = l => { const m = /^([a-z]{2,3})(?:[-_][a-z0-9]{2,8})*$/i.exec(String(l || '').trim()); return m ? m[1].toLowerCase() : null; };
// the language of a text from its script, null when it says nothing. The script with the most letters decides (an
// English line with one Arabic name stays English). Arabic script: Urdu-only letters = ur; the letters Persian and Urdu
// share (ک گ پ چ ژ ی) = fa when Persian's own heh (ه) shows, else ur; neither = ar.
const SCRIPTS = [['arabic', /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/gu], ['hebrew', /[֐-׿יִ-ﭏ]/gu], ['devanagari', /[ऀ-ॿ]/gu], ['latin', /[A-Za-zÀ-ɏ]/gu]];
const FA_UR_SHARED = /[کگپچژی]/;   // ک گ پ چ ژ ی
export function scriptLang(text) {
  const s = String(text || '');
  let best = null, most = 0;
  for (const [k, re] of SCRIPTS) { const n = (s.match(re) || []).length; if (n > most) { most = n; best = k; } }
  if (best === 'arabic') return URDU_ONLY.test(s) ? 'ur' : FA_UR_SHARED.test(s) ? (/ه/.test(s) ? 'fa' : 'ur') : 'ar';
  return best === 'hebrew' ? 'he' : best === 'devanagari' ? 'hi' : null;
}
// right to left: the language decides when known; else the text's main script
export const isRtl = (lang, text = '') => { const l = langCode(lang); if (l) return RTL_LANGS.has(l); const s = scriptLang(text); return !!s && RTL_LANGS.has(s); };

// ---------- the caption style: brand.json "captionStyle" over the defaults, every value checked (it reaches a page)
export function captionStyle(brandStyle, lang = null) {
  const b = isObj(brandStyle) ? brandStyle : {}, s = { ...DEFAULT_STYLE };
  const num = (k, v) => { const [lo, hi] = LIMIT[k]; return typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined; };
  for (const k of Object.keys(LIMIT)) { const v = num(k, b[k]); if (v !== undefined) s[k] = k === 'size' || k === 'weight' || k === 'maxChars' || k === 'wordsPerLine' ? Math.round(v) : v; }
  for (const k of ['color', 'highlight', 'background']) if (typeof b[k] === 'string' && COLOR_RE.test(b[k].trim())) s[k] = b[k].trim();
  if (BOX_KINDS.includes(b.box)) s.box = b.box; else if (b.box === false) s.box = 'none';
  if (POSITIONS.includes(b.position)) s.position = b.position;
  if (typeof b.highlightWord === 'boolean') s.highlightWord = b.highlightWord;
  const fb = FONT_FALLBACKS[langCode(lang)] || FONT_FALLBACKS.default;
  const own = typeof b.font === 'string' && FAMILY_RE.test(b.font.trim()) ? b.font.trim() : null;
  const extra = Array.isArray(b.fallback) ? b.fallback.filter(f => typeof f === 'string' && FAMILY_RE.test(f.trim())).map(f => f.trim()) : [];
  // a brand font without the script's glyphs (a Latin display face for Urdu captions) falls through to the script's fonts
  s.families = [...new Set([...(own ? [own] : []), ...extra, ...fb.list])];
  s.font = own;
  s.googleFamilies = [...new Set([own, fb.google].filter(Boolean))];
  s.fontFamily = s.families.map(f => /^(serif|sans-serif|monospace|cursive|system-ui)$/.test(f) ? f : `"${f}"`).join(', ');
  // Nastaliq climbs and drops far: more room per row
  if (s.lineHeight == null) s.lineHeight = langCode(lang) === 'ur' || /nastaliq|nastaleeq/i.test(s.families[0]) ? 2.1 : RTL_LANGS.has(langCode(lang) || '') ? 1.7 : 1.3;
  return s;
}
const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*(,\s*[\d.]+%?\s*)?\)|hsla?\(\s*[\d.]+(deg)?\s*,\s*[\d.]+%\s*,\s*[\d.]+%\s*(,\s*[\d.]+%?\s*)?\)|transparent)$/;
export function fontsHref(families) {
  const ok = (families || []).filter(f => typeof f === 'string' && FAMILY_RE.test(f));
  return ok.length ? 'https://fonts.googleapis.com/css2?' + ok.map(f => 'family=' + f.replace(/ /g, '+') + ':wght@400;700').join('&') + '&display=block' : null;
}

// ---------- words → lines
// words: [{w, start, end, p?}] (or [s, e, w] tuples). A new line after a pause over `gap` s, a sentence end, maxChars
// characters or wordsPerLine words (0 = by characters only). Punctuation-only words stick to the word before.
export function normWords(list) {
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    const w = Array.isArray(x) ? { w: x[2], start: x[0], end: x[1] } : isObj(x) ? { w: x.w ?? x.word ?? x.text, start: x.start ?? x.s, end: x.end ?? x.e, p: x.p ?? x.probability } : null;
    if (!w) continue;
    const text = String(w.w ?? '').replace(/\s+/g, ' ').trim(), s = +w.start, e = +w.end;
    if (!text || !Number.isFinite(s) || !Number.isFinite(e)) continue;
    out.push({ w: text, start: r3(Math.max(0, s)), end: r3(Math.max(s, e)), ...(Number.isFinite(+w.p) && w.p != null ? { p: r3(+w.p) } : {}) });
  }
  return out.sort((a, b) => a.start - b.start);
}
const PUNCT_ONLY = /^[\p{P}\p{S}]+$/u;
const SENTENCE_END = /[.!?…۔؟]["”’)»]*$/u;
// A sentence broken only by its length never ends on an orphan: a last line under a second or of one or two words joins
// the line before when both fit in maxChars plus a small margin, else takes words from it until the two are balanced.
export const ORPHAN_SEC = 1, ORPHAN_WORDS = 2;
export function buildLines(words, { maxChars = DEFAULT_STYLE.maxChars, wordsPerLine = 0, gap = 0.6 } = {}) {
  const lines = []; let cur = null, cont = false;
  const close = () => { if (cur) { cur.text = cur.words.map(w => w.w).join(' '); lines.push(cur); cur = null; } };
  for (const w0 of normWords(words)) {
    if (cur && PUNCT_ONLY.test(w0.w)) { const last = cur.words[cur.words.length - 1]; last.w += w0.w; last.end = Math.max(last.end, w0.end); cur.end = Math.max(cur.end, w0.end); if (SENTENCE_END.test(last.w)) close(); continue; }
    const w = { w: w0.w, start: w0.start, end: w0.end };
    if (cur) {
      const len = cur.words.reduce((n, x) => n + x.w.length + 1, 0) + w.w.length;
      const long = len > maxChars && !(w.start - cur.end > gap) && !(wordsPerLine > 0 && cur.words.length >= wordsPerLine);
      if (w.start - cur.end > gap || len > maxChars || (wordsPerLine > 0 && cur.words.length >= wordsPerLine)) { close(); cont = long; }
    }
    if (!cur) { cur = { start: w.start, end: w.end, words: [] }; if (cont) cur.cont = true; cont = false; }
    cur.words.push(w); cur.end = Math.max(cur.end, w.end);
    if (SENTENCE_END.test(w.w)) close();
  }
  close();
  const chars = ws => ws.reduce((n, x) => n + x.w.length, 0) + Math.max(0, ws.length - 1);
  const set = (l, ws) => { l.words = ws; l.start = ws[0].start; l.end = Math.max(...ws.map(x => x.end)); l.text = ws.map(x => x.w).join(' '); };
  for (let i = lines.length - 1; i > 0; i--) {
    const a = lines[i - 1], b = lines[i];
    if (!b.cont || lines[i + 1]?.cont) continue;   // only the last line of a sentence broken by length
    if (b.end - b.start >= ORPHAN_SEC && b.words.length > ORPHAN_WORDS) continue;
    const both = [...a.words, ...b.words];
    if (chars(both) <= maxChars + Math.max(2, Math.round(maxChars * 0.15)) && !(wordsPerLine > 0 && both.length > wordsPerLine)) { set(a, both); lines.splice(i, 1); continue; }
    let A = a.words.slice(), B = b.words.slice();
    while (A.length > 1) {
      const nA = A.slice(0, -1), nB = [A[A.length - 1], ...B];
      if (chars(nB) > maxChars || (wordsPerLine > 0 && nB.length > wordsPerLine) || Math.abs(chars(nA) - chars(nB)) >= Math.abs(chars(A) - chars(B))) break;
      A = nA; B = nB;
    }
    if (B.length > b.words.length) { set(a, A); set(b, B); }
  }
  for (const l of lines) { delete l.cont; l.start = r3(l.start); l.end = r3(l.end); }
  return lines;
}
// a line's words after its text or times were edited: the words that stayed (matched in order, longest common
// subsequence) keep their real times while those lie inside the line; only the new or changed words share out the time
// between their kept neighbours by character count (so the current-word highlight still runs through them)
export function respreadWords(text, start, end, old = []) {
  const toks = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!toks.length) return [];
  const O = (Array.isArray(old) ? old : []).filter(w => w && typeof w.w === 'string' && Number.isFinite(w.start) && Number.isFinite(w.end));
  const n = O.length, m = toks.length, keep = new Array(m).fill(null);
  if (n && n * m <= 250000) {
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = O[i].w === toks[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let last = start - 1e-3;
    for (let i = 0, j = 0; i < n && j < m;) {
      if (O[i].w === toks[j]) { const w = O[i]; if (w.start >= last && w.start >= start - 1e-3 && w.end <= end + 1e-3) { keep[j] = { start: w.start, end: w.end }; last = w.end; } i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
    }
  }
  // a run of new words with (almost) no room between its kept neighbours takes the neighbour's time too
  for (let guard = 0; guard < m; guard++) {
    let changed = false;
    for (let j = 0; j < m; j++) {
      if (keep[j]) continue;
      let k = j; while (k < m && !keep[k]) k++;
      const a = j > 0 ? keep[j - 1].end : start, b = k < m ? keep[k].start : end;
      if (b - a < 0.04 * (k - j)) { if (j > 0) { keep[j - 1] = null; changed = true; } else if (k < m) { keep[k] = null; changed = true; } }
      j = k;
    }
    if (!changed) break;
  }
  const out = new Array(m);
  for (let j = 0; j < m; j++) {
    if (keep[j]) { out[j] = { w: toks[j], start: r3(keep[j].start), end: r3(keep[j].end) }; continue; }
    let k = j; while (k < m && !keep[k]) k++;
    const a = j > 0 ? keep[j - 1].end : start, b = Math.max(a + 0.05, k < m ? keep[k].start : end);
    const run = toks.slice(j, k), total = run.reduce((s, t) => s + t.length + 1, 0);
    let t = a;
    run.forEach((w, q) => { const d = (b - a) * (w.length + 1) / total; out[j + q] = { w, start: r3(t), end: r3(Math.min(Math.max(end, b), t + d)) }; t += d; });
    j = k - 1;
  }
  return out;
}

// ---------- the film's files
export const captionsFile = filmDir => path.join(filmDir, VOICE_DIR, CAPTIONS_FILE);
export const wordsFile = filmDir => path.join(filmDir, VOICE_DIR, WORDS_FILE);
const voiceMeta = metaDir => (metaDir ? readJson(path.join(metaDir, 'voice.json')) : null) || {};

// The film's captions: { ok, source, file, lang, dir, edited, lines, words } or { ok: false, reason }.
// meta: project.json; metaDir: the film's .takeloop folder (voice.json holds the voice-over's language); brandStyle:
// brand.json captionStyle (line length, words per line).
export function readCaptions(filmDir, { meta = {}, metaDir = null, brandStyle = null } = {}) {
  if (!filmDir) return { ok: false, reason: 'no film folder' };
  const vm = voiceMeta(metaDir), st = captionStyle(brandStyle);
  const cf = captionsFile(filmDir), cj = fs.existsSync(cf) ? readJson(cf) : null;
  const rootOk = meta?.captions === true || meta?.captions?.words === true;
  const wf = [wordsFile(filmDir), ...(rootOk ? [path.join(filmDir, WORDS_FILE)] : [])].find(f => fs.existsSync(f)) || null;
  const words = wf ? normWords((v => Array.isArray(v) ? v : v?.words)(readJson(wf))) : [];
  let lines = null, source = null, file = null, edited = false;
  if (isObj(cj) && Array.isArray(cj.lines)) {
    lines = cj.lines.map(l => ({ text: String(l?.text ?? '').trim(), start: r3(+l?.start || 0), end: r3(+l?.end || 0), words: normWords(l?.words) }))
      .filter(l => l.text && l.end > l.start).map(l => ({ ...l, words: l.words.length ? l.words : respreadWords(l.text, l.start, l.end) }))
      .sort((a, b) => a.start - b.start);
    // a hand-written file: in time order (the page finds the line of second t by a binary search, the .srt lists cues in
    // order), and a line that runs into the next ends where the next starts (as saveCaptions does)
    for (let i = 0; i < lines.length - 1; i++) {
      const a = lines[i], b = lines[i + 1];
      if (a.end > b.start && b.start > a.start) { a.end = b.start; a.words = respreadWords(a.text, a.start, a.end, a.words); }
    }
    source = VOICE_DIR + '/' + CAPTIONS_FILE; file = cf; edited = cj.edited !== false;
  } else if (words.length) {
    lines = buildLines(words, { maxChars: st.maxChars, wordsPerLine: st.wordsPerLine });
    source = path.relative(filmDir, wf).replace(/\\/g, '/'); file = wf;
  }
  if (!lines || !lines.length) return { ok: false, reason: 'No captions yet: the film has no voice/words.json (tl_voice align makes it) or voice/captions.json.' };
  const text = lines.map(l => l.text).join(' ');
  // voice.json keeps the language per take. Lines grouped from voice/words.json speak the language of the audio those
  // words were heard from (wordsOf: its take, else the language heard), never the current take's when that is another
  // audio; otherwise the current take's (spoken, else heard), else the last take's
  const takes = isObj(vm.takes) ? vm.takes : {}, of = isObj(vm.wordsOf) && typeof vm.wordsOf.audio === 'string' ? vm.wordsOf : null;
  const fromWords = source === VOICE_DIR + '/' + WORDS_FILE && of;
  const take = fromWords ? (Object.values(takes).find(t => t?.file === of.audio) || { lang: of.lang }) : takes[vm.current] || Object.values(takes).pop() || {};
  const lang = langCode(cj?.lang) || langCode(take.lang) || langCode(take.alignLang) || (fromWords ? scriptLang(text) : null) || langCode(meta?.lang) || scriptLang(text);
  return { ok: true, source, file, lang, dir: isRtl(lang, text) ? 'rtl' : 'ltr', edited, lines, words };
}

// Save edited lines (the Captions row, tl_voice captions set): [{ text, start, end }] in film seconds, kept in time
// order; the words that stayed keep their times. Throws a 400 error with every problem. The checks that depend on the
// rest of the film (line length against the caption style, an overlap with another line) apply to the lines this save
// changed: a line sent back exactly as it was never blocks a save. An overlap is refused (never shortened silently) when
// this save changed either line; two lines nobody edited that overlap (a hand-written file) keep their order and the
// earlier one ends where the next starts.
export const maxLineChars = maxChars => Math.min(300, Math.max(80, (maxChars || DEFAULT_STYLE.maxChars) * 4));
export function saveCaptions(filmDir, lines, opts = {}) {
  const errs = [];
  if (!Array.isArray(lines)) throw Object.assign(new Error('lines must be a list of { text, start, end }'), { code: 400 });
  if (lines.length > 2000) errs.push('at most 2000 lines');
  const cur = readCaptions(filmDir, opts), prev = cur.ok ? cur.lines : [], limit = maxLineChars(captionStyle(opts.brandStyle).maxChars);
  const same = (a, b) => a.text === b.text && Math.abs(a.start - b.start) < 1e-3 && Math.abs(a.end - b.end) < 1e-3;
  const overlap = (a, b) => Math.min(a.end, b.end) - Math.max(a.start, b.start);
  const out = lines.map((l, i) => {
    const text = String(l?.text ?? '').replace(/\s+/g, ' ').trim(), start = +l?.start, end = +l?.end;
    const line = { text, start: r3(start), end: r3(end) }, untouched = prev.some(p => same(p, line));
    if (!text) errs.push(`line ${i + 1}: empty text (remove the line instead)`);
    if (text.length > 300 || (!untouched && text.length > limit)) errs.push(`line ${i + 1}: longer than ${untouched ? 300 : limit} characters (split it into two lines)`);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) errs.push(`line ${i + 1}: start and end must be seconds with start < end`);
    if (end - start > 30) errs.push(`line ${i + 1}: longer than 30 seconds`);
    // the old line it came from: the same text near the same time, else the old line it overlaps most
    let old = prev.find(p => p.text === text && Math.abs(p.start - start) < 0.6) || null;
    if (!old && Number.isFinite(start) && Number.isFinite(end)) for (const p of prev) if (overlap(p, line) > 0 && (!old || overlap(p, line) > overlap(old, line))) old = p;
    return { ...line, untouched, words: errs.length ? [] : respreadWords(text, start, end, old ? old.words : []) };
  }).sort((a, b) => a.start - b.start);
  if (!errs.length) for (let i = 0; i < out.length - 1; i++) {
    const a = out[i], b = out[i + 1], o = a.end - b.start;
    if (o <= 1e-6) continue;
    if (a.untouched && b.untouched) continue;   // an overlap this save did not make (trimmed below) never blocks it
    const fmt = (l, k) => `line ${k + 1} (${l.start}–${l.end} s, "${l.text.length > 24 ? l.text.slice(0, 24) + '…' : l.text}")`;
    errs.push(`${fmt(a, i)} overlaps ${fmt(b, i + 1)} by ${r3(o)} s: move one of them (a line is never shortened for you)`);
  }
  if (errs.length) throw Object.assign(new Error('Captions not saved: ' + errs.slice(0, 6).join('; ')), { code: 400 });
  for (let i = 0; i < out.length - 1; i++) if (out[i].end > out[i + 1].start) { out[i].end = out[i + 1].start; out[i].words = respreadWords(out[i].text, out[i].start, out[i].end, out[i].words); }
  for (const l of out) delete l.untouched;
  const file = captionsFile(filmDir), tmp = file + '.tltmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, lang: langCode(opts.lang) || (cur.ok ? cur.lang : null), edited: true, lines: out }, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return readCaptions(filmDir, opts);
}
// back to the lines grouped from words.json (the edits are dropped)
export function resetCaptions(filmDir, opts = {}) { try { fs.rmSync(captionsFile(filmDir), { force: true }); } catch { } return readCaptions(filmDir, opts); }

// lines → [start, end, text] cues for an .srt (export.js srtText)
export const captionCuesOf = lines => (lines || []).filter(l => l.text && l.end > l.start).map(l => [l.start, l.end, l.text]);

// ---------- safe area: where captions may sit, per frame shape (fractions of the frame: top, right, bottom, left)
// From the platform masks in ui/safezones/zones.json (the default platform per shape, as tl_check picks it) and the
// brand's safeMargins, whichever keeps more room. The page picks the entry closest to its own frame.
const SHAPES = [['9:16', 'ig-reels', 9 / 16], ['4:5', 'ig-feed-4x5', 4 / 5], ['1:1', 'ig-feed-1x1', 1], ['16:9', 'yt-16x9', 16 / 9]];
let zonesCache = null;
const zones = () => zonesCache || (zonesCache = readJson(ZONES_FILE) || { platforms: [] });
export function insetsOf(unsafe) {
  const s = { top: 0, right: 0, bottom: 0, left: 0 };
  for (const r of Array.isArray(unsafe) ? unsafe : []) {
    if (!(r && [r.x, r.y, r.w, r.h].every(Number.isFinite))) continue;
    // a band across the frame: top / bottom; a strip down a side: left / right; a small box (a corner icon, a button
    // column): whichever side costs the captions less room
    const vert = r.y + r.h / 2 < 0.5 ? ['top', r.y + r.h] : ['bottom', 1 - r.y], horiz = r.x + r.w / 2 > 0.5 ? ['right', 1 - r.x] : ['left', r.x + r.w];
    const [k, v] = r.w >= 0.5 ? vert : r.h >= 0.5 ? horiz : (vert[1] < horiz[1] ? vert : horiz);
    s[k] = Math.max(s[k], v);
  }
  for (const k of Object.keys(s)) s[k] = r3(Math.min(0.45, s[k]));
  return s;
}
export function safeAreas(brandMargins = null, platformId = null, z = zones()) {
  const list = Array.isArray(z?.platforms) ? z.platforms : [], m = isObj(brandMargins) ? brandMargins : {};
  return SHAPES.map(([shape, def, aspect]) => {
    const plat = (platformId && list.find(p => p.id === platformId && p.aspect === shape)) || list.find(p => p.id === def);
    const ins = insetsOf(plat?.unsafe);
    for (const k of ['top', 'right', 'bottom', 'left']) { const v = +m[k]; if (Number.isFinite(v) && v >= 0 && v <= 0.4) ins[k] = Math.max(ins[k], v); ins[k] = Math.max(ins[k], 0.04); }
    return { shape, aspect: r3(aspect), platform: plat?.id || null, ...ins };
  });
}

// ---------- what the page gets as window.__captions (null: no captions, or turned off)
export function captionsForPage(filmDir, { meta = {}, metaDir = null, brand = null } = {}) {
  if (meta?.captions === false || meta?.captions?.show === false) return null;
  const c = readCaptions(filmDir, { meta, metaDir, brandStyle: brand?.captionStyle });
  if (!c.ok) return null;
  const style = captionStyle(brand?.captionStyle, c.lang);
  const platform = typeof meta?.captions?.platform === 'string' ? meta.captions.platform : null;
  return { version: 1, lang: c.lang, dir: c.dir, source: c.source, lines: c.lines.map(l => ({ text: l.text, start: l.start, end: l.end, words: l.words.map(w => ({ w: w.w, start: w.start, end: w.end })) })),
    style, fontsHref: fontsHref(style.googleFamilies), safe: safeAreas(brand?.safeMargins, platform) };
}
let runtimeCache = null;
// the runtime's source (inlined into the page: it must work from file:// in a render too)
export function runtimeSource() {
  try { const st = fs.statSync(RUNTIME_FILE); if (!runtimeCache || runtimeCache.mtime !== st.mtimeMs) runtimeCache = { mtime: st.mtimeMs, src: fs.readFileSync(RUNTIME_FILE, 'utf8') }; return runtimeCache.src; } catch { return ''; }
}
