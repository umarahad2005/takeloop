// Every headless Chrome TakeLoop starts (hfshot.js note pictures, check.js frame checks) gets its own profile folder in
// the temp folder, removed after the browser exits, and a failed start is tried once more with a fresh folder.
// Why: without userDataDir puppeteer makes puppeteer_dev_chrome_profile-* itself, and on Windows it reports ANY failed
// start (a 'Target closed' or a slow start on a busy PC) as "The browser is already running for …profile…", because the
// new Chrome's own lockfile is in that folder (puppeteer-core BrowserLauncher). The real error was hidden and the
// folder stayed behind. The film templates (templates/*/render.js) carry the same few lines inline (they import nothing
// from TakeLoop). Leftovers of a killed process: janitor.js reports tl-chrome-<pid>-* once that pid is gone.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PROFILE_PREFIX = 'tl-chrome-';
const live = new Set();
let exitHooked = false;

export function makeProfile({ tmp = os.tmpdir(), pid = process.pid } = {}) {
  if (!exitHooked) { exitHooked = true; process.once('exit', () => { for (const d of [...live]) dropProfileSync(d); }); }
  const dir = fs.mkdtempSync(path.join(tmp, `${PROFILE_PREFIX}${pid}-`));
  live.add(dir);
  return dir;
}
// Chrome's helper processes can hold a file for a moment after the browser exits: a few retries, never an error. A folder
// that is still there stays tracked (the exit hook tries again) and gets one more try 5 s later; the hub lives long, and
// janitor.js reports tl-chrome-<pid>-* only once that pid is gone.
export async function dropProfile(dir, { retryMs = 5000, retry = true } = {}) {
  if (!live.delete(dir)) return;
  try { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { }
  if (!fs.existsSync(dir)) return;
  live.add(dir);
  if (retry) setTimeout(() => { dropProfile(dir, { retry: false }); }, retryMs).unref?.();
}
function dropProfileSync(dir) {
  live.delete(dir);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }); } catch { }
}
export const liveProfiles = () => [...live];

// puppeteer.launch with a fresh profile per try (tries: 2 = one relaunch). The folder goes when the browser process exits
// (close() or a crash or a kill), or with this process.
export async function launchChrome(puppeteer, options = {}, { tries = 2, tmp, log = () => { } } = {}) {
  for (let n = 1; ; n++) {
    const dir = makeProfile({ tmp });
    try {
      const browser = await puppeteer.launch({ ...options, userDataDir: dir });
      let proc = null; try { proc = browser.process?.() || null; } catch { }
      if (proc && proc.exitCode == null && !proc.killed) proc.once('exit', () => { dropProfile(dir); });
      else {   // no process to watch (or it is already gone): after close
        const close = browser.close.bind(browser);
        browser.close = async () => { try { return await close(); } finally { await dropProfile(dir); } };
        if (proc) dropProfile(dir);
      }
      return browser;
    } catch (e) {
      await dropProfile(dir);
      if (n >= tries) throw e;
      log(`the browser did not start (${String(e?.message || e).split('\n')[0]}); trying again with a fresh profile`);
    }
  }
}
