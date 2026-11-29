// Where a new film goes when an agent session makes it: the session's own project folder (the git repo it runs in, else
// its working folder) gets a `videos/` folder, and every new film, its renders and its export packs live there, next to
// the code the session is working on, instead of in TakeLoop's workspace. The folder is added to TakeLoop as a watched
// 'container' root marked session:true (renders of films under it are not linked into the global outputs folder).
// A session running in the home folder, a drive root, a top-level user folder, a system folder, TakeLoop's own program
// or data folder, or inside the workspace keeps the workspace's films folder. config.filmsLocation = 'workspace' turns
// this off. The MCP server sends its working folder (the agent's session folder); the hub decides here.
import fs from 'node:fs';
import path from 'node:path';

export const SESSION_FOLDER = 'videos';
const lc = p => path.resolve(p).toLowerCase();
const inside = (c, p) => { const a = lc(c), b = lc(p); return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep); };

// the session's project folder: the nearest folder at or above cwd that holds .git (a repo, a worktree or a submodule),
// else cwd itself
export function projectRoot(cwd, { exists = fs.existsSync } = {}) {
  const start = path.resolve(cwd);
  for (let d = start; ; d = path.dirname(d)) {
    if (exists(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return start;
  }
}

// pure: { dir, root } for a session folder, or { dir: null, why } when films stay in the workspace.
// refuse(dir) → a reason or null (autoopen.js refuseRoot); workspace: TakeLoop's workspace folder
export function sessionFilmsDir(cwd, { exists = fs.existsSync, refuse = () => null, workspace = null, folder = SESSION_FOLDER, location = 'session' } = {}) {
  if (location === 'workspace') return { dir: null, why: 'Settings: new films go in the workspace' };
  if (typeof cwd !== 'string' || !cwd || !path.isAbsolute(cwd)) return { dir: null, why: 'no session folder was given' };
  const why = d => (workspace && (inside(d, workspace) || inside(workspace, d)) ? "TakeLoop's workspace" : refuse(d));
  const root = projectRoot(cwd, { exists });
  // a repo found above the session folder that is not allowed (a home-folder dotfiles repo): the session folder itself
  for (const r of root === path.resolve(cwd) ? [root] : [root, path.resolve(cwd)]) {
    const no = why(r);
    if (!no) return { dir: path.join(r, folder), root: r };
    if (r === path.resolve(cwd)) return { dir: null, root: r, why: no };
  }
  return { dir: null, why: 'no usable folder' };
}

// the roots after adding `dir` as a session container: project roots inside it are dropped (it covers them); an
// existing root for the same folder becomes a session container. Returns { roots, changed }.
export function withSessionRoot(roots, dir) {
  const list = Array.isArray(roots) ? roots : [];
  const same = list.find(r => r?.path && lc(r.path) === lc(dir));
  if (same && same.type === 'container' && same.session && same.enabled !== false) return { roots: list, changed: false };
  const rest = list.filter(r => !(r?.path && (lc(r.path) === lc(dir) || (r.type === 'project' && inside(r.path, dir)))));
  return { roots: [...rest, { path: dir, type: 'container', enabled: true, session: true }], changed: true };
}

// is this file inside a session root? (its render is not linked into the global outputs folder)
export const sessionRootOf = (file, roots) => (file && (roots || []).find(r => r?.session && r.enabled !== false && r.path && inside(file, r.path))?.path) || null;
export const inSessionRoot = (file, roots) => !!sessionRootOf(file, roots);
// a create request's `into`: only a session films folder TakeLoop already watches (POST /api/session-films made it);
// none → null (the workspace); anything else is refused, so a request can never write into an arbitrary folder
export function sessionInto(into, roots) {
  if (into == null || into === '') return null;
  const r = typeof into === 'string' && path.isAbsolute(into) && (roots || []).find(x => x?.session && x.enabled !== false && x.path && lc(x.path) === lc(into));
  if (!r) throw Object.assign(new Error(`"into" must be a session films folder TakeLoop watches (from tl_workspace), got ${JSON.stringify(String(into).slice(0, 200))}`), { code: 400 });
  return r.path;
}

// hub side: make the session's films folder and watch it. deps: config, saveConfig, refuse, workspace, rescan
export async function ensureSessionFilms(cwd, { config, saveConfig, refuse, workspace, rescan = async () => { }, mkdir = d => fs.mkdirSync(d, { recursive: true }), exists = fs.existsSync } = {}) {
  const c = config();
  const r = sessionFilmsDir(cwd, { exists, refuse, workspace, folder: c.sessionFilmsFolder || SESSION_FOLDER, location: c.filmsLocation || 'session' });
  if (!r.dir) return { session: false, why: r.why || null };
  mkdir(r.dir);
  const { roots, changed } = withSessionRoot(c.roots, r.dir);
  if (changed) { saveConfig({ roots }); await rescan(); }
  return { session: true, dir: r.dir, root: r.root, added: changed };
}
