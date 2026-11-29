// Note dictation on the review page: hold D (or the mic button, or Space inside a note box) and talk. The words show in
// the note box while you speak (a rough pass over the recording so far, POST /api/dictate?partial=1, every moment);
// release → one accurate pass on this PC (POST /api/dictate, server/dictate.js) replaces them. A short tap starts toggle mode (tap again
// to stop) for anyone who cannot hold a key. Esc cancels. Without a local engine, Chrome / Edge can use their own
// speech recognition when Settings allows it. Pure logic: ui/review/dictate-core.js.
import { h, toast, confirmBox } from '../app.js';
import { icon } from '../icons.js';
import { HOLD_MS, MAX_SEC, KEY, PARTIAL_MS, pressKind, pickMime, chooseEngine, noEngineText, speechLang, levelOf, clock, errorText, appendText, mergeLive } from './dictate-core.js';

// ctx: begin() → the draft to write into (pauses, pins the note to the frame), insert(draft, text), host() → where the
// recording strip goes (the video area), setText(draft, fullText, final) → shows the note text as it is heard (optional)
export function createDictation(ctx) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const env = { speech: !!SR, electron: /Electron\//.test(navigator.userAgent) };
  let status = null, statusAt = 0, statusP = null;
  let state = 'idle', mode = 'hold', pressAt = 0, pressing = false, stopWhenReady = false, cancelled = false, session = 0;
  let draft = null, stream = null, rec = null, chunks = [], sr = null, srText = '', srInterim = '', audio = null, raf = 0, t0 = 0, tick = 0;
  let base = '', liveText = '', liveShown = false, partialTimer = 0, partialBusy = false, partialSize = 0, liveSegs = [];
  // the words heard so far, written into the note box after what it already held
  const showLive = text => { liveText = String(text || '').trim(); if (!draft || !ctx.setText) return; ctx.setText(draft, appendText(base, liveText), false); liveShown = true; };
  const restoreBase = d => { if (liveShown && d && ctx.setText) ctx.setText(d, base, false); liveShown = false; };
  const buttons = new Set();

  // ---------- the strip over the video: level meter, time, what to do next
  const fill = h('span', { class: 'dc-fill' }), meter = h('span', { class: 'dc-meter', 'aria-hidden': 'true' }, fill);
  const dot = h('span', { class: 'dc-dot' }), label = h('b', {}), time = h('span', { class: 'dc-time mono' }), tip = h('span', { class: 'dc-tip' });
  const xBtn = h('button', { class: 'ghost sm', title: 'Cancel (Esc)', onclick: () => cancel() }, icon('x'));
  const strip = h('div', { class: 'dc-strip', hidden: true, role: 'status', 'aria-live': 'polite' }, dot, label, meter, time, tip, xBtn);

  function getStatus(force = false) {
    if (!force && status && Date.now() - statusAt < 30e3) return Promise.resolve(status);
    if (statusP) return statusP;
    statusP = fetch('/api/dictate/status').then(r => r.json()).then(s => { status = s; statusAt = Date.now(); statusP = null; draw(); return s; }).catch(() => { statusP = null; return status; });
    return statusP;
  }
  getStatus();   // ready before the first press

  function draw() {
    const eng = chooseEngine(status, env);
    for (const b of buttons) {
      b.classList.toggle('rec', state === 'recording' || state === 'starting');
      b.classList.toggle('busy', state === 'transcribing');
      b.classList.toggle('off', eng === 'none' || eng === 'off');
      b.setAttribute('aria-pressed', String(state === 'recording'));
      b.title = state === 'recording' ? (mode === 'toggle' ? 'Stop and transcribe (click, or press D)' : 'Release to transcribe')
        : state === 'transcribing' ? 'Transcribing…'
        : eng === 'off' ? 'Dictation is off (Settings → Dictation)'
        : eng === 'none' ? 'Dictation needs a speech-to-text engine: click for how to enable it'
        : `Dictate: hold to talk, release to transcribe · click once to start, again to stop · or hold ${KEY.toUpperCase()}` + (eng === 'browser' ? ' (browser speech recognition: audio goes to the browser vendor)' : '');
    }
    const show = state !== 'idle';
    strip.hidden = !show;
    if (show && !strip.isConnected) ctx.host()?.append(strip);
    strip.classList.toggle('busy', state === 'transcribing');
    if (state === 'starting') { label.textContent = 'Starting the microphone…'; tip.textContent = ''; }
    else if (state === 'recording') {
      label.textContent = 'Listening';
      const heard = (srText + ' ' + srInterim).trim() || liveText;
      tip.textContent = heard ? '«' + heard.slice(-80) + '»'
        : mode === 'toggle' ? `${keyName} or the mic again to stop · Esc cancels` : `release ${keyName} to transcribe · Esc cancels`;
    } else if (state === 'transcribing') { label.textContent = 'Transcribing…'; tip.textContent = 'Esc cancels'; time.textContent = ''; }
    dot.replaceChildren(state === 'transcribing' ? icon('spin', { cls: 'spin' }) : '');
  }

  // ---------- pressing: hold = push-to-talk, tap = toggle
  // held: the key was already held HOLD_MS before this call (Space in a note box), so its release always stops
  let keyName = KEY.toUpperCase();
  function press({ held = false, key = KEY.toUpperCase() } = {}) {
    if (state === 'recording' && mode === 'toggle') { pressing = false; stop(); return true; }
    if (state !== 'idle') return true;
    keyName = key; pressing = true; pressAt = performance.now() - (held ? HOLD_MS : 0); mode = 'hold'; stopWhenReady = false;
    start();
    return true;
  }
  function release() {
    if (!pressing) return;
    pressing = false;
    if (pressKind(performance.now() - pressAt) === 'tap') { mode = 'toggle'; draw(); return; }
    if (state === 'starting') stopWhenReady = true; else if (state === 'recording') stop();
  }

  async function start() {
    const my = ++session, gone = () => my !== session || cancelled;   // a cancel (or a newer press) while awaiting ends this one
    cancelled = false; state = 'starting'; draw();
    const s = await getStatus(status?.engine === 'pending');
    let eng = chooseEngine(s, env);
    if (eng === 'pending') eng = chooseEngine(await getStatus(true), env);
    if (gone()) return;
    if (eng === 'off' || eng === 'none' || eng === 'pending') {
      state = 'idle'; pressing = false; draw();
      if (eng === 'off') toast('Dictation is off (Settings → Dictation).');
      else confirmBox('Dictation is not set up', h('div', {}, noEngineText(s, env).map(t => h('p', {}, t))), 'OK');
      return;
    }
    draft = ctx.begin(); base = draft?.text || ''; liveText = ''; liveShown = false;
    if (eng === 'browser') return startBrowser();
    fetch('/api/dictate/warm', { method: 'POST' }).catch(() => { });   // the model loads while you talk
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
    catch (e) { finish(); toast('No microphone: ' + (e.name === 'NotAllowedError' ? 'access was refused (allow the microphone for this page)' : e.message || e.name), true); return; }
    if (gone()) { try { stream.getTracks().forEach(t => t.stop()); } catch { } stream = null; return; }
    const mimeType = pickMime(t => window.MediaRecorder?.isTypeSupported?.(t));
    try { rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined); }
    catch (e) { finish(); toast('Cannot record here: ' + e.message, true); return; }
    chunks = [];
    rec.ondataavailable = e => { if (e.data?.size) chunks.push(e.data); };
    rec.start(250);
    meterOn(stream);
    recording();
    if (status?.local?.kind === 'faster-whisper' && ctx.setText) partials(my);
  }
  // live text: the recording so far, again and again while it grows (one request at a time; the hub answers busy while a
  // note is being transcribed)
  function partials(my) {
    clearTimeout(partialTimer); partialSize = 0; liveSegs = [];
    const loop = () => { partialTimer = setTimeout(async () => {
      if (my !== session || cancelled || state !== 'recording') return;
      const size = chunks.reduce((n, c) => n + c.size, 0);
      if (!partialBusy && size > partialSize + 2000) {
        partialBusy = true; partialSize = size;
        const blob = new Blob(chunks, { type: rec?.mimeType || 'audio/webm' });
        try {
          const r = await fetch('/api/dictate?partial=1', { method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
          const b = await r.json().catch(() => ({}));
          if (my === session && !cancelled && state === 'recording' && r.ok && typeof b.text === 'string') { const m = mergeLive(liveSegs, b); liveSegs = m.segs; if (m.text) { showLive(m.text); draw(); } }
          if (b.unsupported) return;
        } catch { }
        partialBusy = false;
      }
      loop();
    }, PARTIAL_MS); };
    loop();
  }
  function startBrowser() {
    srText = ''; srInterim = '';
    sr = new SR();
    sr.lang = speechLang(status?.settings?.language, navigator.language);
    sr.continuous = true; sr.interimResults = true;
    sr.onresult = e => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) srText = (srText + ' ' + r[0].transcript).trim(); else interim += r[0].transcript; }
      srInterim = interim.trim(); showLive((srText + ' ' + srInterim).trim()); draw();
    };
    sr.onerror = e => { if (e.error !== 'aborted' && e.error !== 'no-speech') toast('Browser speech recognition: ' + e.error + (e.error === 'network' ? ' (no speech service reachable; install faster-whisper for dictation on this computer)' : ''), true); };
    sr.onend = () => {
      if (state === 'idle' || cancelled) return;
      const text = (srText + ' ' + srInterim).trim(); const d = draft, b0 = base, shown = liveShown;
      finish();
      if (text) put(d, text, b0, shown); else { if (shown && ctx.setText) ctx.setText(d, b0, false); toast('Nothing was heard.'); }
    };
    try { sr.start(); } catch (e) { finish(); toast('Browser speech recognition could not start: ' + e.message, true); return; }
    recording();
  }
  function recording() {
    state = 'recording'; t0 = performance.now(); draw();
    clearInterval(tick);
    tick = setInterval(() => { const sec = (performance.now() - t0) / 1000; time.textContent = clock(sec); if (sec >= MAX_SEC) { toast(`Dictation stops after ${MAX_SEC / 60} minutes.`); stop(); } }, 250);
    time.textContent = clock(0);
    // let go (or clicked again) before the microphone was ready, e.g. while the browser asked for permission:
    // nothing was recorded, so nothing is sent
    if (stopWhenReady) { cancel(true); toast(`The microphone is ready: hold ${KEY.toUpperCase()} (or the mic) and talk.`); }
  }
  // the level meter: one analyser, a transform per frame (no layout reads)
  function meterOn(s) {
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)(), src = ac.createMediaStreamSource(s), an = ac.createAnalyser();
      an.fftSize = 1024; src.connect(an); const buf = new Uint8Array(an.fftSize); let lv = 0;
      audio = ac;
      const loop = () => { an.getByteTimeDomainData(buf); lv = Math.max(levelOf(buf), lv * 0.85); fill.style.transform = `scaleX(${lv.toFixed(3)})`; raf = requestAnimationFrame(loop); };
      loop();
    } catch { }
  }

  function stop() {
    if (state === 'starting') { stopWhenReady = true; return; }
    if (state !== 'recording') return;
    clearInterval(tick);
    if (sr) { try { sr.stop(); } catch { } state = 'transcribing'; draw(); return; }   // onend inserts the text
    const r = rec, d = draft, my = session, gone = () => my !== session || cancelled, b0 = base;
    clearTimeout(partialTimer);
    state = 'transcribing'; draw();
    r.onstop = async () => {
      const blob = new Blob(chunks, { type: r.mimeType || 'audio/webm' });
      cleanup(false);
      if (gone()) return;
      try {
        const res = await fetch('/api/dictate', { method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
        const body = await res.json().catch(() => ({}));
        if (gone()) return;
        const shown = liveShown;
        finish();
        if (!res.ok) { toast(errorText(body, res.status), true); return; }   // the live words stay: better than nothing
        if (!(body.text || '').trim()) { if (shown && ctx.setText) ctx.setText(d, b0, false); toast('Nothing was heard.'); return; }
        put(d, body.text, b0, shown);
      } catch (e) { if (!gone()) { finish(); toast('Transcription failed: ' + e.message, true); } }
    };
    try { r.stop(); } catch { r.onstop(); }
  }
  // the final text: replaces the live words (after what the box held before), else is added like before
  function put(d, text, b0, shown) {
    if (ctx.setText && (shown || ctx.setText.length)) ctx.setText(d, appendText(b0, text), true, text); else ctx.insert(d, text);
  }
  function cancel(quiet = false) {
    if (state === 'idle') return false;
    restoreBase(draft);
    cancelled = true; pressing = false; session++;
    try { sr?.abort(); } catch { }
    try { if (rec && rec.state !== 'inactive') { rec.onstop = null; rec.stop(); } } catch { }
    finish(); if (!quiet) toast('Dictation cancelled.');
    return true;
  }
  function cleanup(all = true) {
    cancelAnimationFrame(raf); raf = 0; clearInterval(tick); clearTimeout(partialTimer); partialBusy = false;
    try { stream?.getTracks().forEach(t => t.stop()); } catch { }
    try { audio?.close(); } catch { }
    stream = null; audio = null; rec = null; chunks = all ? [] : chunks;
    fill.style.transform = 'scaleX(0)';
  }
  function finish() { cleanup(); sr = null; state = 'idle'; draft = null; srText = ''; srInterim = ''; liveText = ''; liveShown = false; base = ''; draw(); }

  // ---------- keys: D comes from the review page's key handler (so text fields, Ctrl and the fix tour keep theirs);
  // its release, Esc and the auto-repeat are caught here first, whatever has the focus
  const isKey = e => (e.key || '').toLowerCase() === KEY || e.code === 'KeyD';
  const onDownCapture = e => {
    if (pressing && isKey(e)) { e.preventDefault(); e.stopImmediatePropagation(); return; }   // a held key must not type "dddd" into the note (also after the text arrived)
    if (state === 'idle') return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); cancel(); return; }
    if (isKey(e) && e.repeat) { e.preventDefault(); e.stopImmediatePropagation(); }
  };
  const onUpCapture = e => { if (pressing && isKey(e)) { e.preventDefault(); release(); } };
  const onBlur = () => { if (pressing) release(); };   // the key's release can be lost to another window or a permission prompt
  window.addEventListener('keydown', onDownCapture, true);
  window.addEventListener('keyup', onUpCapture, true);
  window.addEventListener('blur', onBlur);

  function keyDown(e) {
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return false;
    e.preventDefault();
    return press();
  }
  // the mic button: press-and-hold or click; Enter on a focused button toggles
  function button() {
    let held = false;
    for (const old of buttons) if (!old.isConnected) buttons.delete(old);   // buttons of closed note boxes
    const b = h('button', { type: 'button', class: 'dc-mic ghost', 'aria-label': 'Dictate a note' }, icon('mic'));
    b.addEventListener('pointerdown', e => { if (e.button !== 0) return; e.preventDefault(); held = true; try { b.setPointerCapture(e.pointerId); } catch { } press(); });
    const up = () => { if (!held) return; held = false; release(); };
    b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
    b.addEventListener('click', e => { if (e.detail === 0) { if (state === 'idle') { press(); release(); mode = 'toggle'; draw(); } else if (state === 'recording') stop(); } });
    buttons.add(b); draw();
    return b;
  }
  // hold Space inside a note box: dictation (hold mode) after HOLD_MS; a shorter tap is Space as before (onTap, default:
  // type a space). Auto-repeat while held is swallowed, so no row of spaces lands in the note.
  function spaceHold(el, { onTap = null } = {}) {
    let timer = 0, down = false, started = false;
    const plain = e => e.key === ' ' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !e.isComposing;
    const typeSpace = () => { try { el.setRangeText(' ', el.selectionStart, el.selectionEnd, 'end'); el.dispatchEvent(new Event('input', { bubbles: true })); } catch { } };
    el.addEventListener('keydown', e => {
      // fast typing: the next letter goes down before Space comes up → that was a tap, so the space goes in first
      if (!plain(e) && e.key !== ' ' && down && timer) { clearTimeout(timer); timer = 0; down = false; if (!onTap || onTap() === false) typeSpace(); return; }
      if (!plain(e)) return;
      if (down || started) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      if (state !== 'idle' || e.repeat) return;
      down = true; e.preventDefault(); e.stopImmediatePropagation();
      timer = setTimeout(() => { timer = 0; if (!down) return; started = true; press({ held: true, key: 'Space' }); }, HOLD_MS);
    }, true);
    const up = () => {
      if (!down) return;
      down = false;
      if (timer) { clearTimeout(timer); timer = 0; if (!onTap || onTap() === false) typeSpace(); return; }
      if (started) { started = false; release(); }
    };
    el.addEventListener('keyup', e => { if (e.key === ' ' && down) { e.preventDefault(); e.stopImmediatePropagation(); up(); } }, true);
    el.addEventListener('blur', () => { if (timer) { clearTimeout(timer); timer = 0; down = false; } else up(); });
  }
  function destroy() {
    if (state !== 'idle') { cancelled = true; try { sr?.abort(); } catch { } try { if (rec && rec.state !== 'inactive') { rec.onstop = null; rec.stop(); } } catch { } cleanup(); }
    window.removeEventListener('keydown', onDownCapture, true); window.removeEventListener('keyup', onUpCapture, true); window.removeEventListener('blur', onBlur);
    strip.remove(); buttons.clear();
  }
  return { button, keyDown, spaceHold, cancel, destroy, refresh: () => getStatus(true), state: () => state };
}
