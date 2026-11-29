import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import {
  createDictation, createWorker, dictationSettings, sniffAudio, ffmpegArgs, wavSeconds, workerRequest, whisperCppArgs, openaiWhisperArgs,
  resolveEngine, pythonCandidates, whichAll, readRaw, ggmlName, MAX_BYTES, MAX_SEC, MODELS,
} from './dictate.js';
import { config, saveConfig } from './config.js';

const root = path.resolve(import.meta.dirname, '..');
const scratch = (name) => { const d = path.join(root, '.test-tmp', 'dictate', name + '-' + process.pid + '-' + Math.random().toString(36).slice(2, 7)); fs.mkdirSync(d, { recursive: true }); return d; };
const WEBM = Buffer.concat([Buffer.from([0x1A, 0x45, 0xDF, 0xA3]), Buffer.alloc(2000, 1)]);
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(2000)]);

// a fake ffmpeg: writes a 16 kHz mono WAV of `sec` seconds to the last argument
const ffmpegRun = (sec = 2, calls = []) => async (cmd, args) => {
  calls.push({ cmd, args });
  if (cmd === 'ffmpeg') { fs.writeFileSync(args.at(-1), Buffer.alloc(44 + Math.round(32000 * sec))); return { code: 0, stdout: '', stderr: '' }; }
  if (args.includes('-c')) return { code: 0, stdout: '1.2.1|3.12.10', stderr: '' };
  return { code: 1, stdout: '', stderr: 'not found' };
};
// a fake Python worker process speaking the JSON-lines protocol
function fakeSpawn(answer = req => ({ ok: true, text: 'hello world', language: 'en', ms: 5 }), spawned = []) {
  return (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { child.killed = true; setImmediate(() => child.emit('exit', null)); };
    let buf = '';
    child.stdin.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) { const req = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); child.requests.push(req); setImmediate(() => child.stdout.write(JSON.stringify({ id: req.id, ...answer(req) }) + '\n')); }
    });
    child.stdin.on('finish', () => { child.closed = true; setImmediate(() => child.emit('exit', 0)); });
    child.requests = []; spawned.push({ cmd, args, opts, child });
    return child;
  };
}

test('settings: defaults, known models only, language codes, translate is a strict boolean', () => {
  assert.deepEqual(dictationSettings(undefined), { engine: 'auto', model: 'small', language: 'auto', translate: false });
  assert.deepEqual(dictationSettings({ engine: 'local', model: 'base', language: 'UR', translate: true }), { engine: 'local', model: 'base', language: 'ur', translate: true });
  const bad = dictationSettings({ engine: 'cloud', model: '../../evil', language: 'en; rm -rf', translate: 'yes' });
  assert.deepEqual(bad, { engine: 'auto', model: 'small', language: 'auto', translate: false });
  assert.equal(dictationSettings({ model: 'C:\\models\\x' }).model, 'small', 'a path is not a model name');
  assert.ok(MODELS.includes('large-v3') && MODELS.includes('base.en'));
});

test('config.json keeps dictation settings, merges a partial change and repairs bad values', () => {
  assert.deepEqual(config().dictation, dictationSettings(config().dictation));
  saveConfig({ dictation: { model: 'base', language: 'en' } });
  saveConfig({ dictation: { translate: true } });
  assert.deepEqual(config().dictation, { engine: 'auto', model: 'base', language: 'en', translate: true });
  saveConfig({ dictation: { model: 'nope', engine: 'off' } });
  assert.equal(config().dictation.model, 'small'); assert.equal(config().dictation.engine, 'off');
  saveConfig({ dictation: { engine: 'auto', model: 'small', language: 'auto', translate: false } });
});

test('uploads are sniffed: webm, wav, ogg, mp4 have a fixed demuxer; anything else is refused', () => {
  assert.deepEqual(sniffAudio(WEBM), { demuxer: 'matroska', ext: 'webm' });
  assert.deepEqual(sniffAudio(WAV), { demuxer: 'wav', ext: 'wav' });
  assert.deepEqual(sniffAudio(Buffer.concat([Buffer.from('OggS'), Buffer.alloc(20)])), { demuxer: 'ogg', ext: 'ogg' });
  assert.deepEqual(sniffAudio(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypM4A '), Buffer.alloc(20)])), { demuxer: 'mov', ext: 'm4a' });
  assert.equal(sniffAudio(Buffer.from('#EXTM3U\nfile:///etc/passwd\n')), null, 'a playlist is not audio');
  assert.equal(sniffAudio(Buffer.from('{"a":1}')), null);
  assert.equal(sniffAudio(Buffer.alloc(3)), null);
  assert.equal(sniffAudio('RIFF....WAVE'), null);
});

test('ffmpeg arguments: fixed demuxer before the input, 16 kHz mono PCM, capped length', () => {
  const a = ffmpegArgs('in.webm', 'out.wav', 'matroska');
  assert.deepEqual(a.slice(a.indexOf('-f'), a.indexOf('-f') + 4), ['-f', 'matroska', '-i', 'in.webm']);
  assert.equal(a[a.indexOf('-t') + 1], String(MAX_SEC + 1));
  assert.equal(a[a.indexOf('-ar') + 1], '16000'); assert.equal(a[a.indexOf('-ac') + 1], '1');
  assert.equal(a.at(-1), 'out.wav'); assert.ok(a.includes('-nostdin'));
  assert.equal(wavSeconds(44 + 32000 * 3), 3); assert.equal(wavSeconds(10), 0);
});

test('engine arguments follow language and translate', () => {
  const s = dictationSettings({});
  assert.deepEqual(workerRequest(s, 'a.wav'), { op: 'transcribe', wav: 'a.wav', model: 'small', language: null, task: 'transcribe', device: 'cpu', compute_type: 'int8' });
  const ur = workerRequest(dictationSettings({ language: 'ur', translate: true, model: 'base' }), 'a.wav');
  assert.equal(ur.language, 'ur'); assert.equal(ur.task, 'translate'); assert.equal(ur.model, 'base');
  assert.deepEqual(whisperCppArgs({ model: 'm.bin', wav: 'a.wav', language: 'auto', translate: false }), ['-m', 'm.bin', '-f', 'a.wav', '-l', 'auto', '-t', '4', '-nt', '-np']);
  assert.deepEqual(whisperCppArgs({ model: 'm.bin', wav: 'a.wav', language: 'en', translate: true }).slice(-1), ['-tr']);
  const o = openaiWhisperArgs({ wav: 'a.wav', model: 'small', language: 'auto', translate: true, outDir: 'o' });
  assert.equal(o.includes('--language'), false); assert.equal(o[o.indexOf('--task') + 1], 'translate'); assert.equal(o[o.indexOf('--output_dir') + 1], 'o');
  assert.equal(openaiWhisperArgs({ wav: 'a', model: 'base', language: 'ur', outDir: 'o' })[4], 'ur');
  assert.equal(ggmlName('small'), 'ggml-small.bin'); assert.equal(ggmlName('turbo'), 'ggml-large-v3-turbo.bin');
});

test('which engine answers: local first, browser as the fallback, off and local-only respected', () => {
  const s = e => dictationSettings({ engine: e });
  assert.equal(resolveEngine(s('auto'), { ok: true }), 'local');
  assert.equal(resolveEngine(s('auto'), { ok: false }), 'browser');
  assert.equal(resolveEngine(s('local'), { ok: false }), 'none');
  assert.equal(resolveEngine(s('browser'), { ok: true }), 'browser');
  assert.equal(resolveEngine(s('off'), { ok: true }), 'off');
});

test('PATH lookup and Python candidates', () => {
  assert.deepEqual(pythonCandidates({}, 'win32').map(p => [p.cmd, ...p.args]), [['python'], ['py', '-3']]);
  assert.deepEqual(pythonCandidates({}, 'linux').map(p => p.cmd), ['python3', 'python']);
  assert.equal(pythonCandidates({ TAKELOOP_PYTHON: 'C:\\Py\\python.exe' }, 'win32')[0].cmd, 'C:\\Py\\python.exe');
  const have = new Set([path.join('C:\\bin', 'whisper-cli.exe'), path.join('C:\\bin', 'whisper-cli.cmd')]);
  assert.deepEqual(whichAll('whisper-cli', { env: { PATH: 'C:\\x;C:\\bin', PATHEXT: '.COM;.EXE;.BAT;.CMD' }, platform: 'win32', exists: f => have.has(f) }), [path.join('C:\\bin', 'whisper-cli.exe')], 'only real programs, never .cmd/.bat');
  assert.deepEqual(whichAll('whisper', { env: { PATH: '/a:/b' }, platform: 'linux', exists: f => f === path.join('/b', 'whisper') }), [path.join('/b', 'whisper')]);
});

test('detection: faster-whisper once (cached), then whisper.cpp, then openai-whisper, else the install hint', async () => {
  const dataDir = scratch('detect');
  let calls = 0;
  const fw = createDictation({ dataDir, platform: 'win32', env: { PATH: '' }, run: async (cmd, args) => { calls++; return cmd === 'python' && args[0] === '-c' ? { code: 0, stdout: '1.2.1|3.12.10' } : { code: 9009, stdout: '' }; } });
  const a = await fw.detect();
  assert.equal(a.kind, 'faster-whisper'); assert.equal(a.version, '1.2.1'); assert.deepEqual(a.python, { cmd: 'python', args: [] });
  await fw.detect(); await fw.status();
  assert.equal(calls, 1, 'the import check runs once');

  const bin = path.join('C:\\w', 'whisper-cli.exe'), model = path.join('C:\\w', 'models', 'ggml-small.bin');
  const cpp = createDictation({ dataDir, platform: 'win32', env: { PATH: 'C:\\w', PATHEXT: '.EXE' }, exists: f => f === bin || f === model,
    run: async (cmd) => cmd === bin ? { code: 0, stdout: 'usage: whisper-cli [options] file0.wav\n  -m FNAME, --model FNAME' } : { code: 1, stdout: '' } });
  const b = await cpp.detect();
  assert.equal(b.kind, 'whisper.cpp'); assert.equal(b.model, model); assert.equal(b.ok, true);
  const cppNoModel = createDictation({ dataDir, platform: 'win32', env: { PATH: 'C:\\w', PATHEXT: '.EXE' }, exists: f => f === bin, run: async (cmd) => cmd === bin ? { code: 0, stdout: 'whisper --model' } : { code: 1, stdout: '' } });
  const b2 = await cppNoModel.detect();
  assert.equal(b2.ok, false); assert.match(b2.why, /ggml-small\.bin/);

  const wbin = path.join('/u', 'whisper');
  const ow = createDictation({ dataDir, platform: 'linux', env: { PATH: '/u' }, exists: f => f === wbin, run: async (cmd) => cmd === wbin ? { code: 0, stdout: 'usage: whisper [--model MODEL] [--task {transcribe,translate}]' } : { code: 127, stdout: '' } });
  assert.equal((await ow.detect()).kind, 'openai-whisper');

  let n = 0;
  const none = createDictation({ dataDir, platform: 'linux', env: { PATH: '' }, run: async () => { n++; return { code: 127, stdout: '' }; } });
  const c = await none.detect();
  assert.equal(c.ok, false); assert.match(c.why, /pip install faster-whisper/);
  const st = await none.status();
  assert.equal(st.engine, 'browser'); assert.equal(st.local.ok, false); assert.equal(st.hint, 'pip install faster-whisper');
  const before = n; await none.detect(); assert.equal(n, before, 'a missing engine is cached for a while');
  await none.detect({ refresh: true }); assert.ok(n > before, '?refresh=1 looks again');
});

test('status never waits longer than asked for a cold detection', async () => {
  const d = createDictation({ dataDir: scratch('wait'), platform: 'linux', env: { PATH: '' }, run: () => new Promise(r => setTimeout(() => r({ code: 1, stdout: '' }), 300)) });
  const s = await d.status({ wait: 20 });
  assert.equal(s.engine, 'pending'); assert.equal(s.local.pending, true);
  assert.deepEqual(s.limits, { maxBytes: MAX_BYTES, maxSec: MAX_SEC });
});

test('readRaw: binary intact, Content-Length and streamed size capped', async () => {
  const mk = (chunks, headers = {}) => Object.assign(Readable.from(chunks), { headers });
  const bytes = Buffer.from([0, 255, 0x1A, 0x45, 0xDF, 0xA3, 200]);
  assert.deepEqual(await readRaw(mk([bytes]), 100), bytes);
  await assert.rejects(readRaw(mk([Buffer.alloc(10)], { 'content-length': '500' }), 100), e => e.code === 413);
  await assert.rejects(readRaw(mk([Buffer.alloc(60), Buffer.alloc(60)]), 100), e => e.code === 413);
});

test('transcribe: size, format and setting checks before anything runs', async () => {
  const dataDir = scratch('caps'), calls = [];
  const d = createDictation({ dataDir, platform: 'win32', env: { PATH: '' }, run: ffmpegRun(2, calls), spawn: fakeSpawn() });
  await assert.rejects(d.transcribe(Buffer.alloc(0)), e => e.code === 400);
  await assert.rejects(d.transcribe(Buffer.alloc(MAX_BYTES + 1)), e => e.code === 413);
  await assert.rejects(d.transcribe(Buffer.from('#EXTM3U\n' + 'x'.repeat(100))), e => e.code === 415);
  assert.equal(calls.filter(c => c.cmd === 'ffmpeg').length, 0, 'nothing ran for refused uploads');
  for (const [engine, code] of [['off', 409], ['browser', 409]]) {
    const x = createDictation({ dataDir, settings: () => ({ engine }), platform: 'win32', env: { PATH: '' }, run: ffmpegRun(), spawn: fakeSpawn() });
    await assert.rejects(x.transcribe(WEBM), e => e.code === code);
  }
  const none = createDictation({ dataDir, platform: 'linux', env: { PATH: '' }, run: async () => ({ code: 127, stdout: '' }) });
  await assert.rejects(none.transcribe(WEBM), e => e.code === 503 && e.hint === 'pip install faster-whisper');
  const long = createDictation({ dataDir, platform: 'win32', env: { PATH: '' }, run: ffmpegRun(MAX_SEC + 1), spawn: fakeSpawn() });
  await assert.rejects(long.transcribe(WEBM), e => e.code === 413 && /2 minutes/.test(e.message));
  const bad = createDictation({ dataDir, platform: 'win32', env: { PATH: '' }, run: async (cmd, args) => cmd === 'ffmpeg' ? { code: 1, stderr: 'Invalid data found when processing input' } : ffmpegRun()(cmd, args), spawn: fakeSpawn() });
  await assert.rejects(bad.transcribe(WEBM), e => e.code === 422 && /Invalid data/.test(e.message));
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'dictate')), [], 'temp files are deleted, also after failures');
});

test('transcribe with faster-whisper: one persistent worker, settings passed, temp files removed', async () => {
  const dataDir = scratch('fw'), spawned = [], calls = [];
  let settings = { model: 'small', language: 'auto', translate: false };
  const d = createDictation({ dataDir, settings: () => settings, platform: 'win32', env: { PATH: '' }, run: ffmpegRun(3, calls), spawn: fakeSpawn(req => ({ ok: true, text: '  the logo is   too big ', language: req.language || 'en', ms: 7, loaded: true }), spawned) });
  const r = await d.transcribe(WEBM);
  assert.equal(r.text, 'the logo is too big'); assert.equal(r.language, 'en'); assert.equal(r.engine, 'faster-whisper'); assert.equal(r.audioSec, 3); assert.ok(r.ms >= 0);
  settings = { model: 'base', language: 'ur', translate: true };
  const r2 = await d.transcribe(WAV);
  assert.equal(r2.language, 'ur'); assert.equal(r2.model, 'base'); assert.equal(r2.translate, true);
  assert.equal(spawned.length, 1, 'the worker stays up between notes');
  const [s] = spawned;
  assert.deepEqual(s.args.slice(-2), ['-u', path.join(root, 'server', 'dictate-worker.py')]);
  assert.equal(s.opts.windowsHide, true); assert.equal(s.opts.env.PYTHONUTF8, '1');
  assert.deepEqual(s.child.requests.map(q => [q.model, q.language, q.task, q.device, q.compute_type]), [['small', null, 'transcribe', 'cpu', 'int8'], ['base', 'ur', 'translate', 'cpu', 'int8']]);
  for (const q of s.child.requests) assert.ok(q.wav.startsWith(path.join(dataDir, 'dictate')) && q.wav.endsWith('.16k.wav'), 'the worker reads only the converted file in the data folder');
  const ff = calls.filter(c => c.cmd === 'ffmpeg');
  assert.deepEqual(ff.map(c => c.args[c.args.indexOf('-f') + 1]), ['matroska', 'wav']);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'dictate')), []);
  const st = await d.status();
  assert.equal(st.engine, 'local'); assert.equal(st.worker.running, true); assert.equal(st.worker.model, 'base');
  d.stopWorker();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(s.child.closed, true, 'stopping closes stdin (the worker exits by itself)');
});

test('a very short recording returns empty text without running the model', async () => {
  const spawned = [];
  const d = createDictation({ dataDir: scratch('short'), platform: 'win32', env: { PATH: '' }, run: ffmpegRun(0.05), spawn: fakeSpawn(undefined, spawned) });
  const r = await d.transcribe(WEBM);
  assert.equal(r.text, ''); assert.equal(spawned.length, 0);
});

test('worker failures become errors; a crash rejects what was waiting and the next note starts a new worker', async () => {
  const dataDir = scratch('crash'), spawned = [];
  const d = createDictation({ dataDir, platform: 'win32', env: { PATH: '' }, run: ffmpegRun(), spawn: fakeSpawn(() => ({ ok: false, error: 'RuntimeError: model not found' }), spawned) });
  await assert.rejects(d.transcribe(WEBM), e => e.code === 500 && /model not found/.test(e.message));
  const sp2 = [];
  const spawn = (cmd, args, opts) => {
    const c = fakeSpawn(undefined, sp2)(cmd, args, opts);
    if (sp2.length === 1) { c.stdin.removeAllListeners('data'); c.stdin.on('data', () => setImmediate(() => { c.stderr.write('Traceback: boom\n'); c.emit('exit', 1); })); }
    return c;
  };
  const e = createDictation({ dataDir, platform: 'win32', env: { PATH: '' }, run: ffmpegRun(), spawn });
  await assert.rejects(e.transcribe(WEBM), err => /stopped \(exit 1\).*boom/.test(err.message));
  assert.equal((await e.transcribe(WEBM)).text, 'hello world');
  assert.equal(sp2.length, 2);
});

test('the worker closes itself after the idle time', async () => {
  const spawned = [];
  const w = createWorker({ python: { cmd: 'python', args: [] }, script: 'w.py', spawn: fakeSpawn(undefined, spawned), idleMs: 30 });
  assert.equal((await w.request({ op: 'load', model: 'small' })).ok, true);
  assert.equal(w.running(), true);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(w.running(), false); assert.equal(spawned[0].child.closed, true);
});

test('notes are transcribed one at a time and a long queue is refused', async () => {
  let active = 0, peak = 0;
  const run = async (cmd, args) => { if (cmd === 'ffmpeg') { active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 15)); active--; } return ffmpegRun()(cmd, args); };
  const d = createDictation({ dataDir: scratch('queue'), platform: 'win32', env: { PATH: '' }, run, spawn: fakeSpawn() });
  const ps = [d.transcribe(WEBM), d.transcribe(WEBM), d.transcribe(WEBM)];
  await assert.rejects(d.transcribe(WEBM), e => e.code === 429);
  await Promise.all(ps);
  assert.equal(peak, 1);
});

test('whisper.cpp and openai-whisper engines', async () => {
  const dataDir = scratch('cli'), bin = path.join('C:\\w', 'whisper-cli.exe'), model = path.join('C:\\w', 'models', 'ggml-small.bin'), seen = [];
  const cpp = createDictation({ dataDir, settings: () => ({ language: 'en', translate: true }), platform: 'win32', env: { PATH: 'C:\\w', PATHEXT: '.EXE' }, exists: f => f === bin || f === model,
    run: async (cmd, args) => { seen.push([cmd, args]); if (cmd === 'ffmpeg') return ffmpegRun()(cmd, args); if (args[0] === '--help') return { code: 0, stdout: 'whisper --model' }; if (cmd === bin) return { code: 0, stdout: '\n Move the title up. \n' }; return { code: 1, stdout: '' }; } });
  const r = await cpp.transcribe(WEBM);
  assert.equal(r.text, 'Move the title up.'); assert.equal(r.engine, 'whisper.cpp');
  const call = seen.find(([c, a]) => c === bin && a[0] === '-m')[1];
  assert.equal(call[call.indexOf('-l') + 1], 'en'); assert.ok(call.includes('-tr')); assert.equal(call[1], model);

  const wbin = path.join('/u', 'whisper');
  const ow = createDictation({ dataDir, platform: 'linux', env: { PATH: '/u' }, exists: f => f === wbin,
    run: async (cmd, args) => {
      if (cmd === 'ffmpeg') return ffmpegRun()(cmd, args);
      if (args[0] === '--help') return { code: 0, stdout: '--model --task' };
      if (cmd === wbin) { const out = args[args.indexOf('--output_dir') + 1]; fs.writeFileSync(path.join(out, path.basename(args[0], '.wav') + '.txt'), 'Slower fade please.\n'); return { code: 0, stdout: '' }; }
      return { code: 127, stdout: '' };
    } });
  const r2 = await ow.transcribe(WEBM);
  assert.equal(r2.text, 'Slower fade please.'); assert.equal(r2.engine, 'openai-whisper');
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'dictate')), []);
});

test('routes: status and a POST that answers JSON errors with their status code', async () => {
  const routes = [];
  const d = createDictation({ dataDir: scratch('routes'), platform: 'linux', env: { PATH: '' }, run: async () => ({ code: 127, stdout: '' }) });
  d.routes((method, pattern, fn) => routes.push({ method, pattern, fn }));
  assert.deepEqual(routes.map(r => r.method + ' ' + r.pattern), ['GET /api/dictate/status', 'POST /api/dictate/warm', 'POST /api/dictate']);
  const st = await routes[0].fn({}, new URL('http://127.0.0.1/api/dictate/status'));
  assert.equal(st.engine, 'browser');
  const res = { headersSent: false, writeHead(code, h) { this.code = code; this.h = h; this.headersSent = true; }, end(b) { this.body = JSON.parse(b); } };
  const req = Object.assign(Readable.from([WEBM]), { headers: { 'content-type': 'audio/webm' } });
  await routes[2].fn(req, new URL('http://127.0.0.1/api/dictate'), {}, res);
  assert.equal(res.code, 503); assert.match(res.body.error, /No speech-to-text engine/); assert.equal(res.body.hint, 'pip install faster-whisper');
});

test('dictate: the live-text model is quick and never bigger than the chosen one', async () => {
  const { liveModel } = await import('./dictate.js');
  assert.equal(liveModel('small'), 'base');
  assert.equal(liveModel('large-v3'), 'base');
  assert.equal(liveModel('medium.en'), 'base.en');
  assert.equal(liveModel('tiny'), 'tiny');
  assert.equal(liveModel('base.en'), 'base.en');
});
