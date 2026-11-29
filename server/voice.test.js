import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyPronounce, parseRate, normWord, tokens, similarity, alignWords, pronunciationReport, langOfVoice } from './voice/text.js';
import { edgeProvider, piperProvider, kokoroProvider, elevenProvider, edgeArgs, EDGE_VOICES } from './voice/providers.js';
import { createVoice, createSecrets, readVoiceMeta, recordSource, runCmd, mdToText } from './voice/index.js';
import { voiceSettings } from './voice/settings.js';
import { pronunciationItem } from './check.js';
import { voiceTools, voiceText, captionsText } from './tools-voice.js';
import { z } from 'zod';
import { config, saveConfig } from './config.js';

const root = path.resolve(import.meta.dirname, '..');
const scratch = name => { const d = path.join(root, '.test-tmp', 'voice', name + '-' + process.pid + '-' + Math.random().toString(36).slice(2, 7)); fs.mkdirSync(d, { recursive: true }); return d; };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
const SCRIPT = 'یہ ایک سادہ جملہ ہے۔ آج موسم اچھا ہے۔';   // synthetic: "this is a simple sentence. the weather is good today."
const HEARD = [['یہ', 0, 0.3, 0.9], ['ایک', 0.3, 0.6, 0.9], ['سادہ', 0.6, 1, 0.8], ['جملہ', 1, 1.4, 0.9], ['ہے', 1.4, 1.6, 0.9], ['آج', 2, 2.3, 0.9], ['موسم', 2.3, 2.7, 0.9], ['اچھا', 2.7, 3, 0.9], ['ہے', 3, 3.2, 0.9]].map(([w, start, end, p]) => ({ w, start, end, p }));

// ---------- text helpers
test('pronounce list: whole words of any script, case-insensitive, longest first, counted', () => {
  const r = applyPronounce('TakeLoop Pro is not TakeLoop. takeloop! MyTakeLoop stays.', { TakeLoop: 'take loop', 'TakeLoop Pro': 'take loop pro', empty: '' });
  assert.equal(r.text, 'take loop pro is not take loop. take loop! MyTakeLoop stays.');
  assert.deepEqual(r.applied, [{ word: 'TakeLoop Pro', spelling: 'take loop pro', count: 1, at: [0] }, { word: 'TakeLoop', spelling: 'take loop', count: 2, at: [21, 32] }]);
  const u = applyPronounce('کراچی میں کراچیوں', { 'کراچی': 'کرا چی' });
  assert.equal(u.text, 'کرا چی میں کراچیوں', 'a longer Urdu word is not touched');
  assert.equal(applyPronounce('x', null).text, 'x');
});

test('rate: default +0 %, clamped to 0..+5 % unless any rate is allowed; edge-tts form', () => {
  assert.deepEqual(parseRate(undefined), { pct: 0, clamped: false, edge: '+0%' });
  assert.equal(parseRate('+3%').edge, '+3%'); assert.equal(parseRate(' 4 % ').pct, 4);
  assert.deepEqual(parseRate(12), { pct: 5, clamped: true, edge: '+5%' }); assert.equal(parseRate(-10).edge, '+0%');
  assert.equal(parseRate('-20%', { allowAny: true }).edge, '-20%'); assert.equal(parseRate(500, { allowAny: true }).pct, 100);
  assert.throws(() => parseRate('fast'), e => e.code === 400);
});

test('normalising: Unicode, case, punctuation, Arabic-script diacritics, letter variants, ZWNJ, digits', () => {
  assert.equal(normWord('Hello,'), 'hello');
  assert.equal(normWord('كِتابٌ،'), normWord('کتاب'), 'Arabic kaf/yeh forms and harakat fold to the Urdu word');
  assert.equal(normWord('ہے'), normWord('هے')); assert.equal(normWord('ھ'), normWord('ہ'));
  assert.equal(normWord('می\u200Cں'), normWord('میں')); assert.equal(normWord('ـکـ'), 'ک');
  assert.equal(normWord('۲۰۲۶'), '2026'); assert.equal(normWord('٣'), '3');
  assert.deepEqual(tokens('  یہ، جملہ ۔ '), [{ raw: 'یہ', norm: 'یه' }, { raw: 'جملہ', norm: 'جمله' }]);
  assert.equal(similarity('abc', 'abc'), 1); assert.equal(similarity('abcd', 'abxd'), 0.75); assert.equal(similarity('', 'a'), 0);
});

test('alignment: missing, changed and extra words; one word heard as two (and two as one) still matches', () => {
  const E = tokens('one two three four'), H = ['one', 'tree', 'four', 'five'].map(w => ({ w, start: 0, end: 1 }));
  assert.deepEqual(alignWords(E, H).map(o => o.type), ['ok', 'missing', 'close', 'ok', 'extra']);
  const split = alignWords(tokens('کیلئے آج'), [{ w: 'کی' }, { w: 'لئے' }, { w: 'آج' }]);
  assert.deepEqual(split.map(o => o.type), ['ok', 'ok'], 'a compound heard as two words');
  const join = alignWords(tokens('کے لیے'), [{ w: 'کےلیے' }]);
  assert.deepEqual(join.map(o => o.type), ['ok']);
});

test('the pronunciation report flags a mis-spoken word and a missing word with their times, and suggests the pronounce list', () => {
  const ok = pronunciationReport(SCRIPT, HEARD);
  assert.equal(ok.flags.length, 0); assert.equal(ok.score, 1); assert.equal(ok.words, 9);
  // the script says بادل ("cloud") where the voice said موسم: changed at 2.3 s; and a word the voice never said
  const r = pronunciationReport('یہ ایک سادہ جملہ ہے۔ آج بادل اچھا ہے۔ ختم', HEARD, { pronounce: { 'بادل': 'با دل' } });
  const changed = r.flags.find(f => f.type === 'changed'), missing = r.flags.find(f => f.type === 'missing');
  assert.equal(changed.word, 'بادل'); assert.equal(changed.heard, 'موسم'); assert.equal(changed.t, 2.3);
  assert.match(changed.suggest, /already in the brand's pronounce list/);
  assert.equal(missing.word, 'ختم'); assert.equal(missing.t, 3.2, 'a missing word at the end gets the last heard time');
  assert.match(missing.suggest, /add to brand\.json "pronounce"/);
  const low = pronunciationReport('a b', [{ w: 'a', start: 0, end: 1, p: 0.9 }, { w: 'b', start: 1, end: 2, p: 0.2 }]);
  assert.deepEqual(low.flags.map(f => [f.type, f.word, f.t, f.p]), [['unclear', 'b', 1, 0.2]]);
});

test('the language of a voice name', () => {
  assert.equal(langOfVoice('ur-PK-UzmaNeural'), 'ur'); assert.equal(langOfVoice('en_US-lessac-medium'), 'en'); assert.equal(langOfVoice('af_heart'), 'en'); assert.equal(langOfVoice('hm_omega'), 'hi'); assert.equal(langOfVoice('Rachel'), null);
});

test('settings: known providers and models only, voices per language checked', () => {
  assert.deepEqual(voiceSettings(null), { provider: 'auto', voices: {}, alignModel: 'auto', language: 'auto' });
  assert.deepEqual(voiceSettings({ provider: 'piper', voices: { ur: 'ur-PK-AsadNeural', 'x y': 'v', en: 'bad voice!' }, alignModel: 'medium', language: 'UR' }), { provider: 'piper', voices: { ur: 'ur-PK-AsadNeural' }, alignModel: 'medium', language: 'ur' });
  assert.equal(voiceSettings({ provider: 'nope', alignModel: 'huge' }).provider, 'auto');
});

// ---------- providers (injected runner / fetch: no program starts, no service is called)
const fakeRun = (answers, calls = []) => async (cmd, args, opts = {}) => { calls.push({ cmd, args, opts }); for (const [test, ans] of answers) if (test(cmd, args, opts)) return typeof ans === 'function' ? ans(cmd, args, opts) : ans; return { code: 1, stdout: '', stderr: 'not found' }; };
test('edge-tts: detected through python -m edge_tts (else its CLI); text from a file, rate as --rate=+N%', async () => {
  const dir = scratch('edge'), calls = [];
  const run = fakeRun([[(c, a) => a.includes('-c'), { code: 0, stdout: '7.3.1' }], [(c, a) => a.includes('--write-media'), (c, a) => { assert.equal(fs.readFileSync(a[a.indexOf('--file') + 1], 'utf8'), 'سلام'); fs.writeFileSync(a.at(-1), Buffer.alloc(4000)); return { code: 0, stdout: '' }; }]], calls);
  const p = edgeProvider({ run, env: { PATH: '' }, platform: 'win32', exists: () => false });
  assert.deepEqual(await p.detect(), { ok: true, version: '7.3.1', via: 'python -m edge_tts' });
  assert.equal(p.online, true); assert.match(p.note, /online, unofficial Microsoft service/);
  const out = path.join(dir, 'v.mp3');
  await p.speak({ text: 'سلام', voice: 'ur-PK-UzmaNeural', rate: parseRate(3), out });
  const sp = calls.at(-1);
  assert.deepEqual(sp.args.slice(0, 2), ['-m', 'edge_tts']);
  assert.ok(sp.args.includes('--rate=+3%') && sp.args.includes('ur-PK-UzmaNeural'));
  assert.ok(!sp.args.includes('سلام'), 'the text never goes on the command line');
  assert.equal(fs.existsSync(out + '.txt'), false, 'the temp text file is removed');
  await assert.rejects(p.speak({ text: 'x', voice: 'ur-PK-Uzma; rm', rate: parseRate(0), out }), e => e.code === 400);
  assert.deepEqual(edgeArgs({ textFile: 't', voice: 'v', rate: '-2%', out: 'o' }), ['--file', 't', '--voice', 'v', '--rate=-2%', '--write-media', 'o']);
  assert.ok(EDGE_VOICES.some(v => v.id === 'ur-PK-AsadNeural') && EDGE_VOICES.some(v => v.id === 'ur-PK-UzmaNeural'));
  assert.equal(p.defaultVoice('ur'), 'ur-PK-UzmaNeural'); assert.equal(p.defaultVoice('xx'), 'en-US-AriaNeural');
  const none = edgeProvider({ run: fakeRun([]), env: { PATH: '' }, platform: 'linux', exists: () => false });
  assert.match((await none.detect()).why, /pip install edge-tts/);
});

test('Piper: a found program with .onnx voices; text on stdin, rate as length_scale', async () => {
  const dir = scratch('piper'), bin = path.join(dir, 'piper.exe'), calls = [];
  write(bin, ''); write(path.join(dir, 'voices', 'en_US-test-low.onnx'), '');
  const run = fakeRun([[(c, a) => a[0] === '--help', { code: 0, stdout: 'usage: piper --model MODEL' }], [(c, a) => a.includes('--output_file'), (c, a) => { fs.writeFileSync(a[a.indexOf('--output_file') + 1], 'RIFF'); return { code: 0 }; }]], calls);
  const p = piperProvider({ run, env: { PIPER_BIN: bin, PATH: '' }, platform: 'win32', exists: fs.existsSync, dataDir: dir });
  const d = await p.detect();
  assert.equal(d.ok, true); assert.deepEqual(p.voices().map(v => [v.id, v.lang]), [['en_US-test-low', 'en']]);
  await p.speak({ text: 'hello', voice: 'en_US-test-low', rate: parseRate(5), out: path.join(dir, 'o.wav') });
  const c = calls.at(-1);
  assert.equal(c.opts.input, 'hello'); assert.equal(c.args[c.args.indexOf('--length_scale') + 1], (1 / 1.05).toFixed(3));
  const empty = piperProvider({ run, env: { PIPER_BIN: bin, PATH: '' }, platform: 'win32', exists: fs.existsSync, dataDir: path.join(dir, 'none') });
  fs.rmSync(path.join(dir, 'voices'), { recursive: true });
  assert.match((await empty.detect()).why, /no \.onnx voice/);
});

test('Kokoro: the python package; one heavy job at a time through the injected queue', async () => {
  const dir = scratch('kokoro'), calls = []; let heavy = 0;
  const run = fakeRun([[(c, a) => a.includes('-c'), { code: 0, stdout: '0.9' }], [(c, a) => a.some(x => /kokoro-speak\.py$/.test(x)), (c, a) => { fs.writeFileSync(a.at(-1), 'RIFF'); return { code: 0 }; }]], calls);
  const p = kokoroProvider({ run, env: { PATH: '' }, platform: 'win32', exists: () => false, heavy: fn => { heavy++; return fn(); } });
  assert.equal((await p.detect()).ok, true);
  await p.speak({ text: 'hi', voice: 'af_heart', rate: parseRate(2), out: path.join(dir, 'k.wav') });
  assert.equal(heavy, 1); const a = calls.at(-1).args; assert.deepEqual(a.slice(-3), ['af_heart', '1.02', path.join(dir, 'k.wav')]);
});

test('ElevenLabs: only with a saved key; the key goes in a header, never into a URL, a route answer, an error or a log', async () => {
  const dir = scratch('eleven'), secrets = createSecrets(dir), KEY = 'sk_test_0123456789abcdefSECRET', seen = [];
  // everything printed while the provider and the routes work (a failing call too) is captured and searched for the key
  const printed = [], orig = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) { orig[k] = console[k]; console[k] = (...a) => printed.push(a.map(String).join(' ')); }
  let refuse = false;
  const fetch = async (url, opts) => { seen.push({ url, opts }); if (refuse) return { ok: false, status: 401, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) }; return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(1000).buffer, json: async () => ({ voices: [{ voice_id: 'abcdefghij12', name: 'Mine' }] }) }; };
  try {
  const p = elevenProvider({ fetch, secret: id => secrets.get(id) });
  assert.equal((await p.detect()).ok, false);
  assert.throws(() => secrets.set('elevenlabs', 'short'), /API key/);
  secrets.set('elevenlabs', KEY);
  assert.equal((await p.detect()).ok, true);
  await p.speak({ text: 'hello', voice: '21m00Tcm4TlvDq8ikWAM', rate: parseRate(5), out: path.join(dir, 'e.mp3') });
  assert.equal(seen[0].opts.headers['xi-api-key'], KEY); assert.ok(!seen[0].url.includes(KEY));
  assert.equal(JSON.parse(seen[0].opts.body).voice_settings.speed, 1.05);
  assert.equal(await p.refreshVoices(), 1); assert.ok(p.voices().some(v => v.id === 'abcdefghij12'));
  // the routes: the key is accepted, then only "set: true" ever comes back
  const voice = createVoice({ dataDir: dir, providers: [p], settings: () => ({}) });
  const routes = []; voice.routes((m, pat, fn) => routes.push({ m, re: new RegExp('^' + pat.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn }), async req => req.body, { project: () => null });
  const callRoute = async (m, url, body) => { const u = new URL(url, 'http://x'); const r = routes.find(x => x.m === m && x.re.test(u.pathname)); return r.fn({ body }, u, u.pathname.match(r.re).groups || {}); };
  const outs = [await callRoute('POST', '/api/voice/key', { provider: 'elevenlabs', key: KEY }), await callRoute('GET', '/api/voice/status'), await callRoute('GET', '/api/voice/voices?provider=elevenlabs')];
  for (const o of outs) assert.ok(!JSON.stringify(o).includes(KEY) && !JSON.stringify(o).includes('SECRET'), 'no route answer holds the key');
  assert.deepEqual(outs[0], { provider: 'elevenlabs', set: true }); assert.equal(outs[1].keys.elevenlabs.set, true);
  // a saved key never makes ElevenLabs the automatic choice (the script would go online on a paid key nobody chose)
  await assert.rejects(voice.pickProvider(null), e => e.code === 503 && /choose ElevenLabs/.test(e.message));
  assert.equal((await voice.pickProvider('elevenlabs')).id, 'elevenlabs');
  // a refused key: the error names the status, never the key; the voice job fails without printing it
  refuse = true;
  const filmDir = scratch('eleven-film'), film = { id: 'el0000000000', path: filmDir };
  voice.start(film, 'speak', { text: 'hello', provider: 'elevenlabs', voice: '21m00Tcm4TlvDq8ikWAM' });
  const failed = await voice.wait(film.id, 5);
  assert.equal(failed.state, 'failed'); assert.match(failed.error, /401/); assert.ok(!JSON.stringify(failed).includes(KEY));
  await assert.rejects(p.refreshVoices(), e => /401/.test(e.message) && !e.message.includes(KEY));
  // a key that is not text is refused, never stored changed
  await assert.rejects(callRoute('POST', '/api/voice/key', { provider: 'elevenlabs', key: 12345678901234567890 }), e => e.code === 400);
  assert.equal(secrets.get('elevenlabs'), KEY);
  assert.deepEqual(await callRoute('POST', '/api/voice/key', { provider: 'elevenlabs', key: null }), { provider: 'elevenlabs', set: false });
  assert.equal(secrets.get('elevenlabs'), null);
  } finally { Object.assign(console, orig); }
  assert.ok(!printed.some(l => l.includes(KEY) || l.includes('SECRET')), 'nothing printed holds the key');
});

// ---------- the service: speak → align → check, with an injected provider and speech-to-text
function filmWithBrand(name) {
  const base = scratch(name), film = path.join(base, 'films', 'f'), brands = path.join(base, 'brands');
  write(path.join(film, '.takeloop', 'project.json'), { brand: 'demo' });
  write(path.join(brands, 'demo', 'brand.json'), { name: 'Demo', colors: { primary: '#000', background: '#000', text: '#fff' }, pronounce: { 'TakeLoop': 'take loop', 'کراچی': 'کرا چی' }, captionStyle: { maxChars: 40 } });
  return { film, brands, p: { id: 'abc123abc123', path: film, title: 'F' } };
}
const fakeProvider = (spoken = []) => ({ id: 'edge-tts', label: 'edge-tts (Microsoft Edge voices)', online: true, ext: 'mp3', note: 'online, unofficial Microsoft service', detect: async () => ({ ok: true, version: 't' }),
  voices: () => EDGE_VOICES, defaultVoice: l => l === 'ur' ? 'ur-PK-UzmaNeural' : 'en-US-AriaNeural', validVoice: v => /Neural$/.test(v),
  speak: async ({ text, voice, rate, out }) => { spoken.push({ text, voice, rate }); fs.writeFileSync(out, Buffer.alloc(3000, 1)); return { file: out }; } });

test('speak: pronounce list applied, rate clamped, voice file + voice.json + synthetic source written', async () => {
  const { film, brands, p } = filmWithBrand('speak'), spoken = [];
  const v = createVoice({ dataDir: scratch('speak-data'), brandsDir: () => brands, providers: [fakeProvider(spoken)], settings: () => ({ voices: { ur: 'ur-PK-AsadNeural' } }), now: () => new Date('2026-11-29T10:00:00Z') });
  const r = await v.speak(p, { text: 'کراچی سے سلام، TakeLoop', rate: 9 });
  assert.equal(r.voice, 'ur-PK-AsadNeural', 'the Settings voice of the script\'s language'); assert.equal(r.lang, 'ur'); assert.equal(r.rate, '+5%'); assert.equal(r.rateClamped, true);
  assert.equal(spoken[0].text, 'کرا چی سے سلام، take loop');
  assert.deepEqual(r.pronounced.map(x => x.word), ['TakeLoop', 'کراچی']);
  assert.ok(fs.existsSync(path.join(film, 'voice', 'voiceover.mp3'))); assert.equal(fs.readdirSync(path.join(film, 'voice')).filter(f => /tltmp/.test(f)).length, 0);
  const vm = readVoiceMeta(film);
  assert.equal(vm.current, 'voiceover'); assert.equal(vm.takes.voiceover.script, 'کراچی سے سلام، TakeLoop'); assert.equal(vm.takes.voiceover.spoken, 'کرا چی سے سلام، take loop');
  const src = JSON.parse(fs.readFileSync(path.join(film, '.takeloop', 'sources.json'), 'utf8'));
  assert.deepEqual(src.map(s => [s.file, s.synthetic, s.provider, s.voice, s.rate, s.at]), [['voice/voiceover.mp3', true, 'edge-tts', 'ur-PK-AsadNeural', '+5%', '2026-11-29T10:00:00.000Z']]);
  await v.speak(p, { text: 'again', voice: 'en-US-GuyNeural' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(film, '.takeloop', 'sources.json'), 'utf8')).length, 1, 'the same file is listed once');
  write(path.join(film, 'script.md'), '# Title\nHello there.');
  assert.equal((await v.speak(p, { scriptFile: 'script.md', name: 'take-2' })).name, 'take-2'); assert.equal(spoken.at(-1).text, 'Hello there.');
  await assert.rejects(v.speak(p, { text: 'x', name: '../evil' }), e => e.code === 400);
  await assert.rejects(v.speak(p, { text: 'x'.repeat(5001) }), /5000/);
  await assert.rejects(v.speak(p, {}), /text/);
  await assert.rejects(v.speak(p, { text: 'x', provider: 'piper' }), /Unknown voice provider/);
  recordSource(film, { file: 'music.mp3', title: 'Music' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(film, '.takeloop', 'sources.json'), 'utf8')).map(x => x.file), ['voice/voiceover.mp3', 'voice/take-2.mp3', 'music.mp3']);
});

test('align + check: words.json from the dictation worker; a changed script word is flagged with its time; tl_check reports it', async () => {
  const { film, brands, p } = filmWithBrand('check'); let aligned = 0;
  const dictate = { align: async (file, opts) => { aligned++; assert.equal(opts.language, 'ur', 'Urdu is never left to detection'); return { words: HEARD, segments: [{ text: 'heard' }], language: 'ur', model: 'small', duration: 3.3 }; }, exclusive: fn => fn() };
  const v = createVoice({ dataDir: scratch('check-data'), dictate, brandsDir: () => brands, providers: [fakeProvider()], settings: () => ({}) });
  assert.equal(pronunciationItem(film), null, 'no voice-over: no item');
  await v.speak(p, { text: SCRIPT });
  assert.equal(pronunciationItem(film).status, 'warn');
  const c1 = await v.check(p);
  assert.equal(aligned, 1, 'check made the word timings first'); assert.equal(c1.flags.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(film, 'voice', 'words.json'), 'utf8')).length, 9);
  assert.equal(pronunciationItem(film).status, 'pass');
  // the stored script now says another word: the check flags it (no new TTS call, the words are still fresh)
  const vmf = path.join(film, '.takeloop', 'voice.json'), vm = JSON.parse(fs.readFileSync(vmf, 'utf8'));
  vm.takes.voiceover.spoken = vm.takes.voiceover.spoken.replace('موسم', 'بادل'); fs.writeFileSync(vmf, JSON.stringify(vm));
  const c2 = await v.check(p);
  assert.equal(aligned, 1, 'fresh words are reused');
  assert.deepEqual(c2.flags.map(f => [f.type, f.word, f.heard, f.t]), [['changed', 'بادل', 'موسم', 2.3]]);
  const item = pronunciationItem(film);
  assert.equal(item.status, 'warn'); assert.match(item.detail, /«بادل» \(heard «موسم»\) at 2\.30 s/);
  // a new take makes the saved check stale
  await new Promise(r => setTimeout(r, 30));
  await v.speak(p, { text: SCRIPT });
  assert.match(pronunciationItem(film).detail, /changed after its last check/);
  const caps = v.captions(p);
  assert.equal(caps.ok, true); assert.equal(caps.dir, 'rtl'); assert.equal(caps.lines.length, 1, 'brand maxChars 40: one line'); assert.equal(caps.style.maxChars, 40);
  const edited = v.setCaptions(p, { lines: [{ text: 'پہلی لائن', start: 0, end: 1.6 }] });
  assert.equal(edited.edited, true); assert.equal(edited.lines[0].text, 'پہلی لائن');
  assert.equal(v.setCaptions(p, { reset: true }).edited, false);
});

test('jobs: one per film, steps reported, cancel between steps, one voice job at a time', async () => {
  const { brands, p } = filmWithBrand('jobs'); let release; const gate = new Promise(r => { release = r; });
  const slow = { ...fakeProvider(), speak: async ({ out }) => { await gate; fs.writeFileSync(out, Buffer.alloc(3000)); return { file: out }; } };
  const v = createVoice({ dataDir: scratch('jobs-data'), brandsDir: () => brands, providers: [slow], settings: () => ({}) });
  const j = v.start(p, 'speak', { text: 'hello' });
  assert.equal(j.state, 'queued');
  assert.equal(v.start(p, 'speak', { text: 'hello' }).id, j.id, 'the same request joins the running job');
  assert.throws(() => v.start(p, 'speak', { text: 'other' }), e => e.code === 409);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(v.busy(), true);
  release();
  const done = await v.wait(p.id, 5);
  assert.equal(done.state, 'done'); assert.deepEqual(done.steps.map(s => s.name), ['provider', 'speaking', 'saving']); assert.equal(done.result.voice, 'en-US-AriaNeural');
  assert.equal(v.busy(), false);
  // cancelled before its next step
  let rel2; const g2 = new Promise(r => { rel2 = r; });
  const v2 = createVoice({ dataDir: scratch('jobs-data2'), brandsDir: () => brands, providers: [{ ...fakeProvider(), detect: async () => { await g2; return { ok: true }; } }], settings: () => ({}) });
  v2.start(p, 'speak', { text: 'x' });
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(v2.cancel(p.id), { cancelled: true, state: 'running' });
  rel2();
  assert.equal((await v2.wait(p.id, 5)).state, 'cancelled');
  assert.deepEqual(v2.cancel(p.id), { cancelled: false });
});

test('provider choice: Settings first, else edge-tts when available, else a local one; none = the install hint', async () => {
  const mk = (id, ok, online) => ({ id, label: id, online, ext: 'wav', note: '', detect: async () => ({ ok, why: ok ? null : id + ' missing' }), voices: () => [], defaultVoice: () => 'v' });
  let v = createVoice({ dataDir: scratch('pick'), providers: [mk('edge-tts', false, true), mk('piper', true, false), mk('kokoro', true, false)], settings: () => ({}) });
  assert.equal((await v.pickProvider()).id, 'piper');
  v = createVoice({ dataDir: scratch('pick2'), providers: [mk('edge-tts', true, true), mk('piper', true, false)], settings: () => ({ provider: 'piper' }) });
  assert.equal((await v.pickProvider()).id, 'piper');
  v = createVoice({ dataDir: scratch('pick3'), providers: [mk('edge-tts', true, true), mk('piper', true, false)], settings: () => ({}) });
  assert.equal((await v.pickProvider()).id, 'edge-tts');
  const st = await v.status(); assert.equal(st.default, 'edge-tts'); assert.equal(st.providers.length, 2);
  v = createVoice({ dataDir: scratch('pick4'), providers: [mk('edge-tts', false, true)], settings: () => ({}) });
  await assert.rejects(v.pickProvider(), e => e.code === 503 && /pip install edge-tts/.test(e.message));
  await assert.rejects(v.pickProvider('edge-tts'), /edge-tts missing/);
});

// ---------- the agent tool
test('tl_voice: speak follows the job and reports steps; Stop cancels it; captions edit by line number', async () => {
  const calls = []; let polls = 0, stopAt = Infinity;
  const job = st => ({ id: 'j1', state: st, step: 'speaking', steps: [{ name: 'provider', at: '1' }, { name: 'speaking', provider: 'edge-tts', voice: 'ur-PK-UzmaNeural', at: '2' }], result: st === 'done' ? { name: 'voiceover', file: 'C:/f/voice/voiceover.mp3', providerLabel: 'edge-tts', online: true, note: 'online, unofficial Microsoft service', voice: 'ur-PK-UzmaNeural', lang: 'ur', rate: '+0%', pronounced: [] } : null });
  let lines = [{ text: 'a', start: 0, end: 1 }, { text: 'b', start: 1, end: 2 }];
  const call = async (m, url, body) => {
    calls.push([m, url, body]);
    if (url.endsWith('/voice/speak')) return job('running');
    if (url.includes('/voice/job')) return job(++polls >= 2 ? 'done' : 'running');
    if (url.endsWith('/voice/cancel')) return { cancelled: true };
    if (url.endsWith('/captions') && m === 'GET') return { ok: true, lang: 'ur', dir: 'rtl', source: 'voice/words.json', lines };
    if (url.endsWith('/captions') && m === 'PUT') { lines = body.lines; return { ok: true, lang: 'ur', dir: 'rtl', source: 'voice/captions.json', edited: true, lines }; }
    throw new Error('unexpected ' + url);
  };
  const t = voiceTools({ call, resolve: async () => ({ id: 'abc' }), z, takeStop: async () => polls >= stopAt, STOP_TEXT: 'STOPPED', waitSec: () => 30 }).tl_voice;
  const out = await t.run({ action: 'speak', text: 'سلام' });
  assert.match(out, /· speaking \(edge-tts, ur-PK-UzmaNeural\)/); assert.match(out, /online, unofficial Microsoft service/); assert.match(out, /NEXT: tl_voice\(\{action:"check"\}\)/);
  assert.deepEqual(calls[0][2], { text: 'سلام' });
  polls = 0; stopAt = 1;
  assert.equal(await t.run({ action: 'speak', text: 'سلام' }), 'STOPPED');
  assert.ok(calls.some(c => c[1].endsWith('/voice/cancel')));
  const listed = await t.run({ action: 'captions' });
  assert.match(listed, /1\. 0:00\.00–0:01\.00  a/);
  const edited = await t.run({ action: 'captions', set: { lines: [{ i: 2, text: 'B!', end: 2.5 }] } });
  assert.match(edited, /2\. 0:01\.00–0:02\.50  B!/); assert.match(edited, /edited/);
  await assert.rejects(t.run({ action: 'captions', set: { lines: [{ i: 9, text: 'x' }] } }), /does not exist/);
  assert.match(voiceText('check', { take: 'v', matched: 8, words: 9, score: 0.889, flags: [{ type: 'changed', word: 'بادل', heard: 'موسم', t: 2.3, p: 0.9, suggest: 'add' }] }), /0:02\.30 changed: «بادل» heard «موسم»/);
  assert.equal(captionsText({ ok: false, reason: 'none' }), 'none');
});

test('config.json keeps voice settings, merges a partial change (voices per language too) and never holds a key', () => {
  const was = config().voice;
  saveConfig({ voice: { provider: 'edge-tts', voices: { ur: 'ur-PK-AsadNeural' } } });
  saveConfig({ voice: { voices: { en: 'en-US-GuyNeural' }, alignModel: 'medium' } });
  assert.deepEqual(config().voice, { provider: 'edge-tts', voices: { ur: 'ur-PK-AsadNeural', en: 'en-US-GuyNeural' }, alignModel: 'medium', language: 'auto' });
  saveConfig({ voice: { provider: 'nope', key: 'sk_should_not_stay_here_123456' } });
  assert.equal(config().voice.provider, 'auto'); assert.ok(!JSON.stringify(config()).includes('sk_should_not_stay_here'));
  saveConfig({ voice: { ...was, voices: was.voices } });
});

test('jobs: a job cancelled while queued frees the hub; a finished result the caller missed is returned once to the same request', async () => {
  const { brands, p } = filmWithBrand('jobs-q'); let rel; const gate = new Promise(r => { rel = r; });
  const p2 = { ...p, id: 'other0other0' };
  const v = createVoice({ dataDir: scratch('jobs-q-data'), brandsDir: () => brands, providers: [{ ...fakeProvider(), speak: async ({ out }) => { await gate; fs.writeFileSync(out, Buffer.alloc(3000)); return { file: out }; } }], settings: () => ({}) });
  v.start(p, 'speak', { text: 'first' });          // runs (and waits on the gate)
  v.start(p2, 'speak', { text: 'second' });        // queued behind it
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(v.cancel(p2.id), { cancelled: true, state: 'cancelled' });
  rel();
  await v.wait(p.id, 5); await new Promise(r => setTimeout(r, 10));
  assert.equal(v.busy(), false, 'the queued, cancelled job does not keep the hub busy');
  // a finished job: the identical request (a retry after a timed-out tool call) gets it, nothing runs again
  const v2 = createVoice({ dataDir: scratch('jobs-q-data2'), brandsDir: () => brands, providers: [fakeProvider()], settings: () => ({}) });
  const j = v2.start(p, 'speak', { text: 'once' });
  await new Promise(r => setTimeout(r, 30));
  const again = v2.start(p, 'speak', { text: 'once' });
  assert.equal(again.id, j.id); assert.equal(again.state, 'done');
  assert.notEqual(v2.start(p, 'speak', { text: 'once' }).id, j.id, 'delivered once: the next identical request speaks again');
});

test('speak replaces only the take\'s own previous file in the other format, never a file it did not make', async () => {
  const { film, brands, p } = filmWithBrand('sibling');
  write(path.join(film, 'voice', 'voiceover.wav'), 'the user\'s own recording');
  const mp3 = fakeProvider(), wav = { ...fakeProvider(), id: 'piper', ext: 'wav', online: false };
  const v = createVoice({ dataDir: scratch('sibling-data'), brandsDir: () => brands, providers: [mp3, wav], settings: () => ({}) });
  await v.speak(p, { text: 'hello' });
  assert.ok(fs.existsSync(path.join(film, 'voice', 'voiceover.wav')), 'a wav the take never made stays');
  await v.speak(p, { text: 'hello', provider: 'piper', name: 'take' });
  await v.speak(p, { text: 'hello', provider: 'edge-tts', name: 'take' });
  assert.ok(fs.existsSync(path.join(film, 'voice', 'take.mp3')) && !fs.existsSync(path.join(film, 'voice', 'take.wav')), 'the take\'s own earlier wav goes');
});

// ---------- review fixes
const gated = () => { let release; const gate = new Promise(r => { release = r; }); return { gate, release }; };
const tick = (ms = 15) => new Promise(r => setTimeout(r, ms));
const read = f => fs.readFileSync(f, 'utf8');

test('a Stop / cancel while the provider speaks keeps the previous take, voice.json and sources.json; no temp file stays', async () => {
  const { film, brands, p } = filmWithBrand('cancel-speak'), g = gated(); let slow = false;
  const prov = { ...fakeProvider(), speak: async ({ out }) => { if (slow) await g.gate; fs.writeFileSync(out, Buffer.alloc(3000, slow ? 2 : 1)); return { file: out }; } };
  const v = createVoice({ dataDir: scratch('cancel-speak-data'), brandsDir: () => brands, providers: [prov], settings: () => ({}) });
  await v.speak(p, { text: 'First take.' });
  const audio = path.join(film, 'voice', 'voiceover.mp3'), vmf = path.join(film, '.takeloop', 'voice.json'), srcf = path.join(film, '.takeloop', 'sources.json');
  const before = { audio: fs.readFileSync(audio), vm: read(vmf), src: read(srcf) };
  slow = true;
  v.start(p, 'speak', { text: 'Second replacement after stop.', voice: 'en-GB-RyanNeural' });
  await tick(30);
  assert.equal(v.cancel(p.id).state, 'running');
  g.release();
  const j = await v.wait(p.id, 5);
  assert.equal(j.state, 'cancelled');
  assert.deepEqual(fs.readFileSync(audio), before.audio, 'the voice file is the previous take'); assert.equal(read(vmf), before.vm); assert.equal(read(srcf), before.src);
  assert.deepEqual(fs.readdirSync(path.join(film, 'voice')).filter(f => /tltmp/.test(f)), []);
});

test('a cancel while the word timings are made keeps voice/words.json as it was', async () => {
  const { film, brands, p } = filmWithBrand('cancel-align'), g = gated(); let slow = false;
  const dictate = { align: async () => { if (slow) await g.gate; return { words: slow ? HEARD.slice(0, 2) : HEARD, segments: [], language: 'ur', model: 'small' }; } };
  const v = createVoice({ dataDir: scratch('cancel-align-data'), dictate, brandsDir: () => brands, providers: [fakeProvider()], settings: () => ({}) });
  await v.speak(p, { text: SCRIPT }); await v.align(p);
  const wf = path.join(film, 'voice', 'words.json'), was = read(wf);
  slow = true; v.start(p, 'align', {}); await tick(30); v.cancel(p.id); g.release();
  assert.equal((await v.wait(p.id, 5)).state, 'cancelled'); assert.equal(read(wf), was);
});

test('jobs of two films run one at a time: the second stays queued until the first ends', async () => {
  const { brands, p } = filmWithBrand('two-films'), b = filmWithBrand('two-films-b'), g = gated(), order = [];
  const prov = { ...fakeProvider(), speak: async ({ text, out }) => { order.push('start ' + text); if (text === 'one') await g.gate; fs.writeFileSync(out, Buffer.alloc(3000)); order.push('end ' + text); return { file: out }; } };
  const v = createVoice({ dataDir: scratch('two-films-data'), brandsDir: () => brands, providers: [prov], settings: () => ({}) });
  v.start(p, 'speak', { text: 'one' }); v.start({ ...b.p, id: 'second000000' }, 'speak', { text: 'two' });
  await tick(40);
  assert.equal((await v.wait('second000000', 0)).state, 'queued', 'the other film waits'); assert.deepEqual(order, ['start one']);
  g.release();
  assert.equal((await v.wait('second000000', 5)).state, 'done');
  assert.deepEqual(order, ['start one', 'end one', 'start two', 'end two']);
});

test('check aligns again when voice/words.json was heard from another take; speak says the captions belong to the previous take', async () => {
  const { film, brands, p } = filmWithBrand('provenance'); const heardFrom = [];
  const dictate = { align: async file => { heardFrom.push(path.basename(file)); return { words: path.basename(file) === 'intro.mp3' ? [{ w: 'other', start: 0, end: 1, p: 0.9 }] : HEARD, segments: [], language: 'ur', model: 'small' }; } };
  const v = createVoice({ dataDir: scratch('provenance-data'), dictate, brandsDir: () => brands, providers: [fakeProvider()], settings: () => ({}) });
  await v.speak(p, { text: SCRIPT });
  assert.equal((await v.check(p)).flags.length, 0);
  const b = await v.speak(p, { text: 'other', name: 'intro' });
  assert.equal(b.stale.words, true, 'words.json is from the first take');
  assert.match(voiceText('speak', b), /captions still follow the previous voice-over/);
  await v.check(p);                                   // the intro: aligned (words.json now holds its words)
  const c = await v.check(p, { audio: 'voice/voiceover.mp3' });
  assert.deepEqual(heardFrom, ['voiceover.mp3', 'intro.mp3', 'voiceover.mp3'], 'the first take is heard again, not compared with the intro\'s words');
  assert.equal(c.flags.length, 0); assert.ok(c.aligned);
  assert.equal(JSON.parse(read(path.join(film, '.takeloop', 'voice.json'))).wordsOf.audio, 'voice/voiceover.mp3');
  // fresh words of this very audio are reused
  const n = heardFrom.length; await v.check(p, { audio: 'voice/voiceover.mp3' }); assert.equal(heardFrom.length, n);
});

test('check: a script for audio not made with speak; edited captions are named with the reset hint', async () => {
  const { film, brands, p } = filmWithBrand('check-script');
  const dictate = { align: async () => ({ words: HEARD, segments: [], language: 'ur', model: 'small' }) };
  const v = createVoice({ dataDir: scratch('check-script-data'), dictate, brandsDir: () => brands, providers: [fakeProvider()], settings: () => ({}) });
  write(path.join(film, 'voice', 'mine.mp3'), Buffer.alloc(3000));
  await assert.rejects(v.check(p, { audio: 'voice/mine.mp3' }), /give script/);
  write(path.join(film, 'voice', 'captions.json'), { version: 1, edited: true, lines: [{ text: 'old line', start: 0, end: 1 }] });
  const r = await v.check(p, { audio: 'voice/mine.mp3', script: SCRIPT, language: 'ur' });
  assert.equal(r.flags.length, 0); assert.equal(r.aligned.captions.edited, true);
  assert.match(voiceText('check', r), /edited captions kept.*set:\{reset:true\}/);
  await assert.rejects(v.check(p, { audio: 'voice/mine.mp3', script: 'x'.repeat(5001) }), /5000/);
  // the tool forwards script, realign and lowP
  const sent = []; const call = async (m, url, body) => { if (url.endsWith('/voice/check')) { sent.push(body); return { state: 'done', steps: [], result: r }; } throw new Error(url); };
  const t = voiceTools({ call, resolve: async () => ({ id: 'abc' }), z }).tl_voice;
  await t.run({ action: 'check', audio: 'voice/mine.mp3', script: 'x', realign: true, lowP: 0.5 });
  assert.deepEqual(sent[0], { audio: 'voice/mine.mp3', script: 'x', realign: true, lowP: 0.5 });
  assert.ok(t.schema.script && t.schema.realign && t.schema.lowP);
});

test('tl_voice: a Stop pressed while the job finishes is answered STOPPED; polls are short', async () => {
  const urls = []; let stopped = false;
  const call = async (m, url) => { urls.push(url); if (url.endsWith('/voice/speak')) return { state: 'running', steps: [] };
    if (url.includes('/voice/job')) { stopped = true; return { state: 'done', steps: [], result: { name: 'voiceover', file: 'C:/f/voice/voiceover.mp3', providerLabel: 'x', voice: 'v', lang: 'en', rate: '+0%', pronounced: [] } }; }
    if (url.endsWith('/voice/cancel')) return { cancelled: false }; throw new Error(url); };
  const t = voiceTools({ call, resolve: async () => ({ id: 'abc' }), z, takeStop: async () => stopped, STOP_TEXT: 'STOPPED' }).tl_voice;
  assert.equal(await t.run({ action: 'speak', text: 'x' }), 'STOPPED');
  assert.ok(urls.some(u => /\/voice\/job\?wait=3$/.test(u)), 'a short poll');
});

test('scriptFile must be inside the film folder or the workspace; audio reached through a link out of the film is refused', async () => {
  const { film, brands, p } = filmWithBrand('scriptfile'), ws = scratch('scriptfile-ws'), outside = scratch('scriptfile-out');
  write(path.join(ws, 'notes', 'script.txt'), 'From the workspace.'); write(path.join(outside, 'secret.md'), 'Not for an online service.');
  const spoken = [], v = createVoice({ dataDir: scratch('scriptfile-data'), brandsDir: () => brands, providers: [fakeProvider(spoken)], settings: () => ({}), roots: () => [ws] });
  await v.speak(p, { scriptFile: path.join(ws, 'notes', 'script.txt') }); assert.equal(spoken.at(-1).text, 'From the workspace.');
  await assert.rejects(v.speak(p, { scriptFile: path.join(outside, 'secret.md') }), e => e.code === 400 && /pass the script as text/.test(e.message));
  assert.equal(spoken.length, 1, 'nothing went to the provider');
  write(path.join(outside, 'a.mp3'), Buffer.alloc(3000));
  let linked = true; try { fs.symlinkSync(outside, path.join(film, 'out'), 'junction'); } catch { linked = false; }
  if (linked) await assert.rejects(v.check(p, { audio: 'out/a.mp3', script: 'x' }), e => e.code === 400 && /inside the film folder/.test(e.message));
});

test('the check names the pronounce list\'s word for a flag inside its spelling; a one-letter slip of a short word is flagged close', () => {
  const heard = ['We', 'love', 'Tuck', 'Lop', 'a', 'lot'].map((w, i) => ({ w, start: i, end: i + 1, p: 0.9 }));
  const r = pronunciationReport('We love Take Loop a lot', heard, { pronounce: { TakeLoop: 'Take Loop' }, applied: [{ word: 'TakeLoop', spelling: 'Take Loop', count: 1 }] });
  assert.equal(r.flags.length, 1, 'the two words of one spelling are one flag');
  assert.equal(r.flags[0].word, 'TakeLoop'); assert.equal(r.flags[0].heard, 'Tuck Lop');
  assert.match(r.flags[0].suggest, /already in the brand's pronounce list \("TakeLoop" → "Take Loop"\)/);
  // a four-letter word one letter off (similarity 0.75): matched, but flagged close for a listen
  const c = pronunciationReport('کتاب', [{ w: 'کباب', start: 0, end: 1, p: 0.95 }]);
  assert.deepEqual(c.flags.map(f => [f.type, f.low]), [['close', true]]); assert.equal(c.matched, 1);
  const long = pronunciationReport('pronunciation', [{ w: 'pronounciation', start: 0, end: 1, p: 0.95 }]);
  assert.equal(long.flags.length, 0, 'a long word heard almost the same with certainty is not flagged');
  const compound = pronunciationReport('کیلئے آج', [{ w: 'کے', start: 0, end: 0.3, p: 0.9 }, { w: 'لیے', start: 0.3, end: 0.6, p: 0.9 }, { w: 'آج', start: 0.6, end: 1, p: 0.9 }]);
  assert.equal(compound.flags.length, 0, 'a compound heard split in another spelling is not a slip');
  const plain = pronunciationReport('Take Loop or a loop', ['Take', 'Loop', 'or', 'a', 'lop'].map((w, i) => ({ w, start: i, end: i + 1, p: 0.95 })), { applied: [{ word: 'TakeLoop', spelling: 'Take Loop', count: 1 }] });
  assert.deepEqual(plain.flags.map(f => f.word), ['loop'], 'a plain script word outside the spelling keeps its own name');
  assert.throws(() => alignWords(tokens('a '.repeat(2100)), Array.from({ length: 2100 }, () => ({ w: 'a' }))), e => e.code === 413);
});

// ---------- second review
test('check of an audio that is not a take: aligned in the given script\'s language; the captions follow the audio\'s language', async () => {
  const { film, brands, p } = filmWithBrand('check-lang'), langs = [];
  // speech-to-text hears Devanagari (as whisper did when left to detect); it reports the language it was given, else hi
  const dictate = { align: async (file, opts) => { langs.push(opts.language); return { words: [{ w: 'आज', start: 0, end: 0.4, p: 0.9 }, { w: 'मौसम', start: 0.4, end: 0.9, p: 0.9 }], segments: [], language: opts.language || 'hi', model: 'small' }; } };
  const v = createVoice({ dataDir: scratch('check-lang-data'), dictate, brandsDir: () => brands, providers: [fakeProvider()], settings: () => ({}) });
  await v.speak(p, { text: SCRIPT });                         // the current take: Urdu
  write(path.join(film, 'voice', 'mine.mp3'), Buffer.alloc(3000));
  const r = await v.check(p, { audio: 'voice/mine.mp3', script: 'آج موسم بہت اچھا ہے اور ہم پارک جا رہے ہیں۔' });
  assert.deepEqual(langs, ['ur'], 'Urdu is never left to detection when a script is given'); assert.equal(r.lang, 'ur');
  // a language asked for still wins, and the take's own language wins over the script's
  await v.check(p, { audio: 'voice/mine.mp3', script: 'hello there', realign: true, language: 'en' });
  await v.check(p, { realign: true });
  assert.deepEqual(langs, ['ur', 'en', 'ur']);
  // words heard from another audio in another language: the captions take that language, not the current take's
  const heardHi = { align: async () => ({ words: [{ w: 'आज', start: 0, end: 0.4, p: 0.9 }], segments: [], language: 'hi', model: 'small' }) };
  const v2 = createVoice({ dataDir: scratch('check-lang-data2'), dictate: heardHi, brandsDir: () => brands, providers: [fakeProvider()], settings: () => ({}) });
  await v2.align(p, { audio: 'voice/mine.mp3', language: 'hi' });
  const caps = v2.captions(p);
  assert.equal(caps.lang, 'hi'); assert.equal(caps.dir, 'ltr');
});

test('a Stop ends the provider\'s process: the job ends at once and the next speak starts right away', async () => {
  const { brands, p } = filmWithBrand('stop-speak'), signals = [];
  // a provider that runs "a process" until it is killed through the signal
  const prov = { ...fakeProvider(), speak: ({ text, out, signal }) => new Promise((res, rej) => {
    signals.push(signal);
    if (text !== 'slow') { fs.writeFileSync(out, Buffer.alloc(3000)); return res({ file: out }); }
    signal.addEventListener('abort', () => rej(Object.assign(new Error('killed'), { code: 499 })), { once: true });
  }) };
  const v = createVoice({ dataDir: scratch('stop-speak-data'), brandsDir: () => brands, providers: [prov], settings: () => ({}) });
  const first = v.start(p, 'speak', { text: 'slow' });
  await tick(30);
  assert.deepEqual(v.cancel(p.id), { cancelled: true, state: 'running' });
  assert.equal(signals[0].aborted, true, 'the provider got the abort');
  // the same request again is not answered "cancelled": it is a new job
  const again = v.start(p, 'speak', { text: 'fast' });
  assert.notEqual(again.id, first.id);
  assert.equal((await v.wait(p.id, 5)).state, 'done');
  const same = v.start(p, 'speak', { text: 'slow' }); await tick(20); v.cancel(p.id);
  const again2 = v.start(p, 'speak', { text: 'slow' });
  assert.notEqual(again2.id, same.id, 'an identical request after a Stop never joins the stopped job');
  v.cancel(p.id); await v.wait(p.id, 5);
});

test('runCmd: an abort ends the process at once', async () => {
  const ac = new AbortController(), t0 = Date.now();
  setTimeout(() => ac.abort(), 100);
  const r = await runCmd(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { timeout: 30e3, signal: ac.signal });
  assert.equal(r.error, 'cancelled'); assert.ok(Date.now() - t0 < 5000);
  assert.equal((await runCmd(process.execPath, ['-e', '1'], { signal: ac.signal })).error, 'cancelled', 'an aborted signal starts nothing');
});

test('a cancel of word timings reaches the speech-to-text service (it frees the dictation queue)', async () => {
  const { brands, p } = filmWithBrand('stop-align'); let seen = null;
  const dictate = { align: (file, opts) => new Promise((res, rej) => { seen = opts.signal; opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('Cancelled'), { code: 499 })), { once: true }); }) };
  const v = createVoice({ dataDir: scratch('stop-align-data'), dictate, brandsDir: () => brands, providers: [fakeProvider()], settings: () => ({}) });
  await v.speak(p, { text: SCRIPT });
  v.start(p, 'align', {}); await tick(30);
  v.cancel(p.id);
  assert.equal(seen.aborted, true);
  assert.equal((await v.wait(p.id, 2)).state, 'cancelled');
});

test('the saved key file is replaced atomically: a failed write keeps the old key and leaves no temp file', () => {
  const dir = scratch('secrets-atomic'), s = createSecrets(dir), KEY = 'k'.repeat(24);
  s.set('elevenlabs', KEY);
  const orig = fs.renameSync;
  fs.renameSync = () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  try { assert.throws(() => s.set('elevenlabs', 'n'.repeat(24)), /disk full/); } finally { fs.renameSync = orig; }
  assert.equal(s.get('elevenlabs'), KEY);
  assert.deepEqual(fs.readdirSync(dir).filter(f => /tltmp/.test(f)), []);
});

test('script files: a .txt is said as written; a .md loses its markup, never its words', async () => {
  assert.equal(mdToText('# Title\n**Bold** and *it* and __strong__ v2_final my_var 5 > 3 `code`\n> quoted line\n<!-- note -->end').trim(), 'Bold and it and strong v2_final my_var 5 > 3 code\nquoted line\nend');
  assert.equal(mdToText('* first item\n- second item\n  + third\n2 * 3 = 6').trim(), 'first item\nsecond item\nthird\n2 * 3 = 6', 'list markers go, an asterisk in the text stays');
  const { film, brands, p } = filmWithBrand('script-md'), spoken = [];
  const v = createVoice({ dataDir: scratch('script-md-data'), brandsDir: () => brands, providers: [fakeProvider(spoken)], settings: () => ({}) });
  write(path.join(film, 'plain.txt'), '﻿File v2_final > draft_1 *now*');
  await v.speak(p, { scriptFile: 'plain.txt' });
  assert.equal(spoken.at(-1).text, 'File v2_final > draft_1 *now*');
});

test('the check names the brand word only where speak substituted it, not where the script says the spelling itself', () => {
  const a = applyPronounce('We say take loop and also TakeLoop today', { TakeLoop: 'take loop' });
  assert.deepEqual(a.applied, [{ word: 'TakeLoop', spelling: 'take loop', count: 1, at: [26] }]);
  const heard = ['We', 'say', 'tuck', 'lop', 'and', 'also', 'tuck', 'lop', 'today'].map((w, i) => ({ w, start: i, end: i + 1, p: 0.9 }));
  const r = pronunciationReport(a.text, heard, { pronounce: { TakeLoop: 'take loop' }, applied: a.applied });
  const listed = r.flags.filter(f => f.word === 'TakeLoop');
  assert.equal(listed.length, 1, 'one flag names the brand word'); assert.equal(listed[0].t, 6);
  assert.ok(r.flags.filter(f => f.t < 4).every(f => f.word !== 'TakeLoop' && !/already in the brand/.test(f.suggest)), 'the literal "take loop" keeps its own words');
  // a take saved before positions were recorded: at most count places
  const old = pronunciationReport(a.text, heard, { pronounce: { TakeLoop: 'take loop' }, applied: [{ word: 'TakeLoop', spelling: 'take loop', count: 1 }] });
  assert.equal(old.flags.filter(f => f.word === 'TakeLoop').length, 1);
});
