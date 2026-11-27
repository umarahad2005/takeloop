import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// The live source with a renderOutAsync page (HyperFrames, engine-hooks/hf-bridge.js): paused or seeking, one exact draw
// in flight, 'seeked' only once the frame is on screen, the newest moment wins, no canvas copies; playing, the sync
// renderOut (the exact one runs 36-90 ms a frame over a <video> clip). Same vm approach as live.test.js.
const source = fs.readFileSync(new URL('./live.js', import.meta.url), 'utf8')
  .replace(/^import .+;\r?$/gm, '')
  .replace('export function createLiveSource', 'function createLiveSource');
const flush = () => new Promise(r => setImmediate(r));

function harness({ renderOutAsync = null } = {}) {
  let now = 0, seq = 0;
  const timeouts = new Map(), intervals = new Map(), frames = new Map(), calls = [], pending = [], syncCalls = [];
  const film = {
    READY: true, VH_CONFIG: { duration: 25, fps: 30, width: 1080, height: 1920 },
    renderOut(t) { syncCalls.push(t); },
    renderOutAsync(t) { calls.push(t); return renderOutAsync ? renderOutAsync(t, calls) : new Promise(ok => pending.push({ t, ok })); },
    document: { querySelectorAll: () => { throw new Error('no layout reads'); } },
    addEventListener() { },
  };
  const h = (tag, attrs = {}) => {
    const el = { style: {}, append() { }, replaceWith() { }, remove() { }, addEventListener() { }, ...attrs };
    if (tag === 'iframe') el.contentWindow = film;
    return el;
  };
  const sandbox = {
    h, document: {}, EventTarget, Event, Promise, performance: { now: () => now },
    setInterval: fn => { const id = ++seq; intervals.set(id, fn); return id; }, clearInterval: id => intervals.delete(id),
    setTimeout: (fn, d = 0) => { const id = ++seq; timeouts.set(id, { fn, at: now + d }); return id; }, clearTimeout: id => timeouts.delete(id),
    requestAnimationFrame: fn => { const id = ++seq; frames.set(id, fn); return id; }, cancelAnimationFrame: id => frames.delete(id),
  };
  vm.createContext(sandbox); vm.runInContext(source, sandbox);
  const statuses = [];
  const src = sandbox.createLiveSource({ url: '/live/x/index.html', audio: null, w: 1080, h: 1920, dur: 25, fps: 30 }, { onStatus: s => statuses.push(s) });
  for (const fn of [...intervals.values()]) fn();   // READY seen
  const events = []; for (const e of ['seeking', 'seeked', 'play', 'pause']) src.addEventListener(e, () => events.push([e, src.displayedTime]));
  return {
    src, calls, pending, events, statuses, syncCalls,
    frame() { const cbs = [...frames.values()]; frames.clear(); for (const fn of cbs) fn(now); },
    advance(ms) { now += ms; for (;;) { const n = [...timeouts].find(([, x]) => x.at <= now); if (!n) break; timeouts.delete(n[0]); n[1].fn(); } },
    async resolve() { const p = pending.shift(); p.ok(); await flush(); await flush(); },
  };
}

test('renderOutAsync page: exact mode, seeked after the frame is shown, newest paused moment wins', async () => {
  const H = harness();
  assert.equal(H.src.exact, true);
  assert.equal(H.src.snap(3), null); assert.equal(H.src.capture(3), null); assert.equal(H.src.snapDisplayed(), null);
  H.frame();   // ready: the first frame (t=0) is drawing
  assert.deepEqual(H.calls, [0]);
  await H.resolve();
  H.src.currentTime = 5; H.frame();
  assert.deepEqual(H.calls, [0, 5]);
  assert.equal(H.src.seeking, true, 'not seeked before the frame is on screen');
  H.src.currentTime = 7; H.frame(); H.src.currentTime = 9; H.frame();
  assert.deepEqual(H.calls, [0, 5], 'one draw in flight');
  await H.resolve();   // 5 shown, but the seek to 9 is still pending
  assert.equal(H.src.displayedTime, 5); assert.equal(H.src.seeking, true);
  H.frame(); assert.deepEqual(H.calls, [0, 5, 9], 'the newest moment, 7 dropped');
  await H.resolve();
  assert.equal(H.src.displayedTime, 9); assert.equal(H.src.seeking, false);
  assert.deepEqual(H.events.filter(e => e[0] === 'seeked'), [['seeked', 9]]);
});

test('renderOutAsync page: playing draws with the sync renderOut, never the exact one; pause and seek draw exactly once', async () => {
  const H = harness();
  H.frame(); await H.resolve();
  assert.deepEqual(H.calls, [0]); assert.deepEqual(H.syncCalls, [], 'paused: the exact draw');
  H.src.play();
  for (let i = 0; i < 10; i++) { H.advance(33); H.frame(); }
  assert.deepEqual(H.calls, [0], 'renderOutAsync is never called while playing');
  assert.equal(H.syncCalls.length, 10, 'one sync draw a frame');
  assert.ok(H.syncCalls[9] > H.syncCalls[0], 'the clock moves on');
  let tu = 0; H.src.addEventListener('timeupdate', () => tu++);
  for (let i = 0; i < 12; i++) { H.advance(33); H.frame(); }
  assert.ok(tu >= 2, 'timeupdate keeps coming while playing');
  H.src.pause();
  assert.equal(H.calls.length, 2, 'the pause draws its moment exactly, once');
  assert.equal(H.calls[1], H.src.currentTime);
  await H.resolve();
  assert.equal(H.src.displayedTime, H.src.currentTime, 'the frame on screen is the paused moment');
  for (let i = 0; i < 5; i++) { H.frame(); await flush(); }
  assert.equal(H.calls.length, 2, 'paused: nothing more is drawn');
  H.src.currentTime = 12; H.frame();
  assert.deepEqual(H.calls.slice(2), [12], 'a paused seek draws exactly, once'); await H.resolve();
  assert.equal(H.src.seeking, false);
  const n = H.syncCalls.length;
  H.src.play(); H.src.currentTime = 20; H.frame();
  assert.equal(H.calls.length, 4, 'a seek while playing is exact too'); assert.equal(H.calls[3], 20);
  H.advance(16); H.frame(); assert.equal(H.calls.length, 4, 'nothing queued while it draws'); assert.equal(H.syncCalls.length, n, 'and no sync draw over it');
  await H.resolve(); assert.equal(H.src.seeking, false);
  H.advance(16); H.frame(); assert.equal(H.syncCalls.length, n + 1, 'then playback goes on with the sync draw');
  H.src.pause(); await H.resolve();
});

test('renderOutAsync page: play started while an exact draw is on its way waits for it, never draws over it', async () => {
  const H = harness();
  H.frame();   // t=0 drawing
  H.src.play();
  for (let i = 0; i < 5; i++) { H.advance(16); H.frame(); }
  assert.deepEqual(H.calls, [0]); assert.deepEqual(H.syncCalls, []);
  await H.resolve(); H.advance(16); H.frame();
  assert.equal(H.syncCalls.length, 1); assert.ok(H.syncCalls[0] > 0.05, 'at the clock, not the dropped moments');
  H.src.pause(); if (H.pending.length) await H.resolve();
});

test('a draw that never settles stops blocking after the timeout', async () => {
  const H = harness();
  H.frame();   // t=0 drawing, never resolved
  H.src.currentTime = 3; H.frame();
  assert.deepEqual(H.calls, [0]);
  H.advance(4100); await flush(); await flush();
  H.frame();
  assert.deepEqual(H.calls, [0, 3]);
});

test('renderOutAsync page: a draw that rejects is shown as an error once, never retried in a loop', async () => {
  // capped so the old behaviour (a microtask loop redrawing the same moment) fails the assertion instead of hanging
  const H = harness({ renderOutAsync: (t, calls) => calls.length > 50 ? Promise.resolve() : Promise.reject(new Error('hf-bridge: HyperFrames runtime not ready')) });
  H.frame(); await flush(); await flush();
  assert.equal(H.calls.length, 1, 'the failed first frame is not drawn again by itself');
  H.src.currentTime = 4; H.frame(); await flush(); await flush();
  assert.equal(H.calls.length, 2, 'a new seek still draws (once)');
  assert.equal(H.src.seeking, false, 'the seek settled although its frame failed');
  assert.deepEqual(H.events.filter(e => e[0] === 'seeked'), [['seeked', 4]]);
  const errors = H.statuses.filter(s => s.state === 'error');
  assert.equal(errors.length, 2); assert.match(errors[0].error, /not ready/);
  for (let i = 0; i < 5; i++) { H.frame(); await flush(); }
  assert.equal(H.calls.length, 2, 'paused: nothing more is drawn');
});

test('a film opened without sound gets its sound element when a reload brings one (a HyperFrames mix built meanwhile)', () => {
  const H = harness();
  assert.equal(H.src.muted, false, 'no sound yet is not "muted"');
  H.src.volume = 0.4; H.src.muted = true;
  assert.equal(H.src.volume, 0.4, 'kept while there is no sound'); assert.equal(H.src.muted, true);
  H.src.reload({ audio: '/media?p=mix.wav' });
  assert.equal(H.src.volume, 0.4, 'the new sound starts at the volume the user chose'); assert.equal(H.src.muted, true, 'and stays muted');
  H.src.muted = false; H.src.volume = 0.7; assert.equal(H.src.muted, false); assert.equal(H.src.volume, 0.7);
});
