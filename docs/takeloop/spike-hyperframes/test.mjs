// Phase 0b spike test: play, out-of-order seek, clip visibility, media sync,
// cross-instance determinism, and a 4 s / 2-chunk render from 2 workers.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { serve, openPage, visState, CLIPS, here, puppeteer, CHROME } from './lib.mjs';

const OUT = path.join(here, 'out');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const sha = b => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const report = {};
const FPS = 30, VW = 1080, VH = 1920;

async function shot(page, t) {
  const cdp = page.__cdp || (page.__cdp = await page.target().createCDPSession());
  const got = await page.evaluate(t => window.renderOutAsync(t), t);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip: { x: 0, y: 0, width: VW, height: VH, scale: 1 } });
  return { buf: Buffer.from(data, 'base64'), got };
}

// pixel diff of two PNGs, computed in a blank browser page
async function pixDiff(page, a, b) {
  return page.evaluate(async (a, b) => {
    const load = async s => { const im = new Image(); im.src = 'data:image/png;base64,' + s; await im.decode(); return im; };
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    const c = new OffscreenCanvas(ia.width, ia.height), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(ia, 0, 0); const da = g.getImageData(0, 0, c.width, c.height).data;
    g.clearRect(0, 0, c.width, c.height); g.drawImage(ib, 0, 0); const db = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0, max = 0;
    for (let i = 0; i < da.length; i += 4) { let d = 0; for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(da[i + k] - db[i + k])); if (d) n++; if (d > max) max = d; }
    return { diffPixels: n, totalPixels: da.length / 4, maxChannelDelta: max };
  }, a.toString('base64'), b.toString('base64'));
}

const { srv, url } = await serve();
report.url = url;
try {
  // ---------- 0. file:// load (what upstream render.js uses) ----------
  {
    const br = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--force-color-profile=srgb'] });
    const p = await br.newPage();
    await p.goto('file:///' + path.join(here, 'comps/reel/index.html').replace(/\\/g, '/'));
    await new Promise(r => setTimeout(r, 4000));
    report.fileUrl = await p.evaluate(() => ({ player: !!window.__player, note: 'no runtime injected over file:// (no server); sub-comp fetch of compositions/*.html also needs http' }));
    await br.close();
  }

  // ---------- 1. browser A: info, play, visibility ----------
  const A = await openPage(url);
  report.info = await A.page.evaluate('window.HF_INFO');
  report.hfSeekSource = await A.page.evaluate('String(window.__hf.seek).slice(0, 400)');

  // play: seek to 3.5 then play for ~1.5 s of wall time
  await A.page.evaluate(() => window.renderOutAsync(3.5));
  const playT0 = Date.now();
  await A.page.evaluate(() => window.__player.play());
  await new Promise(r => setTimeout(r, 1500));
  const playState = await A.page.evaluate(() => {
    const v = document.getElementById('b2vid');
    return { time: window.__player.getTime(), isPlaying: window.__player.isPlaying(), videoPaused: v.paused, videoCt: v.currentTime };
  });
  await A.page.evaluate(() => window.__player.pause());
  playState.wallSec = (Date.now() - playT0) / 1000;
  report.play = playState;

  // out-of-order seeks, frame-aligned, incl. clip edges
  const times = [12, 0.5, 20, 119 / 30, 4, 239 / 30, 8, 24.9, 5.5, 1 / 30, 16, 15 + 29 / 30, 6.5, 0];
  const vis = [];
  let visErrors = 0, videoErrors = 0;
  for (const t of times) {
    await A.page.evaluate(t => window.renderOutAsync(t), t);
    const s = await visState(A.page);
    const wrong = [];
    for (const [id, [st, du]] of Object.entries(CLIPS)) {
      const exp = t >= st - 1e-6 && t < st + du - 1e-6;
      if (s[id] !== exp) wrong.push(`${id}: got ${s[id]} want ${exp}`);
    }
    if (wrong.length) visErrors++;
    let vErr = null;
    if (t >= 4 && t < 8) { const want = 3.6 + (t - 4); vErr = +(s._video.ct - want).toFixed(4); if (Math.abs(vErr) > 1 / 60) videoErrors++; }
    vis.push({ t: +t.toFixed(4), playerTime: +s._time.toFixed(4), wrong, videoCt: s._video.ct, videoErr: vErr });
  }
  report.visibility = { checks: vis, timesWithWrongClips: visErrors, videoOffBy: videoErrors };

  // sync renderOut vs renderOutAsync on a video frame
  {
    await A.page.evaluate(() => window.renderOutAsync(1));
    await A.page.evaluate(() => window.renderOut(5.2));
    const cdp = await A.page.target().createCDPSession();
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: VW, height: VH, scale: 1 } });
    const syncBuf = Buffer.from(data, 'base64');
    const asyncShot = await shot(A.page, 5.2);
    report.syncVsAsyncAt5_2 = await pixDiff(A.page, syncBuf, asyncShot.buf);
  }

  // ---------- 2. determinism: A and a fresh browser B, different seek orders ----------
  const DT = [0.5, 2, 4.5, 5, 6.5, 7.9, 9, 13, 17, 21, 24];
  const shotsA = {};
  for (const t of [...DT].reverse()) { const s = await shot(A.page, t); shotsA[t] = s.buf; fs.writeFileSync(path.join(OUT, `A_${t}.png`), s.buf); }
  // repeat inside A (same instance, re-seek) for 5 and 13
  const repeatA = {};
  for (const t of [13, 5]) repeatA[t] = sha((await shot(A.page, t)).buf) === sha(shotsA[t]);
  const B = await openPage(url);
  const det = [];
  for (const t of [9, 0.5, 24, 5, 13, 2, 6.5, 21, 4.5, 17, 7.9]) {
    const s = await shot(B.page, t);
    fs.writeFileSync(path.join(OUT, `B_${t}.png`), s.buf);
    const same = sha(s.buf) === sha(shotsA[t]);
    det.push({ t, video: t >= 4 && t < 8, identical: same, ...(same ? {} : await pixDiff(B.page, shotsA[t], s.buf)) });
  }
  report.determinism = { crossInstance: det.sort((a, b) => a.t - b.t), sameInstanceReseek: repeatA };
  await A.browser.close(); await B.browser.close();

  // ---------- 3. 4 s chunked render (t = 4..8, has video), 2 workers in parallel ----------
  const START = 4, CH = 2 * FPS, NCH = 2;
  const encode = (dir, out) => spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'f_%04d.png'),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(FPS), out], { encoding: 'utf8' });
  async function worker(id, chunkIdx) {
    const w = await openPage(url);
    const dir = path.join(OUT, `chunk_${chunkIdx}_w${id}`); fs.mkdirSync(dir, { recursive: true });
    const hashes = [], t0 = Date.now();
    for (let f = 0; f < CH; f++) {
      const frame = chunkIdx * CH + f, t = START + frame / FPS;
      const s = await shot(w.page, t);
      fs.writeFileSync(path.join(dir, `f_${String(f).padStart(4, '0')}.png`), s.buf);
      hashes.push(sha(s.buf));
    }
    const ms = Date.now() - t0;
    await w.browser.close();
    const mp4 = path.join(OUT, `c_${String(chunkIdx).padStart(3, '0')}.mp4`);
    const r = encode(dir, mp4);
    return { id, chunkIdx, hashes, msPerFrame: +(ms / CH).toFixed(1), mp4, ffmpeg: r.status, ffErr: r.stderr };
  }
  const tw = Date.now();
  const [w1, w2] = await Promise.all([worker(1, 0), worker(2, 1)]);
  const wallParallel = Date.now() - tw;
  // swapped assignment: same chunks rendered by the other worker -> must match frame-for-frame
  const [w2b, w1b] = await Promise.all([worker(2, 0), worker(1, 1)]);
  const cmp = (a, b) => a.hashes.filter((h, i) => h !== b.hashes[i]).length;
  fs.writeFileSync(path.join(OUT, 'list.txt'), ['c_000.mp4', 'c_001.mp4'].map(f => `file '${f}'`).join('\n'));
  // note: c_00x.mp4 were overwritten by the swapped pass; that is fine for the frame-count check
  const cat = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(OUT, 'list.txt'), '-c', 'copy', path.join(OUT, 'video.mp4')], { encoding: 'utf8' });
  const count = f => spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,width,height,r_frame_rate', '-of', 'json', f], { encoding: 'utf8' }).stdout;
  report.chunked = {
    window: `${START}s..${START + 4}s @${FPS}fps`, framesPerChunk: CH,
    pass1: [w1, w2].map(w => ({ worker: w.id, chunk: w.chunkIdx, msPerFrame: w.msPerFrame, ffmpeg: w.ffmpeg })),
    pass2: [w2b, w1b].map(w => ({ worker: w.id, chunk: w.chunkIdx, msPerFrame: w.msPerFrame, ffmpeg: w.ffmpeg })),
    wallParallelMs: wallParallel,
    chunk0MismatchedFrames_w1_vs_w2: cmp(w1, w2b), chunk1MismatchedFrames_w2_vs_w1: cmp(w2, w1b),
    chunkCounts: [count(path.join(OUT, 'c_000.mp4')), count(path.join(OUT, 'c_001.mp4'))].map(s => JSON.parse(s).streams[0]),
    concat: cat.status, joined: JSON.parse(count(path.join(OUT, 'video.mp4'))).streams[0],
  };
  // pixel diff of the first mismatching frame, if any
  for (const [a, b, ci] of [[w1, w2b, 0], [w2, w1b, 1]]) {
    const i = a.hashes.findIndex((h, k) => h !== b.hashes[k]);
    if (i >= 0) {
      const br = await puppeteer.launch({ executablePath: CHROME, headless: true }); const p = await br.newPage();
      const fa = fs.readFileSync(path.join(OUT, `chunk_${ci}_w${a.id}`, `f_${String(i).padStart(4, '0')}.png`));
      const fb = fs.readFileSync(path.join(OUT, `chunk_${ci}_w${b.id}`, `f_${String(i).padStart(4, '0')}.png`));
      report.chunked[`firstMismatchChunk${ci}`] = { frame: i, t: START + (ci * CH + i) / FPS, ...(await pixDiff(p, fa, fb)) };
      await br.close();
    }
  }
} catch (e) {
  report.error = String(e.stack || e);
} finally {
  srv.close();
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 1));
}
