#!/usr/bin/env node
// TakeLoop's Claude Code hook (setup adds it with --auto-open yes; scripts/claude-hook.mjs):
//  - PostToolUse on Bash|Write|Edit|MultiEdit: when the agent just made or changed a video, tell the local TakeLoop hub,
//    which registers it and opens the film (POST /api/auto-open, server/autoopen.js). Cheap first: most tool calls leave
//    after one regular expression; the network gets 1.5 s at most.
//  - PreToolUse on every tool: when the user pressed Stop in TakeLoop for this session (server/stop.js), print the hook
//    answer that stops Claude Code (once). The hub gets 300 ms; no hub = allow. A tl_* call that names a film (MCP or the
//    CLI through the shell) also tells the hub this session works on that film (server/nudge.js).
//  - Stop / UserPromptSubmit / PostToolUse: notes the user sent from TakeLoop while no tl_wait listens are told to the
//    session that owns the film (Stop: block once with "call tl_wait"; otherwise added context). Each is told once.
// Silent otherwise: prints nothing, always exits 0, never starts the hub. No dependencies; never imports server code.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const INSTALL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VIDEO_RE = /\.(mp4|mov|webm|mkv)$/i;   // the same videos as server/autoopen.js and the scanner
export const RECENT_MS = 120e3;
// a command that may write a video: ffmpeg, a render script or CLI, a slideshow builder…
export const VIDEO_CMD = /\b(ffmpeg|render|hyperframes|remotion|melt|make\.mjs)\b/i;
// what render scripts write on the way to the film (never a version)
export function isIntermediate(file) {
  const name = path.basename(String(file)), r = '/' + String(file).replace(/\\/g, '/').toLowerCase();
  return /^c_\d{3,}\.\w+$/i.test(name) || /\.tmp\.\w+$/i.test(name) || /^(part\d*|seg_.+|(preview|video)_silent)\.\w+$/i.test(name)
    || /\/chunks[^/]*\//.test(r) || /\/render\/tmp\/|\/\.render\/|\/node_modules\//.test(r);
}

// the words of a shell command, quotes removed (enough to find file names)
export function words(command) {
  const out = []; const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g; let m;
  while ((m = re.exec(String(command)))) out.push(m[1] != null ? m[1].replace(/\\(["\\])/g, '$1') : m[2] != null ? m[2] : m[3]);
  return out;
}
// video files a command names as outputs (ffmpeg inputs after -i are left out), resolved against its folder
export function outputsOf(command, cwd, win = process.platform === 'win32') {
  let base = cwd || process.cwd();
  const cd = /^\s*(?:cd|pushd|Set-Location|sl)\s+(?:-Path\s+)?(?:"([^"]+)"|'([^']+)'|(\S+))\s*(?:&&|;)/i.exec(String(command));
  if (cd) { const to = path.resolve(base, winPath(cd[1] || cd[2] || cd[3], win)); if (fs.existsSync(to)) base = to; }
  const w = words(command), files = [];
  for (let i = 0; i < w.length; i++) {
    if (w[i] === '-i') { i++; continue; }
    let t = w[i].replace(/[;&|)>]+$/, '').replace(/^[(<>]+/, '');
    const eq = /^-{1,2}[\w-]+=(.+)$/.exec(t); if (eq) t = eq[1];
    if (VIDEO_RE.test(t) && !/^[a-z]+:\/\//i.test(t)) files.push(path.resolve(base, winPath(t, win)));
  }
  return { base, files };
}
// Git Bash / MSYS spells C:\x as /c/x; on Windows path.resolve would read it as a folder on the current drive
export const winPath = (p, win = process.platform === 'win32') => win ? String(p).replace(/^\/([a-zA-Z])(?=\/|$)/, (_, d) => d.toUpperCase() + ':') : String(p);
// video files changed in the last RECENT_MS under dir: at most `depth` folders deep and `max` entries looked at
export function recentVideos(dir, { now = Date.now(), depth = 3, max = 2000, since = RECENT_MS } = {}) {
  const found = []; let seen = 0; const stack = [[dir, 0]];
  while (stack.length && seen < max) {
    const [d, lvl] = stack.pop(); let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (++seen > max) break;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (lvl < depth && !e.name.startsWith('.') && !/^(node_modules|chunks.*|tmp|profiles?|chrome-profile)$/i.test(e.name)) stack.push([p, lvl + 1]); continue; }
      if (!e.isFile() || !VIDEO_RE.test(e.name) || isIntermediate(p)) continue;
      try { const st = fs.statSync(p); if (now - st.mtimeMs <= since && st.size > 0) found.push({ file: p, mtime: st.mtimeMs }); } catch { }
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime);
}
const fresh = (f, now) => { try { const st = fs.statSync(f); return st.isFile() && st.size > 0 && now - st.mtimeMs <= RECENT_MS; } catch { return false; } };
const inside = (c, p) => { const a = path.resolve(c).toLowerCase(), b = path.resolve(p).toLowerCase(); return a === b || a.startsWith(b + path.sep); };
// TakeLoop's own program folder (its examples, templates, UI) is never a film to open. Neither is a developer's scratch
// folder (a `.test-tmp` anywhere: test hubs, worktrees, agents testing TakeLoop itself), so tests and workflows never
// land in the real install's catalog. Only this hook's own `.test-tmp` is allowed (its unit tests use it).
const SCRATCH = /[\\/]\.test-tmp([\\/]|$)/i;
const ownFile = (f, install) => (inside(f, install) && !inside(f, path.join(install, '.test-tmp')))
  || (SCRATCH.test(path.resolve(f)) && !inside(f, path.join(INSTALL, '.test-tmp')));

// a render.js alone says little (web apps, report generators and game tools have one too): its folder is a video project
// only when the script talks about frames on the way to a film (puppeteer, ffmpeg, chunks, renderOut), the folder's
// index.html is a film page (renderOut, data-composition-id) or package.json depends on HyperFrames or Remotion.
// Reads at most 2 MB per file and never throws (the hook stays silent).
const VIDEO_SCRIPT = /\b(puppeteer|ffmpeg|chunks|renderOut)\b/i, FILM_PAGE = /\brenderOut\b|data-composition-id/, VIDEO_DEPS = /^(@?hyperframes|@hyperframes\/.+|remotion|@remotion\/.+)$/i;
const readSmall = f => { try { const st = fs.statSync(f); return st.isFile() && st.size < 2 << 20 ? fs.readFileSync(f, 'utf8') : ''; } catch { return ''; } };
export function videoProject(dir, scriptText = null) {
  const script = typeof scriptText === 'string' && scriptText ? scriptText : readSmall(path.join(dir, 'render.js')) || readSmall(path.join(dir, 'render.mjs'));
  if (VIDEO_SCRIPT.test(script)) return true;
  if (FILM_PAGE.test(readSmall(path.join(dir, 'index.html')))) return true;
  let pkg = null; try { pkg = JSON.parse(readSmall(path.join(dir, 'package.json')).replace(/^\uFEFF/, '') || 'null'); } catch { }
  return !!pkg && typeof pkg === 'object' && ['dependencies', 'devDependencies', 'peerDependencies'].some(k => pkg[k] && typeof pkg[k] === 'object' && Object.keys(pkg[k]).some(n => VIDEO_DEPS.test(n)));
}

// what the tool call did to a video: { kind: 'video', file, path } | { kind: 'code', path } | null
export function detect(payload, { now = Date.now(), install = INSTALL } = {}) {
  if (!payload || typeof payload !== 'object') return null;
  const tool = payload.tool_name, input = payload.tool_input || {}, cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
  if (tool === 'Bash' || tool === 'PowerShell') {
    const cmd = typeof input.command === 'string' ? input.command : '';
    if (!cmd || !VIDEO_CMD.test(cmd) || payload.tool_response?.interrupted) return null;
    const { base, files } = outputsOf(cmd, cwd);
    let pick = files.filter(f => !isIntermediate(f) && fresh(f, now)).map(f => ({ file: f, mtime: fs.statSync(f).mtimeMs })).sort((a, b) => b.mtime - a.mtime)[0];
    pick ||= recentVideos(base, { now })[0];
    if (!pick || ownFile(pick.file, install)) return null;
    return { kind: 'video', file: pick.file, path: path.dirname(pick.file) };
  }
  if (['Write', 'Edit', 'MultiEdit'].includes(tool)) {
    const fp = typeof input.file_path === 'string' ? input.file_path : '';
    if (!fp || !path.isAbsolute(fp) || ownFile(fp, install)) return null;
    const name = path.basename(fp);
    if (/^render\.m?js$/i.test(name)) return videoProject(path.dirname(fp), typeof input.content === 'string' ? input.content : null) ? { kind: 'code', path: path.dirname(fp) } : null;
    if (!/^index\.html?$/i.test(name)) return null;
    let text = typeof input.content === 'string' ? input.content : '';
    if (!/data-composition-id/.test(text)) { try { const st = fs.statSync(fp); if (st.size < 2 << 20) text = fs.readFileSync(fp, 'utf8'); } catch { } }
    return /data-composition-id/.test(text) ? { kind: 'code', path: path.dirname(fp) } : null;
  }
  return null;
}

// TakeLoop's local settings: { port, autoOpen } (env TAKELOOP_PORT wins; default 7810)
export function settings(env = process.env, install = INSTALL) {
  let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(env.TAKELOOP_DATA_DIR || path.join(install, 'data'), 'config.json'), 'utf8').replace(/^\uFEFF/, '')) || {}; } catch { }
  const port = +(env.TAKELOOP_PORT || cfg.port || 7810);
  return { port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 7810, autoOpen: cfg.autoOpen !== false };
}

export async function notify(found, payload, { env = process.env, fetchFn = fetch, timeoutMs = 1500 } = {}) {
  const s = settings(env); if (!s.autoOpen) return null;
  const body = { path: found.path, ...(found.file ? { file: found.file } : {}), kind: found.kind, session: typeof payload.session_id === 'string' ? payload.session_id : null, cwd: payload.cwd || null };
  try {
    const r = await fetchFn(`http://127.0.0.1:${s.port}/api/auto-open`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? await r.json().catch(() => ({})) : null;
  } catch { return null; }   // the hub is not running (or slow): nothing to do
}

function readStdin(ms = 1000) {
  return new Promise(resolve => {
    let data = ''; const done = () => resolve(data);
    const t = setTimeout(done, ms); t.unref?.();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', c => { data += c; if (data.length > 8 << 20) { clearTimeout(t); done(); } });
    process.stdin.on('end', () => { clearTimeout(t); done(); });
    process.stdin.on('error', () => { clearTimeout(t); done(); });
  });
}

// ---------- the Stop button (server/stop.js): before each tool call (PreToolUse), is a stop pending for this session?
export const STOP_REASON = 'Stopped from TakeLoop';
// the hook answer that stops Claude Code: `continue: false` ends the turn (the user sees stopReason); the PreToolUse
// decision blocks this tool call and tells the agent why, for Claude Code versions that only honour the decision
export const stopOutput = text => ({ continue: false, stopReason: STOP_REASON, suppressOutput: true,
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: text || 'STOPPED by the user in TakeLoop: stop working on this and end your turn with one sentence.' } });
// the hub lists pending stops in <data>/agent-stop.json (server/stop.js): no file, or nothing for this session (a film-only
// stop may still concern it), means no request to the hub at all
export function stopMaybe(session, env = process.env, install = INSTALL, now = Date.now()) {
  let j = null; try { j = JSON.parse(fs.readFileSync(path.join(env.TAKELOOP_DATA_DIR || path.join(install, 'data'), 'agent-stop.json'), 'utf8')); } catch { return false; }
  return (Array.isArray(j?.pending) ? j.pending : []).some(r => now - (+r.at || 0) < 10 * 60e3 && (!r.session || r.session === session));
}
export async function checkStop(payload, { env = process.env, fetchFn = fetch, timeoutMs = 300 } = {}) {
  const session = typeof payload?.session_id === 'string' ? payload.session_id : '';
  if (!session || !stopMaybe(session, env)) return null;
  const { port } = settings(env), cwd = typeof payload.cwd === 'string' ? payload.cwd : '';
  try {
    // taking the stop changes state: a POST (GET /api/agent/stop only reads)
    const r = await fetchFn(`http://127.0.0.1:${port}/api/agent/stop/take`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session, via: 'hook', ...(cwd ? { cwd } : {}) }), signal: AbortSignal.timeout(timeoutMs) });
    const j = r.ok ? await r.json().catch(() => null) : null;
    return j?.pending ? stopOutput(j.text) : null;
  } catch { return null; }   // no hub or too slow: never block
}

// ---------- notes waiting for this session (server/nudge.js)
// the film a tl_* call names: an MCP call's project, or `… cli.js tl_x "{\"project\":…}"` through the shell
const TL_MCP = /^mcp__takeloop__tl_\w+$/;
export function boundFilm(payload) {
  const name = String(payload?.tool_name || ''), input = payload?.tool_input || {};
  if (TL_MCP.test(name)) return typeof input.project === 'string' && input.project.trim() ? input.project.trim() : null;
  if (!/^(Bash|PowerShell)$/.test(name) || typeof input.command !== 'string' || !/cli\.js["']?\s+tl_\w+/.test(input.command)) return null;
  const m = /project\\*["']?\s*:\s*\\*["']((?:(?!\\*["']).)+)/.exec(input.command);
  return m ? m[1].replace(/\\\\/g, '\\') : null;
}
export async function bindFilm(payload, { env = process.env, fetchFn = fetch, timeoutMs = 300 } = {}) {
  const project = boundFilm(payload), session = typeof payload?.session_id === 'string' ? payload.session_id : '';
  if (!project || !session) return false;
  try {
    const r = await fetchFn(`http://127.0.0.1:${settings(env).port}/api/agent/bind`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session, project, cwd: typeof payload.cwd === 'string' ? payload.cwd : null }), signal: AbortSignal.timeout(timeoutMs) });
    return r.ok;
  } catch { return false; }
}
// the hub lists the sessions it has something to tell in <data>/agent-inbox.json: not listed = no request at all
export function inboxMaybe(session, env = process.env, install = INSTALL) {
  let j = null; try { j = JSON.parse(fs.readFileSync(path.join(env.TAKELOOP_DATA_DIR || path.join(install, 'data'), 'agent-inbox.json'), 'utf8')); } catch { return false; }
  return Array.isArray(j?.sessions) && j.sessions.includes(session);
}
// the hook answer for this event, or null. Stop: block the end of the turn once (never again while Claude Code is already
// continuing because of a Stop hook); the others add context the agent reads.
export function nudgeOutput(event, text) {
  if (!text) return null;
  if (event === 'Stop') return { decision: 'block', reason: text };
  if (event === 'UserPromptSubmit' || event === 'PostToolUse') return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
  return null;
}
export async function checkInbox(payload, { env = process.env, fetchFn = fetch, timeoutMs = 400 } = {}) {
  const event = payload?.hook_event_name, session = typeof payload?.session_id === 'string' ? payload.session_id : '';
  if (!session || !['Stop', 'UserPromptSubmit', 'PostToolUse'].includes(event)) return null;
  if (event === 'Stop' && payload.stop_hook_active) return null;
  if (!inboxMaybe(session, env)) return null;
  try {
    const r = await fetchFn(`http://127.0.0.1:${settings(env).port}/api/agent/inbox/take`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session, event }), signal: AbortSignal.timeout(timeoutMs) });
    const j = r.ok ? await r.json().catch(() => null) : null;
    return nudgeOutput(event, j?.text || null);
  } catch { return null; }
}

export async function main({ write = s => new Promise(r => process.stdout.write(s, r)) } = {}) {
  try {
    const text = await readStdin(); let payload = null; try { payload = JSON.parse(text); } catch { return; }
    const event = payload?.hook_event_name;
    if (event === 'Stop' || event === 'UserPromptSubmit') { const out = await checkInbox(payload); if (out) await write(JSON.stringify(out)); return; }
    // Claude Code names the event in every hook input; a payload without it and without a tool result is a PreToolUse
    if (event === 'PreToolUse' || (payload && !event && !('tool_response' in payload))) {
      const out = await checkStop(payload); if (out) { await write(JSON.stringify(out)); return; }
      await bindFilm(payload); return;
    }
    const found = detect(payload); if (found) await notify(found, payload);
    const out = await checkInbox(payload); if (out) await write(JSON.stringify(out));
  } catch { }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  setTimeout(() => process.exit(0), 4000).unref();
  process.on('uncaughtException', () => process.exit(0)); process.on('unhandledRejection', () => process.exit(0));
  main().finally(() => process.exit(0));
}
