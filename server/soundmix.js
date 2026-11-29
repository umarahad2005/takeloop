// The final mix (D2/D3 "mix"): the film's sound mastered into <film>/sound/mix.wav, the file the live preview plays and
// renders and exports mux (project.json live.audio points at it).
//   speech   the voice-over (Phase 8: the current tl_voice take at its offset; in a HyperFrames film the composition's
//            <audio> of that take, with its own timing and volume)
//   bed      everything else: the film's own sound (a HyperFrames film's other <audio>/<video> clips, or the sound file
//            the film played before it was mastered), music beds and effects added on the timeline (tweaks.json audio)
//   duck     the bed goes down by the preset's dB while speech sounds (attack / release from the preset), computed
//            here from the speech stem's level in 10 ms steps (a deterministic gain curve, not a compressor)
//   loudness two-pass ffmpeg loudnorm to the preset's target (linear mode), measured again with ebur128 and corrected
//            once when it missed by more than 0.5 LU; the true peak stays under the preset's ceiling
// Once a film is mastered (.takeloop/soundmix.json exists) every rebuild of its sound goes through here: the timeline's
// sound editor (server/sound.js applySound) and the render queue (jobs.js) rebuild it when its inputs changed, so a
// nudged effect is mixed once and the mix keeps its ducking and loudness.
// A brand with "music": false gets no music clip in its mix (the result says so).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { collectTracks, resolveTracks, mixArgs, runProcess, probeMedia, SAMPLE_RATE } from './hfaudio.js';
import { decodeMono } from './beats.js';
import { writeWav, replaceFile } from './vhsound.mjs';
import { filmMetaDir } from './compat.js';
import { isInside, norm } from './util.js';

export const MIX_REL = 'sound/mix.wav';
export const STAMP = 'soundmix.json';
const FORMAT = 1;
const FRAME_SEC = 0.01;
// the longest film mixed here (30 minutes): a wrong composition length must not ask for gigabytes (at the cap the
// speech stem decodes to about 58 MB at 8 kHz, the duck curve to 7 MB)
export const MAX_MIX_SEC = 1800;
// the duck curve is written at 1 kHz (linear between its 10 ms points) and resampled by ffmpeg, so its memory is
// 4 bytes per millisecond, not per 48 kHz sample
const CURVE_SR = 1000;
export const stampFile = filmDir => path.join(filmMetaDir(filmDir), STAMP);
export function readStamp(filmDir) { try { const j = JSON.parse(fs.readFileSync(stampFile(filmDir), 'utf8')); return j && typeof j === 'object' ? j : null; } catch { return null; } }
export const isMastered = filmDir => !!readStamp(filmDir);
const same = (a, b) => !!a && !!b && norm(a) === norm(b);
const r3 = x => Math.round(x * 1000) / 1000;

// ---------- speech → duck curve (pure)
// level per 10 ms frame in dBFS (RMS) of mono samples
export function frameLevels(x, sr, frameSec = FRAME_SEC) {
  const n = Math.max(1, Math.round(sr * frameSec)), out = new Float32Array(Math.ceil(x.length / n));
  for (let f = 0; f < out.length; f++) { let s = 0; const a = f * n, b = Math.min(x.length, a + n); for (let i = a; i < b; i++) s += x[i] * x[i]; out[f] = 10 * Math.log10(s / Math.max(1, b - a) + 1e-12); }
  return out;
}
// speech frames: louder than −45 dBFS and within 30 dB of the loudest frame; gaps under 200 ms are filled (the bed must
// not pump up between words)
export function speechMask(levels, { floor = -45, range = 30, holdSec = 0.2, frameSec = FRAME_SEC } = {}) {
  let max = -Infinity; for (const v of levels) if (v > max) max = v;
  const thr = Math.max(floor, max - range), m = new Uint8Array(levels.length);
  for (let i = 0; i < levels.length; i++) m[i] = levels[i] > thr ? 1 : 0;
  const hold = Math.round(holdSec / frameSec);
  for (let i = 0, last = -1; i < m.length; i++) { if (m[i]) { if (last >= 0 && i - last > 1 && i - last <= hold) for (let j = last + 1; j < i; j++) m[j] = 1; last = i; } }
  return m;
}
// the bed's gain per frame: 1 outside speech, 10^(−db/20) inside, reached with one-pole attack / release smoothing
export function duckCurve(mask, { db = 5, attack = 30, release = 300, frameSec = FRAME_SEC } = {}) {
  const low = Math.pow(10, -Math.abs(db) / 20), ka = 1 - Math.exp(-frameSec * 1000 / Math.max(1, attack)), kr = 1 - Math.exp(-frameSec * 1000 / Math.max(1, release));
  const g = new Float32Array(mask.length); let v = 1;
  for (let i = 0; i < mask.length; i++) { const t = mask[i] ? low : 1; v += (t - v) * (t < v ? ka : kr); g[i] = v; }
  return g;
}
// speech intervals [start, end] in seconds from a mask (for the result and the tests)
export function intervals(mask, frameSec = FRAME_SEC) {
  const out = []; let s = -1;
  for (let i = 0; i <= mask.length; i++) { const on = i < mask.length && mask[i]; if (on && s < 0) s = i; else if (!on && s >= 0) { out.push([r3(s * frameSec), r3(i * frameSec)]); s = -1; } }
  return out;
}

// ---------- loudnorm output / ebur128 summary
export function parseLoudnormJson(stderr) {
  const s = String(stderr || ''), i = s.lastIndexOf('{'), j = s.lastIndexOf('}');
  if (i < 0 || j < i) return null;
  try { const o = JSON.parse(s.slice(i, j + 1)); return { I: +o.input_i, TP: +o.input_tp, LRA: +o.input_lra, thresh: +o.input_thresh, offset: +o.target_offset, outI: +o.output_i, type: o.normalization_type }; } catch { return null; }
}
export function parseEbur(stderr) {
  const s = String(stderr || ''), sum = s.slice(Math.max(0, s.lastIndexOf('Summary:')));
  const n = re => { const m = re.exec(sum); return m ? (/inf/i.test(m[1]) ? -Infinity : parseFloat(m[1])) : null; };
  return { lufs: n(/I:\s*(-?[\d.]+|-?inf)\s*LUFS/i), truePeak: n(/Peak:\s*(-?[\d.]+|-?inf)\s*dBFS/i) };
}

// ---------- what goes into the mix
// clips (tweaks.json audio.clips) → hfaudio track shapes; music clips left out when the brand has music off
export function clipTracks(filmDir, clips, { music = true } = {}) {
  const out = [], skipped = [];
  for (const c of clips || []) {
    if (!c || c.mute || !c.src || !Number.isFinite(+c.t)) continue;
    if (c.kind === 'music' && !music) { skipped.push(c.name || c.src); continue; }
    const file = path.join(filmDir, c.src);
    if (!isInside(file, filmDir) || norm(file) === norm(filmDir)) continue;
    const t = Math.max(0, +c.t), len = c.len != null && +c.len > 0 ? +c.len : null;
    out.push({ id: c.id || null, kind: 'audio', clipKind: c.kind === 'music' ? 'music' : 'sfx', src: c.src, file, start: r3(t), end: len ? r3(t + len) : null, mediaStart: Math.max(0, +c.trim || 0),
      volume: Math.max(0, Math.min(4, c.gain == null ? 1 : +c.gain)), fadeIn: Math.max(0, +c.fin || 0), fadeOut: Math.max(0, +c.fout || 0), rate: 1, loop: !!c.loop, from: 'tweaks.json' });
  }
  return { tracks: out, skipped };
}

// the inputs of a film's mix: { duration, speech, bed, notes, base }
//   voice: { file, offset } of the current take or null; base: the sound file the film played before mastering (non-HF)
export async function gatherInputs({ filmDir, isHf = false, page = 'index.html', voice = null, clips = [], base = null, music = true, duration = null, readFile }) {
  const notes = [];
  let speech = null, bed = [];
  if (isHf) {
    const c = await collectTracks(filmDir, { page, ...(readFile ? { readFile } : {}) });
    duration = duration || c.duration;
    for (const t of c.tracks) { if (voice && same(t.file, voice.file) && !speech) speech = { ...t, role: 'speech' }; else bed.push({ ...t, role: 'film' }); }
    notes.push(...c.warnings.slice(0, 5));
  } else if (base && fs.existsSync(base)) {
    if (voice && same(base, voice.file)) speech = { kind: 'audio', src: path.basename(base), file: base, start: 0, end: null, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0, rate: 1, loop: false, role: 'speech' };
    else bed.push({ kind: 'audio', src: path.basename(base), file: base, start: 0, end: null, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0, rate: 1, loop: false, role: 'film' });
  }
  if (!speech && voice && fs.existsSync(voice.file)) speech = { kind: 'audio', src: path.relative(filmDir, voice.file).split(path.sep).join('/'), file: voice.file, start: Math.max(0, +voice.offset || 0), end: null, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0, rate: 1, loop: false, role: 'speech' };
  const ct = clipTracks(filmDir, clips, { music });
  if (ct.skipped.length) notes.push(`the brand has music off: ${ct.skipped.length} music clip(s) left out of the mix (${ct.skipped.slice(0, 3).join(', ')})`);
  bed = [...bed, ...ct.tracks.map(t => ({ ...t, role: t.clipKind }))];
  return { duration, speech, bed, notes };
}

const f32 = args => args.map(a => (a === 'pcm_s16le' ? 'pcm_f32le' : a));   // stems keep their headroom (no clipping before loudnorm)

// builds the master. → { ok, file, measured: { lufs, truePeak }, ducked, speech: [[s, e]…], counts, notes, key, fresh }
export async function buildMaster({ filmDir, inputs, preset, ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', run = runProcess, decode = decodeMono, force = false, step = () => { }, signal = null, now = () => new Date(), extraKey = null }) {
  const notes = [...(inputs.notes || [])];
  const target = path.join(filmDir, MIX_REL);
  // what the mix is made from (each source's size and time included)
  step('reading the sound clips');
  const all = [...(inputs.speech ? [inputs.speech] : []), ...inputs.bed];
  let duration = +inputs.duration || 0;
  const res = await resolveTracks(all, { duration: duration || null, ffprobe, run });
  notes.push(...res.warnings.slice(0, 8));
  // the film's length not known: the voice-over or the film's own sound sets it, never a music bed or an effect (a 30 s
  // bed would make a 10 s film's mix 30 s long and measure its loudness over the music-only tail)
  if (!duration) {
    duration = res.tracks.filter(t => t.role === 'speech' || t.role === 'film').reduce((m, t) => Math.max(m, t.end || 0), 0);
    if (!(duration > 0) && res.tracks.length) throw Object.assign(new Error('The film\'s length is not known (no render.env.DUR in .takeloop/project.json, no rendered output, no voice-over or sound of its own), so the mix cannot be cut to it: set DUR (tl_project) and mix again'), { code: 400 });
  }
  // nothing readable: no mix (a silent file would replace what the preview and renders played before)
  if (!(duration > 0) || !res.tracks.length) throw Object.assign(new Error(`Nothing to mix: the film has no voice-over, no sound clips and no sound of its own that could be read${res.warnings.length ? ' (' + res.warnings.slice(0, 3).join('; ') + ')' : ''}`), { code: 400 });
  if (duration > MAX_MIX_SEC) throw Object.assign(new Error(`The film is ${Math.round(duration)} s long: the mix handles at most ${MAX_MIX_SEC} s (check the film's duration)`), { code: 400 });
  const speech = res.tracks.find(t => t.role === 'speech') || null, bed = res.tracks.filter(t => t.role !== 'speech');
  const key = crypto.createHash('sha1').update(JSON.stringify({ FORMAT, duration: r3(duration), preset: [preset.id, preset.duck, preset.loudness], extraKey,
    tracks: res.tracks.map(t => [t.role, t.file.toLowerCase(), t.start, t.end, t.mediaStart, t.volume, t.fadeIn, t.fadeOut, t.loop, t.size, t.mtimeMs]) })).digest('hex');
  const old = readStamp(filmDir);
  if (!force && old && old.key === key && fs.existsSync(target) && Math.abs(fs.statSync(target).mtimeMs - (old.written || 0)) <= 1500) return { ok: true, fresh: true, file: target, ...old.result };
  const tmpDir = path.join(filmMetaDir(filmDir), 'soundmix-tmp');
  await fsp.mkdir(tmpDir, { recursive: true });
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const T = n => path.join(tmpDir, n);
  const ff = async (args, what) => { if (signal?.aborted) throw Object.assign(new Error('Cancelled'), { code: 499 }); const r = await run(ffmpeg, args); if (r.code !== 0) throw new Error(`${what} failed: ${String(r.stderr || '').trim().split('\n').slice(-2).join(' ').slice(0, 300)}`); return r; };
  try {
    // 1. stems
    step('mixing the bed (film sound, music, effects)');
    await ff(f32(mixArgs(bed, duration, T('bed.wav'))), 'Mixing the bed');
    let ducked = false, spans = [];
    const inputsArgs = ['-i', T('bed.wav')];
    let graph = '[0:a]anull[m]';
    if (speech) {
      step('mixing the voice-over');
      await ff(f32(mixArgs([speech], duration, T('speech.wav'))), 'Mixing the voice-over');
      // 2. duck curve from the speech stem
      step('ducking music and effects under the voice');
      const x = await decode(T('speech.wav'), { ffmpeg, sr: 8000, maxSec: Math.ceil(duration) + 1, signal });
      const mask = speechMask(frameLevels(x, 8000));
      spans = intervals(mask);
      const g = duckCurve(mask, preset.duck);
      // the curve as a 1 kHz mono WAV (linear between the 10 ms points), resampled to 48 kHz and multiplied into the bed
      const n = Math.round(duration * CURVE_SR), env = new Float32Array(n), per = CURVE_SR * FRAME_SEC;
      for (let i = 0; i < n; i++) { const p = i / per, a = Math.min(g.length - 1, Math.floor(p)), b = Math.min(g.length - 1, a + 1), f = p - Math.floor(p); env[i] = g.length ? g[a] * (1 - f) + g[b] * f : 1; }
      writeWav(T('duck.wav'), { sr: CURVE_SR, ch: [env], bits: 24 });
      inputsArgs.push('-i', T('speech.wav'), '-i', T('duck.wav'));
      graph = `[2:a]aresample=${SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=mono,pan=stereo|c0=c0|c1=c0[e];[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo[b];[b][e]amultiply[bd];`
        + '[1:a]aformat=sample_fmts=fltp:channel_layouts=stereo[s];[s][bd]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[m]';
      ducked = spans.length > 0;
    }
    step('summing');
    await ff(['-y', '-v', 'error', ...inputsArgs, '-filter_complex', graph, '-map', '[m]', '-ar', String(SAMPLE_RATE), '-ac', '2', '-c:a', 'pcm_f32le', '-f', 'wav', T('pre.wav')], 'Summing the mix');
    // 3. loudness: two passes
    const { lufs: I, truePeak: TP } = preset.loudness;
    step(`loudness to ${I} LUFS (pass 1)`);
    const p1 = parseLoudnormJson((await ff(['-hide_banner', '-nostats', '-i', T('pre.wav'), '-af', `loudnorm=I=${I}:TP=${TP}:LRA=11:print_format=json`, '-f', 'null', '-'], 'Measuring loudness')).stderr);
    const out = T('out.wav');
    if (!p1 || !Number.isFinite(p1.I) || p1.I < -69) throw Object.assign(new Error('Nothing to mix: everything in the mix is silent (muted clips, or sound files with no signal)'), { code: 400 });
    {
      // pass 2 applies the measured difference as one gain (what linear loudnorm does, without its fallback to the
      // dynamic mode, which lifts quiet passages and undoes the ducking); a 4x oversampled limiter holds the true peak
      // only when that gain would push it over the ceiling
      const gain = I - p1.I, lim = p1.TP + gain > TP;
      step(`loudness to ${I} LUFS (pass 2: gain ${gain.toFixed(1)} dB${lim ? ' + true-peak limiter' : ''})`);
      await ff(['-y', '-v', 'error', '-i', T('pre.wav'), '-af', [`volume=${gain.toFixed(2)}dB`, ...(lim ? [`aresample=${SAMPLE_RATE * 4}`, `alimiter=limit=${Math.pow(10, (TP - 0.5) / 20).toFixed(4)}:attack=1:release=60:level=false`, `aresample=${SAMPLE_RATE}`] : [])].join(','),
        '-ar', String(SAMPLE_RATE), '-ac', '2', '-c:a', 'pcm_s24le', out], 'Normalising loudness');
    }
    // 4. measure; correct when it missed by more than 0.5 LU or the true peak is over the ceiling
    const measure = async f => parseEbur((await ff(['-hide_banner', '-nostats', '-i', f, '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-'], 'Measuring the mix')).stderr);
    // the limiter runs 4× oversampled, so it holds the true peak (noisy effects have inter-sample peaks well above
    // their sample peaks), and its ceiling sits 0.5 dB under the preset's
    let m = await measure(out);
    for (let i = 0; i < 3 && Number.isFinite(m.lufs) && m.lufs > -69; i++) {
      const gain = Math.abs(m.lufs - I) > 0.3 ? I - m.lufs : 0, limit = Number.isFinite(m.truePeak) && m.truePeak + gain > TP;
      if (!gain && !limit) break;
      step(`${gain ? `correcting loudness by ${gain.toFixed(1)} dB` : ''}${gain && limit ? ', ' : ''}${limit ? 'limiting the true peak' : ''}`);
      const fx = [...(gain ? [`volume=${gain.toFixed(2)}dB`] : []), ...(limit ? [`aresample=${SAMPLE_RATE * 4}`, `alimiter=limit=${Math.pow(10, (TP - 0.5) / 20).toFixed(4)}:attack=1:release=60:level=false`, `aresample=${SAMPLE_RATE}`] : [])];
      await ff(['-y', '-v', 'error', '-i', out, '-af', fx.join(','), '-ar', String(SAMPLE_RATE), '-c:a', 'pcm_s24le', T('out2.wav')], 'Correcting loudness');
      await fsp.rename(T('out2.wav'), out);
      m = await measure(out);
    }
    if (signal?.aborted) throw Object.assign(new Error('Cancelled'), { code: 499 });
    replaceFile(out, target);
    const result = { measured: { lufs: m.lufs, truePeak: m.truePeak }, target: preset.loudness, ducked, duck: preset.duck, speech: spans.slice(0, 200), speechFile: speech ? speech.src : null,
      counts: { speech: speech ? 1 : 0, film: bed.filter(t => t.role === 'film').length, music: bed.filter(t => t.role === 'music').length, sfx: bed.filter(t => t.role === 'sfx').length }, duration: r3(duration), notes, preset: preset.id };
    const stamp = { ...(old || {}), version: 1, file: MIX_REL, key, written: fs.statSync(target).mtimeMs, at: now().toISOString(), result };
    fs.writeFileSync(stampFile(filmDir), JSON.stringify(stamp, null, 2));
    return { ok: true, fresh: false, file: target, ...result };
  } finally { await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => { }); }
}

// the first time a film is mastered: what it played before (kept as the base and to put back with "off")
// prevSoundRec: the sound editor's .takeloop/sound.json before mastering, put back by "off"
export function enableStamp(filmDir, { base = null, prevLiveAudio = null, preset, prevSoundRec = null }) {
  const old = readStamp(filmDir);
  if (old) return old;
  const s = { version: 1, file: MIX_REL, base: base ? path.relative(filmDir, base).split(path.sep).join('/') : null, prevLiveAudio: prevLiveAudio || null, prevSoundRec: prevSoundRec || null, preset, enabledAt: new Date().toISOString() };
  fs.mkdirSync(filmMetaDir(filmDir), { recursive: true });
  fs.writeFileSync(stampFile(filmDir), JSON.stringify(s, null, 2));
  return s;
}
export { probeMedia };
