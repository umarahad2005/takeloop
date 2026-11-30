import { norm } from './util.js';
import { BRAND } from './brand.js';
// TakeLoop server: http://127.0.0.1:7810  (UI + JSON API + server-sent events). Local only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { reveal, capabilities, findBrowser } from './platform.js';
import { openTakeLoop, chooseWindow, desktopShell } from './window.js';
import { config, saveConfig, discoverRoots, baseDir } from './config.js';
import { detectEncoders, LABELS as ENC_LABELS } from './encoders.js';
import { scan, index, project, rescanProject, thumbnail, onScan, dropProject, hideKey, setNoteCounts } from './scan.js';
import { findCandidates, startClean, startCleanItems, cleanStatus, onClean, busyProjects, RULES, invalidate, summary, recyclePaths, busyWhy, configure as configureJanitor, PROMPT_RULES } from './janitor.js';
import { createLeftovers, AFTER_RENDER_MS, EVERY_MS } from './leftovers.js';
import { createFinish, RULES as FINISH_RULES } from './finish.js';
import { guardState, guardHistory, guardCommand, snippRenders, guardSettings, saveGuardSettings, ensureGuard, quitGuard, guardExe } from './guard.js';
import { HUB_DIR, DATA_DIR, TOOLS, isInside, readJson, writeJson, shortPath, sendFileRange } from './util.js';
import { readMeta, normalizeMeta } from './legacy.js';
import * as example from './example.js';
import * as notesApi from './notes.js';
import * as channel from './channel.js';
import * as jobs from './jobs.js';
import * as media from './media.js';
import * as live from './live.js';
import * as hfshot from './hfshot.js';
import { formatProblems } from './formats.js';
import * as check from './check.js';
import * as exportPack from './export.js';
import { refreshSources } from './source-revision.js';
import * as sound from './sound.js';
import * as outputsApi from './outputs.js';
import * as ciktilar from './ciktilar.js';
import * as layersApi from './layers.js';
import * as scenesApi from './scenes.js';
import * as edit2d from './edit2d.js';
import * as soundEdit from './soundedit.js';
import * as tweaksApi from './tweaks.js';
import { openFile } from './open-file.js';
import { transcript } from './transcript.js';
import { ramHogs } from './ramhogs.js';
import { createActivityReader, openCodeSupport, WINDOW_MS } from './activity.js';
import { listFilmFiles, changedRule, resolveInFilm } from './film-files.js';
import { createSkills, SKILL_AGENTS, bareName, skillRoots } from './skills.js';
import { createSkillUsage } from './skill-usage.js';
import { nowRenders } from '../ui/render-status.js';
import { filmMetaDir } from './compat.js';
import { hyperframesStatus, clearRuntimeCache } from './hyperframes.js';
import { createDictation } from './dictate.js';
import { createVoice } from './voice/index.js';
import * as autoOpen from './autoopen.js';
import * as stopApi from './stop.js';
import * as nudgeApi from './nudge.js';
import { createSoundHub } from './sound-hub.js';
import { createUpdates, gitRunner, launchSelfUpdate } from './updates.js';
import * as brands from './brands.js';
import * as templates from './templates.js';
import * as batches from './batch.js';
import { createAssets, assetRoutes } from './assets.js';
import { createSecrets, recordSource, runCmd } from './voice/index.js';
import * as share from './share.js';
import { createFilmStats, toCsv } from './film-stats.js';
import { createStyleMemory } from './style-memory.js';
import { filmBrandName } from './filmdata.js';
import { outputsDir } from './ciktilar-dir.js';
import { sessionRootOf } from './session-dir.js';

const UI = path.join(HUB_DIR, 'ui');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.json': 'application/json', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.aac': 'audio/aac', '.flac': 'audio/flac' };

// ---------- UI version: open pages reload themselves when the UI files change
let uiVersion = '';
function computeUiVersion() {
  try { uiVersion = fs.readdirSync(UI, { recursive: true }).map(f => { const s = fs.statSync(path.join(UI, f)); return s.isFile() ? f + s.size + Math.round(s.mtimeMs) : ''; }).join('|'); } catch { }
  uiVersion = String([...uiVersion].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7));
}
computeUiVersion();
let uiTimer = null;
try { fs.watch(UI, { recursive: true }, () => { clearTimeout(uiTimer); uiTimer = setTimeout(() => { const old = uiVersion; computeUiVersion(); if (old !== uiVersion) broadcast('version', { v: uiVersion }); }, 400); }); } catch { }

// ---------- live events (SSE)
const clients = new Set();
export function broadcast(type, data) { const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`; for (const res of clients) res.write(msg); }
onScan(ev => { if (ev.phase === 'done' || ev.type === 'project') invalidate(); broadcast('scan', ev); });
// warm the cleanup list in the background after a scan so pages open fast
onScan(ev => { if (ev.phase === 'done') setTimeout(() => { findCandidates().catch(() => { }); }, 200); });
// a finished full scan re-walks every project's code in the background (cards' live revision / thumbVersion)
onScan(ev => { if (ev.phase === 'done' && ev.full) refreshSources(index().projects); });
// a render ended: a Windows notification too (the open TakeLoop window shows its own notice)
jobs.onJob(ev => { if (ev.type === 'done') outputsApi.notifyWindows(`Render finished: ${ev.job.projectName}${ev.job.version ? ' v' + ev.job.version : ''}`, ev.job.outputPath || ev.job.output || ''); else if (ev.type === 'failed') outputsApi.notifyWindows(`Render failed: ${ev.job.projectName}`, ev.job.error || ''); });
// a custom command waits for a yes: a Windows notification, and an open TakeLoop window jumps to the Renders page
jobs.onJob(ev => { if (ev.type === 'approval') { outputsApi.notifyWindows('A render command needs your approval', `${ev.job.projectName}: ${ev.job.cmd || ''}`); broadcast('navigate', { hash: '#/renders' }); } });
jobs.onJob(ev => { broadcast('job', ev); if (ev.type === 'running' && !GUARD_OFF) ensureGuard().catch(() => { }); });   // a render always runs protected
setInterval(() => { if (clients.size) broadcast('renders', rendersPayload(false)); }, 2000);

// ---------- Now: agent sessions read from their own files (server/activity.js) + the render queue.
// Polled every 3 s only while a TakeLoop window listens; never while "Show agent activity" is off.
const activity = createActivityReader({ films: () => index().projects, enabled: () => config().agentActivity !== false });
let activitySig = '', activityAt = 0;
function activityPayload() {
  const on = config().agentActivity !== false, now = Date.now();
  const renders = nowRenders({ guard: guardState(), jobs: jobs.list() }, now);
  // an agent waiting in tl_wait looks "working" in its own files (a tool call is open): it is waiting for you
  const waits = channel.waitingAll();
  const sessions = on ? activity.sessions().map(s => s.film && waits[s.film.id] && s.state === 'working' && !s.helpers ? { ...s, state: 'waiting', hubWait: true } : s) : [];
  return { enabled: on, ready: activityAt > 0, at: now, windowHours: WINDOW_MS / 3600e3, sessions, waits, renders, unsupported: [openCodeSupport()] };
}
// the startup project scan competes with the first read for the event loop: let it finish first (at most 20 s).
// (The cleanup scan that follows walks %TEMP% in synchronous stretches of at most ~12 ms: see timeSlice in util.js.)
const scanSettled = () => !index().scanning ? Promise.resolve() : new Promise(res => { const t = setTimeout(done, 20e3); const off = onScan(ev => { if (ev.phase === 'done' || ev.phase === 'error') done(); }); function done() { clearTimeout(t); off(); res(); } });
async function refreshActivity() {
  await scanSettled();
  await activity.poll(); activityAt = Date.now();
  if (config().agentActivity !== false) try { filmStats.noteSessions(activity.sessions()); } catch (e) { console.error('film stats:', e.message); }   // E3 agent time (derived facts only)
  const p = activityPayload();
  // ticking times (elapsed, render progress) do not count as a change; the page counts them itself
  const sig = JSON.stringify([p.enabled, p.ready, Object.keys(p.waits).sort(), p.sessions.map(({ elapsedSec, estimate, ...x }) => [x, estimate ? Math.round(estimate.remainingSec / 60) : null]), p.renders.map(r => [r.key, r.state])]);
  if (sig !== activitySig) { activitySig = sig; broadcast('activity', p); }
  return p;
}
let activityBusy = false;
setInterval(() => {
  if (!clients.size || activityBusy) return;
  activityBusy = true; refreshActivity().catch(e => console.error('activity:', e.message)).finally(() => { activityBusy = false; });
}, 3000).unref();

function rendersPayload(withHistory = true) {
  const guard = guardState(), list = jobs.list();
  // programs holding RAM: looked up (one PowerShell call, cached 30 s) only while a render runs or waits, or the page opens
  const rendering = (guard.renders || []).length > 0 || list.some(j => j.state === 'running' || j.state === 'queued');
  return { guard, snipp: snippRenders(), jobs: list, hogs: rendering || withHistory ? ramHogs() : [], ...(withHistory ? { history: guardHistory() } : {}) };
}

// ---------- helpers
const send = (res, code, body, type = 'application/json; charset=utf-8') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const readBody = req => new Promise((resolve, reject) => { const bufs = []; let n = 0; req.on('data', b => { n += b.length; if (n > 50 << 20) { reject(new Error('too large')); req.destroy(); } else bufs.push(b); }); req.on('end', () => { const t = Buffer.concat(bufs).toString('utf8'); try { resolve(t ? JSON.parse(t) : {}); } catch { resolve({}); } }); req.on('error', reject); });
// files we are willing to serve: inside a root, the archive, or a project's .takeloop folder
function allowedFile(p) {
  const roots = config().roots.map(r => r.path).concat([config().archiveDir, media.PROXY].filter(Boolean));
  return roots.some(r => isInside(p, r));
}
function serveFile(req, res, file) {
  let st; try { st = fs.statSync(file); } catch { return send(res, 404, { error: 'not found' }); }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  sendFileRange(req, res, file, st, type);   // range requests: media seek
}
function lite(p) {
  const { outputs, meta, ...rest } = p;
  const canLive = live.liveCapable(p);
  const lo = outputs.find(o => o.rel === p.latest);   // no final yet: the film's length (manifest / DUR / sound), not a preview's
  return { ...rest, label: shortPath(p.path) + (p.group ? ' · ' + p.group : ''), latestDur: (lo?.role === 'final' ? lo.dur : p.filmDur || lo?.dur) || 0, outputsCount: outputs.length, live: canLive, thumbVersion: canLive ? live.codeRevision(p) : String(p.latest || '') + ':' + String(lo?.mtime || p.updated || 0), silentCovered: outputs.filter(o => o.role === 'silent' && o.coveredBy).length };
}
// what this PC has of the required and optional parts (Settings shows it; features without their part explain why)
async function integrations() {
  const studio = config().studioDir && fs.existsSync(path.join(config().studioDir, 'engine', 'audio', 'synth.js'));
  return {
    ffmpeg: fs.existsSync(TOOLS.ffmpeg) || TOOLS.ffmpeg !== 'ffmpeg',
    browser: findBrowser().path,
    agent: { ok: true, builtIn: true, exe: null, why: null },   // render protection is part of the hub (no helper program since Nov 2026)
    sfx: { ok: !!studio, why: studio ? null : 'Ready-made sound effects need the optional 3D studio engine (studioDir). Your own sound folder works without it.' },
    // HyperFrames runtime (film type 'hyperframes'): newest npx-cache copy, else Settings → HyperFrames path; cached lookup
    hyperframes: await hyperframesStatus(config()).catch(e => ({ ok: false, version: null, path: null, source: null, why: String(e?.message || e) })),
    // voice dictation of notes (server/dictate.js): the speech-to-text engine found on this PC; a cold check never holds Settings up
    dictation: await dictate.status({ wait: 4000 }).catch(e => ({ engine: 'off', local: { ok: false, why: String(e?.message || e) } })),
    // TakeLoop's own Electron window (desktop/node_modules/electron) and which window config.window picks now
    desktop: (s => ({ ok: s.available, path: s.electronPath, why: s.reason, use: chooseWindow({ config: config(), shell: s }).use }))(desktopShell({ hubDir: HUB_DIR })),
  };
}
function projectMetaPath(p) { return p.group ? path.join(DATA_DIR, 'meta', p.id + '.json') : path.join(filmMetaDir(p.path), 'project.json'); }
// ---------- routes
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

route('GET', '/api/ping', () => ({ ok: true, app: 'takeloop', pid: process.pid }));
route('GET', '/api/projects', async (req, url) => {
  if (url.searchParams.get('refresh') === '1' || !index().at) await scan();
  const s = index();
  return { at: s.at, scanning: s.scanning, projects: s.projects.map(lite), dupGroups: s.dups.length };
});
route('POST', '/api/scan', (req, url) => { if (url.searchParams.get('soft')) return { started: softScan(60e3) }; scan().catch(() => { }); return { started: true }; });
// which project is this folder (or a file inside it)? deepest match wins; also accepts an id or a name
route('GET', '/api/find', async (req, url) => {
  const q = url.searchParams.get('q') || '';
  const pick = () => {
    const s = index().projects;
    const byId = s.find(p => p.id === q); if (byId) return byId;
    const inside = s.filter(p => !p.group && isInside(q, p.path)).sort((a, b) => b.path.length - a.path.length)[0]; if (inside) return inside;
    const lq = q.toLowerCase(); return s.find(p => p.name.toLowerCase() === lq) || s.find(p => (p.title || '').toLowerCase() === lq) || null;
  };
  let p = pick();
  if (!p && q && fs.existsSync(q)) { await scan({ soft: true }); p = pick(); }   // new folders are found by soft scans too
  if (!p) throw Object.assign(new Error('This folder is not a project TakeLoop knows: ' + q + '. Put it inside one of TakeLoop\'s folders, or add its parent folder in Settings → Folders.'), { code: 404 });
  return { ...lite(p), outputs: p.outputs, notes: notesApi.list(p), versionsLog: notesApi.versions(p) };
});
route('GET', '/api/project/:id', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const name = p.name.toLowerCase();
  const history = guardHistory(1000).filter(h => h.project && (h.project.toLowerCase().replaceAll('\\', '/').endsWith('/' + name) || h.project.toLowerCase() === name)).slice(0, 60);
  // the review page does not need the cleanup list (lite=1); the project page waits at most 1.5 s for it
  const cand = url.searchParams.get('lite') ? null : await Promise.race([findCandidates().catch(() => []), new Promise(r => setTimeout(() => r(null), 1500))]);
  return { ...p, label: shortPath(p.path), cleanup: (cand || []).filter(c => c.project === id), cleanupPending: !cand && !url.searchParams.get('lite'), busy: busyProjects().find(b => b.project === id)?.reason || null, notes: notesApi.list(p), versionsLog: notesApi.versions(p), history };
});
route('POST', '/api/project/:id/meta', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const body = await readBody(req), file = projectMetaPath(p);
  const fErr = body && 'formats' in body ? formatProblems(body.formats) : []; if (fErr.length) throw Object.assign(new Error(fErr.join('; ')), { code: 400 });   // G1 (server/formats.js)
  if (body && body.brand != null) body.brand = brands.getBrand(body.brand).name;   // a brand kit in <workspace>/brands (server/brands.js)
  const meta = normalizeMeta({ ...readMeta(file, {}), ...body, updated: new Date().toISOString() });   // a Turkish status word is accepted too
  writeJson(file, meta);
  return await rescanProject(id).then(lite);
});
route('POST', '/api/project/:id/rescan', async (req, url, { id }) => lite(await rescanProject(id)));
// a film with no video yet: the picture its live page drew (the card draws it and sends it here; X-Stale = code is newer)
const LIVE_THUMBS = path.join(DATA_DIR, 'thumbs');
// the last automatic scan of a live film (ui/review/autoscan.js): ranges of problems, kept with the project
route('GET', '/api/project/:id/autoscan', (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  return readJson(path.join(filmMetaDir(p.path), 'autoscan.json'), null);
});
route('PUT', '/api/project/:id/autoscan', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const b = await readBody(req);
  if (!b || !Array.isArray(b.ranges)) throw Object.assign(new Error('missing ranges'), { code: 400 });
  const dir = filmMetaDir(p.path); fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'autoscan.json'), { ...b, ranges: b.ranges.slice(0, 2000) });
  return { ok: true };
});
const TWEAK_CLEANERS = { cleanAudio: soundEdit.cleanAudio, cleanItems: edit2d.cleanItems, cleanActors: edit2d.cleanActors };
// the scene editor's fixes (camera, objects) for pages that draw them themselves (3D studio engine/tweaks.js)
route('GET', '/api/project/:id/tweaks', (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  return readJson(path.join(p.path, 'tweaks.json'), { v: 1, shots: {} });
});
route('PUT', '/api/project/:id/tweaks', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const b = await readBody(req);
  if (!b || typeof b.shots !== 'object' || Array.isArray(b.shots)) throw Object.assign(new Error('missing shots'), { code: 400 });
  const f = path.join(p.path, 'tweaks.json');
  // PUT always sets shots, cuts and sound (an absent cuts/sound = none); items2d / actors2d / audio only when given
  const { soundOps, ...rest } = b;
  const out = tweaksApi.mergeTweaks(tweaksApi.readTweaksStrict(f), { ...rest, cuts: b.cuts, sound: b.sound }, TWEAK_CLEANERS);
  tweaksApi.writeTweaks(f, out);
  return { ok: true, shots: Object.keys(b.shots).length, cuts: out.cuts.length, items2d: (out.items2d || []).length };
});
// each editor sends only its own keys: { shots, cuts, items2d, actors2d, audio, sound, soundOps } (any of them);
// read-modify-write runs synchronously after the body is read, so concurrent PATCHes never interleave
route('PATCH', '/api/project/:id/tweaks', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const b = await readBody(req);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw Object.assign(new Error('missing body'), { code: 400 });
  if ('shots' in b && (!b.shots || typeof b.shots !== 'object' || Array.isArray(b.shots))) throw Object.assign(new Error('shots must be an object'), { code: 400 });
  if ('soundOps' in b && (!b.soundOps || typeof b.soundOps !== 'object')) throw Object.assign(new Error('soundOps must be an object'), { code: 400 });
  const keys = ['shots', 'cuts', 'items2d', 'actors2d', 'audio', 'sound', 'soundOps'].filter((k) => k in b);
  const f = path.join(p.path, 'tweaks.json');
  const body = Object.fromEntries(keys.map((k) => [k, b[k]]));
  const old = tweaksApi.readTweaksStrict(f);
  // the timeline's sound clips: merged with clips the hub wrote since the editor last read them (tl_sound autosfx /
  // place), never a stale list written over them (soundEdit.mergeClips)
  let merged = false;
  if (body.audio && Array.isArray(body.audio.clips) && b.audioBase && Array.isArray(b.audioBase.clips)) {
    const m = soundEdit.mergeClips(soundEdit.cleanAudio(b.audioBase).clips, soundEdit.cleanAudio(body.audio).clips, Array.isArray(old.audio?.clips) ? old.audio.clips : []);
    body.audio = { ...body.audio, clips: m.clips }; merged = m.changed;
  }
  const out = tweaksApi.mergeTweaks(old, body, TWEAK_CLEANERS);
  tweaksApi.writeTweaks(f, out);
  return { ok: true, keys, sound: out.sound || [], ...(out.audio ? { audio: out.audio, merged } : {}) };
});
route('POST', '/api/project/:id/live-thumb', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  // the player copies a cover from the page's canvases; a HyperFrames page is DOM, so that copy would be black
  if (p.filmType === 'hyperframes') throw Object.assign(new Error('A HyperFrames film has no canvas to copy a cover from.'), { code: 409 });
  const body = await readBody(req);
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(body.data || '');
  if (!m) throw Object.assign(new Error('not a JPEG'), { code: 400 });
  const revision = live.codeRevision(p, { fresh: true });   // never the cached one: a stale frame must get 409
  if (body.revision && body.revision !== revision) throw Object.assign(new Error('The code changed; the cover has to be drawn again.'), { code: 409 });
  fs.mkdirSync(LIVE_THUMBS, { recursive: true });
  fs.writeFileSync(path.join(LIVE_THUMBS, 'live-' + p.id + '.jpg'), Buffer.from(m[1], 'base64'));
  writeJson(path.join(LIVE_THUMBS, 'live-' + p.id + '.json'), { revision: body.revision || null });
  return { ok: true };
});
// A HyperFrames film's cover: its page is DOM (no canvas the player could copy), so the hub shoots one frame itself
// with the note-picture browser (hfshot.js, one shot at a time, waits for the render protection) the first time a card
// asks and whenever the code changed since. One shot per film at a time; a failed one is not retried for a minute.
const hfCovers = new Map();   // project id -> { revision, promise } while shooting, { revision, failedAt } after a failure
function hfCover(p) {
  const revision = live.codeRevision(p), cur = hfCovers.get(p.id);   // the cached revision (the cards' thumbVersion): no walk here
  if (cur && cur.revision === revision && (cur.promise || Date.now() - cur.failedAt < 60e3)) return cur.promise || Promise.resolve(false);
  const dur = +p.hyperframes?.duration || 3;
  const lf = path.join(LIVE_THUMBS, 'live-' + p.id + '.jpg');
  const promise = (async () => {
    fs.mkdirSync(LIVE_THUMBS, { recursive: true });
    const tmp = lf + '.tmp';
    const [buf] = await hfshot.shoot(p, [{ t: Math.min(1, dur / 3) }], { quality: 82 });
    if (!buf) throw new Error('no frame');
    fs.writeFileSync(tmp, buf); fs.renameSync(tmp, lf);
    writeJson(path.join(LIVE_THUMBS, 'live-' + p.id + '.json'), { revision, source: 'hfshot' });
    hfCovers.delete(p.id);
    return true;
  })().catch(e => { console.error('[cover]', p.id, e?.message || e); hfCovers.set(p.id, { revision, failedAt: Date.now() }); return false; });
  hfCovers.set(p.id, { revision, promise });
  return promise;
}
route('GET', '/api/thumb/:id', async (req, url, { id }, res) => {
  const p = project(id); if (!p) return send(res, 404, { error: 'Project not found' });
  hfshot.setHubPort(req?.socket?.localPort);   // a cover shot opens this same hub, on the port the request came in on
  const wantsLive = url.searchParams.get('source') === 'live' || !p.latest;
  if (wantsLive && live.liveCapable(p)) {
    const lf = path.join(LIVE_THUMBS, 'live-' + p.id + '.jpg');
    let meta = readJson(path.join(LIVE_THUMBS, 'live-' + p.id + '.json'), {});
    if (p.filmType === 'hyperframes' && meta.revision !== live.codeRevision(p)) {
      // no cover yet: wait for the shot (async, the hub stays free); a stale one is served now and refreshed behind it
      const shot = hfCover(p);
      if (!fs.existsSync(lf)) { await shot; meta = readJson(path.join(LIVE_THUMBS, 'live-' + p.id + '.json'), {}); }
    }
    if (fs.existsSync(lf)) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'X-Thumb-Source': 'live', 'X-Stale': meta.revision === live.codeRevision(p) ? '0' : '1' });
      return fs.createReadStream(lf).on('error', () => res.destroy()).pipe(res);
    }
  }
  const f = await thumbnail(p);
  if (!f) return send(res, 404, { error: 'Cover not ready yet' });
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'X-Thumb-Source': 'video', 'X-Stale': wantsLive && live.liveCapable(p) ? '1' : '0' });
  fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
});
route('GET', '/media', (req, url, _, res) => {
  const f = url.searchParams.get('p');
  if (!f || !allowedFile(f)) return send(res, 403, { error: 'not allowed' });
  serveFile(req, res, f);
});
route('POST', '/api/open', async (req) => {
  const { path: p, how } = await readBody(req);
  if (typeof p !== 'string' || !p || !allowedFile(p)) throw Object.assign(new Error('not allowed'), { code: 403 });
  return openFile(p, how || 'file');
});
// "Open folder": the project folder in Explorer, or (file) the folder of one of its videos with that file selected.
// Only folders inside a configured root (or the archive); test hubs (TAKELOOP_NO_WINDOW) answer without opening.
// The Files tab sends { rel }: a file or folder given relative to the film; it must resolve inside the film (or its out/
// folder) after links are followed, and it is shown selected in its folder.
route('POST', '/api/project/:id/open-folder', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const b = await readBody(req);
  const o = b.file ? p.outputs.find(x => x.rel === b.file || x.path === b.file) : null;
  if (b.file && !o) throw Object.assign(new Error('This project has no such video'), { code: 404 });
  const inner = b.rel != null ? resolveInFilm(p, b.rel) : null;
  if (b.rel != null && (!inner || !(isInside(inner, p.path) || (p.outDir && isInside(inner, p.outDir))))) throw Object.assign(new Error('Only files inside this film can be shown'), { code: 403 });
  const target = o ? o.path : inner || (p.groupFiles ? path.dirname(p.outputs[0]?.path || p.path) : p.path);
  if (!allowedFile(target) || !fs.existsSync(target)) throw Object.assign(new Error('This folder cannot be opened (outside TakeLoop\'s folders, or missing)'), { code: 403 });
  const select = !!o || !!inner;
  if (!process.env.TAKELOOP_NO_WINDOW) await reveal(target, { select });
  return { ok: true, path: target, select };
});
// ---------- a film's Files tab: its files grouped, sizes, "changed recently", and janitor's leftovers for it.
// The walk is async and yields; a second request within a few seconds shares the same answer.
const filesCache = new Map();
// janitor's list, waited for at most 1.5 s; while it is being counted again (it is kept for a minute and walking %TEMP%
// can take a while) the last list from the past 10 minutes answers: its ids stay valid, the cleanup run checks each item
let lastCands = null;
async function candidatesSoon() {
  const fresh = await Promise.race([findCandidates().then(list => { lastCands = { at: Date.now(), list }; return list; }).catch(() => []), new Promise(r => setTimeout(() => r(null), 1500))]);
  return fresh || (lastCands && Date.now() - lastCands.at < 10 * 60e3 ? lastCands.list : null);
}
route('GET', '/api/project/:id/files', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const hit = filesCache.get(id);
  if (hit && (hit.pending || Date.now() - hit.at < 5000) && !url.searchParams.get('fresh')) return hit.pending || hit.value;
  const pending = (async () => {
    // janitor's list for this film; the page asks again while it is being prepared
    const cand = await candidatesSoon();
    const sessions = config().agentActivity !== false ? activity.sessions().filter(x => x.film?.id === id) : [];
    const RANK = { working: 0, waiting: 1, idle: 2 };
    const session = sessions.sort((a, b) => (RANK[a.state] ?? 3) - (RANK[b.state] ?? 3) || (b.lastActivityAt || 0) - (a.lastActivityAt || 0))[0] || null;
    const rule = changedRule(session);
    const versions = readJson(path.join(filmMetaDir(p.path), 'versions.json'), []);
    const r = await listFilmFiles(p, { candidates: cand ? cand.filter(c => c.project === id) : null, since: rule.since, versions: Array.isArray(versions) ? versions : [] });
    return { id, title: p.title || p.name, path: p.path, label: shortPath(p.path), group: !!p.group, changedRule: rule, busy: busyProjects().find(b => b.project === id)?.reason || null, ...r };
  })();
  filesCache.set(id, { pending });
  try { const value = await pending; filesCache.set(id, { at: Date.now(), value }); return value; }
  catch (e) { filesCache.delete(id); throw e; }
});
// ---------- Skills: the agents' skill folders (read-only) and which films used each skill (a background index of the
// agents' transcripts in data/skill-usage.json; never built on a request path, never while "Show agent activity" is off)
const skills = createSkills();
const skillUsage = createSkillUsage({ file: path.join(DATA_DIR, 'skill-usage.json'), enabled: () => config().agentActivity !== false,
  busy: () => jobs.busy() || (guardState().renders || []).length > 0, onDone: r => { if (r.files) broadcast('skills', { at: r.at }); } });
const usageRun = opts => { skillUsage.run(opts).catch(e => console.error('skill usage:', e.message)); };
// Startup stays light (both used to start within 25 s and slowed the first minutes): the Skills page loads the list and
// brings the index up to date itself (GET /api/skills). In the background the list is warmed a minute after the startup
// scan; the index only takes in new bytes every 5 minutes while a window listens, and its very first build (gigabytes
// of transcripts on a busy PC) waits for the Skills page or 15 minutes of uptime, then reads slowly.
const STARTED = Date.now();
setTimeout(() => { scanSettled().then(() => skills.all()).catch(() => { }); }, 60e3).unref();
setInterval(() => {
  if (!clients.size || config().agentActivity === false) return;
  skillUsage.load().then(() => { const st = skillUsage.stats(); if (st.ready) usageRun(); else if (Date.now() - STARTED > 15 * 60e3) usageRun({ pauseMs: 40 }); }).catch(() => { });
}, 5 * 60e3).unref();
function skillUsageOf(name) {
  const st = skillUsage.stats(), on = config().agentActivity !== false;
  if (!on || !st.ready) return null;
  const a = skillUsage.aggregate(index().projects, String(index().at || '')).get(String(name).toLowerCase());
  return a ? { last: a.last, uses: a.uses, sessions: a.sessions, outside: a.outside, filmsCount: a.films.length, films: a.films.slice(0, 40) } : { last: 0, uses: 0, sessions: 0, outside: 0, filmsCount: 0, films: [] };
}
// sessions working or waiting now that loaded a skill (server/activity.js)
function skillsInUse() {
  const by = new Map();
  if (config().agentActivity === false) return by;
  for (const x of activity.sessions()) {
    if (x.state !== 'working' && x.state !== 'waiting') continue;
    for (const k of x.skills || []) { const n = bareName(k).toLowerCase(); (by.get(n) || by.set(n, []).get(n)).push({ agent: x.agent, agentName: x.agentName, title: x.title, state: x.state, film: x.film ? { id: x.film.id, title: x.film.title } : null }); }
  }
  return by;
}
const skillsUsageState = () => { const st = skillUsage.stats(); return { enabled: config().agentActivity !== false, ready: st.ready, running: st.running, done: st.done || 0, total: st.total || 0, lastRun: st.lastRun }; };
function skillParams(agent, name) {
  let n; try { n = decodeURIComponent(name); } catch { n = null; }
  if (!SKILL_AGENTS[agent] || !n || n.length > 200) throw Object.assign(new Error('No such skill'), { code: 404 });
  return n;
}
async function skillOf(agent, name) {
  const s = await skills.find(agent, skillParams(agent, name));
  if (!s) throw Object.assign(new Error('No such skill'), { code: 404 });
  return s;
}
route('GET', '/api/skills', async () => {
  await skillUsage.load();   // the saved index answers at once; new sessions are added by the run below
  const st = skillUsage.stats();
  if (config().agentActivity !== false && !st.running && (!st.lastRun || Date.now() - st.lastRun.at > 60e3)) usageRun();   // in the background
  const c = await skills.all(), inUse = skillsInUse();
  return { at: c.at, buildMs: c.ms, roots: c.roots.map(r => ({ ...r, label: SKILL_AGENTS[r.agent], short: shortPath(r.dir) })), usage: skillsUsageState(),
    skills: skills.rows(c).map(r => ({ ...r, usage: skillUsageOf(r.name), inUse: inUse.get(r.name.toLowerCase()) || [] })) };
});
route('GET', '/api/skills/:agent/:name', async (req, url, { agent, name }) => {
  await skillUsage.load();
  const s = await skillOf(agent, name);
  const c = await skills.all(), row = skills.rows(c).find(r => r.name.toLowerCase() === s.name.toLowerCase());
  const t = await skills.tree(s);
  return { name: s.name, agent: s.agent, label: SKILL_AGENTS[s.agent], dir: s.dir, short: shortPath(s.dir), where: s.where, description: s.description, version: s.version,
    files: s.files, size: s.size, copies: row?.agents || [], differs: !!row?.differs, tree: t.entries, treeCapped: t.capped,
    usage: skillUsageOf(s.name), usageState: skillsUsageState(), inUse: skillsInUse().get(s.name.toLowerCase()) || [] };
});
route('GET', '/api/skills/:agent/:name/file', async (req, url, { agent, name }) => skills.file(await skillOf(agent, name), url.searchParams.get('path') || ''));
// "Open folder" / "Open in editor" (SKILL.md with its default app): the path is the server's own, never the client's
route('POST', '/api/skills/:agent/:name/open', async (req, url, { agent, name }) => {
  const s = await skillOf(agent, name), { what } = await readBody(req);
  if (what === 'folder') return openFile(s.dir, 'folder');
  if (what === 'editor') return openFile(await skills.resolve(s, 'SKILL.md'), 'text');
  throw Object.assign(new Error('unknown action'), { code: 400 });
});
// ---------- removing a project from the Projects page
// "Remove from list": hidden (config.hiddenProjects), no file touched, back from Settings → Hidden projects
route('POST', '/api/project/:id/hide', (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const list = (config().hiddenProjects || []).filter(h => h.key !== hideKey(p));
  list.push({ key: hideKey(p), name: p.title || p.name, path: p.path + (p.group ? ' · ' + p.group : ''), at: new Date().toISOString() });
  saveConfig({ hiddenProjects: list }); dropProject(id);
  return { ok: true };
});
route('GET', '/api/hidden', () => config().hiddenProjects || []);
route('POST', '/api/hidden/restore', async (req) => {
  const { key } = await readBody(req);
  saveConfig({ hiddenProjects: (config().hiddenProjects || []).filter(h => h.key !== key) });
  scan().catch(() => { }); return { ok: true };
});
// "Delete folder": the project's folder (a 3D scene: also its out\<scene>; loose files: just those files) to the Recycle Bin.
// Never a configured root itself or anything outside one, never while it renders or is queued.
route('POST', '/api/project/:id/delete-folder', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const roots = config().roots.map(r => r.path);
  const targets = p.group ? p.groupFiles.map(f => path.join(p.path, f)) : [p.path, ...(p.studio && p.outDir && fs.existsSync(p.outDir) ? [p.outDir] : [])];
  for (const t of targets) {
    if (!roots.some(r => isInside(t, r)) || roots.some(r => norm(r) === norm(t))) throw Object.assign(new Error('This folder cannot be deleted: it is one of TakeLoop\'s folders itself, or outside them.'), { code: 403 });
  }
  if (jobs.list().some(j => j.project === id && ['queued', 'running'].includes(j.state))) throw Object.assign(new Error('This project is rendering or queued; try again when it is done.'), { code: 409 });
  const why = busyWhy(p); if (why) throw Object.assign(new Error('Cannot delete right now: ' + why + '.'), { code: 409 });
  if (cleanStatus()?.state === 'running') throw Object.assign(new Error('A cleanup is running; try again when it is done.'), { code: 409 });
  const res = await recyclePaths(targets.map(t => ({ path: t, size: p.group ? 0 : (p.sizes?.total || 0) })));
  const bad = res.filter(r => !r.ok);
  if (bad.length < res.length) dropProject(id);
  return { ok: !bad.length, results: res, error: bad[0]?.error || null };
});
route('GET', '/api/renders', () => rendersPayload(true));
route('POST', '/api/renders/cmd', async (req) => {
  const { action, rootPid } = await readBody(req);
  if (!['pause', 'resume', 'kill', 'pauseAll', 'resumeAll', 'slow', 'normal'].includes(action)) throw Object.assign(new Error('unknown command'), { code: 400 });
  return guardCommand(action, rootPid);
});
// settings + the running temporary override; a manual change ends the override (the user decided)
route('GET', '/api/guard/settings', async () => ({ ...(await guardSettings()), ramTotalMB: Math.round(os.totalmem() / 1048576), cores: os.cpus().length, temp: readJson(path.join(DATA_DIR, 'guard-temp.json')) }));
route('POST', '/api/guard/settings', async (req) => { const b = await readBody(req); try { fs.unlinkSync(path.join(DATA_DIR, 'guard-temp.json')); } catch { } return saveGuardSettings(b); });
route('GET', '/api/disk', async () => {
  const c = await findCandidates(), s = index();
  const totals = s.projects.reduce((t, p) => { for (const [k, v] of Object.entries(p.sizes || {})) t[k] = (t[k] || 0) + v; return t; }, {});
  return { rules: RULES, candidates: c, totals, projects: summary(c), busy: busyProjects(), clean: cleanStatus(), archiveDir: config().archiveDir, archiveOk: fs.existsSync(path.parse(config().archiveDir).root) };
});
// a cleaning run goes in the background (one at a time); progress and the result come as SSE 'clean'
route('POST', '/api/disk/clean', async (req) => { const { ids } = await readBody(req); return startClean(ids); });
// slow-save reports from the review player (data\perf.jsonl, last ~500 lines kept) with free RAM and renders at that moment
route('POST', '/api/perf', async (req) => {
  const b = await readBody(req), f = path.join(DATA_DIR, 'perf.jsonl'), g = guardState();
  const line = JSON.stringify({ at: new Date().toISOString(), ...b, freeRamMB: Math.round(os.freemem() / 1048576), renders: (g.renders || []).length, jobs: jobs.busy() }) + '\n';
  try { const old = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).slice(-499).join('\n') + '\n' : ''; fs.writeFileSync(f, old + line); } catch { }
  return { ok: true };
});
route('GET', '/api/disk/clean', () => cleanStatus() || { state: 'none' });
// ---------- render leftovers: TakeLoop looks by itself and asks (server/leftovers.js; the banner is ui/leftovers.js).
// Nothing moves before the user clicks "Clean now" (or cleans from the Cleanup page after "Review").
configureJanitor({ linkGoes: ciktilar.linkGoes, skillDirs: () => skillRoots().map(r => r.dir) });   // honest freed sizes, never-list
const sizeText = b => b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : Math.round(b / 1048576) + ' MB';
const leftovers = createLeftovers({
  candidates: fresh => findCandidates(!!fresh), rules: PROMPT_RULES, startClean, config, readJson, writeJson, file: path.join(DATA_DIR, 'leftover-prompt.json'),
  busy: () => jobs.busy() ? 'a render is running or queued' : (guardState().renders || []).length ? 'a render is running' : cleanStatus()?.state === 'running' ? 'a cleanup is running' : index().scanning ? 'a scan is running' : null,
  onChange: st => broadcast('leftovers', st),
  // no TakeLoop window open: a desktop notification once per set (it only informs; the banner waits for the next window)
  notify: pr => { if (!clients.size) outputsApi.notifyWindows(`Render leftovers: ${sizeText(pr.freed)} in ${pr.projects} project${pr.projects === 1 ? '' : 's'}`, 'Open TakeLoop to review them. Nothing is removed until you click.'); },
});
const lookForLeftovers = why => { leftovers.check(why).catch(e => console.error('leftovers:', e.message)); };
// after the first scan settled (not in the startup rush: the cleanup list is warmed right after it, this only reads it)
let firstLook = false;
onScan(ev => { if (ev.phase !== 'done') return; if (!firstLook) { firstLook = true; setTimeout(() => lookForLeftovers('start'), 20e3).unref(); } else setTimeout(() => leftovers.recheck().catch(() => { }), 1000).unref(); });
jobs.onJob(ev => { if (ev.type === 'done') setTimeout(() => lookForLeftovers('render'), AFTER_RENDER_MS).unref(); });
setInterval(() => lookForLeftovers('interval'), EVERY_MS).unref();
route('GET', '/api/leftovers', (req, url) => url.searchParams.get('summary') ? leftovers.peek() : leftovers.state());
route('POST', '/api/leftovers/check', () => leftovers.check('manual', { fresh: true }));
route('POST', '/api/leftovers/later', async (req) => { const { key } = await readBody(req); return leftovers.later(key); });
route('POST', '/api/leftovers/clean', async (req) => { const { key } = await readBody(req); return leftovers.clean(key); });
// ---------- TakeLoop updates for git-clone installs (server/updates.js; the strip at the top is ui/updates.js)
const updates = createUpdates({ dir: HUB_DIR, dataDir: DATA_DIR, config, enabled: process.env.TAKELOOP_UPDATES !== 'off', run: gitRunner(), listening: () => clients.size > 0,
  busy: auto => jobs.busy() ? 'a render is running or queued' : (guardState().renders || []).length ? 'a render is running' : cleanStatus()?.state === 'running' ? 'a cleanup is running' : check.busy() || exportPack.busy() ? 'a check or export is running' : auto && channel.waitCount() ? 'an agent is waiting' : null,
  onChange: st => broadcast('update', st), launch: () => launchSelfUpdate({ dir: HUB_DIR, dataDir: DATA_DIR }), log: m => console.error(m) });
route('GET', '/api/update', () => updates.state());
route('POST', '/api/update/check', () => updates.check('manual'));
route('POST', '/api/update/run', () => updates.run());
route('POST', '/api/update/later', () => updates.later());
onClean(st => { broadcast('clean', st); if (st.state === 'done') { finish.invalidate(); finish.afterRun(st).catch(() => { }); ciktilar.afterClean(st.results).catch(() => { }); scan().catch(() => { }); } });
// ---------- "Finish film": what a finished film no longer needs (server/finish.js), reviewed in a dialog, then one cleanup run
const finish = createFinish({
  projects: () => index().projects, project, busyWhy, roots: () => config().roots.map(r => r.path), skillDirs: () => skillRoots().map(r => r.dir),
  linkGoes: ciktilar.linkGoes, startCleanItems,
  setStatus: async (id, status) => { const p = project(id); const file = projectMetaPath(p); writeJson(file, normalizeMeta({ ...readMeta(file, {}), status, updated: new Date().toISOString() })); await rescanProject(id); },
  onList: () => broadcast('finish-list', {}),
});
onScan(ev => { if (ev.type === 'project') finish.invalidate(ev.id); });   // (otherwise a changed film is told by its signature)
route('GET', '/api/project/:id/finish', async (req, url, { id }) => ({ rules: FINISH_RULES, archiveDir: config().archiveDir, ...(await finish.classify(id, { fresh: !!url.searchParams.get('fresh') })) }));
route('POST', '/api/project/:id/finish', async (req, url, { id }) => { const b = await readBody(req); return finish.start([{ id, ids: b.ids, optional: b.optional }]); });
route('GET', '/api/finish', () => ({ rules: FINISH_RULES, ...finish.list() }));
route('POST', '/api/finish', async (req) => { const b = await readBody(req); if (!Array.isArray(b.films) || !b.films.length) throw Object.assign(new Error('No films chosen'), { code: 400 }); return finish.start(b.films); });
// after every scan: each project's newest final in the outputs folder (the first scan fills it)
onScan(ev => { if (ev.phase === 'done') try { ciktilar.sync(); } catch (e) { console.error('ciktilar sync:', e.message); } });
// what agents and renders are doing now; a cold first read answers after at most 1.5 s and the rest follows as SSE 'activity'
route('GET', '/api/activity', async () => {
  if (Date.now() - activityAt > 3000) await Promise.race([refreshActivity(), new Promise(r => setTimeout(r, 1500))]).catch(() => { });
  return { ...activityPayload(), reader: activity.stats() };
});
route('GET', '/api/config', async () => ({ ...config(), workspace: baseDir(), capabilities: capabilities(), discovered: discoverRoots(), tools: TOOLS, example: example.info(), integrations: await integrations() }));
example.routes(route, readBody, () => scan());
// brand kits and templates (server/brands.js, server/templates.js); an edited brand reloads the open previews of its films
brands.routes(route, readBody, { reveal, onChanged: name => { for (const p of index().projects) if (!p.group && p.path && readMeta(projectMetaPath(p), {}).brand === name) broadcast('live-changed', { project: p.id, files: ['brand.json'] }); } });
templates.routes(route, readBody, { project, projects: () => index().projects, rescan: () => scan(), shoot: (p, s, o) => hfshot.shoot(p, s, o), setPort: port => hfshot.setHubPort(port) });
// batches: a template + CSV rows → one film per row, rendered one at a time as a queue group (server/batch.js)
batches.routes(route, readBody, { project, jobs, reveal, rescan: () => scan(), emit: ev => broadcast('batch', ev), onJob: fn => jobs.onJob(fn) });
route('POST', '/api/config', async (req) => { const body = await readBody(req); const c = saveConfig(body); scan().catch(() => { }); if ('hyperframes' in body) clearRuntimeCache(); if ('agentActivity' in body) refreshActivity().catch(() => { });
  if (['autoCleanPrompt', 'chunkDays', 'autoCleanMinMB'].some(k => k in body)) scanSettled().then(() => new Promise(r => setTimeout(r, 1500))).then(() => lookForLeftovers('settings'));   // the banner follows the switch
  return c; });
// render encoders this PC can use (one tiny test encode each, cached in data/encoders.json; ?refresh=1 probes again)
route('GET', '/api/encoders', async (req, url) => ({ ...(await detectEncoders({ ffmpeg: TOOLS.ffmpeg, cacheFile: path.join(DATA_DIR, 'encoders.json'), refresh: url.searchParams.get('refresh') === '1' })), chosen: config().render?.encoder || 'auto', labels: ENC_LABELS }));
notesApi.routes(route, readBody);
const dictate = createDictation({ settings: () => config().dictation, dataDir: DATA_DIR, ffmpeg: TOOLS.ffmpeg, log: m => console.log('TakeLoop: ' + m) });
dictate.routes(route);   // POST /api/dictate (a recording → its text), GET /api/dictate/status
// voice-overs and captions (server/voice, server/captions.js): word timings share the dictation worker and its queue
const voice = createVoice({ settings: () => config().voice, dataDir: DATA_DIR, dictate, brandsDir: () => brands.brandsDir(), roots: () => [baseDir()], log: m => console.log('TakeLoop: ' + m) });
voice.routes(route, readBody, { project, onCaptions: pid => broadcast('captions', { project: pid }) });
sound.routes(route, project);
outputsApi.routes(route, readBody);
ciktilar.routes(route);
layersApi.routes(route);
scenesApi.routes(route, readBody);
edit2d.routes(route, readBody);
soundEdit.routes(route, readBody);
// Phase 9 sound: sources (Openverse, local folders, library, Earshot), tl_sound jobs, the mastered mix (sound-hub.js)
const soundHub = createSoundHub({ project, config, baseDir, dataDir: DATA_DIR, brandsDir: () => brands.brandsDir(), tools: TOOLS, broadcast, sfxDir: path.join(DATA_DIR, 'sfx-lib'),
  addNote: async (p, text) => { const n = await notesApi.add(p, { t: 0, kind: 'sound', text, file: 'sound/beats.json' }); notesApi.noteChanged(p, n); return n; } });
soundHub.routes(route, readBody);
sound.setMasterBuilder(p => soundHub.ensureFresh(p));
jobs.setSoundMaster(p => soundHub.ensureFresh(p));

// D4 asset library (server/assets.js): <workspace>/assets with tags, licence records and free stock search; the stock
// sites' keys live in data/asset-secrets.json (never in config.json, never in an answer)
const assetSecrets = createSecrets(DATA_DIR, 'asset-secrets.json');
const assets = createAssets({ assetsDir: () => path.join(baseDir(), 'assets'), dataDir: DATA_DIR, run: runCmd, ffmpeg: () => TOOLS.ffmpeg, secrets: assetSecrets, recordSource,
  settings: () => ({ nonCommercial: config().sound?.nonCommercial === true }), brandsDir: () => brands.brandsDir() });
assetRoutes(route, readBody, { assets, project, secrets: assetSecrets, onChanged: () => broadcast('assets', {}) });

// E2 review bundles (server/share.js): a static folder (+ zip) people open without TakeLoop; their review-comments.json
// comes back as notes labelled as external reviewer text. Bundles go where the film's export packs go.
const shareDeps = {
  notes: notesApi.list, versions: notesApi.versions, metaDir: notesApi.vhDir,
  parentDir: async p => { const r = p.path ? sessionRootOf(p.path, config().roots) : null; return r ? path.join(r, '_exports') : outputsDir(); },
  addNote: async (p, body) => { const n = await notesApi.add(p, body); notesApi.noteChanged(p, n, { by: 'reviewer' }); return n; },
};
const needFilm = id => { const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 }); return p; };
route('POST', '/api/project/:id/share', async (req, url, { id }) => {
  const p = needFilm(id); if (p.group) throw Object.assign(new Error('A video group has no film folder to share from'), { code: 400 });
  const b = await readBody(req);
  return share.buildBundle(p, { version: b.version, zip: b.zip === true, endpoint: b.endpoint || null }, shareDeps);
});
route('GET', '/api/project/:id/shares', (req, url, { id }) => share.sharesOf(needFilm(id), notesApi.vhDir).slice().reverse());
route('POST', '/api/project/:id/share/reveal', async (req, url, { id }) => {   // "Show folder": only a bundle this film wrote
  const s = share.sharesOf(needFilm(id), notesApi.vhDir).at(-1); if (!s?.dir || !fs.existsSync(s.dir)) throw Object.assign(new Error('No review bundle for this film'), { code: 404 });
  if (!process.env.TAKELOOP_NO_WINDOW) await reveal(s.dir);
  return { ok: true, dir: s.dir };
});
// { text } (the file's content, from the page) or { file } (a path, from tl_share_import): a .json of at most 512 KB
route('POST', '/api/project/:id/share/import', async (req, url, { id }) => {
  const p = needFilm(id), b = await readBody(req);
  let text = typeof b.text === 'string' ? b.text : null;
  if (text == null && typeof b.file === 'string' && b.file) {
    const f = path.resolve(b.file);
    if (!/\.json$/i.test(f)) throw Object.assign(new Error('Give the review-comments.json file'), { code: 400 });
    let st; try { st = fs.statSync(f); } catch { throw Object.assign(new Error('No such file: ' + b.file), { code: 404 }); }
    if (!st.isFile() || st.size > share.LIMITS.fileBytes) throw Object.assign(new Error(`Not a review-comments.json (at most ${share.LIMITS.fileBytes / 1024} KB)`), { code: 400 });
    text = fs.readFileSync(f, 'utf8');
  }
  if (text == null) throw Object.assign(new Error('import needs the file (text or file)'), { code: 400 });
  const r = await share.importComments(p, text, shareDeps);
  setNoteCounts(p.id, notesApi.list(p));
  return r;
});

// E3 time and cost per film (server/film-stats.js): agent time from the activity reader's derived facts, render minutes
// from finished jobs, disk use from the scan, assets / sounds / notes from the film's own files
const filmStats = createFilmStats({ file: path.join(DATA_DIR, 'film-stats.json') });
jobs.onJob(ev => { if (ev.type === 'done') filmStats.noteJob(ev.job); });
// the film's files are read only when the 15 s cache has no answer; the CSV of every film lists the jobs once
const statsOf = (p, fresh = false, jobList = null) => filmStats.stats(p, () => ({ jobs: jobList || jobs.list(), notes: p.group ? [] : notesApi.list(p), versions: p.group ? [] : notesApi.versions(p), metaDir: p.group ? null : notesApi.vhDir, brand: p.group ? null : filmBrandName(readMeta(projectMetaPath(p), {})) }), { fresh });
const sendCsv = (res, name, text) => { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }); res.end('\uFEFF' + text); };
const csvName = s => String(s || 'film').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'film';
route('GET', '/api/project/:id/stats', (req, url, { id }) => statsOf(needFilm(id), url.searchParams.get('fresh') === '1'));
route('GET', '/api/project/:id/stats.csv', (req, url, { id }, res) => { const p = needFilm(id); sendCsv(res, `${csvName(p.title || p.name)}-time-and-cost.csv`, toCsv([statsOf(p)])); });
route('GET', '/api/stats.csv', (req, url, params, res) => { sendCsv(res, 'films-time-and-cost.csv', (() => { const jl = jobs.list(); return toCsv(index().projects.filter(p => !p.group && p.path).map(p => statsOf(p, false, jl))); })()); });

// C4 style memory (server/style-memory.js): closed notes → <workspace>/style-memory.json → STYLE.md (general + per brand)
const styleMemory = createStyleMemory({ file: () => path.join(baseDir(), 'style-memory.json'), styleDir: () => path.join(baseDir(), 'style'), enabled: () => config().styleMemory !== false });
notesApi.onClosed((p, list) => { styleMemory.record(p, list, p.group || !p.path ? null : filmBrandName(readMeta(projectMetaPath(p), {}))); });
route('GET', '/api/style-memory', () => ({ enabled: config().styleMemory !== false, lines: styleMemory.list(), file: path.join(baseDir(), 'style-memory.json'), style: styleMemory.styleText(null, 20000) }));
route('GET', '/api/style-memory/style', (req, url) => { const b = (url.searchParams.get('brand') || '').trim().toLowerCase(); return { enabled: config().styleMemory !== false, ...styleMemory.styleText(/^[a-z0-9][a-z0-9-]{0,47}$/.test(b) ? b : null) }; });
route('POST', '/api/style-memory/line/:lid', async (req, url, { lid }) => styleMemory.update(lid, (await readBody(req)).text));
route('POST', '/api/style-memory/line/:lid/delete', (req, url, { lid }) => styleMemory.remove(lid));
route('POST', '/api/style-memory/rebuild', () => styleMemory.rebuild());
jobs.routes(route, readBody);
media.routes(route, allowedFile);
media.onProxy(ev => broadcast('proxy', ev));
notesApi.onNote(ev => broadcast('note', ev));
// the agent channel (server/channel.js): plan, questions, "Send to agent" and tl_wait's long-polls
channel.routes(route, readBody, { project, fileFor: p => live.liveCapable(p) ? '~live' : (p.latest || null), fps: p => p.render?.fps || null });
// every video an agent makes opens here (server/autoopen.js; the Claude Code hook posts to /api/auto-open)
// it shows the film the same way as /api/show (TakeLoop's own desktop window when chosen); `auto` lets an open page that has
// a note being written turn the jump into a "New video ready" toast
autoOpen.routes(route, readBody, { show: async (hash, info) => (await showPage(hash, { auto: { film: String(info?.film || '').slice(0, 200) } })).how });
// the Stop button (server/stop.js): kept until the agent's next tool call; an open tl_wait returns at once
const stopStore = stopApi.routes(route, readBody, { index, interrupt: channel.interrupt, markerFile: path.join(DATA_DIR, 'agent-stop.json'), onStop: r => { broadcast('agent-stop', { session: r.session, project: r.project }); nudge.mark(); } });
// notes sent while no tl_wait listens: the Claude Code hook tells the session that owns the film (server/nudge.js)
const stoppedLately = st => st.state === 'pending' || (st.state === 'stopped' && Date.now() - (st.deliveredAt || 0) < stopApi.STOP_TTL_MS);
const activityOn = () => config().agentActivity !== false;
const nudge = nudgeApi.createNudge({
  file: path.join(DATA_DIR, 'agent-bindings.json'), markerFile: path.join(DATA_DIR, 'agent-inbox.json'),
  films: () => (index().projects || []).filter(p => !p.group && p.path),
  pendingOf: p => { const u = channel.undelivered(p); return { count: u.length, seq: u.reduce((m, i) => Math.max(m, +i.id || 0), 0) }; },
  activityFilm: s => activityOn() ? activity.sessions().find(x => x.id === s && x.film)?.film.id || null : null,
  activitySessions: () => activityOn() ? activity.sessions().filter(x => x.film && x.agent === 'claude').map(x => x.id) : [],
  stopped: (session, film) => stoppedLately(stopStore.status({ session })) || stoppedLately(stopStore.status({ project: film })),
  waiting: id => !!channel.waitingOn(id),
});
nudgeApi.routes(route, readBody, { index, nudge, cli: `node "${path.join(HUB_DIR, 'server', 'cli.js').replace(/\\/g, '/')}"` });
channel.onChannel(ev => { broadcast('channel', ev); if (ev.what === 'inbox' || ev.what === 'wait') nudge.mark(); if (ev.what === 'wait' && clients.size) refreshActivity().catch(() => { }); });
setTimeout(() => { try { notesApi.resumePending(index().projects); } catch (e) { console.error('[notes] resume:', e.message); } }, 8000);

// the narration's text with timings (timeline row, captions)
route('GET', '/api/project/:id/transcript', (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  return transcript(p);
});

// show a page to the user (Claude's tl_live): an open TakeLoop window jumps there, otherwise a window opens (TakeLoop's
// own desktop window when installed and chosen, else a browser app window: server/window.js). An open desktop window is
// also brought to the front (its single-instance lock takes the second launch; no second window opens).
// `how` stays window | opened | none (tools.js reads it); `via` says desktop or browser.
route('POST', '/api/show', async (req) => {
  // { focus: true } without a hash (tl_open): open TakeLoop or bring it to the front, keeping the page it shows
  const { hash, focus } = await readBody(req);
  if (!(focus === true && hash == null) && (typeof hash !== 'string' || !/^#\/[\w\-/~%.]*$/.test(hash))) throw Object.assign(new Error('invalid page'), { code: 400 });
  return showPage(hash || '');
});
// /api/show and auto-open (server/autoopen.js). Open pages get 'navigate' (a page with a note being written shows a toast
// instead: ui/app.js); the desktop window then only comes to the front (--keep-page: desktop/hub-link.js launchPage), so its
// page is never replaced under a note either. auto: {film} marks an auto-opened video for that toast.
async function showPage(hash, { auto = null } = {}) {
  if (process.env.TAKELOOP_GUARD !== 'off') ensureGuard().catch(() => { });
  const url = `http://127.0.0.1:${port}/${hash || ''}`, opts = { config: config(), hubDir: HUB_DIR };
  if (clients.size) {
    if (hash) broadcast('navigate', { hash, ...(auto ? { auto: true, film: auto.film || '' } : {}) });
    const front = !process.env.TAKELOOP_NO_WINDOW && chooseWindow(opts).use === 'desktop';
    if (front) openTakeLoop(url, { ...opts, extraArgs: ['--keep-page'] }).catch(e => console.error('[show] desktop window:', e.message));
    return { ok: true, how: 'window', ...(front ? { via: 'desktop' } : {}) };
  }
  if (process.env.TAKELOOP_NO_WINDOW) return { ok: true, how: 'none' };
  const r = await openTakeLoop(url, opts);
  return { ok: true, how: r.how === 'none' ? 'none' : 'opened', via: r.window, ...(r.reason ? { reason: r.reason } : {}) };
}

// tl_check (server/check.js): the agent's self-check of a film before the user watches it; never a render. POST runs
// one (one at a time on this hub; the headless shots open this same hub, so it learns the port first), GET gives the last.
// A finished check tells open Review tabs ('check'); a mix it rebuilt tells open players ('live-audio', as liveMix does).
// A check whose caller gave up waiting (the agent's tool call timed out) is kept for 10 minutes and answers the next
// identical POST once, so the agent's retry gets that result instead of starting the whole check again.
const undeliveredChecks = new Map();
route('POST', '/api/project/:id/check', async (req, url, { id }, res) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const b = await readBody(req);
  const platform = typeof b.platform === 'string' && b.platform.trim() ? b.platform.trim() : null;
  const format = typeof b.format === 'string' && b.format.trim() ? b.format.trim().toLowerCase() : null, key = p.id + '|' + (platform || '') + '|' + (format || '');
  let kept = undeliveredChecks.get(key); undeliveredChecks.delete(key);
  if (kept && Date.now() - kept.t >= 10 * 60e3) kept = null;
  // the film changed since that check ran: it no longer answers, run a fresh one
  if (kept) { let info = null; try { info = await live.liveInfo(p, { format }); } catch { } if ((info?.revision ?? null) !== (kept.r?.film?.revision ?? null)) kept = null; }
  if (kept) return { ...kept.r, late: true };
  hfshot.setHubPort(req?.socket?.localPort);
  const r = await check.runCheck(p, { platform, format, onRebuilt: () => broadcast('live-audio', { project: p.id }) });
  // handlers sharing one runCheck resume in the order they began waiting: a retry that got the result clears what an
  // earlier, abandoned caller kept, so the next call runs a fresh check
  if (res?.destroyed || req?.socket?.destroyed) undeliveredChecks.set(key, { r, t: Date.now() }); else undeliveredChecks.delete(key);
  return r;
});
check.onCheck((pid, r) => broadcast('check', { project: pid, at: r?.at || null }));

// tl_export / "Export…" (server/export.js): a finished film → <outputs>/<date>/<title>/ (one MP4 per platform preset,
// cover, captions, caption.md, CREDITS.md, export.json). POST starts one (or joins this film's running one) and answers
// at once; GET ?wait=N long-polls its state. One export at a time, never an ffmpeg step beside a render.
// ?project=<id>: that film's defaults (a film with formats also gets the preset of each format's shape)
route('GET', '/api/export/presets', (req, url) => { const p = url.searchParams.get('project') ? project(url.searchParams.get('project')) : null; return { presets: exportPack.loadPresets(), defaults: p ? exportPack.defaultPresetsOf(p) : exportPack.DEFAULT_PRESETS }; });
const exportView = st => st && (({ argKey, reqKey, manifest, ...rest }) => ({ ...rest, manifest: manifest || null, text: exportPack.exportText(st) }))(st);
route('POST', '/api/project/:id/export', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const b = await readBody(req);
  const presets = Array.isArray(b.presets) ? b.presets.filter(x => typeof x === 'string') : null;
  const version = b.version == null || b.version === '' ? null : +b.version;
  if (version != null && !Number.isInteger(version)) throw Object.assign(new Error('version must be a version number'), { code: 400 });
  const cover = b.cover && isFinite(+b.cover.t) ? { t: +b.cover.t } : null;
  hfshot.setHubPort(req?.socket?.localPort);   // a HyperFrames cover is shot from this hub's live page
  return exportView(exportPack.markDelivered(exportPack.startExport(p, { presets, version, cover })));
});
route('GET', '/api/project/:id/export', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const end = Date.now() + Math.min(100, Math.max(0, +(url.searchParams.get('wait') || 0))) * 1000;
  let st = exportPack.status(p.id);
  while (st && ['queued', 'running'].includes(st.state) && Date.now() < end) { await new Promise(r => setTimeout(r, 500)); st = exportPack.status(p.id); }
  if (!st) return { none: true, project: id };
  return exportView(exportPack.markDelivered(st));
});
route('POST', '/api/project/:id/export/reveal', async (req, url, { id }) => {   // "Show folder": only the folder this film's export wrote
  const st = exportPack.status(id); if (!st?.dir || !fs.existsSync(st.dir)) throw Object.assign(new Error('No export folder for this film'), { code: 404 });
  if (!process.env.TAKELOOP_NO_WINDOW) await reveal(st.dir);
  return { ok: true, dir: st.dir };
});
exportPack.onExport(st => broadcast('export', { project: st.project, state: st.state, step: st.step, dir: st.dir }));
route('GET', '/api/project/:id/check', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  return (await check.lastCheck(p)) || { none: true, project: id };
});

// live preview (no render): what to play for a project; open players hear about code changes
route('GET', '/api/project/:id/live', async (req, url, { id }) => {
  const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 });
  const info = await live.liveInfo(p, { format: url.searchParams.get('format') });   // format: G1 (server/formats.js)
  if (info.ok && !url.searchParams.get('probe')) { live.watch(p, ev => { broadcast('live-changed', ev); liveMixAfterEdit(ev.project); }); liveMix(p, info); }   // a HyperFrames film's sound: (re)built in the background
  return info;
});
// HyperFrames sound (live.startLiveMix): built when a player asks for the film, rebuilt when its code changes (a sound
// edit in the composition); a rebuilt mix tells open players to load it again ('live-audio', no page reload)
const liveMix = (p, info) => live.startLiveMix(p, info, { onRebuilt: () => broadcast('live-audio', { project: p.id }) });
function liveMixAfterEdit(id) {
  const p = project(id); if (!p || p.filmType !== 'hyperframes') return;
  live.liveInfo(p).then(info => { if (info.ok) liveMix(p, info); }).catch(() => { });
}

// HyperFrames films: the bridge and the runtime the hub injects into their root page (live.serve). The runtime is the
// film's own (?p=<id> on the injected tag, else the page's Referer or vhlive cookie, else the newest copy on this PC).
const hfProject = (req, url) => {
  const id = url.searchParams.get('p') || ((req.headers.referer || '').match(/\/live\/([0-9a-f]{12})\//) || [])[1] || ((req.headers.cookie || '').match(/(?:^|;\s*)vhlive=([0-9a-f]{12})/) || [])[1];
  return id ? project(id) : null;
};
route('GET', '/__tl/hf-bridge.js', (req, url, _, res) => live.serveHf(req, res, 'bridge', null));
route('GET', '/__tl/hf-runtime.js', (req, url, _, res) => live.serveHf(req, res, 'runtime', hfProject(req, url)));

route('GET', '/api/events', (req, url, _, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  res.write(`event: hello\ndata: ${JSON.stringify({ v: uiVersion })}\n\n`); clients.add(res);  req.on('close', () => { clients.delete(res); lastUse = Date.now(); });   // the 2 min count from the window closing
  softScan(30e3);   // a TakeLoop window opened: pick up projects other chats made meanwhile
  if (!GUARD_OFF) ensureGuard().catch(() => { });
});

// ---------- new projects show up by themselves: rescan when a window opens or comes back to the front,
// every 10 min while one is open, and when Claude asks about a folder (see /api/project). A full scan takes ~7 s.
function softScan(maxAgeMs) {
  const at = index().at, t = typeof at === 'number' ? at : Date.parse(at || 0) || 0;
  if (index().scanning || Date.now() - t < maxAgeMs) return false;
  scan({ soft: true }).catch(() => { }); return true;   // only changed projects are walked again (scan.js)
}
setInterval(() => { if (clients.size) softScan(9 * 60e3); }, 60e3);

// ---------- a temporary render-protection override ("just this time", data/guard-temp.json): put the saved settings back once it expired
const TEMP_FILE = path.join(DATA_DIR, 'guard-temp.json');
async function checkGuardTemp(force = false) {
  const t = readJson(TEMP_FILE);
  if (!t?.until || (!force && Date.now() < Date.parse(t.until))) return false;
  try { await saveGuardSettings(t.restore || {}); fs.unlinkSync(TEMP_FILE); console.log('TakeLoop: the temporary render setting ended, the previous settings are back.'); return true; } catch { return false; }
}
// POST {hours}: full power until then (keeps the settings from before the first override); {cancel:true}: restore now
route('POST', '/api/guard/temp', async (req) => {
  const b = await readBody(req);
  if (b.cancel) { await checkGuardTemp(true); return { ok: true }; }
  const hours = Math.max(0.25, Math.min(24, +b.hours || 2));
  const old = readJson(TEMP_FILE), cur = await guardSettings();
  const restore = old?.restore || { CapActive: cur.CapActive, CapIdle: cur.CapIdle, LowPrio: !!cur.LowPrio };
  const until = new Date(Date.now() + hours * 3600e3).toISOString();
  writeJson(TEMP_FILE, { reason: 'Renders page: temporary full power', until, restore });
  await saveGuardSettings({ CapActive: 100, CapIdle: 100, LowPrio: false });
  return { ok: true, until };
});
checkGuardTemp(); setInterval(checkGuardTemp, 60e3).unref();

// ---------- run only while used: no TakeLoop window, no agent waiting in tl_wait, no render, no queued work for 2 min → the hub closes (render protection with it).
// The agents' tl_* tools start the hub again when needed.
// "Start with Windows" on = the user wants them always running, so nothing closes.
const IDLE_MS = (+process.env.TAKELOOP_IDLE_SEC || 120) * 1000;
const GUARD_OFF = process.env.TAKELOOP_GUARD === 'off';   // test instances: never start or stop render protection
let lastUse = Date.now(), startupCache = { at: 0, on: false };
async function alwaysOn() {
  if (Date.now() - startupCache.at > 60e3) { try { startupCache = { at: Date.now(), on: !!(await guardSettings()).Startup }; } catch { } }
  return startupCache.on;
}
setInterval(async () => {
  const g = guardState();
  if (clients.size || channel.waitCount() || jobs.busy() || cleanStatus()?.state === 'running' || notesApi.busyPictures() || hfshot.busy() || check.busy() || exportPack.busy() || voice.busy() || dictate.busy() || media.makingCopies() || index().scanning || (!GUARD_OFF && g.running && (g.renders || []).length)) { lastUse = Date.now(); return; }
  if (Date.now() - lastUse < IDLE_MS || await alwaysOn()) return;
  console.log('TakeLoop: not in use, closing together with the render protection.');
  if (!GUARD_OFF) await quitGuard().catch(() => { });
  process.exit(0);
}, 20e3).unref();
// "Start with Windows" (node scripts/install.mjs open --server at log-in): the hub stays on, so the render protection runs from the start
if (!GUARD_OFF) alwaysOn().then(on => { if (on) ensureGuard().catch(() => { }); }).catch(() => { });

// only this PC's own pages and tools: a page on another website (or a DNS name pointed at 127.0.0.1) must not drive
// the hub — its job queue can run commands. Claude's MCP tools and scripts send no Origin/Sec-Fetch-Site.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
function foreign(req) {
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  if (!LOOPBACK.has(host)) return 'host';
  const sfs = req.headers['sec-fetch-site'];
  if (sfs && sfs !== 'same-origin' && sfs !== 'none') return 'site';
  const origin = req.headers.origin;
  if (origin && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    let o = null; try { o = new URL(origin); } catch { }
    if (!o || !LOOPBACK.has(o.hostname.toLowerCase().replace(/^\[(.*)\]$/, '[$1]')) || String(o.port || '80') !== String(server.address()?.port)) return 'origin';
  }
  return null;
}
const server = http.createServer(async (req, res) => {
  const why = foreign(req);
  if (why) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('TakeLoop: only TakeLoop windows and tools on this computer may use this server (' + why + ')'); }
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname !== '/api/ping') lastUse = Date.now();   // a keep-alive ping is not a use
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.re); if (!m) continue;
      const out = await r.fn(req, url, m.groups || {}, res);
      if (out !== undefined && !res.headersSent) send(res, 200, out);
      return;
    }
    if (req.method !== 'GET') return send(res, 404, { error: 'not found' });
    // a film page for live preview: /live/<project id>/<file>; absolute URLs from such a page land here via its Referer
    if (url.pathname.startsWith('/live/')) {
      const [, , pid, ...rest] = url.pathname.split('/'), lp = project(pid);
      if (!lp) return send(res, 404, { error: 'not found' });
      return live.serve(req, res, lp, rest.join('/'));
    }
    // (browsers don't always send a Referer for module imports, so the cookie set by /live/<id>/... decides too)
    const ref = (req.headers.referer || '').match(/\/live\/([0-9a-f]{12})\//) || (req.headers.cookie || '').match(/(?:^|;\s*)vhlive=([0-9a-f]{12})/);
    if (ref && !fs.existsSync(path.join(UI, decodeURIComponent(url.pathname)))) { const lp = project(ref[1]); if (lp && fs.existsSync(path.join(lp.studio || lp.path, decodeURIComponent(url.pathname)))) return live.serve(req, res, lp, url.pathname.slice(1)); }
    // static UI
    let f = path.join(UI, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!isInside(f, UI) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(UI, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] ||'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
  } catch (e) {
    if (!res.headersSent) send(res, e.code && e.code >= 400 && e.code < 600 ? e.code : 500, { error: String(e.message || e) });
  }
});

const port = +(process.env.TAKELOOP_PORT || config().port || BRAND.port);
server.on('error', e => { if (e.code === 'EADDRINUSE') { console.error(`TakeLoop is already running (port ${port}).`); process.exit(0); } throw e; });
server.listen(port, '127.0.0.1', () => {
  console.log(`TakeLoop: http://127.0.0.1:${port}`);
  if (!index().at || index().projects.length === 0) scan().catch(e => console.error('scan:', e.message)); else scan().catch(() => { });
  if (process.env.TAKELOOP_JOBS !== 'off') jobs.resume();   // test instances never pick up the real render queue
  updates.start();   // a background git fetch (git clones only; TAKELOOP_UPDATES=off never fetches)
});
