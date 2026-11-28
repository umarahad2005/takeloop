// Which window shows TakeLoop to the user: its own Electron window (desktop/, when installed) or a browser app window.
// config.window: 'auto' (default: desktop when installed, else browser) | 'desktop' | 'browser'. Used by the hub's
// /api/show (the agent's tl_live) and by scripts/install.mjs open (open.cmd / open.sh / the shortcut / end of setup).
import path from 'node:path';
import { spawn as spawnDefault } from 'node:child_process';
import { openUrlWindow } from './platform.js';
import { DESKTOP_HELP, desktopShell } from './desktop-shell.js';

export const WINDOW_CHOICES = ['auto', 'desktop', 'browser'];
export { DESKTOP_HELP, desktopShell };

// what config.window picks on this computer
export function chooseWindow({ config = {}, hubDir, shell = null } = {}) {
  const want = WINDOW_CHOICES.includes(config?.window) ? config.window : 'auto';
  const s = shell || desktopShell({ hubDir });
  return { want, use: want !== 'browser' && s.available ? 'desktop' : 'browser', shell: s };
}

// the --open= value: a page of the hub ("#/review/…") or the hub's address; desktop/hub-link.js accepts only its origin
export const openArg = url => '--open=' + url;

// Show TakeLoop at url (http://127.0.0.1:<port>/#/…). Desktop: start <electron> <desktop> --open=<url> detached; an
// open desktop window gets the same arguments through its single-instance lock and jumps there instead of a second
// window. Browser: the platform's app window. TAKELOOP_NO_WINDOW (tests, test hubs) opens nothing.
export async function openTakeLoop(url, { config = {}, hubDir, env = process.env, platform = { openUrlWindow }, spawn = spawnDefault, shell = null, extraArgs = [] } = {}) {
  const pick = chooseWindow({ config, hubDir, shell });
  if (pick.use === 'desktop') {
    if (env.TAKELOOP_NO_WINDOW) return { how: 'none', window: 'desktop' };
    // Electron must not run as plain Node, whatever the parent was started with
    const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/^ELECTRON_/i.test(k)));
    // TAKELOOP_DESKTOP_USER_DATA: a scratch Electron profile (and single-instance lock) for test hubs
    const profile = env.TAKELOOP_DESKTOP_USER_DATA ? ['--user-data-dir=' + path.resolve(env.TAKELOOP_DESKTOP_USER_DATA)] : [];
    const args = [pick.shell.dir, ...profile, ...extraArgs, openArg(url)];
    const started = await new Promise(resolve => {
      try {
        const c = spawn(pick.shell.electronPath, args, { cwd: pick.shell.dir, detached: true, stdio: 'ignore', windowsHide: false, env: clean });
        c.once('error', e => resolve(e));
        c.once('spawn', () => { c.unref(); resolve(null); });
      } catch (e) { resolve(e); }
    });
    if (!started) return { how: 'desktop', window: 'desktop' };
    console.error('[window] the desktop window did not start, using the browser:', started.message);
  }
  await platform.openUrlWindow(url);
  return { how: env.TAKELOOP_NO_WINDOW ? 'none' : 'browser', window: 'browser', ...(pick.want === 'desktop' && pick.use !== 'desktop' ? { reason: pick.shell.reason } : {}) };
}
