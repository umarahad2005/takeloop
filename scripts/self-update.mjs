// TakeLoop self-update for an install that is a git clone (setup ran in place inside the clone):
//   node scripts/install.mjs self-update [--check] [--yes] [--dry-run] [--branch main] [--reset-to-origin] [--wait-minutes 30]
// (TAKELOOP-UPDATE.cmd on Windows, ./takeloop-update.sh on Linux/macOS.)
// It fetches origin, compares HEAD with origin/<branch> and, when this copy is simply behind, fast-forwards it: it waits
// for a running render or cleanup to finish, stops this install's hub through the installer, `git merge --ff-only`, runs
// `npm ci` when package-lock.json changed (and in desktop/ when its lock changed and Electron is installed there), lets
// the NEW installer refresh the agent integrations in place (`install.mjs refresh`) and starts the hub again if it ran.
// Never discards anything: local changes to tracked files stop it with instructions; when history went separate ways,
// --reset-to-origin --yes moves the branch to origin/<branch> only on a clean tree, after tagging the old HEAD
// `pre-update-<date>-<time>`. Git uses the user's own credentials; no token is ever stored.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { readGitState, gitRunner, fetchHint, validBranch, lockActive, MAX_SUBJECTS } from '../server/updates.js';
import { BRAND } from '../server/brand.js';
import * as platformDefault from '../server/platform.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const USAGE = 'Usage: node scripts/install.mjs self-update [--check] [--yes] [--dry-run] [--branch NAME] [--reset-to-origin] [--wait-minutes N]\n' +
  '  --check            only say whether an update is available\n  --yes              update without asking\n  --dry-run          show what would happen, change nothing\n' +
  '  --branch NAME      the branch to follow (default: the checked-out branch)\n  --reset-to-origin  when this copy and origin went separate ways: tag the old commit, then move to origin (needs --yes)\n' +
  '  --wait-minutes N   how long to wait for a running render or cleanup (default 30)';

export function parseArgs(args) {
  const o = { waitMinutes: 30 };
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]), k = a.replace(/^-+/, '').toLowerCase();
    if (!a.startsWith('-')) throw new Error('Unknown option: ' + a);
    if (['check', 'yes', 'dry-run', 'reset-to-origin', 'help', 'from-hub', 'no-restart'].includes(k)) o[k.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = true;
    else if (k === 'branch') { const v = args[++i]; if (!validBranch(v)) throw new Error('--branch needs a branch name'); o.branch = v; }
    else if (k === 'wait-minutes') { const v = +args[++i]; if (!(v >= 0 && v <= 240)) throw new Error('--wait-minutes must be 0 to 240'); o.waitMinutes = v; }
    else throw new Error('Unknown option: ' + a);
  }
  if (o.fromHub) o.yes = true;
  return o;
}

// What to do with this clone, from its git state. kind: not-git | no-origin | fetch-failed | wrong-branch | up-to-date |
// ahead | dirty | fast-forward | diverged | reset. ok: an update can go ahead (after confirmation).
export function buildPlan(st, o = {}) {
  const plan = { kind: null, ok: false, message: '', steps: [], needsYes: false, npm: false, desktopNpm: false, sessionRestart: false, tag: null };
  const ref = 'origin/' + (st.branch || o.branch || 'main');
  if (!st.isRepo) return { ...plan, kind: 'not-git', message: (st.error || 'This TakeLoop folder is not a git clone.') + ' Self-update works for installs made with git clone. For a downloaded copy, download the new version and use UPDATE.cmd / update.sh from it.' };
  if (!st.hasOrigin) return { ...plan, kind: 'no-origin', message: st.error + ' Add it with: git remote add origin https://github.com/<owner>/takeloop.git' };
  if (st.fetchError && !st.latestHash) return { ...plan, kind: 'fetch-failed', message: 'git fetch origin failed: ' + st.fetchError + (fetchHint(st) ? '\n' + fetchHint(st) : '') };
  if (st.error) return { ...plan, kind: 'fetch-failed', message: st.error + (fetchHint(st) ? '\n' + fetchHint(st) : '') };
  if (st.localBranch !== st.branch) return { ...plan, kind: 'wrong-branch', message: (st.localBranch ? `This copy has branch "${st.localBranch}" checked out` : 'This copy is not on a branch (detached HEAD)') + `, not "${st.branch}". Switch with: git switch ${st.branch} (or pass --branch ${st.localBranch || 'NAME'}).` };
  const stale = st.fetchError ? ' (origin could not be reached just now; this is the last known state)' : '';
  if (st.behind === 0) return { ...plan, kind: st.ahead ? 'ahead' : 'up-to-date', message: st.ahead ? `TakeLoop ${st.current} has ${st.ahead} local commit${st.ahead === 1 ? '' : 's'} that ${ref} does not have; nothing to update${stale}.` : `TakeLoop is up to date (${st.current}, ${ref})${stale}.` };
  const changed = st.changedFiles || [];
  plan.npm = changed.includes('package-lock.json') || changed.includes('package.json');
  plan.desktopNpm = changed.includes('desktop/package-lock.json') || changed.includes('desktop/package.json');
  plan.sessionRestart = changed.some(f => /^(skill\/|claude\/|server\/(tools|mcp|cli)\.js$)/.test(f));
  const summary = `${st.behind} new commit${st.behind === 1 ? '' : 's'} on ${ref}: ${st.current} → ${st.latest}`;
  if (st.dirty.length) return { ...plan, kind: 'dirty', message: `${summary}.\nThis TakeLoop folder has local changes to tracked files, so nothing was updated (they are never discarded):\n` +
    st.dirty.slice(0, 30).map(d => '  ' + d.code + ' ' + d.file).join('\n') + (st.dirty.length > 30 ? `\n  … and ${st.dirty.length - 30} more` : '') +
    '\nKeep them with: git stash   (then update, then: git stash pop)\nor commit them: git commit -am "my changes"\nor undo one yourself: git restore <file>\nThen run the update again.' };
  const tail = ['run npm ci' + (plan.npm ? ' (package-lock.json changed)' : ' only if the Node packages are missing'), ...(plan.desktopNpm ? ['run npm ci in desktop/ if the desktop window (Electron) is installed there (desktop/package-lock.json changed)'] : []),
    'refresh the agent integrations in place (skill, rule, MCP entry, shortcut) with the remembered setup answers', 'start the hub again if it was running'];
  const pre = ['wait until no render or cleanup is running, then stop this install\'s hub (only if it runs)'];
  if (st.canFastForward) return { ...plan, kind: 'fast-forward', ok: true, message: summary + '.', steps: [...pre, `git merge --ff-only ${ref}`, ...tail] };
  // diverged
  const msg = `${summary}, but this copy also has ${st.ahead} commit${st.ahead === 1 ? '' : 's'} that ${ref} does not have: the two went separate ways (for example, history was rewritten on GitHub, or commits were made here).`;
  if (!o.resetToOrigin) return { ...plan, kind: 'diverged', message: msg + `\nNothing was changed. To move this copy to ${ref} and keep the old commits under a tag, run again with: --reset-to-origin --yes` };
  plan.tag = 'pre-update-' + stamp(o.now ? o.now() : Date.now());
  return { ...plan, kind: 'reset', ok: true, needsYes: true, message: msg, steps: [...pre, `git tag ${plan.tag} ${st.head.slice(0, 12)}   (the current commit stays reachable under this tag; nothing is lost)`, `git reset --keep ${ref}   (moves branch ${st.branch} to ${st.latest}; the working tree is clean)`, ...tail] };
}
export const stamp = t => new Date(t).toISOString().replace(/\.\d+Z$/, '').replace(/[-:]/g, '').replace('T', '-');

// Is the hub of this install running, and busy? Polls until idle or the time is up.
export async function waitUntilIdle({ base, request, delay, maxMs, log = () => {}, now = Date.now, everyMs = 5000 }) {
  const ping = await request(base + '/api/ping');
  if (!ping || ping.app !== 'takeloop') return { running: false };
  const t0 = now(); let said = '';
  while (true) {
    const jobs = await request(base + '/api/jobs'), clean = await request(base + '/api/disk/clean');
    if (!Array.isArray(jobs) || !clean) return { running: true, idle: false, error: 'Cannot read the render queue of the running TakeLoop; nothing changed.' };
    const active = jobs.filter(j => ['running', 'queued'].includes(j.state)), cleaning = clean.state === 'running';
    if (!active.length && !cleaning) return { running: true, idle: true };
    const what = active.length ? `${active.length} render${active.length === 1 ? '' : 's'} running or queued (${active.map(j => j.projectName || j.id).slice(0, 3).join(', ')}${active[0]?.progress != null ? ', ' + Math.round(active[0].progress * 100) + '%' : ''})` : 'a cleanup is running';
    const left = maxMs - (now() - t0);
    if (left <= 0) return { running: true, idle: false, error: `TakeLoop is still busy: ${what}. Nothing changed; run the update again when it has finished.` };
    const line = `Waiting: ${what} — up to ${Math.ceil(left / 60e3)} more minute${Math.ceil(left / 60e3) === 1 ? '' : 's'}…`;
    if (line !== said) { log(line); said = line; }
    await delay(Math.min(everyMs, left));
  }
}

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch { return null; } };
const defaultRequest = async url => { try { const r = await fetch(url, { signal: AbortSignal.timeout(2000) }); return r.ok ? await r.json() : null; } catch { return null; } };

// deps (all injectable for tests): dir, env, run (git), lifecycle(action, args) → exit code (runs the installer of `dir`
// in a fresh Node process), npm(cwd) → exit code, request, delay, log, ask, now, platform
export async function selfUpdate(o, deps = {}) {
  const dir = deps.dir || ROOT, env = deps.env || process.env, log = deps.log || console.log, now = deps.now || Date.now;
  const run = deps.run || gitRunner({ interactive: !o.fromHub, env }), git = (args, x = {}) => run(args, { cwd: dir, timeoutMs: 120e3, ...x });
  const request = deps.request || defaultRequest, delay = deps.delay || (ms => new Promise(r => setTimeout(r, ms)));
  const platform = deps.platform || platformDefault;
  const node = (args, opts = {}) => spawnSync(process.execPath, args, { cwd: dir, env, stdio: 'inherit', windowsHide: true, ...opts }).status;
  const lifecycle = deps.lifecycle || ((action, args = []) => node([path.join(dir, 'scripts', 'install.mjs'), action, ...args]));
  const npm = deps.npm || (cwd => { const p = platform.IS_WIN ? platform.shellCommand('npm ci --no-audit --no-fund') : { file: 'npm', args: ['ci', '--no-audit', '--no-fund'], opts: {} }; return spawnSync(p.file, p.args, { ...p.opts, cwd, env, stdio: 'inherit', windowsHide: true }).status; });
  const dataDir = env.TAKELOOP_DATA_DIR || path.join(dir, 'data'), stateFile = path.join(dataDir, 'update-state.json'), lockFile = path.join(dataDir, 'self-update.lock');
  const record = lastRun => { try { const j = readJson(stateFile) || {}; j.lastRun = { at: now(), ...lastRun }; fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(j, null, 1) + '\n'); } catch { } };
  if (o.help) { log(USAGE); return { code: 0, kind: 'help' }; }

  log('Checking for a TakeLoop update in ' + dir + ' …');
  const st = await readGitState(dir, { branch: o.branch, run, fetch: true, timeoutMs: 120e3 });
  const plan = buildPlan(st, { ...o, now });
  const fail = (message, extra = {}) => { log(message); if (o.fromHub) record({ state: 'failed', ok: false, message, from: st.current, to: st.latest }); return { code: 1, kind: plan.kind, plan, state: st, message, ...extra }; };
  if (st.fetchError && st.latestHash) log('Note: ' + st.fetchError + (fetchHint(st) ? '\n' + fetchHint(st) : ''));
  if (!plan.ok) {
    const quietOk = ['up-to-date', 'ahead'].includes(plan.kind) || (o.check && ['dirty', 'diverged'].includes(plan.kind));
    if (quietOk) { log(plan.message); if (o.fromHub) record({ state: 'done', ok: true, message: plan.message, from: st.current, to: st.current }); return { code: 0, kind: plan.kind, plan, state: st }; }
    return fail(plan.message);
  }
  log(plan.message);
  if (st.subjects.length) log('What changed:\n' + st.subjects.map(s => '  ' + s).join('\n') + (st.behind > st.subjects.length ? `\n  … and ${st.behind - st.subjects.length} more` : ''));
  if (o.check) { log(`Run the update with: ${platform.IS_WIN ? 'TAKELOOP-UPDATE.cmd' : './takeloop-update.sh'}${plan.kind === 'reset' ? ' --reset-to-origin --yes' : ''}`); return { code: 0, kind: plan.kind, plan, state: st }; }
  log((o.dryRun ? 'This would:' : 'The update will:') + '\n' + plan.steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n'));
  if (o.dryRun) { log('Dry run: nothing was changed.'); return { code: 0, kind: plan.kind, plan, state: st, dryRun: true }; }
  if (plan.needsYes && !o.yes) return fail('Moving this copy to origin needs your explicit yes: run again with --reset-to-origin --yes. Nothing was changed.');
  if (!o.yes) {
    const interactive = deps.ask || (process.stdin.isTTY ? async q => { const rl = createInterface({ input: process.stdin, output: process.stdout }); try { return await rl.question(q); } finally { rl.close(); } } : null);
    if (!interactive) return fail('Run again with --yes to update. Nothing was changed.');
    const a = (await interactive('Update now? [Y/n] ')).trim().toLowerCase();
    if (a && !['y', 'yes'].includes(a)) return { code: 0, kind: 'cancelled', plan, state: st, message: 'Cancelled; nothing was changed.' };
  }

  // one update at a time
  fs.mkdirSync(dataDir, { recursive: true });
  if (lockActive(lockFile, { now })) return fail('Another TakeLoop update is already running.');
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: now() }));
  if (o.fromHub) record({ state: 'running', from: st.current, to: st.latest });
  let wasRunning = false, moved = false;
  try {
    const cfg = readJson(path.join(dataDir, 'config.json')) || {}, port = +(env.TAKELOOP_PORT || cfg.port || BRAND.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return fail('Invalid TakeLoop port; nothing changed.');
    const idle = await waitUntilIdle({ base: 'http://127.0.0.1:' + port, request, delay, maxMs: o.waitMinutes * 60e3, log, now });
    if (idle.error) return fail(idle.error);
    if (idle.running) {
      log('Stopping the running TakeLoop hub …');
      if (lifecycle('stop') !== 0) return fail('The running TakeLoop could not be stopped (see above); nothing was updated.');
      wasRunning = true;
    }
    // the tree may have changed while waiting
    const again = await git(['status', '--porcelain=v1', '--untracked-files=no']);
    if (again.code !== 0 || again.stdout.trim()) return fail('Files in the TakeLoop folder changed meanwhile; nothing was updated. Run the update again.');
    const ref = 'origin/' + st.branch;
    if (plan.kind === 'reset') {
      const t = await git(['tag', plan.tag, st.head]);
      if (t.code !== 0) return fail('Could not tag the current commit (' + t.stderr.trim() + '); nothing was changed.');
      log(`Saved the current commit as tag ${plan.tag} (git switch -c my-old-copy ${plan.tag} brings it back).`);
      const r = await git(['reset', '--keep', ref]);
      if (r.code !== 0) return fail('git reset --keep failed: ' + r.stderr.trim() + '. Nothing was lost; the old commit is tag ' + plan.tag + '.');
    } else {
      const m = await git(['merge', '--ff-only', ref]);
      if (m.code !== 0) return fail('git merge --ff-only failed: ' + m.stderr.trim() + ' Nothing was changed.');
    }
    moved = true;
    // the hub's remembered check ("N commits behind") is out of date now: the next hub start looks again
    try { const j = readJson(stateFile); if (j?.last) { delete j.last; fs.writeFileSync(stateFile, JSON.stringify(j, null, 1) + '\n'); } } catch { }
    const nodeModules = fs.existsSync(path.join(dir, 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json'));
    if (plan.npm || !nodeModules) { log('Installing Node packages (npm ci) …'); if (npm(dir) !== 0) return fail('npm ci failed. The code is updated; run npm ci in ' + dir + ' and then start TakeLoop.'); }
    if (plan.desktopNpm && fs.existsSync(path.join(dir, 'desktop', 'node_modules'))) { log('Updating the desktop window packages (npm ci in desktop/, may download Electron) …'); if (npm(path.join(dir, 'desktop')) !== 0) log('npm ci in desktop/ failed; the browser window still works. Run npm ci in desktop/ later.'); }
    log('Refreshing the agent integrations …');
    if (lifecycle('refresh') !== 0) log('Refreshing the agent integrations reported a problem (see above). Run: node scripts/install.mjs refresh');
  } finally {
    try { fs.unlinkSync(lockFile); } catch { }
    if (wasRunning && !o.noRestart) { log('Starting TakeLoop again …'); if (lifecycle('open', ['--server']) !== 0) log('TakeLoop did not start again; open it with its launcher.'); }
  }
  if (!moved) return { code: 1, kind: plan.kind, plan, state: st };
  const after = await git(['describe', '--tags', '--always', '--exclude=pre-update-*', 'HEAD']);
  const to = after.code === 0 ? after.stdout.trim() : st.latest;
  log(`\nTakeLoop updated: ${st.current} → ${to}`);
  if (st.subjects.length) log(st.subjects.slice(0, MAX_SUBJECTS).map(s => '  ' + s).join('\n'));
  log(plan.sessionRestart ? 'The agent skill or tools changed: start a new Claude Code (or Codex / OpenCode) session to load them.' : 'Start a new agent session if one is open, so it uses the updated TakeLoop.');
  if (o.fromHub) record({ state: 'done', ok: true, from: st.current, to, tag: plan.tag, message: `Updated ${st.current} → ${to}` });
  return { code: 0, kind: plan.kind, plan, state: st, from: st.current, to, wasRunning };
}

export async function main(args) {
  let o; try { o = parseArgs(args); } catch (e) { console.error(e.message + '\n' + USAGE); return 1; }
  try { return (await selfUpdate(o)).code; } catch (e) { console.error('Update failed: ' + e.message); return 1; }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
