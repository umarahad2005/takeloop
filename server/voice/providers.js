// Voice-over providers (text → speech), one interface:
//   { id, label, online, note, ext, detect() → { ok, why, version }, voices(lang?) → [{ id, label, lang, gender }],
//     speak({ text, voice, rate, out, signal? }) → { file } }   (signal: a Stop / cancel ends the process or request)
// TakeLoop only DETECTS what is installed; it never installs a program, a Python package or a voice model.
//  - edge-tts: Microsoft Edge's online read-aloud voices through the edge-tts Python package (python -m edge_tts) or its
//    CLI. An online, unofficial Microsoft service: the text is sent to Microsoft. Free, many languages (Urdu: ur-PK-AsadNeural,
//    ur-PK-UzmaNeural). Its voice list is built in here (the live list is another network call).
//  - Piper: a local neural TTS program (piper on PATH or PIPER_BIN) with .onnx voice files (PIPER_VOICES, <data>/voices/piper,
//    or a voices folder beside the program). Offline.
//  - Kokoro: a local model through the kokoro Python package (server/voice/kokoro-speak.py). Offline after its first download.
//  - ElevenLabs: online, the user's own API key (kept in the data folder, never returned by any route nor logged).
// Everything that runs or fetches is injected (deps.run, deps.fetch), so the tests start no program and call no service.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pythonCandidates, whichAll } from '../dictate.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const KOKORO_SCRIPT = path.join(HERE, 'kokoro-speak.py');
const firstLine = s => String(s || '').trim().split(/\r?\n/).filter(Boolean).pop()?.slice(0, 200) || '';
const err = (message, code = 500) => Object.assign(new Error(message), { code });

// ---------- edge-tts
export const EDGE_VOICES = [
  ['ur-PK-UzmaNeural', 'Uzma (Urdu, Pakistan)', 'f'], ['ur-PK-AsadNeural', 'Asad (Urdu, Pakistan)', 'm'],
  ['ur-IN-GulNeural', 'Gul (Urdu, India)', 'f'], ['ur-IN-SalmanNeural', 'Salman (Urdu, India)', 'm'],
  ['en-US-AriaNeural', 'Aria (English, US)', 'f'], ['en-US-GuyNeural', 'Guy (English, US)', 'm'], ['en-US-JennyNeural', 'Jenny (English, US)', 'f'],
  ['en-US-EmmaMultilingualNeural', 'Emma (English, multilingual)', 'f'], ['en-US-AndrewMultilingualNeural', 'Andrew (English, multilingual)', 'm'],
  ['en-GB-SoniaNeural', 'Sonia (English, UK)', 'f'], ['en-GB-RyanNeural', 'Ryan (English, UK)', 'm'], ['en-IN-NeerjaNeural', 'Neerja (English, India)', 'f'],
  ['ar-SA-ZariyahNeural', 'Zariyah (Arabic, Saudi Arabia)', 'f'], ['ar-SA-HamedNeural', 'Hamed (Arabic, Saudi Arabia)', 'm'], ['ar-EG-SalmaNeural', 'Salma (Arabic, Egypt)', 'f'],
  ['hi-IN-SwaraNeural', 'Swara (Hindi)', 'f'], ['hi-IN-MadhurNeural', 'Madhur (Hindi)', 'm'],
  ['tr-TR-EmelNeural', 'Emel (Turkish)', 'f'], ['tr-TR-AhmetNeural', 'Ahmet (Turkish)', 'm'],
  ['de-DE-KatjaNeural', 'Katja (German)', 'f'], ['de-DE-ConradNeural', 'Conrad (German)', 'm'],
  ['fr-FR-DeniseNeural', 'Denise (French)', 'f'], ['fr-FR-HenriNeural', 'Henri (French)', 'm'],
  ['es-ES-ElviraNeural', 'Elvira (Spanish, Spain)', 'f'], ['es-MX-JorgeNeural', 'Jorge (Spanish, Mexico)', 'm'],
  ['fa-IR-DilaraNeural', 'Dilara (Persian)', 'f'], ['bn-IN-TanishaaNeural', 'Tanishaa (Bengali)', 'f'], ['pa-IN-OjasNeural', 'Ojas (Punjabi)', 'm'],
].map(([id, label, gender]) => ({ id, label, lang: id.slice(0, 2), gender }));
export const EDGE_VOICE_RE = /^[a-z]{2,3}-[A-Z]{2}(?:-[A-Za-z]+)?-[A-Za-z]+Neural$/;
export function edgeArgs({ textFile, voice, rate, out }) {
  return ['--file', textFile, '--voice', voice, `--rate=${rate || '+0%'}`, '--write-media', out];
}
export function edgeProvider(deps) {
  let how = null;   // { cmd, args } of python -m edge_tts or the edge-tts CLI
  return {
    id: 'edge-tts', label: 'edge-tts (Microsoft Edge voices)', online: true, ext: 'mp3',
    note: 'online, unofficial Microsoft service: the text is sent to Microsoft',
    async detect() {
      for (const py of pythonCandidates(deps.env, deps.platform)) {
        const r = await deps.run(py.cmd, [...py.args, '-c', 'import sys, edge_tts; sys.stdout.write(getattr(edge_tts, "__version__", "?"))'], { timeout: 30e3 });
        if (r.code === 0 && r.stdout.trim()) { how = { cmd: py.cmd, args: [...py.args, '-m', 'edge_tts'] }; return { ok: true, version: r.stdout.trim(), via: 'python -m edge_tts' }; }
      }
      for (const bin of whichAll('edge-tts', { env: deps.env, platform: deps.platform, exists: deps.exists })) {
        const r = await deps.run(bin, ['--version'], { timeout: 30e3 });
        if (r.code === 0) { how = { cmd: bin, args: [] }; return { ok: true, version: (r.stdout || r.stderr).trim().split(/\s+/).pop() || '?', via: bin }; }
      }
      how = null;
      return { ok: false, why: 'edge-tts not found. It is a Python package: pip install edge-tts (online, unofficial Microsoft service).' };
    },
    voices: lang => EDGE_VOICES.filter(v => !lang || v.lang === lang),
    defaultVoice: lang => (EDGE_VOICES.find(v => v.lang === lang) || EDGE_VOICES.find(v => v.id === 'en-US-AriaNeural')).id,
    validVoice: v => EDGE_VOICE_RE.test(String(v || '')),
    async speak({ text, voice, rate, out, signal = null }) {
      if (!how) { const d = await this.detect(); if (!d.ok) throw err(d.why, 503); }
      if (!EDGE_VOICE_RE.test(voice)) throw err(`"${voice}" is not an edge-tts voice name (like ur-PK-UzmaNeural)`, 400);
      const textFile = out + '.txt';
      fs.writeFileSync(textFile, text, 'utf8');
      try {
        const r = await deps.run(how.cmd, [...how.args, ...edgeArgs({ textFile, voice, rate: rate.edge, out })], { timeout: 180e3, signal, env: { ...deps.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } });
        if (r.code !== 0 || !fs.existsSync(out) || fs.statSync(out).size < 200) throw err('edge-tts failed: ' + (firstLine(r.stderr) || firstLine(r.stdout) || 'no audio written') + ' (it needs an internet connection)', 502);
      } finally { try { fs.rmSync(textFile, { force: true }); } catch { } }
      return { file: out };
    },
  };
}

// ---------- Piper
export function piperVoiceDirs({ env = process.env, dataDir = null, bin = null } = {}) {
  return [env.PIPER_VOICES, dataDir && path.join(dataDir, 'voices', 'piper'), bin && path.dirname(bin), bin && path.join(path.dirname(bin), 'voices'), bin && path.join(path.dirname(bin), '..', 'voices')].filter(Boolean);
}
export function piperProvider(deps) {
  let bin = null, voices = [];
  const scan = () => {
    const out = [];
    for (const d of piperVoiceDirs({ env: deps.env, dataDir: deps.dataDir, bin })) {
      let es = []; try { es = fs.readdirSync(d); } catch { continue; }
      for (const f of es) if (/\.onnx$/i.test(f) && !out.some(v => v.id === f.replace(/\.onnx$/i, ''))) {
        const id = f.replace(/\.onnx$/i, ''), m = /^([a-z]{2,3})_([A-Z]{2})/.exec(id);
        out.push({ id, label: id, lang: m ? m[1] : null, gender: null, file: path.join(d, f) });
      }
    }
    return out;
  };
  return {
    id: 'piper', label: 'Piper (local)', online: false, ext: 'wav', note: 'runs on this computer, offline',
    async detect() {
      const cands = [deps.env.PIPER_BIN, ...whichAll('piper', { env: deps.env, platform: deps.platform, exists: deps.exists })].filter(f => f && deps.exists(f));
      for (const b of cands) {
        const r = await deps.run(b, ['--help'], { timeout: 20e3 });
        if (/--model/.test(r.stdout + r.stderr)) { bin = b; voices = scan(); return voices.length ? { ok: true, version: null, via: b, voices: voices.length } : { ok: false, why: `Piper found (${b}) but no .onnx voice: put one (with its .onnx.json) in ${piperVoiceDirs({ env: deps.env, dataDir: deps.dataDir, bin: b })[0] || 'a voices folder beside it'} or set PIPER_VOICES.` }; }
      }
      bin = null; voices = [];
      return { ok: false, why: 'Piper not found (a local, offline TTS program: put piper on PATH or set PIPER_BIN, plus an .onnx voice).' };
    },
    voices: lang => voices.filter(v => !lang || v.lang === lang).map(({ file, ...v }) => v),
    defaultVoice: lang => (voices.find(v => v.lang === lang) || voices[0])?.id || null,
    validVoice: v => voices.some(x => x.id === v),
    async speak({ text, voice, rate, out, signal = null }) {
      if (!bin) { const d = await this.detect(); if (!d.ok) throw err(d.why, 503); }
      const v = voices.find(x => x.id === voice);
      if (!v) throw err(`No Piper voice "${voice}" (found: ${voices.map(x => x.id).join(', ') || 'none'})`, 400);
      const lengthScale = (1 / (1 + (rate.pct || 0) / 100)).toFixed(3);
      const r = await deps.run(bin, ['--model', v.file, '--output_file', out, '--length_scale', lengthScale], { timeout: 300e3, input: text, signal });
      if (r.code !== 0 || !fs.existsSync(out)) throw err('Piper failed: ' + (firstLine(r.stderr) || 'no audio written'));
      return { file: out };
    },
  };
}

// ---------- Kokoro
export const KOKORO_VOICES = [
  ['af_heart', 'Heart (English, US)', 'f'], ['af_bella', 'Bella (English, US)', 'f'], ['am_adam', 'Adam (English, US)', 'm'], ['am_michael', 'Michael (English, US)', 'm'],
  ['bf_emma', 'Emma (English, UK)', 'f'], ['bm_george', 'George (English, UK)', 'm'], ['hf_alpha', 'Alpha (Hindi)', 'f'], ['hm_omega', 'Omega (Hindi)', 'm'],
  ['ef_dora', 'Dora (Spanish)', 'f'], ['ff_siwis', 'Siwis (French)', 'f'], ['if_sara', 'Sara (Italian)', 'f'], ['pf_dora', 'Dora (Portuguese, BR)', 'f'],
].map(([id, label, gender]) => ({ id, label, lang: { a: 'en', b: 'en', h: 'hi', e: 'es', f: 'fr', i: 'it', p: 'pt' }[id[0]], gender }));
export function kokoroProvider(deps) {
  let py = null;
  return {
    id: 'kokoro', label: 'Kokoro (local)', online: false, ext: 'wav', note: 'runs on this computer (the model is downloaded once by the kokoro package)',
    async detect() {
      for (const c of pythonCandidates(deps.env, deps.platform)) {
        const r = await deps.run(c.cmd, [...c.args, '-c', 'import sys, kokoro; sys.stdout.write(getattr(kokoro, "__version__", "?"))'], { timeout: 60e3 });
        if (r.code === 0 && r.stdout.trim()) { py = c; return { ok: true, version: r.stdout.trim(), via: c.cmd }; }
      }
      py = null;
      return { ok: false, why: 'Kokoro not found (a local TTS model: the kokoro Python package). No Urdu voice.' };
    },
    voices: lang => KOKORO_VOICES.filter(v => !lang || v.lang === lang),
    defaultVoice: lang => (KOKORO_VOICES.find(v => v.lang === lang) || KOKORO_VOICES[0]).id,
    validVoice: v => /^[abefhijpz][fm]_[a-z]+$/.test(String(v || '')),
    async speak({ text, voice, rate, out, signal = null }) {
      if (!py) { const d = await this.detect(); if (!d.ok) throw err(d.why, 503); }
      if (!/^[abefhijpz][fm]_[a-z]+$/.test(voice)) throw err(`"${voice}" is not a Kokoro voice (like af_heart)`, 400);
      const textFile = out + '.txt';
      fs.writeFileSync(textFile, text, 'utf8');
      try {
        const job = () => deps.run(py.cmd, [...py.args, '-u', KOKORO_SCRIPT, textFile, voice, String(1 + (rate.pct || 0) / 100), out], { timeout: 600e3, signal, env: { ...deps.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', HF_HUB_DISABLE_TELEMETRY: '1' } });
        const r = await (deps.heavy ? deps.heavy(job) : job());   // one heavy job at a time (the dictation queue)
        if (r.code !== 0 || !fs.existsSync(out)) throw err('Kokoro failed: ' + (firstLine(r.stderr) || 'no audio written'));
      } finally { try { fs.rmSync(textFile, { force: true }); } catch { } }
      return { file: out };
    },
  };
}

// ---------- ElevenLabs (the user's own key; only when one is saved)
export const ELEVEN_VOICES = [
  ['21m00Tcm4TlvDq8ikWAM', 'Rachel', 'f'], ['EXAVITQu4vr4xnSDxMaL', 'Sarah', 'f'], ['pNInz6obpgDQGcFmaJgB', 'Adam', 'm'], ['ErXwobaYiN019PkySvjV', 'Antoni', 'm'],
].map(([id, label, gender]) => ({ id, label: label + ' (multilingual)', lang: null, gender }));
export const ELEVEN_BASE = 'https://api.elevenlabs.io';
export function elevenProvider(deps) {
  let extra = [];
  return {
    id: 'elevenlabs', label: 'ElevenLabs (your API key)', online: true, ext: 'mp3', note: 'online, with your own ElevenLabs API key (stored only in TakeLoop\'s data folder)',
    async detect() { return deps.secret('elevenlabs') ? { ok: true, version: null, via: 'API key saved' } : { ok: false, why: 'No ElevenLabs API key saved (Settings → Voice).' }; },
    voices: () => [...ELEVEN_VOICES, ...extra],
    defaultVoice: () => ELEVEN_VOICES[0].id,
    validVoice: v => /^[A-Za-z0-9]{10,40}$/.test(String(v || '')),
    // the account's own voices: a network call, only when asked (Settings → Voice → Load my voices)
    async refreshVoices() {
      const key = deps.secret('elevenlabs'); if (!key) throw err('No ElevenLabs API key saved', 409);
      const r = await deps.fetch(ELEVEN_BASE + '/v1/voices', { headers: { 'xi-api-key': key, 'User-Agent': 'TakeLoop' }, signal: AbortSignal.timeout(20e3) });
      if (!r.ok) throw err(`ElevenLabs answered ${r.status}${r.status === 401 ? ' (the API key was refused)' : ''}`, 502);
      const j = await r.json();
      extra = (j.voices || []).filter(v => v && /^[A-Za-z0-9]{10,40}$/.test(v.voice_id)).map(v => ({ id: v.voice_id, label: String(v.name || v.voice_id).slice(0, 60), lang: null, gender: null }));
      return extra.length;
    },
    async speak({ text, voice, rate, out, signal = null }) {
      const key = deps.secret('elevenlabs'); if (!key) throw err('No ElevenLabs API key saved (Settings → Voice)', 409);
      if (!/^[A-Za-z0-9]{10,40}$/.test(voice)) throw err(`"${voice}" is not an ElevenLabs voice id`, 400);
      const speed = Math.max(0.7, Math.min(1.2, 1 + (rate.pct || 0) / 100));
      const r = await deps.fetch(`${ELEVEN_BASE}/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
        method: 'POST', headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg', 'User-Agent': 'TakeLoop' },
        body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2', voice_settings: { stability: 0.5, similarity_boost: 0.75, speed } }), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(180e3)]) : AbortSignal.timeout(180e3),
      });
      if (!r.ok) throw err(`ElevenLabs answered ${r.status}${r.status === 401 ? ' (the API key was refused)' : ''}`, 502);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 200) throw err('ElevenLabs sent no audio', 502);
      fs.writeFileSync(out, buf);
      return { file: out };
    },
  };
}

export function createProviders(deps) {
  return [edgeProvider(deps), piperProvider(deps), kokoroProvider(deps), elevenProvider(deps)];
}
