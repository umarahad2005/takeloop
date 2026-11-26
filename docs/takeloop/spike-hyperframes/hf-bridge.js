/* hf-bridge.js -- TakeLoop <-> HyperFrames runtime bridge (spike prototype).
 * Injected at the end of <body> of a HyperFrames index.html, AFTER the
 * HyperFrames runtime (hyperframe.runtime.iife.js) was injected in <head>.
 *
 * Seek entry point used: window.__player.renderSeek(t, opts) -- the runtime's
 * transport seek (same call the HyperFrames CLI's HF_BRIDGE_SCRIPT wraps as
 * window.__hf.seek). It seeks the root GSAP timeline + all registered child
 * timelines, runs deterministic adapters (CSS/WAAPI/Lottie/anime/three),
 * syncs media (onSyncMedia) and applies clip visibility (onRenderFrameSeek).
 * window.__hfWaitForSeekCompletion() then awaits async seek handlers.
 *
 * Contract exposed to TakeLoop:
 *   window.READY            -> true once runtime, timelines, fonts, media are ready
 *   window.HF_INFO          -> { duration, width, height, fps, compositionId }
 *   window.renderOut(t)     -> sync seek (visuals; native <video> may lag a frame)
 *   window.renderOutAsync(t)-> seek + await seek handlers + video 'seeked' + paint
 */
(function () {
  'use strict';
  var W = window;
  W.READY = false;

  function player() {
    var p = W.__player;
    return p && typeof p.renderSeek === 'function' && typeof p.getDuration === 'function' ? p : null;
  }
  function rootEl() { return document.querySelector('[data-composition-id]'); }
  function num(el, a, d) { var v = el ? parseFloat(el.getAttribute(a)) : NaN; return isFinite(v) ? v : d; }

  function timelinesRegistered() {
    var tl = W.__timelines || {};
    var hosts = document.querySelectorAll('[data-composition-id]');
    for (var i = 0; i < hosts.length; i++) {
      if (hosts[i].hasAttribute('data-no-timeline')) continue;
      var id = hosts[i].getAttribute('data-composition-id');
      if (id && !tl[id]) return false;
    }
    return true;
  }

  function videos() { return Array.prototype.slice.call(document.querySelectorAll('video')); }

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
      await new Promise(function (r) { setTimeout(r, 50); });
    }
  }

  var stats = { seeks: 0, rewinds: 0, videoSeekWaits: 0, videoSeekTimeouts: 0, videoFrameTimeouts: 0 };
  // Canonical seek (determinism): GSAP state is a function of seek HISTORY, not only of t
  // (.to() tweens record start values on first render; overlapping fromTo on one property
  // differ when approached from above). So: (1) at boot every tween is primed once by seeking
  // to the end and back to 0, and (2) a backward seek first rewinds to 0 and then jumps
  // forward to t. The frame for t is then always "0 -> t forward", the same state a
  // render worker reaches when it renders frames in order. ?hfCanonical=0 turns it off.
  var CANONICAL = !/[?&]hfCanonical=0/.test(location.search);
  var lastT = 0;

  function renderOut(t) {
    var p = player();
    if (!p) throw new Error('hf-bridge: HyperFrames runtime not ready');
    t = Math.max(0, Number(t) || 0);
    // compare with the transport's own time, so a play()/pause() in between is accounted for
    var cur = p.isPlaying() ? Infinity : Math.max(lastT, 0);
    if (!p.isPlaying()) { var pt = Number(p.getTime()); if (isFinite(pt)) cur = pt; }
    if (CANONICAL && t < cur - 1e-9) { p.renderSeek(0); stats.rewinds++; }
    p.renderSeek(t);
    lastT = t;
    stats.seeks++;
    return p.getTime();
  }

  async function renderOutAsync(t) {
    var vs = videos();
    var before = vs.map(function (v) { return v.currentTime; });
    // register the "new frame presented" callback BEFORE seeking, so it cannot be missed
    var frames = vs.map(function (v) { return videoFrame(v, 1000); });
    var got = renderOut(t);
    if (typeof W.__hfWaitForSeekCompletion === 'function') await W.__hfWaitForSeekCompletion();
    // Media: runtime set currentTime synchronously; wait for decode of the new frame.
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

  async function boot() {
    var t0 = Date.now();
    for (;;) {
      var p = player();
      if (typeof W.__hfStartupError === 'string') { W.HF_ERROR = W.__hfStartupError; return; }
      if (p && W.__renderReady && p.getDuration() > 0 && timelinesRegistered()) break;
      if (Date.now() - t0 > 30000) { W.HF_ERROR = 'hf-bridge: runtime not ready after 30s'; return; }
      await new Promise(function (r) { setTimeout(r, 50); });
    }
    if (document.fonts) await document.fonts.ready;
    var pendingMedia = await waitMediaLoaded(15000);
    var root = rootEl(), p2 = player();
    var fps = (typeof p2.getCanonicalFps === 'function' && p2.getCanonicalFps()) || num(root, 'data-fps', 30);
    W.HF_INFO = {
      compositionId: root && root.getAttribute('data-composition-id'),
      duration: num(root, 'data-duration', p2.getDuration()),
      runtimeDuration: p2.getDuration(),
      width: num(root, 'data-width', 1920),
      height: num(root, 'data-height', 1080),
      fps: fps,
      pendingMedia: pendingMedia,
      bootMs: Date.now() - t0
    };
    if (CANONICAL) { p2.renderSeek(p2.getDuration()); lastT = p2.getDuration(); }   // prime every tween once
    await renderOutAsync(0);
    W.HF_INFO.canonical = CANONICAL;
    W.READY = true;
  }

  W.renderOut = renderOut;
  W.renderOutAsync = renderOutAsync;
  W.__hfBridgeStats = stats;
  boot().catch(function (e) { W.HF_ERROR = String(e && e.stack || e); });
})();
