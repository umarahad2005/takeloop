// The desktop shell's logic that needs no Electron, so `npm test` can check it: which port the hub uses, how to start
// it, which addresses stay inside the window, where the installed Node is, the window's remembered place and the
// background colour from the design tokens.
import fs from 'node:fs';
import path from 'node:path';
import { BRAND } from '../server/brand.js';

// the same order as server/tools.js: TAKELOOP_PORT, then "port" in <data>/config.json, then 7810
// (the upstream project's port and data variables are ignored on purpose: they name its hub, see server/compat.js)
export function dataDir(hubDir, env = process.env) {
  return env.TAKELOOP_DATA_DIR ? path.resolve(env.TAKELOOP_DATA_DIR) : path.join(hubDir, 'data');
}
export function hubPort({ hubDir, env = process.env, readFile = f => fs.readFileSync(f, 'utf8') }) {
  let cfg = {};
  try { cfg = JSON.parse(readFile(path.join(dataDir(hubDir, env), 'config.json'))) || {}; } catch { }
  const n = +env.TAKELOOP_PORT || +cfg.port || BRAND.port;
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('Invalid TakeLoop port: ' + (env.TAKELOOP_PORT || cfg.port));
  return n;
}
export const hubOrigin = port => `http://127.0.0.1:${port}`;

// navigation inside the window: only the hub itself (same scheme, host and port)
export function isHubUrl(url, origin) {
  try { return new URL(url).origin === new URL(origin).origin; } catch { return false; }
}
// what the hub's own pages may use: the plain permissions in `allowed`, plus the microphone for note dictation.
// 'media' passes only when every requested type is audio (the camera and screen capture stay refused), and nothing
// passes for any other origin. details: Electron's request details (mediaTypes) or check details (mediaType).
// The microphone is for the hub's own main frame only: the live preview loads agent-written film pages (/live/<id>/…,
// which may load CDN scripts) in a same-origin iframe, and same-origin frames would otherwise inherit it. Both handlers
// pass isMainFrame and requestingUrl (the frame asking); a sub-frame, or a film page (/live/, /__tl/) even as a top-level
// popup, is refused.
const FILM_PAGE = /^\/(live|__tl)(\/|$)/i;
export function permissionAllowed(perm, url, origin, details, allowed) {
  if (!isHubUrl(url, origin)) return false;
  if (perm === 'media') {
    if (details?.isMainFrame === false) return false;
    const asking = typeof details?.requestingUrl === 'string' && details.requestingUrl ? details.requestingUrl : url;
    if (!isHubUrl(asking, origin)) return false;
    try { if (FILM_PAGE.test(new URL(asking).pathname)) return false; } catch { return false; }
    const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : details?.mediaType ? [details.mediaType] : [];
    return types.length > 0 && types.every(t => t === 'audio');
  }
  return !!allowed?.has(perm);
}
// `--open=<hub address or #/page>` on the command line (TakeLoop's server/window.js passes it on first start and,
// through the single-instance lock, to a window that is already open). Chromium may reorder or add switches, so every
// argument is looked at; the last one wins.
export function openArgFrom(argv) {
  let v = null;
  for (const a of Array.isArray(argv) ? argv : []) if (typeof a === 'string' && a.startsWith('--open=')) v = a.slice(7);
  return v;
}
// the page to show for that value: a "#/…" hash on the hub, or a full address on the hub's own origin; anything else null
export function openTarget(value, origin) {
  if (typeof value !== 'string' || !value || value.length > 2048) return null;
  if (/^#\/[\w\-/~%.?=&]*$/.test(value)) return new URL('/' + value, origin).href;
  return isHubUrl(value, origin) && /^https?:$/.test(new URL(value).protocol) ? new URL(value).href : null;
}
// where an open window goes for a later launch's --open: nowhere when the value is no hub page, the page is already
// showing, or it is the bare hub address (open.cmd / the shortcut: the window only comes to the front, keeping its page)
export function nextPage(current, value, origin) {
  const url = openTarget(value, origin);
  if (!url || url === current) return null;
  const u = new URL(url);
  if (u.pathname === '/' && !u.search && !u.hash && isHubUrl(current, origin)) return null;
  return url;
}
// --keep-page (TakeLoop's /api/show while TakeLoop pages are open): those pages go to the page themselves through the
// hub's 'navigate' event, which turns into a toast while a note is being written, so a window already showing a hub page
// only comes to the front; a window that shows no hub page yet (first start, splash, error page) still goes there
export const keepPageFrom = argv => Array.isArray(argv) && argv.includes('--keep-page');
export function launchPage(current, value, origin, keep) {
  if (keep && isHubUrl(current, origin)) return null;
  return nextPage(current, value, origin);
}
// a Windows .ico holding PNG images (the format Windows Vista and later read), for the shortcut setup makes
export const ICON_SIZES = [16, 24, 32, 48, 64, 256];
export function icoFromPngs(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e); head.writeUInt8(size >= 256 ? 0 : size, e + 1);   // 0 means 256
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);   // planes, bits per pixel
    head.writeUInt32LE(png.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map(x => x.png)]);
}
// everything else may go to the default browser, but only plain web addresses (no file:, javascript:, custom schemes)
export function externalUrl(url) {
  try { const u = new URL(url); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null; } catch { return null; }
}

// the installed Node.js (the shell runs inside Electron, whose own executable is not Node)
export function findNode({ env = process.env, platform = process.platform, exists = f => { try { return fs.statSync(f).isFile(); } catch { return false; } } } = {}) {
  const win = platform === 'win32', sep = win ? ';' : ':', p = win ? path.win32 : path.posix;
  const pathVar = env.PATH ?? env.Path ?? Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';
  const dirs = pathVar.split(sep).map(d => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  if (win) dirs.push(p.join(env.ProgramFiles || 'C:\\Program Files', 'nodejs'));
  else dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');   // a shell started from the Dock or a menu has a short PATH
  const names = win ? ['node.exe'] : ['node'];
  for (const d of dirs) for (const n of names) { const f = p.join(d, n); if (exists(f)) return f; }
  return null;
}

// how the hub is started: like open.cmd / scripts/install.mjs open (installed Node, detached, no console window)
export function hubLaunch({ hubDir, node, env = process.env }) {
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/^ELECTRON_/i.test(k)));
  return { file: node, args: [path.join(hubDir, 'server', 'hub.js')], options: { cwd: hubDir, detached: true, stdio: 'ignore', windowsHide: true, env: clean } };
}

// /api/ping answers { ok, app: 'takeloop', pid }; anything else on the port is another program
export async function ping(origin, fetchFn = fetch) {
  try {
    const r = await fetchFn(origin + '/api/ping', { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return { other: true };
    const j = await r.json().catch(() => null);
    return j?.app === BRAND.slug ? j : { other: true };
  } catch { return null; }
}

// the remembered window place, used only when it is still on a screen (a monitor may have been unplugged)
export const DEFAULT_SIZE = { width: 1440, height: 900 };
export function restoreBounds(saved, workAreas) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const width = Math.max(800, Math.round(+s.width) || DEFAULT_SIZE.width), height = Math.max(560, Math.round(+s.height) || DEFAULT_SIZE.height);
  const out = { width, height, maximized: s.maximized === true };
  if (Number.isFinite(+s.x) && Number.isFinite(+s.y)) {
    const x = Math.round(+s.x), y = Math.round(+s.y);
    // at least 120 x 60 px of the title bar area must be on one screen
    const visible = (workAreas || []).some(a => x + width - 120 >= a.x && x + 120 <= a.x + a.width && y >= a.y - 10 && y + 60 <= a.y + a.height);
    if (visible) Object.assign(out, { x, y });
  }
  return out;
}

// the page background (--bg in ui/style.css), so the window is dark before the page paints
export function backgroundColor(css) {
  const m = /--bg:\s*(#[0-9a-f]{6})\b/i.exec(String(css || ''));
  return m ? m[1] : '#08090b';
}
