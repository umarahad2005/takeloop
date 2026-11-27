// engine-hooks/hf-bridge.js in a vm with a fake DOM and a fake HyperFrames runtime that behaves like 0.9.72 where the
// bridge depends on it: window.__player has no fps getter, and renderSeek(t) snaps t to the root's data-fps grid unless
// it is called with { exact: true }. No browser is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const BRIDGE = fs.readFileSync(new URL('../engine-hooks/hf-bridge.js', import.meta.url), 'utf8');

// the runtime's own data-fps rule (integer or integer fraction, 1-240, else 30)
const runtimeFps = v => {
  const s = String(v ?? '').trim(); let n = NaN, d = 1;
  if (s.includes('/')) { const p = s.split('/'); if (p.length === 2) { n = Number(p[0]); d = Number(p[1]); } } else if (/^-?\d+$/.test(s)) n = Number(s);
  return Number.isInteger(n) && Number.isInteger(d) && n > 0 && d > 0 && n / d >= 1 && n / d <= 240 ? n / d : 30;
};

// hosts: [{ id, attrs, noTimeline }] (the first is the root); timelines: ids registered in window.__timelines
function page({ search = '', hosts, timelines, runtime = true, error = null, fastClock = false } = {}) {
  const els = hosts.map(h => ({ id: h.id, attrs: { 'data-composition-id': h.id, ...(h.attrs || {}) }, noTimeline: !!h.noTimeline,
    getAttribute(a) { return a in this.attrs ? String(this.attrs[a]) : null; }, hasAttribute(a) { return a === 'data-no-timeline' ? this.noTimeline : a in this.attrs; } }));
  const fps = runtimeFps(els[0].attrs['data-fps']);
  let time = 0; const seeks = [];
  const player = {
    renderSeek(t, opts) { seeks.push([t, opts || null]); time = opts && opts.exact ? t : Math.round(t * fps) / fps; },
    getDuration: () => +els[0].attrs['data-duration'] || 8, getTime: () => time, isPlaying: () => false,
  };
  let timers = [];
  const W = {
    location: { search }, Promise, Date: fastClock ? { now: (() => { let n = 0; return () => (n += 1000); })() } : Date, Math, Number, String, Array, isFinite, parseFloat, Error,
    document: {
      querySelector: sel => sel === '[data-composition-id]' ? els[0] : null,
      querySelectorAll: sel => sel === '[data-composition-id]' ? els : [],
      fonts: { status: 'loaded', ready: Promise.resolve() },
    },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() { },
    requestAnimationFrame: fn => { timers.push({ fn, ms: 0 }); return 1; },
    __timelines: Object.fromEntries(timelines.map(id => [id, {}])),
  };
  if (runtime) { W.__player = player; W.__renderReady = true; }
  if (error) { W.HF_ERROR = error; W.__vhError = error; }
  W.window = W;
  vm.createContext(W); vm.runInContext(BRIDGE, W);
  // run the bridge's timers (polling sleeps, paints) as if `ms` passed each time, until READY or an error
  const settle = async (rounds = 2000) => {
    for (let i = 0; i < rounds && !W.READY && !W.HF_ERROR; i++) {
      await new Promise(r => setImmediate(r));
      const due = timers; timers = []; for (const t of due) t.fn();
    }
    for (let i = 0; i < 20; i++) { await new Promise(r => setImmediate(r)); const due = timers; timers = []; for (const t of due) t.fn(); }
  };
  return { W, player, seeks, settle };
}

test('a 24 fps film rendered at 30 (?hfFps=30): every renderOut(f/30) lands exactly on f/30, no duplicate frames', async () => {
  const P = page({ search: '?hfFps=30', hosts: [{ id: 'main', attrs: { 'data-fps': '24', 'data-duration': '8' } }], timelines: ['main'] });
  await P.settle();
  assert.equal(P.W.READY, true, P.W.HF_ERROR);
  assert.equal(P.W.HF_INFO.fps, 24, 'the composition fps from data-fps, not a runtime getter');
  const times = [];
  for (let f = 0; f < 60; f++) { P.W.renderOut(f / 30); times.push(P.player.getTime()); }
  for (let f = 0; f < 60; f++) assert.equal(times[f], f / 30, 'frame ' + f);
  assert.equal(new Set(times).size, 60, 'no repeated frame');
});

test('without ?hfFps= the runtime keeps its own grid (no exact seek)', async () => {
  const P = page({ hosts: [{ id: 'main', attrs: { 'data-fps': '30', 'data-duration': '4' } }], timelines: ['main'] });
  await P.settle();
  assert.equal(P.W.READY, true, P.W.HF_ERROR);
  P.seeks.length = 0; P.W.renderOut(1 / 30);
  assert.deepEqual(P.seeks.at(-1), [1 / 30, null]);
});

test('HF_INFO.fps reads data-fps like the runtime: 30000/1001 is 29.97, a decimal is 30', async () => {
  for (const [v, want] of [['30000/1001', 30000 / 1001], ['29.97', 30], ['60', 60], [undefined, 30]]) {
    const P = page({ hosts: [{ id: 'main', attrs: { ...(v ? { 'data-fps': v } : {}), 'data-duration': '2' } }], timelines: ['main'] });
    await P.settle();
    assert.equal(P.W.HF_INFO.fps, want, String(v)); assert.equal(P.W.VH_CONFIG.fps, want);
  }
});

test('a root that only mounts sub-compositions (no timeline of its own) reaches READY', async () => {
  const P = page({ hosts: [{ id: 'root', attrs: { 'data-duration': '8' } }, { id: 'scenes', attrs: { 'data-composition-src': 'compositions/scenes.html' } }], timelines: ['scenes'] });
  await P.settle();
  assert.equal(P.W.HF_ERROR, undefined); assert.equal(P.W.READY, true);
});

test('a sub-composition that never registers its timeline still fails (only the root is excused)', async () => {
  const P = page({ hosts: [{ id: 'root', attrs: { 'data-duration': '8' } }, { id: 'scenes' }], timelines: [], fastClock: true });
  await P.settle();
  assert.equal(P.W.READY, false); assert.match(P.W.HF_ERROR, /never registered its timeline/);
});

test('the runtime stub\'s own error (runtime missing) is kept, never replaced by the 30 s timeout message', async () => {
  const msg = 'HyperFrames runtime not found: run npx hyperframes --version once';
  const P = page({ hosts: [{ id: 'main', attrs: { 'data-duration': '2' } }], timelines: [], runtime: false, error: msg, fastClock: true });
  await P.settle();
  assert.equal(P.W.HF_ERROR, msg); assert.equal(P.W.__vhError, msg); assert.equal(P.W.READY, false);
});

test('a page that already has its own window.renderOut (a canvas film): the bridge leaves it alone and says why', () => {
  const own = () => 'canvas';
  const W = { location: { search: '' }, document: { querySelector: () => null, querySelectorAll: () => [] }, setTimeout() { }, renderOut: own, READY: true };
  W.window = W; vm.createContext(W); vm.runInContext(BRIDGE, W);
  assert.equal(W.renderOut, own); assert.equal(W.renderOutAsync, undefined); assert.equal(W.READY, true);
  assert.match(W.__vhError, /canvas film/); assert.equal(W.HF_ERROR, W.__vhError);
});
