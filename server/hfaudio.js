// The sound of a HyperFrames film: its <audio> clips (and any <video data-has-audio="true"> without `muted`), at any
// depth, sub-compositions included, mixed into audio/mix.wav (48 kHz stereo) with ffmpeg. The film's chunks are silent
// (render.js screenshots the page), so the queue builds this mix before it adds the sound (jobs.js withAudio), and
// templates/hyperframes-film/render.js builds it when it is run by hand. The live preview then plays the same file.
//
// Which elements and what their attributes mean follow the HyperFrames CLI's own mixer (hyperframes 0.9.72):
//   <audio src> (or a child <source src>)            a track; <video> only with data-has-audio="true" and no `muted`
//   data-start / data-end / data-duration            seconds, local to the composition that holds the element; a
//                                                    sub-composition host's data-start shifts everything inside it,
//                                                    and its data-duration (else its parent's window) cuts it off
//   data-media-start                                 offset into the source file (a trim)
//   data-volume                                      static gain, 1 = 0 dB, at most 3.98 (+12 dB)
//   data-fade-in / data-fade-out                     linear edge fades in seconds, shortened to fit the clip
//   data-playback-rate                               constant speed 0.1-10 (atempo)
//   loop                                             the source repeats
//   data-hidden (on it or a parent)                  left out
// Graph per track (the CLI's order): atrim → volume → afade → adelay (a mono source goes to both sides at full level,
// as the browser plays it, not at ffmpeg's -3 dB), then amix normalize=0 and the result padded and
// cut to exactly the film's length (the queue muxes with -shortest: a short mix would cut the film).
// Not handled (reported as warnings): timeline-driven volume (tl.to(el, {volume})), data-automation envelopes,
// data-start references to other clips, remote (http) sources.
//
// A mix.wav TakeLoop did not write here is never overwritten: a stamp (hfaudio.json in the film's .takeloop folder)
// records the file this module wrote and a key of everything it was made from (the track list and each source's
// size/mtime); the mix is rebuilt only when it is missing or ours and that key changed. A user's own mix, a mix the
// sound editor rewrote (sound.json) and any other audio/mix.* file are left alone.
//
// Only node builtins and compat.js (filmMetaDir) are imported: render.js loads this file by hand.
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { filmMetaDir } from './compat.js';

export const SAMPLE_RATE = 48000;
export const MIX_REL = 'audio/mix.wav';
const STAMP = 'hfaudio.json';
export const NO_SOUND = 'the composition has no sound clips';   // ensureMix's 'skipped' reason with onlyWithSound
const FORMAT = 1;   // bump when the graph changes: every stamped mix is rebuilt once
// the other mixes audioOf (live.js) would play: when one exists the film has its own sound, and a mix.wav made here
// would hide it (audioOf takes mix.wav first)
export const OTHER_MIXES = ['audio/mix.mp3', 'audio/final.wav', 'audio/master.wav', 'mix.wav', 'audio/mix.m4a'];
const MAX_DEPTH = 8;

// ---------- a small HTML reader (enough for composition markup; scripts, styles and comments are blanked first)
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'param']);
const ATTR_RE = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const decode = s => String(s).replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function attrsOf(body) {
  const out = {};
  for (const m of body.matchAll(ATTR_RE)) { const k = m[1].toLowerCase(); if (!(k in out)) out[k] = decode(m[2] ?? m[3] ?? m[4] ?? ''); }
  return out;
}
// → the document as a tree { tag, attrs, children, parent }; <template> keeps its content as children
export function parseHtml(html) {
  const blank = m => ' '.repeat(m.length);
  const s = String(html || '').replace(/<!--[\s\S]*?(?:-->|$)/g, blank)
    .replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>|$)/gi, (m, a, b, c) => a + blank(b) + c)
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>|$)/gi, (m, a, b, c) => a + blank(b) + c);
  const doc = { tag: '#document', attrs: {}, children: [], parent: null };
  let cur = doc;
  for (const m of s.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g)) {
    const tag = m[2].toLowerCase();
    if (m[1]) {   // a closing tag: close up to the nearest open element of that name (tolerant of missing ends)
      for (let n = cur; n && n !== doc; n = n.parent) if (n.tag === tag) { cur = n.parent; break; }
      continue;
    }
    const body = m[3] || '', node = { tag, attrs: attrsOf(body.replace(/\/\s*$/, '')), children: [], parent: cur };
    cur.children.push(node);
    if (!VOID.has(tag) && !/\/\s*$/.test(body)) cur = node;
  }
  return doc;
}
function* walkNodes(n) { for (const c of n.children) { yield c; yield* walkNodes(c); } }
const find = (n, pred) => { for (const c of walkNodes(n)) if (pred(c)) return c; return null; };
const isComp = n => n.attrs && 'data-composition-id' in n.attrs && String(n.attrs['data-composition-id']).trim() !== '';
const insideTemplate = n => { for (let p = n.parent; p; p = p.parent) if (p.tag === 'template') return true; return false; };

const num = v => { if (v == null || String(v).trim() === '') return null; const n = Number(String(v).trim()); return Number.isFinite(n) ? n : NaN; };
const r6 = x => Math.round(x * 1e6) / 1e6;

// ---------- the clip tree of a film (for the render queue: a note re-renders the whole clip it is on)
// The same tree as ui/review/scenes.js hfClipTree reads from the live DOM, read here from the markup, so the queue
// never depends on the review page having been opened (or on a scene lane posted before the timings changed):
// { name, start, dur, audio, children }, start relative to the parent. A clip is an element with a data-start (only
// numeric timings are kept, as in the UI: start 0 and dur NaN otherwise); a sub-composition host (data-composition-src) holds the clips of the file it
// mounts, and takes that composition's data-duration when it has none of its own. Never throws; null without a root.
const clipNum = v => v != null && /^\s*-?[\d.]+\s*$/.test(String(v)) ? +v : NaN;
export async function clipTree(filmDir, { page = 'index.html', readFile = f => fsp.readFile(f, 'utf8') } = {}) {
  try {
    const pageFile = path.resolve(filmDir, page), film = path.resolve(filmDir);
    const root = find(parseHtml(await readFile(pageFile)), n => isComp(n) && !insideTemplate(n));
    if (!root) return null;
    const resolve = (src, base) => {
      if (/^[a-z][\w+.-]*:/i.test(src)) return null;
      let clean = src.split(/[?#]/)[0]; try { clean = decodeURIComponent(clean); } catch { }
      const f = clean.startsWith('/') ? path.join(film, clean) : path.resolve(path.dirname(base), clean);
      return f === film || f.startsWith(film + path.sep) ? f : null;
    };
    let reads = 0;
    // the clips under `el`: the nearest descendants with a data-start; a composition element without one (a mounted
    // file's own root) is looked through
    const kidsOf = async (el, file, depth, seen) => {
      const out = [];
      for (const c of el.children) {
        if (c.tag === 'template') continue;
        if ('data-start' in c.attrs) { out.push(await node(c, file, depth + 1, seen)); continue; }
        out.push(...await kidsOf(c, file, depth, seen));
      }
      return out;
    };
    const node = async (el, file, depth, seen) => {
      const a = el.attrs;
      const n = { name: a.id || a['data-name'] || a['data-composition-id'] || '', start: clipNum(a['data-start']) || 0, dur: clipNum(a['data-duration']),
        audio: el.tag === 'audio' || a['data-track-kind'] === 'audio', children: [] };
      if (depth > 5) return n;
      const csrc = a['data-composition-src'];
      if (csrc && isComp(el)) {
        const f = resolve(csrc, file);
        if (f && !seen.has(f) && ++reads <= 64) {
          try {
            const sdoc = parseHtml(await readFile(f));
            const tpl = find(sdoc, x => x.tag === 'template') || sdoc;
            const inner = find(tpl, isComp);
            if (inner && !Number.isFinite(n.dur)) n.dur = clipNum(inner.attrs['data-duration']);
            n.children = await kidsOf(inner || tpl, f, depth, new Set([...seen, f]));
          } catch { }
        }
        return n;
      }
      n.children = await kidsOf(el, file, depth, seen);
      return n;
    };
    return await node(root, pageFile, 0, new Set([pageFile]));
  } catch { return null; }
}

// ---------- the tracks of a film
// → { duration, tracks: [{ id, kind, file, src, start, end, mediaStart, volume, fadeIn, fadeOut, rate, loop, from }],
//     sources: [html files read], warnings: [] }   (end may be null: "until the source ends", see resolveTracks)
export async function collectTracks(filmDir, { page = 'index.html', readFile = f => fsp.readFile(f, 'utf8') } = {}) {
  const warnings = [], tracks = [], sources = [];
  const pageFile = path.resolve(filmDir, page), baseDir = path.dirname(pageFile);
  const html = await readFile(pageFile); sources.push(pageFile);
  const doc = parseHtml(html);
  const root = find(doc, n => isComp(n) && !insideTemplate(n));
  if (!root) return { duration: null, tracks, sources, warnings: ['no root element with data-composition-id in ' + page] };
  const rootDur = num(root.attrs['data-duration']);
  const duration = rootDur > 0 ? rootDur : null;
  // a src as the browser resolves it from the root page (sub-compositions are mounted into it); '/x' is the film folder
  const resolveSrc = src => {
    if (/^[a-z][\w+.-]*:/i.test(src) && !/^file:/i.test(src)) return null;   // http(s):, data:, blob:
    let clean = src.replace(/^file:\/\/\/?/i, '').split(/[?#]/)[0];
    try { clean = decodeURIComponent(clean); } catch { warnings.push(`${src}: not a valid URL escape (a literal %?): read as written`); }
    return clean.startsWith('/') ? path.join(path.resolve(filmDir), clean) : path.resolve(baseDir, clean);
  };
  const mediaSrc = el => {
    const direct = el.attrs.src; if (direct) return direct;
    let remote = null;
    for (const s of el.children) if (s.tag === 'source' && s.attrs.src) { if (!/^https?:\/\//i.test(s.attrs.src)) return s.attrs.src; remote = remote || s.attrs.src; }
    return remote;
  };
  const label = el => el.attrs.id ? '#' + el.attrs.id : '<' + el.tag + ' src="' + (mediaSrc(el) || '') + '">';

  const media = (el, ctx) => {
    const kind = el.tag;
    if (kind === 'video') {
      if (el.attrs['data-has-audio'] !== 'true' || 'muted' in el.attrs) return;   // the CLI's rule: a muted video is picture only
    }
    const src = mediaSrc(el);
    if (!src) return;
    const file = resolveSrc(src);
    if (!file) { warnings.push(`${label(el)}: remote source ${src} is not mixed`); return; }
    const a = el.attrs;
    const ls = num(a['data-start']);
    if (Number.isNaN(ls)) { warnings.push(`${label(el)}: data-start="${a['data-start']}" is not a number (clip references are not supported): left out`); return; }
    const start = ctx.offset + (ls || 0);
    let end = null;
    const le = num(a['data-end']), ld = num(a['data-duration']);
    if (le != null && !Number.isNaN(le)) end = ctx.offset + le;
    else if (ld != null && !Number.isNaN(ld)) end = start + ld;
    if (ctx.end != null) end = end == null ? ctx.end : Math.min(end, ctx.end);
    if (end != null && end <= start) return;
    if (ctx.end != null && start >= ctx.end) return;
    const vol = num(a['data-volume']), ms = num(a['data-media-start']), fi = num(a['data-fade-in']), fo = num(a['data-fade-out']), pr = num(a['data-playback-rate']);
    if ('data-automation' in a) warnings.push(`${label(el)}: data-automation envelopes are not applied (static data-volume only)`);
    tracks.push({
      id: a.id || null, kind, src, file, start: r6(start), end: end == null ? null : r6(end),
      mediaStart: ms > 0 ? ms : 0,
      volume: vol == null || Number.isNaN(vol) ? 1 : Math.max(0, Math.min(3.98, vol)),
      fadeIn: fi > 0 ? fi : 0, fadeOut: fo > 0 ? fo : 0,
      rate: pr > 0 ? Math.max(0.1, Math.min(10, pr)) : 1,
      loop: 'loop' in a, from: path.relative(path.resolve(filmDir), ctx.file).split(path.sep).join('/'),
    });
  };

  const seen = new Set();
  const walk = async (node, ctx, depth) => {
    for (const el of node.children) {
      if ('data-hidden' in el.attrs) continue;
      if (el.tag === 'template') continue;   // inline templates are not rendered where they stand
      if (el.tag === 'audio' || el.tag === 'video') { media(el, ctx); }
      if (isComp(el)) {
        const ls = num(el.attrs['data-start']), ld = num(el.attrs['data-duration']);
        if (Number.isNaN(ls)) { warnings.push(`composition ${el.attrs['data-composition-id']}: data-start is not a number: its sound is left out`); continue; }
        const offset = ctx.offset + (ls || 0);
        let end = ld > 0 ? offset + ld : ctx.end;
        if (ctx.end != null && end != null) end = Math.min(end, ctx.end);
        const sub = { offset, end, file: ctx.file };
        const csrc = el.attrs['data-composition-src'];
        if (csrc) {
          if (depth >= MAX_DEPTH) { warnings.push(`composition ${csrc}: nested deeper than ${MAX_DEPTH}: left out`); continue; }
          const f = resolveSrc(csrc);
          if (!f) { warnings.push(`composition ${csrc}: remote compositions are not read`); continue; }
          if (seen.has(f + '@' + offset)) { warnings.push(`composition ${csrc}: mounted inside itself: left out`); continue; }
          let text; try { text = await readFile(f); } catch { warnings.push(`composition ${csrc}: file not found`); continue; }
          if (!sources.includes(f)) sources.push(f);
          seen.add(f + '@' + offset);
          const sdoc = parseHtml(text);
          const tpl = find(sdoc, n => n.tag === 'template') || sdoc;
          const inner = find(tpl, isComp);
          const innerDur = inner ? num(inner.attrs['data-duration']) : null;
          if (innerDur > 0 && end == null) sub.end = offset + innerDur;
          sub.file = f;
          await walk(inner || tpl, sub, depth + 1);
          seen.delete(f + '@' + offset);
          continue;
        }
        await walk(el, sub, depth);
        continue;
      }
      await walk(el, ctx, depth);
    }
  };
  if (root.tag === 'audio' || root.tag === 'video') media(root, { offset: 0, end: duration, file: pageFile });
  await walk(root, { offset: 0, end: duration, file: pageFile }, 0);
  return { duration, tracks, sources, warnings };
}

// ---------- ffmpeg
// { timeout } (ms): the child is killed and the call answers at once with code -1 (resolved from the timer itself: on
// Windows a grandchild can keep the pipes open, so 'close' may never come)
export function runProcess(cmd, args, { timeout = 0 } = {}) {
  return new Promise(resolve => {
    let stdout = '', stderr = '', done = false, timer = null;
    const finish = r => { if (done) return; done = true; if (timer) clearTimeout(timer); resolve(r); };
    let child; try { child = spawn(cmd, args, { windowsHide: true }); } catch (e) { return finish({ code: -1, stdout, stderr: e.message }); }
    if (timeout > 0) timer = setTimeout(() => { try { child.kill(); } catch { } finish({ code: -1, stdout, stderr: stderr + `\ntimed out after ${timeout} ms`, timedOut: true }); }, timeout);
    child.stdout.on('data', d => { stdout = (stdout + d).slice(-65536); });
    child.stderr.on('data', d => { stderr = (stderr + d).slice(-65536); });
    child.on('error', e => { stderr += e.message; });
    child.on('close', code => finish({ code, stdout, stderr }));
  });
}
// { hasAudio, duration } of a media file
export async function probeMedia(file, { ffprobe = 'ffprobe', run = runProcess } = {}) {
  const r = await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,channels', '-of', 'json', file]);
  if (r.code !== 0) return { ok: false, hasAudio: false, duration: null, error: (r.stderr || '').trim().slice(0, 200) };
  try {
    const j = JSON.parse(r.stdout);
    const d = parseFloat(j.format?.duration);
    const a = (j.streams || []).find(s => s.codec_type === 'audio');
    return { ok: true, hasAudio: !!a, channels: a ? +a.channels || null : null, duration: Number.isFinite(d) ? d : null };
  } catch { return { ok: false, hasAudio: false, duration: null, error: 'unreadable ffprobe output' }; }
}

// the tracks that will really sound: sources that exist and have an audio stream, open ends filled from the source
// length, fades shortened to fit. → { tracks, warnings }
export async function resolveTracks(found, { duration, ffprobe, run, stat = f => fsp.stat(f) } = {}) {
  const out = [], warnings = [];
  for (const t of found) {
    const name = t.id ? '#' + t.id : t.src;
    let st; try { st = await stat(t.file); } catch { warnings.push(`${name}: ${t.src} not found: left out`); continue; }
    const pr = await probeMedia(t.file, { ffprobe, run });
    if (!pr.ok) { warnings.push(`${name}: ${t.src} could not be read (${pr.error || 'ffprobe failed'}): left out`); continue; }
    if (!pr.hasAudio) { if (t.kind === 'audio') warnings.push(`${name}: ${t.src} has no audio stream`); continue; }
    let end = t.end;
    if (end == null) end = t.loop || pr.duration == null ? duration : t.start + Math.max(0, pr.duration - t.mediaStart) / t.rate;
    if (duration != null && end != null) end = Math.min(end, duration);
    if (end == null || !(end > t.start)) continue;
    const len = end - t.start;
    let { fadeIn, fadeOut } = t;
    if (fadeIn + fadeOut > len) { const k = len / (fadeIn + fadeOut); fadeIn *= k; fadeOut *= k; }
    out.push({ ...t, end: r6(end), fadeIn: r6(fadeIn), fadeOut: r6(fadeOut), channels: pr.channels, size: st.size, mtimeMs: Math.round(st.mtimeMs || 0) });
  }
  return { tracks: out, warnings };
}

const f6 = x => String(r6(x));
// atempo takes 0.5-100 per stage: chain stages for slower rates
function tempo(rate) {
  if (Math.abs(rate - 1) < 1e-9) return '';
  const st = []; let r = rate;
  while (r < 0.5) { st.push('atempo=0.5'); r /= 0.5; }
  st.push('atempo=' + f6(r));
  return st.join(',') + ',';
}
// the ffmpeg arguments that mix `tracks` into `out` (exactly `duration` seconds, SAMPLE_RATE stereo, 16-bit WAV; -f wav:
// `out` may be a temp name with another extension)
export function mixArgs(tracks, duration, out) {
  const total = Math.round(duration * SAMPLE_RATE);
  if (!tracks.length) return ['-y', '-v', 'error', '-f', 'lavfi', '-i', `anullsrc=r=${SAMPLE_RATE}:cl=stereo`, '-t', f6(duration), '-ar', String(SAMPLE_RATE), '-ac', '2', '-c:a', 'pcm_s16le', '-f', 'wav', out];
  const inputs = [], parts = [];
  tracks.forEach((t, i) => {
    if (t.loop) inputs.push('-stream_loop', '-1');
    inputs.push('-i', t.file);
    const len = t.end - t.start, srcLen = len * t.rate;
    const fades = [];
    if (t.fadeIn > 0) fades.push(`afade=t=in:st=0:d=${f6(t.fadeIn)}`);
    if (t.fadeOut > 0) fades.push(`afade=t=out:st=${f6(Math.max(0, len - t.fadeOut))}:d=${f6(t.fadeOut)}`);
    parts.push(`[${i}:a]asetpts=PTS-STARTPTS,atrim=start=${f6(t.mediaStart)}:end=${f6(t.mediaStart + srcLen)},asetpts=PTS-STARTPTS,${tempo(t.rate)}`
      + `${t.channels === 1 ? 'pan=stereo|c0=c0|c1=c0,' : ''}aresample=${SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=end_sample=${Math.round(len * SAMPLE_RATE)},`
      + `volume=${f6(t.volume)}${fades.length ? ',' + fades.join(',') : ''},adelay=delays=${Math.round(t.start * SAMPLE_RATE)}S:all=1,`
      + `apad,atrim=end_sample=${total}[a${i}]`);
  });
  const ins = tracks.map((_, i) => `[a${i}]`).join('');
  parts.push(tracks.length > 1
    ? `${ins}amix=inputs=${tracks.length}:duration=longest:dropout_transition=0:normalize=0,atrim=end_sample=${total}[out]`
    : `${ins}anull[out]`);
  return ['-y', '-v', 'error', ...inputs, '-filter_complex', parts.join(';'), '-map', '[out]', '-ar', String(SAMPLE_RATE), '-ac', '2', '-c:a', 'pcm_s16le', '-f', 'wav', out];
}

// what the mix is made from: changes whenever a track, a source file or the length changes
export function mixKey(tracks, duration) {
  const spec = { FORMAT, SAMPLE_RATE, duration, tracks: tracks.map(t => [t.file.toLowerCase(), t.start, t.end, t.mediaStart, t.volume, t.fadeIn, t.fadeOut, t.rate, t.loop, t.size, t.mtimeMs]) };
  return crypto.createHash('sha1').update(JSON.stringify(spec)).digest('hex');
}

const readStamp = async filmDir => { try { return JSON.parse(await fsp.readFile(path.join(filmMetaDir(filmDir), STAMP), 'utf8')); } catch { return null; } };
const exists = async f => { try { await fsp.access(f); return true; } catch { return false; } };

// Makes sure the film's audio/mix.wav is the mix of its composition.
// → { action: 'built' | 'fresh' | 'kept' | 'failed' | 'skipped', file, reason, tracks, warnings }
//   built   the mix was (re)written          fresh   ours and up to date
//   kept    a mix TakeLoop did not make here (the user's, or the sound editor's): left alone
//   skipped not a HyperFrames page / no length known      failed  ffmpeg failed (the old file, if any, is untouched)
// Never throws. `run(cmd, args)` → { code, stdout, stderr } (the queue passes its logged spawn, so a cancel kills ffmpeg).
// onlyWithSound: a composition without any sounding clip gets no file (skipped) instead of a silent one (the live preview
// asks this way). beforeReplace(file): called just before the new mix takes the place of audio/mix.wav (the queue tells
// the live watcher it is not a code change). The temp file is audio/mix.wav.<pid>-<n>.vhtmp: the live watcher ignores
// *.vhtmp, so only the final rename is seen. Calls for one film run one after another (the live preview and the queue
// both build in the hub's process).
const lanes = new Map();
let tmpSeq = 0;
export function ensureMix(filmDir, opts = {}) {
  const key = path.resolve(filmDir).toLowerCase();
  const job = (lanes.get(key) || Promise.resolve()).then(() => ensureMix0(filmDir, opts));
  const tail = job.catch(() => { }); lanes.set(key, tail);
  tail.then(() => { if (lanes.get(key) === tail) lanes.delete(key); });
  return job;
}
async function ensureMix0(filmDir, { page = 'index.html', ffmpeg = process.env.FFMPEG || 'ffmpeg', ffprobe = process.env.FFPROBE || 'ffprobe', run = runProcess, force = false, duration: durOverride = null, onlyWithSound = false, beforeReplace = null } = {}) {
  const file = path.join(filmDir, MIX_REL);
  try {
    if (!force) {
      for (const rel of OTHER_MIXES) if (await exists(path.join(filmDir, rel))) return { action: 'kept', file: path.join(filmDir, rel), reason: `the film has its own ${rel}`, tracks: [], warnings: [] };
    }
    const found = await collectTracks(filmDir, { page });
    let duration = durOverride > 0 ? +durOverride : found.duration, res, durFrom = durOverride > 0 ? 'given' : 'composition';
    // no length asked for (the live preview): keep the length of the mix built last (the queue passes the rendered
    // picture's length, which may differ from data-duration by a frame, or stands in for a missing one), so a live
    // check after a render does not rebuild the same sound to another length and back
    if (!(durOverride > 0)) {
      const stamp = await readStamp(filmDir);
      if (stamp?.durationFrom === 'given' && stamp.duration > 0 && (!(found.duration > 0) || Math.abs(stamp.duration - found.duration) < 0.1)) { duration = +stamp.duration; durFrom = 'given'; }
    }
    if (!(duration > 0)) {
      // no length known (a root without data-duration: the runtime takes it from the timeline, the live preview asks
      // without one): the mix lasts until the last clip with a finite end (looped clips without an end are left out)
      res = found.tracks.length ? await resolveTracks(found.tracks, { duration: null, ffprobe, run }) : { tracks: [], warnings: [] };
      const ends = res.tracks.map(t => t.end).filter(e => Number.isFinite(e) && e > 0);
      if (!ends.length) return { action: 'skipped', file, reason: found.warnings[0] || (found.tracks.length ? 'the root composition has no data-duration and no sound clip has an end' : 'the root composition has no data-duration'), tracks: [], warnings: [...found.warnings, ...res.warnings] };
      duration = Math.max(...ends); durFrom = 'clips';
      res = { tracks: res.tracks.filter(t => Number.isFinite(t.end)), warnings: res.warnings };
    } else res = await resolveTracks(found.tracks, { duration, ffprobe, run });
    const warnings = [...found.warnings, ...res.warnings], tracks = res.tracks;
    const key = mixKey(tracks, duration);
    let st = null; try { st = await fsp.stat(file); } catch { }
    if (!st && onlyWithSound && !tracks.length) return { action: 'skipped', file, reason: NO_SOUND, tracks, warnings };
    if (st && !force) {
      const stamp = await readStamp(filmDir);
      const ours = stamp && stamp.size === st.size && Math.abs((stamp.mtimeMs || 0) - st.mtimeMs) < 2;
      if (!ours) return { action: 'kept', file, reason: 'audio/mix.wav was not made from the composition (your own mix, or one edited in TakeLoop): left as it is', tracks, warnings };
      if (stamp.key === key) return { action: 'fresh', file, reason: null, tracks, warnings };
    }
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}-${++tmpSeq}.vhtmp`;
    const r = await run(ffmpeg, mixArgs(tracks, duration, tmp));
    if (r.code !== 0 || !(await exists(tmp))) { await fsp.rm(tmp, { force: true }).catch(() => { }); return { action: 'failed', file, reason: 'ffmpeg could not mix the sound: ' + String(r.stderr || '').trim().slice(-400), tracks, warnings }; }
    try { await beforeReplace?.(file); } catch { }
    try { await fsp.rename(tmp, file); }
    catch (e) { await fsp.rm(tmp, { force: true }).catch(() => { }); return { action: 'failed', file, reason: 'could not replace audio/mix.wav (is it open in a player?): ' + e.message, tracks, warnings }; }
    const nst = await fsp.stat(file);
    const meta = filmMetaDir(filmDir);
    await fsp.mkdir(meta, { recursive: true });
    await fsp.writeFile(path.join(meta, STAMP), JSON.stringify({ format: FORMAT, file: MIX_REL, key, size: nst.size, mtimeMs: nst.mtimeMs, duration, durationFrom: durFrom, builtAt: new Date().toISOString(),
      tracks: tracks.map(t => ({ id: t.id, kind: t.kind, src: t.src, from: t.from, start: t.start, end: t.end, mediaStart: t.mediaStart, volume: t.volume, fadeIn: t.fadeIn, fadeOut: t.fadeOut, rate: t.rate, loop: t.loop })), warnings }, null, 2));
    return { action: 'built', file, reason: null, tracks, warnings };
  } catch (e) {
    return { action: 'failed', file, reason: String(e?.message || e), tracks: [], warnings: [] };
  }
}

// one line for a log: what ensureMix did
export function describeMix(r) {
  const n = r.tracks?.length || 0;
  const head = { built: `audio/mix.wav built from the composition (${n} track${n === 1 ? '' : 's'}${n ? '' : ': silence'})`, fresh: `audio/mix.wav is up to date (${n} track${n === 1 ? '' : 's'})`, kept: 'sound: ' + r.reason, skipped: 'no mix built: ' + r.reason, failed: 'building audio/mix.wav failed: ' + r.reason }[r.action] || r.action;
  return [head, ...(r.warnings || []).map(w => '  warning: ' + w)].join('\n');
}

// a HyperFrames film whose mix the queue builds (jobs.js)
export function isHfProject(p) { return !!(p && !p.studio && p.filmType === 'hyperframes'); }
