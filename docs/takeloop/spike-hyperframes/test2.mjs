// Spike test 2: continuing worker vs fresh worker (ONLY= partial re-render), play -> pause -> backward seek,
// repeated A/B at t=13, 404 hunt, in-page play rate.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { serve, openPage, here, puppeteer, CHROME } from './lib.mjs';

const OUT = path.join(here, 'out2');
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const sha = b => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const FPS = 30, VW = 1080, VH = 1920, R = {};
async function shot(page, t) {
  const cdp = page.__cdp || (page.__cdp = await page.target().createCDPSession());
  await page.evaluate(t => window.renderOutAsync(t), t);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip: { x: 0, y: 0, width: VW, height: VH, scale: 1 } });
  return Buffer.from(data, 'base64');
}
const { srv, url } = await serve();
try {
  // 404 hunt: listener attached before goto
  {
    const br = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--force-color-profile=srgb'] });
    const p = await br.newPage(); const bad = [];
    p.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
    p.on('requestfailed', r => bad.push('failed ' + r.url() + ' ' + (r.failure() && r.failure().errorText)));
    await p.setViewport({ width: VW, height: VH });
    await p.goto(url, { waitUntil: 'load' }); await p.waitForFunction('window.READY === true', { timeout: 60000 });
    R.httpErrors = bad; await br.close();
  }
  // continuing (6..10 in order) vs fresh (8..10): the ONLY= partial re-render case; crosses the 8.0 clip edge + video exit
  const runRange = async (a, b) => { const w = await openPage(url); const h = []; for (let f = Math.round(a * FPS); f < Math.round(b * FPS); f++) h.push(sha(await shot(w.page, f / FPS))); await w.browser.close(); return h; };
  const [cont, fresh] = await Promise.all([runRange(6, 10), runRange(8, 10)]);
  const tail = cont.slice(60);
  R.continuingVsFresh = { frames: fresh.length, mismatched: tail.filter((h, i) => h !== fresh[i]).length };
  // play -> pause -> small backward seek, vs fresh instance
  {
    const A = await openPage(url), B = await openPage(url);
    await A.page.evaluate(() => window.renderOutAsync(3.5));
    R.play = await A.page.evaluate(async () => {
      const p = window.__player, v = document.getElementById('b2vid');
      p.play();
      await new Promise(r => setTimeout(r, 300));
      const t1 = p.getTime(), w1 = performance.now();
      await new Promise(r => setTimeout(r, 1500));
      const t2 = p.getTime(), w2 = performance.now();
      const res = { rate: +((t2 - t1) / ((w2 - w1) / 1000)).toFixed(3), timeAfter: +t2.toFixed(3), isPlaying: p.isPlaying(), videoPaused: v.paused,
        videoLagMs: +((v.currentTime - (3.6 + (t2 - 4))) * 1000).toFixed(0) };
      p.pause();
      res.pausedAt = +p.getTime().toFixed(3);
      return res;
    });
    const back = [];
    for (const t of [4, 3.5, 13]) {
      const a = await shot(A.page, t), b = await shot(B.page, t);
      back.push({ t, identical: sha(a) === sha(b) });
    }
    R.play.afterPauseSeeks = back;
    R.play.bridgeStats = await A.page.evaluate('window.__hfBridgeStats');
    await A.browser.close(); await B.browser.close();
  }
  // t=13 repeated: X arrives from the video segment, Y jumps straight there
  R.t13 = [];
  for (let i = 0; i < 3; i++) {
    const X = await openPage(url), Y = await openPage(url);
    await shot(X.page, 5); const a = await shot(X.page, 13); const b = await shot(Y.page, 13);
    R.t13.push(sha(a) === sha(b));
    if (i === 0) { fs.writeFileSync(path.join(OUT, 'X13.png'), a); fs.writeFileSync(path.join(OUT, 'Y13.png'), b); }
    await X.browser.close(); await Y.browser.close();
  }
} catch (e) { R.error = String(e.stack || e); }
finally { srv.close(); fs.writeFileSync(path.join(OUT, 'report2.json'), JSON.stringify(R, null, 1)); console.log(JSON.stringify(R)); }
