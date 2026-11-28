import '../server/test-env.js';   // first: keeps a lone `node --test` run out of the install's data/ folder
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs, buildPlan, waitUntilIdle, selfUpdate, stamp } from './self-update.mjs';
import { readGitState, gitRunner, parseCounts, parsePorcelain, classify, validBranch, isAuthError } from '../server/updates.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = path.join(root, '.test-tmp', 'self-update');
fs.rmSync(scratch, { recursive: true, force: true }); fs.mkdirSync(scratch, { recursive: true });
// git without the machine's or user's configuration (no hooks, signing, credential helpers or identity from outside)
const emptyCfg = path.join(scratch, 'empty.gitconfig'); fs.writeFileSync(emptyCfg, '');
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: emptyCfg, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_TERMINAL_PROMPT: '0' };
const run = gitRunner({ env: gitEnv });
const git = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }); if (r.status !== 0) throw new Error('git ' + args.join(' ') + ': ' + r.stderr); return r.stdout.trim(); };
let n = 0;
// seed (where "GitHub" commits are made) → bare origin → install (a clone, like `git clone …/takeloop.git`)
function fixture() {
  const base = path.join(scratch, 'f' + (++n)), seed = path.join(base, 'seed'), origin = path.join(base, 'origin.git'), install = path.join(base, 'install');
  fs.mkdirSync(seed, { recursive: true });
  git(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'a.txt'), 'one\n'); fs.writeFileSync(path.join(seed, 'package-lock.json'), '{"v":1}\n'); fs.mkdirSync(path.join(seed, 'skill')); fs.writeFileSync(path.join(seed, 'skill', 'SKILL.md'), 'v1\n');
  git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'first');
  git(base, 'clone', '-q', '--bare', seed, origin);
  git(seed, 'remote', 'add', 'origin', origin);
  git(base, 'clone', '-q', origin, install);
  const upstream = (file, text, msg) => { fs.mkdirSync(path.dirname(path.join(seed, file)), { recursive: true }); fs.writeFileSync(path.join(seed, file), text); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', msg); git(seed, 'push', '-q', 'origin', 'main'); return git(seed, 'rev-parse', 'HEAD'); };
  const data = path.join(base, 'data'); fs.mkdirSync(data);
  return { base, seed, origin, install, upstream, data, head: () => git(install, 'rev-parse', 'HEAD') };
}
const calls = () => { const list = []; return { list, lifecycle: (action, args = []) => { list.push([action, ...args].join(' ')); return 0; }, npm: cwd => { list.push('npm ' + path.basename(cwd)); return 0; } }; };
const deps = (f, c, extra = {}) => ({ dir: f.install, env: { ...gitEnv, TAKELOOP_DATA_DIR: f.data, TAKELOOP_PORT: '7799' }, run, log: () => { }, request: async () => null, delay: async () => { }, lifecycle: c.lifecycle, npm: c.npm, ...extra });

test('git output parsers: counts, dirty files (untracked never count), branch names, auth errors', () => {
  assert.deepEqual(parseCounts('2\t5\n'), { ahead: 2, behind: 5 }); assert.equal(parseCounts('garbage'), null);
  assert.deepEqual(parsePorcelain(' M server/hub.js\nA  new.js\n?? scratch.txt\nR  old -> new\n'), [{ code: ' M', file: 'server/hub.js' }, { code: 'A ', file: 'new.js' }, { code: 'R ', file: 'old -> new' }]);
  assert.deepEqual(classify({ ahead: 0, behind: 3 }), { upToDate: false, canFastForward: true, diverged: false, aheadOnly: false });
  assert.deepEqual(classify({ ahead: 1, behind: 3 }), { upToDate: false, canFastForward: false, diverged: true, aheadOnly: false });
  assert.deepEqual(classify({ ahead: 2, behind: 0 }), { upToDate: true, canFastForward: false, diverged: false, aheadOnly: true });
  for (const b of ['main', 'release/1.2', 'feature_x']) assert.ok(validBranch(b), b);
  for (const b of ['-x', '--upload-pack=evil', 'a..b', '', 'a b', 'x.lock', null]) assert.ok(!validBranch(b), String(b));
  assert.ok(isAuthError('fatal: could not read Username for \'https://github.com\': terminal prompts disabled'));
  assert.ok(!isAuthError('fatal: unable to access: Could not resolve host: github.com'));
});

test('options: --branch is validated, --from-hub implies --yes', () => {
  assert.deepEqual(parseArgs(['--check', '--branch', 'main']), { waitMinutes: 30, check: true, branch: 'main' });
  assert.equal(parseArgs(['--from-hub']).yes, true);
  assert.throws(() => parseArgs(['--branch', '--yes']), /branch name/);
  assert.throws(() => parseArgs(['--force-local-changes']), /Unknown option/);
  assert.equal(parseArgs(['--reset-to-origin', '--yes']).resetToOrigin, true);
});

const base = { isRepo: true, hasOrigin: true, branch: 'main', localBranch: 'main', head: 'a'.repeat(40), latestHash: 'b'.repeat(40), ahead: 0, behind: 0, dirty: [], subjects: [], changedFiles: [], current: 'abc1234', latest: 'def5678', fetchError: null, error: null };
test('plan building covers every state and never plans over local changes', () => {
  assert.equal(buildPlan({ ...base, isRepo: false, error: 'not a clone' }).kind, 'not-git');
  assert.equal(buildPlan({ ...base, hasOrigin: false, error: 'no origin' }).kind, 'no-origin');
  const auth = buildPlan({ ...base, latestHash: null, fetchError: 'Authentication failed', authError: true });
  assert.equal(auth.kind, 'fetch-failed'); assert.match(auth.message, /gh auth login/); assert.match(auth.message, /gh auth setup-git/);
  assert.equal(buildPlan({ ...base, localBranch: null }).kind, 'wrong-branch');
  assert.equal(buildPlan(base).kind, 'up-to-date');
  assert.equal(buildPlan({ ...base, ahead: 2 }).kind, 'ahead');
  const dirty = buildPlan({ ...base, behind: 2, canFastForward: true, dirty: [{ code: ' M', file: 'server/hub.js' }] });
  assert.equal(dirty.kind, 'dirty'); assert.equal(dirty.ok, false); assert.match(dirty.message, / M server\/hub\.js/); assert.match(dirty.message, /git stash/);
  const ff = buildPlan({ ...base, behind: 2, canFastForward: true, changedFiles: ['package-lock.json', 'skill/takeloop/SKILL.md'] });
  assert.equal(ff.kind, 'fast-forward'); assert.ok(ff.ok); assert.ok(ff.npm); assert.ok(!ff.desktopNpm); assert.ok(ff.sessionRestart);
  assert.ok(ff.steps.some(s => s === 'git merge --ff-only origin/main'));
  const div = { ...base, behind: 2, ahead: 1, diverged: true };
  assert.equal(buildPlan(div).kind, 'diverged'); assert.equal(buildPlan(div).ok, false); assert.match(buildPlan(div).message, /--reset-to-origin --yes/);
  const reset = buildPlan(div, { resetToOrigin: true, now: () => Date.UTC(2026, 10, 29, 8, 30, 5) });
  assert.equal(reset.kind, 'reset'); assert.ok(reset.needsYes); assert.equal(reset.tag, 'pre-update-20261129-083005');
  assert.ok(reset.steps.some(s => s.startsWith('git tag pre-update-20261129-083005'))); assert.ok(reset.steps.some(s => s.startsWith('git reset --keep origin/main')));
  assert.equal(stamp(Date.UTC(2026, 0, 2, 3, 4, 5)), '20260102-030405');
});

test('hub busy: waits while renders run, gives up after the limit, ignores a stopped hub', async () => {
  let t = 0, polls = 0; const logs = [];
  const req = jobsFor => async url => url.endsWith('/api/ping') ? { app: 'takeloop', pid: 1 } : url.endsWith('/api/jobs') ? jobsFor(polls++) : { state: 'none' };
  const busyThenIdle = await waitUntilIdle({ base: 'b', request: req(i => i < 2 ? [{ state: 'running', projectName: 'Film', progress: 0.5 }] : []), delay: async ms => { t += ms; }, now: () => t, maxMs: 60e3, log: s => logs.push(s) });
  assert.deepEqual(busyThenIdle, { running: true, idle: true }); assert.match(logs[0], /1 render running or queued \(Film, 50%\)/);
  t = 0; polls = 0;
  const never = await waitUntilIdle({ base: 'b', request: req(() => [{ state: 'queued' }]), delay: async ms => { t += ms; }, now: () => t, maxMs: 20e3 });
  assert.equal(never.idle, false); assert.match(never.error, /still busy/);
  assert.deepEqual(await waitUntilIdle({ base: 'b', request: async () => null, delay: async () => { }, maxMs: 1 }), { running: false });
  const cleaning = await waitUntilIdle({ base: 'b', request: async url => url.endsWith('/api/ping') ? { app: 'takeloop' } : url.endsWith('/api/jobs') ? [] : { state: 'running' }, delay: async () => { }, now: () => 0, maxMs: 0 });
  assert.match(cleaning.error, /cleanup is running/);
});

test('real clones: behind, diverged and dirty states are read from git', async () => {
  const f = fixture();
  let st = await readGitState(f.install, { run });
  assert.equal(st.isRepo, true); assert.equal(st.behind, 0); assert.equal(st.upToDate, true);
  f.upstream('a.txt', 'two\n', 'Second change');
  st = await readGitState(f.install, { run });
  assert.equal(st.behind, 1); assert.equal(st.canFastForward, true); assert.match(st.subjects[0], /Second change/); assert.deepEqual(st.changedFiles, ['a.txt']);
  fs.writeFileSync(path.join(f.install, 'a.txt'), 'local edit\n'); fs.writeFileSync(path.join(f.install, 'untracked.txt'), 'x');
  st = await readGitState(f.install, { run, fetch: false });
  assert.deepEqual(st.dirty.map(d => d.file), ['a.txt']);
  git(f.install, 'commit', '-q', '-am', 'local commit');
  st = await readGitState(f.install, { run });
  assert.equal(st.diverged, true); assert.equal(st.ahead, 1); assert.equal(st.behind, 1);
  // a folder inside a clone is not a clone of its own
  fs.mkdirSync(path.join(f.install, 'sub'));
  const inner = await readGitState(path.join(f.install, 'sub'), { run });
  assert.equal(inner.isRepo, false); assert.match(inner.error, /inside another git repository/);
  const plain = path.join(f.base, 'plain'); fs.mkdirSync(plain);
  assert.equal((await readGitState(plain, { run, fetch: false })).isRepo, inner.isRepo);
});

test('fast-forward update: merges, runs npm ci only for a changed lock, refreshes integrations in place', async () => {
  const f = fixture(), before = f.head();
  f.upstream('a.txt', 'two\n', 'Code change');
  const target = f.upstream('package-lock.json', '{"v":2}\n', 'Lock change');
  fs.mkdirSync(path.join(f.install, 'node_modules', '@modelcontextprotocol', 'sdk'), { recursive: true }); fs.writeFileSync(path.join(f.install, 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json'), '{}');
  const check = calls(), checked = await selfUpdate({ check: true, waitMinutes: 1 }, deps(f, check));
  assert.equal(checked.code, 0); assert.equal(checked.kind, 'fast-forward'); assert.equal(f.head(), before); assert.deepEqual(check.list, []);
  const dry = calls(); assert.equal((await selfUpdate({ dryRun: true, yes: true, waitMinutes: 1 }, deps(f, dry))).dryRun, true); assert.equal(f.head(), before); assert.deepEqual(dry.list, []);
  const noYes = calls(); assert.equal((await selfUpdate({ waitMinutes: 1 }, deps(f, noYes, { ask: async () => 'n' }))).kind, 'cancelled'); assert.equal(f.head(), before);
  fs.writeFileSync(path.join(f.data, 'update-state.json'), JSON.stringify({ last: { behind: 2, checkedAt: Date.now() }, dismissed: 'x' }));
  const c = calls(), r = await selfUpdate({ yes: true, waitMinutes: 1 }, deps(f, c));
  assert.equal(r.code, 0); assert.equal(f.head(), target); assert.deepEqual(c.list, ['npm install', 'refresh']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.data, 'update-state.json'), 'utf8')), { dismissed: 'x' });   // the restarted hub checks afresh
  assert.equal(fs.existsSync(path.join(f.data, 'self-update.lock')), false);
  const again = calls(); assert.equal((await selfUpdate({ yes: true, waitMinutes: 1 }, deps(f, again))).kind, 'up-to-date'); assert.deepEqual(again.list, []);
});

test('refuses with local changes and leaves them exactly as they were', async () => {
  const f = fixture(), before = f.head();
  f.upstream('a.txt', 'two\n', 'Upstream');
  fs.writeFileSync(path.join(f.install, 'a.txt'), 'my precious edit\n');
  const logs = [], c = calls(), r = await selfUpdate({ yes: true, waitMinutes: 1 }, deps(f, c, { log: s => logs.push(s) }));
  assert.equal(r.code, 1); assert.equal(r.kind, 'dirty'); assert.equal(f.head(), before); assert.deepEqual(c.list, []);
  assert.equal(fs.readFileSync(path.join(f.install, 'a.txt'), 'utf8'), 'my precious edit\n');
  assert.match(logs.join('\n'), /M a\.txt/);
});

test('diverged: explains, needs --reset-to-origin and --yes, tags the old HEAD before moving', async () => {
  const f = fixture();
  const target = f.upstream('a.txt', 'rewritten\n', 'Upstream rewrite');
  fs.writeFileSync(path.join(f.install, 'b.txt'), 'local\n'); git(f.install, 'add', 'b.txt'); git(f.install, 'commit', '-q', '-m', 'Local work');
  const old = f.head();
  const plain = await selfUpdate({ yes: true, waitMinutes: 1 }, deps(f, calls()));
  assert.equal(plain.code, 1); assert.equal(plain.kind, 'diverged'); assert.equal(f.head(), old);
  const noYes = await selfUpdate({ resetToOrigin: true, waitMinutes: 1 }, deps(f, calls()));
  assert.equal(noYes.code, 1); assert.match(noYes.message, /explicit yes/); assert.equal(f.head(), old);
  const c = calls(), r = await selfUpdate({ resetToOrigin: true, yes: true, waitMinutes: 1 }, deps(f, c, { now: () => Date.UTC(2026, 10, 29, 9, 0, 0) }));
  assert.equal(r.code, 0); assert.equal(f.head(), target);
  assert.equal(git(f.install, 'rev-parse', 'pre-update-20261129-090000^{commit}'), old);
  assert.equal(git(f.install, 'symbolic-ref', '--short', 'HEAD'), 'main');
  assert.equal(fs.existsSync(path.join(f.install, 'b.txt')), false);   // the local commit lives on under the tag
  assert.equal(git(f.install, 'show', 'pre-update-20261129-090000:b.txt'), 'local');
});

test('a running hub: waits for its render, stops it through the installer, starts it again', async () => {
  const f = fixture(); const target = f.upstream('skill/SKILL.md', 'v2\n', 'Skill change');
  let t = 0, polls = 0; const logs = [];
  const request = async url => url.endsWith('/api/ping') ? { app: 'takeloop', pid: 9 } : url.endsWith('/api/jobs') ? (polls++ < 1 ? [{ state: 'running', projectName: 'Film' }] : []) : { state: 'none' };
  fs.mkdirSync(path.join(f.install, 'node_modules', '@modelcontextprotocol', 'sdk'), { recursive: true }); fs.writeFileSync(path.join(f.install, 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json'), '{}');
  const c = calls(), r = await selfUpdate({ yes: true, waitMinutes: 5 }, deps(f, c, { request, delay: async ms => { t += ms; }, now: () => t, log: s => logs.push(s) }));
  assert.equal(r.code, 0); assert.equal(f.head(), target); assert.deepEqual(c.list, ['stop', 'refresh', 'open --server']);
  assert.match(logs.join('\n'), /Waiting: 1 render/); assert.match(logs.join('\n'), /start a new Claude Code/);
  // still busy after the limit: nothing stopped, nothing moved
  const g = fixture(); const before = g.head(); g.upstream('a.txt', 'x\n', 'Up');
  const busy = calls(), b = await selfUpdate({ yes: true, waitMinutes: 1 }, deps(g, busy, { request: async url => url.endsWith('/api/ping') ? { app: 'takeloop' } : url.endsWith('/api/jobs') ? [{ state: 'running' }] : { state: 'none' }, delay: async ms => { t += ms; }, now: () => t }));
  assert.equal(b.code, 1); assert.deepEqual(busy.list, []); assert.equal(g.head(), before);
  // the installer refused to stop it (e.g. another install on the port): nothing moved, nothing restarted
  const h = fixture(); const hBefore = h.head(); h.upstream('a.txt', 'y\n', 'Up');
  const refused = { list: [], lifecycle: a => { refused.list.push(a); return a === 'stop' ? 1 : 0; }, npm: () => 0 };
  const s = await selfUpdate({ yes: true, waitMinutes: 1 }, deps(h, refused, { request: async url => url.endsWith('/api/ping') ? { app: 'takeloop' } : url.endsWith('/api/jobs') ? [] : { state: 'none' } }));
  assert.equal(s.code, 1); assert.deepEqual(refused.list, ['stop']); assert.equal(h.head(), hBefore);
});

test('not a git clone: a clear message, nothing else', async () => {
  const plain = path.join(scratch, 'not-a-clone'); fs.mkdirSync(plain, { recursive: true });
  // .test-tmp sits inside this repository, so this folder is "inside another repository" — still refused
  const logs = [], r = await selfUpdate({ yes: true }, { dir: plain, env: { ...gitEnv, TAKELOOP_DATA_DIR: path.join(plain, 'data') }, run, log: s => logs.push(s), lifecycle: () => assert.fail('no lifecycle'), npm: () => assert.fail('no npm') });
  assert.equal(r.code, 1); assert.equal(r.kind, 'not-git'); assert.match(logs.join('\n'), /UPDATE\.cmd/);
});
