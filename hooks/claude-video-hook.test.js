import '../server/test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { VIDEO_RE, words, outputsOf, recentVideos, detect, videoProject, isIntermediate, settings, notify, checkStop, stopOutput, stopMaybe, winPath } from './claude-video-hook.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '..'), HOOK = path.join(HERE, 'claude-video-hook.mjs');
const tmp = () => { const d = path.join(ROOT, '.test-tmp', 'hook-' + randomUUID()); fs.mkdirSync(d, { recursive: true }); return d; };
const put = (f, t = 'x') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); return f; };
const age = (f, ms) => { const t = new Date(Date.now() - ms); fs.utimesSync(f, t, t); };
// a port nothing listens on ("no hub"): never a fixed one another hub could be using
const deadPort = () => new Promise(r => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => r(p)); }); });

test('command parsing: quoted words, output paths, ffmpeg inputs left out, cd prefix, -o=', () => {
  assert.deepEqual(words(`ffmpeg -i "my in.mp4" 'b c.mov' out.webm`), ['ffmpeg', '-i', 'my in.mp4', 'b c.mov', 'out.webm']);
  const base = path.resolve('/films/a');
  let r = outputsOf('ffmpeg -y -i in.mp4 -vf scale=1280:-2 "out dir/final.mp4"', base);
  assert.deepEqual(r.files, [path.resolve(base, 'out dir/final.mp4')]);
  const b = tmp();
  r = outputsOf(`cd "${b}" && npx hyperframes render --output=renders/v2.mp4`, base);
  assert.equal(r.base, b); assert.deepEqual(r.files, [path.join(b, 'renders', 'v2.mp4')]);
  assert.equal(outputsOf('cd "/no/such/folder" && ffmpeg -i a out.mp4', base).base, base, 'a cd target that does not exist: the payload cwd');
  r = outputsOf(`Set-Location "${b}"; ffmpeg -i a.mov final.mp4`, base); assert.equal(r.base, b);
  r = outputsOf('npx remotion render src/index.ts Main out/video.mov; echo done', base); assert.deepEqual(r.files, [path.resolve(base, 'out/video.mov')]);
  assert.deepEqual(outputsOf('curl -o x.mp4 https://e.com/a.mp4', base).files, [path.resolve(base, 'x.mp4')]);
  assert.deepEqual(outputsOf('ffmpeg -i in.mp4 -c copy out.mkv', base).files, [path.resolve(base, 'out.mkv')], 'mkv like the hub (autoopen.js, scan.js)');
  assert.ok(VIDEO_RE.test('x.MKV'));
});

test('Git Bash (MSYS) paths on Windows: /c/x is C:\\x', () => {
  assert.equal(winPath('/c/Users/me/film/out.mp4', true), 'C:/Users/me/film/out.mp4');
  assert.equal(winPath('/d', true), 'D:'); assert.equal(winPath('/home/me/x.mp4', true), '/home/me/x.mp4'); assert.equal(winPath('/c/x', false), '/c/x');
  if (process.platform !== 'win32') return;
  const d = tmp(), msys = '/' + d[0].toLowerCase() + d.slice(2).replace(/\\/g, '/');
  const r = outputsOf(`cd "${msys}" && ffmpeg -y -i in.mov ${msys}/out.mp4`, 'D:\\elsewhere', true);
  assert.equal(r.base.toLowerCase(), d.toLowerCase()); assert.deepEqual(r.files.map(f => f.toLowerCase()), [path.join(d, 'out.mp4').toLowerCase()]);
  put(path.join(d, 'out.mp4'));
  assert.equal(detect({ tool_name: 'PowerShell', tool_input: { command: `ffmpeg -i in.mov "${msys}/out.mp4"` }, cwd: d }, { install: path.join(d, 'nowhere') })?.file.toLowerCase(), path.join(d, 'out.mp4').toLowerCase());
});

test('intermediate render files never count', () => {
  for (const f of ['/f/c_0001.mp4', '/f/x.tmp.mp4', '/f/part3.mp4', '/f/video_silent.mp4', '/f/chunks/a.mp4', '/f/render/tmp/a.mp4', '/f/node_modules/a.mp4']) assert.equal(isIntermediate(f), true, f);
  assert.equal(isIntermediate('/f/out/final_v2.mp4'), false);
});

test('Bash: a fresh output named in the command wins; else the newest fresh video in the folder; old or missing files do nothing', () => {
  const d = tmp(), now = Date.now();
  put(path.join(d, 'in.mp4')); age(path.join(d, 'in.mp4'), 3600e3);
  const out = put(path.join(d, 'out.mp4'));
  assert.deepEqual(detect({ tool_name: 'Bash', tool_input: { command: 'ffmpeg -i in.mp4 out.mp4' }, cwd: d }, { now, install: path.join(d, 'nowhere') }), { kind: 'video', file: out, path: d });
  // the command names no output: scan the folder
  const deep = put(path.join(d, 'renders', 'v3.mp4'));
  age(out, 600e3);
  assert.equal(detect({ tool_name: 'Bash', tool_input: { command: 'node render.js' }, cwd: d }, { now, install: path.join(d, 'nowhere') }).file, deep);
  age(deep, 600e3);
  assert.equal(detect({ tool_name: 'Bash', tool_input: { command: 'node render.js' }, cwd: d }, { now, install: path.join(d, 'nowhere') }), null, 'nothing fresh');
  assert.equal(detect({ tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: d }), null, 'not a video command');
  assert.equal(detect({ tool_name: 'Bash', tool_input: { command: 'ffmpeg -i a.mp4 b.mp4' }, tool_response: { interrupted: true }, cwd: d }), null);
  // a video inside TakeLoop's own install is never reported
  const own = put(path.join(d, 'inst', 'x.mp4'));
  assert.equal(detect({ tool_name: 'Bash', tool_input: { command: 'ffmpeg -i a x.mp4' }, cwd: path.dirname(own) }, { now, install: path.join(d, 'inst') }), null);
});

test('folder scan is bounded: depth 3 and at most max entries; dot folders and node_modules are skipped', () => {
  const d = tmp();
  put(path.join(d, 'a', 'b', 'c', 'ok.mp4'));                // depth 3: found
  put(path.join(d, 'a', 'b', 'c', 'd', 'too-deep.mp4'));     // depth 4: not
  put(path.join(d, '.git', 'x.mp4')); put(path.join(d, 'node_modules', 'y.mp4'));
  assert.deepEqual(recentVideos(d).map(v => path.basename(v.file)), ['ok.mp4']);
  const many = tmp(); for (let i = 0; i < 50; i++) put(path.join(many, `f${String(i).padStart(2, '0')}.txt`));
  put(path.join(many, 'zz.mp4'));
  assert.equal(recentVideos(many, { max: 10 }).length, 0, 'stops after max entries');
  assert.equal(recentVideos(many, { max: 100 }).length, 1);
});

test('Write/Edit: a HyperFrames index.html (data-composition-id) or a render.js is code; other files are not', () => {
  const d = tmp(), none = path.join(d, 'nowhere');
  assert.deepEqual(detect({ tool_name: 'Write', tool_input: { file_path: path.join(d, 'index.html'), content: '<div data-composition-id="main">' } }, { install: none }), { kind: 'code', path: d });
  const f = put(path.join(d, 'b', 'index.html'), '<div id="root" data-composition-id="x"></div>');
  assert.deepEqual(detect({ tool_name: 'Edit', tool_input: { file_path: f, old_string: 'a', new_string: 'b' } }, { install: none }), { kind: 'code', path: path.dirname(f) });
  assert.equal(detect({ tool_name: 'Write', tool_input: { file_path: path.join(d, 'index.html'), content: '<h1>site</h1>' } }, { install: none }), null);
  put(path.join(d, 'render.js'), "const puppeteer = require('puppeteer');");
  assert.deepEqual(detect({ tool_name: 'MultiEdit', tool_input: { file_path: path.join(d, 'render.js') } }, { install: none }), { kind: 'code', path: d });
  assert.equal(detect({ tool_name: 'Write', tool_input: { file_path: path.join(d, 'app.js') } }, { install: none }), null);
  assert.equal(detect({ tool_name: 'Read', tool_input: { file_path: path.join(d, 'render.js') } }, { install: none }), null);
});

test('settings: TAKELOOP_PORT wins, then config.json, then 7810; autoOpen off stops before any request', async () => {
  const d = tmp(); put(path.join(d, 'config.json'), JSON.stringify({ port: 7798, autoOpen: false }));
  assert.deepEqual(settings({ TAKELOOP_DATA_DIR: d }), { port: 7798, autoOpen: false });
  assert.equal(settings({ TAKELOOP_DATA_DIR: d, TAKELOOP_PORT: '7797' }).port, 7797);
  assert.equal(settings({ TAKELOOP_DATA_DIR: path.join(d, 'none') }).port, 7810);
  let called = false;
  assert.equal(await notify({ kind: 'code', path: d }, {}, { env: { TAKELOOP_DATA_DIR: d, TAKELOOP_PORT: '7797' }, fetchFn: async () => { called = true; } }), null);
  assert.equal(called, false);
});

test('the script posts the payload to /api/auto-open, prints nothing and exits 0; with no hub it exits 0 quickly', async () => {
  const d = tmp(), data = tmp(); put(path.join(d, 'out.mp4'));
  const got = [];
  const server = http.createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { got.push({ url: req.url, body: JSON.parse(b) }); res.end('{"ok":true}'); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = String(server.address().port);
  try {
    const payload = JSON.stringify({ session_id: 's1', tool_name: 'Bash', tool_input: { command: 'ffmpeg -i a.mov out.mp4' }, tool_response: { stdout: '' }, cwd: d });
    const child = spawn(process.execPath, [HOOK], { env: { ...process.env, TAKELOOP_PORT: port, TAKELOOP_DATA_DIR: data } });
    let out = ''; child.stdout.on('data', c => out += c); child.stdin.end(payload);
    const code = await new Promise(r => child.on('exit', r));
    assert.equal(code, 0); assert.equal(out, '');
    assert.equal(got.length, 1); assert.equal(got[0].url, '/api/auto-open');
    assert.deepEqual(got[0].body, { path: d, file: path.join(d, 'out.mp4'), kind: 'video', session: 's1', cwd: d });
  } finally { server.close(); }
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ffmpeg -i a out.mp4' }, cwd: d }), env: { ...process.env, TAKELOOP_PORT: await deadPort(), TAKELOOP_DATA_DIR: data }, encoding: 'utf8' });
  assert.equal(r.status, 0); assert.equal(r.stdout, ''); assert.ok(Date.now() - t0 < 3000);
  const bad = spawnSync(process.execPath, [HOOK], { input: 'not json', env: { ...process.env, TAKELOOP_PORT: await deadPort(), TAKELOOP_DATA_DIR: data }, encoding: 'utf8' });
  assert.equal(bad.status, 0); assert.equal(bad.stdout, '');
});

test('Stop (PreToolUse): a pending stop prints the stop answer once; none or no hub prints nothing; always exit 0', async () => {
  const env = { TAKELOOP_PORT: '7798', TAKELOOP_DATA_DIR: tmp() };
  const out = stopOutput('STOPPED by the user in TakeLoop: x');
  assert.equal(out.continue, false); assert.equal(out.stopReason, 'Stopped from TakeLoop');
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse'); assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  let asked = '';
  const never = async () => { throw new Error('must not ask the hub'); };
  assert.equal(await checkStop({ session_id: 's1' }, { env, fetchFn: never }), null, 'no marker file: no request at all');
  const marker = path.join(env.TAKELOOP_DATA_DIR, 'agent-stop.json'), mark = pending => fs.writeFileSync(marker, JSON.stringify({ pending }));
  mark([{ session: 'other', at: Date.now() }]); assert.equal(await checkStop({ session_id: 's1' }, { env, fetchFn: never }), null, 'a stop for another session only');
  mark([{ session: 's1', at: Date.now() - 11 * 60e3 }]); assert.equal(await checkStop({ session_id: 's1' }, { env, fetchFn: never }), null, 'expired');
  mark([{ session: null, project: 'p', at: Date.now() }]); assert.equal(stopMaybe('s1', env), true, 'a film-only stop may concern any session: ask');
  mark([{ session: 's1', at: Date.now() }]);
  let opts = null;
  assert.deepEqual(await checkStop({ session_id: 's1', cwd: '/f' }, { env, fetchFn: async (u, o) => { asked = u; opts = o; return { ok: true, json: async () => ({ pending: true, text: 'T' }) }; } }), stopOutput('T'));
  assert.equal(asked, 'http://127.0.0.1:7798/api/agent/stop/take', 'taking the stop is a POST (GET only reads)');
  assert.equal(opts.method, 'POST'); assert.deepEqual(JSON.parse(opts.body), { session: 's1', via: 'hook', cwd: '/f' });
  assert.equal(await checkStop({ session_id: 's1' }, { env, fetchFn: async () => ({ ok: true, json: async () => ({ pending: false }) }) }), null);
  assert.equal(await checkStop({ session_id: 's1' }, { env, fetchFn: async () => { throw new Error('ECONNREFUSED'); } }), null);
  assert.equal(await checkStop({}, { env, fetchFn: async () => { throw new Error('must not ask'); } }), null, 'no session: nothing to ask');
  // the script against a hub with one pending stop for session s9
  let pending = true; const asks = [];
  mark([{ session: 's9', at: Date.now() }]);
  const server = http.createServer((req, res) => { asks.push(req.method + ' ' + req.url); const r = { pending, text: 'STOPPED by the user in TakeLoop: stop.' }; if (req.method === 'POST' && req.url === '/api/agent/stop/take') pending = false; res.end(JSON.stringify(r)); });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); env.TAKELOOP_PORT = String(server.address().port);
  const run = () => new Promise(resolve => {
    const c = spawn(process.execPath, [HOOK], { env: { ...process.env, ...env } }); let o = '';
    c.stdout.on('data', d => o += d); c.on('exit', code => resolve({ code, o }));
    c.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's9', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: process.cwd() }));
  });
  try {
    const first = await run(); assert.equal(first.code, 0); assert.deepEqual(JSON.parse(first.o), stopOutput('STOPPED by the user in TakeLoop: stop.'));
    const second = await run(); assert.equal(second.code, 0); assert.equal(second.o, '', 'delivered once, then the agent may go on');
    assert.equal(asks.length, 2);
  } finally { server.close(); }
  const t0 = Date.now(), down = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's9', tool_name: 'Read' }), env: { ...process.env, TAKELOOP_PORT: await deadPort(), TAKELOOP_DATA_DIR: env.TAKELOOP_DATA_DIR }, encoding: 'utf8' });
  assert.equal(down.status, 0); assert.equal(down.stdout, ''); assert.ok(Date.now() - t0 < 3000);
});

test("render.js counts only in a video project: a web app's render.js is left alone", () => {
  const none = path.join(tmp(), 'nowhere'), code = dir => ({ kind: 'code', path: dir });
  // the script itself: puppeteer / ffmpeg / chunks / renderOut (Write carries the content; Edit is read from disk)
  const a = tmp();
  assert.deepEqual(detect({ tool_name: 'Write', tool_input: { file_path: path.join(a, 'render.js'), content: 'spawn("ffmpeg", args)' } }, { install: none }), code(a));
  const b = tmp(); put(path.join(b, 'render.js'), 'for (const c of chunks) await shoot(c);');
  assert.deepEqual(detect({ tool_name: 'Edit', tool_input: { file_path: path.join(b, 'render.js'), old_string: 'x', new_string: 'y' } }, { install: none }), code(b));
  // the folder: a film page next to it, or HyperFrames / Remotion in package.json
  const c = tmp(); put(path.join(c, 'render.js'), 'module.exports = 1'); put(path.join(c, 'index.html'), '<script>window.renderOut = () => {}</script>');
  assert.deepEqual(detect({ tool_name: 'Edit', tool_input: { file_path: path.join(c, 'render.js') } }, { install: none }), code(c));
  for (const dep of ['hyperframes', '@remotion/cli', 'remotion']) {
    const e = tmp(); put(path.join(e, 'render.mjs'), 'export default 1'); put(path.join(e, 'package.json'), JSON.stringify({ devDependencies: { [dep]: '1.0.0' } }));
    assert.deepEqual(detect({ tool_name: 'Edit', tool_input: { file_path: path.join(e, 'render.mjs') } }, { install: none }), code(e), dep);
  }
  // not a video project: a web app's server-side render.js, a React page, a broken package.json
  const w = tmp(); put(path.join(w, 'render.js'), 'export function render(req, res) { res.send(renderToString(App())); }');
  put(path.join(w, 'index.html'), '<div id="root"></div>'); put(path.join(w, 'package.json'), JSON.stringify({ dependencies: { react: '18.3.1', express: '4.19.2' } }));
  assert.equal(detect({ tool_name: 'Edit', tool_input: { file_path: path.join(w, 'render.js') } }, { install: none }), null);
  assert.equal(detect({ tool_name: 'Write', tool_input: { file_path: path.join(w, 'render.js'), content: 'export const render = () => html`<p>hi</p>`;' } }, { install: none }), null);
  const x = tmp(); put(path.join(x, 'package.json'), '{ not json'); assert.equal(videoProject(x, 'module.exports = 2'), false);
  assert.equal(videoProject(path.join(x, 'missing'), ''), false, 'a folder that is gone');
  assert.equal(videoProject(x, 'const ffmpegPath = "ffmpeg"'), true);
});

test('hook: a scratch .test-tmp folder of another checkout or worktree is never opened', () => {
  const other = path.join(path.parse(ROOT).root, 'elsewhere', 'repo', '.claude', 'worktrees', 'x', '.test-tmp', 'r1', 'films', 'row');
  const none = path.join(path.parse(ROOT).root, 'nowhere-install');
  assert.equal(detect({ tool_name: 'Write', tool_input: { file_path: path.join(other, 'index.html'), content: '<div data-composition-id="main">' } }, { install: none }), null);
  assert.equal(detect({ tool_name: 'Edit', tool_input: { file_path: path.join(other, 'render.js') } }, { install: none }), null);
  const film = path.join(path.parse(ROOT).root, 'films', 'real');
  assert.deepEqual(detect({ tool_name: 'Write', tool_input: { file_path: path.join(film, 'index.html'), content: '<div data-composition-id="main">' } }, { install: none }), { kind: 'code', path: film });
});
