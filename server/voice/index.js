// Voice-over and captions (docs/PROJECT-CONTRACT.md "Voice-over and captions"): script → voice (a TTS provider,
// server/voice/providers.js) → word timings (faster-whisper through the dictation worker, server/dictate.js align) →
// the mispronunciation check (text.js) → captions the page draws (server/captions.js, engine-hooks/captions.js).
// Files of a film:
//   voice/<name>.mp3|wav       the voice-over (tl_voice speak)
//   voice/words.json           its word timings [{ w, start, end, p }] (tl_voice align)
//   voice/captions.json        caption lines as edited (Captions row / tl_voice captions)
//   .takeloop/voice.json       { current, takes: { <name>: { file, provider, voice, rate, lang, script, spoken, ... } } }
//   .takeloop/voice-check.json the last mispronunciation check (tl_check reports it)
//   .takeloop/sources.json     the voice-over listed as synthetic { provider, voice, rate, at } (CREDITS.md)
// Long steps run as a job per film (POST starts, GET ?wait= follows it, cancel between steps); one voice job at a time
// on this hub, and heavy steps (word timings, a local TTS model) on the dictation queue.
import fs from 'node:fs';
import path from 'node:path';
import { spawn as cpSpawn } from 'node:child_process';
import { createProviders } from './providers.js';
import { voiceSettings } from './settings.js';
import { applyPronounce, parseRate, pronunciationReport, langOfVoice } from './text.js';
import { filmMetaDir } from '../compat.js';
import { isInside } from '../util.js';
import { filmBrandName, findBrandDir, readBrandJson } from '../filmdata.js';
import { readCaptions, saveCaptions, resetCaptions, captionStyle, scriptLang, langCode, wordsFile, VOICE_DIR } from '../captions.js';

export const SECRETS_FILE = 'voice-secrets.json';
export const MAX_TEXT = 5000;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const err = (message, code = 400) => Object.assign(new Error(message), { code });
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch { return null; } };
const writeJsonAtomic = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tltmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2) + '\n'); fs.renameSync(t, f); };

// a Markdown script as the words it says: headings and comments go; emphasis, blockquote and inline code marks go while
// their words stay. Underscores inside a word (v2_final, my_var), "5 > 3" and the rest of the text stay as written.
export function mdToText(t) {
  return String(t)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^ {0,3}#{1,6}(?:[ \t].*)?$/gm, '')
    .replace(/^ {0,3}>[ \t]?/gm, '')
    .replace(/^[ \t]*[*+-][ \t]+/gm, '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/(\*\*|\*)(?=\S)([^*\n]*?\S)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}_])(__|_)(?=\S)([^_\n]*?\S)\1(?![\p{L}\p{N}_])/gu, '$2')
    .replace(/[ \t]+\n/g, '\n');
}

// a child process with a time limit and optional stdin text; never through a shell
// (signal: an AbortSignal that ends the process, a Stop / cancel of the voice job)
export function runCmd(cmd, args, { timeout = 60e3, cwd, env, input = null, signal = null } = {}) {
  return new Promise(resolve => {
    let out = '', errs = '', done = false, child;
    const finish = r => { if (done) return; done = true; clearTimeout(t); signal?.removeEventListener?.('abort', onAbort); resolve(r); };
    const onAbort = () => { try { child?.kill(); } catch { } finish({ code: -1, stdout: out, stderr: errs, error: 'cancelled' }); };
    if (signal?.aborted) return resolve({ code: -1, stdout: '', stderr: '', error: 'cancelled' });
    try { child = cpSpawn(cmd, args, { cwd, env, windowsHide: true, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] }); }
    catch (e) { return resolve({ code: -1, stdout: '', stderr: String(e.message || e), error: e.code || 'spawn' }); }
    const t = setTimeout(() => { try { child.kill(); } catch { } finish({ code: -1, stdout: out, stderr: errs, error: 'timeout' }); }, timeout);
    signal?.addEventListener?.('abort', onAbort, { once: true });
    child.stdout.on('data', b => { if (out.length < 2e6) out += b; });
    child.stderr.on('data', b => { if (errs.length < 2e6) errs += b; });
    child.on('error', e => finish({ code: -1, stdout: out, stderr: errs || String(e.message), error: e.code || 'spawn' }));
    child.on('close', code => finish({ code: code ?? -1, stdout: out, stderr: errs }));
    if (input != null) { child.stdin.on('error', () => { }); child.stdin.end(String(input), 'utf8'); }
  });
}

// ---------- the ElevenLabs key: <data>/voice-secrets.json, never in config.json, never in a route's answer
// (fileName: another secrets file in the data folder, e.g. the asset library's stock-site keys)
export function createSecrets(dataDir, fileName = SECRETS_FILE) {
  const file = path.join(dataDir || '.', fileName);
  const all = () => readJson(file) || {};
  return {
    get: id => { const v = all()[id]; return typeof v?.key === 'string' && v.key ? v.key : null; },
    has: id => !!all()[id]?.key,
    set(id, key) {
      const a = all();
      if (key == null || key === '') delete a[id];
      else { const k = String(key).trim(); if (!/^[\x21-\x7e]{16,200}$/.test(k)) throw err('That does not look like an API key (16-200 visible characters, no spaces).'); a[id] = { key: k, savedAt: new Date().toISOString() }; }
      // a temp file in the same folder, then renamed over the old one: a crash or a full disk never leaves half a file
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tltmp';
      try { fs.writeFileSync(tmp, JSON.stringify(a, null, 2), { mode: 0o600 }); fs.renameSync(tmp, file); }
      catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { } throw e; }
      return !!a[id];
    },
  };
}

// the film's voice-over record and its project.json
export const voiceMetaFile = filmDir => path.join(filmMetaDir(filmDir), 'voice.json');
export const checkFile = filmDir => path.join(filmMetaDir(filmDir), 'voice-check.json');
export const sourcesFile = filmDir => path.join(filmMetaDir(filmDir), 'sources.json');
const projectMeta = filmDir => readJson(path.join(filmMetaDir(filmDir), 'project.json')) || {};
export function readVoiceMeta(filmDir) { const v = readJson(voiceMetaFile(filmDir)); return v && typeof v === 'object' && v.takes ? v : { current: null, takes: {} }; }

// record the voice-over as a synthetic source (replaces an entry for the same file)
export function recordSource(filmDir, entry) {
  const f = sourcesFile(filmDir), cur = readJson(f);
  const list = (Array.isArray(cur) ? cur : Array.isArray(cur?.sources) ? cur.sources : []).filter(x => x?.file !== entry.file);
  list.push(entry);
  writeJsonAtomic(f, Array.isArray(cur) || !cur ? list : { ...cur, sources: list });
}

// voice/words.json was heard from this audio file (its path in the film and its file time)
function sameAudio(of, filmDir, rel) {
  if (!of || of.audio !== rel) return false;
  try { return Math.abs(Math.round(fs.statSync(path.join(filmDir, rel)).mtimeMs) - of.mtime) <= 1; } catch { return false; }
}

export function createVoice({
  settings = () => ({}), dataDir, dictate = null, brandsDir = () => null, run = runCmd, fetch: fetchFn = globalThis.fetch,
  env = process.env, platform = process.platform, exists = fs.existsSync, log = () => { }, providers: injected = null, now = () => new Date(),
  roots = () => [],
} = {}) {
  const secrets = createSecrets(dataDir);
  const heavy = fn => dictate?.exclusive ? dictate.exclusive(fn) : fn();
  const list = injected || createProviders({ run, fetch: fetchFn, env, platform, exists, dataDir, secret: id => secrets.get(id), heavy });
  const byId = id => list.find(p => p.id === id) || null;
  const cfg = () => voiceSettings(settings());
  let detected = null, detectedAt = 0, detecting = null;

  async function detectAll({ refresh = false } = {}) {
    if (!refresh && detected && Date.now() - detectedAt < 10 * 60e3) return detected;
    if (detecting) return detecting;
    detecting = (async () => {
      const out = {};
      for (const p of list) { try { out[p.id] = await p.detect(); } catch (e) { out[p.id] = { ok: false, why: String(e.message || e) }; } }
      detected = out; detectedAt = Date.now(); detecting = null; return out;
    })();
    return detecting;
  }
  // the provider a speak uses: the one asked for, else Settings, else edge-tts when available, else a local one
  async function pickProvider(asked) {
    const d = await detectAll(), s = cfg();
    if (asked) { const p = byId(asked); if (!p) throw err(`Unknown voice provider "${asked}" (known: ${list.map(x => x.id).join(', ')})`); if (!d[p.id]?.ok) throw err(`${p.label}: ${d[p.id]?.why || 'not available'}`, 503); return p; }
    if (s.provider !== 'auto' && d[s.provider]?.ok) return byId(s.provider);
    // ElevenLabs (the user's own paid key, the script sent online) only when asked for or chosen in Settings, never by itself
    const order = ['edge-tts', 'piper', 'kokoro'];
    for (const id of order) if (d[id]?.ok && byId(id)) return byId(id);
    throw err('No voice provider on this computer. Install one: pip install edge-tts (online, unofficial Microsoft service), or Piper / Kokoro (local)' + (d.elevenlabs?.ok ? '; or choose ElevenLabs (a key is saved) in Settings → Voice or with provider:"elevenlabs".' : '.'), 503);
  }
  async function status({ refresh = false } = {}) {
    const d = await detectAll({ refresh }), s = cfg();
    let def = null; try { def = (await pickProvider(null)).id; } catch { }
    return { settings: s, default: def, providers: list.map(p => ({ id: p.id, label: p.label, online: p.online, note: p.note, ok: !!d[p.id]?.ok, why: d[p.id]?.why || null, version: d[p.id]?.version || null, via: d[p.id]?.via ? String(d[p.id].via).replace(/^.*[\\/]/, '') : null })),
      keys: { elevenlabs: { set: secrets.has('elevenlabs') } }, wordTimings: dictate ? await dictate.status({ wait: 3000 }).then(x => ({ ok: x.local?.kind === 'faster-whisper', label: x.local?.label || null, why: x.local?.kind && x.local.kind !== 'faster-whisper' ? 'word timings need faster-whisper' : x.local?.why || null })).catch(() => ({ ok: false })) : { ok: false, why: 'no speech-to-text service' } };
  }
  async function voices({ provider = null, lang = null } = {}) {
    const p = provider ? byId(provider) : await pickProvider(null).catch(() => byId('edge-tts'));
    if (!p) throw err(`Unknown voice provider "${provider}"`);
    await detectAll();
    const l = langCode(lang);
    return { provider: p.id, label: p.label, online: p.online, note: p.note, lang: l, voices: p.voices(l), default: p.defaultVoice(l) };
  }

  // ---------- one film's brand (pronounce list, caption style)
  function brandOf(filmDir) {
    const meta = projectMeta(filmDir), name = filmBrandName(meta);
    const dir = name ? findBrandDir(filmDir, name, brandsDir(), env) : null;
    return { meta, brand: readBrandJson(dir), name };
  }
  // the script: text, or a .txt / .md file inside the film folder or the workspace (absolute, or relative to the film
  // folder). Its words may go to an online voice service, so a stray file elsewhere on the computer is refused.
  function scriptText(filmDir, { text, scriptFile }) {
    if (typeof text === 'string' && text.trim()) { if (text.length > MAX_TEXT) throw err(`The script is longer than ${MAX_TEXT} characters: split it into several takes (name).`); return { text: text.trim(), from: null }; }
    if (typeof scriptFile === 'string' && scriptFile.trim()) {
      const f = path.resolve(filmDir, scriptFile.trim());
      if (!/\.(txt|md)$/i.test(f)) throw err('scriptFile must be a .txt or .md file');
      if (fs.existsSync(f) && ![filmDir, ...(roots() || [])].filter(Boolean).some(r => isInside(f, r))) throw err('scriptFile must be inside the film folder or the TakeLoop workspace: pass the script as text instead');
      let t; try { t = fs.readFileSync(f, 'utf8').replace(/^﻿/, ''); } catch (e) { throw err(`Cannot read the script file ${f}: ${e.code || e.message}`, 404); }
      // a .txt file is said as written; a .md file loses its markup, never its words
      if (/\.md$/i.test(f)) t = mdToText(t);
      t = t.trim();
      if (!t) throw err('The script file is empty');
      if (t.length > MAX_TEXT) throw err(`The script is longer than ${MAX_TEXT} characters: split it into several takes.`);
      return { text: t, from: f };
    }
    throw err('Give text (the script) or scriptFile');
  }

  // ---------- speak: script → <film>/voice/<name>.<ext>
  async function speak(p, a = {}, step = () => { }, signal = null) {
    const filmDir = p.path, { meta, brand } = brandOf(filmDir), s = cfg();
    const { text, from } = scriptText(filmDir, a);
    const name = a.name == null || a.name === '' ? 'voiceover' : String(a.name).trim();
    if (!NAME_RE.test(name)) throw err('name: letters, digits, "-" and "_" (it becomes the file name)');
    const rate = parseRate(a.rate ?? 0, { allowAny: a.allowAnyRate === true });
    step('provider');
    const prov = await pickProvider(a.provider || null);
    const lang = langCode(a.lang) || langOfVoice(a.voice) || (s.language !== 'auto' ? s.language : null) || langCode(meta.lang) || scriptLang(text) || 'en';
    const voice = String(a.voice || s.voices[lang] || prov.defaultVoice(lang) || '').trim();
    if (!voice) throw err(`${prov.label} has no voice for "${lang}"`);
    if (prov.validVoice && !prov.validVoice(voice)) throw err(`"${voice}" is not a ${prov.label} voice. tl_voice({action:"voices", provider:"${prov.id}", lang:"${lang}"}) lists them.`);
    const { text: spoken, applied } = applyPronounce(text, brand?.pronounce);
    const dir = path.join(filmDir, VOICE_DIR), out = path.join(dir, `${name}.${prov.ext}`), tmp = path.join(dir, `.${name}.tltmp.${prov.ext}`);
    fs.mkdirSync(dir, { recursive: true });
    step('speaking', { provider: prov.id, voice });
    // a Stop / cancel while the provider spoke keeps the previous take, voice.json and sources.json as they were
    try { await prov.speak({ text: spoken, voice, rate, out: tmp, signal }); step('saving'); fs.renameSync(tmp, out); }
    finally { try { fs.rmSync(tmp, { force: true }); } catch { } }
    const at = now().toISOString(), rel = path.relative(filmDir, out).replace(/\\/g, '/');
    const vm = readVoiceMeta(filmDir);
    // one file per take: the take's previous file in the other format goes, only when this take made it (never a file of the user's)
    const prevFile = vm.takes[name]?.file;
    if (prevFile && prevFile !== rel && /^voice\/[A-Za-z0-9_-]+\.(mp3|wav)$/.test(prevFile)) { try { fs.rmSync(path.join(filmDir, prevFile), { force: true }); } catch { } }
    vm.takes[name] = { file: rel, provider: prov.id, voice, rate: rate.edge, lang, script: text, spoken, pronounced: applied, scriptFile: from, at, online: prov.online };
    vm.current = name;
    writeJsonAtomic(voiceMetaFile(filmDir), vm);
    recordSource(filmDir, { title: `Voice-over "${name}"`, file: rel, creator: `${prov.label}, voice ${voice}`, synthetic: true, provider: prov.id, voice, rate: rate.edge, at, ...(prov.online ? { note: prov.note } : {}) });
    // the word timings and edited captions still belong to the audio aligned last (check / align makes new ones)
    const stale = { words: fs.existsSync(wordsFile(filmDir)) && !sameAudio(vm.wordsOf, filmDir, rel), editedCaptions: fs.existsSync(path.join(filmDir, VOICE_DIR, 'captions.json')) };
    return { name, file: out, rel, provider: prov.id, providerLabel: prov.label, online: prov.online, note: prov.note, voice, lang, rate: rate.edge, rateClamped: rate.clamped, pronounced: applied, chars: spoken.length, stale };
  }

  // ---------- align: the voice-over → voice/words.json (word timings in film seconds)
  function takeOf(filmDir, audio) {
    const vm = readVoiceMeta(filmDir);
    if (audio) {
      const f = path.resolve(filmDir, String(audio));
      const rel = path.relative(filmDir, f).replace(/\\/g, '/');
      if (rel.startsWith('..') || path.isAbsolute(rel)) throw err('audio must be a file inside the film folder');
      if (!fs.existsSync(f)) throw err(`No audio file ${rel} in the film`, 404);
      if (!isInside(f, filmDir)) throw err('audio must be a file inside the film folder (a link out of it is not followed)');
      const [name, take] = Object.entries(vm.takes).find(([, t]) => t.file === rel) || [null, null];
      return { file: f, rel, name, take, vm };
    }
    const name = vm.current && vm.takes[vm.current] ? vm.current : Object.keys(vm.takes).pop();
    if (!name) throw err('No voice-over yet: tl_voice({action:"speak", text}) first, or give audio (a file in the film folder).', 404);
    const take = vm.takes[name], f = path.join(filmDir, take.file);
    if (!fs.existsSync(f)) throw err(`The voice-over file ${take.file} is missing: speak it again`, 404);
    return { file: f, rel: take.file, name, take, vm };
  }
  async function align(p, a = {}, step = () => { }, signal = null) {
    if (!dictate?.align) throw err('Word timings need the speech-to-text service', 503);
    const filmDir = p.path, { meta } = brandOf(filmDir), s = cfg(), t = takeOf(filmDir, a.audio);
    const lang = langCode(a.language) || t.take?.lang || (s.language !== 'auto' ? s.language : null) || langCode(meta.lang) || scriptLang(t.take?.script) || null;
    const model = a.model || (s.alignModel !== 'auto' ? s.alignModel : null);
    const offset = Number.isFinite(+a.offset) ? Math.max(0, +a.offset) : 0;
    step('word timings', { model: model || 'dictation model', lang: lang || 'detected' });
    const r = await dictate.align(t.file, { language: lang, model, signal });
    step('saving');   // cancelled while it listened: words.json stays as it was
    const words = r.words.map(w => ({ w: w.w, start: +(w.start + offset).toFixed(3), end: +(w.end + offset).toFixed(3), p: w.p }));
    writeJsonAtomic(wordsFile(filmDir), words);
    // which audio voice/words.json was heard from (one file per film: a check of another audio aligns again)
    // (lang: the language of these words, for the captions of an audio that is not a take)
    t.vm.wordsOf = { audio: t.rel, mtime: Math.round(fs.statSync(t.file).mtimeMs), offset, lang: langCode(r.language) || lang || null, at: now().toISOString() };
    if (t.name) t.vm.takes[t.name] = { ...t.take, aligned: now().toISOString(), alignLang: r.language || lang, alignModel: r.model, offset };
    writeJsonAtomic(voiceMetaFile(filmDir), t.vm);
    const cap = readCaptions(filmDir, { meta, metaDir: filmMetaDir(filmDir) });
    return { file: wordsFile(filmDir), words: words.length, language: r.language || lang, model: r.model, duration: r.duration, ms: r.ms, take: t.name, audio: t.rel, captions: cap.ok ? { lines: cap.lines.length, edited: cap.edited, source: cap.source } : null, heard: r.segments.map(x => x.text).join(' ').slice(0, 600) };
  }

  // ---------- check: the voice-over heard back against its script
  async function check(p, a = {}, step = () => { }, signal = null) {
    const filmDir = p.path, { brand } = brandOf(filmDir), t = takeOf(filmDir, a.audio);
    const script = typeof a.script === 'string' && a.script.trim() ? a.script.trim() : null;
    if (script && script.length > MAX_TEXT) throw err(`script: at most ${MAX_TEXT} characters`);
    if (!t.take?.spoken && !script) throw err('The check needs the script: this audio was not made with tl_voice speak, so give script (the text it should say).');
    const wf = wordsFile(filmDir), ast = fs.statSync(t.file);
    let aligned = null;
    // voice/words.json is reused only when it was heard from this very audio (its path and file time)
    if (a.realign === true || !fs.existsSync(wf) || !sameAudio(t.vm.wordsOf, filmDir, t.rel)) {
      // the language: asked for, else the take's own, else the given script's (Urdu is never left to detection)
      const language = langCode(a.language) || t.take?.lang || (script ? scriptLang(script) : null) || undefined;
      aligned = await align(p, { audio: t.rel, language, model: a.model, offset: t.take?.offset }, step, signal);
    }
    step('comparing');
    const words = (readJson(wf) || []).filter(w => w && typeof w.w === 'string');
    const offset = +t.take?.offset || 0;
    const report = pronunciationReport(script || t.take.spoken, words, { lowP: a.lowP != null && Number.isFinite(+a.lowP) ? +a.lowP : 0.4, pronounce: brand?.pronounce, applied: script ? null : t.take?.pronounced });
    const result = { version: 1, at: now().toISOString(), take: t.name, audio: t.rel, audioMtime: Math.round(ast.mtimeMs), lang: t.take?.alignLang || t.take?.lang || (script ? scriptLang(script) : null) || null, offset, ...report };
    writeJsonAtomic(checkFile(filmDir), result);
    return { ...result, aligned: aligned ? { words: aligned.words, model: aligned.model, language: aligned.language, captions: aligned.captions } : null };
  }

  // ---------- captions of a film (the Captions row, tl_voice captions)
  function captions(p) {
    const filmDir = p.path, { meta, brand } = brandOf(filmDir);
    const c = readCaptions(filmDir, { meta, metaDir: filmMetaDir(filmDir), brandStyle: brand?.captionStyle });
    return { ...c, words: undefined, style: c.ok ? captionStyle(brand?.captionStyle, c.lang) : null };
  }
  function setCaptions(p, body) {
    const filmDir = p.path, { meta, brand } = brandOf(filmDir), opts = { meta, metaDir: filmMetaDir(filmDir), brandStyle: brand?.captionStyle };
    if (body?.reset === true) resetCaptions(filmDir, opts);
    else saveCaptions(filmDir, body?.lines, { ...opts, lang: body?.lang });
    return captions(p);
  }

  // ---------- jobs: one per film, one voice job running at a time on this hub
  const jobs = new Map(); let chain = Promise.resolve(), running = 0;
  const ACTIONS = { speak, align, check };
  function start(p, action, args = {}) {
    if (!ACTIONS[action]) throw err('Unknown voice action ' + action);
    const cur = jobs.get(p.id);
    // a finished job its caller never received (the tool call timed out): the identical request gets it once, nothing runs again
    if (cur && ['done', 'failed'].includes(cur.state) && !cur.delivered && cur.action === action && JSON.stringify(cur.args) === JSON.stringify(args)) { cur.delivered = true; return view(cur); }
    // a job cancelled (Stop) but still ending is never joined and never blocks the next request: the new one replaces it
    if (cur && ['queued', 'running'].includes(cur.state) && !cur.cancelled) { if (cur.action === action && JSON.stringify(cur.args) === JSON.stringify(args)) return view(cur); throw err(`A voice job (${cur.action}) is still running for this film: wait for it or cancel it.`, 409); }
    const job = { id: Math.random().toString(36).slice(2, 10), project: p.id, action, args, state: 'queued', steps: [], startedAt: now().toISOString(), result: null, error: null, cancelled: false, ac: new AbortController() };
    jobs.set(p.id, job); running++;
    const step = (name, info = {}) => { if (job.cancelled) throw err('Cancelled', 499); job.step = name; job.steps.push({ name, ...info, at: now().toISOString() }); };
    chain = chain.then(async () => {
      if (job.cancelled) { job.state = 'cancelled'; job.endedAt = now().toISOString(); running--; return; }
      job.state = 'running';
      try { job.result = await ACTIONS[action](p, args, step, job.ac.signal); job.state = job.cancelled ? 'cancelled' : 'done'; }
      catch (e) { job.state = job.cancelled ? 'cancelled' : 'failed'; job.error = String(e.message || e); job.code = e.code || 500; }
      finally { job.endedAt = now().toISOString(); running--; }
    });
    return view(job);
  }
  const view = j => j && { id: j.id, project: j.project, action: j.action, state: j.state, step: j.step || null, steps: j.steps, startedAt: j.startedAt, endedAt: j.endedAt || null, result: j.result, error: j.error, code: j.code || null };
  async function wait(pid, sec = 0) {
    const end = Date.now() + Math.min(100, Math.max(0, sec)) * 1000;
    let j = jobs.get(pid);
    while (j && ['queued', 'running'].includes(j.state) && Date.now() < end) { await new Promise(r => setTimeout(r, 300)); j = jobs.get(pid); }
    if (j && !['queued', 'running'].includes(j.state)) j.delivered = true;
    return view(j) || { none: true, project: pid };
  }
  // a cancel also ends what the job is waiting on (the provider's process, the word timings in the dictation worker)
  function cancel(pid) { const j = jobs.get(pid); if (!j || !['queued', 'running'].includes(j.state) || j.cancelled) return { cancelled: false }; j.cancelled = true; try { j.ac.abort(); } catch { } if (j.state === 'queued') j.state = 'cancelled'; return { cancelled: true, state: j.state }; }

  function routes(route, readBody, ctx = {}) {
    const film = id => { const p = ctx.project(id); if (!p) throw err('Project not found', 404); if (p.group || !p.path) throw err('Voice-overs need a film folder', 400); return p; };
    route('GET', '/api/voice/status', (req, url) => status({ refresh: url.searchParams.get('refresh') === '1' }));
    route('GET', '/api/voice/voices', (req, url) => voices({ provider: url.searchParams.get('provider') || null, lang: url.searchParams.get('lang') || null }));
    route('POST', '/api/voice/voices/refresh', async req => { const b = await readBody(req); const p = byId(b?.provider || 'elevenlabs'); if (!p?.refreshVoices) throw err('This provider has a fixed voice list'); return { provider: p.id, count: await p.refreshVoices() }; });
    // the key goes in, never out: the answer only says whether one is saved
    route('POST', '/api/voice/key', async req => { const b = await readBody(req); if (b?.provider !== 'elevenlabs') throw err('Only ElevenLabs takes an API key'); if (b.key != null && typeof b.key !== 'string') throw err('key must be text (or null to remove it)'); const set = secrets.set('elevenlabs', b.key ?? null); detected = null; return { provider: 'elevenlabs', set }; });
    route('GET', '/api/project/:id/voice', (req, url, { id }) => { const p = film(id); return { ...readVoiceMeta(p.path), check: readJson(checkFile(p.path)), job: view(jobs.get(p.id)) || null }; });
    route('POST', '/api/project/:id/voice/(?<action>speak|align|check)', async (req, url, { id, action }) => start(film(id), action, await readBody(req)));
    route('GET', '/api/project/:id/voice/job', (req, url, { id }) => wait(film(id).id, +(url.searchParams.get('wait') || 0)));
    route('POST', '/api/project/:id/voice/cancel', (req, url, { id }) => cancel(film(id).id));
    route('GET', '/api/project/:id/captions', (req, url, { id }) => captions(film(id)));
    route('PUT', '/api/project/:id/captions', async (req, url, { id }) => { const p = film(id); const r = setCaptions(p, await readBody(req)); try { ctx.onCaptions?.(p.id); } catch { } return r; });
  }
  return { status, voices, detectAll, pickProvider, speak, align, check, captions, setCaptions, start, wait, cancel, routes, busy: () => running > 0, secrets, providers: list };
}
