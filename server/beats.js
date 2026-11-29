// Beat and tempo detection for music beds (D3), in plain Node: ffmpeg decodes the file to mono 22.05 kHz floats, then
//   1. onset strength: a log-magnitude spectral flux (1024-point Hann frames, 256-sample hop ≈ 11.6 ms), with its local
//      mean taken off so only rises stand out
//   2. tempo: the autocorrelation of that curve over 60–200 BPM, weighted towards 120 BPM so half / double tempo do not
//      win, refined between lags with a parabola
//   3. beats: the phase that best fits a grid of that period, each grid point moved to the strongest onset close to it,
//      and the tempo refined once more by a least-squares line through those beats (so it is not limited to whole lags)
// No native modules. The result is saved by the caller as <film>/sound/beats.json.
import { spawn } from 'node:child_process';

export const SR = 22050, FRAME = 1024, HOP = 256;

// ---------- decoding (async, mono, low rate: a few MB per minute of music)
export function decodeMono(file, { ffmpeg = 'ffmpeg', sr = SR, maxSec = 900, spawnFn = spawn, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    let c; try { c = spawnFn(ffmpeg, ['-v', 'error', '-i', file, '-t', String(maxSec), '-ac', '1', '-ar', String(sr), '-f', 'f32le', '-acodec', 'pcm_f32le', '-'], { windowsHide: true, ...(signal ? { signal } : {}) }); } catch (e) { return reject(e); }
    const parts = []; let err = '';
    c.stdout.on('data', d => parts.push(d)); c.stderr.on('data', d => { err = (err + d).slice(-800); });
    c.on('error', reject);
    c.on('close', code => {
      if (code !== 0) return reject(new Error('ffmpeg could not read the music: ' + (err.trim().split('\n').pop() || 'exit ' + code)));
      // one copy of the samples: the chunks joined into an aligned buffer the Float32Array uses as it is
      const n = Math.floor(parts.reduce((m, d) => m + d.length, 0) / 4), ab = new ArrayBuffer(n * 4), u8 = new Uint8Array(ab);
      let o = 0; for (const d of parts) { const k = Math.min(d.length, ab.byteLength - o); if (k <= 0) break; u8.set(d.subarray(0, k), o); o += k; }
      parts.length = 0;
      resolve(new Float32Array(ab));
    });
  });
}

// ---------- FFT (radix 2, in place)
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

// onset strength per hop: half-wave rectified rise of log magnitude, local mean (≈ 0.4 s) removed
export function onsetEnvelope(x, { sr = SR, frame = FRAME, hop = HOP } = {}) {
  const n = Math.max(0, Math.floor((x.length - frame) / hop) + 1), bins = frame / 2;
  const win = new Float32Array(frame); for (let i = 0; i < frame; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (frame - 1));
  const env = new Float32Array(n), re = new Float64Array(frame), im = new Float64Array(frame);
  let prev = new Float32Array(bins), cur = new Float32Array(bins);
  for (let f = 0; f < n; f++) {
    const o = f * hop;
    for (let i = 0; i < frame; i++) { re[i] = x[o + i] * win[i]; im[i] = 0; }
    fft(re, im);
    let s = 0;
    for (let k = 1; k < bins; k++) { const m = Math.log1p(100 * Math.hypot(re[k], im[k])); cur[k] = m; if (f) { const d = m - prev[k]; if (d > 0) s += d; } }
    env[f] = s; [prev, cur] = [cur, prev];
  }
  const w = Math.max(1, Math.round(0.2 * sr / hop)), out = new Float32Array(n);
  let acc = 0; const pre = new Float64Array(n + 1); for (let i = 0; i < n; i++) { acc += env[i]; pre[i + 1] = acc; }
  let max = 0;
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - w), b = Math.min(n, i + w + 1), m = (pre[b] - pre[a]) / (b - a); out[i] = Math.max(0, env[i] - m); if (out[i] > max) max = out[i]; }
  if (max > 0) for (let i = 0; i < n; i++) out[i] /= max;
  return { env: out, fps: sr / hop, offset: frame / 2 / sr };   // offset: a hop's time is its frame centre
}

// tempo in frames per beat (fractional) from the autocorrelation, weighted towards 120 BPM
export function tempoPeriod(env, fps, { min = 60, max = 200, centre = 120 } = {}) {
  const lo = Math.max(2, Math.floor(fps * 60 / max)), hi = Math.min(env.length - 1, Math.ceil(fps * 60 / min));
  if (hi <= lo + 2) return null;
  const ac = new Float64Array(hi + 2);
  for (let L = lo - 1; L <= hi + 1; L++) { let s = 0; for (let i = L; i < env.length; i++) s += env[i] * env[i - L]; ac[L] = s / (env.length - L); }
  let best = -1, bestL = lo;
  for (let L = lo; L <= hi; L++) {
    const bpm = fps * 60 / L, w = Math.exp(-0.5 * (Math.log2(bpm / centre) / 0.9) ** 2);
    const v = ac[L] * w; if (v > best && ac[L] >= ac[L - 1] && ac[L] >= ac[L + 1]) { best = v; bestL = L; }
  }
  if (best <= 0) return null;
  const a = ac[bestL - 1], b = ac[bestL], c = ac[bestL + 1], den = a - 2 * b + c;
  return bestL + (den < 0 ? 0.5 * (a - c) / den : 0);
}

// the beat grid: best phase for the period, each beat moved to the strongest onset within ±12 % of a beat, then the
// tempo fitted through them. → { bpm, beats: [seconds], confidence }
export function trackBeats(env, fps, period, offset = 0) {
  const at = t => { const i = Math.floor(t), f = t - i; return i < 0 || i + 1 >= env.length ? 0 : env[i] * (1 - f) + env[i + 1] * f; };
  let bestPh = 0, bestS = -1;
  const steps = Math.max(8, Math.ceil(period * 2));
  for (let s = 0; s < steps; s++) {
    const ph = period * s / steps; let sum = 0;
    for (let t = ph; t < env.length; t += period) sum += at(t);
    if (sum > bestS) { bestS = sum; bestPh = ph; }
  }
  const tol = Math.max(1, Math.round(period * 0.12)), idx = [], frames = [];
  let k = 0, hits = 0;
  for (let t = bestPh; t < env.length - 1; t += period, k++) {
    const c = Math.round(t); let bi = c, bv = env[c] || 0;
    for (let j = Math.max(1, c - tol); j <= Math.min(env.length - 2, c + tol); j++) if (env[j] > bv) { bv = env[j]; bi = j; }
    // sub-frame peak position
    let pos = t;
    if (bv > 0.1) { const a = env[bi - 1] || 0, b = env[bi], cc = env[bi + 1] || 0, den = a - 2 * b + cc; pos = bi + (den < 0 ? 0.5 * (a - cc) / den : 0); hits++; idx.push(k); frames.push(pos); }
  }
  let per = period, ph = bestPh;
  if (frames.length >= 4) {
    const n = frames.length, mx = idx.reduce((a, b) => a + b, 0) / n, my = frames.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0; for (let i = 0; i < n; i++) { sxy += (idx[i] - mx) * (frames[i] - my); sxx += (idx[i] - mx) ** 2; }
    if (sxx > 0) { const slope = sxy / sxx; if (Math.abs(slope - period) / period < 0.08) { per = slope; ph = my - slope * mx; } }
  }
  const beats = [];
  // the grid runs back to the start (a beat on the very first frame has no onset before it to rise from)
  for (let t = ph - Math.floor((ph / fps + offset + 0.06) * fps / per) * per; t < env.length; t += per) { const s = t / fps + offset; if (s >= -0.06) beats.push(+Math.max(0, s).toFixed(3)); }
  return { bpm: 60 * fps / per, beats, confidence: k ? hits / k : 0 };
}

// samples → { bpm, beats, confidence, duration }
export function detectBeats(x, { sr = SR, min = 60, max = 200 } = {}) {
  const duration = x.length / sr;
  if (duration < 2) return { bpm: null, beats: [], confidence: 0, duration, why: 'the music is shorter than 2 s' };
  const { env, fps, offset } = onsetEnvelope(x, { sr });
  const period = tempoPeriod(env, fps, { min, max });
  if (!period) return { bpm: null, beats: [], confidence: 0, duration, why: 'no steady beat found' };
  const r = trackBeats(env, fps, period, offset);
  return { bpm: +r.bpm.toFixed(2), beats: r.beats.filter(t => t <= duration), confidence: +r.confidence.toFixed(2), duration: +duration.toFixed(3) };
}

// a click track for tests and the acceptance check: short decaying noise bursts every beat
export function clickTrack(bpm, seconds, { sr = SR, seed = 1, noise = 0.01 } = {}) {
  const x = new Float32Array(Math.round(seconds * sr)); let s = seed;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 * 2 - 1; };
  for (let i = 0; i < x.length; i++) x[i] = rnd() * noise;
  for (let t = 0.1; t < seconds; t += 60 / bpm) { const o = Math.round(t * sr); for (let i = 0; i < 0.03 * sr && o + i < x.length; i++) x[o + i] += rnd() * Math.exp(-i / (0.005 * sr)) * 0.8; }
  return x;
}
