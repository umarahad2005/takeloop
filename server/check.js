// tl_check: the agent's self-check of a film before the user watches it (docs/PROJECT-CONTRACT.md §5.6). It never
// renders the film. Checks, in this order and strictly one after the other (one browser at a time):
//  1. HyperFrames films: `hyperframes lint --json` and `hyperframes check --json` with the CLI of the runtime this PC
//     plays the film with (locateRuntime; spawned as node <bin> with HF_ENV, never npx, never `hyperframes events`)
//  2. frames: two frames a second from the live page (sparser for films over MAX_SAMPLES / 2 s; HyperFrames: hfshot.js
//     renderOutAsync; canvas films: one own headless page calling renderOut(t)); blank / near-uniform frames and
//     frozen stretches of about 3 s or more → warn
//  3. safe zones (HyperFrames): the boxes of visible text lines against ui/safezones/zones.json for the platform
//  4. sound: the film's live audio through ffmpeg ebur128 + astats (loudness −14 LUFS ±2, true peak ≤ −1 dBTP, clipping);
//     a HyperFrames film's audio/mix.wav is built / brought up to date first (live.startLiveMix, as the /live route does)
//  5. length against the platform's limit
// A browser step is skipped (with the reason) while a render runs. The whole check has a time budget (BUDGET_MS, under
// the tool's wait): each step's own limit is cut to what is left, and steps not started when it is used up are skips.
// The last result is kept in the film's meta folder (check.json). Everything heavy is a child process or the headless
// browser: the hub's event loop is never held.
// Dependencies are injectable (configureCheck) so the tests start no browser, CLI or ffmpeg.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { HUB_DIR, TOOLS } from './util.js';
import { config, baseDir } from './config.js';
import { filmMetaDir } from './compat.js';
import { HF_ENV, locateRuntime, hfBrowserArgs } from './hyperframes.js';
import * as hfshot from './hfshot.js';
import { NO_SOUND } from './hfaudio.js';
import { killTree as platformKillTree } from './platform.js';
import { brandCheckItems, renderScriptItem } from './brand-check.js';
import { readMeta } from './legacy.js';

export const RESULT_FILE = 'check.json';
export const ZONES_FILE = path.join(HUB_DIR, 'ui', 'safezones', 'zones.json');
export const MAX_SAMPLES = 240;          // frames sampled at most; a longer film is sampled more sparsely
export const MIN_STEP = 0.5;             // seconds between samples at most twice a second
export const FROZEN_SEC = 3;             // a picture without change this long = a frozen stretch
export const BLANK_STD = 4;              // luminance spread (0-255) under this = a blank / near-uniform frame
export const SAME_MAX_DIFF = 4;          // two samples whose pixels never differ by more than this are the same picture
export const GRAY_W = 160, GRAY_H = 90;  // the analysis size of a frame
export const LUFS_TARGET = -14, LUFS_TOL = 2, TRUE_PEAK_MAX = -1;
// platform length limits in seconds, approximate: the fallback when zones.json is missing; a platform's own maxSec in
// zones.json wins (that is where they are kept up to date, with the date and source in its note)
export const LENGTH_LIMITS = Object.freeze({ 'ig-reels': 180, 'fb-reels': 90, 'yt-shorts': 180, 'tiktok': 600, 'ig-stories': 60 });
// a text line this much inside an unsafe zone: warn / fail (zones.json warnAt / failAt win; the player badge uses warnAt)
export const WARN_AT = 0.1, FAIL_AT = 0.5;
// the default platform per aspect ratio (w/h), when the caller names none
const ASPECT_DEFAULTS = [['9:16', 'ig-reels'], ['4:5', 'ig-feed-4x5'], ['1:1', 'ig-feed-1x1'], ['16:9', 'yt-16x9']];
const LINT_MS = 60e3, CHECK_MS = 150e3, AUDIO_MS = 120e3, READY_MS = 60e3, SHOT_MS = 20e3, MIX_MS = 120e3;
export const BUDGET_MS = 240e3;          // the whole check (the tool waits up to 290 s)
const OUT_OF_TIME = 'time budget used up (the check stops at 4 minutes); run tl_check again';

// ---------- dependencies
let deps = null;
function defaults() {
  return {
    // format (G1): the film's format to check (its size, window.__format); null = the default format
    async info(p, format = null) { const { liveInfo } = await import('./live.js'); return liveInfo(p, { format }); },
    runtime: p => locateRuntime({ filmDir: p.path, config: config() }),
    // on a timeout the whole process tree is stopped (hyperframes check's own headless Chrome is a grandchild)
    run: (cmd, args, opts) => runProc(cmd, args, { killTree: D().killTree, ...opts }),
    killTree: platformKillTree,
    // what keeps a browser from starting now: a render in TakeLoop's queue or one the render protection tracks
    async rendering() {
      const jobs = await import('./jobs.js');
      const j = jobs.list().find(x => x.state === 'running');
      if (j) return `a render is running (${j.projectName || j.project})`;
      const { guardState } = await import('./guard.js');
      const g = guardState();
      if (g && g.running && (g.renders || []).length) return 'a render is running (render protection)';
      return null;
    },
    shootHf: (p, shots, opts) => hfshot.shoot(p, shots, opts),
    async freeBrowser() { await hfshot.settled(); await hfshot.closeBrowser(); },
    shootCanvas,
    decode: (bufs, w, h, timeoutMs) => decodeJpegs(bufs, w, h, D().run, timeoutMs),
    readZones: async () => JSON.parse(await fsp.readFile(ZONES_FILE, 'utf8')),
    ffmpeg: () => TOOLS.ffmpeg,
    // a HyperFrames film's live mix built / brought up to date (null: not ours to build: live.audio, a studio film)
    async mix(p, info, onRebuilt) { const live = await import('./live.js'); return live.startLiveMix(p, info, { onRebuilt }); },
    now: () => new Date(),
    clock: () => Date.now(),
  };
}
const D = () => deps || (deps = defaults());
export function configureCheck(over) { deps = over ? { ...defaults(), ...over } : null; }

// a child process without a shell: { code, stdout (Buffer), stderr (string), timedOut }; never throws
// killTree (optional): how a timed-out child is stopped with everything it started (platform.js killTree)
export function runProc(cmd, args, { cwd, env, timeoutMs = 60e3, input = null, killTree = null } = {}) {
  return new Promise(resolve => {
    let child; const out = [], err = []; let timedOut = false, errLen = 0;
    try { child = spawn(cmd, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (e) { return resolve({ code: -1, stdout: Buffer.alloc(0), stderr: String(e?.message || e), timedOut }); }
    const kill1 = () => { try { child.kill(); } catch { } };
    const timer = setTimeout(() => {
      timedOut = true;
      if (!killTree) return kill1();
      try { Promise.resolve(killTree(child.pid)).catch(kill1); } catch { kill1(); }
    }, timeoutMs);
    child.stdout.on('data', b => out.push(b));
    child.stderr.on('data', b => { if (errLen < 4e6) { err.push(b); errLen += b.length; } });
    child.on('error', e => { err.push(Buffer.from(String(e?.message || e))); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8'), timedOut }); });
    child.stdin.on('error', () => { });
    if (input) child.stdin.end(input); else child.stdin.end();
  });
}

// ---------- small helpers
const r1 = n => Math.round(n * 10) / 10;
const TC = s => { const m = Math.floor(s / 60), r = s - m * 60; return `${m}:${r.toFixed(1).padStart(4, '0')}`; };
const item = (id, status, detail, extra = {}) => ({ id, status, detail, ...extra });
const firstJson = text => { const s = String(text || ''); const i = s.indexOf('{'); if (i < 0) return null; try { return JSON.parse(s.slice(i)); } catch { return null; } };
export function aspectOf(w, h) { const [a, b] = String(w).includes(':') ? String(w).split(':').map(Number) : [w, h]; return a > 0 && b > 0 ? a / b : 0; }
const sameAspect = (x, y) => x > 0 && y > 0 && Math.abs(x / y - 1) < 0.02;

// the time between samples: MIN_STEP, more for films longer than MAX_SAMPLES * MIN_STEP s
export const sampleStep = dur => Math.max(MIN_STEP, (+dur > 0 ? +dur : 0) / MAX_SAMPLES);
// sample times: every sampleStep s, the last one on the film's last frame
export function sampleTimes(dur, fps = 30) {
  const d = +dur > 0 ? +dur : 0; if (!d) return [0];
  const last = Math.max(0, d - 1 / (+fps > 0 ? +fps : 30));
  const step = sampleStep(d);
  const ts = [];
  for (let t = 0; t < last - 1e-6 && ts.length < MAX_SAMPLES; t += step) ts.push(+t.toFixed(3));
  ts.push(+last.toFixed(3));
  return [...new Set(ts)];
}

// ---------- 1. HyperFrames CLI
// the CLI that ships with the located runtime: <package>/bin/hyperframes.mjs (package.json bin.hyperframes)
export async function hfCli(rt, { readFile = f => fsp.readFile(f, 'utf8'), exists = f => fs.existsSync(f) } = {}) {
  if (!rt || !rt.ok || !rt.dir) return null;
  for (const pkgDir of [rt.dir, path.dirname(rt.dir)]) {
    let pk; try { pk = JSON.parse(await readFile(path.join(pkgDir, 'package.json'))); } catch { continue; }
    if (pk?.name !== 'hyperframes') continue;
    const rel = typeof pk.bin === 'string' ? pk.bin : pk.bin?.hyperframes;
    if (!rel) return null;
    const bin = path.resolve(pkgDir, rel);
    return bin.startsWith(path.resolve(pkgDir) + path.sep) && exists(bin) ? { bin, version: pk.version || rt.version || null } : null;
  }
  return null;
}
const findingLine = (sec, f) => `[${sec}] ${f.code || f.rule || f.severity || 'finding'}${f.time != null ? ` @${r1(+f.time)}s` : ''}${f.file || f.sourceFile ? ` (${f.file || f.sourceFile})` : ''}: ${String(f.message || '').slice(0, 160)}`;
function lintItem(j) {
  const e = +j.errorCount || 0, w = +j.warningCount || 0, fs_ = (j.findings || []).filter(f => f.severity !== 'info');
  const lines = fs_.slice(0, 4).map(f => findingLine('lint', f));
  return item('hf-lint', e ? 'fail' : w ? 'warn' : 'pass', `hyperframes lint: ${e} error${e === 1 ? '' : 's'}, ${w} warning${w === 1 ? '' : 's'}${lines.length ? ' — ' + lines.join(' | ') : ''}`);
}
const CHECK_SECTIONS = ['runtime', 'layout', 'motion', 'contrast', 'craft'];   // lint has its own line
function checkItem(j) {
  let e = 0, w = 0; const found = [];
  for (const s of CHECK_SECTIONS) {
    const sec = j[s]; if (!sec || typeof sec !== 'object') continue;
    e += +sec.errorCount || 0; w += +sec.warningCount || 0;
    for (const f of sec.findings || []) if (f.severity === 'error' || f.severity === 'warning') found.push({ sec: s, f });
  }
  found.sort((a, b) => (a.f.severity === 'error' ? 0 : 1) - (b.f.severity === 'error' ? 0 : 1));
  const at = found.map(x => +x.f.time).filter(Number.isFinite)[0];
  const lines = found.slice(0, 5).map(x => findingLine(x.sec, x.f));
  return item('hf-check', e ? 'fail' : w ? 'warn' : 'pass', `hyperframes check (${CHECK_SECTIONS.join(', ')}): ${e} error${e === 1 ? '' : 's'}, ${w} warning${w === 1 ? '' : 's'}${j.browserSkipped ? ' (its browser pass was skipped)' : ''}${lines.length ? ' — ' + lines.join(' | ') : ''}${found.length > 5 ? ` | … ${found.length - 5} more` : ''}`, at != null ? { at } : {});
}
async function hyperframesChecks(p, out, bud) {
  const rt = await D().runtime(p);
  const cli = rt?.ok ? await (D().hfCli || hfCli)(rt) : null;
  if (!cli) { const why = !rt?.ok ? (rt?.reason || 'HyperFrames runtime not found') : 'the located runtime has no hyperframes CLI (bin/hyperframes.mjs)'; out.push(item('hf-lint', 'skip', why), item('hf-check', 'skip', why)); return; }
  // CI=1: without it the CLI's `check` hands the work to a "warm" server (hyperframes/dist/warmCheck.js) that keeps
  // its own headless Chrome alive for 5 minutes after the check, outside the hub's process tree and next to renders
  const env = { ...process.env, ...HF_ENV, CI: '1' };
  if (bud.out()) { out.push(item('hf-lint', 'skip', OUT_OF_TIME), item('hf-check', 'skip', OUT_OF_TIME)); return; }
  const lint = await D().run(process.execPath, [cli.bin, 'lint', '--json', p.path], { cwd: p.path, env, timeoutMs: bud.cap(LINT_MS) });
  const lj = lint.timedOut ? null : firstJson(lint.stdout);
  out.push(lj ? lintItem(lj) : item('hf-lint', 'skip', lint.timedOut ? 'hyperframes lint timed out' : `hyperframes lint gave no JSON (exit ${lint.code}): ${String(lint.stderr || '').trim().split('\n').pop()?.slice(0, 200) || ''}`));
  const busy = await D().rendering();
  if (busy) { out.push(item('hf-check', 'skip', `${busy}: hyperframes check starts a browser, so it waits until the render ends`)); return; }
  if (bud.out()) { out.push(item('hf-check', 'skip', OUT_OF_TIME)); return; }
  await D().freeBrowser();   // its own Chrome starts now: the note pictures' warm browser closes first (one browser at a time)
  // --safe-zone=off: the safe zones are TakeLoop's own step (zones.json, the chosen platform), not the CLI's three presets
  if (bud.out()) { out.push(item('hf-check', 'skip', OUT_OF_TIME)); return; }
  const chkMs = bud.cap(CHECK_MS), cliBudget = Math.max(10, Math.min(120, Math.floor(chkMs / 1000) - 20));
  const chk = await D().run(process.execPath, [cli.bin, 'check', '--json', `--budget=${cliBudget}s`, '--safe-zone=off', p.path], { cwd: p.path, env, timeoutMs: chkMs });
  const cj = chk.timedOut ? null : firstJson(chk.stdout);
  out.push(cj ? checkItem(cj) : item('hf-check', 'skip', chk.timedOut ? 'hyperframes check timed out' : `hyperframes check gave no JSON (exit ${chk.code}): ${String(chk.stderr || '').trim().split('\n').pop()?.slice(0, 200) || ''}`));
}

// ---------- 2. frames
// JPEG buffers → [Uint8Array(GRAY_W*GRAY_H) | null] through one ffmpeg (image2pipe → small grey raw frames)
export async function decodeJpegs(bufs, w = GRAY_W, h = GRAY_H, run = runProc, timeoutMs = 120e3) {
  const ok = bufs.map((b, i) => b ? i : -1).filter(i => i >= 0);
  const out = bufs.map(() => null);
  if (!ok.length) return out;
  const r = await run(D().ffmpeg(), ['-hide_banner', '-v', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-i', 'pipe:0', '-vf', `scale=${w}:${h}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'],
    { input: Buffer.concat(ok.map(i => bufs[i])), timeoutMs });
  const n = w * h;
  ok.forEach((i, k) => { if (r.stdout && r.stdout.length >= (k + 1) * n) out[i] = new Uint8Array(r.stdout.buffer, r.stdout.byteOffset + k * n, n); });
  return out;
}
export function frameStats(g) {
  let s = 0, s2 = 0; for (const v of g) { s += v; s2 += v * v; }
  const mean = s / g.length; return { mean, std: Math.sqrt(Math.max(0, s2 / g.length - mean * mean)) };
}
export function maxDiff(a, b) { let m = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > m) { m = d; if (m > SAME_MAX_DIFF) return m; } } return m; }
// samples [{t, gray}] taken `step` s apart → { blank: [{t, mean, std}], frozen: [[t0, t1]] } (t0..t1: the first and
// last identical sample). A still picture of length L spans only L − step (down to L − 2·step) between its first and
// last sample, so a run is frozen from FROZEN_SEC − step on, and its length is about t1 − t0 + step.
export function analyseFrames(samples, step = 1) {
  const blank = [], frozen = [], min = FROZEN_SEC - step - 1e-6;
  let run0 = null;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!s.gray) {   // a frame that could not be read ends a run at the sample before it
      if (run0 != null && samples[i - 1].t - run0 >= min) frozen.push([run0, samples[i - 1].t]);
      run0 = null; continue;
    }
    const st = frameStats(s.gray);
    if (st.std < BLANK_STD) blank.push({ t: s.t, mean: Math.round(st.mean), std: r1(st.std) });
    const prev = samples[i - 1];
    const same = prev && prev.gray && maxDiff(prev.gray, s.gray) <= SAME_MAX_DIFF;
    if (same) { if (run0 == null) run0 = prev.t; }
    if ((!same || i === samples.length - 1) && run0 != null) {
      const end = same ? s.t : prev.t;
      if (end - run0 >= min) frozen.push([run0, end]);
      run0 = null;
    }
  }
  return { blank, frozen };
}
function frameItems(samples, note, step = 1) {
  const got = samples.filter(s => s.gray).length;
  if (!got) return [item('frames-blank', 'skip', 'no frame could be read' + (note ? ` (${note})` : '')), item('frames-frozen', 'skip', 'no frame could be read')];
  const { blank, frozen } = analyseFrames(samples, step);
  const base = `${got} frame${got === 1 ? '' : 's'} sampled${note ? ' ' + note : ''}`;
  const shade = m => m < 24 ? 'black' : m > 232 ? 'white' : 'one flat colour';
  return [
    blank.length ? item('frames-blank', 'warn', `${blank.length} of ${got} sampled frames are blank or nearly one colour: ${blank.slice(0, 6).map(b => `${TC(b.t)} (${shade(b.mean)})`).join(', ')}${blank.length > 6 ? ' …' : ''}`, { at: blank[0].t })
      : item('frames-blank', 'pass', `${base}: none blank`),
    frozen.length ? item('frames-frozen', 'warn', `frozen picture (no change at all) for ${frozen.map(([a, b]) => `${TC(a)}–${TC(b)} (about ${r1(b - a + step)} s)`).join(', ')}; fine for an intended hold, otherwise something stopped animating`, { at: frozen[0][0] })
      : item('frames-frozen', 'pass', `${base}: no stretch of about ${FROZEN_SEC} s or more without change`),
  ];
}

// the page probe for HyperFrames films: the client boxes of every visible text line, in fractions of the frame
export function textBoxesProbe() {
  const W = window.innerWidth, H = window.innerHeight, out = [];
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange(), opac = new Map();
  const opacityOf = el => {   // accumulated opacity; display:none anywhere above → 0
    if (!el || el.nodeType !== 1) return 1;
    if (opac.has(el)) return opac.get(el);
    const cs = getComputedStyle(el);
    const v = cs.display === 'none' ? 0 : (+cs.opacity || 0) * opacityOf(el.parentElement);
    opac.set(el, v); return v;
  };
  let n = 0;
  for (let node = tw.nextNode(); node && n < 3000 && out.length < 300; node = tw.nextNode(), n++) {
    const text = (node.nodeValue || '').replace(/\s+/g, ' ').trim(); if (!text) continue;
    const el = node.parentElement; if (!el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE)$/.test(el.tagName)) continue;
    if (getComputedStyle(el).visibility === 'hidden' || opacityOf(el) < 0.05) continue;
    range.selectNodeContents(node);
    const sel = el.id ? '#' + el.id : el.tagName.toLowerCase() + (el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : '');
    for (const r of range.getClientRects()) {
      if (r.width < 2 || r.height < 2) continue;
      if (r.right <= 0 || r.bottom <= 0 || r.left >= W || r.top >= H) continue;   // wholly off the frame: not seen
      out.push({ text: text.slice(0, 40), sel, x: r.left / W, y: r.top / H, w: r.width / W, h: r.height / H });
    }
  }
  return out;
}

export function withTimeout(promise, ms, what) {
  let to; return Promise.race([promise, new Promise((_, rej) => { to = setTimeout(() => rej(new Error(what + ' timed out')), ms); })]).finally(() => clearTimeout(to));
}
// one shot per time through shootOne(t) → Buffer, each within shotMs; a failed shot is null. Gives up (null for the
// rest) after maxFails failures in a row or once the deadline (clock ms) has passed, so a stuck page cannot hold the
// check (and its browser) for long.
export async function shootLoop(times, shootOne, { shotMs = SHOT_MS, maxFails = 3, deadline = Infinity, clock = () => Date.now() } = {}) {
  const out = []; let fails = 0;
  for (const t of times) {
    if (fails >= maxFails || clock() > deadline) break;
    try { out.push(await withTimeout(Promise.resolve().then(() => shootOne(t)), shotMs, 'Frame')); fails = 0; }
    catch { out.push(null); fails++; }
  }
  while (out.length < times.length) out.push(null);
  return out;
}
// canvas films: one own headless page (hfshot's browser is closed first, so only one browser runs), renderOut(t) per
// sample (renderOutAsync when the page has it), a JPEG screenshot each; closed right after.
async function shootCanvas(p, info, times, { deadline = Infinity, readyMs = READY_MS } = {}) {
  await D().freeBrowser();
  const { findBrowser } = await import('./platform.js');
  const exe = findBrowser().path;
  if (!exe) throw new Error('No Chrome or Edge found for the frame check.');
  const puppeteer = (await import('puppeteer-core')).default;
  const { launchChrome } = await import('./chrome-profile.js');   // own profile folder, removed after; one more try
  const browser = await launchChrome(puppeteer, { executablePath: exe, headless: true, protocolTimeout: 120e3, args: hfBrowserArgs() }, { log: s => console.log('[check] ' + s) });
  try {
    const page = await browser.newPage();
    const scale = Math.min(1, 640 / Math.max(info.w || 1920, info.h || 1080));
    await page.setViewport({ width: Math.round(info.w || 1920), height: Math.round(info.h || 1080), deviceScaleFactor: scale });
    const url = hfshot.hubBase() + info.url + (info.url.includes('?') ? '&' : '?') + 'vhshot=' + Date.now();
    await withTimeout(page.goto(url, { waitUntil: 'load', timeout: readyMs }), readyMs + 1000, 'Opening the film page');
    const state = await withTimeout(page.waitForFunction(() => window.READY === true || (window.__vhError ? String(window.__vhError) : false), { timeout: readyMs, polling: 100 }).then(h => h.jsonValue()), readyMs + 1000, 'Waiting for the film page');
    if (state !== true) throw new Error('Film page error: ' + state);
    // seek and screenshot share one SHOT_MS each (shootLoop's limit covers both: 2 × SHOT_MS)
    return await shootLoop(times, async t => {
      await withTimeout(page.evaluate(async x => { if (typeof window.renderOutAsync === 'function') await window.renderOutAsync(x); else window.renderOut(x); await new Promise(r => requestAnimationFrame(() => r())); }, t), SHOT_MS, 'Seeking the film page');
      return Buffer.from(await withTimeout(page.screenshot({ type: 'jpeg', quality: 85 }), SHOT_MS, 'Screenshot'));
    }, { shotMs: 2 * SHOT_MS + 1000, deadline, clock: D().clock });
  } finally { try { await browser.close(); } catch { } }
}

const FRAMES_MIN_MS = 30e3;   // less left than this: the frames step does not start a browser at all
async function frameChecks(p, info, out, zonesCtx, bud) {
  if (bud.left() < FRAMES_MIN_MS) {
    out.push(item('frames-blank', 'skip', OUT_OF_TIME), item('frames-frozen', 'skip', OUT_OF_TIME));
    if (info.type === 'hyperframes') out.push(item('safe-zones', 'skip', OUT_OF_TIME));
    return;
  }
  const busy = await D().rendering();
  if (busy) {
    out.push(item('frames-blank', 'skip', `${busy}: frames are not sampled during a render`), item('frames-frozen', 'skip', `${busy}: frames are not sampled during a render`));
    if (info.type === 'hyperframes') out.push(item('safe-zones', 'skip', `${busy}: text boxes are read from the live page, not during a render`));
    return;
  }
  const times = sampleTimes(info.dur, info.fps), step = sampleStep(info.dur);
  const sparse = step > MIN_STEP + 1e-9 ? `(one every ${r1(step)} s, the film is long)` : '';
  // the frames leave time for the sound and the decode: they stop at the budget minus a minute (or half of what is left)
  const deadline = D().clock() + Math.max(0, Math.min(bud.left() - 60e3, bud.left() / 2));
  let bufs, shots = null;
  try {
    if (info.type === 'hyperframes') {
      shots = times.map(t => ({ t }));
      bufs = await D().shootHf(p, shots, { quality: 80, probe: zonesCtx.zones ? textBoxesProbe : null, deadline, format: info.format || null });
    } else bufs = await D().shootCanvas(p, info, times, { deadline, readyMs: Math.min(READY_MS, Math.max(5e3, bud.left() / 4)) });
  } catch (e) {
    const why = 'the live page could not be shot: ' + String(e?.message || e).slice(0, 200);
    out.push(item('frames-blank', 'skip', why), item('frames-frozen', 'skip', why));
    if (info.type === 'hyperframes') out.push(item('safe-zones', 'skip', why));
    return;
  }
  const shot = bufs.filter(Boolean).length;
  const cut = shot < times.length && D().clock() > deadline ? `; ${times.length - shot} not shot: ${OUT_OF_TIME}` : '';
  const grays = await D().decode(bufs, GRAY_W, GRAY_H, bud.cap(120e3));
  out.push(...frameItems(times.map((t, i) => ({ t, gray: grays[i] || null })), sparse + cut, step));
  if (info.type === 'hyperframes') out.push(safeZoneItem(shots.map(s => ({ t: s.t, boxes: s.probe })), zonesCtx));
}

// ---------- 3. safe zones
// which platform: the one asked for, else the default for the film's aspect, else the first one with that aspect
export function pickPlatform(zones, w, h, asked = null) {
  const list = Array.isArray(zones?.platforms) ? zones.platforms : [];
  if (asked) return list.find(x => x.id === asked) || null;
  const a = aspectOf(w, h);
  for (const [ratio, id] of ASPECT_DEFAULTS) if (sameAspect(a, aspectOf(ratio))) { const hit = list.find(x => x.id === id); if (hit) return hit; }
  return list.find(x => sameAspect(a, aspectOf(x.aspect))) || null;
}
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
// the warn / fail share of a text line inside an unsafe zone: zones.json's top-level warnAt / failAt, else WARN_AT / FAIL_AT
const frac01 = v => typeof v === 'number' && v > 0 && v <= 1;
export function zoneThresholds(zones) {
  const warnAt = frac01(zones?.warnAt) ? zones.warnAt : WARN_AT, failAt = frac01(zones?.failAt) ? zones.failAt : FAIL_AT;
  return failAt >= warnAt ? { warnAt, failAt } : { warnAt: WARN_AT, failAt: FAIL_AT };
}
// samples [{t, boxes: [{text, sel, x, y, w, h}] | null}] → hits per text line: ≥failAt (50 %) of a line inside an
// unsafe zone = fail, ≥warnAt (10 %) = warn; a line partly outside the frame = warn
export function safeZoneHits(samples, platform, { warnAt = WARN_AT, failAt = FAIL_AT } = {}) {
  const unsafe = (platform?.unsafe || []).filter(z => [z.x, z.y, z.w, z.h].every(Number.isFinite));
  const hits = new Map();
  for (const s of samples) for (const b of s.boxes || []) {
    const area = b.w * b.h; if (!(area > 0)) continue;
    const add = (zone, frac, status) => {
      const k = b.sel + '|' + b.text + '|' + zone;
      const h = hits.get(k);
      if (!h) hits.set(k, { text: b.text, sel: b.sel, zone, frac, status, t: s.t });
      else { if (frac > h.frac) h.frac = frac; if (status === 'fail') h.status = 'fail'; }
    };
    for (const z of unsafe) {
      const f = overlap(b, z) / area;
      if (f >= failAt) add(z.label || 'unsafe zone', f, 'fail'); else if (f >= warnAt) add(z.label || 'unsafe zone', f, 'warn');
    }
    const inside = overlap(b, { x: 0, y: 0, w: 1, h: 1 }) / area;
    if (inside < 0.98) add('outside the frame', 1 - inside, 'warn');
  }
  return [...hits.values()].sort((a, b) => (a.status === 'fail' ? 0 : 1) - (b.status === 'fail' ? 0 : 1) || a.t - b.t);
}
function safeZoneItem(samples, ctx) {
  if (!ctx.zones) return item('safe-zones', 'skip', ctx.why);
  if (!ctx.platform) return item('safe-zones', 'skip', ctx.why || 'no platform for this frame size');
  const read = samples.filter(s => Array.isArray(s.boxes));
  if (!read.length) return item('safe-zones', 'skip', 'the text boxes could not be read from the page');
  const pl = ctx.platform, hits = safeZoneHits(read, pl, zoneThresholds(ctx.zones));
  const name = `${pl.label || pl.id}${ctx.aspectNote ? ' ' + ctx.aspectNote : ''}`;
  const lines = new Set(read.flatMap(s => s.boxes.map(b => b.sel + '|' + b.text))).size;
  if (!hits.length) return item('safe-zones', 'pass', `${name}: no text in its unsafe zones (${lines} text line${lines === 1 ? '' : 's'} over ${read.length} frames, ${(pl.unsafe || []).length} zone${(pl.unsafe || []).length === 1 ? '' : 's'}; approximate masks)`);
  const fail = hits.some(h => h.status === 'fail');
  const hitLines = hits.slice(0, 5).map(h => `"${h.text}" (${h.sel}) ${Math.round(h.frac * 100)}% ${h.zone === 'outside the frame' ? 'outside the frame' : `in "${h.zone}"`} at ${TC(h.t)}`);
  return item('safe-zones', fail ? 'fail' : 'warn', `${name}: ${hitLines.join("; ")}${hits.length > 5 ? `; … ${hits.length - 5} more` : ''}`, { at: hits[0].t });
}

// ---------- 4. sound
// ffmpeg stderr of astats + ebur128=peak=true → { lufs, truePeak, samplePeak, peakCount, flat }
export function parseLoudness(text) {
  const s = String(text || '');
  const num = re => { const m = re.exec(s); return m ? (/inf/i.test(m[1]) ? -Infinity : parseFloat(m[1])) : null; };
  const overall = s.slice(Math.max(0, s.lastIndexOf('] Overall')));
  const onum = re => { const m = re.exec(overall); return m ? (/inf/i.test(m[1]) ? -Infinity : parseFloat(m[1])) : null; };
  return {
    lufs: num(/Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+|-?inf)\s*LUFS/i),
    truePeak: num(/True peak:\s*\n\s*Peak:\s*(-?[\d.]+|-?inf)\s*dBFS/i),
    samplePeak: onum(/Peak level dB:\s*(-?[\d.]+|-?inf)/i),
    peakCount: onum(/Peak count:\s*([\d.]+)/i),
    flat: onum(/Flat factor:\s*([\d.]+)/i),
  };
}
export function audioItems(m, name) {
  if (!m || (m.lufs == null && m.truePeak == null && m.samplePeak == null)) return [item('audio', 'skip', `${name}: ffmpeg gave no loudness figures`)];
  const out = [];
  if (m.lufs == null) out.push(item('audio-loudness', 'skip', `${name}: no integrated loudness`));
  else if (m.lufs <= -70) out.push(item('audio-loudness', 'warn', `${name} is silent (integrated loudness below −70 LUFS)`));
  else out.push(item('audio-loudness', Math.abs(m.lufs - LUFS_TARGET) > LUFS_TOL ? 'warn' : 'pass', `${name}: integrated ${r1(m.lufs)} LUFS (target ${LUFS_TARGET} ±${LUFS_TOL})`));
  if (m.truePeak == null) out.push(item('audio-true-peak', 'skip', `${name}: no true peak`));
  else out.push(item('audio-true-peak', m.truePeak > TRUE_PEAK_MAX ? 'fail' : 'pass', `${name}: true peak ${m.truePeak === -Infinity ? '−inf' : r1(m.truePeak)} dBTP (at most ${TRUE_PEAK_MAX})`));
  const clipped = m.samplePeak != null && m.samplePeak >= -0.01 && ((m.flat || 0) > 0 || (m.peakCount || 0) > 8);
  out.push(item('audio-clipping', clipped ? 'fail' : 'pass', clipped ? `${name}: clipped (sample peak ${r1(m.samplePeak)} dBFS, ${Math.round(m.peakCount || 0)} samples at full scale)` : `${name}: no clipping (sample peak ${m.samplePeak == null ? '?' : m.samplePeak === -Infinity ? '−inf' : r1(m.samplePeak)} dBFS)`));
  return out;
}
// a HyperFrames film's live mix (audio/mix.wav from its <audio>/<video> clips) built or brought up to date before the
// sound is measured, so a film never opened live, or one whose sound clips changed since, is checked as it plays now.
// → null (go on) or the reason the sound step is a skip
async function buildMix(p, info, bud, onRebuilt) {
  if (bud.out()) return OUT_OF_TIME;
  let r;
  try {
    const job = D().mix(p, info, onRebuilt);
    if (!job) return null;   // not a mix of ours (live.audio, a mix of the film's own): measured as it is
    r = await withTimeout(Promise.resolve(job), bud.cap(MIX_MS), 'Building the sound mix');
  } catch (e) { return 'the sound mix (audio/mix.wav) could not be built: ' + String(e?.message || e).slice(0, 200); }
  if (!r) return 'the sound mix (audio/mix.wav) could not be built';
  if (r.action === 'skipped' && r.reason === NO_SOUND) return 'no sound: the composition has no sound clips';
  if (r.action === 'failed' || r.action === 'skipped') return `the sound mix (audio/mix.wav) was not built: ${String(r.reason || r.action).slice(0, 200)}`;
  return null;   // built, fresh or kept
}
async function audioChecks(p, info, out, bud, mixWhy = null) {
  if (mixWhy) { out.push(item('audio', 'skip', mixWhy)); return; }
  if (bud.out()) { out.push(item('audio', 'skip', OUT_OF_TIME)); return; }
  const f = info.audioPath;
  if (!f || !fs.existsSync(f)) { out.push(item('audio', 'skip', info.type === 'hyperframes' ? 'no sound: the composition has no sound clips' : 'no sound file (audio/mix.wav or live.audio)')); return; }
  const name = info.audioName || path.basename(f);
  const r = await D().run(D().ffmpeg(), ['-hide_banner', '-nostats', '-i', f, '-filter_complex', 'astats,ebur128=peak=true:framelog=quiet', '-f', 'null', '-'], { timeoutMs: bud.cap(AUDIO_MS) });
  if (r.timedOut) { out.push(item('audio', 'skip', `${name}: ffmpeg timed out`)); return; }
  out.push(...audioItems(parseLoudness(r.stderr), name));
}

// ---------- 5. length
export function lengthItem(dur, durFrom, platform) {
  if (!platform) return item('length', 'skip', `no platform chosen (${r1(dur)} s)`);
  const lim = +platform.maxSec > 0 ? +platform.maxSec : LENGTH_LIMITS[platform.id];
  if (!lim) return item('length', 'pass', `${r1(dur)} s; ${platform.label || platform.id} has no length limit TakeLoop knows`);
  const unsure = durFrom === 'default' ? ' (length unknown, 60 s assumed)' : '';
  const why = typeof platform.maxNote === 'string' && platform.maxNote ? ` (${platform.maxNote})` : '';
  return item('length', dur > lim ? 'warn' : 'pass', `${r1(dur)} s${unsure}; ${platform.label || platform.id} allows ${lim} s${why}`);
}

// ---------- the check
// The pronunciation item: the last tl_voice check of the film's voice-over (.takeloop/voice-check.json). null for a film
// without a voice-over made with tl_voice. A voice-over changed after its check = warn (run the check again).
export function pronunciationItem(filmDir) {
  const meta = filmMetaDir(filmDir), rj = f => { try { return JSON.parse(fs.readFileSync(path.join(meta, f), 'utf8')); } catch { return null; } };
  const vm = rj('voice.json'); if (!vm?.takes || !Object.keys(vm.takes).length) return null;
  const take = vm.takes[vm.current] || Object.values(vm.takes).pop(), res = rj('voice-check.json');
  if (!res) return item('pronunciation', 'warn', `the voice-over (${take?.file || 'voice'}) was never checked: run tl_voice({action:"check"}) (it hears the voice back and compares it with the script)`);
  let mt = null; try { mt = Math.round(fs.statSync(path.join(filmDir, res.audio || take.file)).mtimeMs); } catch { }
  if ((res.audio && take?.file && res.audio !== take.file) || (take?.at && res.at && Date.parse(take.at) > Date.parse(res.at)) || (mt != null && res.audioMtime && Math.abs(mt - res.audioMtime) > 1000)) return item('pronunciation', 'warn', `the voice-over changed after its last check: run tl_voice({action:"check"}) again`);
  const flags = Array.isArray(res.flags) ? res.flags : [];
  if (!flags.length) return item('pronunciation', 'pass', `voice-over heard back as written: ${res.matched}/${res.words} words${res.lang ? ` (${res.lang})` : ''}`);
  const fmt = f => `${f.type} «${f.word || f.heard}»${f.heard && f.word && f.heard !== f.word ? ` (heard «${f.heard}»)` : ''} at ${(+f.t || 0).toFixed(2)} s`;
  return item('pronunciation', 'warn', `${flags.length} word${flags.length === 1 ? '' : 's'} of the voice-over may be mispronounced: ${flags.slice(0, 8).map(fmt).join('; ')}${flags.length > 8 ? ' …' : ''}. Listen at those times; fix with brand.json "pronounce" ({"word": "spelling"}) and speak again.`, { flags: flags.slice(0, 50) });
}

export function summarize(items, title, platformId) {
  const n = s => items.filter(i => i.status === s).length;
  const bad = items.filter(i => i.status === 'fail').map(i => i.id), warn = items.filter(i => i.status === 'warn').map(i => i.id);
  return `Check of "${title}"${platformId ? ` for ${platformId}` : ''}: ${n('fail')} fail, ${n('warn')} warn, ${n('pass')} pass, ${n('skip')} skip` +
    (bad.length ? ` — fix: ${bad.join(', ')}` : '') + (warn.length ? `${bad.length ? ';' : ' —'} look at: ${warn.join(', ')}` : '') + (!bad.length && !warn.length ? ' — all clear' : '');
}
async function zonesContext(info, asked) {
  let zones = null, why = null;
  try { zones = await D().readZones(); if (!Array.isArray(zones?.platforms)) { zones = null; why = 'ui/safezones/zones.json has no platforms'; } }
  catch (e) { why = e?.code === 'ENOENT' ? 'no safe-zone data (ui/safezones/zones.json)' : 'ui/safezones/zones.json is unreadable: ' + (e?.message || e); }
  if (!zones) {
    if (asked) { const known = LENGTH_LIMITS[asked] ? { id: asked } : null; return { zones: null, platform: known, why }; }
    return { zones: null, platform: null, why };
  }
  const platform = pickPlatform(zones, info.w, info.h, asked);
  if (asked && !platform) throw Object.assign(new Error(`Unknown platform "${asked}". Known: ${zones.platforms.map(x => x.id).join(', ')}`), { code: 400 });
  const aspectNote = platform && platform.aspect && !sameAspect(aspectOf(info.w, info.h), aspectOf(platform.aspect)) ? `(made for ${platform.aspect}; this film is ${info.w}x${info.h})` : '';
  return { zones, platform, aspectNote, why: platform ? null : `no platform in zones.json for ${info.w}x${info.h}; pass platform` };
}

// the check's time budget: out() once it is used up, cap(ms) a step's own limit cut to what is left
export function budget(ms = BUDGET_MS, clock = () => Date.now()) {
  const end = clock() + ms, left = () => Math.max(0, end - clock());
  return { left, out: () => left() < 1000, cap: stepMs => Math.max(1000, Math.min(stepMs, left())) };
}
async function runCheck0(p, { platform = null, format = null, onRebuilt = null } = {}) {
  if (!p || !p.path) throw Object.assign(new Error('This project has no folder to check.'), { code: 400 });
  let info = await D().info(p, format);
  // liveInfo plays the default format for an unknown id (an old browser choice); a check asked for one must say so
  if (format && info?.ok && info.format !== format) throw Object.assign(new Error(info.formats || info.format ? `Unknown format "${format}". This film has: ${(info.formats || [{ id: info.format }]).map(f => f.id).join(', ')}.` : 'This film has no formats.'), { code: 400 });
  if (!info || !info.ok) throw Object.assign(new Error('The film cannot play live, so it cannot be checked: ' + (info?.reason || 'no live page')), { code: 409 });
  const bud = budget(D().budgetMs || BUDGET_MS, D().clock);
  const type = info.type === 'hyperframes' ? 'hyperframes' : 'canvas';
  const zctx = await zonesContext(info, platform || null);
  const items = [];
  if (type === 'hyperframes') await hyperframesChecks(p, items, bud);
  await frameChecks(p, { ...info, type }, items, zctx, bud);
  if (type !== 'hyperframes') items.push(item('safe-zones', 'skip', 'canvas film: its text is drawn on a canvas, so there are no text boxes to measure (watch the overlay in the player)'));
  else if (!items.some(i => i.id === 'safe-zones')) items.push(safeZoneItem([], zctx));
  let mixWhy = null;
  if (type === 'hyperframes') {
    mixWhy = await buildMix(p, info, bud, onRebuilt);
    if (!mixWhy) { const again = await D().info(p, format).catch(() => null); if (again?.ok) info = again; }   // audioPath / revision with the new mix
  }
  await audioChecks(p, info, items, bud, mixWhy);
  items.push(lengthItem(+info.dur || 0, info.durFrom, zctx.platform));
  // brand rules (forbiddenTags, requiresPlate) of the film's brand kit: a heuristic over its files, only for a film with a brand
  try { const meta = readMeta(path.join(filmMetaDir(p.path), 'project.json'), {}); let idx = null; const assetIndex = id => { if (!idx) { try { idx = JSON.parse(fs.readFileSync(path.join(baseDir(), 'assets', 'index.json'), 'utf8')).items || {}; } catch { idx = {}; } } return idx[id] || null; };
    items.push(...brandCheckItems(p, meta, { brandsDir: path.join(baseDir(), 'brands'), metaDir: filmMetaDir(p.path), assetIndex })); const rs = renderScriptItem(p, meta); if (rs) items.push(rs); } catch (e) { items.push(item('brand', 'skip', 'brand rules not checked: ' + (e?.message || e))); }
  // the voice-over's mispronunciation check (tl_voice check): its saved result, never a new speech-to-text pass here
  try { const pr = pronunciationItem(p.path); if (pr) items.push(pr); } catch (e) { items.push(item('pronunciation', 'skip', 'voice-over check not read: ' + (e?.message || e))); }
  const pid = zctx.platform?.id || null;
  const result = { version: 1, project: p.id, title: p.title || p.name, at: D().now().toISOString(), platform: pid, ...(info.format ? { format: info.format } : {}),
    film: { type, w: info.w, h: info.h, dur: info.dur, fps: info.fps, revision: info.revision ?? null },
    ok: !items.some(i => i.status === 'fail'), items, summary: summarize(items, p.title || p.name, pid) };
  try { const dir = filmMetaDir(p.path); await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(path.join(dir, RESULT_FILE), JSON.stringify(result, null, 2)); } catch (e) { result.saveError = String(e?.message || e); }
  return result;
}

// one check at a time on this hub; asking again for a film whose check is running joins that check
// (opts.onRebuilt: called when the check rebuilt a HyperFrames mix that open players should load again)
let chain = Promise.resolve(), running = new Map(), inFlight = 0;
const doneSubs = new Set();
export const busy = () => inFlight > 0;
// fn(projectId, result) once per finished check (not once per joined call); the hub tells open Review tabs
export function onCheck(fn) { doneSubs.add(fn); return () => doneSubs.delete(fn); }
export function runCheck(p, opts = {}) {
  const key = (p?.id || '') + '|' + (opts.platform || '') + '|' + (opts.format || '');
  if (running.has(key)) return running.get(key);
  inFlight++;
  const job = chain.then(() => runCheck0(p, opts)).then(r => { for (const f of doneSubs) { try { f(p.id, r); } catch { } } return r; })
    .finally(() => { inFlight--; running.delete(key); });
  running.set(key, job);
  chain = job.catch(() => { });
  return job;
}
export async function lastCheck(p) {
  if (!p || !p.path) return null;
  try { return JSON.parse(await fsp.readFile(path.join(filmMetaDir(p.path), RESULT_FILE), 'utf8')); } catch { return null; }
}
export const settled = () => chain;   // tests
