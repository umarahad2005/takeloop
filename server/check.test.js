import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureCheck, runProc, runCheck, lastCheck, sampleTimes, sampleStep, analyseFrames, safeZoneHits, zoneThresholds, pickPlatform, parseLoudness, audioItems, lengthItem, hfCli, summarize, shootLoop, budget, onCheck, MAX_SAMPLES, GRAY_W, GRAY_H, RESULT_FILE, LENGTH_LIMITS, settled } from './check.js';
import { NO_SOUND } from './hfaudio.js';
import { HF_ENV } from './hyperframes.js';

// tl_check with fake runners: no browser, no HyperFrames CLI, no ffmpeg is started.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-check-'));
test.after(() => { configureCheck(null); try { fs.rmSync(root, { recursive: true }); } catch { } });

const ZONES = { version: 1, note: 'approximate', platforms: [
  { id: 'ig-reels', label: 'Instagram Reels', aspect: '9:16', unsafe: [{ label: 'caption + buttons', x: 0, y: 0.78, w: 1, h: 0.22 }, { label: 'right rail', x: 0.85, y: 0.4, w: 0.15, h: 0.4 }] },
  { id: 'tiktok', label: 'TikTok', aspect: '9:16', unsafe: [{ label: 'caption', x: 0, y: 0.8, w: 1, h: 0.2 }] },
  { id: 'yt-16x9', label: 'YouTube 16:9', aspect: '16:9', unsafe: [] },
] };
const N = GRAY_W * GRAY_H;
const flat = v => new Uint8Array(N).fill(v);
const pattern = seed => { const g = new Uint8Array(N); for (let i = 0; i < N; i++) g[i] = (i * 7 + seed * 31) % 256; return g; };
let filmN = 0;
function film(name = 'film') { const dir = path.join(root, name + ++filmN); fs.mkdirSync(dir, { recursive: true }); return { id: 'abc' + filmN, title: name, path: dir }; }

// fake world: what the live page shows at each t (gray frame + text boxes), the CLI's JSON, ffmpeg's loudness text
function world({ type = 'hyperframes', w = 1080, h = 1920, dur = 8, frame = t => pattern(Math.round(t * 10)), boxes = () => [], lint = { ok: true, errorCount: 0, warningCount: 0, findings: [] }, check = { ok: true, runtime: { errorCount: 0, warningCount: 0, findings: [] } }, audio = null, loud = '', rendering = null, zones = ZONES, cli = true, mix = () => null, clock = null, budgetMs = null } = {}) {
  const log = [];
  const state = { audio };
  configureCheck({
    info: async () => ({ ok: true, type: type === 'hyperframes' ? 'hyperframes' : undefined, w, h, dur, fps: 30, durFrom: 'composition', url: '/live/x/index.html', audioPath: state.audio, audioName: state.audio ? 'audio/mix.wav' : null, revision: state.audio ? 'r2' : 'r1' }),
    mix: (p, info, onRebuilt) => { log.push(['mix']); return mix(p, info, state, onRebuilt); },
    ...(clock ? { clock } : {}), ...(budgetMs ? { budgetMs } : {}),
    runtime: async () => ({ ok: true, dir: '/rt/dist', version: '0.9.72' }),
    hfCli: async () => cli ? { bin: '/rt/bin/hyperframes.mjs', version: '0.9.72' } : null,
    rendering: async () => rendering,
    freeBrowser: async () => { log.push(['free']); },
    readZones: async () => { if (!zones) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return zones; },
    ffmpeg: () => 'ffmpeg',
    async run(cmd, args, opts) {
      log.push(['run', cmd === process.execPath ? 'node' : cmd, ...args.slice(0, 3)]);
      if (cmd === process.execPath) {
        assert.equal(opts.env.HYPERFRAMES_NO_TELEMETRY, HF_ENV.HYPERFRAMES_NO_TELEMETRY); assert.equal(opts.env.DO_NOT_TRACK, '1');
        assert.equal(opts.env.CI, '1');   // no warm-check server with its own Chrome left running after the check
        assert.ok(!args.includes('events'));
        const j = args[1] === 'lint' ? lint : check;
        return { code: 0, stdout: Buffer.from(typeof j === 'string' ? j : JSON.stringify(j)), stderr: '', timedOut: false };
      }
      return { code: 0, stdout: Buffer.alloc(0), stderr: loud, timedOut: false };
    },
    async shootHf(p, shots, opts) {
      log.push(['shootHf', shots.length, !!opts.probe]);
      return shots.map(s => { if (opts.probe) s.probe = boxes(s.t); return Buffer.from('t=' + s.t); });
    },
    async shootCanvas(p, info, times) { log.push(['shootCanvas', times.length]); return times.map(t => Buffer.from('t=' + t)); },
    async decode(bufs) { return bufs.map(b => b ? frame(+String(b).slice(2)) : null); },
    now: () => new Date('2026-11-27T10:00:00Z'),
  });
  return log;
}
const byId = (r, id) => r.items.find(i => i.id === id);

test('sample times: two a second, the last frame, capped for long films', () => {
  assert.deepEqual(sampleTimes(8, 30), [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 7.967]);
  assert.deepEqual(sampleTimes(0.5, 30), [0, 0.467]);
  assert.equal(sampleStep(10), 0.5); assert.equal(sampleStep(600), 2.5);
  const long = sampleTimes(600, 30);
  assert.ok(long.length <= MAX_SAMPLES + 1 && long.length >= MAX_SAMPLES);
  assert.ok(long.at(-1) < 600);
});

test('frames: blank and frozen stretches', () => {
  const s = [0, 1, 2, 3, 4, 5, 6, 7].map(t => ({ t, gray: t >= 2 && t <= 5 ? flat(128) : t === 7 ? flat(0) : pattern(t) }));
  const a = analyseFrames(s);
  assert.deepEqual(a.blank.map(b => b.t), [2, 3, 4, 5, 7]);
  assert.deepEqual(a.frozen, [[2, 5]]);
  // 1 s between identical samples 1 s apart is not frozen; a run running to the last sample is closed; an unreadable
  // frame ends a run
  assert.deepEqual(analyseFrames([0, 1].map(t => ({ t, gray: pattern(1) }))).frozen, []);
  assert.deepEqual(analyseFrames([0, 1, 2, 3, 4].map(t => ({ t, gray: t ? pattern(1) : pattern(0) }))).frozen, [[1, 4]]);
  assert.deepEqual(analyseFrames([0, 1, 2, 3, 4, 5].map(t => ({ t, gray: t === 4 ? null : pattern(1) }))).frozen, [[0, 3]]);
  // tiny noise (JPEG) is still the same picture; one changed region is not
  const n = pattern(3); n[5] = (n[5] + 3) % 256;
  assert.deepEqual(analyseFrames([0, 1, 2, 3].map(t => ({ t, gray: t === 2 ? n : pattern(3) }))).frozen, [[0, 3]]);
  const m = pattern(3); for (let i = 0; i < 200; i++) m[i] = 255 - m[i];
  assert.deepEqual(analyseFrames([0, 1, 2, 3].map(t => ({ t, gray: t === 2 ? m : pattern(3) }))).frozen, []);
});

test('frozen: a 3 s hold shows as about 2 s between samples a step apart and still warns', () => {
  // the picture holds 6.6–9.6 s; samples at 7, 8, 9 are identical (1 s step): a 3 s hold, not 2 s
  const s = [5, 6, 7, 8, 9, 10].map(t => ({ t, gray: t >= 7 && t <= 9 ? pattern(9) : pattern(t) }));
  assert.deepEqual(analyseFrames(s, 1).frozen, [[7, 9]]);
  // at 0.5 s: 6.6–9.6 gives identical samples 7 … 9.5 (2.5 s apart) → frozen; 7 … 9 (2 s) → not yet
  const half = t => ({ t, gray: t >= 7 && t <= 9.5 ? pattern(9) : pattern(t * 2) });
  assert.deepEqual(analyseFrames([6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10].map(half), 0.5).frozen, [[7, 9.5]]);
  assert.deepEqual(analyseFrames([6.5, 7, 7.5, 8, 8.5, 9, 9.5].map(t => ({ t, gray: t >= 7 && t <= 9 ? pattern(9) : pattern(t * 2) })), 0.5).frozen, []);
});

test('frames: the frozen item gives the length of the hold, not the span of the samples', async () => {
  const p = film('hold');
  world({ dur: 10, frame: t => t >= 6.6 && t < 9.6 ? pattern(500) : pattern(Math.round(t * 10)) });
  const r = await runCheck(p, {});
  assert.equal(byId(r, 'frames-frozen').status, 'warn');
  assert.match(byId(r, 'frames-frozen').detail, /0:07\.0–0:09\.5 \(about 3 s\)/);
});

test('safe zones: platform choice and hits', () => {
  assert.equal(pickPlatform(ZONES, 1080, 1920).id, 'ig-reels');
  assert.equal(pickPlatform(ZONES, 1920, 1080).id, 'yt-16x9');
  assert.equal(pickPlatform(ZONES, 1080, 1920, 'tiktok').id, 'tiktok');
  assert.equal(pickPlatform(ZONES, 1000, 1000), null);
  assert.equal(pickPlatform(ZONES, 1080, 1920, 'nope'), null);
  const pl = pickPlatform(ZONES, 1080, 1920);
  const hits = safeZoneHits([
    { t: 1, boxes: [{ text: 'Title', sel: '#t1', x: 0.1, y: 0.1, w: 0.8, h: 0.1 }, { text: 'Buy now', sel: '#cta', x: 0.2, y: 0.85, w: 0.5, h: 0.05 }] },
    { t: 2, boxes: [{ text: 'Edge', sel: '#e', x: 0.2, y: 0.74, w: 0.5, h: 0.05 }, { text: 'Off', sel: '#o', x: 0.9, y: 0.1, w: 0.2, h: 0.05 }] },
  ], pl);
  assert.deepEqual(hits.map(h => [h.text, h.status, h.zone]), [['Buy now', 'fail', 'caption + buttons'], ['Edge', 'warn', 'caption + buttons'], ['Off', 'warn', 'outside the frame']]);
  // the thresholds come from zones.json (the player's badge reads the same keys); broken values fall back
  assert.deepEqual(zoneThresholds({ warnAt: 0.2, failAt: 0.6 }), { warnAt: 0.2, failAt: 0.6 });
  assert.deepEqual(zoneThresholds({ warnAt: 0.7, failAt: 0.6 }), { warnAt: 0.1, failAt: 0.5 });
  assert.deepEqual(zoneThresholds({ warnAt: 'x' }), { warnAt: 0.1, failAt: 0.5 });
  const edge = [{ t: 2, boxes: [{ text: 'Edge', sel: '#e', x: 0.2, y: 0.74, w: 0.5, h: 0.05 }] }];   // 20 % in the band
  assert.equal(safeZoneHits(edge, pl, { warnAt: 0.25, failAt: 0.5 }).length, 0);
  assert.equal(safeZoneHits(edge, pl, { warnAt: 0.1, failAt: 0.15 })[0].status, 'fail');
  // the shipped zones.json and check.js agree on the defaults
  const real = JSON.parse(fs.readFileSync(new URL('../ui/safezones/zones.json', import.meta.url), 'utf8'));
  assert.deepEqual(zoneThresholds(real), { warnAt: 0.1, failAt: 0.5 });
  for (const [id, sec] of Object.entries(LENGTH_LIMITS)) assert.equal(real.platforms.find(x => x.id === id)?.maxSec, sec, id);
});

test('sound: parse ffmpeg ebur128 + astats; verdicts', () => {
  const text = `[Parsed_astats_0 @ 1] Channel: 1\n[Parsed_astats_0 @ 1] Peak level dB: -0.2\n[Parsed_astats_0 @ 1] Overall\n[Parsed_astats_0 @ 1] Peak level dB: -0.000000\n[Parsed_astats_0 @ 1] Flat factor: 3.5\n[Parsed_astats_0 @ 1] Peak count: 412.000000\n[Parsed_ebur128_1 @ 2] Summary:\n\n  Integrated loudness:\n    I:         -9.3 LUFS\n    Threshold: -19.8 LUFS\n\n  True peak:\n    Peak:        0.4 dBFS\n`;
  const m = parseLoudness(text);
  assert.deepEqual(m, { lufs: -9.3, truePeak: 0.4, samplePeak: -0, peakCount: 412, flat: 3.5 });
  const it = Object.fromEntries(audioItems(m, 'mix.wav').map(i => [i.id, i.status]));
  assert.deepEqual(it, { 'audio-loudness': 'warn', 'audio-true-peak': 'fail', 'audio-clipping': 'fail' });
  const ok = Object.fromEntries(audioItems({ lufs: -14.6, truePeak: -1.4, samplePeak: -1.6, peakCount: 2, flat: 0 }, 'm').map(i => [i.id, i.status]));
  assert.deepEqual(ok, { 'audio-loudness': 'pass', 'audio-true-peak': 'pass', 'audio-clipping': 'pass' });
  assert.equal(audioItems({ lufs: -70.0, truePeak: -Infinity, samplePeak: -Infinity }, 'm')[0].status, 'warn');
  assert.equal(audioItems(parseLoudness('nothing'), 'm')[0].status, 'skip');
});

test('length against the platform limit', () => {
  assert.equal(lengthItem(95, 'composition', { id: 'ig-reels' }).status, 'pass');
  assert.equal(lengthItem(181, 'composition', { id: 'ig-reels' }).status, 'warn');
  assert.equal(lengthItem(120, 'composition', { id: 'yt-shorts' }).status, 'pass');
  assert.equal(lengthItem(181, 'composition', { id: 'yt-shorts' }).status, 'warn');
  assert.match(lengthItem(100, 'composition', { id: 'fb-reels', maxSec: 90, maxNote: 'boost limit' }).detail, /allows 90 s \(boost limit\)/);
  assert.equal(lengthItem(400, 'composition', { id: 'tiktok' }).status, 'pass');
  assert.equal(lengthItem(400, 'composition', { id: 'x', maxSec: 300 }).status, 'warn');
  assert.equal(lengthItem(10, 'composition', null).status, 'skip');
  assert.match(summarize([{ id: 'a', status: 'fail' }, { id: 'b', status: 'warn' }, { id: 'c', status: 'pass' }], 'F', 'ig-reels'), /1 fail, 1 warn, 1 pass, 0 skip — fix: a; look at: b/);
});

test('the CLI is the located runtime\'s own bin/hyperframes.mjs, inside its package', async () => {
  const files = { [path.join('/rt', 'package.json')]: JSON.stringify({ name: 'hyperframes', version: '0.9.72', bin: { hyperframes: './bin/hyperframes.mjs' } }) };
  const readFile = async f => { if (f in files) return files[f]; throw new Error('ENOENT'); };
  const r = await hfCli({ ok: true, dir: path.join('/rt', 'dist') }, { readFile, exists: () => true });
  assert.equal(r.bin, path.resolve('/rt', 'bin', 'hyperframes.mjs'));
  files[path.join('/rt', 'package.json')] = JSON.stringify({ name: 'hyperframes', bin: { hyperframes: '../../evil.mjs' } });
  assert.equal(await hfCli({ ok: true, dir: path.join('/rt', 'dist') }, { readFile, exists: () => true }), null);
  assert.equal(await hfCli({ ok: false }), null);
});

test('a HyperFrames film: lint, check, frames, safe zones, sound, length; the result is kept as check.json', async () => {
  const p = film('reel');
  const audio = path.join(p.path, 'mix.wav'); fs.writeFileSync(audio, 'RIFF');
  const log = world({
    dur: 200,
    frame: t => t >= 80 ? flat(10) : pattern(Math.round(t * 2)),
    boxes: t => [{ text: 'Swipe up', sel: '#cta', x: 0.1, y: 0.86, w: 0.6, h: 0.05 }],
    lint: { ok: false, errorCount: 1, warningCount: 0, findings: [{ code: 'missing_timeline', severity: 'error', message: 'No timeline', file: 'index.html' }] },
    check: { ok: true, runtime: { errorCount: 0, warningCount: 0, findings: [] }, craft: { errorCount: 0, warningCount: 1, findings: [{ code: 'line_unread', severity: 'warning', message: 'short', time: 6.2 }] } },
    audio, loud: '  Integrated loudness:\n    I:         -14.4 LUFS\n  True peak:\n    Peak:       -2.0 dBFS\n] Overall\n] Peak level dB: -2.1\n] Flat factor: 0\n] Peak count: 2\n',
  });
  const r = await runCheck(p, {});
  const st = Object.fromEntries(r.items.map(i => [i.id, i.status]));
  assert.deepEqual(st, { 'hf-lint': 'fail', 'hf-check': 'warn', 'frames-blank': 'warn', 'frames-frozen': 'warn', 'safe-zones': 'fail', 'audio-loudness': 'pass', 'audio-true-peak': 'pass', 'audio-clipping': 'pass', length: 'warn' });
  assert.equal(r.platform, 'ig-reels'); assert.equal(r.ok, false);
  assert.equal(byId(r, 'hf-check').at, 6.2);
  assert.equal(byId(r, 'frames-frozen').at, 80);
  assert.match(byId(r, 'safe-zones').detail, /"Swipe up" \(#cta\) 100% in "caption \+ buttons"/);
  assert.match(r.summary, /fix: hf-lint, safe-zones/);
  // strictly one after the other: lint, check, then the frames, then ffmpeg
  assert.deepEqual(log.map(x => x[0] === 'run' ? x[1] + ':' + (x[1] === 'node' ? x[3] : 'ffmpeg') : x[0]), ['node:lint', 'free', 'node:check', 'shootHf', 'mix', 'ffmpeg:ffmpeg']);
  assert.equal(log.find(x => x[0] === 'shootHf')[1], 241);   // 240 samples 0.833 s apart (a long film) and the last frame
  assert.match(byId(r, 'frames-blank').detail + byId(r, 'frames-frozen').detail, /frozen/);
  const kept = JSON.parse(fs.readFileSync(path.join(p.path, '.takeloop', RESULT_FILE), 'utf8'));
  assert.equal(kept.summary, r.summary);
  assert.deepEqual(await lastCheck(p), kept);
});

test('a HyperFrames film never opened live: its mix is built first, so clipped sound is caught before tl_live', async () => {
  const p = film('loud');
  const mixFile = path.join(p.path, 'audio', 'mix.wav');
  let rebuilt = 0;
  const log = world({
    dur: 8,
    mix: async (pp, info, state, onRebuilt) => { assert.equal(info.audioPath, null); fs.mkdirSync(path.dirname(mixFile), { recursive: true }); fs.writeFileSync(mixFile, 'RIFF'); state.audio = mixFile; onRebuilt?.(); return { action: 'built', file: mixFile }; },
    loud: '  Integrated loudness:\n    I:          0.9 LUFS\n  True peak:\n    Peak:        0.1 dBFS\n] Overall\n] Peak level dB: 0.000000\n] Flat factor: 12\n] Peak count: 294240\n',
  });
  const r = await runCheck(p, { onRebuilt: () => rebuilt++ });
  assert.equal(byId(r, 'audio-clipping').status, 'fail'); assert.equal(byId(r, 'audio-true-peak').status, 'fail');
  assert.match(byId(r, 'audio-clipping').detail, /294240 samples/);
  assert.equal(r.film.revision, 'r2', 'the revision read after the mix was built');
  assert.equal(rebuilt, 1);
  assert.equal(r.ok, false);
  assert.ok(log.findIndex(x => x[0] === 'mix') < log.findIndex(x => x[0] === 'run' && x[1] === 'ffmpeg'));
  // no sound clips: a quiet skip; a failed build: a skip that names the reason
  world({ mix: async () => ({ action: 'skipped', reason: NO_SOUND }) });
  let a = byId(await runCheck(film('mute'), {}), 'audio');
  assert.equal(a.status, 'skip'); assert.match(a.detail, /no sound clips/);
  world({ mix: async () => ({ action: 'failed', reason: 'ffmpeg exited 1' }) });
  a = byId(await runCheck(film('broken'), {}), 'audio');
  assert.equal(a.status, 'skip'); assert.match(a.detail, /not built: ffmpeg exited 1/);
  world({ mix: async () => null });   // the live mixer caught an error
  a = byId(await runCheck(film('threw'), {}), 'audio');
  assert.equal(a.status, 'skip'); assert.match(a.detail, /could not be built/);
});

test('the time budget: steps not started once it is used up are skips, and the result still comes back', async () => {
  let now = 0;
  const p = film('slow');
  // lint takes 250 s on this fake clock: everything after it is out of time
  const calls = [];
  configureCheck({
    info: async () => ({ ok: true, type: 'hyperframes', w: 1080, h: 1920, dur: 8, fps: 30, url: '/live/x/', revision: 'r' }),
    runtime: async () => ({ ok: true, dir: '/rt/dist' }), hfCli: async () => ({ bin: '/rt/bin/hyperframes.mjs' }),
    rendering: async () => null, freeBrowser: async () => { }, readZones: async () => ZONES, ffmpeg: () => 'ffmpeg',
    async run(cmd, args, opts) { calls.push([args[1], opts.timeoutMs]); now += 250e3; return { code: 0, stdout: Buffer.from('{"errorCount":0,"warningCount":0,"findings":[]}'), stderr: '', timedOut: false }; },
    shootHf: async () => { calls.push(['shoot']); return []; }, mix: () => { calls.push(['mix']); return null; },
    clock: () => now, budgetMs: 240e3,
  });
  const r = await runCheck(p, {});
  assert.deepEqual(calls.map(c => c[0]), ['lint']);
  assert.equal(calls[0][1], 60e3);
  for (const id of ['hf-check', 'frames-blank', 'frames-frozen', 'safe-zones', 'audio']) { assert.equal(byId(r, id).status, 'skip', id); assert.match(byId(r, id).detail, /time budget used up/, id); }
  assert.equal(byId(r, 'hf-lint').status, 'pass');
  assert.ok(byId(r, 'length'));
  // a step's own limit is cut to what is left
  const b = budget(100e3, () => now); now += 70e3;
  assert.equal(b.cap(60e3), 30e3); assert.equal(b.out(), false); now += 30e3; assert.equal(b.out(), true); assert.equal(b.cap(60e3), 1000);
});

test('shootLoop: a shot over its time is null; three failures in a row or the deadline end the loop', async () => {
  let n = 0;
  const out = await shootLoop([0, 1, 2, 3, 4, 5], async t => { n++; if (t >= 1) await new Promise(r => setTimeout(r, 200)); return Buffer.from('x'); }, { shotMs: 20 });
  assert.equal(out.length, 6); assert.ok(Buffer.isBuffer(out[0])); assert.ok(out.slice(1).every(b => b === null));
  assert.equal(n, 4, 'the shot that timed out three times in a row stops the loop');
  let now = 0, m = 0;
  const cut = await shootLoop([0, 1, 2, 3], async () => { m++; now += 10; return Buffer.from('y'); }, { deadline: 15, clock: () => now });
  assert.deepEqual(cut.map(b => !!b), [true, true, false, false]); assert.equal(m, 2);
  const flaky = await shootLoop([0, 1, 2, 3, 4], async t => { if (t % 2) throw new Error('x'); return Buffer.from('z'); });
  assert.deepEqual(flaky.map(b => !!b), [true, false, true, false, true], 'failures not in a row do not stop it');
});

test('a finished check is announced once, however many calls joined it', async () => {
  const p = film('announce'), seen = [];
  world({ dur: 2 });
  const off = onCheck((id, r) => seen.push([id, !!r.items]));
  try { const a = runCheck(p), b = runCheck(p); await Promise.all([a, b]); await settled(); }
  finally { off(); }
  assert.deepEqual(seen, [[p.id, true]]);
});

test('a canvas film: own page shots, no CLI, no safe zones, no sound → skip', async () => {
  const p = film('canvas');
  const log = world({ type: 'canvas', w: 1920, h: 1080, dur: 10 });
  const r = await runCheck(p, {});
  const st = Object.fromEntries(r.items.map(i => [i.id, i.status]));
  assert.deepEqual(st, { 'frames-blank': 'pass', 'frames-frozen': 'pass', 'safe-zones': 'skip', audio: 'skip', length: 'pass' });
  assert.equal(r.platform, 'yt-16x9');
  assert.deepEqual(log.map(x => x[0]), ['shootCanvas']);
  assert.equal(r.ok, true); assert.match(r.summary, /all clear/);
});

test('while a render runs no browser starts: check and frames are skipped with the reason; lint still runs', async () => {
  const p = film('busy');
  const log = world({ rendering: 'a render is running (Other film)' });
  const r = await runCheck(p, {});
  for (const id of ['hf-check', 'frames-blank', 'frames-frozen', 'safe-zones']) { assert.equal(byId(r, id).status, 'skip', id); assert.match(byId(r, id).detail, /render is running/); }
  assert.equal(byId(r, 'hf-lint').status, 'pass');
  assert.deepEqual(log.map(x => x[0] === 'run' ? x[3] : x[0]), ['lint', 'mix']);   // the mix is ffmpeg, not a browser
});

test('missing pieces are skips, not failures: no CLI, no zones file, CLI output that is not JSON; unknown platform is refused', async () => {
  let p = film('nocli');
  world({ cli: false, zones: null });
  let r = await runCheck(p, {});
  assert.equal(byId(r, 'hf-lint').status, 'skip'); assert.equal(byId(r, 'hf-check').status, 'skip');
  assert.match(byId(r, 'safe-zones').detail, /zones\.json/);
  assert.equal(byId(r, 'length').status, 'skip');
  r = await runCheck(p, { platform: 'yt-shorts' });   // no zones file: the length limit still applies
  assert.equal(byId(r, 'length').status, 'pass'); assert.equal(r.platform, 'yt-shorts');
  p = film('junk');
  world({ lint: 'Error: something broke', check: 'oops' });
  r = await runCheck(p, {});
  assert.equal(byId(r, 'hf-lint').status, 'skip'); assert.equal(byId(r, 'hf-check').status, 'skip');
  await assert.rejects(runCheck(p, { platform: 'myspace' }), /Unknown platform "myspace"/);
});

test('one check at a time; asking again for the same film joins the running check', async () => {
  const p = film('one'), q = film('two');
  let inFlight = 0, max = 0, shoots = 0;
  configureCheck({
    info: async () => ({ ok: true, type: 'hyperframes', w: 1920, h: 1080, dur: 3, fps: 30, url: '/live/x/', revision: 'r' }),
    runtime: async () => ({ ok: false, reason: 'none' }),
    rendering: async () => null, readZones: async () => ZONES, ffmpeg: () => 'ffmpeg',
    async shootHf(pp, shots) { shoots++; inFlight++; max = Math.max(max, inFlight); await new Promise(r => setTimeout(r, 20)); inFlight--; return shots.map(() => null); },
    decode: async b => b.map(() => null), run: async () => ({ code: 0, stdout: Buffer.alloc(0), stderr: '' }), mix: () => null,
  });
  const a1 = runCheck(p), a2 = runCheck(p), b1 = runCheck(q);
  assert.equal(a1, a2);
  await Promise.all([a1, b1]); await settled();
  assert.equal(max, 1); assert.equal(shoots, 2);
});

test('hfshot probe: evaluated after each shot, stored on the shot, the return keeps its shape', async () => {
  const hf = await import('./hfshot.js');
  const evals = [];
  hf.configureHfShot({
    launch: async () => ({ isConnected: () => true, close: async () => { }, async newPage() { return {
      async setViewport() { }, async goto() { }, async waitForFunction() { return { jsonValue: async () => true }; },
      async evaluate(fn, t) { evals.push(t === undefined ? (String(fn).includes('HF_INFO') ? 'info' : String(fn).includes('renderOutAsync') ? 'ok?' : 'probe') : 'seek'); return t === undefined && String(fn).includes('HF_INFO') ? 8 : String(fn).includes('probeMarker') ? [{ text: 'x' }] : true; },
      async screenshot() { return Buffer.from('JPEG'); } }; } }),
    info: async () => ({ ok: true, type: 'hyperframes', url: '/live/x/index.html', w: 100, h: 100, dur: 8, revision: 'r' }),
    guard: async () => ({ running: false }),
  });
  try {
    const shots = [{ t: 1 }, { t: 2 }];
    const out = await hf.shoot({ id: 'p1' }, shots, { probe: function probeMarker() { return []; } });
    assert.equal(out.length, 2); assert.ok(out.every(Buffer.isBuffer));
    assert.deepEqual(shots.map(s => s.probe), [[{ text: 'x' }], [{ text: 'x' }]]);
    const plain = [{ t: 1 }]; await hf.shoot({ id: 'p1' }, plain);
    assert.equal('probe' in plain[0], false);
  } finally { await hf.closeBrowser(); hf.configureHfShot(null); }
});

test('runProc: a timed-out child is stopped through killTree (its whole process tree), not child.kill alone', async () => {
  let called = null;
  const r = await runProc(process.execPath, ['-e', 'setTimeout(() => { }, 20000)'], { timeoutMs: 300, killTree: async pid => { called = pid; process.kill(pid); } });
  assert.equal(r.timedOut, true); assert.ok(called > 0);
});
