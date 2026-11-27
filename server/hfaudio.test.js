// server/hfaudio.js (the sound of a HyperFrames film) and the templates/hyperframes-film starter.
// Parsing and the ffmpeg graph are checked without ffmpeg; the end-to-end mix runs only when ffmpeg is on PATH.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { parseHtml, clipTree, collectTracks, resolveTracks, mixArgs, mixKey, ensureMix, describeMix, SAMPLE_RATE, isHfProject } from './hfaudio.js';
import { readRootAttrs, isHyperframesPage, pinnedVersion } from './hyperframes.js';
import { filmMetaDir } from './compat.js';
import { hfScenes } from '../ui/review/scenes.js';

const tmpDirs = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-hfaudio-')); tmpDirs.push(d); return d; };
test.after(() => { for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { } } });
const write = (dir, rel, text) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };

const ROOT_PAGE = `<!doctype html><html><head><script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
<style>audio { display:none } /* <audio src="style.mp3" data-start="0"> */</style></head><body>
<!-- <audio id="commented" src="nope.mp3" data-start="0" data-duration="2"></audio> -->
<div id="root" data-composition-id="main" data-start="0" data-duration="20" data-width="1080" data-height="1920">
  <audio id="bed" src="assets/music.mp3" data-start="0" data-duration="20" data-volume="0.8" data-fade-out="1.5"></audio>
  <audio id="vo"><source src="https://example.com/x.mp3"><source src="assets/vo.wav"></audio>
  <video id="silent" src="assets/clip.mp4" data-start="2" data-duration="3" muted></video>
  <video id="talk" src="assets/talk.mp4" data-start="4" data-duration="2" data-has-audio="true" data-media-start="1.5"></video>
  <video id="mutedtalk" src="assets/talk.mp4" data-start="4" data-duration="2" data-has-audio="true" muted></video>
  <div data-hidden><audio id="hidden" src="assets/music.mp3" data-start="0"></audio></div>
  <audio id="ref" src="assets/music.mp3" data-start="intro.end"></audio>
  <div id="scene" data-composition-id="scene" data-composition-src="compositions/scene.html" data-start="10" data-duration="5"></div>
  <template><audio id="tpl" src="assets/music.mp3" data-start="0"></audio></template>
</div>
<script>const s = '<audio id="inscript" src="x.mp3" data-start="0"></audio>'; window.__timelines = {};</script>
</body></html>`;
const SCENE = `<template id="scene-template">
  <div data-composition-id="scene" data-width="1080" data-height="1920">
    <audio id="whoosh" src="assets/whoosh.wav" data-start="1" data-duration="10" data-fade-in="0.2" data-playback-rate="2"></audio>
    <div id="inner" data-composition-id="inner" data-start="2" data-duration="1"><audio id="deep" src="/assets/deep.wav" data-start="0.5" loop></audio></div>
  </div>
</template>`;

test('parseHtml: nesting, void tags, self-closing tags and blanked scripts/comments', () => {
  const doc = parseHtml('<div a="1"><img src=x><br/><span>t</span></div><!-- <p> --><script>"<b>"</script><p x=\'2\'>');
  const [div, script, p] = doc.children;
  assert.equal(div.tag, 'div'); assert.deepEqual(div.children.map(c => c.tag), ['img', 'br', 'span']);
  assert.equal(script.tag, 'script'); assert.equal(script.children.length, 0);
  assert.equal(p.attrs.x, '2');
});

test('collectTracks: root and sub-composition clips, offsets, windows and the CLI rules for which media sound', async () => {
  const dir = tmp();
  write(dir, 'index.html', ROOT_PAGE); write(dir, 'compositions/scene.html', SCENE);
  const r = await collectTracks(dir);
  assert.equal(r.duration, 20);
  const by = Object.fromEntries(r.tracks.map(t => [t.id, t]));
  assert.deepEqual(Object.keys(by).sort(), ['bed', 'deep', 'talk', 'vo', 'whoosh']);   // muted/hidden/template/script/comment ones are out
  assert.equal(by.bed.volume, 0.8); assert.equal(by.bed.fadeOut, 1.5); assert.equal(by.bed.end, 20);
  assert.equal(by.vo.src, 'assets/vo.wav'); assert.equal(by.vo.start, 0); assert.equal(by.vo.end, 20);   // no duration: until the film ends
  assert.equal(by.talk.kind, 'video'); assert.equal(by.talk.mediaStart, 1.5); assert.deepEqual([by.talk.start, by.talk.end], [4, 6]);
  // inside the scene (host starts at 10, lasts 5): local times shift by 10 and stop at 15
  assert.deepEqual([by.whoosh.start, by.whoosh.end, by.whoosh.rate, by.whoosh.fadeIn], [11, 15, 2, 0.2]);
  assert.equal(by.whoosh.from, 'compositions/scene.html');
  // src resolves against the root page's folder, not compositions/
  assert.equal(by.whoosh.file, path.join(dir, 'assets', 'whoosh.wav'));
  // a nested inline composition: 10 + 2 + 0.5 = 12.5, cut at the inner window's end 13
  assert.deepEqual([by.deep.start, by.deep.end, by.deep.loop], [12.5, 13, true]);
  assert.equal(by.deep.file, path.join(dir, 'assets', 'deep.wav'));
  assert.ok(r.warnings.some(w => /#ref/.test(w) && /not a number/.test(w)));
  assert.ok(r.warnings.some(w => /remote/.test(w)) === false, 'a remote <source> with a local one next to it takes the local one');
  assert.equal(r.sources.length, 2);
});

test('clipTree: the clips from the markup, a mounted sub-composition holds its own; hfScenes turns them into spans', async () => {
  const dir = tmp();
  write(dir, 'index.html', ROOT_PAGE.replace('<div id="scene" data-composition-id="scene" data-composition-src="compositions/scene.html" data-start="10" data-duration="5"></div>',
    '<div id="intro" data-start="0" data-duration="10"><p data-start="1" data-duration="2">t</p></div><div id="scene" data-composition-id="scene" data-composition-src="compositions/scene.html" data-start="10"></div>'));
  write(dir, 'compositions/scene.html', SCENE.replace('data-width="1080"', 'data-duration="6" data-width="1080"'));
  const tree = await clipTree(dir);
  assert.equal(tree.name, 'root'); assert.equal(tree.dur, 20);
  const byName = Object.fromEntries(tree.children.map(c => [c.name, c]));
  assert.equal(byName.scene.start, 10); assert.equal(byName.scene.dur, 6, 'data-duration of the mounted composition');
  assert.deepEqual(byName.scene.children.map(c => c.name), ['whoosh', 'inner']);
  assert.equal(byName.intro.children.length, 1, 'a nested clip is the child of its clip');
  assert.ok(!tree.children.some(c => c.name === 'tpl' || c.name === 'commented'), 'templates and comments are not clips');
  assert.deepEqual(hfScenes(tree, 20).map(s => [s.name, s.t0, s.t1]), [['intro', 0, 10], ['scene', 10, 16]]);
  assert.equal(await clipTree(dir, { page: 'nope.html' }), null);
  write(dir, 'plain.html', '<html><body><canvas></canvas></body></html>');
  assert.equal(await clipTree(dir, { page: 'plain.html' }), null);
});

test('collectTracks: a page that is not a composition and a missing sub-composition', async () => {
  const dir = tmp();
  write(dir, 'index.html', '<html><body><audio src="a.mp3"></audio></body></html>');
  const r = await collectTracks(dir); assert.equal(r.duration, null); assert.equal(r.tracks.length, 0); assert.match(r.warnings[0], /no root element/);
  write(dir, 'index.html', '<div data-composition-id="m" data-duration="3"><div data-composition-id="x" data-composition-src="gone.html"></div></div>');
  const r2 = await collectTracks(dir); assert.equal(r2.duration, 3); assert.match(r2.warnings[0], /gone\.html: file not found/);
});

test('resolveTracks: missing files, sources without sound, open ends from the source length, fades that do not fit', async () => {
  const files = { 'a.wav': { audio: true, dur: 30 }, 'b.mp4': { audio: false, dur: 5 }, 'c.wav': { audio: true, dur: 4 } };
  const run = async (cmd, args) => { const f = files[path.basename(args.at(-1))]; return { code: 0, stdout: JSON.stringify({ format: { duration: String(f.dur) }, streams: [{ codec_type: 'video' }, ...(f.audio ? [{ codec_type: 'audio' }] : [])] }), stderr: '' }; };
  const stat = async f => { if (!files[path.basename(f)]) throw new Error('ENOENT'); return { size: 10, mtimeMs: 1000 }; };
  const t = (id, file, o = {}) => ({ id, kind: 'audio', src: file, file: '/x/' + file, start: 0, end: null, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0, rate: 1, loop: false, ...o });
  const r = await resolveTracks([t('a', 'a.wav', { start: 2 }), t('b', 'b.mp4', { kind: 'video' }), t('gone', 'gone.wav'), t('c', 'c.wav', { start: 1, mediaStart: 1, fadeIn: 2, fadeOut: 2 }), t('cr', 'c.wav', { rate: 2 })], { duration: 10, run, stat });
  const by = Object.fromEntries(r.tracks.map(x => [x.id, x]));
  assert.deepEqual(Object.keys(by), ['a', 'c', 'cr']);
  assert.equal(by.a.end, 10);                 // the film ends before the source
  assert.equal(by.c.end, 4);                  // 1 + (4 - 1)
  assert.equal(by.c.fadeIn + by.c.fadeOut, 3); // 2 + 2 squeezed into 3 s
  assert.equal(by.cr.end, 2);                 // 4 s of source at double speed
  assert.ok(r.warnings.some(w => /gone\.wav not found/.test(w)));
  assert.ok(!r.warnings.some(w => /b\.mp4/.test(w)), 'a silent video is not a warning');
});

test('mixArgs: the CLI graph order, exact length, sample-accurate delays; one track and no track', () => {
  const t = { file: 'm.mp3', start: 1.5, end: 4, mediaStart: 0.5, volume: 0.8, fadeIn: 0.25, fadeOut: 1, rate: 1, loop: false };
  const two = mixArgs([t, { ...t, file: 'v.wav', start: 0, end: 2, fadeIn: 0, fadeOut: 0, rate: 0.25, loop: true }], 5, 'out.wav');
  const g = two[two.indexOf('-filter_complex') + 1];
  assert.match(g, /\[0:a\]asetpts=PTS-STARTPTS,atrim=start=0\.5:end=3,asetpts=PTS-STARTPTS,aresample=48000,/);
  assert.ok(g.indexOf('volume=0.8') < g.indexOf('afade=t=in:st=0:d=0.25') && g.indexOf('afade=t=out:st=1.5:d=1') < g.indexOf('adelay=delays=72000S:all=1'));
  assert.match(g, /atempo=0\.5,atempo=0\.5,/);                      // 0.25 in two stages
  assert.match(g, /amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,atrim=end_sample=240000\[out\]/);
  assert.equal(g.match(/apad,atrim=end_sample=240000/g).length, 2);
  assert.ok(two.join(' ').includes('-stream_loop -1 -i v.wav'));
  assert.ok(two.join(' ').endsWith(`-ar ${SAMPLE_RATE} -ac 2 -c:a pcm_s16le -f wav out.wav`));   // -f wav: the temp name ends in .vhtmp
  assert.doesNotMatch(g, /pan=/); assert.match(mixArgs([{ ...t, channels: 1 }], 5, 'o.wav').join(' '), /\[0:a\][^;]*pan=stereo\|c0=c0\|c1=c0,aresample/);
  const one = mixArgs([t], 5, 'o.wav'); assert.match(one[one.indexOf('-filter_complex') + 1], /\[a0\]anull\[out\]$/);
  const none = mixArgs([], 2.5, 'o.wav'); assert.ok(none.join(' ').includes('anullsrc=r=48000:cl=stereo -t 2.5'));
  assert.notEqual(mixKey([{ ...t, size: 1, mtimeMs: 1 }], 5), mixKey([{ ...t, size: 1, mtimeMs: 2 }], 5));
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0 && spawnSync('ffprobe', ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0;
const samples = f => { const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=duration_ts,sample_rate,channels', '-of', 'json', f], { encoding: 'utf8', windowsHide: true }); return JSON.parse(r.stdout).streams[0]; };
const volumeAt = (f, from, len) => { const r = spawnSync('ffmpeg', ['-v', 'info', '-ss', String(from), '-t', String(len), '-i', f, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8', windowsHide: true }); const m = /max_volume: (-?[\d.]+|-inf) dB/.exec(r.stderr); return m ? (m[1] === '-inf' ? -Infinity : +m[1]) : null; };

test('ensureMix: builds an exact-length mix, stays fresh, never overwrites a mix it did not make', { skip: !hasFfmpeg && 'ffmpeg not on PATH' }, async () => {
  const dir = tmp();
  spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=3', '-ac', '1', path.join(dir, 'tone.wav')], { windowsHide: true });
  write(dir, 'index.html', `<div data-composition-id="m" data-duration="4"><audio id="t" src="tone.wav" data-start="1" data-duration="2" data-volume="0.5"></audio></div>`);
  const r = await ensureMix(dir);
  assert.equal(r.action, 'built', describeMix(r));
  const mix = path.join(dir, 'audio', 'mix.wav'), s = samples(mix);
  assert.deepEqual([+s.sample_rate, s.channels, +s.duration_ts], [48000, 2, 4 * 48000]);
  assert.ok(volumeAt(mix, 0, 0.9) < -80);                     // silent before data-start (at most 1 LSB)
  const src = volumeAt(path.join(dir, 'tone.wav'), 0, 3), got = volumeAt(mix, 1.2, 1.5);
  assert.ok(Math.abs(got - (src - 6.02)) < 0.3, `${got} dB, the mono source at 0.5 should be ${src - 6.02} dB`);   // data-volume 0.5; mono at full level on both sides
  assert.ok(volumeAt(mix, 3.1, 0.8) < -80);                   // cut at data-duration
  const stamp = JSON.parse(fs.readFileSync(path.join(filmMetaDir(dir), 'hfaudio.json'), 'utf8'));
  assert.equal(stamp.tracks[0].id, 't');
  assert.equal((await ensureMix(dir)).action, 'fresh');
  // the composition changed: rebuilt
  write(dir, 'index.html', `<div data-composition-id="m" data-duration="4"><audio id="t" src="tone.wav" data-start="0" data-duration="2"></audio></div>`);
  assert.equal((await ensureMix(dir)).action, 'built');
  // a mix someone else wrote (the user, or TakeLoop's sound editor): kept
  fs.writeFileSync(mix, fs.readFileSync(mix).subarray(0, 1000));
  const kept = await ensureMix(dir); assert.equal(kept.action, 'kept'); assert.equal(fs.statSync(mix).size, 1000);
  // no audio clips at all: silence of the film's length (the queue never makes a silent video by accident: this is the film's sound)
  const d2 = tmp(); write(d2, 'index.html', '<div data-composition-id="m" data-duration="2.5"></div>');
  const sil = await ensureMix(d2); assert.equal(sil.action, 'built'); assert.equal(+samples(path.join(d2, 'audio', 'mix.wav')).duration_ts, 2.5 * 48000);
  // the film has its own mix in another format: nothing is written
  const d3 = tmp(); write(d3, 'index.html', '<div data-composition-id="m" data-duration="2"></div>'); write(d3, 'audio/mix.mp3', 'x');
  assert.equal((await ensureMix(d3)).action, 'kept'); assert.ok(!fs.existsSync(path.join(d3, 'audio', 'mix.wav')));
  // no length anywhere: skipped, nothing written
  const d4 = tmp(); write(d4, 'index.html', '<div data-composition-id="m"></div>');
  assert.equal((await ensureMix(d4)).action, 'skipped');
  // ffmpeg missing: failed, never throws
  const d5 = tmp(); write(d5, 'index.html', '<div data-composition-id="m" data-duration="1"></div>');
  assert.equal((await ensureMix(d5, { ffmpeg: path.join(d5, 'no-ffmpeg') })).action, 'failed');
});

test('isHfProject: only HyperFrames films outside the 3D studio', () => {
  assert.equal(isHfProject({ filmType: 'hyperframes' }), true);
  assert.equal(isHfProject({ filmType: 'hyperframes', studio: 'x' }), false);
  assert.equal(isHfProject({ filmType: null }), false);
});

// ---------- the starter
const TPL = new URL('../templates/hyperframes-film/', import.meta.url);
const read = f => fs.readFileSync(new URL(f, TPL), 'utf8');

test('templates/hyperframes-film: render.js keeps the names TakeLoop reads and lets the composition give size and fps', async () => {
  const src = read('render.js');
  // scan.js renderInfo's regexes: family A with 60-frame chunks; fps/size come from the composition root (no literal)
  assert.equal(src.match(/\bCH\s*=\s*(\d+)/)?.[1], '60');
  assert.match(src, /chunks/); assert.match(src, /process\.env\.ONLY\b/);
  assert.equal(src.match(/\bFPS\s*=\s*(?:\+?\(?\s*process\.env\.FPS\s*\|\|\s*)?(\d+)/), null);
  assert.equal(src.match(/\bVW\s*=\s*(\d+)/), null); assert.equal(src.match(/\bVH\s*=\s*(\d+)/), null);
  assert.doesNotMatch(src, /seg_|part\$\{w\}/);
  // live.js pageOf
  assert.equal(src.match(/PAGE\s*=\s*process\.env\.PAGE\s*\|\|\s*['"]([\w.\-/]+\.html)['"]/)?.[1], 'index.html');
  for (const n of ['TAKELOOP_JOB', 'TAKELOOP_ENCODER', 'TAKELOOP_DIR', 'process.env.DUR', 'process.env.WK', 'process.env.PREVIEW', 'renderOutAsync', 'Page.captureScreenshot', '--force-color-profile=srgb', '--hide-scrollbars', '--mute-audio', 'deviceScaleFactor: 1', 'chunks to render', 'chunk ${c} ok — ${done} done']) assert.ok(src.includes(n), n);
  // runs in a "type": "module" project and in a CommonJS one: dynamic import() only
  assert.doesNotMatch(src, /\brequire\(|__dirname|import\.meta|^\s*import\s/m);
  assert.doesNotMatch(src, /gsap@|gsap\.min|gsap\.js/i, 'GSAP is never bundled or loaded by the render script');
  // its encoder table is the hub's
  const { ENCODER_ARGS } = await import('./encoders.js');
  const table = vm.runInNewContext('(' + src.match(/const ENCODER_ARGS = (\{[\s\S]*?\n  \});/)[1] + ')');
  for (const n of Object.keys(ENCODER_ARGS)) assert.deepEqual(JSON.parse(JSON.stringify(table[n])), ENCODER_ARGS[n], n);
});

test('templates/hyperframes-film: a valid root composition with clips, a pinned CDN GSAP and a registered timeline', () => {
  const html = read('index.html');
  assert.ok(isHyperframesPage(html));
  assert.deepEqual(readRootAttrs(html), { id: 'main', width: 1920, height: 1080, duration: 6, fps: 30 });
  assert.match(html, /data-start="0"/);
  const clips = [...html.matchAll(/<div[^>]*class="clip[^"]*"[^>]*data-start="([\d.]+)" data-duration="([\d.]+)"/g)].map(m => [+m[1], +m[2]]);
  assert.ok(clips.length >= 2 && clips.length <= 3, 'two or three clips');
  assert.ok(Math.max(...clips.map(([s, d]) => s + d)) <= 6);
  assert.match(html, /<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/gsap@\d+\.\d+\.\d+\/dist\/gsap\.min\.js"><\/script>/);
  assert.match(html, /window\.__timelines\["main"\]\s*=/);
  assert.match(html, /gsap\.timeline\(\{\s*paused:\s*true\s*\}\)/);
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.type, 'module'); assert.ok(pinnedVersion(pkg)); assert.ok(!JSON.stringify(pkg).includes('"gsap"'));
  assert.ok(fs.existsSync(new URL('README.md', TPL)));
});

test('a src with a literal % is read as written (a warning), never failing the whole mix', async () => {
  const dir = tmp();
  write(dir, 'index.html', '<div data-composition-id="m" data-duration="3"><audio id="loud" src="audio/100% loud.wav" data-start="0"></audio><audio id="ok" src="b%20c.wav" data-start="1"></audio></div>');
  const r = await collectTracks(dir);
  assert.deepEqual(r.tracks.map(t => [t.id, path.basename(t.file)]), [['loud', '100% loud.wav'], ['ok', 'b c.wav']]);
  assert.ok(r.warnings.some(w => /100% loud\.wav/.test(w)), r.warnings.join('; '));
});

test('ensureMix onlyWithSound: a composition without sound clips gets no file (the live preview asks this way)', async () => {
  const dir = tmp(); write(dir, 'index.html', '<div data-composition-id="m" data-duration="2"></div>');
  const r = await ensureMix(dir, { onlyWithSound: true, ffmpeg: path.join(dir, 'no-ffmpeg') });
  assert.equal(r.action, 'skipped'); assert.match(r.reason, /no sound clips/);
  assert.ok(!fs.existsSync(path.join(dir, 'audio', 'mix.wav')));
});

test('ensureMix without a data-duration: the mix lasts until the last clip ends (the live preview asks without a length)', { skip: !hasFfmpeg && 'ffmpeg not on PATH' }, async () => {
  const dir = tmp();
  spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', path.join(dir, 'tone.wav')], { windowsHide: true });
  write(dir, 'index.html', '<div data-composition-id="m"><audio id="a" src="tone.wav" data-start="0.5"></audio><audio id="b" src="tone.wav" data-start="0" data-duration="1"></audio></div>');
  const r = await ensureMix(dir, { onlyWithSound: true });
  assert.equal(r.action, 'built', describeMix(r));
  assert.equal(+samples(path.join(dir, 'audio', 'mix.wav')).duration_ts, 2.5 * 48000, 'the end of the last clip (0.5 + 2 s)');
  assert.equal((await ensureMix(dir, { onlyWithSound: true })).action, 'fresh');
  // only a looped clip with no end: no length to mix to
  const d2 = tmp(); fs.copyFileSync(path.join(dir, 'tone.wav'), path.join(d2, 'tone.wav'));
  write(d2, 'index.html', '<div data-composition-id="m"><audio id="l" src="tone.wav" loop></audio></div>');
  const s2 = await ensureMix(d2, { onlyWithSound: true });
  assert.equal(s2.action, 'skipped'); assert.match(s2.reason, /no data-duration/); assert.ok(!fs.existsSync(path.join(d2, 'audio', 'mix.wav')));
  // a render built the mix to its picture's length (the queue passes it): the live check keeps that length, never
  // rebuilding the same sound to "last clip end" and back
  write(d2, 'index.html', '<div data-composition-id="m"><audio id="l" src="tone.wav" loop></audio><audio id="b" src="tone.wav" data-start="0" data-duration="1"></audio></div>');
  assert.equal((await ensureMix(d2, { duration: 5 })).action, 'built');
  assert.equal((await ensureMix(d2, { onlyWithSound: true })).action, 'fresh', 'the live preview after a render');
  assert.equal(+samples(path.join(d2, 'audio', 'mix.wav')).duration_ts, 5 * 48000);
  // with data-duration: a render length a frame off it is kept too; a real change of data-duration is not
  write(d2, 'index.html', '<div data-composition-id="m" data-duration="5.04"><audio id="b" src="tone.wav" data-start="0" data-duration="1"></audio></div>');
  assert.equal((await ensureMix(d2, { duration: 5 })).action, 'built');
  assert.equal((await ensureMix(d2, { onlyWithSound: true })).action, 'fresh');
  write(d2, 'index.html', '<div data-composition-id="m" data-duration="8"><audio id="b" src="tone.wav" data-start="0" data-duration="1"></audio></div>');
  assert.equal((await ensureMix(d2, { onlyWithSound: true })).action, 'built');
  assert.equal(+samples(path.join(d2, 'audio', 'mix.wav')).duration_ts, 8 * 48000);
});

test('ensureMix: calls for one film run one after another; the temp file is a .vhtmp the live watcher ignores', async () => {
  const dir = tmp(); write(dir, 'index.html', '<div data-composition-id="m" data-duration="1"></div>');
  const order = [], outs = [];
  const run = async (cmd, args) => {
    order.push('start'); await new Promise(r => setTimeout(r, 20)); order.push('end');
    const out = args.at(-1); outs.push(out); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'RIFF');
    return { code: 0, stdout: '', stderr: '' };
  };
  const seen = [];
  const [a, b] = await Promise.all([ensureMix(dir, { run, force: true, beforeReplace: f => seen.push(f) }), ensureMix(dir, { run, force: true })]);
  assert.equal(a.action, 'built'); assert.equal(b.action, 'built');
  assert.deepEqual(order, ['start', 'end', 'start', 'end'], 'never two ffmpeg runs for one film at once');
  for (const o of outs) assert.match(path.basename(o), /^mix\.wav\.\d+-\d+\.vhtmp$/);
  assert.notEqual(outs[0], outs[1]);
  assert.deepEqual(seen, [path.join(dir, 'audio', 'mix.wav')], 'told before the rename');
});
