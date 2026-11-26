import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

const require = createRequire(new URL('../../../package.json', import.meta.url));
export const puppeteer = require('puppeteer-core');
export const here = path.dirname(fileURLToPath(import.meta.url));
export const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
export const RUNTIME = path.join(os.homedir(), 'AppData/Local/npm-cache/_npx/702923228c2ce1e6/node_modules/hyperframes/dist/hyperframe.runtime.iife.js');
export const COMP = path.join(here, 'comps/reel');

export async function serve(dir = COMP) {
  const srv = await startServer(dir, RUNTIME, 0);
  return { srv, url: `http://127.0.0.1:${srv.address().port}/` };
}

export async function openPage(url, { w = 1080, h = 1920, profile } = {}) {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir: profile,
    args: ['--force-color-profile=srgb', '--hide-scrollbars', '--mute-audio', '--no-first-run',
      '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding', '--font-render-hinting=none'],
  });
  const page = await browser.newPage();
  const logs = [];
  page.on('console', m => logs.push(m.type() + ': ' + m.text()));
  page.on('pageerror', e => logs.push('pageerror: ' + e.message));
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.READY === true || !!window.HF_ERROR', { timeout: 60000 });
  const err = await page.evaluate('window.HF_ERROR');
  if (err) throw new Error(err + '\n' + logs.join('\n'));
  return { browser, page, logs };
}

// Ground truth from compositions/strike.html (independent of the runtime)
// [data-start, data-duration]
export const CLIPS = { b1: [0, 4], b2vid: [4, 4], b2t: [4, 4], b3: [8, 4], b4: [12, 4], b5: [16, 4], b6: [20, 5] };

export function visState(page) {
  return page.evaluate((ids) => {
    const out = {};
    for (const id of ids) {
      const el = document.getElementById(id);
      if (!el) { out[id] = 'missing'; continue; }
      const cs = getComputedStyle(el);
      // clip wrappers hold absolutely-positioned children (height 0), so judge by display/visibility only
      out[id] = cs.display !== 'none' && cs.visibility !== 'hidden';
    }
    const v = document.getElementById('b2vid');
    out._video = v ? { ct: +v.currentTime.toFixed(4), paused: v.paused, rs: v.readyState } : null;
    out._time = window.__player.getTime();
    return out;
  }, Object.keys(CLIPS));
}
