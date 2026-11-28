import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// HyperFrames note pictures (hfshot.js + notes.js) with a fake browser: no Chrome is started.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-hfshot-'));
process.env.TAKELOOP_DATA_DIR ||= path.join(root, 'data');
test.after(() => { try { fs.rmSync(root, { recursive: true }); } catch { } });

function fakes({ guards = [], revision = () => 'r1', failSeekAt = null, pageDur = 25, info = {} } = {}) {
  const log = [];
  let launches = 0, inFlight = 0, maxInFlight = 0;
  const browser = () => ({
    isConnected: () => true,
    async newPage() {
      return {
        async setViewport(v) { log.push(['viewport', v.width, v.height]); },
        async goto(u) { log.push(['goto', u]); },
        async waitForFunction() { return { jsonValue: async () => true }; },
        async evaluate(fn, t) {
          if (t === undefined) return String(fn).includes('HF_INFO') ? pageDur : true;
          inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise(r => setTimeout(r, 5)); inFlight--;
          if (failSeekAt != null && t === failSeekAt) throw new Error('seek failed');
          log.push(['seek', t]);
        },
        async screenshot(o) { log.push(['shot', o.type]); return Buffer.from('JPEG' + log.filter(x => x[0] === 'shot').length); },
      };
    },
    async close() { log.push(['close']); },
  });
  return {
    log, get launches() { return launches; }, get maxInFlight() { return maxInFlight; },
    deps: {
      async launch() { launches++; return browser(); },
      async info(p) { return { ok: true, type: 'hyperframes', url: `/live/${p.id}/index.html`, w: 1080, h: 1920, dur: 25, revision: revision(), ...info }; },
      async guard() { return guards.length ? guards.shift() : { running: false }; },
      sleep: async () => { },
      now: () => 1,
    },
  };
}
const film = (id) => ({ id, path: path.join(root, id), name: id, title: id, filmType: 'hyperframes', outputs: [], render: {} });

test('guardSaysWait: only a render slowed for RAM, or RAM under the pause level', async () => {
  const { guardSaysWait } = await import('./hfshot.js');
  assert.equal(guardSaysWait(null), false);
  assert.equal(guardSaysWait({ running: true, renders: [] }), false);
  assert.equal(guardSaysWait({ running: true, renders: [{ slow: null }], ramAvailMB: 4000, pauseMB: 700 }), false);
  assert.equal(guardSaysWait({ running: true, renders: [{ slow: 'RAM' }] }), true);
  assert.equal(guardSaysWait({ running: true, renders: [{ slow: null }], ramAvailMB: 500, pauseMB: 700 }), true);
});

test('shots run one at a time, reuse the page, reload it when the code changed, at the film size', async () => {
  const hs = await import('./hfshot.js');
  let rev = 'r1'; const f = fakes({ revision: () => rev });
  hs.configureHfShot(f.deps); await hs.closeBrowser();
  hs.setHubPort(7797);
  const p = film('aaaaaaaaaaaa');
  const [a, b] = await Promise.all([hs.shoot(p, [{ t: 5 }, { t: 13 }]), hs.shoot(p, [{ t: 2, file: path.join(root, 'x', 'f.jpg') }])]);
  assert.equal(a.length, 2); assert.ok(Buffer.isBuffer(a[0]) && Buffer.isBuffer(b[0]));
  assert.ok(fs.existsSync(path.join(root, 'x', 'f.jpg')));
  assert.equal(f.maxInFlight, 1, 'one seek at a time');
  assert.deepEqual(f.log.filter(x => x[0] === 'seek').map(x => x[1]), [5, 13, 2]);
  assert.equal(f.log.filter(x => x[0] === 'goto').length, 1, 'same film, same code: the page is reused');
  assert.match(f.log.find(x => x[0] === 'goto')[1], /^http:\/\/127\.0\.0\.1:7797\/live\/aaaaaaaaaaaa\/index\.html\?vhshot=/);
  assert.deepEqual(f.log.find(x => x[0] === 'viewport'), ['viewport', 1080, 1920]);
  rev = 'r2'; await hs.shoot(p, [{ t: 1 }]);
  assert.equal(f.log.filter(x => x[0] === 'goto').length, 2, 'code changed: reloaded');
  assert.equal(f.launches, 1, 'one browser');
  await hs.closeBrowser(); assert.equal(f.log.at(-1)[0], 'close');
  hs.configureHfShot(null);
});

test('a failed seek gives null for that shot only; render protection makes shots wait, then closes the browser', async () => {
  const hs = await import('./hfshot.js');
  const f = fakes({ failSeekAt: 4, guards: [{ running: true, renders: [{ slow: 'RAM' }] }, { running: true, renders: [{ slow: null }], ramAvailMB: 8000, pauseMB: 700 }] });
  hs.configureHfShot(f.deps); await hs.closeBrowser();
  const before = hs.stats.guardWaits;
  const r = await hs.shoot(film('bbbbbbbbbbbb'), [{ t: 3 }, { t: 4 }, { t: 6 }]);
  assert.ok(r[0] && !r[1] && r[2]);
  assert.equal(hs.stats.guardWaits - before, 1);
  assert.equal(f.log.at(-1)[0], 'close', 'a render is running: the browser is closed right after the batch');
  hs.configureHfShot(null);
});

test('with a deadline (tl_check), 3 failed shots in a row stop the run instead of restarting Chrome for every shot', async () => {
  const hs = await import('./hfshot.js');
  const f = fakes({ failSeekAt: 4 });
  hs.configureHfShot(f.deps); await hs.closeBrowser();
  const r = await hs.shoot(film('cccccccccccc'), [{ t: 4 }, { t: 4 }, { t: 4 }, { t: 4 }, { t: 4 }, { t: 4 }], { deadline: Date.now() + 60e3 });
  assert.equal(r.length, 6); assert.ok(r.every(x => x === null));
  assert.equal(f.launches, 3, 'first page plus two restarts, then it gives up');
  await hs.closeBrowser(); hs.configureHfShot(null);
});

test('a HyperFrames live note: the hub shoots frame, end and start (browser pictures ignored); other live notes unchanged', async () => {
  const hs = await import('./hfshot.js'), notes = await import('./notes.js');
  const f = fakes(); hs.configureHfShot(f.deps); await hs.closeBrowser();
  const p = film('cccccccccccc');
  const black = 'data:image/jpeg;base64,' + Buffer.from('black').toString('base64');
  const n = await notes.add(p, { file: '~live', t: 1.5, t2: 3.5, at: 2.5, fps: 30, text: 'x', images: { frame: black } });
  assert.equal(n.pending, true); assert.equal(n.frame, 75); assert.deepEqual(n.images, {});
  await notes.settled();
  const saved = notes.list(p).find(x => x.id === n.id);
  assert.ok(!saved.pending);
  for (const k of ['frame', 'end', 'start']) assert.ok(saved.images[k] && fs.existsSync(saved.images[k]), k);
  assert.match(fs.readFileSync(saved.images.frame, 'utf8'), /^JPEG/, 'shot by the hub, not the browser copy');
  assert.deepEqual(f.log.filter(x => x[0] === 'seek').map(x => x[1]), [2.5, 3.5, 1.5]);
  // range edit: new start/end shot again
  const r = await notes.refreshRange(p, notes.update(p, saved.id, { t: 0.5, t2: 1.0 }));
  assert.ok(r.images.end && fs.existsSync(r.images.end));
  assert.deepEqual(f.log.filter(x => x[0] === 'seek').slice(3).map(x => x[1]), [1.0, 0.5]);
  // a canvas film's live note keeps the browser's picture and starts no browser
  const launches = f.launches;
  const q = { ...film('dddddddddddd'), filmType: null };
  const m = await notes.add(q, { file: '~live', t: 1, fps: 30, images: { frame: black } });
  assert.ok(m.images.frame && fs.readFileSync(m.images.frame, 'utf8') === 'black');
  await notes.settled(); assert.equal(f.launches, launches);
  await hs.closeBrowser(); hs.configureHfShot(null);
});

test('a shot is clamped to the length the page reports, not to the 60 s default of a root without data-duration', async () => {
  const hs = await import('./hfshot.js');
  const f = fakes({ pageDur: 90, info: { dur: 60, durFrom: 'default' } });
  hs.configureHfShot(f.deps); await hs.closeBrowser();
  await hs.shoot(film('dddddddddddd'), [{ t: 75 }, { t: 120 }]);
  assert.deepEqual(f.log.filter(x => x[0] === 'seek').map(x => x[1]), [75, 90]);
  const g = fakes({ pageDur: 0, info: { dur: 60, durFrom: 'default' } });
  hs.configureHfShot(g.deps); await hs.closeBrowser();
  await hs.shoot(film('eeeeeeeeeeee'), [{ t: 75 }]);
  assert.deepEqual(g.log.filter(x => x[0] === 'seek').map(x => x[1]), [75], 'no page length and a default: no clamp');
  await hs.closeBrowser(); hs.configureHfShot(null);
});

test('the note-picture browser starts with the flags of the render (same color profile, hinting and raster)', async () => {
  const { hfBrowserArgs, HF_BROWSER_ARGS } = await import('./hyperframes.js');
  const src = fs.readFileSync(new URL('./hfshot.js', import.meta.url), 'utf8');
  assert.match(src, /args: hfBrowserArgs\(\)/);
  for (const a of ['--force-color-profile=srgb', '--font-render-hinting=none', '--force-device-scale-factor=1']) assert.ok(HF_BROWSER_ARGS.includes(a), a);
  assert.ok(hfBrowserArgs({}).includes('--disable-gpu')); assert.ok(!hfBrowserArgs({ TAKELOOP_HF_GPU: '1' }).includes('--disable-gpu'));
  // the render template keeps the same list written out (it is a file users copy and adapt)
  const render = fs.readFileSync(new URL('../templates/hyperframes-film/render.js', import.meta.url), 'utf8');
  const listed = /args: \[([^\]]*)\]/.exec(render.slice(render.indexOf('const launch = ')))[1];
  for (const a of HF_BROWSER_ARGS) assert.ok(listed.includes("'" + a + "'"), 'render.js launches with ' + a);
  assert.ok(render.includes("process.env.TAKELOOP_HF_GPU === '1' ? [] : ['--disable-gpu']"));
});
