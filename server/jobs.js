// Render queue: one render at a time on this computer (also waits while a render started elsewhere is running).
// Partial renders re-render only the chunks a note touches, concatenate the film again, put the previous
// final's audio back on, and register the result as a new version with the seconds that changed.
// Job groups (a batch, server/batch.js): jobs with the same `group` run strictly one after another, whatever
// maxParallelRenders says, the Renders page shows them together, and cancelGroup stops all of them at once.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkOutput } from './ciktilar.js';
import { pickFolder as pickFolderWin } from './pickfolder.js';
import { config, baseDir } from './config.js';
import { project, rescanProject } from './scan.js';
import { guardState, guardTrack, guardUntrack } from './guard.js';
import { ramHogsNow, ramNote } from './ramhogs.js';
import { vhDir, list as listNotes, update as updateNote } from './notes.js';
import { settleReply } from './style-memory.js';
import { DATA_DIR, HUB_DIR, readJson, writeJson, run, TOOLS, now, pLimit, refersToHub, isInside } from './util.js';
import { audioOf, quietFile } from './live.js';
import { ensureMix as ensureHfMix, describeMix, isHfProject, clipTree as hfClipTree, MIX_REL, OTHER_MIXES } from './hfaudio.js';
import { HF_ENV, HF_CHUNK_FRAMES } from './hyperframes.js';
import { hfScenes, tidy } from '../ui/review/scenes.js';
import { ENCODERS, LABELS, PROBE_ORDER, encoderEnv } from './encoders.js';
import { killTree, shellCommand, renderSpawnOptions, findBrowser } from './platform.js';
import { applyLegacyEnv, withLegacyEnv, legacyEnvName } from './compat.js';
import { parseFormats, pickFormat, storedFormat, sameFormat, isDefaultFormat, chunkDirName, formatSuffix, formatEnv, stripFormat, formatOfName } from './formats.js';

const FILE = path.join(DATA_DIR, 'jobs.json');
let jobs = readJson(FILE, []);
const listeners = new Set();
const procs = new Map();
const stopping = new Map(); // Unix tree termination can outlive the root process during its grace period.
const executing = new Set(); // Includes preparation, validation and muxing, even after cancellation was requested.
export const onJob = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = (type, job) => { if (type === 'progress' || type === 'running') job.progressAt = Date.now(); save(); for (const fn of listeners) try { fn({ type, job: pub(job) }); } catch { } };
const save = () => writeJson(FILE, jobs.slice(-200));
const pub = j => j && ({ ...j });
export const list = () => { const q = jobs.filter(j => j.state === 'queued'); return jobs.slice().reverse().map(j => ({ ...j, position: j.state === 'queued' ? q.indexOf(j) + 1 : null })); };
export const get = id => jobs.find(j => j.id === id) || null;
export const busy = () => jobs.some(j => j.state === 'running' || j.state === 'queued');
let hold = null;   // () => reason | null: other hub work a render must not run beside (export.js sets it)
export const setHold = fn => { hold = typeof fn === 'function' ? fn : null; };

// ---------- render recipe of a project
// A 3D studio scene (a studio folder with make.mjs: scenes/<name>) renders through the studio's make.mjs into out/<name>; its chunks,
// manifest, logs and new versions live there. Everything else renders in its own folder.
const rdir = p => p.studio ? p.outDir : p.path;
// formats (G1, server/formats.js): the default format renders into render/chunks, every other one into render/chunks_<id>
const formatsOf = p => p.studio ? [] : parseFormats(readJson(path.join(vhDir(p), 'project.json'), {}));
function chunkDir(p, fmt = null) { return path.join(rdir(p), 'render', p.studio ? 'chunks' : chunkDirName(formatsOf(p), fmt)); }
// a file's name in the project's outputs/versions (studio outputs are listed as out\<file>)
const relOf = (p, file) => p.studio && isInside(file, p.outDir) ? path.join('out', path.relative(p.outDir, file)) : path.relative(p.path, file);
function chunkFiles(p, fmt = null) { try { return fs.readdirSync(chunkDir(p, fmt)).filter(f => /^c_\d{3,}\.mp4$/.test(f)).sort(); } catch { return []; } }
async function framesOf(file, job) {
  const args = ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file];
  const r = job ? await spawnLogged(job, TOOLS.ffprobe, args) : await run(TOOLS.ffprobe, args);
  return parseInt(r.stdout, 10) || 0;   // ffprobe prints "120," here
}
// A HyperFrames film without its own render script (made with the HyperFrames CLI, or copied without render.js) renders
// with TakeLoop's template script, run by its full path in the film's folder: it takes the film from its working folder
// and finds TakeLoop through TAKELOOP_DIR, which the queue sets. Same chunk layout as a copy of it (60 frames, ONLY=).
const HF_TEMPLATE_SCRIPT = () => path.join(HUB_DIR, 'templates', 'hyperframes-film', 'render.js');
const scriptFile = (p, script) => path.resolve(p.path, script);

// DUR is not stored anywhere in older projects: work it out from the chunks on disk
// fmt: a format id (G1); the default format when not given. An unknown id throws (400). A film with formats gets the
// format's FORMAT / VW / VH / CHUNKS in its env (formats.js formatEnv).
export async function recipe(p, fmt = null) {
  const meta = readJson(path.join(vhDir(p), 'project.json'), {});
  const formats = p.studio ? [] : parseFormats(meta), format = p.studio ? null : pickFormat(formats, fmt);
  // a 2D studio scene (film2d, Canvas2D) waits on the GPU, not on its work: 3 Chrome copies render it 19 % faster than 2
  // (measured on a 7-minute 2D film: 30.5 -> 36.3 fps; 4 copies 37.7). 3D scenes stay at 2.
  const is2d = () => { try { return /film2d/.test(fs.readFileSync(path.join(p.path, 'scene.js'), 'utf8')); } catch { return false; } };
  const r = { workers: p.studio ? (is2d() ? 3 : 2) : 1, env: {}, ...(meta.render || {}) };
  r.script = r.script || p.render?.script || 'render.js';
  r.fps = r.fps || p.render?.fps || 60;
  r.chunkFrames = r.chunkFrames || p.render?.chunkFrames || null;
  if (!p.studio && isHfProject(p) && !meta.render?.script && !fs.existsSync(scriptFile(p, r.script))) {
    r.script = HF_TEMPLATE_SCRIPT(); r.hfTemplate = true; r.supportsOnly = true;
    r.fps = p.hyperframes?.fps || p.render?.fps || 30; r.chunkFrames = HF_CHUNK_FRAMES;
    if (meta.live?.page && !r.env.PAGE) r.env = { ...r.env, PAGE: meta.live.page };   // the template renders the page the live preview plays
  }
  r.chunkSec = r.chunkFrames ? r.chunkFrames / r.fps : null;
  if (format) { r.format = format; r.formats = formats; r.env = { ...r.env, ...formatEnv(formats, format) }; }
  if (p.studio) r.script = null;
  const man = readJson(path.join(rdir(p), 'render', 'manifest.json'));
  if (p.studio && man) { r.fps = man.fps; r.chunkFrames = man.chunkFrames; r.chunkSec = man.chunkSec || man.chunkFrames / man.fps; r.studio = true; }
  if (!r.env.DUR && man?.dur) r.env.DUR = String(man.dur);
  if (!r.env.DUR && p.hyperframes?.duration > 0) r.env.DUR = String(p.hyperframes.duration);   // a HyperFrames root's data-duration (scan.js)
  if (!r.env.DUR && r.chunkFrames) {
    const files = chunkFiles(p, format?.id);
    const last = files[files.length - 1];
    if (last) {
      const n = +last.match(/\d+/)[0] + 1, lastFrames = await framesOf(path.join(chunkDir(p, format?.id), last));
      r.env.DUR = String(+(((n - 1) * r.chunkFrames + lastFrames) / r.fps).toFixed(3)); r.durInferred = true;
    }
  }
  r.chunks = r.chunkFrames && r.env.DUR ? Math.ceil(Math.round(+r.env.DUR * r.fps) / r.chunkFrames) : null;
  return r;
}

// a HyperFrames film's clips, read now from the composition markup (hfaudio.js clipTree) and turned into spans by the
// same rule as the review page's scene lane (ui/review/scenes.js hfScenes). Never the scene lane the review page
// posted: a film whose page was never opened has none, and one whose clip timings changed since would be stale.
async function hfClipSpans(p, dur) {
  try {
    const tree = await hfClipTree(p.path, { page: readJson(path.join(vhDir(p), 'project.json'), {})?.live?.page || 'index.html' });
    const D = +dur || +p.hyperframes?.duration || (Number.isFinite(tree?.dur) ? tree.dur : 0);
    return tidy(hfScenes(tree, D), D).filter(x => x.t1 > x.t0);
  } catch { return []; }
}

const merge = rs => { const s = rs.slice().sort((a, b) => a[0] - b[0]), o = []; for (const [a, b] of s) { const l = o[o.length - 1]; if (l && a <= l[1] + 1e-6) l[1] = Math.max(l[1], b); else o.push([a, b]); } return o; };

// ---------- create
// format: a format id (G1, default format when absent); formats: "all" queues one job per format of the film, which the
// queue runs one after another (never two jobs of one film at once). A partial "all" render re-renders the same chunks in
// every format; a format with no complete chunk set yet renders in full.
export async function create(body) {
  const p = project(body.project); if (!p) throw Object.assign(new Error('Project not found: ' + body.project), { code: 404 });
  const formats = formatsOf(p);
  if (body.formats === 'all' || body.format === 'all') {
    if (formats.length < 2) return createOne(p, { ...body, formats: undefined, format: undefined });
    if (body.mode === 'command') throw Object.assign(new Error('mode "command" renders one output: give one format, not formats:"all".'), { code: 400 });
    const busyF = formats.filter(f => activeJob(p, formats, f.id));
    if (busyF.length) throw Object.assign(new Error(`This film already has a render queued or running (${busyF.map(f => f.id).join(', ')}).`), { code: 409 });
    const plan = [];
    for (const f of formats) {
      let mode = body.mode || 'partial';
      const rc = await recipe(p, f.id);
      // every format's render script is checked before any job is queued (no half-queued "all")
      const bad = await formatScriptProblem(p, rc, mode); if (bad) throw Object.assign(new Error(bad), { code: 400 });
      if (mode === 'partial' && (!rc.chunks || chunkFiles(p, f.id).length < rc.chunks)) mode = 'full';
      plan.push({ ...body, formats: undefined, format: f.id, mode });
    }
    const out = [];
    for (const b of plan) out.push(await createOne(p, b));
    return { ...out[0], jobs: out };
  }
  // notes and no format named (tl_render({mode:"partial", notes:[n]})): render the format the notes were written on, not
  // the default one; notes on several formats need the caller to choose
  if (formats.length > 1 && !body.format && !body.formats && Array.isArray(body.notes) && body.notes.length) {
    const ns = listNotes(p).filter(n => body.notes.includes(n.id));
    const known = id => formats.some(f => f.id === id) ? id : null;   // a note on a format since removed counts as the default's
    const fs0 = [...new Set(ns.map(n => storedFormat(formats, known(n.format))))];
    if (fs0.length > 1) {
      const names = fs0.map(f => f || formats[0].id);
      throw Object.assign(new Error(`These notes are on several formats (${names.join(', ')}): pass format:"<id>" (one of ${names.join(', ')}) or formats:"all".`), { code: 400 });
    }
    if (fs0.length === 1 && fs0[0]) body = { ...body, format: fs0[0] };
  }
  return createOne(p, body);
}
// A non-default format renders into render/chunks_<id> at its own size only when the film's render script reads CHUNKS,
// VW and VH (the current templates do). An older copied script would write into render/chunks, the default format's
// chunks, and overwrite them: refuse before queuing. null when the render is fine.
async function formatScriptProblem(p, rc, mode) {
  if (p.studio || mode === 'command' || !rc.format || !rc.script || rc.hfTemplate || isDefaultFormat(rc.formats || [], rc.format.id)) return null;
  let src; try { src = await fs.promises.readFile(scriptFile(p, rc.script), 'utf8'); } catch { return null; }   // a missing script has its own message
  const read = new Set([...src.matchAll(/process\.env(?:\.([A-Z_][A-Z0-9_]*)|\[\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\])/g)].map(m => m[1] || m[2]));
  for (const m of src.matchAll(/\{([^{}]*)\}\s*=\s*process\.env\b/g)) for (const k of m[1].split(',')) { const n = k.split(':')[0].split('=')[0].trim(); if (n) read.add(n); }
  const missing = ['CHUNKS', 'VW', 'VH'].filter(n => !read.has(n));
  if (!missing.length) return null;
  return `This film's render script ${rc.script} does not read ${missing.join('/')} (process.env), so it cannot render the ${rc.format.id} format: it would write into the default format's render/chunks. Copy the current pattern from templates/${isHfProject(p) ? 'hyperframes-film' : 'new-film'}/render.js in the TakeLoop folder (CHUNKS, VW, VH, FORMAT), then render again.`;
}
const isActive = j => ['queued', 'running'].includes(j.state) || executing.has(j.id);
const activeJob = (p, formats, fmt) => jobs.find(j => j.project === p.id && isActive(j) && sameFormat(formats, j.format, fmt)) || null;
async function createOne(p, body) {
  const rc = await recipe(p, body.format || null);
  const formats = rc.formats || [], fmt = rc.format?.id || null;
  let mode = body.mode || 'partial', promoted = null;
  if (!['partial', 'full', 'preview', 'command'].includes(mode)) throw Object.assign(new Error('mode: partial | full | preview | command'), { code: 400 });
  const scriptBad = await formatScriptProblem(p, rc, mode); if (scriptBad) throw Object.assign(new Error(scriptBad), { code: 400 });
  // a format with no complete chunk set yet (just added, or its size changed) cannot be patched: render it in full, as
  // formats:"all" does, instead of failing after rendering the touched chunks into an empty chunk folder
  if (mode === 'partial' && !p.studio && formats.length > 1 && (p.family === 'A' || rc.hfTemplate) && rc.chunkSec && (!rc.chunks || chunkFiles(p, fmt).length < rc.chunks)) {
    mode = 'full'; promoted = `The ${fmt} format has no complete chunk set yet, so it renders in full (a partial render needs every chunk).`;
  }
  // a render script that is not there: refuse now with a useful message, not after the queue moved the chunks away
  // and node failed with MODULE_NOT_FOUND
  if (!p.studio && mode !== 'command' && rc.script && !fs.existsSync(scriptFile(p, rc.script))) {
    throw Object.assign(new Error(isHfProject(p)
      ? `This HyperFrames film's render script ${rc.script} is missing: copy templates/hyperframes-film/render.js from the TakeLoop folder into the film (or remove render.script from its settings), or render with mode:"command" and the HyperFrames CLI.`
      : `This project has no ${rc.script} to render with. Add the render script (see docs/PROJECT-CONTRACT.md), or use mode:"command" with your own command.`), { code: 400 });
  }
  const workers = +(body.workers ?? rc.workers ?? 1);
  if (!Number.isInteger(workers) || workers < 1 || workers > (p.studio ? 4 : 8)) throw Object.assign(new Error('Invalid number of render workers.'), { code: 400 });
  const job = { id: 'j' + Date.now().toString(36) + '-' + randomUUID().slice(0, 8), project: p.id, projectName: p.title || p.name, path: p.path, mode, state: 'queued', createdAt: now(), session: body.session || null, notes: body.notes || [], env: { ...rc.env, ...(body.env || {}) }, workers, progress: 0 };
  if (fmt) { job.format = fmt; job.formatLabel = `${fmt} ${rc.format.w}x${rc.format.h}`; }
  if (promoted) job.promoted = promoted;
  if (body.group) { job.group = String(body.group).slice(0, 80); if (body.groupLabel) job.groupLabel = String(body.groupLabel).slice(0, 120); if (body.groupItem) job.groupItem = String(body.groupItem).slice(0, 40); }
  if (mode === 'partial') {
    if (p.studio && !rc.chunkSec) throw Object.assign(new Error(`This 3D scene has no chunked render yet (out\\${p.name}\\render\\manifest.json). Render it in full once first: tl_render({mode:"full"}) or node make.mjs ${p.name}.`), { code: 400 });
    if (!p.studio && ((p.family !== 'A' && !rc.hfTemplate) || !rc.chunkSec)) throw Object.assign(new Error(`Partial renders need a chunked render script (family A, see docs/PROJECT-CONTRACT.md) or a 3D studio scene; this project is "${p.family}". Use mode:"full", or mode:"command" with your own command.`), { code: 400 });
    let chunks = new Set(body.chunks || []);
    for (const [a, b] of body.seconds || []) for (let c = Math.floor(Math.max(0, a) / rc.chunkSec); c <= Math.floor(Math.max(a, b - 1e-6) / rc.chunkSec); c++) chunks.add(c);
    // a HyperFrames film: a note re-renders the whole clip it is on (the scene lane's "HyperFrames clips"), because a fix
    // to a clip shows for all of its length; re-rendering only the 2 s around the note left the rest of the clip old
    const clips = isHfProject(p) ? await hfClipSpans(p, rc.env.DUR) : [];
    if (job.notes.length) { const ns = listNotes(p).filter(n => job.notes.includes(n.id)); for (const n of ns) {
      let a = Math.max(0, Math.min(n.t - 0.5, n.at ?? Infinity)), b = Math.max((n.t2 ?? n.t) + 0.5, n.at != null ? n.at + 0.5 : 0);
      for (const s of clips) if (s.t1 > n.t && s.t0 < (n.t2 ?? n.t) + 1e-6) { a = Math.min(a, s.t0); b = Math.max(b, s.t1 - 1e-6); }
      for (let c = Math.floor(a / rc.chunkSec); c <= Math.floor(b / rc.chunkSec); c++) chunks.add(c);
    } }
    chunks = [...chunks].filter(c => c >= 0 && (rc.chunks == null || c < rc.chunks)).sort((a, b) => a - b);
    if (!chunks.length) throw Object.assign(new Error('Which chunks to re-render is not clear (give notes, seconds or chunks).'), { code: 400 });
    job.chunks = chunks; job.changedRanges = merge(chunks.map(c => [c * rc.chunkSec, Math.min((c + 1) * rc.chunkSec, +rc.env.DUR || Infinity)]));
  } else if (mode === 'command') {
    if (!body.cmd) throw Object.assign(new Error('mode "command" needs cmd'), { code: 400 });
    job.cmd = body.cmd; job.output = body.output || null;
    // a custom command is any command line: it waits in the queue until the user approves it on the Renders page
    if (config().render?.confirmCommands !== false) { job.needsApproval = true; job.waiting = APPROVAL; }
  } else if (mode === 'preview') {
    if (p.studio) throw Object.assign(new Error('3D scenes have no preview render; the live preview (tl_live) shows them without rendering.'), { code: 400 });
    job.env.PREVIEW = '1';
  }
  job.dur = +rc.env.DUR || null;
  if (body.copyTo && mode !== 'command') {
    if (!path.isAbsolute(String(body.copyTo))) throw Object.assign(new Error('The copy folder must be a full path (e.g. D:\\Videos)'), { code: 400 });
    job.copyTo = path.resolve(String(body.copyTo));
  }
  // big programs holding RAM (an Android emulator can take 8 GB of 16): tl_render tells Claude, Claude tells the user
  job.ramNote = ramNote(await ramHogsNow().catch(() => []), guardState().ramAvailMB);
  // Check after the awaits too: simultaneous clicks from two windows must not queue the same film twice.
  if (activeJob(p, formats, fmt)) {
    throw Object.assign(new Error(`This project already has a render${fmt && formats.length > 1 ? ` of the ${fmt} format` : ''} queued or running.`), { code: 409 });
  }
  jobs.push(job); emit('queued', job); if (job.needsApproval) emit('approval', job); pump();
  return { ...job, position: jobs.filter(j => j.state === 'queued').length };
}

// ---------- run
const APPROVAL = 'waiting for your approval in TakeLoop (custom command)';
let pumping = false, waitTimer = null;   // one pending retry while a render elsewhere runs (not one more 5 s chain per call)
// wait while a render started elsewhere is actually running; renders frozen for RAM only block
// us while free RAM is short (otherwise a forgotten frozen render would block the queue forever)
function busyElsewhere() {
  const g = guardState(); if (!g.running) return null;
  const ours = new Set([...procs.values()].flatMap(children => [...children].map(child => child.pid)));
  const others = (g.renders || []).filter(r => !ours.has(r.rootPid) && !refersToHub((r.cmd || '') + ' ' + (r.cwd || '')));
  const active = others.find(r => !r.paused);
  if (active) return `${active.session?.title || 'another session'} · ${active.project || ''} is rendering`;
  if (others.length && (g.ramAvailMB || 0) < 3000) return `low RAM (${Math.round(g.ramAvailMB)} MB free) and a paused render`;
  return null;
}
async function pump() {
  if (pumping) return; pumping = true;
  try {
    while (true) {
      const running = executing.size;
      const filmBusy = j => [...executing].some(x => get(x)?.project === j.project);   // never two jobs of one film at once (formats share render/preview and the mix)
      const groupBusy = j => !!j.group && [...executing].some(x => get(x)?.group === j.group);   // a group (batch) renders one job at a time
      const next = jobs.find(j => j.state === 'queued' && !j.needsApproval && !filmBusy(j) && !groupBusy(j));
      if (!next || running >= (config().maxParallelRenders || 1)) break;
      const other = busyElsewhere() || hold?.() || null;   // hold: an export pack's ffmpeg step (export.js) finishes first
      if (other) { if (next.waiting !== other) { next.waiting = other; emit('waiting', next); } if (!waitTimer) waitTimer = setTimeout(() => { waitTimer = null; pump(); }, 5000); break; }
      next.waiting = null;
      executing.add(next.id);
      runJob(next).catch(async e => { await stopping.get(next.id); restoreChunks(next); if (next.state === 'cancelled') return; next.state = 'failed'; next.error = String(e.message || e); next.finishedAt = now(); emit('failed', next); }).finally(async () => { await stopping.get(next.id); stopping.delete(next.id); executing.delete(next.id); setTimeout(pump, 500); });
    }
  } finally { pumping = false; }
}

// a partial render that failed or was cancelled: put every backed-up chunk whose place is still empty back, so the
// film's chunk set stays whole (a later partial render would fail with "Only N of M chunks exist")
function restoreChunks(job) {
  if (job.mode !== 'partial' || !job.chunkBackup) return;
  const p = project(job.project); if (!p) return;
  for (const c of job.chunks || []) {
    const n = `c_${String(c).padStart(3, '0')}.mp4`, f = path.join(chunkDir(p, job.format), n), b = path.join(job.chunkBackup, n);
    try { if (!fs.existsSync(f) && fs.existsSync(b)) { fs.mkdirSync(chunkDir(p, job.format), { recursive: true }); fs.renameSync(b, f); } } catch { }
  }
}
// a free name for `f` (x, x_2, x_3 ...): renames never overwrite, and renaming a folder onto an existing one fails on Windows
const freeName = f => { const ext = path.extname(f), b = f.slice(0, f.length - ext.length); let d = f; for (let i = 2; fs.existsSync(d); i++) d = `${b}_${i}${ext}`; return d; };

function assertActive(job) {
  if (job?.state === 'cancelled') throw Object.assign(new Error('Render cancelled.'), { code: 'CANCELLED' });
}

function setPhase(job, phase) {
  assertActive(job);
  if (job.phase && job.phaseStartedAt) {
    job.phaseSeconds ||= {};
    job.phaseSeconds[job.phase] = (job.phaseSeconds[job.phase] || 0) + (Date.now() - job.phaseStartedAt) / 1000;
  }
  job.phase = phase; job.phaseStartedAt = Date.now(); emit('progress', job);
}

function spawnLogged(job, cmd, args, opts = {}) {
  assertActive(job);
  return new Promise((resolve) => {
    const log = fs.createWriteStream(job.log, { flags: 'a' });
    log.write(`\n# ${now()}  ${cmd} ${args.join(' ')}\n`);
    const child = spawn(cmd, args, { ...renderSpawnOptions, ...opts, windowsHide: true, shell: opts.shell || false });
    const children = procs.get(job.id) || new Set(); children.add(child); procs.set(job.id, children);
    job.pid = child.pid; const guardToken = guardTrack(child.pid, { cwd: opts.cwd || '', project: job.projectName || '', what: job.mode || '' }); emit('running', job);
    let q0 = null, done = 0, t0 = Date.now(), stdout = '', stderr = '', settled = false;
    const lines = { stdout: '', stderr: '' };
    const onLine = line => {
        let m = line.match(/^(\d+)\/(\d+) chunks(?: to render|,)/); if (m) { q0 = +m[1]; return; }
        // spotlight-shorts style: "[w0] chunk 3 ok  12/20  85s" (done / all chunks)
        m = line.match(/chunk \d+ ok\s+(\d+)\/(\d+)\s/); if (m) { const d = +m[1], all = +m[2]; done++; job.progress = Math.min(0.99, d / all); job.etaSec = (all - d) * (Date.now() - t0) / 1000 / done; emit('progress', job); return; }
        m = line.match(/chunk \d+ ok\D+(\d+) done/); if (m && q0) { done = +m[1]; job.progress = Math.min(0.99, done / q0); job.etaSec = done ? (q0 - done) * (Date.now() - t0) / 1000 / done : null; emit('progress', job); return; }
        m = line.match(/\bw\d+\]?\s+(\d+)\/(\d+)/); if (m) { job.progress = Math.min(0.99, +m[1] / +m[2]); emit('progress', job); }
    };
    const onData = (d, stream) => {
      log.write(d);
      if (stream === 'stdout') stdout = (stdout + d).slice(-65536); else stderr = (stderr + d).slice(-65536);
      const parts = (lines[stream] + String(d)).split(/\r?\n/); lines[stream] = parts.pop();
      if (job.state !== 'cancelled') for (const line of parts) onLine(line);
    };
    child.stdout.on('data', d => onData(d, 'stdout')); child.stderr.on('data', d => onData(d, 'stderr'));
    const settle = code => {
      if (settled) return; settled = true;
      guardUntrack(child.pid, guardToken);
      if (job.state !== 'cancelled') for (const line of Object.values(lines)) if (line) onLine(line);
      children.delete(child); if (!children.size && procs.get(job.id) === children) procs.delete(job.id);
      log.end(); resolve({ code, stdout, stderr });
    };
    child.on('close', settle);
    child.on('error', e => { stderr += e.message; log.write('spawn error: ' + e.message + '\n'); settle(-1); });
  });
}

async function runJob(job) {
  const p = project(job.project); if (!p) throw new Error('The project is gone');
  job.state = 'running'; job.startedAt = now(); job.log = path.join(rdir(p), 'render', `takeloop-${job.id}.log`);
  fs.mkdirSync(path.dirname(job.log), { recursive: true });
  job.ramNote = ramNote(await ramHogsNow().catch(() => []), guardState().ramAvailMB);
  if (job.ramNote) fs.appendFileSync(job.log, `\n# ${now()}  ${job.ramNote}\n`);
  emit('running', job);
  setPhase(job, 'prepare');
  const rc = await recipe(p, job.format || null);
  assertActive(job);
  // a format (G1): its own chunk folder, joined film and names (<base>_<id>_vN.mp4); the default format keeps the plain ones
  const fid = job.format || null, formats = rc.formats || [], sfx = formatSuffix(formats, fid), cdir = chunkDir(p, fid);
  // TAKELOOP_DIR: render scripts may load puppeteer-core from TakeLoop's node_modules; TAKELOOP_ENCODER: the encoder chosen in
  // setup/Settings (render.encoder) unless the job sets its own (scripts that do not read it are not affected)
  const browser = findBrowser().path;
  // A film made with the upstream template reads the legacy names: job settings are read under both names and the script
  // gets both (server/compat.js).
  const jobEnv = applyLegacyEnv({ ...job.env });
  // TAKELOOP_HF_RUNTIME: Settings → HyperFrames path reaches the HyperFrames render script too (templates/hyperframes-film)
  const hfRuntime = config().hyperframes?.runtimeDir ? { TAKELOOP_HF_RUNTIME: String(config().hyperframes.runtimeDir) } : {};
  // HF_ENV (HyperFrames telemetry off) goes into every job, render and command alike, after the job's own env so no job
  // turns telemetry back on: a HyperFrames film's render script or a command may start the hyperframes CLI
  const env = { FFMPEG: TOOLS.ffmpeg, FFPROBE: TOOLS.ffprobe, TAKELOOP_ENCODER_ORDER: PROBE_ORDER.join(','), ...process.env, ...(browser ? { TAKELOOP_BROWSER: browser } : {}), ...(job.workers ? { WK: String(job.workers) } : {}), ...encoderEnv(jobEnv, config().render?.encoder), ...hfRuntime, ...jobEnv, ...HF_ENV, TAKELOOP_JOB: job.id, TAKELOOP_DIR: HUB_DIR, TAKELOOP_BRANDS_DIR: path.join(baseDir(), 'brands') };   // brand kits: server/filmdata.js
  if (!browser && !Object.hasOwn(jobEnv, 'TAKELOOP_BROWSER')) { delete env.TAKELOOP_BROWSER; delete env[legacyEnvName('TAKELOOP_BROWSER')]; }
  withLegacyEnv(env);
  const vN = nextVersion(p, fid);

  if (job.mode === 'command') {
    setPhase(job, 'render');
    const command = shellCommand(job.cmd);
    const { code } = await spawnLogged(job, command.file, command.args, { cwd: p.path, env, ...command.opts });
    assertActive(job);
    if (code !== 0) throw new Error(`The command ended with code ${code} (log: ${job.log})`);
    if (job.output) await register(p, job, path.resolve(p.path, job.output), vN, job.changedRanges || null);
    return finish(p, job);
  }

  if (job.mode === 'partial') {
    // keep the chunks being replaced, so the old version can still be compared or restored
    // a retry after a failed render finds the good backup already there: never overwrite it (the chunk in the way goes to c_NNN_2.mp4)
    // (a format's old chunks: chunks_v<N>_<id>, a name the scan, janitor and Finish film already read as old chunks)
    const bak = job.chunkBackup = path.join(rdir(p), 'render', `chunks_v${vN - 1}${sfx}`);
    fs.mkdirSync(bak, { recursive: true });
    for (const c of job.chunks) { const f = path.join(cdir, `c_${String(c).padStart(3, '0')}.mp4`); if (fs.existsSync(f)) fs.renameSync(f, freeName(path.join(bak, path.basename(f)))); }
    if (p.render?.supportsOnly || rc.supportsOnly) env.ONLY = job.chunks.join(',');
  }
  if (job.mode === 'full') {
    // vN does not advance after a failed or cancelled render: the retry takes chunks_vN_2, _3 ... (names the janitor and scan know)
    if (fs.existsSync(cdir)) fs.renameSync(cdir, freeName(path.join(rdir(p), 'render', `chunks_v${vN - 1}${sfx}`)));
  }
  // a studio scene: the studio's make.mjs makes only the chunks (all of them, or --only the touched ones)
  setPhase(job, 'render');
  const { code } = p.studio
    ? await spawnLogged(job, TOOLS.node, ['make.mjs', p.name, '--chunks', ...(job.chunks ? ['--only', job.chunks.join(',')] : []), '--jobs', String(job.workers)], { cwd: p.studio, env })
    : await spawnLogged(job, TOOLS.node, [rc.script, String(job.workers)], { cwd: p.path, env });
  assertActive(job);
  if (code !== 0) throw new Error(`The render ended with code ${code} (log: ${job.log})`);

  if (job.mode === 'preview') {
    const pv = ['render/preview/video.mp4', 'render/preview.mp4'].map(f => path.join(p.path, f)).find(f => fs.existsSync(f));
    if (!pv) throw new Error('No preview output found (render/preview/video.mp4). This project may not support PREVIEW=1.');
    setPhase(job, 'audio');
    await register(p, job, await withAudio(p, pv, path.join(p.path, `${baseOf(p)}${sfx}_preview_v${vN}.mp4`), rc, job), vN, null, 'preview');
    return finish(p, job);
  }
  // check every chunk, then build the film again from all of them
  setPhase(job, 'validate');
  const files = chunkFiles(p, fid);
  if (rc.chunks && files.length < rc.chunks) throw new Error(`Only ${files.length} of ${rc.chunks} chunks exist; some chunks are missing.`);
  if (job.chunks) {
    const bad = (await pLimit(job.chunks, 3, async c => ({ c, n: await framesOf(path.join(cdir, `c_${String(c).padStart(3, '0')}.mp4`), job) })))
      .filter(x => x.c < (rc.chunks || Infinity) - 1 && x.n !== rc.chunkFrames);
    if (bad.length) throw new Error('Chunks with the wrong frame count: ' + bad.map(x => `${x.c} (${x.n})`).join(', '));
  }
  const listFile = path.join(rdir(p), 'render', `list${sfx}.txt`);
  setPhase(job, 'concat');
  fs.writeFileSync(listFile, files.map(f => `file '${path.join(cdir, f).split(path.sep).join('/')}'`).join('\n'));
  const video = path.join(rdir(p), 'render', `video${sfx}.mp4`);
  const r = await spawnLogged(job, TOOLS.ffmpeg, ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', video]);
  assertActive(job);
  if (r.code !== 0) throw new Error('Joining the chunks failed: ' + r.stderr.slice(0, 300));
  setPhase(job, 'audio');
  const out = await withAudio(p, video, path.join(rdir(p), `${baseOf(p)}${sfx}_v${vN}.mp4`), rc, job);
  setPhase(job, 'register');
  await register(p, job, out, vN, job.changedRanges || null);
  return finish(p, job);
}

// the highest _vN in the film's video names; a film without numbers counts as v1, so its first queue render is v2 — a project
// with no film yet starts at v1
// fmt (G1): only the films of that format (scan.js gives every output its format; null = the default format)
function maxNameVersion(p, fmt = null) { const fs0 = formatsOf(p), films = p.outputs.filter(o => ['final', 'web', 'preview'].includes(o.role) && sameFormat(fs0, o.format, fmt)); return films.reduce((m, o) => { const x = o.name.match(/_v(\d+)/i); return x ? Math.max(m, +x[1]) : m; }, films.length ? 1 : 0); }
// the project's last film (scan.js: test clips never count), else the newest final / web copy
// fmt (G1): the last film of that format (versions are numbered per format: film_v3.mp4, film_square_v3.mp4)
const lastFilm = (p, fmt = null) => { const fs0 = formatsOf(p), mine = o => sameFormat(fs0, o.format, fmt);
  return p.outputs.find(o => o.rel === p.latest && (o.role === 'final' || o.role === 'web') && mine(o))
    || p.outputs.filter(o => o.role === 'final' && mine(o)).sort((a, b) => b.mtime - a.mtime)[0] || null; };
const nextVersion = (p, fmt = null) => { const fs0 = formatsOf(p), versions = readJson(path.join(vhDir(p), 'versions.json'), []);
  return Math.max(versions.filter(v => sameFormat(fs0, v.format, fmt)).reduce((m, v) => Math.max(m, v.v || 0), 0), maxNameVersion(p, fmt)) + 1; };
function baseOf(p) {
  const f = lastFilm(p) || p.outputs.find(o => o.role === 'web' && !o.format) || p.outputs.find(o => o.role === 'final');
  let b = f ? f.name.replace(/\.[^.]+$/, '') : p.name;
  for (let i = 0; i < 4; i++) b = b.replace(/[_\- ](v\d+|web|1080p|2160p|preview)$/i, '');
  // a format's file names carry its id (film_square → film); a default-format name or the folder name is never cut
  // (a film named brand-square keeps brand-square_vN.mp4)
  return f && f.format ? stripFormat(formatsOf(p).filter(x => x.id === f.format), b) : b;
}
// a mastered film's mix rebuilt when stale (server/sound-hub.js ensureFresh; set by the hub)
let soundMaster = null;
export function setSoundMaster(fn) { soundMaster = typeof fn === 'function' ? fn : null; }
// audio: the project's own mux recipe if it has one, otherwise the previous final's audio track as is
async function withAudio(p, video, out, rc = {}, job) {
  if (p.studio) {   // the studio's own sound (audio.wav, loudness normalisation) exactly as a full make.mjs render adds it
    const r = await spawnLogged(job, TOOLS.node, ['make.mjs', p.name, '--mux', video, out], { cwd: p.studio, env: { ...process.env, ...job?.env } });
    assertActive(job);
    if (r.code !== 0 || !fs.existsSync(out)) throw new Error('Adding the sound (make.mjs --mux) failed: ' + (r.stderr || r.stdout).slice(-300));
    return out;
  }
  // a mastered film (tl_sound mix): its sound/mix.wav is brought up to date first (voice, clips and the film's own sound
  // ducked and normalised), then muxed below like any live.audio file
  if (soundMaster && !(job?.env?.FILMLANG === 'en' || job?.env?.LANG === 'en')) {
    const r = await soundMaster(p);
    assertActive(job);
    if (r && r.ok === false) throw new Error('The film\'s mix (sound/mix.wav) could not be rebuilt: ' + r.error);
  }
  const meta = readJson(path.join(vhDir(p), 'project.json'), {});
  if (Array.isArray(meta.render?.mux) && meta.render.mux.length) {
    const args = meta.render.mux.map(a => a.replace('{video}', video).replace('{out}', out));
    const r = await spawnLogged(job, TOOLS.ffmpeg, args, { cwd: p.path }); assertActive(job); if (r.code !== 0) throw new Error('Adding the sound (render.mux recipe) failed: ' + r.stderr.slice(0, 300));
    return out;
  }
  // TakeLoop rebuilt the film's mix (sound levels / added clips from the timeline, server/sound.js): that mix is the
  // film's sound now. Copying the last film's track (below) would silently drop those edits (a real bug: "Apply to film"
  // never reached a render without a mux recipe).
  const en = [job?.env?.FILMLANG, job?.env?.LANG].some(v => String(v || '').toLowerCase() === 'en');
  // a HyperFrames film's chunks are silent: its <audio> clips become audio/mix.wav first (only a mix hfaudio made itself
  // is ever rewritten; server/hfaudio.js). Its length: DUR, else the joined picture's own (a root without data-duration).
  // A mix that could not be made fails the render: guessing (any audio file, the last film's track) would lay a clip
  // the composition places at 3 s and half volume at 0 s and full volume.
  const hf = isHfProject(p);
  if (!en && hf && !meta.live?.audio && !editedMix(p)) {
    let duration = +job?.env?.DUR || null;
    if (!duration) { duration = +(await spawnLogged(job, TOOLS.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video])).stdout || null; assertActive(job); }
    const r = await ensureHfMix(p.path, { page: meta.live?.page || 'index.html', duration, ffmpeg: TOOLS.ffmpeg, ffprobe: TOOLS.ffprobe, run: job ? (c, a) => spawnLogged(job, c, a) : undefined,
      beforeReplace: f => quietFile(f) });   // open live players keep playing: a render is not a code change
    if (job) { assertActive(job); try { fs.appendFileSync(job.log, `\n# ${describeMix(r)}\n`); } catch { } }
    if (r.action === 'failed' || r.action === 'skipped') throw new Error('The sound of this HyperFrames film could not be made (' + describeMix(r).split('\n')[0] + '): no film with the wrong sound was made.');
  }
  const edited = en ? null : editedMix(p); // Timeline edits may belong to the default-language mix.
  if (edited) {
    const r = await spawnLogged(job, TOOLS.ffmpeg, ['-v', 'error', '-y', '-i', video, '-i', edited, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '320k', '-shortest', '-movflags', '+faststart', out]);
    assertActive(job);
    if (r.code !== 0) throw new Error('Adding the sound (edited mix) failed: ' + r.stderr.slice(0, 300));
    return out;
  }
  // The film's own current mix (audio/mix.wav …, the file the live preview plays) comes before any older video's sound:
  // copying the last film's track gave English renders the Turkish voice and a retimed voice-over the old, shifted one.
  // An English render (FILMLANG / LANG = en) takes audio/mix_en.* only; it never falls back to the other language.
  // a HyperFrames film: only its own mixes (live.audio, the composition's mix, the other mix names hfaudio respects),
  // never audioOf's "largest audio file" or the last film's track
  const hfOwn = () => [meta.live?.audio, MIX_REL, ...OTHER_MIXES].filter(Boolean).map(f => path.resolve(p.path, f)).find(f => fs.existsSync(f)) || null;
  const own = en ? ['audio/mix_en.wav', 'audio/mix_en.mp3', 'mix_en.wav'].map(f => path.join(p.path, f)).find(f => fs.existsSync(f)) : hf ? hfOwn() : audioOf(p, meta);
  if (!en && hf && !own) throw new Error('This HyperFrames film has no sound file (audio/mix.wav): no film with the wrong sound was made.');
  if (en && !own) throw new Error('No audio/mix_en.wav for this English render; the film\'s other-language sound was not used.');
  if (own && /\.(wav|mp3|m4a|aac|flac|ogg)$/i.test(own) && fs.existsSync(own)) {
    const r0 = await spawnLogged(job, TOOLS.ffmpeg, ['-v', 'error', '-y', '-i', video, '-i', own, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '320k', '-shortest', '-movflags', '+faststart', out]);
    assertActive(job);
    if (r0.code !== 0) throw new Error('Adding the sound (' + path.basename(own) + ') failed: ' + r0.stderr.slice(0, 300));
    return out;
  }
  // no mix file at all: the sound of the last film, and only of one about as long as the new picture (never a short test clip)
  const vdur = +(await spawnLogged(job, TOOLS.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video])).stdout || 0;
  assertActive(job);
  const fits = o => o.audio && (!vdur || (o.dur || 0) >= vdur * 0.9);
  const last = lastFilm(p);
  const prev = (last && fits(last) ? last : null) || p.outputs.filter(o => o.role === 'final' && fits(o)).sort((a, b) => b.mtime - a.mtime)[0];
  // neither a mix nor an earlier video with sound: fail instead of quietly delivering a silent film
  if (!prev) throw new Error('The film has no sound file (audio/mix.wav) and no earlier version with sound: no silent video was made.');
  const r = await spawnLogged(job, TOOLS.ffmpeg, ['-v', 'error', '-y', '-i', video, '-i', prev.path, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-shortest', '-movflags', '+faststart', out]);
  assertActive(job);
  if (r.code !== 0) throw new Error('Adding the sound failed: ' + r.stderr.slice(0, 300));
  return out;
}

// the film's mix when TakeLoop built it with edits in it (sound.json written for this very file, with levels or clips)
export function editedMix(p) {
  try {
    const rec = readJson(path.join(vhDir(p), 'sound.json'), null);
    if (!rec || !rec.written || !((rec.entries || 0) + (rec.clips || 0))) return null;
    const target = audioOf(p, readJson(path.join(vhDir(p), 'project.json'), {}));
    if (!target || !fs.existsSync(target)) return null;
    return Math.abs(fs.statSync(target).mtimeMs - rec.written) <= 1500 ? target : null;   // the score wrote a newer mix since: not ours any more
  } catch { return null; }
}

// from: the project as the version sees it, for its parent (registerFileVersion: without newer unregistered videos)
async function register(p, job, file, vN, changedRanges, kind = 'final', from = null) {
  assertActive(job);
  if (!fs.existsSync(file)) throw new Error('Output missing: ' + file);
  const vf = path.join(vhDir(p), 'versions.json'), versions = readJson(vf, []);
  const formats = formatsOf(p), fmt = storedFormat(formats, job.format);   // absent = the default format
  const prevFinal = lastFilm(from || withoutFile(p, file), job.format || null);   // a version is never its own parent
  const entry = { v: vN, file: relOf(p, file), kind, created: now(), job: job.id, mode: job.mode, session: job.session, parent: prevFinal?.rel || null, changedRanges, chunks: job.chunks || null, notes: job.notes || [], note: job.note || null, ...(fmt ? { format: fmt } : {}) };
  versions.push(entry); writeJson(vf, versions);
  job.linkedTo = linkOutput(file, { title: (p.title || p.name) + (fmt ? ` ${fmt}` : ''), v: vN, kind });   // the global outputs folder: a hard link, no extra space (a format's version: "<title> square vN.mp4")
  job.output = entry.file; job.outputPath = file; job.version = vN;
  markFixed(p, job.notes, entry.file, job.format, formats);
  // keepNotes: a version auto-open registered (server/autoopen.js) settles nothing
  if (kind === 'final' && !job.keepNotes) settleNotes(p, entry.file, job.format, Date.parse(job.createdAt || '') || Date.now(), formats, job.notes);
}
// the notes a render was asked to fix get fixedIn; a note gets it only from a render of its own format (formats:"all"
// hands every format's job the same notes)
function markFixed(p, ids, file, fmt, formats = formatsOf(p)) {
  const jobNotes = formats.length > 1 && ids?.length ? listNotes(p) : null;
  for (const id of ids || []) {
    const n = jobNotes ? jobNotes.find(x => x.id === id) : null;
    if (n && !sameFormat(formats, n.format, fmt)) continue;
    try { updateNote(p, id, { fixedIn: file }, 'takeloop'); } catch { }
  }
}
// A real bug: v2's notes were fixed in v3 but nobody marked them, stayed "open", and the next request handed them
// to Claude again together with v3's new notes. A new film version settles every note written before its render
// started that is still open or with Claude: "fixed" (the user checks it in the tour, "Still there" reopens it).
function settleNotes(p, file, fmt, startedAt, formats = formatsOf(p), asked = []) {
  const named = new Set((asked || []).map(String));   // the notes this version was made to fix
  for (const n of listNotes(p)) {
    if (!['open', 'claude'].includes(n.status) || n.file === file || (Date.parse(n.createdAt) || 0) >= startedAt) continue;
    // an imported reviewer comment no agent has been sent stays as it is (unless this version was made to fix it): one
    // an agent only listed with tl_notes ("claude", no sentAt) is not counted as fixed by an unrelated version either
    if (n.external && !n.sentAt && !named.has(String(n.id))) continue;
    if (formats.length > 1 && !sameFormat(formats, n.format, fmt)) continue;   // a note on another format is not fixed by this render
    try { updateNote(p, n.id, { status: 'fixed', fixedIn: file, reply: n.reply || settleReply(file) }, 'takeloop'); } catch { }
  }
}

async function finish(p, job) {
  assertActive(job);
  // the user asked for a copy somewhere else too (the original stays in the project: versions, notes and partial renders need it)
  if (job.copyTo && job.outputPath) {
    try {
      fs.mkdirSync(job.copyTo, { recursive: true });
      const ext = path.extname(job.outputPath), base = path.basename(job.outputPath, ext);
      let dst = path.join(job.copyTo, base + ext); for (let i = 2; fs.existsSync(dst); i++) dst = path.join(job.copyTo, `${base}_${i}${ext}`);
      await fs.promises.copyFile(job.outputPath, dst); job.copiedTo = dst;
    } catch (e) { job.copyError = e.message; }
  }
  await rescanProject(p.id).catch(() => { });
  assertActive(job); setPhase(job, 'done');
  job.state = 'done'; job.progress = 1; job.finishedAt = now();
  job.durationSec = Math.round((Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000);
  emit('done', job);
}

// the user said yes to a custom command on the Renders page: it takes its turn in the queue
export function approve(id) {
  const j = get(id); if (!j || j.state !== 'queued' || !j.needsApproval) return false;
  delete j.needsApproval; j.waiting = null; j.approvedAt = now(); emit('queued', j); pump(); return true;
}

export function cancel(id) {
  const j = get(id); if (!j) return false;
  if (!['queued', 'running'].includes(j.state)) return false;
  if (j.state === 'queued') { j.state = 'cancelled'; j.finishedAt = now(); emit('cancelled', j); return true; }
  const children = [...(procs.get(id) || [])].filter(c => c.pid);
  if (children.length) stopping.set(id, Promise.allSettled(children.map(c => killTree(c.pid).catch(() => { try { c.kill(); } catch { } }))));
  j.state = 'cancelled'; j.finishedAt = now(); emit('cancelled', j); return true;
}

// every queued and running job of a group (a batch): the queued ones first, so none of them starts while the running
// one is stopped. Returns how many were cancelled.
export function cancelGroup(group) {
  if (!group) return 0;
  const mine = jobs.filter(j => j.group === group && ['queued', 'running'].includes(j.state));
  let n = 0;
  for (const j of mine.filter(j => j.state === 'queued')) if (cancel(j.id)) n++;
  for (const j of mine.filter(j => j.state === 'running')) if (cancel(j.id)) n++;
  return n;
}

// a job that was running when the hub stopped is put back at the front of the queue
export function resume() {
  for (const j of jobs) if (j.state === 'running') { j.state = 'queued'; j.note = 'the hub restarted; queued again'; }
  save(); pump();
}

export async function wait(id, maxSec = 540) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxSec * 1000) {
    const j = get(id); if (!j) return null;
    if (['done', 'failed', 'cancelled'].includes(j.state)) return j;
    await new Promise(r => setTimeout(r, 1500));
  }
  return get(id);
}

// render settings a project supports, read from what its render script reads (process.env.X): PREVIEW (half size,
// 30 fps), FPS, workers (WK or the script's first argument), the encoder (TAKELOOP_ENCODER); a 3D studio scene: Chrome
// copies + encoder (make.mjs)
export async function renderOptions(p, fmt = null) {
  const o = await renderOptions0(p); o.info = await renderInfo(p, fmt).catch(() => ({}));
  const formats = formatsOf(p); if (formats.length > 1) { o.formats = formats; o.format = pickFormat(formats, fmt).id; }
  return o;
}
// what the next render will be: size, fps, length, file name and folder, and time/size from earlier renders
async function renderInfo(p, fmt = null) {
  const rc = await recipe(p, fmt), fid = rc.format?.id || null, sfx = formatSuffix(rc.formats || [], fid);
  const out = rc.format ? lastFilm(p, fid) : (p.outputs || []).find(o => o.rel === p.latest) || (p.outputs || []).find(o => o.role === 'final');
  let w = rc.format?.w || out?.w || null, h = rc.format?.h || out?.h || null, dur = +rc.env.DUR || out?.dur || null;
  if (!w || !dur) { try { const li = await (await import('./live.js')).liveInfo(p); if (li.ok) { w = w || li.w; h = h || li.h; dur = dur || li.dur; } } catch { } }
  const vN = nextVersion(p, fid);
  const done = jobs.filter(j => j.project === p.id && j.state === 'done' && j.durationSec).reverse();
  const lastFull = done.find(j => j.mode === 'full'), lastPart = done.find(j => j.mode === 'partial' && j.chunks?.length);
  return { w, h, fps: out?.fps || rc.fps, dur, chunkSec: rc.chunkSec || null, dir: rdir(p),
    next: { v: vN, file: `${baseOf(p)}${sfx}_v${vN}.mp4`, preview: `${baseOf(p)}${sfx}_preview_v${vN}.mp4`, previewDir: p.path, ...(fid ? { format: fid } : {}) },
    bytesPerSec: out?.size && out?.dur ? out.size / out.dur : null, fullSec: lastFull?.durationSec || null, fullFps: lastFull ? +(lastFull.env?.FPS || rc.fps) : null,
    partSecPerChunk: lastPart ? lastPart.durationSec / lastPart.chunks.length : null };
}
async function renderOptions0(p) {
  const rc = await recipe(p);
  if (p.studio) return { studio: true, partial: !!rc.chunkSec, preview: false, fps: null, workers: { default: rc.workers, max: 4 }, codecs: ['auto', 'x264', 'nvenc', 'amf'], dur: +rc.env.DUR || null };
  let src = ''; try { src = fs.readFileSync(scriptFile(p, rc.script), 'utf8'); } catch { }
  const env = new Set([...src.matchAll(/process\.env\.([A-Z_]+)/g)].map(m => m[1]));
  const codecEnv = ['TAKELOOP_ENCODER', legacyEnvName('TAKELOOP_ENCODER')].find(n => env.has(n)) || null;
  return { studio: false, script: fs.existsSync(scriptFile(p, rc.script)) ? (rc.hfTemplate ? 'render.js (TakeLoop template)' : rc.script) : null, partial: (p.family === 'A' || !!rc.hfTemplate) && !!rc.chunkSec,
    preview: env.has('PREVIEW'), fps: env.has('FPS') ? { default: rc.fps || 30 } : null, workers: { default: rc.workers || 2, max: 8, env: env.has('WK') ? 'WK' : null }, dur: +rc.env.DUR || null,
    // a script that reads TAKELOOP_ENCODER (the template's render.js) gets the encoder choice; default = Settings' choice
    // (a film made with the upstream template reads the legacy name: compat.js)
    ...(codecEnv ? { codecs: ENCODERS.filter(n => n === 'auto' || n === 'x264' || PROBE_ORDER.includes(n)), codecEnv, codecDefault: rc.env[codecEnv] || rc.env.TAKELOOP_ENCODER || config().render?.encoder || 'auto', codecLabels: LABELS } : { codecs: null }) };
}

export function routes(route, readBody) {
  route('POST', '/api/pick-folder', async req => { const b = await readBody(req), picked = await pickFolderWin(b.start, b.title || 'Choose a folder'); return picked?.unsupported ? picked : { path: picked }; });
  route('GET', '/api/project/:id/render-options', async (req, url, { id }) => { const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 }); return renderOptions(p, url.searchParams.get('format') || null); });
  route('POST', '/api/jobs', async req => create(await readBody(req)));
  route('GET', '/api/jobs', () => list());
  route('GET', '/api/jobs/:id', async (req, url, { id }) => { const w = +(url.searchParams.get('wait') || 0); const j = w ? await wait(id, Math.min(w, 900)) : get(id); if (!j) throw Object.assign(new Error('Job not found'), { code: 404 }); return j; });
  route('POST', '/api/jobs/:id/cancel', (req, url, { id }) => ({ ok: cancel(id) }));
  route('POST', '/api/jobs/group/:group/cancel', (req, url, { group }) => { let g = group; try { g = decodeURIComponent(group); } catch { } const n = cancelGroup(g); return { ok: n > 0, cancelled: n }; });
  route('POST', '/api/jobs/:id/approve', (req, url, { id }) => ({ ok: approve(id) }));
  route('GET', '/api/project/:id/recipe', async (req, url, { id }) => { const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 }); return recipe(p, url.searchParams.get('format') || null); });
  route('POST', '/api/project/:id/version', async (req, url, { id }) => {
    const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
    return registerFileVersion(p, await readBody(req));
  });
}
// a video made outside the queue becomes the project's next version (tl_register_version, and server/autoopen.js)
export async function registerFileVersion(p, b) {
  if (typeof b.file !== 'string' || !b.file) throw Object.assign(new Error('file is required'), { code: 400 });
  // the file as it is named on disk (the scan's own spelling), not as typed: "OUT/final.mp4" for out\Final.mp4 is the
  // same video and is stored as out\Final.mp4, so versions.json never lists one file under two names
  const typed = path.resolve(p.path, b.file), file = (p.outputs || []).find(o => !!o?.path && slashCase(path.resolve(o.path)) === slashCase(typed))?.path || typed;
  if (!isInside(file, p.path) && !(p.studio && p.outDir && isInside(file, p.outDir))) throw Object.assign(new Error('The file must be inside the project folder'), { code: 400 });
  // a format's video (G1): the format named (tl_register_version; none = the default format); auto-open names none and
  // asks for the one the file name says (…_<id>_v3.mp4, formatFromName)
  const formats = formatsOf(p), named = b.format || (b.formatFromName === true && formats.length > 1 ? formatOfName(formats, path.basename(file)) : null);
  const fmt = named ? pickFormat(formats, named).id : null;
  const dup = sameFileVersion(p, file, b, fmt);
  if (dup) { await rescanProject(p.id).catch(() => { }); return dup; }   // the merged note / session show in versionsLog
  // the file is already among the scan's outputs when it sits in the film folder: it is numbered without itself (an
  // existing launch-teaser_v1.mp4 registered as the film's first version is v1, not v2 with itself as parent). A name
  // carrying _vN keeps N when that number is still free in versions.json and fits the order the videos were made in (no
  // version with a lower number is newer than this video, none with a higher number older): file name and number stay in
  // step and a higher number is always a later video. Otherwise the next number after the versions registered and the
  // videos made before this one. Its parent is a video made before it (an equally old one only when registered under a
  // lower number), never a newer one (no two versions each other's parent).
  const versions = readJson(path.join(vhDir(p), 'versions.json'), []);
  const inName = +(/_v(\d+)\.[^.\\/]+$/i.exec(path.basename(file))?.[1] || 0);
  const mine = v => v && sameFormat(formats, v.format, fmt), self = slashCase(relOf(p, file));
  const taken = n => versions.some(v => mine(v) && +v.v === n);
  const t = fileTime(p, file), timeOf = rel => +((p.outputs || []).find(o => slashCase(o.rel) === slashCase(rel))?.mtime) || 0;
  const inOrder = n => versions.every(v => { if (!mine(v) || !v.file || slashCase(v.file) === self) return true;
    const vt = timeOf(v.file); if (!vt) return true;   // a registered video the scan no longer lists: no time to compare
    return +v.v < n ? vt <= t : +v.v > n ? vt >= t : true; });
  const vN = inName >= 1 && !taken(inName) && inOrder(inName) ? inName : nextVersion(beforeFile(p, file, versions), fmt);
  const job = { id: 'manual', mode: 'manual', session: b.session || null, notes: b.notes || [], note: b.note || null, format: fmt, keepNotes: b.keepNotes === true };
  await register(p, job, file, vN, b.changedRanges || null, b.kind || 'final', beforeFile(p, file, versions, vN));
  await rescanProject(p.id).catch(() => { });
  return { v: vN, file: job.output };
}
// The same file registered twice is one version: after an ffmpeg edit the Claude Code hook registers it (auto-open,
// keepNotes), then the global rule has the agent call tl_register_version for it. The newest entry for this file (same
// path, case and slashes aside) made after the file was last written (1 s slack) is the version; its format is the one
// stored (auto-open reads it from the name, the agent may name none). The second call's notes, note and changed ranges
// join it, and a real final over an auto-open entry settles the notes as register() would, with the entry's own time as
// the cut-off (a note written after the file was made is not fixed by it). Synchronous on purpose: nothing may register
// between this check and register() (auto-open runs after its HTTP answer, so the two calls can overlap).
// A format named by the second call (b.format, resolved to want) that differs from the entry's: an auto-open entry only
// guessed it from the name (out/promo-sq.mp4 reads as the default format), so it is dropped and the file is numbered
// afresh in the named format; an entry the agent registered itself is a conflict (409), never silently refiled.
function sameFileVersion(p, file, b, want = null) {
  let mtime = 0; try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
  const vf = path.join(vhDir(p), 'versions.json'), versions = readJson(vf, []), rel = slashCase(relOf(p, file));
  const entry = [...versions].reverse().find(v => v?.file && slashCase(v.file) === rel && (Date.parse(v.created) || 0) >= mtime - 1000);
  if (!entry) return null;
  const formats = formatsOf(p), fmt = entry.format || null;
  if (b.format && storedFormat(formats, want) !== storedFormat(formats, fmt)) {
    if (entry.session?.via === 'auto-open') { versions.splice(versions.indexOf(entry), 1); writeJson(vf, versions); return null; }
    const name = id => id || formats[0]?.id || 'default';
    throw Object.assign(new Error(`${entry.file} is already v${entry.v} of the ${name(fmt)} format; it cannot also be registered as the ${name(storedFormat(formats, want))} format.`), { code: 409 });
  }
  if (Array.isArray(b.notes) && b.notes.length) { entry.notes = [...new Set([...(entry.notes || []), ...b.notes])]; markFixed(p, b.notes, entry.file, fmt, formats); }
  if (b.note && b.note !== entry.note) entry.note = entry.note && entry.session?.via !== 'auto-open' ? `${entry.note}\n${b.note}` : b.note;
  if (b.changedRanges && !entry.changedRanges) entry.changedRanges = b.changedRanges;
  const kind = b.kind || 'final';
  if (kind === 'final' && b.keepNotes !== true && entry.session?.via === 'auto-open') {
    settleNotes(p, entry.file, fmt, Date.parse(entry.created) || Date.now(), formats, entry.notes);
    entry.session = b.session || { ...entry.session, via: 'registered' };   // settled once: a third call settles nothing more
  }
  writeJson(vf, versions);
  return { v: entry.v, file: entry.file, duplicate: true };
}
const slashCase = s => String(s || '').replace(/\\/g, '/').toLowerCase();
// the project as a video being registered sees it: without the video itself and without the videos made after it that
// are not registered yet (by the scan's mtime; a video the scan does not list yet is the newest). vN given (its parent):
// only older videos, and an equally old one registered under a lower number; a newer video never.
function beforeFile(p, file, versions, vN = null) {
  const q = withoutFile(p, file), key = slashCase(path.resolve(file));
  const me = (p.outputs || []).find(o => !!o?.path && slashCase(path.resolve(o.path)) === key);
  if (!me) return q;
  const reg = new Map(); for (const v of versions || []) if (v?.file) reg.set(slashCase(v.file), +v.v || 0);
  const t = fileTime(p, file);
  const ok = o => { const n = reg.get(slashCase(o.rel)), mt = +o.mtime || 0;
    if (vN == null) return mt <= t || n != null;
    return mt < t || (mt === t && n != null && n < vN); };
  const outputs = q.outputs.filter(ok);
  return { ...q, outputs, latest: outputs.some(o => o.rel === q.latest) ? q.latest : null };
}
// when a video was made: the newer of the scan's time and the file's own (a file overwritten in place and registered
// before the next scan is as new as the disk says, not as old as the scan last saw it)
function fileTime(p, file) {
  const key = slashCase(path.resolve(file)), me = (p.outputs || []).find(o => !!o?.path && slashCase(path.resolve(o.path)) === key);
  let disk = 0; try { disk = +fs.statSync(file).mtimeMs || 0; } catch { }
  return Math.max(+me?.mtime || 0, disk);
}
// the project as if the given video were not among its outputs (the number and the parent of the version it becomes)
function withoutFile(p, file) {
  const key = slashCase(path.resolve(file)), same = o => !!o?.path && slashCase(path.resolve(o.path)) === key;
  if (!(p.outputs || []).some(same)) return p;
  const gone = new Set(p.outputs.filter(same).map(o => o.rel));
  return { ...p, outputs: p.outputs.filter(o => !same(o)), latest: gone.has(p.latest) ? null : p.latest };
}
