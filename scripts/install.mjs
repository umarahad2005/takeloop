// Thin shell entry points share their decisions here; runtime helpers never install OS packages silently.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import * as platformDefault from '../server/platform.js';
import { BRAND } from '../server/brand.js';
import { RETIRED_HELPER, FILM_DIR_RE } from '../server/compat.js';
import { initConfig, state, checkWorkspace } from './init-config.mjs';
import { detectEncoders } from '../server/encoders.js';
import { detectAgents, integrateAgents } from './agents.mjs';
import { desktopShell, openTakeLoop } from '../server/window.js';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BOOLS = new Set(['watch-found', 'gpu-encoder', 'global-rule', 'auto-open', 'shortcut', 'startup', 'example', 'desktop']);
export function parseOptions(args) {
  const out = { action: args.shift() || 'setup' };
  if (!['setup', 'update', 'uninstall', 'open', 'stop', 'validate-update', 'autostart', 'retire-legacy', 'refresh'].includes(out.action)) throw new Error('Unknown lifecycle action: ' + out.action);
  const aliases = { dryrun: 'dry-run', watchfound: 'watch-found', gpuencoder: 'gpu-encoder', globalrule: 'global-rule', autoopen: 'auto-open', noagent: 'no-agent', noguard: 'no-guard', noskill: 'no-skill', noshortcut: 'no-shortcut', startwithwindows: 'start-with-windows', serveronly: 'server' };
  for (let i = 0; i < args.length; i++) {
    const raw = args[i].replace(/^-+/, '').toLowerCase(), k = aliases[raw] || raw;
    if (!args[i].startsWith('-')) throw new Error('Unknown option: ' + args[i]);
    if (['dry-run', 'yes', 'server', 'help', 'launchers', 'no-agent', 'no-guard', 'no-skill', 'no-shortcut', 'start-with-windows', 'test'].includes(k)) out[k] = true;
    else if (BOOLS.has(k) || ['workspace', 'agents', 'target', 'source'].includes(k)) { let v = args[++i]; if (!v || v.startsWith('-')) throw new Error('Missing value for --' + k); if (BOOLS.has(k)) { v = v.toLowerCase(); if (!['ask', 'yes', 'no'].includes(v)) throw new Error('--' + k + ' must be ask, yes, or no'); } out[k] = v; }
    else throw new Error('Unknown option: ' + args[i]);
  }
  if (out['no-shortcut']) out.shortcut = 'no'; if (out['start-with-windows']) out.startup = 'yes'; if (out.test) out['dry-run'] = true;
  return out;
}
const read = (f, fallback = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return fallback; } };
const stat = f => { try { return fs.lstatSync(f); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const skipCode = n => new RegExp(`^(?:node_modules|render|${FILM_DIR_RE}|out)$`, 'i').test(n);
function checkCopy(from, to) {
  const src = stat(from), dst = stat(to); if (!src || src.isSymbolicLink()) return;
  if (dst?.isSymbolicLink()) throw new Error('Update target contains a symbolic link: ' + to);
  if (dst && src.isDirectory() !== dst.isDirectory()) throw new Error('Update source and target have different file types: ' + to);
  if (src.isDirectory()) for (const e of fs.readdirSync(from, { withFileTypes: true })) if (!skipCode(e.name)) checkCopy(path.join(from, e.name), path.join(to, e.name));
}
function write(f, text, mode) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, mode ? { mode } : undefined); if (mode) fs.chmodSync(f, mode); }
function copyTree(from, to, { exclusive = false, skip = () => false } = {}) {
  if (stat(to)?.isSymbolicLink()) throw new Error('Refusing to write through a symbolic link: ' + to);
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip(e.name)) continue;
    const src = path.join(from, e.name), dst = path.join(to, e.name);
    if (e.isSymbolicLink()) continue; // An update must not follow a link out of the supplied code tree.
    if (e.isDirectory()) copyTree(src, dst, { exclusive, skip });
    else if (e.isFile()) { if (stat(dst)?.isSymbolicLink()) throw new Error('Refusing to replace a symbolic link: ' + dst); fs.copyFileSync(src, dst, exclusive ? fs.constants.COPYFILE_EXCL : 0); fs.chmodSync(dst, fs.statSync(src).mode); }
  }
}
const ITEMS = ['server', 'ui', 'templates', 'brands', 'skill', 'claude', 'hooks', 'examples', 'engine-hooks', 'desktop', 'docs', 'scripts', 'CLAUDE.md', 'AGENTS.md', 'README.md', 'LICENSE', 'SETUP.cmd', 'UPDATE.cmd', 'UNINSTALL.cmd', 'update.ps1', 'setup.ps1', 'uninstall.ps1', 'open.cmd', 'setup.sh', 'update.sh', 'uninstall.sh', 'open.sh', 'TAKELOOP-UPDATE.cmd', 'takeloop-update.sh', 'package.json', 'package-lock.json'];
const casePath = (value, platform) => platform.casePath ? platform.casePath(value) : platform.IS_WIN ? String(value).toLowerCase() : String(value);
export function validateUpdatePaths(source, target, { platform = platformDefault, realpath = fs.realpathSync } = {}) {
  const sourceReal = realpath(source), targetReal = realpath(target), src = casePath(sourceReal, platform), dst = casePath(targetReal, platform);
  if (src === dst) return { same: true, source: sourceReal, target: targetReal };
  const rel = path.relative(src, dst), reverse = path.relative(dst, src);
  if ((!rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) || (!reverse.startsWith('..' + path.sep) && !path.isAbsolute(reverse))) throw new Error('Source and target must be separate folders, not nested');
  return { same: false, source: sourceReal, target: targetReal };
}
function processMatches(p, install, platform) {
  if (!/^node(?:js|\.exe)?$/i.test(path.basename(p.name || ''))) return false;
  const cmd = casePath(String(p.cmd || '').replace(/\\/g, '/'), platform), head = cmd.match(/^(?:"[^"]+"|\S+)\s+/), script = casePath(path.join(install, 'server', 'hub.js').replace(/\\/g, '/'), platform);
  if (!head) return false;
  const args = cmd.slice(head[0].length);
  return args === script || args.startsWith(script + ' ') || args === '"' + script + '"' || args.startsWith('"' + script + '" ');
}
// Windows and Unix lifecycle scripts share the same ownership/queue/termination checks.
export async function stopInstalledHub({ install, platform, port, request, stopPid, delay, dryRun = false, onAction = () => {} }) {
  if (dryRun) { onAction('check the render queue and stop only the server belonging to ' + install); return; }
  const all = await platform.processList(); if (!Array.isArray(all)) throw new Error('Cannot inspect running processes; nothing was stopped');
  const procs = all.filter(p => processMatches(p, install, platform)), base = 'http://127.0.0.1:' + port, ping = await request(base + '/api/ping');
  if (!ping && procs.length) throw new Error('Cannot inspect this running server; nothing was stopped. Close TakeLoop and retry.');
  if (ping && ping.app !== 'takeloop') throw new Error('The configured port belongs to another program; no server was stopped');
  if (ping && !procs.some(p => p.pid === ping.pid)) throw new Error('The configured port belongs to another process; no server was stopped');
  if (ping) {
    const jobs = await request(base + '/api/jobs'); if (!Array.isArray(jobs)) throw new Error('Cannot inspect the running render queue; nothing changed');
    if (jobs.some(j => ['running', 'queued'].includes(j.state))) throw new Error('Renders are running or queued; run this again when they finish');
    const clean = await request(base + '/api/disk/clean'); if (!clean) throw new Error('Cannot inspect cleanup state; nothing changed'); if (clean.state === 'running') throw new Error('Cleanup is running; run this again when it finishes');
  }
  if (procs.some(p => p.start == null || p.start === '')) throw new Error('Cannot verify server process identity; nothing was stopped');
  for (const p of procs) {
    const current = (await platform.processList())?.find(row => row.pid === p.pid);
    if (!current || current.start !== p.start || !processMatches(current, install, platform)) throw new Error('Server process identity changed; nothing else was stopped');
    onAction('stop this install\'s server (pid ' + p.pid + ')'); stopPid(p.pid);
  }
  if (procs.length) {
    for (let i = 0; i < 20; i++) { await delay(100); const rows = await platform.processList(); if (!Array.isArray(rows)) throw new Error('Cannot verify the server stopped; code was left unchanged'); if (!rows.some(p => processMatches(p, install, platform))) return; }
    throw new Error('TakeLoop is still running; code was left unchanged. Close it and retry');
  }
}
// Retired Windows files of an older install: the compiled guard helper (+ its source, build script and backups) and,
// with `launchers`, the old hidden VBScript -> PowerShell launcher, once update.ps1 has re-pointed the shortcut and the
// start-up entry to Node. Everything goes to the Recycle Bin (never a hard delete); nothing old is executed.
export const LEGACY_LAUNCHERS = ['open.vbs', 'open.ps1'];
export function legacyFiles(install, { launchers = false, list = d => { try { return fs.readdirSync(d); } catch { return []; } } } = {}) {
  const guard = path.join(install, 'guard');
  const seen = new Set(), helpers = [...RETIRED_HELPER.exes, ...list(guard).filter(n => RETIRED_HELPER.exeOrBackup.test(n))].filter(n => { const key = n.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; }).map(n => path.join(guard, n));
  const extras = [RETIRED_HELPER.source, 'build.ps1', 'tests'].map(n => path.join(guard, n)).concat(launchers ? LEGACY_LAUNCHERS.map(n => path.join(install, n)) : []);
  return { helpers, extras };
}
export function validateLegacyPaths(install, candidates, { platform = platformDefault, realpath = fs.realpathSync, lstat = stat, list = p => fs.readdirSync(p) } = {}) {
  const root = path.resolve(install), canonicalRoot = realpath(root);
  const inside = (candidate, parent) => { const rel = path.relative(casePath(parent, platform), casePath(candidate, platform)); return !rel || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)); };
  const visit = candidate => {
    candidate = path.resolve(candidate); if (!inside(candidate, root) || candidate === root) throw new Error('Legacy path is outside the installation; left unchanged');
    let current = root;
    for (const part of path.relative(root, candidate).split(path.sep)) { current = path.join(current, part); const info = lstat(current); if (!info) return; if (info.isSymbolicLink()) throw new Error('Legacy path contains a symbolic link or junction; left unchanged'); }
    const info = lstat(candidate); if (!info) return;
    if (!inside(realpath(candidate), canonicalRoot)) throw new Error('Legacy path resolves outside the installation; left unchanged');
    if (info.isDirectory()) for (const name of list(candidate)) visit(path.join(candidate, name));
  };
  for (const candidate of candidates) visit(candidate);
}
export async function retireLegacyAgent({ install, platform, stopPid, delay, dryRun = false, launchers = false, onAction = () => {}, exists = fs.existsSync, list, validatePaths = validateLegacyPaths }) {
  // Validate before listing guard: a junction must not make even discovery visit another installation.
  validatePaths(install, [path.join(install, 'guard')], { platform });
  const { helpers: files, extras } = legacyFiles(install, { launchers, list });
  validatePaths(install, [...files, ...extras], { platform });
  if (dryRun) { onAction('stop already-running owned legacy helpers and move retired helper' + (launchers ? ' and launcher' : '') + ' files to the Recycle Bin without executing them'); return; }
  const owns = p => {
    if (!RETIRED_HELPER.exeName.test(p.name || '')) return false;
    const first = String(p.cmd || '').match(/^(?:"([^"]+)"|(\S+))/), exe = first && casePath((first[1] || first[2]).replace(/\\/g, '/'), platform);
    return exe && files.some(f => exe === casePath(f.replace(/\\/g, '/'), platform));
  };
  const rows = await platform.processList(); if (!Array.isArray(rows)) throw new Error('Cannot inspect legacy helpers; their files were left unchanged');
  const owned = rows.filter(owns);
  if (owned.some(p => p.start == null || p.start === '' || !Number.isSafeInteger(p.pid) || p.pid <= 1)) throw new Error('Cannot verify legacy helper identity; nothing was stopped');
  for (const p of owned) {
    const current = (await platform.processList())?.find(row => row.pid === p.pid);
    if (!current || current.start !== p.start || !owns(current)) throw new Error('Legacy helper identity changed; nothing else was stopped');
    onAction('stop the already-running legacy helper (pid ' + p.pid + ')'); stopPid(p.pid);
  }
  if (owned.length) for (let i = 0; ; i++) {
    if (i === 20) throw new Error('A legacy helper is still running; its files were left unchanged');
    await delay(100); const after = await platform.processList(); if (!Array.isArray(after)) throw new Error('Cannot verify legacy helpers stopped; their files were left unchanged'); if (!after.some(owns)) break;
  }
  validatePaths(install, [...files, ...extras], { platform });
  const present = [...files, ...extras].filter(exists);
  if (present.length) { onAction('move retired legacy files to the Recycle Bin: ' + present.map(f => path.relative(install, f)).join(', ')); const result = await platform.trash(present); if (result.some(r => !r.ok) || result.length !== present.length) throw new Error('Some legacy helper files could not be moved to the Recycle Bin; no deletion fallback was used'); }
  await platform.cleanupLegacyAutostart?.();
}
export async function runInstaller(options, { hub = ROOT, platform = platformDefault, env = process.env, log = console.log, ask, run = (f, a, opts) => spawnSync(f, a, { stdio: 'inherit', ...opts }), request = async url => { try { const r = await fetch(url, { signal: AbortSignal.timeout(1500) }); return r.ok ? await r.json() : null; } catch { return null; } }, spawnServer = (f, a, opts) => spawn(f, a, opts), stopPid = pid => process.kill(pid, 'SIGTERM'), delay = ms => new Promise(r => setTimeout(r, ms)), agents = integrateAgents, discover, encoderDetect = detectEncoders, launch = true, platformForInstall = install => platformDefault.createPlatform({ hubDir: install, env, home: platform.dirs.home }), resolveInstall = fs.realpathSync, spawnWindow = (f, a, opts) => spawn(f, a, opts) } = {}) {
  const dry = !!options['dry-run'], quiet = dry || options.yes, home = platform.dirs.home, data = env.TAKELOOP_DATA_DIR || path.join(hub, 'data');
  const actions = [], warnings = [], say = s => { actions.push((dry ? 'would ' : '') + s); log((dry ? '[dry run] ' : '') + s); };
  const warn = s => { warnings.push(s); log(s); };
  let reader;
  const question = ask || (async prompt => { reader ||= createInterface({ input: process.stdin, output: process.stdout }); return reader.question(prompt); });
  const yesNo = async (key, prompt, recommended, saved = {}) => {
    const value = options[key] && options[key] !== 'ask' ? options[key] : saved[key];
    if (value === 'yes' || value === 'no') return value === 'yes';
    if (quiet) return recommended;
    while (true) { const a = (await question(prompt + (recommended ? ' [Y/n] ' : ' [y/N] '))).trim().toLowerCase(); if (!a) return recommended; if (['y', 'yes'].includes(a)) return true; if (['n', 'no'].includes(a)) return false; }
  };
  const markerFile = path.join(platform.dirs.config, ...(platform.IS_WIN ? ['TakeLoop'] : []), 'install.json');
  const entryFile = path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'applications', 'takeloop.desktop');
  const desktopFile = path.join(platform.dirs.desktop, platform.IS_MAC ? 'TakeLoop.command' : 'TakeLoop.desktop');
  const shellQuote = s => "'" + String(s).replaceAll("'", "'\\''") + "'";
  const owned = (f, install) => { try { return fs.readFileSync(f, 'utf8').includes('# TakeLoop install: ' + install + '\n'); } catch { return false; } };
  const referencesClear = (state, install) => {
    if (state?.error) return false; if (!state?.exists || state.owned) return true; if (!state.install) return false;
    try { return casePath(resolveInstall(state.install), platform) !== casePath(resolveInstall(install), platform); } catch { return false; }
  };
  const startupDetails = async (p, install) => { if (p.getAutostartState) return p.getAutostartState(); const enabled = await p.getAutostart(); return { exists: enabled, owned: enabled, install: enabled ? install : null }; };
  const warnRetainedLaunchers = install => { if (LEGACY_LAUNCHERS.some(f => fs.existsSync(path.join(install, f)))) warn('Old launcher files were kept because a shortcut or login entry could still use them. Check that entry in Windows before retiring the files.'); };
  const packageInstall = (install, force = false) => {
    if (!force && fs.existsSync(path.join(install, 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json')) && fs.existsSync(path.join(install, 'node_modules', 'puppeteer-core', 'package.json'))) { say('keep installed Node packages'); return; }
    say('install Node packages with npm ci');
    if (!dry && npm(['ci', '--no-audit', '--no-fund'], install).status !== 0) throw new Error('npm ci failed; install Node dependencies before continuing');
  };
  // the one runtime package command (Windows: a fixed cmd plan from platform.shellCommand)
  const npm = (args, cwd) => { const p = platform.IS_WIN ? platform.shellCommand(['npm', ...args].join(' ')) : { file: 'npm', args, opts: {} }; return run(p.file, p.args, { ...p.opts, cwd, env }); };
  // TakeLoop's own desktop window (optional): Electron in <install>/desktop/node_modules. npm ci (npm install without a
  // lockfile) fetches the package; the electron package's install.js downloads its program (about 100 MB) with the
  // installed Node. A failure is a warning: TakeLoop then opens in a browser window as before.
  const desktopInstall = (install, force = false) => {
    const dir = path.join(install, 'desktop');
    if (!fs.existsSync(path.join(dir, 'package.json'))) { warn('This copy of TakeLoop has no desktop folder; it opens in a browser window.'); return false; }
    if (!force && desktopShell({ hubDir: install }).available) { say('keep the installed desktop window (Electron in ' + path.join(dir, 'node_modules') + ')'); return true; }
    const args = fs.existsSync(path.join(dir, 'package-lock.json')) ? ['ci', '--no-audit', '--no-fund'] : ['install', '--no-audit', '--no-fund'];
    say('install the desktop window: npm ' + args[0] + ' in ' + dir + ', then download Electron (about 100 MB)');
    if (dry) return true;
    const failed = what => { warn('The desktop window could not be installed (' + what + '); TakeLoop opens in a browser window. Retry later with: cd desktop && npm install && npm start (the first start downloads Electron)'); return false; };
    if (npm(args, dir).status !== 0) return failed('npm ' + args[0] + ' failed');
    const fetchBinary = path.join(dir, 'node_modules', 'electron', 'install.js');
    if (!fs.existsSync(fetchBinary) || run(process.execPath, [fetchBinary], { cwd: dir, env }).status !== 0) return failed('the Electron download failed');
    if (!desktopShell({ hubDir: install }).available) return failed('Electron was not found after the download');
    return true;
  };
  const settings = install => {
    const f = path.join(env.TAKELOOP_DATA_DIR || path.join(install, 'data'), 'config.json'); if (!fs.existsSync(f)) return {};
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('expected an object'); return j; }
    catch (e) { throw new Error('Cannot read ' + f + '; nothing changed (' + e.message + ')'); }
  };
  const portOf = install => { const cfg = settings(install), n = +(env.TAKELOOP_PORT || cfg.port || BRAND.port); if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('Invalid local TakeLoop port'); return n; };
  const stopInstall = install => stopInstalledHub({ install, platform, port: portOf(install), request, stopPid, delay, dryRun: dry, onAction: say });
  // the owned Start-menu entry (Windows): TakeLoop.lnk in the user's Start menu Programs, same checks as the Desktop one
  const startEntry = async (p, on) => {
    say(on ? 'create or refresh the owned Start-menu entry TakeLoop (pin it to the taskbar from there)' : 'move this install\'s Start-menu entry to the Recycle Bin');
    if (!dry) try { await p.setShortcut(on, 'start'); } catch (e) { warn('Start-menu entry: ' + e.message); }
  };
  // Windows shortcut icon: data/app.ico drawn from ui/icon.svg by the desktop window itself (--write-icon), once
  const shortcutIcon = install => {
    const ico = path.join(install, 'data', 'app.ico'), shell = desktopShell({ hubDir: install });
    if (!platform.IS_WIN || fs.existsSync(ico)) return;
    say('draw the shortcut icon ' + ico + ' from ui/icon.svg');
    if (dry || !shell.available) return;
    fs.mkdirSync(path.dirname(ico), { recursive: true });
    const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/^ELECTRON_/i.test(k)));
    if (run(shell.electronPath, [shell.dir, '--write-icon=' + ico], { cwd: shell.dir, env: clean }).status !== 0 || !fs.existsSync(ico)) log('The shortcut icon could not be drawn; the shortcut uses the program icon.');
  };
  let desktopPlanned = false;   // a dry-run setup that would install the desktop window
  const willDesktop = install => { let w = 'auto'; try { w = settings(install).window || 'auto'; } catch { } return w !== 'browser' && (desktopPlanned || desktopShell({ hubDir: install }).available); };
  const open = async install => {
    const base = 'http://127.0.0.1:' + portOf(install);
    if (dry) { say('start the local hub if needed' + (options.server ? ' (server only)' : ' and open ' + (willDesktop(install) ? 'TakeLoop\'s desktop window' : 'its browser window'))); return; }
    let ping = await request(base + '/api/ping');
    if (ping && ping.app !== 'takeloop') throw new Error('Another program is using the TakeLoop port');
    if (ping) { const procs = await platform.processList(); if (!Array.isArray(procs)) throw new Error('Cannot verify which TakeLoop install is using this port'); if (!procs.some(p => p.pid === ping.pid && processMatches(p, install, platform))) throw new Error('Another TakeLoop install is using this port'); }
    if (!ping) {
      const c = spawnServer(process.execPath, [path.join(install, 'server', 'hub.js')], { cwd: install, detached: true, stdio: 'ignore', env, ...(platform.IS_WIN ? { windowsHide: true } : {}) });
      let spawnError; c.on('error', e => { spawnError = e; }); c.unref();
      for (let i = 0; i < 40 && !ping && !spawnError; i++) { await delay(250); ping = await request(base + '/api/ping'); }
      if (!ping) throw new Error('TakeLoop did not start: ' + (spawnError?.message || 'check Node.js and data/config.json'));
      if (ping.app !== 'takeloop' || ping.pid !== c.pid) throw new Error('Another program acquired the TakeLoop port; no window was opened');
    }
    // the desktop window when installed (config "window": auto | desktop | browser), else the browser app window
    if (!options.server) await openTakeLoop(base, { config: settings(install), hubDir: install, env, platform, spawn: spawnWindow });
    say('TakeLoop is available at ' + base);
  };
  try {
    if (options.help) { log('Usage: ./setup.sh [--dry-run] [--yes] [--workspace PATH] [--agents claude,codex,opencode] [--watch-found yes|no] [--gpu-encoder yes|no] [--global-rule yes|no] [--auto-open yes|no] [--shortcut yes|no] [--startup yes|no] [--example yes|no] [--desktop yes|no]\n./update.sh [--target PATH] [--dry-run]\n./uninstall.sh [--dry-run]\n./open.sh [--server]'); return { actions, warnings }; }
    if (options.action === 'validate-update') { const result = validateUpdatePaths(options.source || hub, options.target || hub, { platform }); if (result.same) throw new Error('Source and target refer to the same folder; nothing to update'); say('source and target are separate folders'); return { actions, warnings }; }
    if (options.action === 'stop') { await stopInstall(path.resolve(options.target || hub)); return { actions, warnings }; }
    if (options.action === 'autostart') {
      if (options.startup === 'ask') throw new Error('Choose --startup yes or no explicitly');
      if (options.startup && !dry) await platform.setAutostart(options.startup === 'yes');
      const result = { enabled: await platform.getAutostart(), ...(dry && options.startup ? { wouldSet: options.startup === 'yes' } : {}) }; log(JSON.stringify(result)); return result;
    }
    if (options.action === 'retire-legacy') { await retireLegacyAgent({ install: path.resolve(options.target || hub), platform, stopPid, delay, dryRun: dry, launchers: !!options.launchers, onAction: say }); return { actions, warnings }; }
    if (options.action === 'open') { await open(hub); return { actions, warnings }; }
    if (options.action === 'setup') {
      if (+process.versions.node.split('.')[0] < 22) throw new Error('Node.js 22 or newer is required');
      const ffmpeg = platform.findTool('ffmpeg'), browser = platform.findBrowser().path;
      if (!ffmpeg) warn(platform.IS_WIN ? 'ffmpeg is missing. Install it with: winget install -e --id Gyan.FFmpeg.' : platform.IS_MAC ? 'ffmpeg is missing. With Homebrew, run: brew install node ffmpeg.' : 'ffmpeg is missing. Install it using your distribution: sudo apt install ffmpeg; sudo dnf install ffmpeg; or sudo pacman -S ffmpeg.');
      if (!browser) warn(platform.IS_WIN ? 'Install Edge or Chrome for rendering. Chrome: winget install -e --id Google.Chrome.' : platform.IS_MAC ? 'Install Google Chrome from google.com/chrome or use: brew install --cask google-chrome.' : 'Install a native Chrome or Chromium package. Flatpak and Snap browsers cannot be driven reliably for renders.');
      const st = state({ dataDir: data, ...(discover ? { discover } : {}) }); if (st.error) throw new Error(st.error);
      packageInstall(hub);
      const answersFile = path.join(data, 'setup-answers.json'), saved = read(answersFile, {}), answers = { ...saved };
      for (const [old, key] of Object.entries({ globalRule: 'global-rule', watchFound: 'watch-found', gpuEncoder: 'gpu-encoder' })) if (saved[old] != null && saved[key] == null) saved[key] = saved[old];
      let chosen = options.agents ? options.agents.split(',').map(s => s.trim()).filter(Boolean) : Array.isArray(saved.agents) ? saved.agents : typeof saved.agents === 'string' ? saved.agents.split(',').map(s => s.trim()) : null;
      if (!chosen?.length) {
        const found = detectAgents({ home, env });
        if (found.length === 1 || quiet) chosen = found.length ? found : ['claude'];
        else { const a = (await question('Which agents? claude, codex, opencode, or several separated by commas [' + (found.join(',') || 'claude') + '] ')).trim(); chosen = (a || found.join(',') || 'claude').split(',').map(s => s.trim()); }
      }
      if (chosen.some(a => !['claude', 'codex', 'opencode'].includes(a))) throw new Error('--agents must contain claude, codex and/or opencode'); answers.agents = chosen;
      let workspace = st.workspace || options.workspace;
      if (!workspace && !quiet) workspace = (await question('Where should your video work live? [' + st.defaultWorkspace + '] ')).trim();
      workspace ||= st.defaultWorkspace;
      if (!st.installed) { const why = checkWorkspace(workspace, hub); if (why) throw new Error(why); }
      if (!st.installed && st.discovered.length) for (const r of st.discovered) log('Found video folder: ' + r.path);
      const watch = !st.installed && st.discovered.length && await yesNo('watch-found', 'Also watch these video folders?', false, saved) ? st.discovered.map(r => r.path) : [];
      if (!st.installed) answers['watch-found'] = watch.length ? 'yes' : 'no';
      let encoder = st.encoder;
      if (!encoder) {
        const det = ffmpeg ? await encoderDetect({ ffmpeg, cacheFile: dry ? null : path.join(data, 'encoders.json'), ...(dry ? { dryRun: true } : {}) }) : { available: [] };
        const useGpu = options['gpu-encoder'] === 'no' || (options['gpu-encoder'] == null && saved['gpu-encoder'] === 'no') ? false : det.available.some(e => e !== 'x264') ? await yesNo('gpu-encoder', 'Use the graphics card for renders?', true, saved) : true;
        encoder = useGpu ? 'auto' : 'x264'; answers['gpu-encoder'] = useGpu ? 'yes' : 'no';
      }
      const result = initConfig({ dataDir: data, hubDir: hub, workspace, watch, encoder, dryRun: dry, ...(discover ? { discover } : {}) }); for (const s of result.actions) say(s.replace(/^would /, ''));
      const rule = await yesNo('global-rule', "Add the rule that every video your agents make or change is shown in TakeLoop for review (rendered only when you ask) to the agents' global rules?", true, saved); answers['global-rule'] = rule ? 'yes' : 'no';
      const claude = chosen.includes('claude'), autoOpen = claude ? await yesNo('auto-open', "Add TakeLoop's Claude Code hook (every new video Claude Code makes opens in TakeLoop; TakeLoop's Stop button can stop Claude Code)?", true, saved) : null;
      if (claude) answers['auto-open'] = autoOpen ? 'yes' : 'no';
      if (dry) log('[dry run] answers: global rule ' + answers['global-rule'] + (claude ? ', auto-open hook ' + answers['auto-open'] : ' (auto-open hook: Claude Code only)'));
      const integration = await agents({ agents: chosen, hub, home, env, globalRule: rule, autoOpen, dryRun: dry }); for (const s of integration.actions) log(s); for (const e of integration.errors) warn(e);
      if (!dry && !st.installed) { const f = path.join(data, 'config.json'), cfg = read(f, {}); cfg.agentName = integration.agentName; write(f, JSON.stringify(cfg, null, 1) + '\n'); }
      // an installed desktop window counts as yes (never removed by setup); otherwise the saved answer, else ask (no with --yes); before the
      // launchers (their icon is drawn by the desktop window; with it installed the Start-menu entry is added too)
      const hasDesktop = desktopShell({ hubDir: hub }).available;
      const desktop = await yesNo('desktop', "Use TakeLoop's own desktop window (downloads Electron, about 100 MB)?", false, hasDesktop && options.desktop !== 'no' ? { ...saved, desktop: 'yes' } : saved);
      answers.desktop = desktop ? 'yes' : 'no';
      if (desktop) desktopPlanned = desktopInstall(hub) && dry;
      else if (hasDesktop) log('The desktop window stays installed in ' + path.join(hub, 'desktop', 'node_modules') + '; Settings → "Open TakeLoop in" chooses the window.');
      const desktopReady = desktopPlanned || desktopShell({ hubDir: hub }).available;
      const priorShortcut = platform.IS_WIN ? await platform.getShortcut() : null;
      const makeShortcut = await yesNo('shortcut', 'Add a Desktop shortcut?', true, priorShortcut?.owned ? { ...saved, shortcut: 'yes' } : saved); answers.shortcut = makeShortcut ? 'yes' : 'no';
      // data/app.ico is only the shortcut's (and Start-menu entry's) icon: drawn (Electron starts once) only when one is made
      if (desktopReady && makeShortcut) shortcutIcon(hub);
      if (/[\r\n]/.test(hub)) throw new Error('Move this TakeLoop install to a path without line breaks before creating launchers');
      let legacyLaunchersSafe = referencesClear(priorShortcut, hub) && (!priorShortcut?.owned || makeShortcut);
      if (platform.IS_WIN) {
        if (makeShortcut) { say('create or refresh the owned Desktop shortcut through the installed Node runtime' + (desktopReady ? " (it opens TakeLoop's desktop window, or the browser window when Settings says so)" : '')); if (!dry) try { await platform.setShortcut(true); } catch (e) { legacyLaunchersSafe = false; warn(e.message); } }
        // with the desktop window: also a Start-menu entry "TakeLoop" (it can be pinned to the taskbar)
        if (makeShortcut && (desktopReady || (await platform.getShortcut('start')).owned)) await startEntry(platform, true);
      } else {
        const entry = platform.IS_MAC ? '#!/bin/bash\n# TakeLoop install: ' + hub + '\nset -euo pipefail\nexport PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"\nexec ' + shellQuote(process.execPath) + ' ' + shellQuote(path.join(hub, 'scripts', 'install.mjs')) + ' open "$@"\n' : '# TakeLoop install: ' + hub + '\n' + platform.desktopEntry(false);
        for (const f of [...(platform.IS_MAC ? [] : [entryFile]), ...(makeShortcut ? [desktopFile] : [])]) {
          if (fs.existsSync(f) && !owned(f, hub)) { warn('Shortcut belongs to another install; left unchanged: ' + f); continue; }
          say('write launcher ' + f); if (!dry) write(f, entry, 0o755);
        }
      }
      if (platform.IS_MAC && makeShortcut) log('The Desktop TakeLoop.command opens Terminal briefly. If macOS blocks its first launch, use Open Anyway in Privacy & Security, then open it again.');
      const priorStartupState = platform.IS_WIN ? await startupDetails(platform, hub) : null, priorStartup = !!priorStartupState?.owned;
      if (platform.IS_WIN) { legacyLaunchersSafe &&= referencesClear(priorStartupState, hub); if (priorStartupState.error) warn(priorStartupState.error); }
      const startup = await yesNo('startup', 'Start TakeLoop quietly when you log in?', false, priorStartup ? { ...saved, startup: 'yes' } : saved); answers.startup = startup ? 'yes' : 'no';
      if (startup || (platform.IS_WIN && priorStartup)) { say(startup ? 'enable TakeLoop at login (server only)' : 'disable this install at login'); if (!dry) try { const r = await platform.setAutostart(startup); if (r?.code) throw new Error(r.stderr || 'Could not change autostart'); } catch (e) { legacyLaunchersSafe = false; warn(e.message); } }
      if (platform.IS_WIN) { if (!legacyLaunchersSafe) warnRetainedLaunchers(hub); await retireLegacyAgent({ install: hub, platform, stopPid, delay, dryRun: dry, launchers: legacyLaunchersSafe, onAction: say }); }
      const exampleDest = path.join(result.workspace, 'films', 'hello-film'), hasExample = fs.existsSync(path.join(exampleDest, 'index.html'));
      const example = !hasExample && await yesNo('example', 'Add the 10-second example film?', true, saved); answers.example = example || hasExample ? 'yes' : 'no';
      if (example) {
        say('copy the example film to ' + exampleDest);
        if (!dry) { if (fs.existsSync(exampleDest)) warn('The example destination already exists; left unchanged'); else { copyTree(path.join(hub, 'examples', 'hello-film'), exampleDest, { exclusive: true, skip: n => new RegExp(`^(?:node_modules|render|${FILM_DIR_RE}|out|takeloop-project\\.json)$`, 'i').test(n) }); const meta = path.join(hub, 'examples', 'hello-film', 'takeloop-project.json'); if (fs.existsSync(meta)) write(path.join(exampleDest, '.takeloop', 'project.json'), fs.readFileSync(meta, 'utf8')); } }
      }
      say('remember setup answers and this installation'); if (!dry) { write(answersFile, JSON.stringify(answers, null, 2) + '\n'); write(markerFile, JSON.stringify({ hub }, null, 2) + '\n'); }
      log('Video workspace: ' + result.workspace + '. Start a new agent session to load the tl_* tools.');
      if (launch) await open(hub);
      return { actions, warnings, workspace: result.workspace };
    }
    if (options.action === 'refresh') {   // in place, after scripts/self-update.mjs moved this git clone: no copy, the remembered agents
      const saved = read(path.join(data, 'setup-answers.json'), {}), chosen = Array.isArray(saved.agents) && saved.agents.length ? saved.agents : ['claude', 'codex', 'opencode'];
      if (!options['no-skill']) { const integration = await agents({ action: 'refresh', agents: chosen, hub, home, env, dryRun: dry }); for (const s of integration.actions) log(s); for (const e of integration.errors) warn(e); }
      if (platform.IS_WIN) {
        const shortcut = await platform.getShortcut(); if (shortcut.error) warn(shortcut.error);
        if (shortcut.owned) { say('refresh the installed Desktop shortcut through Node'); if (!dry) try { await platform.setShortcut(true); } catch (e) { warn(e.message); } }
        try { const startup = await startupDetails(platform, hub); if (startup.error) warn(startup.error); if (startup.owned) { say('refresh this install at login through Node'); if (!dry) await platform.setAutostart(true); } } catch (e) { warn(e.message); }
      }
      log('Refresh complete.'); return { actions, warnings };
    }
    if (options.action === 'update') {
      let targetName = options.target || read(markerFile, {})?.hub;
      if (!targetName && platform.IS_WIN) {
        const shortcut = await platform.getShortcut(); if (shortcut.error) throw new Error(shortcut.error); targetName = shortcut.install;
        if (!targetName) { const oldDefault = path.join(platform.dirs.desktop, 'TakeLoop'); if (fs.existsSync(path.join(oldDefault, 'server', 'hub.js'))) targetName = oldDefault; }
        if (!targetName && fs.existsSync(path.join(hub, 'data', 'config.json'))) targetName = hub;
      }
      if (!targetName && platform.IS_WIN) throw new Error('No installed TakeLoop found; use --target PATH or run SETUP.cmd first');
      const target = path.resolve(targetName || hub);
      if (!fs.existsSync(path.join(target, 'server', 'hub.js'))) throw new Error('No installed TakeLoop found; use --target PATH or run setup.sh first');
      const paths = validateUpdatePaths(hub, target, { platform });
      if (paths.same) { say('keep this install (source and target are the same; no copy needed)'); return { actions, warnings }; }
      for (const name of ITEMS) checkCopy(path.join(hub, name), path.join(target, name));
      if (stat(path.join(target, 'data'))?.isSymbolicLink() || stat(path.join(target, 'data', 'update-backup'))?.isSymbolicLink()) throw new Error('Update backup folder contains a symbolic link; nothing changed');
      settings(target);
      await stopInstall(target);
      const lockBefore = fs.existsSync(path.join(target, 'package-lock.json')) ? fs.readFileSync(path.join(target, 'package-lock.json'), 'utf8') : null;
      const desktopLock = root => { try { return fs.readFileSync(path.join(root, 'desktop', 'package-lock.json'), 'utf8'); } catch { return null; } };
      const hadDesktop = fs.existsSync(path.join(target, 'desktop', 'node_modules', 'electron', 'package.json')), desktopChanged = desktopLock(target) !== desktopLock(hub);
      const backup = path.join(target, 'data', 'update-backup', new Date().toISOString().replace(/[:.]/g, '-'));
      say('back up replaced code to ' + backup + ' and copy the new code (data and projects stay)');
      if (!dry) for (const name of ITEMS) {
        const src = path.join(hub, name), dst = path.join(target, name); if (!fs.existsSync(src)) continue;
        if (fs.lstatSync(src).isSymbolicLink()) continue;
        if (fs.existsSync(dst)) { if (fs.lstatSync(dst).isSymbolicLink()) throw new Error('Update target contains a symbolic link: ' + dst); if (fs.statSync(dst).isDirectory()) copyTree(dst, path.join(backup, name), { skip: n => n === 'node_modules' }); else { fs.mkdirSync(path.dirname(path.join(backup, name)), { recursive: true }); fs.copyFileSync(dst, path.join(backup, name)); } }
        if (fs.statSync(src).isDirectory()) copyTree(src, dst, { skip: skipCode }); else { fs.copyFileSync(src, dst); fs.chmodSync(dst, fs.statSync(src).mode); }
      }
      const lockAfter = fs.existsSync(path.join(target, 'package-lock.json')) ? fs.readFileSync(path.join(target, 'package-lock.json'), 'utf8') : null;
      packageInstall(target, lockBefore !== lockAfter);
      // an installed desktop window stays (the copy skips node_modules); a changed Electron version is installed again
      if (hadDesktop) desktopInstall(target, desktopChanged);
      if (!options['no-skill']) { const integration = await agents({ action: 'refresh', agents: ['claude', 'codex', 'opencode'], hub: target, home, env, dryRun: dry }); for (const s of integration.actions) log(s); for (const e of integration.errors) warn(e); }
      if (platform.IS_WIN) {
        const installed = platformForInstall(target), shortcut = await installed.getShortcut(); let legacyLaunchersSafe = referencesClear(shortcut, target);
        if (shortcut.error) warn(shortcut.error);
        const targetDesktop = desktopShell({ hubDir: target }).available;
        // the Start-menu entry: refreshed when owned, added next to an owned Desktop shortcut once the desktop window is installed
        const start = await installed.getShortcut('start');
        if (targetDesktop && (shortcut.owned || start.owned)) shortcutIcon(target);   // the icon only for a launcher that uses it
        if (shortcut.owned) { say('refresh the installed Desktop shortcut through Node' + (targetDesktop ? " (it opens TakeLoop's desktop window, or the browser window when Settings says so)" : '')); if (!dry) try { await installed.setShortcut(true); } catch (e) { legacyLaunchersSafe = false; warn(e.message); } }
        if (start.owned || (shortcut.owned && targetDesktop && start.exists === false)) await startEntry(installed, true);
        try { const startup = await startupDetails(installed, target); legacyLaunchersSafe &&= referencesClear(startup, target); if (startup.error) warn(startup.error); if (startup.owned) { say('refresh this install at login through Node'); if (!dry) await installed.setAutostart(true); } } catch (e) { legacyLaunchersSafe = false; warn(e.message); }
        if (!legacyLaunchersSafe) warnRetainedLaunchers(target);
        await retireLegacyAgent({ install: target, platform: installed, stopPid, delay, dryRun: dry, launchers: legacyLaunchersSafe, onAction: say });
      }
      if (!platform.IS_WIN && !platform.IS_MAC) {
        // owned menu and Desktop entries are written again (Node runs `install.mjs open`, which opens the window Settings chooses)
        const entryFor = platformForInstall(target).desktopEntry;
        if (entryFor) for (const f of [entryFile, desktopFile]) if (owned(f, target)) { say('refresh launcher ' + f); if (!dry) write(f, '# TakeLoop install: ' + target + '\n' + entryFor(false), 0o755); }
      }
      log('Update complete. Open TakeLoop with its existing launcher and restart your agent session.'); return { actions, warnings };
    }
    await stopInstall(hub);
    const integration = await agents({ action: 'uninstall', agents: ['claude', 'codex', 'opencode'], hub, home, env, dryRun: dry, recycle: platform.trash }); for (const s of integration.actions) log(s); for (const e of integration.errors) warn(e);
    let startup = false, startupCleanupSafe = true;
    try { if (platform.IS_WIN) { const info = await startupDetails(platform, hub); startup = info.owned; startupCleanupSafe = referencesClear(info, hub); if (info.error) warn(info.error); } else startup = await platform.getAutostart(); } catch (e) { startupCleanupSafe = false; warn(e.message); }
    // A macOS LaunchAgent may be installed but unloaded; setAutostart also removes that owned plist.
    if (startup || platform.IS_MAC) { say('disable this install\'s autostart if present'); if (!dry) try { await platform.setAutostart(false); } catch (e) { startupCleanupSafe = false; warn(e.message); } }
    if (platform.IS_WIN) {
      const shortcut = await platform.getShortcut(); let legacyLaunchersSafe = startupCleanupSafe && referencesClear(shortcut, hub);
      if (shortcut.error) warn(shortcut.error);
      if (shortcut.owned) { say('move this install\'s Desktop shortcut to the Recycle Bin'); if (!dry) try { await platform.setShortcut(false); } catch (e) { legacyLaunchersSafe = false; warn(e.message); } }
      if ((await platform.getShortcut('start')).owned) await startEntry(platform, false);
      if (!legacyLaunchersSafe) warnRetainedLaunchers(hub);
      await retireLegacyAgent({ install: hub, platform, stopPid, delay, dryRun: dry, launchers: legacyLaunchersSafe, onAction: say });
    } else for (const f of [...(platform.IS_MAC ? [] : [entryFile]), desktopFile]) if (owned(f, hub)) { say('move launcher to Trash: ' + f); if (!dry) { const r = await platform.trash([f]); if (!r[0]?.ok) warn(r[0]?.error || 'Could not move launcher to Trash'); } }
    if (casePath(read(markerFile, {})?.hub || '', platform) === casePath(hub, platform)) { say('move installation record to Trash'); if (!dry) await platform.trash([markerFile]); }
    log('Uninstall complete. Your films, notes, outputs, settings and the program folder remain.'); return { actions, warnings };
  } finally { reader?.close(); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'self-update') process.exitCode = await (await import('./self-update.mjs')).main(process.argv.slice(3));   // git clones: scripts/self-update.mjs
  else try { await runInstaller(parseOptions(process.argv.slice(2))); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
