// Voice dictation for review notes: POST /api/dictate takes a short recording (webm/opus, ogg, mp4 or wav) from the
// review page and answers with its text. Speech-to-text runs on this PC: faster-whisper through a persistent Python
// worker (server/dictate-worker.py, model loaded once, closed after 5 idle minutes), else whisper.cpp's whisper-cli,
// else the openai-whisper CLI. Nothing here runs a command built from the request: the audio is sniffed and converted
// by ffmpeg with a fixed demuxer into the data folder, and the model, language and task come from Settings, validated.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn as cpSpawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MAX_BYTES = 25 << 20;          // 25 MB of upload
export const MAX_SEC = 120;                 // 2 minutes of speech per note
export const IDLE_MS = 5 * 60e3;            // the worker (and its model) goes after this long without a note
export const ENGINES = ['auto', 'local', 'browser', 'off'];
// faster-whisper's model names (also the ggml file names of whisper.cpp and openai-whisper's --model)
export const MODELS = ['tiny', 'tiny.en', 'base', 'base.en', 'small', 'small.en', 'medium', 'medium.en', 'large-v1', 'large-v2', 'large-v3', 'large-v3-turbo', 'turbo', 'distil-small.en', 'distil-medium.en', 'distil-large-v2', 'distil-large-v3'];
export const DEFAULTS = { engine: 'auto', model: 'small', language: 'auto', translate: false };
export const INSTALL_HINT = 'pip install faster-whisper';
// live text while the user talks: each rough pass reads only the trailing window of the recording (its start moves in
// HOP-second steps), never the whole recording again; the page keeps the text it already has for the part before it
export const PARTIAL_WINDOW = 22, PARTIAL_HOP = 5;
export const ALIGN_MAX_SEC = 15 * 60;       // a voice-over aligned to its words (server/voice): at most 15 minutes

// ---------- settings (config.json "dictation"); anything unknown falls back to the default
export function dictationSettings(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const lang = String(r.language ?? '').trim().toLowerCase();
  return {
    engine: ENGINES.includes(r.engine) ? r.engine : DEFAULTS.engine,
    model: MODELS.includes(r.model) ? r.model : DEFAULTS.model,
    language: lang === 'auto' || /^[a-z]{2,3}$/.test(lang) ? lang : DEFAULTS.language,
    translate: r.translate === true,
  };
}

// ---------- the upload: only real audio containers, each read with its own fixed ffmpeg demuxer (an auto-detected
// input could be a playlist that makes ffmpeg open other files)
export function sniffAudio(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.readUInt32BE(0) === 0x1A45DFA3) return { demuxer: 'matroska', ext: 'webm' };   // webm / mkv (EBML)
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WAVE') return { demuxer: 'wav', ext: 'wav' };
  if (buf.toString('latin1', 0, 4) === 'OggS') return { demuxer: 'ogg', ext: 'ogg' };
  if (buf.toString('latin1', 4, 8) === 'ftyp') return { demuxer: 'mov', ext: 'm4a' };    // mp4 / m4a (Safari's MediaRecorder)
  return null;
}
// to 16 kHz mono 16-bit WAV, at most MAX_SEC (+1 s so an over-long clip is noticed, not silently cut)
export const ffmpegArgs = (input, output, demuxer, maxSec = MAX_SEC) =>
  ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-f', demuxer, '-i', input, '-t', String(maxSec + 1), '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', output];
export const wavSeconds = bytes => Math.max(0, (bytes - 44) / 32000);
// where the samples of a WAV file are (ffmpeg may write a LIST chunk before "data"); null when it is not a plain WAV
export function wavData(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') return null;
  for (let i = 12; i + 8 <= buf.length;) {
    const id = buf.toString('latin1', i, i + 4), len = buf.readUInt32LE(i + 4);
    if (id === 'data') return { offset: i + 8, length: Math.min(len, buf.length - i - 8) };
    i += 8 + len + (len & 1);
  }
  return null;
}
// the window start of a live-text pass over `sec` seconds of speech: 0 while it is short, else a HOP step that leaves
// between WINDOW and WINDOW + HOP seconds
export const partialWindowFrom = (sec, win = PARTIAL_WINDOW, hop = PARTIAL_HOP) => sec <= win + hop ? 0 : Math.floor((sec - win) / hop) * hop;
// the 16 kHz mono 16-bit WAV from `fromSec` on (a new 44-byte header over the same samples)
export function wavTail(buf, fromSec) {
  const d = wavData(buf); if (!d) return null;
  const skip = Math.min(d.length, Math.max(0, Math.floor(fromSec * 16000)) * 2), n = d.length - skip;
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(36 + n, 4); h.write('WAVE', 8, 'latin1'); h.write('fmt ', 12, 'latin1');
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1'); h.writeUInt32LE(n, 40);
  return Buffer.concat([h, buf.subarray(d.offset + skip, d.offset + d.length)]);
}
// a voice-over file of the film (server/voice): its demuxer from the extension, never auto-detected
export const AUDIO_DEMUXERS = { mp3: 'mp3', wav: 'wav', m4a: 'mov', mp4: 'mov', ogg: 'ogg', opus: 'ogg', flac: 'flac', webm: 'matroska' };
export const audioDemuxer = file => AUDIO_DEMUXERS[String(path.extname(String(file || ''))).slice(1).toLowerCase()] || null;

// ---------- engine arguments
export function workerRequest(s, wav) {
  return { op: 'transcribe', wav, model: s.model, language: s.language === 'auto' ? null : s.language, task: s.translate ? 'translate' : 'transcribe', device: 'cpu', compute_type: 'int8' };
}
// the quick model for live text while the user talks (the final pass uses the chosen model): never bigger than it
export const liveModel = m => (/^(tiny|base)(\.en)?$/.test(m) ? m : /\.en$/.test(m) ? 'base.en' : 'base');
export const ggmlName = model => 'ggml-' + (model === 'turbo' ? 'large-v3-turbo' : model) + '.bin';
export function whisperCppArgs({ model, wav, language, translate, threads = 4 }) {
  return ['-m', model, '-f', wav, '-l', language || 'auto', '-t', String(threads), '-nt', '-np', ...(translate ? ['-tr'] : [])];
}
export function openaiWhisperArgs({ wav, model, language, translate, outDir }) {
  return [wav, '--model', model, ...(language && language !== 'auto' ? ['--language', language] : []), '--task', translate ? 'translate' : 'transcribe',
    '--output_format', 'txt', '--output_dir', outDir, '--fp16', 'False', '--verbose', 'False'];
}
// which engine answers a note: the browser's own (Chrome's Web Speech) is decided by the page
export function resolveEngine(s, local) {
  if (s.engine === 'off') return 'off';
  if (s.engine === 'browser') return 'browser';
  if (local?.ok) return 'local';
  return s.engine === 'local' ? 'none' : 'browser';
}

// ---------- finding things on PATH (only files that exist are ever started)
export function pythonCandidates(env = process.env, platform = process.platform) {
  const out = [];
  if (env.TAKELOOP_PYTHON) out.push({ cmd: env.TAKELOOP_PYTHON, args: [] });
  if (platform === 'win32') out.push({ cmd: 'python', args: [] }, { cmd: 'py', args: ['-3'] });
  else out.push({ cmd: 'python3', args: [] }, { cmd: 'python', args: [] });
  return out;
}
export function whichAll(name, { env = process.env, platform = process.platform, exists = fs.existsSync, dirs = null } = {}) {
  const sep = platform === 'win32' ? ';' : ':';
  const exts = platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(e => /^\.(exe|com)$/i.test(e)).map(e => e.toLowerCase()) : [''];
  const list = dirs || String(env.PATH || env.Path || '').split(sep).filter(Boolean);
  const out = [];
  for (const d of list) for (const e of exts.length ? exts : ['']) { const f = path.join(d, name + e); if (exists(f) && !out.includes(f)) out.push(f); }
  return out;
}
const firstLine = s => String(s || '').trim().split(/\r?\n/)[0].slice(0, 120);

// a child process with a time limit; never through a shell
export function runCmd(cmd, args, { timeout = 60e3, cwd, env } = {}) {
  return new Promise(resolve => {
    let out = '', err = '', done = false, child;
    const finish = r => { if (done) return; done = true; clearTimeout(t); resolve(r); };
    try { child = cpSpawn(cmd, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return resolve({ code: -1, stdout: '', stderr: String(e.message || e), error: e.code || 'spawn' }); }
    const t = setTimeout(() => { try { child.kill(); } catch { } finish({ code: -1, stdout: out, stderr: err, error: 'timeout' }); }, timeout);
    child.stdout.on('data', b => { if (out.length < 2e6) out += b; });
    child.stderr.on('data', b => { if (err.length < 2e6) err += b; });
    child.on('error', e => finish({ code: -1, stdout: out, stderr: err || String(e.message), error: e.code || 'spawn' }));
    child.on('close', code => finish({ code: code ?? -1, stdout: out, stderr: err }));
  });
}

// the request body as bytes, refused past `max` (Content-Length first, then while it streams)
export function readRaw(req, max = MAX_BYTES) {
  return new Promise((resolve, reject) => {
    const len = +req.headers?.['content-length'];
    if (len > max) { req.resume?.(); return reject(httpError(413, `The recording is too large (max ${max >> 20} MB).`)); }
    const bufs = []; let n = 0, over = false;
    req.on('data', b => { if (over) return; n += b.length; if (n > max) { over = true; reject(httpError(413, `The recording is too large (max ${max >> 20} MB).`)); req.resume?.(); } else bufs.push(b); });
    req.on('end', () => { if (!over) resolve(Buffer.concat(bufs)); });
    req.on('error', reject);
  });
}
const httpError = (code, message, hint) => Object.assign(new Error(message), { code, hint });

// ---------- the persistent faster-whisper worker: JSON lines over stdin/stdout, one request at a time
export function createWorker({ python, script, spawn = cpSpawn, idleMs = IDLE_MS, cwd, env = process.env, log = () => { } }) {
  let child = null, buf = '', seq = 0, idle = null, errTail = '', info = { startedAt: null, model: null };
  const pending = new Map();
  function start() {
    errTail = ''; buf = '';
    child = spawn(python.cmd, [...python.args, '-u', script], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', HF_HUB_DISABLE_TELEMETRY: '1', HF_HUB_DISABLE_PROGRESS_BARS: '1', TQDM_DISABLE: '1' } });
    info = { startedAt: Date.now(), model: null };
    const me = child;
    me.stdout.setEncoding('utf8');
    me.stdout.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        const p = pending.get(m.id); if (!p) continue;
        pending.delete(m.id); clearTimeout(p.timer); p.resolve(m);
      }
    });
    me.stderr.on('data', d => { errTail = (errTail + d).slice(-2000); });
    const gone = why => {
      if (child === me) child = null;
      for (const [id, p] of pending) { clearTimeout(p.timer); pending.delete(id); p.reject(new Error(why + (errTail ? ': ' + errTail.trim().split(/\r?\n/).slice(-3).join(' ') : ''))); }
    };
    me.on('error', e => gone('The dictation worker could not start (' + (e.code || e.message) + ')'));
    me.on('exit', code => gone('The dictation worker stopped (exit ' + code + ')'));
    me.stdin.on('error', () => { });
  }
  // the idle timer never closes a worker that still owes an answer (a long voice-over alignment outlives idleMs)
  function touch() { clearTimeout(idle); idle = setTimeout(() => (pending.size ? touch() : stop()), idleMs); idle.unref?.(); }
  // signal: an AbortSignal; on abort the request is rejected (code 499) and the worker killed, so the machine is free at once
  // (the next request starts a new worker)
  function request(msg, timeout = 5 * 60e3, signal = null) {
    if (signal?.aborted) return Promise.reject(Object.assign(new Error('Cancelled'), { code: 499 }));
    if (!child) start();
    touch();
    const id = ++seq, me = child;
    return new Promise((resolve, reject) => {
      const onAbort = () => { if (!pending.has(id)) return; clearTimeout(timer); pending.delete(id); reject(Object.assign(new Error('Cancelled'), { code: 499 })); if (child === me) child = null; kill(me); log('dictation worker stopped (cancelled)'); };
      const done = () => signal?.removeEventListener?.('abort', onAbort);
      const timer = setTimeout(() => { done(); pending.delete(id); reject(new Error('The dictation worker did not answer in time')); kill(me); }, timeout);
      timer.unref?.();
      pending.set(id, { resolve: m => { done(); if (m.ok && msg.model) info.model = msg.model; touch(); resolve(m); }, reject: e => { done(); reject(e); }, timer });
      signal?.addEventListener?.('abort', onAbort, { once: true });
      try { me.stdin.write(JSON.stringify({ ...msg, id }) + '\n'); } catch (e) { pending.delete(id); clearTimeout(timer); reject(e); }
    });
  }
  function kill(me) { try { me?.kill(); } catch { } }
  // closing stdin ends the worker's read loop (it exits by itself); a stuck one is killed shortly after
  function stop() {
    clearTimeout(idle); const me = child; if (!me) return;
    child = null; log('dictation worker closed (idle)');
    try { me.stdin.end(); } catch { }
    const t = setTimeout(() => kill(me), 3000); t.unref?.();
  }
  return { request, stop, running: () => !!child, info: () => ({ running: !!child, ...info }) };
}

// ---------- the service
export function createDictation({
  settings = () => ({}), dataDir, ffmpeg = 'ffmpeg', run = runCmd, spawn = cpSpawn, env = process.env, platform = process.platform,
  exists = fs.existsSync, fsp = fs.promises, readFile = fs.promises.readFile, idleMs = IDLE_MS, workerScript = path.join(HERE, 'dictate-worker.py'), log = () => { },
  negativeMs = 5 * 60e3,
} = {}) {
  const tmpDir = path.join(dataDir || '.', 'dictate');
  let detecting = null, detected = null, detectedAt = 0, worker = null, workerPy = null, chain = Promise.resolve(), queued = 0, liveFailed = null;
  const cfg = () => dictationSettings(settings());
  const ensureTmp = () => fsp.mkdir(tmpDir, { recursive: true });

  async function detectNow() {
    await ensureTmp().catch(() => { });
    // 1. faster-whisper (the main path: a persistent worker keeps the model loaded)
    for (const py of pythonCandidates(env, platform)) {
      const r = await run(py.cmd, [...py.args, '-c', 'import sys, faster_whisper; sys.stdout.write(faster_whisper.__version__ + "|" + sys.version.split()[0])'], { timeout: 30e3, cwd: tmpDir });
      if (r.code === 0 && /\|/.test(r.stdout)) {
        const [version, pyVersion] = r.stdout.trim().split('|');
        return { ok: true, kind: 'faster-whisper', label: 'faster-whisper ' + version, version, python: py, pythonVersion: pyVersion };
      }
    }
    // 2. whisper.cpp (needs a ggml model file: WHISPER_CPP_MODEL, or models/ggml-<model>.bin beside the program)
    const cppDirs = env.WHISPER_CPP_DIR ? [env.WHISPER_CPP_DIR, path.join(env.WHISPER_CPP_DIR, 'build', 'bin'), path.join(env.WHISPER_CPP_DIR, 'build', 'bin', 'Release')] : null;
    const cppBins = [...whichAll('whisper-cli', { env, platform, exists }), ...whichAll('whisper-cpp', { env, platform, exists }),
      ...(cppDirs ? [...whichAll('whisper-cli', { env, platform, exists, dirs: cppDirs }), ...whichAll('main', { env, platform, exists, dirs: cppDirs })] : [])];
    for (const bin of cppBins) {
      const r = await run(bin, ['--help'], { timeout: 15e3, cwd: tmpDir });
      if (!/whisper/i.test(r.stdout + r.stderr) || !/--model/.test(r.stdout + r.stderr)) continue;
      const model = cppModel(bin);
      return model ? { ok: true, kind: 'whisper.cpp', label: 'whisper.cpp (' + path.basename(model) + ')', version: null, bin, model }
        : { ok: false, kind: 'whisper.cpp', label: 'whisper.cpp', bin, why: `whisper.cpp found (${bin}) but no ${ggmlName(cfg().model)} model file: put it in a "models" folder beside the program or set WHISPER_CPP_MODEL.` };
    }
    // 3. openai-whisper's CLI (loads the model for every note: slower)
    for (const bin of whichAll('whisper', { env, platform, exists })) {
      const r = await run(bin, ['--help'], { timeout: 30e3, cwd: tmpDir });
      if (r.code === 0 && /--model/.test(r.stdout) && /--task/.test(r.stdout)) return { ok: true, kind: 'openai-whisper', label: 'openai-whisper (CLI)', version: null, bin };
    }
    return { ok: false, kind: null, label: null, why: `No speech-to-text engine found on this computer. Install one with: ${INSTALL_HINT} (then restart TakeLoop or click Check again in Settings).` };
  }
  function cppModel(bin) {
    const name = ggmlName(cfg().model), d = path.dirname(bin);
    const cands = [env.WHISPER_CPP_MODEL, path.join(d, 'models', name), path.join(d, '..', 'models', name), path.join(d, '..', '..', 'models', name), path.join(d, '..', '..', '..', 'models', name)].filter(Boolean);
    return cands.find(f => exists(f)) || null;
  }
  // cached: a found engine for good, a missing one for a few minutes (or until ?refresh=1)
  function detect({ refresh = false } = {}) {
    if (!refresh && detected && (detected.ok || Date.now() - detectedAt < negativeMs)) return Promise.resolve(detected);
    if (detecting) return detecting;
    detecting = detectNow().catch(e => ({ ok: false, why: String(e.message || e) })).then(r => { detected = r; detectedAt = Date.now(); detecting = null; return r; });
    return detecting;
  }
  // what Settings and the review page show; never waits for a cold detection longer than `wait` ms
  async function status({ refresh = false, wait = Infinity } = {}) {
    const s = cfg();
    const p = detect({ refresh });
    const local = await (wait === Infinity ? p : Promise.race([p, new Promise(r => setTimeout(() => r(null), wait))]));
    const pub = local ? { ok: !!local.ok, kind: local.kind || null, label: local.label || null, version: local.version || null, why: local.why || null, pythonVersion: local.pythonVersion || null } : { ok: false, pending: true, why: 'checking…' };
    return { settings: s, engine: local ? resolveEngine(s, local) : 'pending', local: pub, worker: worker ? worker.info() : { running: false }, limits: { maxBytes: MAX_BYTES, maxSec: MAX_SEC }, hint: INSTALL_HINT };
  }
  function workerFor(local) {
    if (worker && workerPy === local.python) return worker;
    worker?.stop();
    workerPy = local.python;
    worker = createWorker({ python: local.python, script: workerScript, spawn, idleMs, cwd: tmpDir, env, log });
    return worker;
  }
  async function localEngine() {
    const s = cfg();
    if (s.engine === 'off') throw httpError(409, 'Dictation is off (Settings → Dictation).');
    if (s.engine === 'browser') throw httpError(409, 'Settings → Dictation uses the browser\'s speech recognition, not this computer.');
    const local = await detect();
    if (!local.ok) throw httpError(503, local.why || 'No speech-to-text engine found.', INSTALL_HINT);
    return { s, local };
  }
  // load the model while the user is still talking (the review page calls this when recording starts)
  async function warm() {
    let e; try { e = await localEngine(); } catch { return { ok: false }; }
    if (e.local.kind !== 'faster-whisper') return { ok: true, kind: e.local.kind };
    const w = workerFor(e.local);
    const m = await w.request({ op: 'load', model: e.s.model, device: 'cpu', compute_type: 'int8' }, 10 * 60e3).catch(err => ({ ok: false, error: err.message }));
    // then the live-text model (downloaded once by faster-whisper; while it cannot load, live text uses the note's model)
    const lm = liveModel(e.s.model);
    if (m.ok && lm !== e.s.model && liveFailed !== lm) {
      const l = await w.request({ op: 'load', model: lm, device: 'cpu', compute_type: 'int8' }, 10 * 60e3).catch(err => ({ ok: false, error: err.message }));
      if (!l.ok) { liveFailed = lm; log(`dictation: live-text model ${lm} unavailable (${String(l.error || '').slice(0, 120)}); live text uses ${e.s.model}`); }
    }
    return { ok: !!m.ok, kind: e.local.kind, loaded: !!m.loaded, ms: m.ms, error: m.error };
  }

  // partial: a quick rough pass over the recording so far while the user still talks (live text on the page): faster-whisper
  // only (the others reload a model per call), beam 1, never queued behind a note (busy → { busy: true })
  async function transcribeNow(buf, { partial = false } = {}) {
    const t0 = Date.now();
    if (!buf?.length) throw httpError(400, 'The recording is empty.');
    if (buf.length > MAX_BYTES) throw httpError(413, `The recording is too large (max ${MAX_BYTES >> 20} MB).`);
    const fmt = sniffAudio(buf);
    if (!fmt) throw httpError(415, 'Not an audio recording TakeLoop reads (webm/opus, ogg, mp4 or wav).');
    const { s, local } = await localEngine();
    if (partial && local.kind !== 'faster-whisper') return { text: null, partial: true, unsupported: true };
    await ensureTmp();
    const base = path.join(tmpDir, 'd-' + Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex'));
    const input = base + '.' + fmt.ext, wav = base + '.16k.wav', tailWav = base + '.tail.wav', outDir = base + '-out';
    try {
      await fsp.writeFile(input, buf);
      const c = await run(ffmpeg, ffmpegArgs(input, wav, fmt.demuxer), { timeout: 60e3, cwd: tmpDir });
      if (c.code !== 0) throw httpError(422, 'Could not read the recording: ' + (firstLine(c.stderr) || 'ffmpeg failed'));
      const st = await fsp.stat(wav).catch(() => null);
      const sec = st ? wavSeconds(st.size) : 0;
      if (sec > MAX_SEC + 0.5 && !partial) throw httpError(413, `Dictation is limited to ${MAX_SEC / 60} minutes per note.`);
      if (sec < 0.15) return { text: '', language: null, ms: Date.now() - t0, engine: local.kind, model: s.model, audioSec: sec };
      let text = '', language = s.language === 'auto' ? null : s.language, engineMs = 0, loaded = false, segments = null;
      // a live-text pass reads only the trailing window (the page keeps what it has for the part before windowFrom)
      let from = 0;
      if (partial && partialWindowFrom(sec) > 0) { const tail = wavTail(await readFile(wav), partialWindowFrom(sec)); if (tail) { await fsp.writeFile(tailWav, tail); from = partialWindowFrom(sec); } }
      const src = from > 0 ? tailWav : wav;
      if (local.kind === 'faster-whisper') {
        const lm = liveModel(s.model), useLive = partial && lm !== s.model && liveFailed !== lm;
        let m = await workerFor(local).request({ ...workerRequest(s, src), ...(partial ? { beam: 1 } : {}), ...(useLive ? { model: lm } : {}) });
        if (useLive && !m.ok) { liveFailed = lm; m = await workerFor(local).request({ ...workerRequest(s, src), beam: 1 }); }
        if (!m.ok) throw httpError(500, 'Transcription failed: ' + (m.error || 'unknown error'));
        text = m.text || ''; language = m.language || language; engineMs = m.ms || 0; loaded = !!m.loaded;
        if (partial && Array.isArray(m.segments)) segments = m.segments.map(g => ({ start: +(+g.start + from).toFixed(2), end: +(+g.end + from).toFixed(2), text: String(g.text || '').trim() })).filter(g => g.text);
      } else if (local.kind === 'whisper.cpp') {
        const r = await run(local.bin, whisperCppArgs({ model: local.model, wav, language: s.language, translate: s.translate }), { timeout: 5 * 60e3, cwd: tmpDir });
        if (r.code !== 0) throw httpError(500, 'whisper.cpp failed: ' + firstLine(r.stderr));
        text = r.stdout.replace(/\[[^\]]*-->[^\]]*\]/g, ' ');
      } else {
        await fsp.mkdir(outDir, { recursive: true });
        const r = await run(local.bin, openaiWhisperArgs({ wav, model: s.model, language: s.language, translate: s.translate, outDir }), { timeout: 10 * 60e3, cwd: tmpDir, env: { ...env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } });
        if (r.code !== 0) throw httpError(500, 'whisper failed: ' + firstLine(r.stderr.split(/\r?\n/).filter(Boolean).pop()));
        text = await readFile(path.join(outDir, path.basename(wav, '.wav') + '.txt'), 'utf8').catch(() => '');
      }
      return { text: text.replace(/\s+/g, ' ').trim(), ...(partial ? { partial: true, windowFrom: from, ...(segments ? { segments } : {}) } : {}), language, ms: Date.now() - t0, engineMs, loaded, engine: local.kind, model: s.model, translate: s.translate, audioSec: Math.round(sec * 100) / 100 };
    } finally {
      for (const f of [input, wav, tailWav]) await fsp.rm(f, { force: true }).catch(() => { });
      await fsp.rm(outDir, { recursive: true, force: true }).catch(() => { });
    }
  }
  // one note at a time (a second press waits); a long queue is refused
  function transcribe(buf, { partial = false } = {}) {
    if (partial) {   // only when nothing else is transcribing: a note's final text never waits for a rough pass
      if (queued > 0) return Promise.resolve({ text: null, partial: true, busy: true });
      queued++;
      const p = chain.then(() => transcribeNow(buf, { partial: true }));
      chain = p.catch(() => { }).finally(() => { queued--; });
      return p;
    }
    if (queued >= 3) return Promise.reject(httpError(429, 'Still transcribing earlier notes; try again in a moment.'));
    queued++;
    const p = chain.then(() => transcribeNow(buf));
    chain = p.catch(() => { }).finally(() => { queued--; });
    return p;
  }
  // Heavy voice work (server/voice: a local TTS model, word timings) runs on the same queue as the notes, one at a time;
  // a live-text pass meanwhile answers busy. fn() runs when the queue is free.
  function exclusive(fn) {
    queued++;
    const p = chain.then(() => fn());
    chain = p.catch(() => { }).finally(() => { queued--; });
    return p;
  }
  // Word timings of an audio file (a voice-over of a film): faster-whisper's word_timestamps through the same worker.
  // file: an audio file the hub chose (the film's voice folder); language: an ISO code or null (detected); model: a
  // faster-whisper model name (default: the dictation model). -> { words: [{w, start, end, p}], segments, language, duration }
  // signal: a cancel of the voice job (frees the queue and ends the worker's work at once). A model loaded only for this
  // (neither the note's nor the live-text model) is dropped by the worker after it answered (keep: false): little RAM.
  async function alignNow(file, { language = null, model = null, timeout = 15 * 60e3, signal = null } = {}) {
    const cancelled = () => Object.assign(new Error('Cancelled'), { code: 499 });
    if (signal?.aborted) throw cancelled();
    const demuxer = audioDemuxer(file);
    if (!demuxer) throw httpError(415, 'Not an audio file TakeLoop reads for word timings (mp3, wav, m4a, ogg, flac).');
    const s = cfg(), local = await detect();
    if (!local.ok) throw httpError(503, local.why || 'No speech-to-text engine found.', INSTALL_HINT);
    if (local.kind !== 'faster-whisper') throw httpError(503, `Word timings need faster-whisper (this computer has ${local.label || local.kind}).`, INSTALL_HINT);
    const lang = typeof language === 'string' && /^[a-z]{2,3}$/.test(language) ? language : null;
    const mdl = MODELS.includes(model) ? model : s.model;
    await ensureTmp();
    const wav = path.join(tmpDir, 'd-align-' + Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex') + '.16k.wav');
    try {
      // one second past the limit: a longer voice-over is refused, never cut off silently at 15:00
      const c = await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-f', demuxer, '-i', file, '-t', String(ALIGN_MAX_SEC + 1), '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', wav], { timeout: 120e3, cwd: tmpDir });
      if (c.code !== 0) throw httpError(422, 'Could not read the audio: ' + (firstLine(c.stderr) || 'ffmpeg failed'));
      const st = await fsp.stat(wav).catch(() => null);
      if (st && wavSeconds(st.size) > ALIGN_MAX_SEC + 0.5) throw httpError(413, `Word timings are limited to ${ALIGN_MAX_SEC / 60} minutes of audio: split the voice-over into shorter takes (name).`);
      if (signal?.aborted) throw cancelled();
      const keep = mdl === s.model || mdl === liveModel(s.model);
      const m = await workerFor(local).request({ op: 'transcribe', wav, model: mdl, language: lang, task: 'transcribe', device: 'cpu', compute_type: 'int8', beam: 5, words: true, ...(keep ? {} : { keep: false }) }, timeout, signal);
      if (!m.ok) throw httpError(500, 'Word timings failed: ' + (m.error || 'unknown error'));
      return { words: Array.isArray(m.words) ? m.words : [], segments: Array.isArray(m.segments) ? m.segments : [], language: m.language || lang, duration: m.duration || null, model: mdl, ms: m.ms || 0 };
    } finally { await fsp.rm(wav, { force: true }).catch(() => { }); }
  }
  const align = (file, opts) => exclusive(() => alignNow(file, opts));
  // leftovers of a crash (a temp file older than an hour): removed when the hub starts using dictation
  async function sweep() {
    const names = await fsp.readdir(tmpDir).catch(() => []);
    for (const n of names) if (/^d-/.test(n)) { const f = path.join(tmpDir, n), st = await fsp.stat(f).catch(() => null); if (st && Date.now() - st.mtimeMs > 3600e3) await fsp.rm(f, { recursive: true, force: true }).catch(() => { }); }
  }

  function routes(route) {
    const reply = (res, code, body) => { if (res.headersSent) return; res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    const fail = (res, e) => reply(res, e.code >= 400 && e.code < 600 ? e.code : 500, { error: String(e.message || e), hint: e.hint || null });
    route('GET', '/api/dictate/status', (req, url) => status({ refresh: url.searchParams.get('refresh') === '1' }));
    route('POST', '/api/dictate/warm', () => { warm().catch(() => { }); return { ok: true }; });   // answers at once; the model loads behind
    route('POST', '/api/dictate', async (req, url, _, res) => {
      try { const buf = await readRaw(req, MAX_BYTES); reply(res, 200, await transcribe(buf, { partial: url.searchParams.get('partial') === '1' })); }
      catch (e) { fail(res, e); }
    });
    sweep().catch(() => { });
  }
  return { detect, status, warm, transcribe, align, exclusive, busy: () => queued > 0, routes, sweep, stopWorker: () => worker?.stop(), worker: () => worker };
}
