import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { buildLines, normWords, respreadWords, readCaptions, saveCaptions, resetCaptions, maxLineChars, captionStyle, captionsForPage, safeAreas, insetsOf, scriptLang, isRtl, langCode, captionCuesOf, fontsHref, runtimeSource } from './captions.js';
import { dataHtml, filmData } from './filmdata.js';
import { editedLines } from '../ui/review/captions-core.js';

const root = path.resolve(import.meta.dirname, '..');
const scratch = name => { const d = path.join(root, '.test-tmp', 'captions', name + '-' + process.pid + '-' + Math.random().toString(36).slice(2, 7)); fs.mkdirSync(d, { recursive: true }); return d; };
// a synthetic Urdu sentence ("this is a simple sentence. the weather is good today.") with made-up times
const UR = [['یہ', 0, 0.3], ['ایک', 0.3, 0.6], ['سادہ', 0.6, 1], ['جملہ', 1, 1.4], ['ہے۔', 1.4, 1.7], ['آج', 2.4, 2.7], ['موسم', 2.7, 3.1], ['اچھا', 3.1, 3.4], ['ہے', 3.4, 3.7]].map(([w, start, end]) => ({ w, start, end, p: 0.9 }));
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };

test('words become caption lines: sentence end, pause, length and words-per-line limits; punctuation sticks to its word', () => {
  const lines = buildLines(UR);
  assert.deepEqual(lines.map(l => [l.text, l.start, l.end]), [['یہ ایک سادہ جملہ ہے۔', 0, 1.7], ['آج موسم اچھا ہے', 2.4, 3.7]]);
  assert.equal(lines[0].words.length, 5); assert.deepEqual(lines[0].words[2], { w: 'سادہ', start: 0.6, end: 1 });
  assert.deepEqual(buildLines(UR, { wordsPerLine: 2 }).map(l => l.text), ['یہ ایک', 'سادہ جملہ', 'ہے۔', 'آج موسم', 'اچھا ہے']);
  // a sentence broken by length never ends on a one-word orphan: "ہے۔" (0.3 s) takes a word from the line before
  assert.deepEqual(buildLines(UR, { maxChars: 10 }).map(l => l.text), ['یہ ایک', 'سادہ', 'جملہ ہے۔', 'آج موسم', 'اچھا ہے']);
  const en = buildLines([{ w: 'Hello', start: 0, end: 0.4 }, { w: ',', start: 0.4, end: 0.45 }, { w: 'world', start: 0.5, end: 0.9 }, { w: '.', start: 0.9, end: 0.95 }, { w: 'Again', start: 2, end: 2.4 }]);
  assert.deepEqual(en.map(l => l.text), ['Hello, world.', 'Again']);
  assert.deepEqual(normWords([[0, 1, 'a'], { word: 'b', s: 1, e: 2 }, { w: '', start: 0, end: 1 }, { w: 'x', start: 'no', end: 1 }]).map(w => w.w), ['a', 'b']);
});

test('an edited line keeps its word times when the words are the same, else shares the time out', () => {
  const old = [{ w: 'a', start: 1, end: 1.5 }, { w: 'b', start: 1.5, end: 2 }];
  assert.deepEqual(respreadWords('a b', 1, 2, old), old);
  const re = respreadWords('a longer b', 1, 2, old);
  assert.equal(re.length, 3); assert.equal(re[0].start, 1); assert.ok(re[2].end <= 2 && re[1].end - re[1].start > re[0].end - re[0].start, 'longer words get more time');
  assert.deepEqual(respreadWords('  ', 0, 1), []);
});

test('language and direction: script detection, RTL languages, code parsing', () => {
  assert.equal(scriptLang('یہ ایک جملہ ہے'), 'ur'); assert.equal(scriptLang('هذا نص'), 'ar'); assert.equal(scriptLang('hello'), null);
  assert.equal(isRtl('ur'), true); assert.equal(isRtl('en'), false); assert.equal(isRtl(null, 'مرحبا'), true);
  assert.equal(langCode('ur-PK'), 'ur'); assert.equal(langCode('EN_us'), 'en'); assert.equal(langCode('../x'), null);
});

test('caption style: brand values checked, Urdu gets Nastaliq fallbacks and more line height, bad values ignored', () => {
  const s = captionStyle({ font: 'Inter', size: 70, color: '#fff', highlight: 'red;}', box: 'line', maxChars: 26, wordsPerLine: 4, fallback: ['Jameel Noori Nastaleeq', 'x"y'] }, 'ur');
  assert.equal(s.size, 70); assert.equal(s.color, '#fff'); assert.equal(s.highlight, '#ffd23d', 'an unsafe colour falls back'); assert.equal(s.box, 'line'); assert.equal(s.maxChars, 26); assert.equal(s.wordsPerLine, 4);
  assert.deepEqual(s.families.slice(0, 3), ['Inter', 'Jameel Noori Nastaleeq', 'Noto Nastaliq Urdu']);
  assert.ok(!s.families.some(f => /"/.test(f)));
  assert.equal(s.lineHeight, 2.1); assert.deepEqual(s.googleFamilies, ['Inter', 'Noto Nastaliq Urdu']);
  assert.match(s.fontFamily, /^"Inter", "Jameel Noori Nastaleeq", "Noto Nastaliq Urdu".*serif$/);
  assert.equal(captionStyle(null, 'en').lineHeight, 1.3); assert.equal(captionStyle({ size: 9999 }).size, 64);
  assert.equal(fontsHref(['Noto Nastaliq Urdu']), 'https://fonts.googleapis.com/css2?family=Noto+Nastaliq+Urdu:wght@400;700&display=block');
  assert.equal(fontsHref(['bad"name']), null);
});

test('safe areas: from the platform masks of zones.json and the brand margins, per frame shape', () => {
  assert.deepEqual(insetsOf([{ x: 0, y: 0, w: 1, h: 0.125 }, { x: 0.86, y: 0.42, w: 0.14, h: 0.37 }, { x: 0, y: 0.79, w: 1, h: 0.21 }]), { top: 0.125, right: 0.14, bottom: 0.21, left: 0 });
  assert.deepEqual(insetsOf([{ x: 0, y: 0.9, w: 0.12, h: 0.1 }]), { top: 0, right: 0, bottom: 0.1, left: 0 }, 'a corner icon costs the cheaper side');
  const z = { platforms: [{ id: 'ig-reels', aspect: '9:16', unsafe: [{ x: 0, y: 0.8, w: 1, h: 0.2 }] }] };
  const s = safeAreas({ bottom: 0.3, left: 0.5 }, null, z), reel = s.find(x => x.shape === '9:16');
  assert.equal(reel.bottom, 0.3, 'the brand margin wins when larger'); assert.equal(reel.left, 0.04, 'an out-of-range margin is ignored (minimum 4 %)'); assert.equal(reel.platform, 'ig-reels');
  assert.equal(s.length, 4);
});

test('readCaptions: edited captions.json first, else voice/words.json grouped with the brand style; language from voice.json', () => {
  const film = scratch('read'), meta = path.join(film, '.takeloop');
  assert.equal(readCaptions(film).ok, false);
  write(path.join(film, 'voice', 'words.json'), UR);
  write(path.join(meta, 'voice.json'), { current: 'voiceover', takes: { voiceover: { lang: 'ur' } } });
  let c = readCaptions(film, { metaDir: meta, brandStyle: { wordsPerLine: 3 } });
  assert.equal(c.ok, true); assert.equal(c.source, 'voice/words.json'); assert.equal(c.lang, 'ur'); assert.equal(c.dir, 'rtl'); assert.equal(c.edited, false);
  assert.deepEqual(c.lines.map(l => l.text), ['یہ ایک سادہ', 'جملہ ہے۔', 'آج موسم اچھا', 'ہے']);
  c = saveCaptions(film, [{ text: 'یہ ایک سادہ', start: 0, end: 1 }, { text: 'نیا متن', start: 1.1, end: 1.8 }], { metaDir: meta, brandStyle: { wordsPerLine: 3 } });
  assert.equal(c.source, 'voice/captions.json'); assert.equal(c.edited, true); assert.deepEqual(c.lines.map(l => l.text), ['یہ ایک سادہ', 'نیا متن']);
  assert.deepEqual(c.lines[0].words.map(w => [w.w, w.start]), [['یہ', 0], ['ایک', 0.3], ['سادہ', 0.6]], 'an unchanged line keeps its word times');
  assert.equal(c.lines[1].words.length, 2);
  const saved = JSON.parse(fs.readFileSync(path.join(film, 'voice', 'captions.json'), 'utf8'));
  assert.equal(saved.lang, 'ur'); assert.equal(saved.edited, true);
  assert.throws(() => saveCaptions(film, [{ text: '', start: 0, end: 1 }, { text: 'x', start: 2, end: 1 }]), e => e.code === 400 && /line 1/.test(e.message) && /line 2/.test(e.message));
  assert.throws(() => saveCaptions(film, 'no'), e => e.code === 400);
  // overlapping lines are refused (both named), never shortened silently
  assert.throws(() => saveCaptions(film, [{ text: 'b', start: 1, end: 3 }, { text: 'a', start: 0, end: 1.5 }], { metaDir: meta }), e => e.code === 400 && /line 1 \(0–1\.5 s, "a"\) overlaps line 2 \(1–3 s, "b"\)/.test(e.message));
  c = saveCaptions(film, [{ text: 'b', start: 1, end: 3 }, { text: 'a', start: 0, end: 1 }], { metaDir: meta });
  assert.deepEqual(c.lines.map(l => [l.text, l.start, l.end]), [['a', 0, 1], ['b', 1, 3]]);
  c = resetCaptions(film, { metaDir: meta });
  assert.equal(c.source, 'voice/words.json'); assert.equal(fs.existsSync(path.join(film, 'voice', 'captions.json')), false);
  assert.deepEqual(captionCuesOf(c.lines)[0], [0, 1.7, 'یہ ایک سادہ جملہ ہے۔']);
});

test('the page gets window.__captions and the runtime inline (live preview, HyperFrames render); off with project.json captions:false', () => {
  const film = scratch('page');
  write(path.join(film, 'voice', 'words.json'), UR);
  assert.equal(captionsForPage(film, { meta: { captions: false } }), null);
  const c = captionsForPage(film, { meta: { lang: 'ur' }, brand: { captionStyle: { size: 60 }, safeMargins: { bottom: 0.2 } } });
  assert.equal(c.dir, 'rtl'); assert.equal(c.lines.length, 2); assert.equal(c.style.size, 60); assert.match(c.fontsHref, /Noto\+Nastaliq\+Urdu/);
  assert.ok(c.safe.every(s => s.bottom >= 0.2));
  const d = filmData(film, { lang: 'ur' }, { env: {} });
  assert.equal(d.captions.lang, 'ur');
  const html = dataHtml('<html><head><title>x</title></head><body></body></html>', d);
  assert.match(html, /<script data-takeloop="data">window\.__captions=\{/);
  assert.match(html, /<script data-takeloop="captions">\/\* captions\.js/);
  assert.ok(html.indexOf('data-takeloop="captions"') < html.indexOf('<title>'), 'before any script of the page');
  assert.ok(!/<\/script/i.test(runtimeSource()), 'the inlined runtime cannot close its own tag');
  assert.equal(dataHtml('<html></html>', { brand: null, vars: null, captions: null }), '<html></html>');
});

// ---------- the runtime (engine-hooks/captions.js) in a sandbox: a fake window, document and canvas
function sandbox({ captions, canvas = true, hf = false }) {
  const calls = [];
  const ctx = { canvas: { width: 1080, height: 1920 }, font: '', direction: 'ltr', textAlign: 'left', textBaseline: 'alphabetic', fillStyle: '', save() { }, restore() { }, setTransform() { }, beginPath() { }, moveTo(x, y) { calls.push({ op: 'pt', x, y }); }, lineTo(x, y) { calls.push({ op: 'pt', x, y }); }, quadraticCurveTo(a, b, x, y) { calls.push({ op: 'pt', x, y }); }, closePath() { }, fill() { calls.push({ op: 'fill', style: this.fillStyle }); }, strokeText() { },
    measureText: s => ({ width: [...String(s)].length * 20 }), fillText(t, x, y) { calls.push({ op: 'text', t, x, y, align: this.textAlign, dir: this.direction, color: this.fillStyle }); } };
  const cv = { id: 'c', width: 1080, height: 1920, getContext: () => ctx };
  const body = { children: [], appendChild(n) { this.children.push(n); n.isConnected = true; } };
  const document = { body, head: { appendChild() { } }, documentElement: {}, fonts: null, readyState: 'complete',
    getElementById: id => id === 'c' && canvas ? cv : null, getElementsByTagName: () => canvas ? [cv] : [], querySelector: s => hf && s === '[data-composition-id]' ? { getAttribute: a => ({ 'data-width': '1080', 'data-height': '1920' })[a] } : null,
    createElement: () => ({ style: {}, setAttribute() { }, isConnected: false, innerHTML: '' }), addEventListener() { } };
  const win = { __captions: captions, console, setTimeout: () => 0, Promise };
  win.window = win;
  vm.createContext(win); win.document = document;
  vm.runInContext(runtimeSource(), win);
  return { win, calls, body };
}
const CAP = { lang: 'ur', dir: 'rtl', lines: buildLines(UR), style: captionStyle(null, 'ur'), fontsHref: null, safe: safeAreas(null) };

test('runtime: renderOut is wrapped; the caption of second t is drawn on the canvas, RTL rows from the right, current word highlighted', () => {
  const { win, calls } = sandbox({ captions: CAP });
  assert.equal(win.TLCaptions.active, true);
  let drew = 0; win.renderOut = t => { drew++; };
  assert.equal(win.READY, undefined);
  win.READY = true; assert.equal(win.READY, true, 'no font to wait for: READY passes through');
  win.renderOut(0.7);
  assert.equal(drew, 1);
  const texts = calls.filter(c => c.op === 'text');
  assert.deepEqual(texts.map(c => c.t), ['یہ', 'ایک', 'سادہ', 'جملہ', 'ہے۔']);
  for (let i = 1; i < texts.length; i++) assert.ok(texts[i].x < texts[i - 1].x, 'each next word sits left of the one before');
  assert.ok(texts.every(c => c.align === 'right' && c.dir === 'rtl'));
  assert.equal(texts[2].color, CAP.style.highlight, 'the word being spoken (0.6-1.0 s) is highlighted'); assert.equal(texts[0].color, CAP.style.color);
  assert.ok(calls.some(c => c.op === 'fill' && c.style === CAP.style.background), 'a plate behind the caption');
  const yBottom = texts[0].y; assert.ok(yBottom < 1920 * (1 - 0.21) && yBottom > 1920 * 0.6, 'inside the 9:16 safe area, near its bottom');
  calls.length = 0; win.renderOut(2.0);
  assert.equal(calls.filter(c => c.op === 'text').length, 0, 'between lines nothing is drawn');
  win.TL_CAPTIONS_MANUAL = true; win.renderOut(0.7);
  assert.equal(calls.filter(c => c.op === 'text').length, 0, 'manual mode leaves drawing to the film');
  assert.equal(win.TLCaptions.lineAt(3).text, 'آج موسم اچھا ہے'); assert.equal(win.TLCaptions.wordAt(win.TLCaptions.lineAt(3), 3), 1);
});

test('runtime: a HyperFrames page gets a DOM overlay with dir=rtl, set before renderOutAsync; READY waits for the caption font', async () => {
  const { win, body } = sandbox({ captions: { ...CAP, fontsHref: 'https://fonts.googleapis.com/css2?family=Noto+Nastaliq+Urdu' }, canvas: false, hf: true });
  win.READY = true; assert.equal(win.READY, false, 'the caption font is not loaded yet');
  let seen = null; win.renderOutAsync = async t => { seen = body.children[0]?.innerHTML; return t; };
  await win.renderOutAsync(3.2);
  assert.match(seen, /موسم/); assert.match(seen, /<span style="color:#ffd23d">اچھا<\/span>/);
  const box = body.children[0]; assert.match(box.style.cssText, /position:fixed/);
  const { win: w2 } = sandbox({ captions: { ...CAP, lines: [] } });
  assert.equal(w2.TLCaptions.active, false);
});

test('a film\'s own root words.json gets no automatic captions unless project.json opts in (older films keep their look)', () => {
  const film = scratch('root-words');
  write(path.join(film, 'words.json'), UR);
  assert.equal(readCaptions(film).ok, false);
  assert.equal(filmData(film, {}, { env: {} }).captions, null);
  assert.equal(readCaptions(film, { meta: { captions: true } }).source, 'words.json');
  assert.equal(filmData(film, { captions: true }, { env: {} }).captions.lines.length, 2);
  write(path.join(film, 'voice', 'words.json'), UR.slice(0, 2));
  assert.equal(readCaptions(film).source, 'voice/words.json', 'the voice folder needs no opt-in');
});

// ---------- review fixes
test('the caption language comes from the current take in voice.json, also for Urdu text without Urdu-only letters', () => {
  const film = scratch('take-lang'), meta = path.join(film, '.takeloop');
  write(path.join(film, 'voice', 'words.json'), [{ w: 'سب', start: 0, end: 0.4 }, { w: 'کو', start: 0.4, end: 0.7 }, { w: 'سلام', start: 0.7, end: 1.2 }]);
  write(path.join(meta, 'voice.json'), { current: 'voiceover', takes: { voiceover: { lang: 'ur', voice: 'ur-PK-UzmaNeural' } } });
  const c = captionsForPage(film, { meta: {}, metaDir: meta });
  assert.equal(c.lang, 'ur'); assert.equal(c.style.families[0], 'Noto Nastaliq Urdu'); assert.equal(c.style.lineHeight, 2.1);
  write(path.join(meta, 'voice.json'), { current: null, takes: { a: { lang: 'en' }, b: { alignLang: 'ur' } } });
  assert.equal(readCaptions(film, { metaDir: meta }).lang, 'ur', 'no current take: the last take');
  assert.equal(filmData(film, {}, { env: {} }).captions.lang, 'ur', 'the page data (live preview, render) reads it too');
});

test('script detection: Persian/Urdu letters are never Arabic; the main script decides; the language decides the direction', () => {
  assert.equal(scriptLang('سب کو سلام'), 'ur', 'ک is not an Arabic letter');
  assert.equal(scriptLang('سلام به همه، چطورید'), 'fa');
  assert.equal(scriptLang('مرحبا بكم'), 'ar');
  assert.equal(scriptLang('We met Ahmed (أحمد) in Lahore today'), null, 'an English line with one Arabic name stays English');
  assert.equal(isRtl(null, 'We met Ahmed (أحمد) in Lahore today'), false);
  assert.equal(isRtl('en', 'سب کو سلام'), false, 'a known language decides');
  assert.equal(isRtl(null, 'سب کو سلام اور خوش آمدید، OK'), true, 'mostly Urdu with one English word');
});

test('saving captions: a time edit that overlaps the next line is refused with both lines named; untouched lines never block a save', () => {
  const film = scratch('overlap'), meta = path.join(film, '.takeloop');
  write(path.join(film, 'voice', 'captions.json'), { version: 1, edited: true, lines: [{ text: 'one two three', start: 0, end: 0.9 }, { text: 'four five', start: 0.9, end: 2 }, { text: 'six', start: 1.98, end: 3 }, { text: 'seven', start: 3.5, end: 4.5 }, { text: 'eight', start: 4.2, end: 5 }] });
  const cur = readCaptions(film, { metaDir: meta }).lines.map(l => ({ text: l.text, start: l.start, end: l.end }));
  const edit = (i, patch) => cur.map((l, k) => k === i ? { ...l, ...patch } : l);
  assert.throws(() => saveCaptions(film, edit(0, { end: 1.5 }), { metaDir: meta }), e => e.code === 400 && /line 1 .* overlaps line 2/.test(e.message));
  assert.throws(() => saveCaptions(film, edit(1, { start: 0.5 }), { metaDir: meta }), e => e.code === 400 && /overlaps/.test(e.message), 'line 1 is never squeezed');
  assert.deepEqual(readCaptions(film, { metaDir: meta }).lines[0].end, 0.9, 'nothing was saved');
  // lines 2 and 3 overlap by 0.02 s and nobody edited them: a text edit of line 1 still saves
  const ok = saveCaptions(film, edit(0, { text: 'one 2 three' }), { metaDir: meta });
  assert.equal(ok.lines[0].text, 'one 2 three'); assert.equal(ok.lines[1].end, 1.98);
  assert.equal(ok.lines[3].end, 4.2, 'an overlap nobody edited (a hand-written file) never blocks a save');
  // an edited line far longer than the caption style allows is refused (it would not fit the safe area)
  assert.throws(() => saveCaptions(film, edit(0, { text: 'word '.repeat(40) }), { metaDir: meta }), e => e.code === 400 && /longer than 128 characters/.test(e.message));
  assert.equal(maxLineChars(32), 128); assert.equal(maxLineChars(120), 300);
});

test('editing one word of a line keeps the real times of the other words; only the changed span is shared out', () => {
  const old = [{ w: 'آج', start: 0, end: 0.48 }, { w: 'موسم', start: 0.5, end: 0.9 }, { w: 'اچھا', start: 0.95, end: 1.3 }, { w: 'ہے', start: 1.35, end: 1.6 }];
  const re = respreadWords('آج موسم خوشگوار ہے', 0, 1.6, old);
  assert.deepEqual(re.map(w => [w.w, w.start, w.end]).filter(x => x[0] !== 'خوشگوار'), [['آج', 0, 0.48], ['موسم', 0.5, 0.9], ['ہے', 1.35, 1.6]]);
  const nw = re.find(w => w.w === 'خوشگوار'); assert.ok(nw.start >= 0.9 && nw.end <= 1.35, 'the new word sits in the gap it replaced');
  const ins = respreadWords('آج موسم بہت اچھا ہے', 0, 1.6, old);
  assert.equal(ins.length, 5); assert.deepEqual(ins[0], { w: 'آج', start: 0, end: 0.48 }); assert.deepEqual(ins[4], { w: 'ہے', start: 1.35, end: 1.6 });
  for (let i = 1; i < ins.length; i++) assert.ok(ins[i].start >= ins[i - 1].start, 'in order');
  // a line saved with one word changed keeps the others' times from words.json
  const film = scratch('lcs');
  write(path.join(film, 'voice', 'words.json'), old);
  const c = saveCaptions(film, [{ text: 'آج موسم خوشگوار ہے', start: 0, end: 1.6 }]);
  assert.deepEqual(c.lines[0].words[0], { w: 'آج', start: 0, end: 0.48 });
});

const LONG = Array.from({ length: 140 }, (_, i) => ({ w: 'لفظ', start: 1.8 + i * 0.005, end: 1.8 + (i + 1) * 0.005 }));
test('runtime: a long caption line stays inside the safe area in 9:16 and 1:1 (smaller font, then the rows around the spoken word)', () => {
  const caps = { ...CAP, lines: [{ text: LONG.map(w => w.w).join(' '), start: 1.8, end: 2.6, words: LONG }] };
  for (const [w, h] of [[1080, 1920], [1080, 1080]]) {
    const { win, calls } = sandbox({ captions: caps });
    const g = win.document.getElementById('c').getContext('2d');
    assert.equal(win.TLCaptions.draw(g, 2.2, w, h), true);
    const area = win.TLCaptions.safeRect(w, h), ys = calls.filter(c => c.op === 'text').map(c => c.y);
    assert.ok(ys.length > 0);
    assert.ok(Math.min(...ys) >= area.y && Math.max(...ys) <= area.y + area.h, `${w}x${h}: rows ${Math.min(...ys)}..${Math.max(...ys)} inside ${area.y}..${area.y + area.h}`);
  }
  // without the highlight the rows shown still follow the spoken word
  const named = LONG.map((x, i) => ({ ...x, w: 'لفظ' + 'ابجد'[i % 4] + i }));
  const { win, calls } = sandbox({ captions: { ...CAP, lines: [{ text: named.map(x => x.w).join(' '), start: 1.8, end: 2.6, words: named }] } });
  win.TL_CAPTIONS_STYLE = { highlightWord: false };
  const g = win.document.getElementById('c').getContext('2d');
  win.TLCaptions.draw(g, 2.599, 1080, 1080);
  const drawn = calls.filter(c => c.op === 'text');
  assert.ok(drawn.some(c => c.t === named[139].w), 'the row of the word being spoken is drawn');
  assert.ok(!drawn.some(c => c.color === CAP.style.highlight), 'nothing highlighted');
});

test('runtime: a Latin phrase inside a right-to-left line keeps its own word order on the canvas', () => {
  const words = [['ہم', 0.9, 1.0], ['Take', 1.0, 1.1], ['Loop', 1.1, 1.2], ['استعمال', 1.2, 1.4], ['کرتے', 1.4, 1.6], ['ہیں', 1.6, 1.8]].map(([w, start, end]) => ({ w, start, end }));
  const { win, calls } = sandbox({ captions: { ...CAP, lines: [{ text: words.map(x => x.w).join(' '), start: 0.9, end: 1.8, words }] } });
  win.renderOut = () => { }; win.renderOut(1.3);
  const t = Object.fromEntries(calls.filter(c => c.op === 'text').map(c => [c.t, c]));
  const left = c => c.align === 'right' ? c.x - c.t.length * 20 : c.x, right = c => left(c) + c.t.length * 20;
  assert.ok(right(t.Take) < left(t.Loop), '"Take Loop" reads left to right');
  assert.ok(right(t.Loop) < left(t['ہم']) && right(t['استعمال']) < left(t.Take), 'the phrase sits where it is spoken: after ہم, before استعمال (right to left)');
  assert.equal(t.Take.dir, 'ltr'); assert.equal(t['ہم'].dir, 'rtl');
});

// ---------- second review
test('a sentence broken by length ends on no orphan: a short last line takes words from the line before, or joins it', () => {
  // synthetic Urdu ("the weather is very good today and we are going to the park."), about 0.265 s a word
  const words = 'آج موسم بہت اچھا ہے اور ہم پارک جا رہے ہیں'.split(' ').map((w, i) => ({ w, start: i * 0.265, end: (i + 1) * 0.265 }));
  const lines = buildLines(words);
  assert.equal(lines.length, 2);
  for (const l of lines) assert.ok(l.text.length <= 32 && l.words.length >= 3 && l.end - l.start >= 0.75, `"${l.text}" ${l.start}-${l.end}`);
  assert.deepEqual(lines.flatMap(l => l.words.map(w => w.w)), words.map(w => w.w), 'every word once, in order');
  assert.equal(lines[1].start, lines[0].words.at(-1).end, 'the times follow the words');
  // a tail that fits with a small margin joins the line before
  const join = buildLines('one two three four five six seven end'.split(' ').map((w, i) => ({ w, start: i * 0.3, end: (i + 1) * 0.3 })), { maxChars: 32 });
  assert.deepEqual(join.map(l => l.text), ['one two three four five six seven end']);
  // never across a pause or a sentence end
  const pause = buildLines([{ w: 'Hello', start: 0, end: 0.5 }, { w: 'there', start: 0.5, end: 1 }, { w: 'you', start: 2, end: 2.3 }]);
  assert.deepEqual(pause.map(l => l.text), ['Hello there', 'you']);
});

test('readCaptions puts a hand-written captions.json in time order and ends an overlapping line where the next starts', () => {
  const film = scratch('unsorted');
  write(path.join(film, 'voice', 'captions.json'), { version: 1, edited: true, lines: [{ text: 'three', start: 4, end: 5 }, { text: 'one', start: 0, end: 2.5 }, { text: 'two', start: 2, end: 3 }] });
  const c = readCaptions(film);
  assert.deepEqual(c.lines.map(l => [l.text, l.start, l.end]), [['one', 0, 2], ['two', 2, 3], ['three', 4, 5]]);
  assert.ok(c.lines[0].words.every(w => w.end <= 2));
  assert.deepEqual(captionCuesOf(c.lines).map(q => q[2]), ['one', 'two', 'three'], 'the .srt cues in order');
  // the page finds the line of second t
  const { win } = sandbox({ captions: { ...CAP, lines: c.lines } });
  assert.equal(win.TLCaptions.lineAt(2.5).text, 'two'); assert.equal(win.TLCaptions.lineAt(0.5).text, 'one'); assert.equal(win.TLCaptions.lineAt(4.2).text, 'three');
});

test('captions grouped from words.json speak the language of the audio they were heard from, not the current take\'s', () => {
  const film = scratch('words-of'), meta = path.join(film, '.takeloop');
  write(path.join(film, 'voice', 'words.json'), [{ w: 'आज', start: 0, end: 0.4 }, { w: 'मौसम', start: 0.4, end: 0.9 }]);
  write(path.join(meta, 'voice.json'), { current: 'voiceover', takes: { voiceover: { file: 'voice/voiceover.mp3', lang: 'ur' } }, wordsOf: { audio: 'voice/mine.mp3', lang: 'hi' } });
  let c = readCaptions(film, { metaDir: meta });
  assert.equal(c.lang, 'hi'); assert.equal(c.dir, 'ltr');
  // words of the take itself: the take's language
  write(path.join(meta, 'voice.json'), { current: 'voiceover', takes: { voiceover: { file: 'voice/voiceover.mp3', lang: 'ur' } }, wordsOf: { audio: 'voice/voiceover.mp3' } });
  c = readCaptions(film, { metaDir: meta }); assert.equal(c.lang, 'ur');
  // an edited captions.json keeps its own language
  write(path.join(film, 'voice', 'captions.json'), { version: 1, lang: 'en', edited: true, lines: [{ text: 'hi', start: 0, end: 1 }] });
  assert.equal(readCaptions(film, { metaDir: meta }).lang, 'en');
});

test('the Captions row: a text-only edit of a line with millisecond times keeps its times and saves', () => {
  const film = scratch('ms-times'), meta = path.join(film, '.takeloop');
  // what tl_voice align with offset 0.125 makes
  write(path.join(film, 'voice', 'words.json'), [['یہ', 0.125, 0.6], ['ایک', 0.6, 1.2], ['سادہ', 1.2, 1.8], ['جملہ', 1.8, 2.505], ['آج', 2.505, 2.8], ['ہے', 2.8, 3.045]].map(([w, start, end]) => ({ w, start, end })));
  const lines = saveCaptions(film, [{ text: 'یہ ایک سادہ جملہ', start: 0.125, end: 2.505 }, { text: 'آج ہے', start: 2.505, end: 3.045 }], { metaDir: meta }).lines;
  const l = lines[0];
  // the editor's inputs show String(l.start) / String(l.end); only the text changed
  const next = editedLines(lines, 0, { text: 'یہ ایک اچھا جملہ', start: +String(l.start), end: +String(l.end) });
  assert.deepEqual(next[0], { text: 'یہ ایک اچھا جملہ', start: 0.125, end: 2.505 });
  const saved = saveCaptions(film, next, { metaDir: meta });
  assert.deepEqual(saved.lines.map(x => [x.text, x.start, x.end]), [['یہ ایک اچھا جملہ', 0.125, 2.505], ['آج ہے', 2.505, 3.045]]);
  // a field showing the time to the hundredth (2.51 for 2.505) is the same time; a real change is kept to the millisecond
  assert.equal(editedLines(lines, 0, { end: 2.51 })[0].end, 2.505);
  assert.equal(editedLines(lines, 0, { end: 2.4 })[0].end, 2.4);
});

const pts = calls => calls.filter(c => c.op === 'pt');
const edgesOf = c => { const n = [...c.t].length * 20, l = c.align === 'right' ? c.x - n : c.x; return [l, l + n]; };
test('runtime: one word wider than the safe area (a long URL) is cut into pieces; the block and its plate stay inside, 9:16 and 1:1', () => {
  const text = 'ہم Take Loop 2024 میں استعمال کرتے ہیں اور https://example.com/a-very-long-path-segment-here دیکھیں';
  const words = text.split(' ').map((w, i) => ({ w, start: 3 + i * 0.1, end: 3 + (i + 1) * 0.1 }));
  for (const [w, h] of [[1080, 1920], [1080, 1080]]) {
    const { win, calls } = sandbox({ captions: { ...CAP, lines: [{ text, start: 3, end: 4.2, words }] } });
    const g = win.document.getElementById('c').getContext('2d');
    assert.equal(win.TLCaptions.draw(g, 3.95, w, h), true);
    const area = win.TLCaptions.safeRect(w, h), drawn = calls.filter(c => c.op === 'text');
    for (const c of drawn) { const [l, r] = edgesOf(c); assert.ok(l >= area.x - 0.01 && r <= area.x + area.w + 0.01, `${w}x${h}: "${c.t}" ${l}..${r} inside ${area.x}..${area.x + area.w}`); }
    const xs = pts(calls).map(p => p.x);
    assert.ok(Math.min(...xs) >= area.x - 0.01 && Math.max(...xs) <= area.x + area.w + 0.01, `${w}x${h}: the plate ${Math.min(...xs)}..${Math.max(...xs)}`);
    const url = drawn.filter(c => /example|segment|https/.test(c.t));
    assert.ok(url.length >= 2, 'the URL is drawn in pieces'); assert.ok(url.every(c => c.color === CAP.style.highlight), 'every piece is the spoken word');
  }
});

test('runtime: signs stuck to a Latin word in a right-to-left line sit where the browser puts them (left of the word)', () => {
  const text = 'یہ ہے TakeLoop۔ اور Take Loop، بہت اچھا Take, Loop';
  const words = text.split(' ').map((w, i) => ({ w, start: 1 + i * 0.1, end: 1 + (i + 1) * 0.1 }));
  const { win, calls } = sandbox({ captions: { ...CAP, lines: [{ text, start: 1, end: 2.2, words }] } });
  win.TLCaptions.draw(win.document.getElementById('c').getContext('2d'), 1.05, 1080, 1080);
  const drawn = calls.filter(c => c.op === 'text'), L = c => edgesOf(c)[0], R = c => edgesOf(c)[1];
  const at = t => { const c = drawn.find(d => d.t === t); assert.ok(c, 'drawn: ' + t + ' in ' + drawn.map(d => d.t).join('|')); return c; };
  const stop = at('۔'), comma = at('،');
  assert.equal(stop.dir, 'rtl'); assert.equal(at('TakeLoop').dir, 'ltr');
  assert.ok(Math.abs(R(stop) - L(at('TakeLoop'))) < 0.01, '۔ is glued to the left of TakeLoop');
  assert.ok(R(at('اور')) < L(stop), 'and اور follows it to the left');
  assert.ok(drawn.some(d => d.t === 'Take' && Math.abs(L(d) - R(comma)) < 0.01), '، is glued to the left edge of the run "Take Loop" (its Take)');
  assert.ok(R(at('بہت')) < L(comma));
  assert.ok(drawn.some(d => d.t === 'Take,' && d.dir === 'ltr'), 'a comma between two Latin words stays inside the Latin run');
});

test('runtime: a canvas film that declares "function renderOut(t)" in a classic script still gets its captions', () => {
  const { win, calls } = sandbox({ captions: CAP });
  let drew = 0;
  // what V8 does for a top-level function declaration over a configurable accessor: a plain writable data property
  Object.defineProperty(win, 'renderOut', { value: function renderOut() { drew++; }, writable: true, enumerable: true, configurable: false });
  assert.equal(win.renderOut.__tlCaptions, undefined, 'the trap was replaced');
  win.READY = true; assert.equal(win.READY, true, 'reading READY wraps it');
  win.renderOut(0.7);
  assert.equal(drew, 1); assert.ok(calls.some(c => c.op === 'text'), 'the caption is drawn');
  // the same through a real function declaration in the page's context
  const s2 = sandbox({ captions: CAP });
  vm.runInContext('var n = 0; function renderOut(t) { n++; }', s2.win);
  void s2.win.READY;
  s2.win.renderOut(0.7);
  assert.ok(s2.calls.some(c => c.op === 'text'));
});
