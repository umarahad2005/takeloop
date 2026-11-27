/* hf-bridge.js: TakeLoop <-> HyperFrames runtime bridge.
 * The hub injects it at the end of <body> of a root HyperFrames page (server/hyperframes.js injectHyperframes), after
 * the HyperFrames runtime (hyperframe.runtime.iife.js, served from the user's own install) was injected in <head>.
 * Proven in docs/takeloop/spike-hyperframes/REPORT.md.
 *
 * Seek entry point: window.__player.renderSeek(t, opts), the runtime's transport seek (the same call the HyperFrames
 * CLI's own bridge wraps as window.__hf.seek, which a plain page does not have). It seeks the root GSAP timeline and
 * every child timeline, runs the deterministic adapters (CSS/WAAPI/Lottie/anime/three), syncs <video>/<audio>
 * currentTime and applies clip visibility. window.__hfWaitForSeekCompletion() then awaits async seek handlers.
 *
 * MINIFIED-NAME CAVEAT: inside the runtime these functions have minified names (DC, Vc, p3 ... in 0.9.72) that change
 * between builds. This file depends ONLY on the public globals named in hyperframe.manifest.json contract.globals
 * (__player, __renderReady, __timelines) plus __hfWaitForSeekCompletion and __hfStartupError, which 0.9.52 and 0.9.72
 * both expose. Never reach into anything else.
 *
 * Contract given to TakeLoop (docs/PROJECT-CONTRACT.md):
 *   window.READY              true once the runtime, every timeline, fonts and media are ready
 *   window.HF_INFO            { compositionId, duration, width, height, fps, runtimeDuration, canonical, ... }
 *   window.VH_CONFIG          { duration, fps, width, height } (the review player reads it for length, fps and size)
 *   window.renderOut(t)       synchronous seek, best effort (scrubbing/playback: a <video> may lag a frame)
 *   window.renderOutAsync(t)  exact: seek, await seek handlers, the video 'seeked' and its new frame, fonts, a paint.
 *                             Render scripts and note pictures must use this one.
 *   window.HF_ERROR / window.__vhError   set when the runtime never got ready (the player shows it)
 * Query ?hfCanonical=0 turns the canonical seek off (diagnostics only).
 * Query ?hfFps=N (a render at another rate than the composition's data-fps, e.g. FPS=60 or PREVIEW's 30): the runtime
 * snaps every seek to 1/data-fps s, so each t is snapped to the 1/N grid here and passed with { exact: true }. Any
 * ?hfFps= turns exact seeks on (the runtime has no fps getter to compare with).
 */
(function () {
  'use strict';
  var W = window;
  if (W.__tlHfBridge) return;   // injected twice (a page that includes it itself): keep the first
  W.__tlHfBridge = true;
  // a canvas film with its own hook, typed as HyperFrames by mistake: never replace its renderOut, say why instead
  if (typeof W.renderOut === 'function') {
    W.HF_ERROR = W.__vhError = 'This page defines its own window.renderOut: it is a canvas film, not a HyperFrames composition. TakeLoop should not have added the HyperFrames runtime: rescan the film (Projects) and open it again.';
    return;
  }
  W.READY = false;

  function player() {
    var p = W.__player;
    return p && typeof p.renderSeek === 'function' && typeof p.getDuration === 'function' ? p : null;
  }
  // the root composition: the first [data-composition-id] (sub-compositions are mounted inside it)
  function rootEl() { return document.querySelector('[data-composition-id]'); }
  function num(el, a, d) { var v = el ? parseFloat(el.getAttribute(a)) : NaN; return isFinite(v) && v > 0 ? v : d; }
  // the composition's fps as the runtime reads data-fps: an integer ("24") or a fraction ("30000/1001"); anything else
  // (decimals such as "29.97", junk, unset) is 30. window.__player has no fps getter, so this is the only source.
  // Same rule as server/hyperframes.js parseFps.
  function compFps(el) {
    var v = el ? String(el.getAttribute('data-fps') || '').trim() : '', n = NaN, d = 1;
    if (v.indexOf('/') >= 0) { var parts = v.split('/'); if (parts.length === 2) { n = Number(parts[0]); d = Number(parts[1]); } }
    else if (/^-?\d+$/.test(v)) n = Number(v);
    if (!(Number.isInteger(n) && Number.isInteger(d) && n > 0 && d > 0)) return 30;
    var f = n / d; return f >= 1 && f <= 240 ? f : 30;
  }

  // every composition host has registered its timeline. The root (the first host) is not required: a root that only
  // mounts sub-compositions registers none, and the runtime builds a fallback root timeline from its children
  // (diagnostic root_timeline_missing_fallback); __renderReady and getDuration() > 0 already say the runtime is ready.
  function timelinesRegistered() {
    var tl = W.__timelines || {};
    var hosts = document.querySelectorAll('[data-composition-id]'), root = rootEl();
    for (var i = 0; i < hosts.length; i++) {
      if (hosts[i] === root || hosts[i].hasAttribute('data-no-timeline')) continue;
      var id = hosts[i].getAttribute('data-composition-id');
      if (id && !tl[id]) return false;
    }
    return true;
  }

  function videos() { return Array.prototype.slice.call(document.querySelectorAll('video')); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function waitEvent(el, name, ms) {
    return new Promise(function (res) {
      var done = false, to;
      function fin(ok) { if (done) return; done = true; clearTimeout(to); el.removeEventListener(name, on); res(ok); }
      function on() { fin(true); }
      el.addEventListener(name, on);
      to = setTimeout(function () { fin(false); }, ms);
    });
  }
  function nextPaint() {
    return new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(function () { r(); }); }); });
  }
  function videoFrame(v, ms) {
    if (typeof v.requestVideoFrameCallback !== 'function') return Promise.resolve(false);
    return new Promise(function (res) {
      var done = false;
      v.requestVideoFrameCallback(function () { if (!done) { done = true; res(true); } });
      setTimeout(function () { if (!done) { done = true; res(false); } }, ms);
    });
  }
  async function waitMediaLoaded(ms) {
    var t0 = Date.now();
    for (;;) {
      var pending = videos().filter(function (v) { return (v.currentSrc || v.getAttribute('src')) && v.readyState < 2 && !v.error; });
      if (!pending.length || Date.now() - t0 > ms) return pending.length;
      await sleep(50);
    }
  }

  var stats = { seeks: 0, rewinds: 0, videoSeekWaits: 0, videoSeekTimeouts: 0, videoFrameTimeouts: 0 };
  // Canonical seek (determinism). GSAP state depends on seek HISTORY, not only on t: .to() tweens record their start
  // values on first render, and overlapping fromTo tweens on one property differ when t is reached from above. So
  // (1) at boot every tween is primed once by seeking to the end and back to 0, and (2) a backward seek first rewinds
  // to 0 and then jumps forward to t. The frame for t is then always "0 -> t forward", the same state a render worker
  // reaches when it renders its frames in order, so ONLY= re-renders are byte-identical.
  var CANONICAL = !/[?&]hfCanonical=0/.test(location.search);
  var FPS_M = /[?&]hfFps=(\d+(?:\.\d+)?)/.exec(location.search);
  var RENDER_FPS = FPS_M ? Number(FPS_M[1]) : 0;
  var lastT = 0;
  // the seek options: exact on the render's own grid whenever the page was opened with ?hfFps= (render.js adds it only
  // when its fps differs from the composition's), else none (the runtime snaps to the composition's data-fps grid).
  // Never compare with a runtime fps getter: window.__player has none (0.9.72), a fallback would be a guess.
  function seekAt(p, t) {
    if (RENDER_FPS > 0) { p.renderSeek(Math.round(t * RENDER_FPS) / RENDER_FPS, { exact: true }); return; }
    p.renderSeek(t);
  }

  function renderOut(t) {
    var p = player();
    if (!p) throw new Error('hf-bridge: HyperFrames runtime not ready');
    t = Math.max(0, Number(t) || 0);
    // compare with the transport's own time, so a play()/pause() in between is accounted for
    var playing = typeof p.isPlaying === 'function' && p.isPlaying();
    var cur = playing ? Infinity : lastT;
    if (!playing && typeof p.getTime === 'function') { var pt = Number(p.getTime()); if (isFinite(pt)) cur = pt; }
    if (CANONICAL && t < cur - 1e-9) { p.renderSeek(0); stats.rewinds++; }
    seekAt(p, t);
    lastT = t;
    stats.seeks++;
    return typeof p.getTime === 'function' ? p.getTime() : t;
  }

  async function renderOutAsync(t) {
    var vs = videos();
    var before = vs.map(function (v) { return v.currentTime; });
    // register the "new frame presented" callback BEFORE seeking, so it cannot be missed
    var frames = vs.map(function (v) { return videoFrame(v, 1000); });
    var got = renderOut(t);
    if (typeof W.__hfWaitForSeekCompletion === 'function') await W.__hfWaitForSeekCompletion();
    // media: the runtime set currentTime synchronously; wait for the decode of the new frame
    var waits = [];
    vs.forEach(function (v, i) {
      if (v.seeking || Math.abs(v.currentTime - before[i]) > 1e-6) {
        stats.videoSeekWaits++;
        waits.push((v.seeking ? waitEvent(v, 'seeked', 3000) : Promise.resolve(true)).then(function (ok) {
          if (!ok) stats.videoSeekTimeouts++;
          return frames[i];
        }).then(function (ok) { if (!ok) stats.videoFrameTimeouts++; }));
      }
    });
    if (waits.length) await Promise.all(waits);
    if (document.fonts && document.fonts.status !== 'loaded') await document.fonts.ready;
    await nextPaint();
    return got;
  }

  // keeps an error already set (the runtime route's stub says RUNTIME_MISSING, which is clearer than a timeout)
  function fail(msg) { if (W.HF_ERROR) { W.__vhError = W.HF_ERROR; return; } W.HF_ERROR = msg; W.__vhError = msg; }

  async function boot() {
    var t0 = Date.now();
    for (;;) {
      if (W.HF_ERROR) { W.__vhError = W.HF_ERROR; return; }   // the runtime stub already said why
      var p = player();
      if (typeof W.__hfStartupError === 'string' && W.__hfStartupError) { fail('HyperFrames: ' + W.__hfStartupError); return; }
      if (p && W.__renderReady && p.getDuration() > 0 && timelinesRegistered()) break;
      if (Date.now() - t0 > 30000) {
        fail(!W.__player ? 'HyperFrames runtime did not load (no window.__player after 30 s).'
          : !timelinesRegistered() ? 'HyperFrames: a composition never registered its timeline in window.__timelines (30 s).'
          : 'HyperFrames runtime not ready after 30 s.');
        return;
      }
      await sleep(50);
    }
    if (document.fonts) await document.fonts.ready;
    var pendingMedia = await waitMediaLoaded(15000);
    var root = rootEl(), p2 = player();
    var fps = compFps(root);
    var info = {
      compositionId: root && root.getAttribute('data-composition-id'),
      duration: num(root, 'data-duration', p2.getDuration()),
      runtimeDuration: p2.getDuration(),
      width: num(root, 'data-width', 1920),
      height: num(root, 'data-height', 1080),
      fps: fps,
      pendingMedia: pendingMedia,
      bootMs: Date.now() - t0,
      canonical: CANONICAL
    };
    W.HF_INFO = info;
    if (CANONICAL) { p2.renderSeek(p2.getDuration()); lastT = p2.getDuration(); }   // prime every tween once
    await renderOutAsync(0);
    W.VH_CONFIG = { duration: info.duration, fps: info.fps, width: info.width, height: info.height };
    W.READY = true;
  }

  W.renderOut = renderOut;
  W.renderOutAsync = renderOutAsync;
  W.__hfBridgeStats = stats;
  boot().catch(function (e) { fail(String(e && e.stack || e)); });
})();
