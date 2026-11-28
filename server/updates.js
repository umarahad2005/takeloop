// TakeLoop updates for installs that are git clones (`git clone …/takeloop.git`, setup run in place).
// Two halves share this file:
//   - the git facts (readGitState and its pure parsers), used by the hub and by scripts/self-update.mjs;
//   - the hub's background check (createUpdates): on hub start (at most once an hour, the result is remembered in
//     data/update-state.json) and every 12 h while a TakeLoop window listens, a time-boxed `git fetch origin` that never
//     blocks the hub, then "N commits behind". GET /api/update answers the strip at the top of the window (ui/updates.js).
//     "Update now" (and, with Settings → Install updates automatically, at most once a day while nothing is rendering)
//     starts scripts/self-update.mjs detached: it stops this hub, fast-forwards the clone and starts the hub again.
// Nothing here stores credentials: git uses the user's own (gh / Git Credential Manager); the background fetch never
// prompts (GIT_TERMINAL_PROMPT=0, GCM_INTERACTIVE=never). TAKELOOP_UPDATES=off (tests, scratch hubs) switches it off.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';

export const CHECK_EVERY_MS = 12 * 3600e3;
export const START_REUSE_MS = 3600e3;          // a hub restart within the hour reuses the last answer instead of fetching
export const AUTO_EVERY_MS = 24 * 3600e3;
export const FETCH_TIMEOUT_MS = 60e3;
export const MAX_SUBJECTS = 20;

// one git command; never throws. interactive: false = no credential prompt of any kind (background checks)
export function gitRunner({ interactive = false, env = process.env } = {}) {
  const gitEnv = { ...env, LC_ALL: 'C', LANG: 'C', ...(interactive ? {} : { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '' }) };
  if (!interactive) gitEnv.GIT_SSH_COMMAND ||= 'ssh -o BatchMode=yes';
  return (args, { cwd, timeoutMs = 30e3 } = {}) => new Promise(resolve => {
    execFile('git', args, { cwd, timeout: timeoutMs, windowsHide: true, env: gitEnv, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : err.killed ? 'timeout' : (err.code || 1)) : 0, stdout: String(stdout || ''), stderr: String(stderr || (err && !stdout ? err.message : '') || '') });
    });
  });
}

// ---------- pure parsers (tested)
// `git rev-list --left-right --count HEAD...origin/<b>` → "ahead<TAB>behind"
export function parseCounts(text) {
  const m = String(text || '').trim().match(/^(\d+)\s+(\d+)$/);
  return m ? { ahead: +m[1], behind: +m[2] } : null;
}
// `git status --porcelain=v1 --untracked-files=no`: changed tracked files (untracked files never block an update)
export function parsePorcelain(text) {
  return String(text || '').split(/\r?\n/).filter(l => l.length > 3 && !l.startsWith('??') && !l.startsWith('!!'))
    .map(l => ({ code: l.slice(0, 2), file: l.slice(3).replace(/^"(.*)"$/, '$1') }));
}
// `git log --format=%h %s`
export const parseSubjects = text => String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, MAX_SUBJECTS);
export const isAuthError = text => /authentication failed|could not read username|permission denied \(publickey|terminal prompts disabled|invalid username or password|access denied|403|401|repository not found|could not read from remote repository/i.test(String(text || ''));
export const isNetworkError = text => /could not resolve host|unable to access|failed to connect|connection (?:timed out|refused|reset)|network is unreachable|timed out|operation timed out/i.test(String(text || ''));
// a branch name we pass to git: plain characters only, never something git could read as an option
export const validBranch = b => typeof b === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(b) && !b.includes('..') && !b.endsWith('/') && !b.endsWith('.lock');
// what the counts mean
export function classify({ ahead = 0, behind = 0 } = {}) {
  return { upToDate: behind === 0, canFastForward: behind > 0 && ahead === 0, diverged: behind > 0 && ahead > 0, aheadOnly: behind === 0 && ahead > 0 };
}
const fold = (p, win) => { const r = path.resolve(p); return win ? r.toLowerCase() : r; };
export function samePath(a, b, { realpath = fs.realpathSync.native, win = process.platform === 'win32' } = {}) {
  try { return fold(realpath(a), win) === fold(realpath(b), win); } catch { return false; }
}

// Everything the strip and the self-update need to know about the clone in `dir`.
// The folder counts as a clone only when it is the top of its own work tree (a folder that merely sits inside another
// repository, e.g. a scratch copy under .test-tmp, is never fetched, merged or reset).
export async function readGitState(dir, { branch = null, run = gitRunner(), fetch = true, timeoutMs = FETCH_TIMEOUT_MS, realpath } = {}) {
  const git = (args, o = {}) => run(args, { cwd: dir, ...o });
  const st = { dir, isRepo: false, hasOrigin: false, origin: null, branch: null, localBranch: null, head: null, latestHash: null, ahead: 0, behind: 0, dirty: [], subjects: [], changedFiles: [], current: null, latest: null, fetched: false, fetchError: null, authError: false, offline: false, error: null };
  const top = await git(['rev-parse', '--show-toplevel']);
  if (top.code !== 0) { st.error = 'This TakeLoop folder is not a git clone.'; return st; }
  if (!samePath(top.stdout.trim(), dir, realpath ? { realpath } : {})) { st.error = 'This TakeLoop folder is inside another git repository, not a clone of its own.'; return st; }
  st.isRepo = true;
  const origin = await git(['remote', 'get-url', 'origin']);
  if (origin.code !== 0 || !origin.stdout.trim()) { st.error = 'This clone has no "origin" remote to update from.'; return st; }
  st.hasOrigin = true; st.origin = origin.stdout.trim().replace(/\/\/[^/@]*@/, '//');   // never show a token someone put in the URL
  const sym = await git(['symbolic-ref', '--short', '-q', 'HEAD']);
  st.localBranch = sym.code === 0 ? sym.stdout.trim() || null : null;
  st.branch = branch || st.localBranch || 'main';
  if (!validBranch(st.branch)) { st.error = 'Not a usable branch name: ' + st.branch; return st; }
  if (fetch) {
    const f = await git(['fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/' + st.branch + ':refs/remotes/origin/' + st.branch], { timeoutMs });
    if (f.code === 0) st.fetched = true;
    else { st.fetchError = (f.code === 'timeout' ? 'git fetch timed out. ' : '') + f.stderr.trim().split(/\r?\n/).slice(-3).join(' '); st.authError = isAuthError(f.stderr); st.offline = !st.authError && (f.code === 'timeout' || isNetworkError(f.stderr)); }
  }
  const ref = 'refs/remotes/origin/' + st.branch;
  const [head, latest] = await Promise.all([git(['rev-parse', '--verify', '-q', 'HEAD^{commit}']), git(['rev-parse', '--verify', '-q', ref + '^{commit}'])]);
  st.head = head.code === 0 ? head.stdout.trim() : null;
  if (latest.code !== 0) { st.error ||= st.fetchError ? 'Could not reach origin: ' + st.fetchError : 'origin has no branch "' + st.branch + '".'; return st; }
  st.latestHash = latest.stdout.trim();
  const counts = parseCounts((await git(['rev-list', '--left-right', '--count', 'HEAD...' + ref])).stdout);
  if (counts) Object.assign(st, counts);
  st.dirty = parsePorcelain((await git(['status', '--porcelain=v1', '--untracked-files=no'])).stdout);
  const describe = async r => { const d = await git(['describe', '--tags', '--always', '--exclude=pre-update-*', r]); return d.code === 0 ? d.stdout.trim() : r.slice(0, 7); };
  [st.current, st.latest] = await Promise.all([describe('HEAD'), describe(ref)]);
  if (st.behind) {
    st.subjects = parseSubjects((await git(['log', '--no-merges', '--format=%h %s', '-n', String(MAX_SUBJECTS), 'HEAD..' + ref])).stdout);
    st.changedFiles = (await git(['diff', '--name-only', 'HEAD', ref])).stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  }
  Object.assign(st, classify(st));
  return st;
}
// how to fix a failed fetch, in words
export function fetchHint(st) {
  if (st.authError) return 'git could not sign in to origin. If the repository is private, sign in once with the GitHub CLI: gh auth login, then gh auth setup-git (or sign in through Git Credential Manager). TakeLoop never stores tokens.';
  if (st.offline) return 'origin could not be reached (offline?). Try again later.';
  return '';
}

// ---------- the hub's background check
// deps: dir, dataDir, config() ({updates:{check,auto}}), run (git runner), busy(auto) → reason or null (auto: an agent
// waiting in tl_wait counts too), listening() → a window
// is open, launch(why) → starts the detached self-update, onChange(publicState), now(), enabled (false = never fetch)
export function createUpdates(deps) {
  const now = deps.now || Date.now, file = path.join(deps.dataDir, 'update-state.json'), lockFile = path.join(deps.dataDir, 'self-update.lock');
  const read = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; } };
  const save = patch => { const j = { ...read(), ...patch }; try { fs.mkdirSync(deps.dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(j, null, 1) + '\n'); } catch { } return j; };
  const settings = () => { const u = deps.config()?.updates || {}; return { check: u.check !== false, auto: u.auto === true }; };
  let st = read().last || null, checking = null;
  const updating = () => lockActive(lockFile, { now });
  function publicState() {
    const saved = read(), s = st || {}, set = settings();
    return {
      enabled: deps.enabled !== false, isRepo: !!s.isRepo, behind: s.behind || 0, ahead: s.ahead || 0, current: s.current || null, latest: s.latest || null, subjects: s.subjects || [],
      canFastForward: !!s.canFastForward && !(s.dirty || []).length, diverged: !!s.diverged, dirty: (s.dirty || []).length, branch: s.branch || null,
      error: s.error || null, hint: s.fetchError ? fetchHint(s) : '', checkedAt: s.checkedAt || 0, checking: !!checking,
      dismissed: !!s.latestHash && saved.dismissed === s.latestHash, updating: updating(), lastRun: saved.lastRun || null, check: set.check, auto: set.auto,
    };
  }
  async function check(why = 'manual') {
    if (deps.enabled === false) return publicState();
    if (why !== 'manual' && !settings().check) return publicState();
    if (checking) return checking;
    checking = (async () => {
      try {
        const s = await readGitState(deps.dir, { run: deps.run, fetch: true });
        const keep = { isRepo: s.isRepo, branch: s.branch, behind: s.behind, ahead: s.ahead, current: s.current, latest: s.latest, latestHash: s.latestHash, subjects: s.subjects,
          canFastForward: s.canFastForward, diverged: s.diverged, dirty: s.dirty, error: s.error, fetchError: s.fetchError, authError: s.authError, offline: s.offline, checkedAt: now() };
        // an offline check keeps the last good answer's numbers but says it could not look
        st = s.fetchError && st?.latestHash && !s.error ? { ...st, ...keep, behind: st.behind, subjects: st.subjects, latest: st.latest, latestHash: st.latestHash, canFastForward: st.canFastForward, diverged: st.diverged } : keep;
        save({ last: st });
      } catch (e) { st = { ...(st || {}), error: e.message, checkedAt: now() }; }
      finally { checking = null; }
      deps.onChange?.(publicState());
      maybeAuto();
      return publicState();
    })();
    return checking;
  }
  // Settings → Install updates automatically: at most once a day, only a clean fast-forward, never while busy.
  // The attempt is written down before the start, so a failing update cannot loop through hub restarts.
  function maybeAuto() {
    if (deps.enabled === false || !settings().auto || !st?.canFastForward || !(st.behind > 0) || (st.dirty || []).length || updating()) return false;
    if (deps.busy?.(true)) return false;
    const last = read().lastAuto || 0; if (now() - last < AUTO_EVERY_MS) return false;
    save({ lastAuto: now() });
    try { deps.launch('auto'); return true; } catch (e) { deps.log?.('updates: ' + e.message); return false; }
  }
  // "Update now": refused while busy or when there is nothing a fast-forward can do
  function run() {
    if (deps.enabled === false) throw Object.assign(new Error('Updates are switched off for this hub.'), { code: 409 });
    if (updating()) throw Object.assign(new Error('An update is already running.'), { code: 409 });
    if (!st?.canFastForward || (st.dirty || []).length) throw Object.assign(new Error(st?.diverged ? 'This copy and GitHub went separate ways; run TAKELOOP-UPDATE from the TakeLoop folder to see the choices.' : (st?.dirty || []).length ? 'This TakeLoop folder has local changes; run TAKELOOP-UPDATE from the TakeLoop folder to see them.' : 'No update to install.'), { code: 409 });
    const why = deps.busy?.(false); if (why) throw Object.assign(new Error(`Not now: ${why}. Update when it has finished.`), { code: 409 });
    save({ lastRun: { at: now(), state: 'starting', from: st.current, to: st.latest } });
    deps.launch('manual');
    return { ...publicState(), updating: true };
  }
  function later() { if (st?.latestHash) save({ dismissed: st.latestHash }); deps.onChange?.(publicState()); return publicState(); }
  // started by the hub after it listens
  function start({ setTimer = (f, ms) => setInterval(f, ms).unref?.(), later: defer = (f, ms) => setTimeout(f, ms).unref?.() } = {}) {
    if (deps.enabled === false) return;
    const fresh = st?.checkedAt && now() - st.checkedAt < START_REUSE_MS;
    defer(() => { if (!fresh) check('start').catch(() => { }); else maybeAuto(); }, 15e3);
    setTimer(() => tick(), 10 * 60e3);
  }
  function tick() {
    if (deps.listening?.() && now() - (st?.checkedAt || 0) >= CHECK_EVERY_MS) return check('interval');
    maybeAuto();
  }
  return { check, run, later, start, tick, state: publicState, maybeAuto };
}

// data/self-update.lock: {pid, at}; active while that process lives (and for at most 2 h)
export function lockActive(lockFile, { now = Date.now, alive = pidAlive } = {}) {
  let j; try { j = JSON.parse(fs.readFileSync(lockFile, 'utf8')); } catch { return false; }
  return !!j && Number.isInteger(j.pid) && now() - (+j.at || 0) < 2 * 3600e3 && alive(j.pid);
}
export function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

// "Update now" / automatic: scripts/self-update.mjs in its own detached process (it stops this hub and starts the new one),
// its output in data/self-update.log
export function launchSelfUpdate({ dir, dataDir, env = process.env, spawnImpl = spawn }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const out = fs.openSync(path.join(dataDir, 'self-update.log'), 'w');
  try {
    const c = spawnImpl(process.execPath, [path.join(dir, 'scripts', 'self-update.mjs'), '--from-hub'], { cwd: dir, env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
    c.on?.('error', () => { }); c.unref?.();
    return c.pid;
  } finally { fs.closeSync(out); }
}
