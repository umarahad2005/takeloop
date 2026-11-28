import './test-env.js';   // first: keeps a lone `node --test` run out of the install's data/ folder
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUpdates, lockActive, launchSelfUpdate, AUTO_EVERY_MS, CHECK_EVERY_MS } from './updates.js';
import { runInstaller, parseOptions } from '../scripts/install.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = path.join(root, '.test-tmp', 'updates');
fs.rmSync(scratch, { recursive: true, force: true }); fs.mkdirSync(scratch, { recursive: true });
let n = 0;
// a fake git that answers like a clone `behind` commits behind origin/main (no process is started)
function fakeGit({ behind = 2, ahead = 0, dirty = '', fetchFails = false } = {}) {
  const seen = [];
  const run = async (args, { cwd }) => {
    seen.push(args.join(' '));
    const ok = stdout => ({ code: 0, stdout, stderr: '' });
    switch (args[0]) {
      case 'rev-parse': return args[1] === '--show-toplevel' ? ok(cwd + '\n') : ok((args.at(-1).startsWith('HEAD') ? 'a' : 'b').repeat(40) + '\n');
      case 'remote': return ok('https://github.com/example/takeloop.git\n');
      case 'symbolic-ref': return ok('main\n');
      case 'fetch': return fetchFails ? { code: 128, stdout: '', stderr: 'fatal: could not read Username: terminal prompts disabled' } : ok('');
      case 'rev-list': return ok(`${ahead}\t${behind}\n`);
      case 'status': return ok(dirty);
      case 'describe': return ok(args.at(-1) === 'HEAD' ? 'v1\n' : 'v2\n');
      case 'log': return ok('abc1234 First\ndef5678 Second\n');
      case 'diff': return ok('server/hub.js\n');
      default: return { code: 1, stdout: '', stderr: 'unexpected' };
    }
  };
  return { run, seen };
}
function hub(opts = {}) {
  const dir = path.join(scratch, 'h' + (++n)), dataDir = path.join(dir, 'data'); fs.mkdirSync(dataDir, { recursive: true });
  let t = opts.t ?? 1e12; const launched = [], events = [];
  const cfg = { updates: { check: true, auto: false, ...(opts.updates || {}) } }, g = fakeGit(opts.git);
  const u = createUpdates({ dir, dataDir, config: () => cfg, run: g.run, now: () => t, busy: auto => opts.busy?.(auto) ?? null, listening: () => !!opts.listening, launch: why => launched.push(why), onChange: s => events.push(s), enabled: opts.enabled });
  return { u, dir, dataDir, cfg, g, launched, events, advance: ms => { t += ms; }, now: () => t };
}

test('a check counts commits behind and answers the strip; Later hides this update only', async () => {
  const x = hub();
  const s = await x.u.check('start');
  assert.equal(s.behind, 2); assert.equal(s.canFastForward, true); assert.equal(s.current, 'v1'); assert.equal(s.latest, 'v2');
  assert.deepEqual(s.subjects, ['abc1234 First', 'def5678 Second']); assert.equal(s.diverged, false); assert.equal(s.dismissed, false);
  assert.ok(x.g.seen.some(a => a.startsWith('fetch --quiet --no-tags origin +refs/heads/main:refs/remotes/origin/main')));
  assert.equal(x.events.length, 1);
  assert.equal(x.u.later().dismissed, true);
  // remembered across a hub restart (data/update-state.json)
  const again = createUpdates({ dir: x.dir, dataDir: x.dataDir, config: () => x.cfg, run: x.g.run, now: x.now });
  assert.equal(again.state().behind, 2); assert.equal(again.state().dismissed, true);
});

test('switched off (TAKELOOP_UPDATES=off) or unchecked: no git at all', async () => {
  const off = hub({ enabled: false }); await off.u.check('manual'); assert.deepEqual(off.g.seen, []); assert.throws(() => off.u.run(), /switched off/);
  const unchecked = hub({ updates: { check: false } }); await unchecked.u.check('interval'); assert.deepEqual(unchecked.g.seen, []);
  await unchecked.u.check('manual'); assert.ok(unchecked.g.seen.length > 0);   // "Check now" still looks
});

test('diverged, dirty and failed-sign-in states are never offered as "Update now"', async () => {
  const div = hub({ git: { ahead: 1 } }); const d = await div.u.check(); assert.equal(d.diverged, true); assert.equal(d.canFastForward, false); assert.throws(() => div.u.run(), /separate ways/);
  const dirty = hub({ git: { dirty: ' M server/hub.js\n' } }); const s = await dirty.u.check(); assert.equal(s.canFastForward, false); assert.equal(s.dirty, 1); assert.throws(() => dirty.u.run(), /local changes/);
  const auth = hub({ git: { fetchFails: true } }); const a = await auth.u.check(); assert.match(a.hint, /gh auth login/); assert.equal(a.behind, 2);   // last fetched refs still count
  assert.deepEqual(div.launched, []);
});

test('Update now: refused while a render runs, otherwise launches once', async () => {
  let busy = 'a render is running or queued';
  const x = hub({ busy: () => busy }); await x.u.check();
  assert.throws(() => x.u.run(), /Not now: a render is running/); assert.deepEqual(x.launched, []);
  busy = null; const r = x.u.run(); assert.equal(r.updating, true); assert.deepEqual(x.launched, ['manual']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(x.dataDir, 'update-state.json'), 'utf8')).lastRun.state, 'starting');
  // the self-update holds data/self-update.lock while it runs
  fs.writeFileSync(path.join(x.dataDir, 'self-update.lock'), JSON.stringify({ pid: process.pid, at: x.now() }));
  assert.throws(() => x.u.run(), /already running/); assert.equal(x.u.state().updating, true);
  assert.equal(lockActive(path.join(x.dataDir, 'self-update.lock'), { now: x.now, alive: () => false }), false);
});

test('automatic install: only when on, idle (agents waiting count), at most once a day', async () => {
  const off = hub(); await off.u.check(); assert.deepEqual(off.launched, []);
  let busyWhy = 'an agent is waiting', asked = [];
  const x = hub({ updates: { auto: true }, busy: auto => { asked.push(auto); return busyWhy; } });
  await x.u.check(); assert.deepEqual(x.launched, []); assert.equal(asked.at(-1), true);
  busyWhy = null; x.u.tick(); assert.deepEqual(x.launched, ['auto']);
  x.u.tick(); x.advance(AUTO_EVERY_MS - 1000); x.u.tick(); assert.deepEqual(x.launched, ['auto']);   // a failed update cannot loop
  x.advance(2000); x.u.tick(); assert.deepEqual(x.launched, ['auto', 'auto']);
  const dirty = hub({ updates: { auto: true }, git: { dirty: 'M  a.js\n' } }); await dirty.u.check(); dirty.u.tick(); assert.deepEqual(dirty.launched, []);
});

test('background schedule: a start check (reused within the hour), then every 12 h only while a window listens', async () => {
  const x = hub(); const timers = [];
  x.u.start({ setTimer: f => timers.push(f), later: f => f() });
  await new Promise(r => setTimeout(r, 0)); await x.u.check();   // joins / finishes the start check
  const fetches = () => x.g.seen.filter(a => a.startsWith('fetch')).length, after = fetches();
  x.advance(CHECK_EVERY_MS + 1); await timers[0](); assert.equal(fetches(), after);   // no window: no fetch
  const y = createUpdates({ dir: x.dir, dataDir: x.dataDir, config: () => x.cfg, run: x.g.run, now: x.now, listening: () => true, launch: () => { } });
  await y.tick(); assert.equal(fetches(), after + 1);
  const seenBefore = x.g.seen.length; y.start({ setTimer: () => { }, later: f => f() }); await new Promise(r => setTimeout(r, 0));
  assert.equal(x.g.seen.length, seenBefore);   // a restart right after a check reuses it
});

test('the detached self-update gets its own log and the hub environment', () => {
  const dataDir = path.join(scratch, 'launch'); let got;
  const pid = launchSelfUpdate({ dir: root, dataDir, env: { X: '1' }, spawnImpl: (file, args, opts) => { got = { file, args, opts }; return { pid: 42, on() { }, unref() { } }; } });
  assert.equal(pid, 42); assert.equal(got.file, process.execPath); assert.deepEqual(got.args, [path.join(root, 'scripts', 'self-update.mjs'), '--from-hub']);
  assert.equal(got.opts.detached, true); assert.equal(got.opts.windowsHide, true); assert.equal(got.opts.env.X, '1'); assert.ok(fs.existsSync(path.join(dataDir, 'self-update.log')));
});

test('install.mjs refresh: in place, the remembered agents, never a copy or package install', async () => {
  assert.equal(parseOptions(['refresh', '--dry-run'])['dry-run'], true);
  const hubDir = path.join(scratch, 'refresh'), data = path.join(hubDir, 'data'); fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'setup-answers.json'), JSON.stringify({ agents: ['codex'] }));
  let got = null; const ran = [];
  const platform = { IS_WIN: false, IS_MAC: false, dirs: { home: path.join(scratch, 'home'), config: path.join(scratch, 'cfg'), desktop: path.join(scratch, 'desk') } };
  const r = await runInstaller({ action: 'refresh' }, { hub: hubDir, platform, env: { TAKELOOP_DATA_DIR: data }, log: () => { }, run: (...a) => { ran.push(a); return { status: 0 }; }, agents: async o => { got = o; return { actions: [], errors: [] }; } });
  assert.deepEqual(got.agents, ['codex']); assert.equal(got.action, 'refresh'); assert.equal(got.hub, hubDir); assert.deepEqual(ran, []); assert.deepEqual(r.warnings, []);
});
