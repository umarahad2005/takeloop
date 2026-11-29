// "Every video opens in TakeLoop": the Claude Code hook (hooks/claude-video-hook.mjs) tells the hub when an agent made
// or changed a video (POST /api/auto-open), and tl_live / tl_register_version on a folder TakeLoop does not watch yet
// adopt it (POST /api/adopt). Both find the film folder, add it as a 'project' root when it lies outside every watched
// folder (never a drive, the home folder or a system folder), make sure it is scanned, and for auto-open register a new
// rendered file as a version (the same code as tl_register_version) and show the film, at most once per film per 2 min.
// The route answers at once; the scan, the registration and the show run after the answer (the hook waits 1.5 s at most).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { HUB_DIR, DATA_DIR, HOME, DESKTOP, DOCUMENTS, isInside, idOf, norm } from './util.js';
import { IS_WIN } from './platform.js';
import { config } from './config.js';
import { pagePart } from './page-hash.js';
import { ensureSessionFilms } from './session-dir.js';
export { pagePart };

export const VIDEO_RE = /\.(mp4|mov|webm|mkv)$/i;
export const SHOW_EVERY_MS = 120e3;
// what render scripts write on the way to the film (scan.js category(): chunk / part); registering one as a version would
// settle the film's open notes for nothing
export function isIntermediate(file) {
  const name = path.basename(String(file)), r = '/' + String(file).replace(/\\/g, '/').toLowerCase();
  return /^c_\d{3,}\.(mp4|mov|webm|mkv)$/i.test(name) || /\.tmp\.(mp4|mov|webm|mkv)$/i.test(name) || /^(part\d*|seg_.+|(preview|video)_silent)\.(mp4|webm|mov|mkv)$/i.test(name)
    || /\/chunks[^/]*\//.test(r) || /\/render\/tmp\/|\/\.render\/|\/node_modules\//.test(r);
}
// a folder that marks a film: its code, its package, or TakeLoop's own metadata
const MARKERS = ['index.html', 'render.js', 'render.mjs', 'package.json', '.takeloop', 'takeloop-project.json'];
const hasMarker = (dir, exists) => MARKERS.some(m => exists(path.join(dir, m)));
// the film folder of a video (or a code file): the nearest folder with film code up to the agent's working folder,
// else the file's own folder (one level up when that is an out / render / renders / output / exports folder)
export function filmFolderFor(target, { cwd = null, exists = fs.existsSync, isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } } } = {}) {
  if (!target || !path.isAbsolute(target)) return null;
  const start = isDir(target) ? path.resolve(target) : path.dirname(path.resolve(target));
  if (cwd && path.isAbsolute(cwd) && isInsideLex(start, cwd)) {
    for (let d = start; ; d = path.dirname(d)) {
      if (hasMarker(d, exists)) return d;
      if (sameLex(d, cwd) || path.dirname(d) === d) break;
    }
  } else if (hasMarker(start, exists)) return start;
  if (/^(out|outs|output|outputs|render|renders|exports?|dist)$/i.test(path.basename(start)) && hasMarker(path.dirname(start), exists)) return path.dirname(start);
  return start;
}
const lex = p => { const r = path.resolve(p); return IS_WIN ? r.toLowerCase() : r; };
const sameLex = (a, b) => lex(a) === lex(b);
const isInsideLex = (c, p) => { const a = lex(c), b = lex(p); return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep); };

// why a folder must not become a watched folder (null = fine). Never a drive or filesystem root, the home folder or one
// above it, the top-level user folders, a system folder, TakeLoop's own install / data / workspace, a folder holding a
// watched folder, or a folder inside one the user switched off. On Linux/macOS only folders under the home folder, the
// temp folder or the usual data mounts.
// a developer's scratch folder (.test-tmp of any checkout or worktree) is only for a test hub (its own data folder is a
// scratch folder too): a real install never watches one, whatever tool or agent asks
const SCRATCH = /[\\/]\.test-tmp([\\/]|$)/i;
export function refuseRoot(dir, { home = HOME, roots = [], hubDir = HUB_DIR, dataDir = DATA_DIR, workspace = null, win = IS_WIN, env = process.env, tmp = os.tmpdir() } = {}) {
  if (!dir || !path.isAbsolute(dir)) return 'not an absolute folder';
  if (SCRATCH.test(path.resolve(dir)) && !SCRATCH.test(path.resolve(dataDir))) return "a developer's test scratch folder (.test-tmp)";
  const d = path.resolve(dir), inside = (c, p) => !!p && isInsideLex(c, p), same = (a, b) => !!b && sameLex(a, b);
  if (path.parse(d).root === d || path.dirname(d) === d) return 'a drive or filesystem root';
  if (inside(home, d)) return 'the home folder or a folder above it';
  for (const top of [DESKTOP, DOCUMENTS, ...['Desktop', 'Documents', 'Downloads', 'Videos', 'Movies', 'Pictures', 'Music', 'OneDrive', 'AppData', 'Library'].map(n => path.join(home, n))]) if (same(d, top)) return 'a top-level user folder';
  if (same(d, tmp)) return 'the temp folder itself';
  if (inside(d, hubDir) || inside(hubDir, d)) return "TakeLoop's own program folder";
  if (inside(d, dataDir)) return "TakeLoop's data folder";
  if (workspace && (same(d, workspace) || inside(workspace, d))) return "TakeLoop's workspace folder";
  if (win) {
    const sys = [env.SystemRoot || env.windir || 'C:\\Windows', env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', env.ProgramData || 'C:\\ProgramData'];
    if (sys.some(s => inside(d, s))) return 'a system folder';
    if (/^[a-z]:\\\$recycle\.bin(\\|$)/i.test(d) || /\\System Volume Information(\\|$)/i.test(d)) return 'a system folder';
  } else {
    const ok = [home, tmp, '/tmp', '/mnt', '/media', '/Volumes', '/srv'].some(p => inside(d, p) && !same(d, p));
    if (!ok) return 'outside the home folder';
  }
  for (const r of roots) {
    if (!r?.path) continue;
    if (same(d, r.path)) return r.enabled === false ? 'a watched folder you switched off (Settings → Folders)' : null;
    if (inside(r.path, d)) return 'it holds a watched folder';
    if (r.enabled === false && inside(d, r.path)) return 'inside a watched folder you switched off (Settings → Folders)';
  }
  return null;
}

const httpError = (msg, code) => Object.assign(new Error(msg), { code });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// deps (defaults: the real hub modules, loaded on first use so tests can pass fakes): config, saveConfig, scan, index,
// project, versions(p), register(p, body), liveInfo(p), show(hash, {film}) → 'window' | 'opened' | 'none', log, now, baseDir
export function createAutoOpen(deps = {}) {
  let real = null;
  const load = async () => real ||= await (async () => {
    const [cfg, scan, notes, jobs, live] = await Promise.all([import('./config.js'), import('./scan.js'), import('./notes.js'), import('./jobs.js'), import('./live.js')]);
    return { config: cfg.config, saveConfig: cfg.saveConfig, baseDir: cfg.baseDir, scan: scan.scan, index: scan.index, project: scan.project, versions: notes.versions, register: jobs.registerFileVersion, liveInfo: live.liveInfo };
  })();
  const dep = async k => deps[k] || (await load())[k];
  const log = deps.log || (s => console.log('[auto-open] ' + s));
  const now = deps.now || Date.now;
  const lastShown = new Map(), recent = [];
  const remember = ev => { recent.unshift({ at: new Date(now()).toISOString(), ...ev }); recent.length = Math.min(recent.length, 20); };

  // the known project holding this folder (deepest wins), or null
  const findProject = async dir => {
    const list = (await dep('index'))().projects || [];
    return list.filter(p => !p.group && p.path && isInside(dir, p.path)).sort((a, b) => b.path.length - a.path.length)[0] || null;
  };
  // scan (soft) until the folder's project shows up; a scan already running finishes first, then one more
  const waitForProject = async (dir, ms = 20e3) => {
    const scan = await dep('scan'), index = await dep('index'), t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const s = await scan({ soft: true }).catch(() => null);
      const p = await findProject(dir); if (p) return p;
      if (s && !s.scanning) return null;   // a whole scan ran after the folder was added and did not list it
      while (index().scanning && Date.now() - t0 < ms) await sleep(100);   // another scan was running: one more after it
    }
    return null;
  };

  // the film folder as a known project, adding it as a 'project' root when no watched folder holds it
  async function adopt({ path: target, file, cwd } = {}) {
    const t = file && path.isAbsolute(file) ? file : target;
    if (typeof t !== 'string' || !path.isAbsolute(t)) throw httpError('An absolute folder or file path is needed', 400);
    if (!fs.existsSync(t)) throw httpError('Not found: ' + t, 404);
    const dir = filmFolderFor(t, { cwd: typeof cwd === 'string' ? cwd : null });
    let p = await findProject(dir);
    if (p) return { project: p, dir, added: false };
    const c = (await dep('config'))(), roots = c.roots || [];
    const holder = roots.find(r => r.enabled !== false && isInside(dir, r.path));
    if (holder) {
      p = await waitForProject(dir, 8e3);
      if (p) return { project: p, dir, added: false };
      throw httpError(`${dir} is inside the watched folder ${holder.path} but is not a film TakeLoop lists (add a render.js / index.html, or check Settings → Hidden projects).`, 404);
    }
    const baseDir = deps.baseDir ? deps.baseDir() : (await load()).baseDir();
    const why = refuseRoot(dir, { roots, workspace: baseDir, ...(deps.guard || {}) });
    if (why) throw httpError(`TakeLoop will not watch ${dir}: ${why}. Move the film into TakeLoop's films folder (tl_workspace) or add its folder in Settings → Folders.`, 403);
    (await dep('saveConfig'))({ roots: [...roots, { path: dir, type: 'project', enabled: true }] });
    log('watching a new project folder: ' + dir);
    p = await waitForProject(dir);
    if (!p) {   // nothing TakeLoop lists (no video, no film code): take the folder off again
      const now2 = (await dep('config'))().roots || [];
      (await dep('saveConfig'))({ roots: now2.filter(r => !(r.type === 'project' && sameLex(r.path, dir))) });
      throw httpError(`No film was found in ${dir} (no video and no film code), so TakeLoop does not watch it.`, 404);
    }
    return { project: p, dir, added: true };
  }

  // the newest registered version of this file, if it already covers the file as it is now (path + mtime); a quick look
  // before the scan wait (registerFileVersion in jobs.js makes the same check, so tl_register_version cannot duplicate either)
  const registered = async (p, file) => {
    let list = []; try { list = (await dep('versions'))(p) || []; } catch { }
    const rel = path.relative(p.path, file).replace(/\\/g, '/').toLowerCase();
    let mtime = 0; try { mtime = fs.statSync(file).mtimeMs; } catch { }
    return list.filter(v => String(v.file || '').replace(/\\/g, '/').toLowerCase() === rel).find(v => (Date.parse(v.created) || 0) >= mtime - 1000) || null;
  };

  async function show(p, file) {
    let hash = `#/p/${p.id}`;
    if (file) hash = `#/review/${p.id}/${pagePart(path.relative(p.path, file).replace(/\\/g, '/'))}`;
    else {
      let li = null; try { li = await (await dep('liveInfo'))(p); } catch { }
      if (li?.ok) hash = `#/review/${p.id}/~live`; else if (p.latest) hash = `#/review/${p.id}/${pagePart(p.latest)}`;
    }
    const how = deps.show ? await deps.show(hash, { film: p.title || p.name || '' }) : 'none';
    log(`show ${p.title || p.name} (${hash}) → ${how}`);
    return { hash, how };
  }

  // POST /api/auto-open {path, file?, kind, session?, cwd?}. Returns at once with {accepted, film, show}; `done` (not
  // sent over HTTP) settles when the work behind it is over.
  function autoOpen(body = {}) {
    const ret = (r, done = Promise.resolve(r)) => ({ ...r, done });
    if (!body || typeof body !== 'object') return ret({ ok: false, skipped: 'bad request' });
    if ((deps.config || config)().autoOpen === false) return ret({ ok: false, skipped: 'off' });
    const file = typeof body.file === 'string' && body.file ? path.resolve(body.cwd && !path.isAbsolute(body.file) ? body.cwd : '', body.file) : null;
    const target = file || body.path;
    if (typeof target !== 'string' || !path.isAbsolute(target)) return ret({ ok: false, skipped: 'no absolute path' });
    if (file && (!VIDEO_RE.test(file) || isIntermediate(file))) return ret({ ok: false, skipped: 'not a finished video' });
    const cwd = typeof body.cwd === 'string' && path.isAbsolute(body.cwd) ? body.cwd : null;
    const dir = filmFolderFor(target, { cwd });
    if (!dir) return ret({ ok: false, skipped: 'no film folder' });
    // the debounce is decided before any wait, so two hook calls in a row show the film once
    const key = norm(dir), last = lastShown.get(key) || 0, willShow = now() - last >= SHOW_EVERY_MS;
    if (willShow) lastShown.set(key, now());
    const work = (async () => {
      const ev = { film: dir, file, kind: body.kind || (file ? 'video' : 'code') };
      try {
        const a = await adopt({ path: dir, file, cwd });
        let p = a.project; ev.project = p.id; ev.added = a.added;
        if (file && fs.existsSync(file)) {
          if (!isInside(file, p.path)) throw httpError('The video is outside its film folder', 400);
          const dup = await registered(p, file);
          if (dup) ev.v = dup.v, ev.duplicate = true;
          else {
            const session = { title: (await dep('config'))().agentName || 'Claude', ...(typeof body.session === 'string' && body.session ? { id: body.session.slice(0, 80) } : {}), via: 'auto-open' };
            const r = await (await dep('register'))(p, { file, session, note: 'Opened automatically after the agent made it', kind: 'final', keepNotes: true, formatFromName: true });   // a side clip must not settle the film's open notes
            ev.v = r.v; if (r.duplicate) ev.duplicate = true; else log(`registered ${r.file} as v${r.v} of ${p.title || p.name}`);
            p = (await dep('project'))(p.id) || p;
          }
        }
        if (willShow) Object.assign(ev, await show(p, file && fs.existsSync(file) ? file : null));
        else ev.how = 'debounced';
        remember(ev); return { ok: true, ...ev };
      } catch (e) {
        if (willShow) lastShown.delete(key);   // nothing was shown: the next call may try again
        ev.error = e.message; remember(ev); log('skipped ' + dir + ': ' + e.message); return { ok: false, ...ev };
      }
    })();
    return ret({ ok: true, accepted: true, film: dir, show: willShow }, work);
  }

  // the films folder of an agent session (server/session-dir.js): { session: true, dir } or { session: false, why }
  async function sessionFilms(cwd) {
    const c = await dep('config'), baseDir = deps.baseDir ? deps.baseDir() : (await load()).baseDir();
    return ensureSessionFilms(cwd, { config: c, saveConfig: await dep('saveConfig'), workspace: baseDir,
      refuse: d => refuseRoot(d, { workspace: baseDir, ...(deps.guard || {}) }),
      rescan: async () => { (await dep('scan'))({ soft: true }).catch(() => { }); } });
  }

  return { adopt, autoOpen, sessionFilms, recent: () => recent.slice(), lastShown };
}

export function routes(route, readBody, deps = {}) {
  const a = createAutoOpen(deps);
  route('POST', '/api/auto-open', async req => { const { done, ...r } = a.autoOpen(await readBody(req)); done.catch(() => { }); return r; });
  route('GET', '/api/auto-open', async () => ({ recent: a.recent() }));
  route('POST', '/api/session-films', async req => { const b = await readBody(req); return a.sessionFilms(b?.cwd); });
  route('POST', '/api/adopt', async req => {
    const r = await a.adopt(await readBody(req));
    return { id: r.project.id, path: r.project.path, title: r.project.title || r.project.name, dir: r.dir, added: r.added };
  });
  return a;
}
