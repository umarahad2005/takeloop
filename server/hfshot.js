// Frame pictures of a HyperFrames film (note pictures, "Save frame"). A HyperFrames page is DOM + <video>, not canvases,
// so the review player cannot copy what it shows (a canvas copy is black). Here one headless browser (puppeteer-core
// from the repo, the browser platform.js finds) opens the film's live page on this hub, waits for window.READY, seeks
// with the bridge's exact window.renderOutAsync(t) and takes a screenshot at the film's own size.
//  - one shot job at a time (its own queue; notes.js also runs it inside its picture queue, one job per hub)
//  - one page, kept for the film last shot and reloaded when the film's code changed (live.js revision)
//  - the browser closes after IDLE_MS without a shot, and right after a batch while a render runs
//  - while the render protection reports a render that it slowed down for lack of RAM (or RAM is below its pause
//    level), no browser is started: the shot waits up to GUARD_WAIT_MS, then gives up (the note keeps no picture)
// Dependencies are injectable (configureHfShot) so the tests never start a browser.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { BRAND } from './brand.js';
import { hfBrowserArgs } from './hyperframes.js';

export const IDLE_MS = 60e3, READY_MS = 60e3, SHOT_MS = 20e3, GUARD_WAIT_MS = 120e3, MAX_SIDE = 1920;

let deps = null;
function defaults() {
  return {
    async launch() {
      const { findBrowser } = await import('./platform.js');
      const exe = findBrowser().path;
      if (!exe) throw new Error('No Chrome or Edge found for the frame pictures.');
      const puppeteer = (await import('puppeteer-core')).default;
      // the render's own flags (color profile, hinting, software raster), so a picture at t matches the rendered frame
      // its own profile folder per start, removed when the browser exits; one more try (server/chrome-profile.js)
      const { launchChrome } = await import('./chrome-profile.js');
      return launchChrome(puppeteer, { executablePath: exe, headless: true, protocolTimeout: 120e3, args: hfBrowserArgs() }, { log: s => console.log('[hfshot] ' + s) });
    },
    // { url, w, h, revision } of the film's live page (live.js; imported here, not at the top: live.js imports notes.js)
    async info(p, format = null) { const { liveInfo } = await import('./live.js'); return liveInfo(p, { format }); },   // format: G1 (server/formats.js)
    async guard() { const { guardState } = await import('./guard.js'); return guardState(); },
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    now: () => Date.now(),
  };
}
const D = () => deps || (deps = defaults());
export function configureHfShot(over) { deps = over ? { ...defaults(), ...over } : null; }

// the hub's own address. The note routes tell it the port the request really came in on (setHubPort); otherwise the
// same expression hub.js listens with.
let hubPort = 0;
export function setHubPort(port) { if (+port > 0 && +port < 65536) hubPort = +port; }
export const hubBase = () => `http://127.0.0.1:${hubPort || +(process.env.TAKELOOP_PORT || config().port || BRAND.port)}`;

// the render protection says "not now": a render it slowed down for lack of RAM, or free RAM under its pause level
export function guardSaysWait(g) {
  if (!g || !g.running || !(g.renders || []).length) return false;
  if (g.renders.some(r => r.slow === 'RAM')) return true;
  return +g.ramAvailMB > 0 && +g.pauseMB > 0 && +g.ramAvailMB < +g.pauseMB;
}
const rendersRunning = g => !!(g && g.running && (g.renders || []).length);

let browser = null, page = null, pageKey = '', idleTimer = null, chain = Promise.resolve(), queued = 0;
export const stats = { launches: 0, loads: 0, shots: 0, closes: 0, guardWaits: 0 };
export const busy = () => queued > 0;

function withTimeout(promise, ms, what) {
  let to; return Promise.race([promise, new Promise((_, rej) => { to = setTimeout(() => rej(new Error(what + ' timed out')), ms); })]).finally(() => clearTimeout(to));
}

export async function closeBrowser() {
  clearTimeout(idleTimer); idleTimer = null;
  const b = browser; browser = null; page = null; pageKey = '';
  if (b) { stats.closes++; try { await b.close(); } catch { } }
}
function armIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (!queued) closeBrowser(); }, IDLE_MS);
  idleTimer.unref?.();
}

async function ensurePage(p, info) {
  const key = `${p.id}|${info.revision ?? ''}|${info.url}|${info.w}x${info.h}`;
  if (browser && page && pageKey === key) return page;
  if (browser && typeof browser.isConnected === 'function' && !browser.isConnected()) { browser = null; page = null; }
  if (!browser) { browser = await D().launch(); stats.launches++; page = null; }
  if (!page) page = await browser.newPage();
  pageKey = '';
  // the film's size; a big film is shot smaller (device scale), never cropped
  const scale = Math.min(1, MAX_SIDE / Math.max(info.w, info.h));
  await page.setViewport({ width: Math.round(info.w), height: Math.round(info.h), deviceScaleFactor: scale });
  const url = hubBase() + info.url + (info.url.includes('?') ? '&' : '?') + 'vhshot=' + D().now();
  await withTimeout(page.goto(url, { waitUntil: 'load', timeout: READY_MS }), READY_MS + 1000, 'Opening the film page');
  const state = await withTimeout(page.waitForFunction(() => window.READY === true || (window.__vhError ? String(window.__vhError) : false), { timeout: READY_MS, polling: 100 })
    .then(h => h.jsonValue()), READY_MS + 1000, 'Waiting for the film page (READY)');
  if (state !== true) throw new Error('Film page error: ' + state);
  const ok = await page.evaluate(() => typeof window.renderOutAsync === 'function');
  if (!ok) throw new Error('The film page has no window.renderOutAsync (not a HyperFrames page?)');
  stats.loads++;
  pageKey = key;
  return page;
}

async function waitForGuard(deadline = Infinity) {
  const t0 = D().now();
  for (;;) {
    let g = null; try { g = await D().guard(); } catch { }
    if (!guardSaysWait(g)) return g;
    stats.guardWaits++;
    if (D().now() - t0 > GUARD_WAIT_MS || Date.now() > deadline) throw new Error('A render is running and RAM is low (render protection): no frame picture now.');
    await D().sleep(5000);
  }
}

// shots: [{ t, file? }]. Returns, per shot, the JPEG as a Buffer (also written to `file` when given) or null.
// Throws only when nothing could be shot (no browser, page error, render protection).
// probe (optional, tl_check): a function evaluated in the page right after each shot; its result is stored on that
// shot's own object as `probe` (null when it failed), so the return value keeps its shape.
// deadline (optional, tl_check; Date.now() ms): shots not started by then are null.
// format (optional, G1): the film's format to shoot (its size and window.__format); default: the film's default format.
// info (optional): the page to shoot when it is not a scanned film's live page (template thumbnails, server/templates.js):
// { ok, type: 'hyperframes', url, w, h, revision, dur, durFrom }
export function shoot(p, shots, { quality = 88, probe = null, deadline = Infinity, format = null, info = null } = {}) {
  queued++;
  const job = chain.then(() => shootNow(p, shots, quality, probe, deadline, format, info)).finally(() => { queued--; });
  chain = job.catch(() => { });
  return job;
}
async function shootNow(p, shots, quality, probe, deadline = Infinity, format = null, given = null) {
  clearTimeout(idleTimer);
  let g = null;
  try {
    g = await waitForGuard(deadline);
    const info = given || await D().info(p, format);
    if (!info || !info.ok) throw new Error(info?.reason || 'The film has no live preview.');
    if (info.type !== 'hyperframes') throw new Error('Not a HyperFrames film.');
    let pg;
    try { pg = await ensurePage(p, info); }
    catch (e) { await closeBrowser(); throw e; }   // a half-open page is never reused
    // the length the page itself reports (the bridge's HF_INFO): a root without data-duration is 60 s in liveInfo
    // (durFrom 'default') but may be longer
    let pdur = 0; try { pdur = +(await pg.evaluate(() => window.HF_INFO && window.HF_INFO.duration)) || 0; } catch { }
    const len = pdur > 0 ? pdur : info.durFrom === 'default' ? Infinity : +info.dur || Infinity;
    // with a deadline (tl_check), 3 failed shots in a row end the run: a page that keeps failing is not restarted
    // again and again while note pictures wait behind it
    const out = []; let fails = 0;
    for (const s of shots) {
      if (Date.now() > deadline) break;
      const t = Math.max(0, Math.min(len, +s.t || 0));
      try {
        await withTimeout(pg.evaluate(async x => { await window.renderOutAsync(x); }, t), SHOT_MS, 'Seeking the film page');
        const buf = Buffer.from(await withTimeout(pg.screenshot({ type: 'jpeg', quality }), SHOT_MS, 'Screenshot'));
        if (s.file) { fs.mkdirSync(path.dirname(s.file), { recursive: true }); fs.writeFileSync(s.file, buf); }
        stats.shots++; out.push(buf); fails = 0;
        if (probe) { try { s.probe = await withTimeout(pg.evaluate(probe), SHOT_MS, 'Reading the page'); } catch { s.probe = null; } }
      } catch (e) {
        console.error('[hfshot]', e?.message || e);
        out.push(null);
        await closeBrowser();   // a stuck page: start fresh for the next shot
        if ((deadline !== Infinity && ++fails >= 3) || Date.now() > deadline) break;
        try { pg = await ensurePage(p, info); } catch { break; }
      }
    }
    while (out.length < shots.length) out.push(null);
    return out;
  } finally {
    // a render is running: give its RAM back at once; otherwise keep the browser warm for the next note a while
    if (rendersRunning(g) && queued <= 1) await closeBrowser(); else armIdle();
  }
}

export const settled = () => chain;   // tests
