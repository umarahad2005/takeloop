// Export pack (server/export.js): the pure pieces, and one whole export with ffmpeg / the queue / hfshot injected
// (no process, no browser) in a pid-stamped folder under .test-tmp.
import './test-env.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadPresets, chooseSource, fitOf, copyable, encodeArgs, probeFacts, moovFirst, captionCues, srtText, wordFiles, creditsMd, captionMd,
  claimFolder, formatsOf, dayOf, clean, noVersionMessage, defaultPresetsFor, DEFAULT_PRESETS, configureExport, startExport, status, settled, markDelivered, exportText, busy } from './export.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = path.join(REPO, '.test-tmp', `export-${process.pid}-${Date.now().toString(36)}`);
const put = (rel, content = 'x') => { const f = path.join(TMP, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); return f; };
test.after(() => { configureExport(null); if (path.basename(TMP).startsWith('export-')) fs.rmSync(TMP, { recursive: true, force: true }); });

test('presets: the eight ids, limits from zones.json, wa-status its own', () => {
  const ps = loadPresets();
  assert.deepEqual(ps.map(p => p.id), ['ig-reels', 'tiktok', 'yt-shorts', 'yt-16x9', 'ig-feed-1x1', 'ig-feed-4x5', 'wa-status', 'master']);
  assert.equal(ps.find(p => p.id === 'ig-reels').maxSec, 180);
  assert.equal(ps.find(p => p.id === 'tiktok').maxSec, 600);
  assert.equal(ps.find(p => p.id === 'wa-status').maxSec, 60);
  assert.equal(ps.find(p => p.id === 'master').maxSec, null);
});

test('one click exports every format: the preset of each format shape joins the defaults', () => {
  assert.deepEqual(defaultPresetsFor([]), DEFAULT_PRESETS);
  assert.deepEqual(defaultPresetsFor([{ id: 'reel', w: 1080, h: 1920 }, { id: 'wide', w: 1920, h: 1080 }]), DEFAULT_PRESETS);
  assert.deepEqual(defaultPresetsFor([{ id: 'reel', w: 1080, h: 1920 }, { id: 'square', w: 1080, h: 1080 }, { id: 'feed', w: 1080, h: 1350 }]), [...DEFAULT_PRESETS, 'ig-feed-1x1', 'ig-feed-4x5']);
  assert.deepEqual(defaultPresetsFor([{ id: 'odd', w: 1000, h: 700 }]), DEFAULT_PRESETS);
});

test('clean: a title never becomes a Windows device name', () => {
  for (const t of ['CON', 'nul', 'Aux.txt', 'COM1', 'lpt9.mp4']) assert.notEqual(clean(t).toLowerCase(), t.toLowerCase(), t);
  assert.equal(clean('CON'), 'CON_');
  assert.equal(clean('Console'), 'Console');
  assert.equal(clean('Hello: film'), 'Hello- film');
});

const reels = { id: 'ig-reels', w: 1080, h: 1920, fpsMax: 60, videoKbps: 10000 }, wide = { id: 'yt-16x9', w: 1920, h: 1080, fpsMax: 60 }, master = { id: 'master', master: true };
const out = (rel, role = 'final', mtime = 1) => ({ rel, name: path.basename(rel), role, mtime });

test('chooseSource: newest default version, a format render when the aspect matches, else the default with a warning', () => {
  const versions = [{ v: 1, file: 'film_v1.mp4' }, { v: 2, file: 'film_v2.mp4' }, { v: 2, file: 'film_reel_v2.mp4', format: 'reel' }, { v: 3, file: 'film_v3_preview.mp4', kind: 'preview' }];
  const formats = formatsOf({ formats: [{ id: 'wide', w: 1920, h: 1080 }, { id: 'reel', w: 1080, h: 1920, label: '9:16' }, { id: 'square', w: 1080, h: 1080 }, { id: 'bad id!', w: 1, h: 1 }] });
  assert.deepEqual(formats.map(f => f.id), ['wide', 'reel', 'square']);
  assert.deepEqual(chooseSource({ preset: master, versions, formats }), { rel: 'film_v2.mp4', v: 2, format: null });
  assert.deepEqual(chooseSource({ preset: reels, versions, formats }), { rel: 'film_reel_v2.mp4', v: 2, format: 'reel' });
  const w = chooseSource({ preset: wide, versions, formats });
  assert.equal(w.rel, 'film_v2.mp4'); assert.equal(w.warn, undefined);   // 16:9 is the default format: the plain versions
  assert.deepEqual(chooseSource({ preset: master, versions, formats, version: 1 }), { rel: 'film_v1.mp4', v: 1, format: null });
  const miss = chooseSource({ preset: reels, versions, formats, version: 1 });
  assert.equal(miss.rel, 'film_v1.mp4'); assert.match(miss.warn, /no render of the 9:16 format/);
  // file names only (no versions.json entry with format)
  const outputs = [out('film_v4.mp4'), out('film_reel_v3.mp4'), out('film_reel_v5.mp4')];
  assert.equal(chooseSource({ preset: reels, outputs, formats }).rel, 'film_reel_v5.mp4');
  assert.equal(chooseSource({ preset: master, outputs, formats }).rel, 'film_v4.mp4');
  assert.equal(chooseSource({ preset: master, versions: [], outputs: [] }), null);
  // the first format is the default: its renders are the plain versions, with no format and no warning
  const sq = formatsOf({ formats: [{ id: 'square', w: 1080, h: 1080 }, { id: 'reel', w: 1080, h: 1920 }] });
  assert.deepEqual(chooseSource({ preset: { id: 'sq', w: 1080, h: 1080 }, versions, formats: sq }), { rel: 'film_v2.mp4', v: 2, format: null });
  assert.equal(chooseSource({ preset: reels, versions, formats: sq }).rel, 'film_reel_v2.mp4');
  assert.equal(chooseSource({ preset: master, versions: [{ v: 1, file: 'gone.mp4' }], exists: () => false }), null);
  // the formats agent's naming (jobs.js / scan.js): per-format numbering, the scan's o.format, the default id stored by hand
  const rs = formatsOf({ formats: [{ id: 'reel', w: 1080, h: 1920 }, { id: 'square', w: 1080, h: 1080 }] });
  const sqPreset = { id: 'sq', w: 1080, h: 1080 };
  const vs2 = [{ v: 1, file: 'hf_v1.mp4' }, { v: 1, file: 'hf_square_v1.mp4', format: 'square' }, { v: 2, file: 'hf_square_v2.mp4', format: 'square' }, { v: 2, file: 'hf_reel_by_hand_v2.mp4', format: 'reel' }];
  assert.deepEqual(chooseSource({ preset: reels, versions: vs2, formats: rs }), { rel: 'hf_reel_by_hand_v2.mp4', v: 2, format: null });   // "format":"reel" = the default
  assert.deepEqual(chooseSource({ preset: sqPreset, versions: vs2, formats: rs }), { rel: 'hf_square_v2.mp4', v: 2, format: 'square' });
  assert.equal(chooseSource({ preset: reels, versions: vs2, formats: rs }).warn, undefined);
  const outs2 = [{ ...out('x/hf_v3.mp4') }, { ...out('x/other_v4.mp4'), format: 'square' }, out('x/hf_square_preview_v9.mp4', 'preview')];
  assert.equal(chooseSource({ preset: sqPreset, outputs: outs2, formats: rs }).rel, 'x/other_v4.mp4');
  assert.equal(chooseSource({ preset: master, outputs: outs2, formats: rs }).rel, 'x/hf_v3.mp4');
});

test('fit and encode: letterbox never crops, master copies when it can, fps capped', () => {
  assert.equal(fitOf(reels, { w: 1920, h: 1080 }).fit, 'letterbox');
  assert.equal(fitOf(reels, { w: 720, h: 1280 }).fit, 'scale');
  assert.equal(fitOf(reels, { w: 1080, h: 1920 }).fit, 'exact');
  assert.deepEqual(fitOf(master, { w: 1279, h: 721 }), { w: 1280, h: 722, fit: 'exact' });
  const src = { w: 1920, h: 1080, fps: 120, vcodec: 'h264', profile: 'High', pix: 'yuv420p', acodec: 'aac', ar: 44100 };
  assert.equal(copyable(src), false);   // 44.1 kHz: re-encoded to 48 kHz
  assert.equal(copyable({ ...src, ar: 48000 }), true);
  assert.equal(copyable({ ...src, ar: 48000, profile: 'Main' }), false);   // the master is always H.264 High
  const a = encodeArgs(reels, src, 'in.mp4', 'o.mp4').join(' ');
  assert.match(a, /force_original_aspect_ratio=decrease/); assert.match(a, /pad=1080:1920/); assert.doesNotMatch(a, /crop/);
  assert.match(a, /fps=60/); assert.match(a, /-profile:v high/); assert.match(a, /-ar 48000/); assert.match(a, /\+faststart/); assert.match(a, /-maxrate 10000k/);
  assert.match(encodeArgs(master, { ...src, ar: 48000 }, 'i', 'o').join(' '), /-c copy/);
  assert.match(encodeArgs(master, src, 'i', 'o').join(' '), /-c:v copy -c:a aac .*-ar 48000/);
  assert.doesNotMatch(encodeArgs(wide, { ...src, fps: 30 }, 'i', 'o').join(' '), /fps=/);
});

test('probeFacts and moovFirst', () => {
  const f = probeFacts({ streams: [{ codec_type: 'video', width: 1080, height: 1920, avg_frame_rate: '30000/1001', codec_name: 'h264', profile: 'High', pix_fmt: 'yuv420p' }, { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000' }], format: { duration: '10.0' } });
  assert.equal(f.w, 1080); assert.equal(Math.round(f.fps * 100), 2997); assert.equal(f.ar, 48000); assert.equal(f.dur, 10);
  const atom = (type, n) => { const b = Buffer.alloc(n); b.writeUInt32BE(n, 0); b.write(type, 4, 'latin1'); return b; };
  assert.equal(moovFirst(put('a.mp4', Buffer.concat([atom('ftyp', 24), atom('moov', 40), atom('mdat', 64)]))), true);
  assert.equal(moovFirst(put('b.mp4', Buffer.concat([atom('ftyp', 24), atom('free', 8), atom('mdat', 64), atom('moov', 40)]))), false);
});

test('captions: short cues, pauses and sentence ends split, SRT timing', () => {
  const words = [[0, 0.3, 'Hello'], [0.35, 0.7, 'there.'], [0.8, 1, 'This'], [1, 1.2, 'is'], [1.2, 1.4, 'a'], [1.4, 1.6, 'very'], [1.6, 1.8, 'long'], [1.8, 2, 'line'], [2, 2.2, 'that'], [2.2, 2.4, 'goes'], [3.5, 4, 'on']];
  const cues = captionCues(words, 'words', 1);
  assert.deepEqual(cues.map(c => c[2]), ['Hello there.', 'This is a very long line that', 'goes', 'on']);
  assert.equal(cues[0][0], 1);
  assert.match(srtText(cues), /^1\n00:00:01,000 --> 00:00:01,700\nHello there\.\n/);
  assert.equal(captionCues([[0, 2, 'A phrase'], [1.5, 3, 'Next']], 'phrases')[0][1], 1.5);   // overlap trimmed
});

test('wordFiles: one file per language, shallowest wins, raw / render folders skipped', async () => {
  put('film/words.json', '[]'); put('film/data/words_tr.json', '[]'); put('film/words_tr.json', '[]'); put('film/words_raw.json', '[]'); put('film/render/words_en.json', '[]');
  const ws = await wordFiles(path.join(TMP, 'film'), 'en');
  assert.deepEqual(ws.map(w => [w.lang, path.relative(path.join(TMP, 'film'), w.file)]), [['en', 'words.json'], ['tr', 'words_tr.json']]);
});

test('credits, caption template, folder claims', () => {
  const c = creditsMd('Film', [{ title: 'Song', creator: 'A', url: 'https://x.test/s', licence: 'CC0' }, { name: 'Pic', license: 'CC BY 4.0' }]);
  assert.match(c, /\[Song\]\(https:\/\/x\.test\/s\) by A \(CC0\)/); assert.match(c, /- Pic \(CC BY 4\.0\)/);
  assert.match(creditsMd('Film', { sources: [{ title: 'T' }] }), /- T/);
  assert.match(creditsMd('Film', null), /No sources\.json/);
  const m = captionMd('Film', { narration: 'Hello there.', presets: [{ label: 'Instagram Reels', file: 'Film_ig-reels.mp4' }] });
  assert.match(m, /TODO/); assert.match(m, /## Alt text/); assert.match(m, /Hello there\./);
  const parent = path.join(TMP, 'out', '2026-11-28');
  assert.equal(path.basename(claimFolder(parent, 'Film')), 'Film');
  assert.equal(path.basename(claimFolder(parent, 'Film')), 'Film_2');
  assert.equal(dayOf(new Date(2026, 0, 5, 23, 30)), '2026-01-05');
});

test('a whole export with injected tools: files, manifest, waits for a render, retry returns the same result', async () => {
  const film = path.join(TMP, 'hello');
  put('hello/hello_v1.mp4', 'v'); put('hello/hello_reel_v1.mp4', 'v');
  put('hello/.takeloop/versions.json', JSON.stringify([{ v: 1, file: 'hello_v1.mp4', kind: 'final' }, { v: 1, file: 'hello_reel_v1.mp4', kind: 'final', format: 'reel' }]));
  put('hello/.takeloop/project.json', JSON.stringify({ formats: [{ id: 'wide', w: 1920, h: 1080 }, { id: 'reel', w: 1080, h: 1920 }] }));
  put('hello/words.json', JSON.stringify([[0, 0.5, 'Hello'], [0.5, 1, 'world.']]));
  put('hello/sources.json', JSON.stringify([{ title: 'Beat', creator: 'B', url: 'https://x.test/b', licence: 'CC0' }]));
  const ran = [], holds = []; let renderBusy = 2, holdFn = null;
  const probes = { 'hello_v1.mp4': { w: 1920, h: 1080 }, 'hello_reel_v1.mp4': { w: 1080, h: 1920 } };
  configureExport({
    tools: async () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }),
    outputsDir: async () => path.join(TMP, 'outputs'),
    metaDir: async p => path.join(p.path, '.takeloop'),
    rendering: async () => (renderBusy-- > 0 ? 'a render is running (x)' : null),
    hold: async fn => { holdFn = fn; },
    sleep: async () => { },
    shootHf: async () => { throw new Error('not HF'); },
    now: () => new Date(2026, 10, 28, 12),
    run: async (cmd, args) => {
      if (cmd === 'ffprobe') { const pr = probes[path.basename(args[args.length - 1])]; return { code: 0, stdout: JSON.stringify({ streams: [{ codec_type: 'video', width: pr.w, height: pr.h, avg_frame_rate: '30/1', codec_name: 'h264', profile: 'High', pix_fmt: 'yuv420p' }, { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000' }], format: { duration: '200' } }), stderr: '' }; }
      holds.push(holdFn && holdFn()); ran.push(args); fs.writeFileSync(args[args.length - 1], 'out'); return { code: 0, stdout: '', stderr: '' };
    },
  });
  const p = { id: 'hello1', title: 'Hello: film', name: 'hello', path: film, outputs: [], latest: null };
  const opts = { presets: ['ig-reels', 'yt-16x9', 'master'], cover: { t: 2 } };
  const st = startExport(p, opts);
  assert.equal(busy(), true);
  assert.equal(startExport(p, opts), st);   // joins
  assert.throws(() => startExport(p, { presets: ['tiktok'] }), e => e.code === 409 && /already running \(ig-reels, yt-16x9, master\)/.test(e.message));   // never the other pack
  await settled();
  const s = status('hello1');
  assert.equal(s.state, 'done', s.error);
  assert.equal(path.relative(path.join(TMP, 'outputs'), s.dir), path.join('2026-11-28', 'Hello- film'));
  assert.deepEqual(s.files.sort(), ['CREDITS.md', 'Hello- film_ig-reels.mp4', 'Hello- film_master.mp4', 'Hello- film_yt-16x9.mp4', 'caption.md', 'captions.srt', 'cover.jpg', 'export.json']);
  assert.ok(holds.every(Boolean), 'every ffmpeg step holds the render queue');
  assert.equal(holdFn(), null, 'the hold is released after the export');
  const m = JSON.parse(fs.readFileSync(path.join(s.dir, 'export.json'), 'utf8'));
  assert.equal(m.presets.find(x => x.id === 'ig-reels').from, 'hello_reel_v1.mp4');
  assert.equal(m.presets.find(x => x.id === 'ig-reels').fit, 'exact');
  assert.equal(m.presets.find(x => x.id === 'yt-16x9').from, 'hello_v1.mp4');
  assert.equal(m.presets.find(x => x.id === 'master').copy, 'all');
  assert.equal(m.cover.t, 2);
  assert.ok(s.warnings.some(w => /ig-reels: TOO LONG/.test(w)), 'a 200 s film is too long for Reels');
  assert.match(fs.readFileSync(path.join(s.dir, 'CREDITS.md'), 'utf8'), /\[Beat\]/);
  assert.match(fs.readFileSync(path.join(s.dir, 'captions.srt'), 'utf8'), /Hello world\./);
  assert.match(exportText(s), /NEXT: fill in .*caption\.md/);
  // the caller never received it: the same request returns it, it does not write a second folder
  assert.equal(startExport(p, opts), s);
  markDelivered(s);
  const again = startExport(p, opts); await settled();
  assert.notEqual(again, s); assert.match(status('hello1').dir, /Hello- film_2$/);
  assert.throws(() => startExport({ ...p, id: 'other' }, { presets: ['nope'] }), /Unknown preset/);
});

test('chooseSource: the scan\'s null format is final (a default film named brand-square stays default)', () => {
  const F = [{ id: 'reel', w: 1080, h: 1920 }, { id: 'square', w: 1080, h: 1080 }];
  const outputs = [{ rel: 'brand-square_v1.mp4', name: 'brand-square_v1.mp4', role: 'final', mtime: 1, format: null }];
  assert.equal(chooseSource({ preset: { id: 'ig-reels', w: 1080, h: 1920 }, outputs, formats: F })?.rel, 'brand-square_v1.mp4');
  assert.equal(chooseSource({ preset: { id: 'ig-feed-1x1', w: 1080, h: 1080 }, outputs, formats: F }).warn != null, true);   // no square render: the default, warned
});

test('wordFiles: project.json lang is a language tag only, never a path (captions.<lang>.srt stays in the pack folder)', async () => {
  put('langfilm/words.json', '[]');
  for (const bad of ['x/../../../evil', '..\evil', 'en/../x', { a: 1 }, 42, '']) {
    const ws = await wordFiles(path.join(TMP, 'langfilm'), bad);
    assert.equal(JSON.stringify(ws.map(w => w.lang)), JSON.stringify(['']), String(bad));
  }
  assert.equal((await wordFiles(path.join(TMP, 'langfilm'), 'pt-BR'))[0].lang, 'pt-br');
});

test('noVersionMessage: versions are numbered per format, so the message names the default format and its numbers', () => {
  const formats = [{ id: 'wide', w: 1920, h: 1080 }, { id: 'square', w: 1080, h: 1080 }];
  const versions = [{ v: 1, file: 'f_v1.mp4' }, { v: 2, file: 'f_v2.mp4' }, { v: 3, file: 'f_square_v3.mp4', format: 'square' }, { v: 4, file: 'f_preview_v4.mp4', kind: 'preview' }];
  const outputs = [{ name: 'f_v1.mp4', role: 'final', format: null }, { name: 'f_square_v5.mp4', role: 'final', format: 'square' }];
  const m = noVersionMessage({ version: 3, versions, outputs, formats });
  assert.match(m, /default-format \(wide\) version v3/); assert.match(m, /has v1, v2\./);
  assert.equal(noVersionMessage({ version: 3, versions, outputs, formats: [] }), 'This film has no version v3.');
});

test('export: the .srt comes from the film\'s captions (edited lines win over the word timings); a synthetic voice is credited', async () => {
  const film = path.join(TMP, 'voiced');
  put('voiced/voiced_v1.mp4', 'v');
  put('voiced/.takeloop/versions.json', JSON.stringify([{ v: 1, file: 'voiced_v1.mp4', kind: 'final' }]));
  put('voiced/.takeloop/project.json', JSON.stringify({}));
  put('voiced/.takeloop/voice.json', JSON.stringify({ current: 'voiceover', takes: { voiceover: { file: 'voice/voiceover.mp3', lang: 'ur' } } }));
  put('voiced/.takeloop/sources.json', JSON.stringify([{ title: 'Voice-over "voiceover"', file: 'voice/voiceover.mp3', creator: 'edge-tts, voice ur-PK-UzmaNeural', synthetic: true }]));
  put('voiced/voice/words.json', JSON.stringify([{ w: 'یہ', start: 0, end: 0.4 }, { w: 'جملہ', start: 0.4, end: 0.9 }, { w: 'ہے۔', start: 0.9, end: 1.2 }]));
  put('voiced/voice/captions.json', JSON.stringify({ version: 1, lang: 'ur', edited: true, lines: [{ text: 'یہ نیا جملہ ہے', start: 0.1, end: 1.3 }] }));
  configureExport({
    tools: async () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }), outputsDir: async () => path.join(TMP, 'outputs-v'), metaDir: async p => path.join(p.path, '.takeloop'),
    rendering: async () => null, hold: async () => { }, sleep: async () => { }, shootHf: async () => { throw new Error('not HF'); }, now: () => new Date(2026, 10, 29, 12),
    run: async (cmd, args) => { if (cmd === 'ffprobe') return { code: 0, stdout: JSON.stringify({ streams: [{ codec_type: 'video', width: 1080, height: 1920, avg_frame_rate: '30/1', codec_name: 'h264', profile: 'High', pix_fmt: 'yuv420p' }, { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000' }], format: { duration: '4' } }), stderr: '' }; fs.writeFileSync(args[args.length - 1], 'out'); return { code: 0, stdout: '', stderr: '' }; },
  });
  startExport({ id: 'voiced1', title: 'Voiced', name: 'voiced', path: film, outputs: [], latest: null }, { presets: ['master'] });
  await settled();
  const s = status('voiced1');
  assert.equal(s.state, 'done', s.error);
  assert.ok(s.files.includes('captions.ur.srt') && !s.files.includes('captions.srt'), 'one .srt, named by the captions\' language');
  const srt = fs.readFileSync(path.join(s.dir, 'captions.ur.srt'), 'utf8');
  assert.equal(srt, '1\n00:00:00,100 --> 00:00:01,300\nیہ نیا جملہ ہے\n');
  const m = JSON.parse(fs.readFileSync(path.join(s.dir, 'export.json'), 'utf8'));
  assert.deepEqual(m.captions, [{ lang: 'ur', file: 'captions.ur.srt', from: 'voice/captions.json', cues: 1, edited: true }]);
  assert.match(fs.readFileSync(path.join(s.dir, 'CREDITS.md'), 'utf8'), /Voice-over "voiceover" by edge-tts, voice ur-PK-UzmaNeural \(synthetic voice\)/);
});

test('export: a film\'s own root words.json keeps the old path (transcript offset, captions.srt)', async () => {
  const film = path.join(TMP, 'rootwords');
  put('rootwords/rootwords_v1.mp4', 'v');
  put('rootwords/.takeloop/versions.json', JSON.stringify([{ v: 1, file: 'rootwords_v1.mp4', kind: 'final' }]));
  put('rootwords/.takeloop/project.json', JSON.stringify({ transcript: { offset: 2 } }));
  put('rootwords/words.json', JSON.stringify([[0, 0.5, 'Hello'], [0.5, 1, 'world.']]));
  configureExport({
    tools: async () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }), outputsDir: async () => path.join(TMP, 'outputs-r'), metaDir: async p => path.join(p.path, '.takeloop'),
    rendering: async () => null, hold: async () => { }, sleep: async () => { }, shootHf: async () => { throw new Error('not HF'); }, now: () => new Date(2026, 10, 29, 13),
    run: async (cmd, args) => { if (cmd === 'ffprobe') return { code: 0, stdout: JSON.stringify({ streams: [{ codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '30/1', codec_name: 'h264', profile: 'High', pix_fmt: 'yuv420p' }], format: { duration: '4' } }), stderr: '' }; fs.writeFileSync(args[args.length - 1], 'out'); return { code: 0, stdout: '', stderr: '' }; },
  });
  startExport({ id: 'rootwords1', title: 'Root', name: 'rootwords', path: film, outputs: [], latest: null }, { presets: ['master'] });
  await settled();
  const s = status('rootwords1');
  assert.equal(s.state, 'done', s.error);
  assert.equal(fs.readFileSync(path.join(s.dir, 'captions.srt'), 'utf8'), '1\n00:00:02,000 --> 00:00:03,000\nHello world.\n');
});
