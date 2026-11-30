// Export pack (tl_export, "Export…" on Film details): one finished film → a folder ready to post, never a render.
//   <outputs>/<YYYY-MM-DD>/<film title>/   (a folder that exists already: "<title>_2", nothing is overwritten)
//     <title>_<preset>.mp4   one per platform preset (export-presets.json): H.264 High + AAC 48 kHz, +faststart
//     cover.jpg              frame t (HyperFrames: the live page shot by hfshot; else ffmpeg from the video)
//     captions[.<lang>].srt  one per words*.json language the film has (transcript.js parsing)
//     caption.md             a template the agent fills in (summary, hashtags, alt text) with the narration text
//     CREDITS.md             from the film's sources.json (title, creator, url, licence), else a stub
//     export.json            the manifest: which video each preset came from, fit, warnings
// Formats (.takeloop/project.json "formats", G1): a preset uses the film's render of the format with its aspect
// (<base>_<formatId>_vN.mp4, versions.json "format"; the first format is the default: plain names, no "format"); otherwise the default version is scaled and letterboxed (warned).
// One export at a time on the hub, at low priority, and never an ffmpeg step while a render runs: renders wait for
// the current step (jobs.js hold) and the export waits between steps while a render is queued or running.
// Dependencies are injectable (configureExport) so the tests never start ffmpeg or a browser.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { filmMetaDir, FILM_DIRS } from './compat.js';
import { parse as parseTranscript } from './transcript.js';
import { readCaptions, captionCuesOf, VOICE_DIR } from './captions.js';
import { parseFormats, formatOfName, storedFormat } from './formats.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PRESETS_FILE = path.join(HERE, 'export-presets.json');
const ZONES_FILE = path.join(HERE, '..', 'ui', 'safezones', 'zones.json');
const STEP_MS = 15 * 60e3;

// ---------- dependencies
let deps = null;
function defaults() {
  return {
    async tools() { const { TOOLS } = await import('./util.js'); return { ffmpeg: TOOLS.ffmpeg, ffprobe: TOOLS.ffprobe }; },
    async outputsDir() { const { outputsDir } = await import('./ciktilar-dir.js'); return outputsDir(); },
    // a film in an agent session's videos/ folder (server/session-dir.js) exports next to it: <videos>/_exports
    async sessionExports(p) { const [{ config }, { sessionRootOf }] = await Promise.all([import('./config.js'), import('./session-dir.js')]); const r = sessionRootOf(p.path, config().roots); return r ? path.join(r, '_exports') : null; },
    async metaDir(p) { const { vhDir } = await import('./notes.js'); return vhDir(p); },
    // what keeps an ffmpeg step from starting: a render running, or one queued that can start (a custom command
    // waiting for the user's approval does not count: it may wait for hours)
    async rendering() {
      const jobs = await import('./jobs.js');
      const all = jobs.list();
      const j = all.find(x => x.state === 'running') || all.find(x => x.state === 'queued' && !x.needsApproval);
      if (j) return `a render is ${j.state} (${j.projectName || j.project})`;
      const { guardState } = await import('./guard.js');
      const g = guardState();
      if (g && g.running && (g.renders || []).length) return 'a render is running (render protection)';
      return null;
    },
    async hold(fn) { const jobs = await import('./jobs.js'); jobs.setHold?.(fn); },
    // format (G1): the format of the video the cover stands for (null = the default format)
    async shootHf(p, t, file, format = null) { const hfshot = await import('./hfshot.js'); const [buf] = await hfshot.shoot(p, [{ t, file }], { quality: 92, format }); return !!buf; },
    run: runLow,
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    now: () => new Date(),
  };
}
const D = () => deps || (deps = defaults());
export function configureExport(over) { deps = over ? { ...defaults(), ...over } : null; }

// a child process at below-normal priority (the user keeps working; a render, when one starts, comes first)
export function runLow(cmd, args, { timeoutMs = STEP_MS } = {}) {
  return new Promise(resolve => {
    let child, out = '', err = '', done = false;
    try { child = spawn(cmd, args, { windowsHide: true }); } catch (e) { resolve({ code: -1, stdout: '', stderr: e.message }); return; }
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { }
    const to = setTimeout(() => { try { child.kill(); } catch { } err += '\n(timed out)'; }, timeoutMs);
    child.stdout.on('data', d => { out = (out + d).slice(-1 << 20); });
    child.stderr.on('data', d => { err = (err + d).slice(-65536); });
    const fin = code => { if (done) return; done = true; clearTimeout(to); resolve({ code, stdout: out, stderr: err }); };
    child.on('close', fin); child.on('error', e => { err += e.message; fin(-1); });
  });
}

// ---------- presets
export function loadPresets(file = PRESETS_FILE, zonesFile = ZONES_FILE) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  let zones = []; try { zones = JSON.parse(fs.readFileSync(zonesFile, 'utf8')).platforms || []; } catch { }
  return (j.presets || []).map(p => {
    const z = p.zone ? zones.find(x => x.id === p.zone) : null;
    return { ...p, maxSec: p.maxSec ?? z?.maxSec ?? null, maxNote: p.maxNote ?? z?.maxNote ?? null };
  });
}
export const DEFAULT_PRESETS = ['ig-reels', 'yt-16x9', 'master'];
// the presets one click exports: DEFAULT_PRESETS plus, for a film with formats, the first preset of each format's
// aspect (a square format adds ig-feed-1x1, a 4:5 one ig-feed-4x5), so every format render reaches the pack
export function defaultPresetsFor(formats = [], all = loadPresets()) {
  const out = [...DEFAULT_PRESETS];
  for (const f of formats) {
    const hit = all.filter(x => !x.master && sameAspect(x.w, x.h, f.w, f.h));
    if (hit.length && !hit.some(x => out.includes(x.id))) out.push(hit[0].id);
  }
  return out;
}

// ---------- small pure helpers
// a title as a folder / file name: no characters Windows refuses, and never a reserved device name (CON, NUL, COM1 …)
export const clean = t => {
  const s = String(t || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 100) || 'film';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(s) ? s + '_' : s;
};
export const dayOf = d => { const z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };   // local date, as ciktilar.js
const sameAspect = (w1, h1, w2, h2) => w1 > 0 && h1 > 0 && w2 > 0 && h2 > 0 && Math.abs(w1 / h1 - w2 / h2) < 0.01;
const even = n => Math.max(2, Math.round(n / 2) * 2);
const vOfName = n => { const m = /_v(\d+)\.[^.]+$/i.exec(n || ''); return m ? +m[1] : null; };

// formats from project.json: server/formats.js parseFormats (one rule for ids, sizes and which one is the default)
export const formatsOf = parseFormats;

// the video a preset is made from.
//  versions: versions.json entries [{v, file, kind, format?}]; outputs: the scan's videos [{rel, name, path, role, mtime}]
//  version: a version number (the user's choice) or null = the newest
// → { rel, v, format, warn? } or null
export function chooseSource({ preset, versions = [], outputs = [], formats = [], version = null, exists = () => true, latest = null }) {
  const films = outputs.filter(o => ['final', 'web'].includes(o.role));
  // the scan's format (versions.json or the name; its null = the default format, final), else the name (server/formats.js)
  const fmtOf = o => formats.length ? storedFormat(formats, o.format !== undefined ? o.format : formatOfName(formats, o.name)) : null;
  const vFmt = v => formats.length ? storedFormat(formats, v.format) : (v.format || null);
  const pick = (fmt) => {
    // versions.json first (format recorded), then the file names (<base>_<fmt>_vN.mp4)
    const vs = versions.filter(v => v && v.file && v.kind !== 'preview' && vFmt(v) === fmt && (version == null || +v.v === +version) && exists(v.file))
      .sort((a, b) => (+b.v || 0) - (+a.v || 0));
    if (vs.length) return { rel: vs[0].file, v: +vs[0].v || null, format: fmt };
    const os0 = films.filter(o => fmtOf(o) === fmt && (version == null || vOfName(o.name) === +version))
      .sort((a, b) => (vOfName(b.name) || 0) - (vOfName(a.name) || 0) || (b.mtime || 0) - (a.mtime || 0));
    if (os0.length) return { rel: os0[0].rel, v: vOfName(os0[0].name), format: fmt };
    if (fmt == null && version == null && latest && films.some(o => o.rel === latest)) return { rel: latest, v: vOfName(latest), format: null };
    return null;
  };
  if (!preset.master && formats.length) {
    const f = formats.find(x => sameAspect(x.w, x.h, preset.w, preset.h));
    // the first format is the default one (server/formats.js): its renders keep the plain names and carry no format
    if (f && f.id === formats[0].id) return pick(null);
    if (f) {
      const hit = pick(f.id);
      if (hit) return hit;
      const base = pick(null);
      return base && { ...base, warn: `no render of the ${f.label || f.id} format (${f.w}x${f.h})${version != null ? ` v${version}` : ''} yet: made from the default version instead` };
    }
  }
  return pick(null);
}

// a chosen version number the film's default format lacks. With formats, versions are numbered per format, so a number
// another format has (square v5) is not one of the default format's (wide v1-v3): say which numbers it has.
export function noVersionMessage({ version, versions = [], outputs = [], formats = [] }) {
  if (formats.length < 2) return `This film has no version v${version}.`;
  const nums = new Set();
  for (const v of versions) if (v && v.kind !== 'preview' && !storedFormat(formats, v.format) && +v.v) nums.add(+v.v);
  for (const o of outputs) if (['final', 'web'].includes(o.role) && !storedFormat(formats, o.format !== undefined ? o.format : formatOfName(formats, o.name)) && vOfName(o.name)) nums.add(vOfName(o.name));
  const list = [...nums].sort((a, b) => a - b), d = formats[0];
  const has = list.length ? `v${list.join(', v')}` : 'no versions yet';
  return `No default-format (${d.label || d.id}) version v${version}: versions are numbered per format, and this film's default format has ${has}.`;
}

// how a source of size sw x sh becomes the preset's frame
export function fitOf(preset, src) {
  if (preset.master) return { w: even(src.w), h: even(src.h), fit: 'exact' };
  if (src.w === preset.w && src.h === preset.h) return { w: preset.w, h: preset.h, fit: 'exact' };
  return { w: preset.w, h: preset.h, fit: sameAspect(src.w, src.h, preset.w, preset.h) ? 'scale' : 'letterbox' };
}

// can the master be a stream copy (no quality loss)? H.264 High yuv420p + AAC 48 kHz or no sound
export const videoCopyable = src => src.vcodec === 'h264' && /^high$/i.test(src.profile || '') && src.pix === 'yuv420p';
export const copyable = src => videoCopyable(src) && (!src.acodec || (src.acodec === 'aac' && +src.ar === 48000));

export function encodeArgs(preset, src, inFile, outFile) {
  const head = ['-y', '-v', 'error', '-i', inFile, '-map', '0:v:0', '-map', '0:a:0?'];
  if (preset.master && copyable(src)) return [...head, '-c', 'copy', '-movflags', '+faststart', outFile];
  // the master's picture is copied as it is; only a sound that is not AAC 48 kHz is re-encoded
  if (preset.master && videoCopyable(src)) return [...head, '-c:v', 'copy', '-c:a', 'aac', '-b:a', `${+preset.audioKbps || 320}k`, '-ar', '48000', '-ac', '2', '-movflags', '+faststart', outFile];
  const { w, h } = fitOf(preset, src);
  const vf = [`scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos`, `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black`, 'setsar=1'];
  if (preset.fpsMax && src.fps > preset.fpsMax + 0.01) vf.push(`fps=${preset.fpsMax}`);
  const kb = +preset.videoKbps || 12000;
  return [...head, '-vf', vf.join(','), '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '18',
    '-maxrate', `${kb}k`, '-bufsize', `${kb * 2}k`, '-c:a', 'aac', '-b:a', `${+preset.audioKbps || 192}k`, '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart', outFile];
}

// ffprobe -show_streams -show_format JSON → the facts the export needs
export function probeFacts(j) {
  const v = (j.streams || []).find(s => s.codec_type === 'video') || {}, a = (j.streams || []).find(s => s.codec_type === 'audio') || null;
  const rate = r => { const [n, d] = String(r || '0/1').split('/').map(Number); return d ? n / d : n || 0; };
  return { w: +v.width || 0, h: +v.height || 0, fps: rate(v.avg_frame_rate) || rate(v.r_frame_rate), dur: +(j.format?.duration || v.duration || 0),
    vcodec: v.codec_name || null, profile: v.profile || null, pix: v.pix_fmt || null, acodec: a?.codec_name || null, ar: a ? +a.sample_rate || null : null };
}

// is the moov atom before mdat (a "+faststart" file plays while it downloads)?
export function moovFirst(file) {
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const size = fs.fstatSync(fd).size, b = Buffer.alloc(16);
    for (let pos = 0, n = 0; pos + 8 <= size && n < 64; n++) {
      fs.readSync(fd, b, 0, 16, pos);
      let len = b.readUInt32BE(0); const type = b.toString('latin1', 4, 8);
      if (type === 'moov') return true;
      if (type === 'mdat') return false;
      if (len === 1) len = Number(b.readBigUInt64BE(8)); else if (len === 0) return null;
      if (len < 8) return null;
      pos += len;
    }
    return null;
  } finally { fs.closeSync(fd); }
}

// ---------- captions
const TS = s => { const ms = Math.max(0, Math.round(s * 1000)), z = (n, l = 2) => String(n).padStart(l, '0'); return `${z(Math.floor(ms / 3600000))}:${z(Math.floor(ms / 60000) % 60)}:${z(Math.floor(ms / 1000) % 60)},${z(ms % 1000, 3)}`; };
// words → caption cues: at most 7 words / 42 characters, a new cue after a pause over 0.5 s or a sentence end
export function captionCues(items, kind = 'words', offset = 0) {
  const cues = [];
  if (kind !== 'words') { for (const [s, e, t] of items) cues.push([s + offset, e + offset, String(t).trim()]); }
  else {
    let cur = null;
    for (const [s, e, w0] of items) {
      const w = String(w0).trim(); if (!w) continue;
      if (cur && (s - cur[1] > 0.5 || cur.n >= 7 || (cur[2] + ' ' + w).length > 42)) { cues.push(cur); cur = null; }
      if (!cur) { cur = [s, e, w]; cur.n = 1; } else { cur[1] = e; cur[2] += (/^['’,.!?;:)]/.test(w) ? '' : ' ') + w; cur.n++; }
      if (/[.!?…]["”’)]*$/.test(w)) { cues.push(cur); cur = null; }
    }
    if (cur) cues.push(cur);
    for (const c of cues) { c[0] += offset; c[1] += offset; delete c.n; }
  }
  cues.sort((a, b) => a[0] - b[0]);
  for (let i = 0; i < cues.length - 1; i++) if (cues[i][1] > cues[i + 1][0]) cues[i][1] = cues[i + 1][0];
  return cues.filter(c => c[2] && c[1] > c[0]);
}
export const srtText = cues => cues.map((c, i) => `${i + 1}\n${TS(c[0])} --> ${TS(c[1])}\n${c[2]}\n`).join('\n');

const SKIP = new Set(['node_modules', 'render', 'snaps', 'out', ...FILM_DIRS, '.git', 'chunks', 'qa', 'lookdev', 'previews', 'profiles', 'tmp', '.hyperframes']);
// words.json / words_<lang>.json files up to 3 folders deep, the shallowest one per language (async, never blocks the hub)
export async function wordFiles(dir, defaultLang = null) {
  const found = new Map();
  // project.json "lang" names a plain words.json's language and so a file name (captions.<lang>.srt): a language tag only
  const dl = typeof defaultLang === 'string' && /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i.test(defaultLang) ? defaultLang.toLowerCase() : '';
  async function walk(d, depth) {
    let es = []; try { es = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.isDirectory()) { if (depth < 3 && !SKIP.has(e.name) && !e.name.startsWith('chunks')) await walk(path.join(d, e.name), depth + 1); continue; }
      const m = /^words(?:_([a-z]{2,3}))?\.json$/i.exec(e.name); if (!m || /^raw$/i.test(m[1] || '')) continue;
      const lang = m[1] ? m[1].toLowerCase() : dl;
      const old = found.get(lang); if (!old || old.depth > depth) found.set(lang, { lang, file: path.join(d, e.name), depth });
    }
  }
  await walk(dir, 0);
  return [...found.values()].sort((a, b) => a.lang.localeCompare(b.lang));
}

// the caption style of the film's brand kit (line length for captions grouped from words), null without one
async function brandCaptionStyle(p, meta) {
  try {
    let ws = null; try { const { baseDir } = await import('./config.js'); ws = path.join(baseDir(), 'brands'); } catch { }
    const name = typeof meta?.brand === 'string' ? meta.brand.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(name)) return null;
    const dirs = [ws, process.env.TAKELOOP_BRANDS_DIR, ...[1, 2, 3].map(n => path.resolve(p.path, ...Array(n).fill('..'), 'brands'))].filter(Boolean);
    for (const d of dirs) { let b = null; try { b = JSON.parse(fs.readFileSync(path.join(d, name, 'brand.json'), 'utf8').replace(/^﻿/, '')); } catch { } if (b) return b.captionStyle || null; }
  } catch { }
  return null;
}

// ---------- text files
export function creditsMd(title, sources) {
  const list = Array.isArray(sources) ? sources : Array.isArray(sources?.sources) ? sources.sources : null;
  if (!list || !list.length) return `# Credits: ${title}\n\nNo sources.json in the film folder, so nothing is listed here. If the film uses music, footage, pictures, fonts or a voice\nthat someone else made, add each one with its title, creator, link and licence before posting.\n`;
  const lines = [`# Credits: ${title}`, ''];
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    // text from online sources (sound titles, creators) is data: one line, Markdown link syntax escaped
    const md = v => v == null ? null : String(v).replace(/[\r\n\u0000-\u001f]+/g, ' ').replace(/([\\[\]()*_`<>])/g, '\\$1').slice(0, 300);
    // a link is written only when it is a plain http(s) URL with no Markdown characters in it (else it is left out)
    const okLink = v => (/^https?:\/\/[^\s()<>[\]`*\\]+$/.test(String(v || '')) ? String(v) : null);
    const t = md(s.title || s.name || s.file || 'Untitled'), by = md(s.creator || s.author || s.artist || null), url = okLink(s.url || s.link), lic = md(s.licence || s.license || null), licUrl = okLink(s.licenceUrl || s.licenseUrl);
    lines.push(`- ${url ? `[${t}](${url})` : t}${by ? ` by ${by}` : ''}${lic ? ` (${lic}${licUrl ? `: ${licUrl}` : ''})` : ''}${s.synthetic ? ' (synthetic voice)' : ''}`);
    if (s.attribution && (s.kind === 'sound' || s.kind === 'asset')) lines.push(`  Credit: ${md(s.attribution)}`);
  }
  return lines.join('\n') + '\n';
}
export function captionMd(title, { narration = null, presets = [], dur = null } = {}) {
  return [`# ${title}`, '',
    '<!-- TEMPLATE: the agent fills in every TODO below from the film\'s script, then removes these comments. -->', '',
    '## Post text', '', 'TODO: one or two sentences that make someone stop and watch (in the language of the film).', '',
    '## Hashtags', '', 'TODO: 3 to 8 relevant hashtags.', '',
    '## Alt text', '', 'TODO: what the video shows, for people who cannot see it (one or two plain sentences).', '',
    '## Platforms', '', ...presets.map(p => `- ${p.label}: ${p.file}${p.warnings?.length ? ` (${p.warnings.join('; ')})` : ''}`), '',
    ...(narration ? ['## Narration', '', narration, ''] : []),
    ...(dur ? [`Length: ${Math.round(dur * 10) / 10} s`, ''] : []),
  ].join('\n');
}

// a new folder parent/name, or name_2, name_3 … (never an existing one)
export function claimFolder(parent, name) {
  fs.mkdirSync(parent, { recursive: true });
  for (let i = 1; i < 1000; i++) {
    const d = path.join(parent, i === 1 ? name : `${name}_${i}`);
    try { fs.mkdirSync(d); return d; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw new Error('No free export folder name in ' + parent);
}

// ---------- the run
let chain = Promise.resolve(), stepActive = null;
const running = new Map(), last = new Map(), subs = new Set();
export const busy = () => running.size > 0;
export const onExport = fn => { subs.add(fn); return () => subs.delete(fn); };
const emit = st => { for (const f of subs) { try { f(st); } catch { } } };
export const status = id => running.get(id) || last.get(id) || null;
export const settled = () => chain;   // tests
let holdSet = false;

// what makes two requests the same: the arguments and the film's newest video (a new render since = a new export)
const filmStamp = p => { let m = 0; try { m = fs.statSync(path.join(filmMetaDir(p.path), 'versions.json')).mtimeMs; } catch { } return [p.latest || null, m]; };
// reqKey: the request alone (a running export is joined by the same request even if a render finished meanwhile)
const reqKey = (want, o) => JSON.stringify([[...want].sort(), o.version ?? null, o.cover?.t ?? null]);
const argKey = (want, o, p) => JSON.stringify([[...want].sort(), o.version ?? null, o.cover?.t ?? null, ...filmStamp(p)]);
const filmFormats = p => { try { return formatsOf(JSON.parse(fs.readFileSync(path.join(filmMetaDir(p.path), 'project.json'), 'utf8').replace(/^﻿/, ''))); } catch { return []; } };
// the presets one click exports for this film (the Export dialog's ticked boxes, tl_export without presets)
export const defaultPresetsOf = p => defaultPresetsFor(filmFormats(p));
// start an export (or join the running one of this film when it was asked for the same; a different request while
// one runs is refused, never answered with the other pack). A finished export nobody received yet (the caller's tool
// call ended first) answers an identical request once within 10 minutes, so a retry never makes a second folder.
export function startExport(p, opts = {}) {
  const all = loadPresets(), want = [...new Set(opts.presets?.length ? opts.presets : defaultPresetsFor(filmFormats(p), all))];
  const cur = running.get(p.id);
  if (cur) {
    if (cur.reqKey !== reqKey(want, opts)) throw Object.assign(new Error(`An export of this film is already running (${cur.presets.join(', ')}${cur.version != null ? ' v' + cur.version : ''}); wait for it, then export again.`), { code: 409 });
    return cur;
  }
  const prev = last.get(p.id), key = argKey(want, opts, p);
  if (prev && !prev.delivered && prev.argKey === key && +D().now() - Date.parse(prev.finishedAt || 0) < 10 * 60e3) return prev;
  const bad = want.filter(id => !all.some(x => x.id === id));
  if (bad.length) throw Object.assign(new Error(`Unknown preset${bad.length > 1 ? 's' : ''}: ${bad.join(', ')} (known: ${all.map(x => x.id).join(', ')})`), { code: 400 });
  const st = { id: 'x' + Date.now().toString(36), project: p.id, title: p.title || p.name, state: 'queued', step: 'waiting for its turn', argKey: key, reqKey: reqKey(want, opts),
    presets: want, version: opts.version ?? null, startedAt: D().now().toISOString(), finishedAt: null, dir: null, files: [], warnings: [], error: null, delivered: false };
  running.set(p.id, st); emit(st);
  const job = chain.then(() => runExport(p, st, all.filter(x => want.includes(x.id)), opts))
    .then(() => { st.state = 'done'; }, e => { st.state = 'failed'; st.error = String(e?.message || e); })
    .finally(() => { stepActive = null; st.step = null; st.finishedAt = D().now().toISOString(); running.delete(p.id); last.set(p.id, st); emit(st); });
  chain = job.catch(() => { });
  return st;
}
export function markDelivered(st) { if (st && st.state !== 'running' && st.state !== 'queued') st.delivered = true; return st; }

async function step(st, what, fn) {
  if (!holdSet) { holdSet = true; await D().hold(() => stepActive); }
  for (;;) {
    const r = await D().rendering();
    if (!r) break;
    if (st.waiting !== r) { st.waiting = r; st.step = `waiting: ${r}`; emit(st); }
    await D().sleep(2000);
  }
  st.waiting = null; st.step = what; emit(st);
  stepActive = `an export pack is being written (${st.title}: ${what})`;
  try { return await fn(); } finally { stepActive = null; }
}

async function probe(ffprobe, file) {
  const r = await D().run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { timeoutMs: 60e3 });
  if (r.code !== 0) throw new Error(`ffprobe could not read ${path.basename(file)}: ${r.stderr.slice(0, 200)}`);
  return probeFacts(JSON.parse(r.stdout || '{}'));
}

async function runExport(p, st, presets, opts) {
  st.state = 'running'; emit(st);
  const { ffmpeg, ffprobe } = await D().tools();
  const metaDir = await D().metaDir(p);
  const readJ = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch { return null; } };
  const meta = readJ(path.join(filmMetaDir(p.path), 'project.json')) || {};
  const versions = readJ(path.join(metaDir, 'versions.json')) || [];
  const formats = formatsOf(meta);
  const abs = rel => path.isAbsolute(rel) ? rel : (p.outputs || []).find(o => o.rel === rel)?.path || path.join(p.path, rel);
  const exists = rel => fs.existsSync(abs(rel));
  const plan = [];
  for (const pr of presets) {
    const src = chooseSource({ preset: pr, versions, outputs: p.outputs || [], formats, version: opts.version ?? null, exists, latest: p.latest });
    if (!src) throw Object.assign(new Error(opts.version != null ? noVersionMessage({ version: opts.version, versions, outputs: p.outputs || [], formats }) : 'This film has no rendered video yet: render it first (tl_render), then export.'), { code: 409 });
    plan.push({ preset: pr, src });
  }
  const facts = new Map();
  // ffprobe is a child process too: it waits for a render like every other step
  await step(st, 'reading the videos', async () => { for (const { src } of plan) if (!facts.has(src.rel)) facts.set(src.rel, await probe(ffprobe, abs(src.rel))); });

  const title = clean(p.title || p.name);
  const dir = claimFolder(path.join((D().sessionExports && await D().sessionExports(p)) || await D().outputsDir(), dayOf(D().now())), title);
  st.dir = dir; emit(st);
  const manifest = { version: 1, app: 'takeloop', project: p.id, title: p.title || p.name, film: p.path, createdAt: st.startedAt, formats, presets: [], cover: null, captions: [], caption: 'caption.md', credits: null, warnings: st.warnings };
  const warn = s => { st.warnings.push(s); };

  for (const { preset, src } of plan) {
    const f = facts.get(src.rel), fit = fitOf(preset, f), file = `${title}_${preset.id}.mp4`, out = path.join(dir, file), w = [];
    if (src.warn) w.push(src.warn);
    if (fit.fit === 'letterbox') w.push(`the film is ${f.w}x${f.h}, so it is letterboxed into ${fit.w}x${fit.h} (black bars, nothing cropped); a render in a format of that shape (project.json "formats") would fill the frame`);
    if (preset.maxSec && f.dur > preset.maxSec + 0.05) w.push(`TOO LONG for ${preset.label}: ${Math.round(f.dur)} s, the limit is about ${preset.maxSec} s${preset.maxNote ? ` (${preset.maxNote})` : ''}; exported whole, trim it before posting`);
    if (!f.acodec) w.push('the source video has no sound');
    const args = encodeArgs(preset, f, abs(src.rel), out);
    const r = await step(st, `${preset.label} (${file})`, () => D().run(ffmpeg, args));
    if (r.code !== 0 || !fs.existsSync(out)) throw new Error(`ffmpeg failed for ${preset.id}: ${(r.stderr || '').slice(-300)}`);
    if (moovFirst(out) === false) w.push('the MP4 is not faststart (moov after mdat): it plays only once fully downloaded');
    for (const x of w) warn(`${preset.id}: ${x}`);
    st.files.push(file);
    manifest.presets.push({ id: preset.id, label: preset.label, file, from: src.rel, v: src.v, format: src.format, fit: fit.fit, w: fit.w, h: fit.h,
      fps: preset.fpsMax && f.fps > preset.fpsMax + 0.01 ? preset.fpsMax : Math.round(f.fps * 100) / 100, copy: preset.master && videoCopyable(f) ? (copyable(f) ? 'all' : 'video') : null, dur: f.dur, warnings: w });
  }

  // cover
  const main = plan.find(x => !x.src.format) || plan[0], mf = facts.get(main.src.rel);
  const dur = mf.dur || 0, wantT = opts.cover?.t != null && isFinite(+opts.cover.t) ? +opts.cover.t : dur / 3;
  const t = Math.max(0, Math.min(wantT, Math.max(0, dur - 0.1)));
  const coverFile = path.join(dir, 'cover.jpg');
  let coverFrom = null;
  if (p.filmType === 'hyperframes') {
    try { if (await step(st, 'cover (live page)', () => D().shootHf(p, t, coverFile, main.src.format || null)) && fs.existsSync(coverFile)) coverFrom = 'live page (hfshot)'; }
    catch (e) { warn(`cover: the live page could not be shot (${e.message}); taken from the video instead`); }
  }
  if (!coverFrom) {
    const r = await step(st, 'cover', () => D().run(ffmpeg, ['-y', '-v', 'error', '-ss', t.toFixed(3), '-i', abs(main.src.rel), '-frames:v', '1', '-q:v', '2', coverFile]));
    if (r.code === 0 && fs.existsSync(coverFile)) coverFrom = main.src.rel; else warn('cover: ffmpeg could not cut the frame: ' + (r.stderr || '').slice(-200));
  }
  if (coverFrom) { st.files.push('cover.jpg'); manifest.cover = { file: 'cover.jpg', t: Math.round(t * 1000) / 1000, from: coverFrom }; }

  // captions
  st.step = 'captions'; emit(st);
  const offset = +meta.transcript?.offset || 0;
  // the film's captions (server/captions.js: voice/captions.json as edited on the Captions row, else lines grouped from
  // voice/words.json): the same lines the page draws; they replace the word file of their folder and language
  let cap = null;
  try { const mdir = filmMetaDir(p.path); cap = readCaptions(p.path, { meta, metaDir: mdir, brandStyle: await brandCaptionStyle(p, meta) }); } catch { cap = null; }
  if (cap?.ok && !String(cap.source || '').startsWith(VOICE_DIR + '/')) cap = null;   // a film's own root word file: the word-file path below (its offset, its names)
  if (cap?.ok) {
    const name = cap.lang ? `captions.${cap.lang}.srt` : 'captions.srt', cues = captionCuesOf(cap.lines);
    if (cues.length) {
      await fsp.writeFile(path.join(dir, name), srtText(cues), 'utf8');
      st.files.push(name);
      manifest.captions.push({ lang: cap.lang || null, file: name, from: cap.source, cues: cues.length, ...(cap.edited ? { edited: true } : {}) });
      manifest.narration = cues.map(c => c[2]).join(' ');
    }
  }
  const voiceDir = path.resolve(p.path, VOICE_DIR);
  for (const wf of await wordFiles(p.path, meta.lang || null)) {
    if (cap?.ok && (path.dirname(path.resolve(wf.file)) === voiceDir || (wf.lang || null) === (cap.lang || null) || (!wf.lang && path.resolve(wf.file) === path.resolve(cap.file || '')))) continue;
    try {
      const { items, kind } = parseTranscript(wf.file);
      const cues = captionCues(items, kind, offset);
      if (!cues.length) continue;
      const name = wf.lang ? `captions.${wf.lang}.srt` : 'captions.srt';
      if (path.dirname(path.resolve(dir, name)) !== path.resolve(dir)) throw new Error(`the caption file name ${name} leaves the export folder`);
      await fsp.writeFile(path.join(dir, name), srtText(cues), 'utf8');
      st.files.push(name);
      manifest.captions.push({ lang: wf.lang || null, file: name, from: path.relative(p.path, wf.file).replace(/\\/g, '/'), cues: cues.length });
      if (!manifest.narration) manifest.narration = cues.map(c => c[2]).join(' ');
    } catch (e) { warn(`captions: ${path.basename(wf.file)} could not be read (${e.message})`); }
  }
  // caption.md, CREDITS.md, export.json
  const narration = manifest.narration || null; delete manifest.narration;
  await fsp.writeFile(path.join(dir, 'caption.md'), captionMd(p.title || p.name, { narration, presets: manifest.presets, dur }), 'utf8');
  st.files.push('caption.md');
  const srcFile = ['sources.json', 'assets/sources.json'].map(f => path.join(p.path, f)).find(f => fs.existsSync(f));
  let sources = srcFile ? readJ(srcFile) : null;
  if (srcFile && !sources) warn('credits: sources.json is not valid JSON, CREDITS.md is a stub');
  // a synthetic voice-over (tl_voice speak) is recorded in the film's .takeloop/sources.json: listed too
  const own = readJ(path.join(filmMetaDir(p.path), 'sources.json')), ownList = Array.isArray(own) ? own : Array.isArray(own?.sources) ? own.sources : [];
  if (ownList.length) { const base = Array.isArray(sources) ? sources : Array.isArray(sources?.sources) ? sources.sources : []; sources = [...base, ...ownList.filter(x => !base.some(b => b?.file && b.file === x?.file))]; }
  await fsp.writeFile(path.join(dir, 'CREDITS.md'), creditsMd(p.title || p.name, sources), 'utf8');
  st.files.push('CREDITS.md');
  manifest.credits = { file: 'CREDITS.md', from: srcFile && sources ? path.relative(p.path, srcFile).replace(/\\/g, '/') : ownList.length ? path.relative(p.path, path.join(filmMetaDir(p.path), 'sources.json')).replace(/\\/g, '/') : null };
  manifest.files = [...st.files, 'export.json'];
  await fsp.writeFile(path.join(dir, 'export.json'), JSON.stringify(manifest, null, 1), 'utf8');
  st.files.push('export.json');
  st.manifest = manifest;
}

// the reply the agent reads (tl_export)
export function exportText(st) {
  if (!st) return 'No export of this film yet.';
  if (st.state === 'failed') return `The export of "${st.title}" failed: ${st.error}${st.dir ? `\nPartial folder: ${st.dir}` : ''}`;
  if (st.state !== 'done') return null;
  const m = st.manifest || {};
  return [
    `Export pack of "${st.title}" written to: ${st.dir}`,
    ...(m.presets || []).map(x => `- ${x.file}: ${x.w}x${x.h} ${x.fps} fps, from ${x.from}${x.format ? ` (format ${x.format})` : ''}, ${x.copy === 'all' ? 'stream copy' : x.copy === 'video' ? 'picture copied, sound re-encoded to AAC 48 kHz' : x.fit}`),
    m.cover ? `- cover.jpg at ${x2(m.cover.t)} s (from ${m.cover.from})` : '- no cover',
    m.captions?.length ? `- ${m.captions.map(c => `${c.file} (${c.cues} cues from ${c.from})`).join(', ')}` : '- no captions (the film has no words*.json)',
    `- CREDITS.md ${m.credits?.from ? `from ${m.credits.from}` : '(a stub: the film has no sources.json)'} · export.json (manifest)`,
    st.warnings.length ? 'Warnings:\n' + st.warnings.map(w => '  ! ' + w).join('\n') : '',
    `NEXT: fill in ${path.join(st.dir, 'caption.md')}: replace every TODO (post text, hashtags, alt text) from the film's script, in the film's language, and remove the template comment. Then tell the user where the folder is, in one sentence, and mention any warning.`,
  ].filter(Boolean).join('\n');
}
const x2 = n => Math.round(n * 100) / 100;
