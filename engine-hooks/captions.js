/* captions.js: TakeLoop's caption runtime. The page draws the film's captions itself, in the live preview and in the
 * render alike (no ffmpeg burn-in), from window.__captions (server/captions.js captionsForPage):
 *   { lang, dir: 'rtl'|'ltr', lines: [{ text, start, end, words: [{ w, start, end }] }], style, fontsHref,
 *     safe: [{ shape, aspect, top, right, bottom, left }] }   (safe: fractions of the frame per frame shape)
 * TakeLoop puts the data and this file into the page (server/filmdata.js dataHtml; the canvas render script adds both
 * with evaluateOnNewDocument), before any script of the page. Nothing here reads a clock: a caption is a pure function
 * of the film time t, so a frame looks the same in the preview, in a note picture and in every render chunk.
 *
 * Automatic (the default): every window.renderOut(t) the page or the HyperFrames bridge defines is wrapped.
 *  - a canvas film (a <canvas id="c">, else the largest canvas): after the film drew second t, the caption is drawn on
 *    top of that canvas (so the render's raw canvas pixels have it);
 *  - an HTML page (HyperFrames): a DOM overlay (#tl-captions) shows the line of second t, set before renderOutAsync
 *    waits for its paint.
 * window.READY stays false until the caption font is loaded (at most 8 s; then the fallback fonts are used).
 * Manual: set window.TL_CAPTIONS_MANUAL = true and call TLCaptions.draw(ctx, t, w, h) yourself (canvas) or
 * TLCaptions.update(t) (DOM). window.TL_CAPTIONS_STYLE = { ... } overrides style keys for this page.
 * Right-to-left scripts (Urdu Nastaliq, Arabic, Hebrew): rows are filled word by word from the right edge, each word
 * shaped whole by the browser; the DOM overlay sets dir="rtl" and lets the browser break the lines.
 */
(function () {
  'use strict';
  var W = window;
  if (W.TLCaptions) return;
  var C = W.__captions && Array.isArray(W.__captions.lines) ? W.__captions : null;
  var api = { data: C, active: !!(C && C.lines.length), lineAt: lineAt, wordAt: wordAt, layout: layout, draw: draw, update: update, safeRect: safeRect, style: style };
  W.TLCaptions = api;
  if (!api.active) return;
  var RTL = C.dir === 'rtl';

  function style() {
    var s = {}, k, o = W.TL_CAPTIONS_STYLE;
    for (k in C.style) s[k] = C.style[k];
    if (o && typeof o === 'object') for (k in o) if (Object.prototype.hasOwnProperty.call(o, k)) s[k] = o[k];
    return s;
  }
  // the line shown at t (the last one that started, while it lasts)
  function lineAt(t) {
    var L = C.lines, lo = 0, hi = L.length - 1, hit = -1;
    while (lo <= hi) { var mid = (lo + hi) >> 1; if (L[mid].start <= t + 1e-6) { hit = mid; lo = mid + 1; } else hi = mid - 1; }
    return hit >= 0 && t < L[hit].end ? L[hit] : null;
  }
  function wordAt(line, t) {
    var i, ws = line.words || [], at = -1;
    for (i = 0; i < ws.length; i++) if (ws[i].start <= t + 1e-6) at = i;
    return at;
  }
  // the area captions may use in a w x h frame (the safe entry of the closest frame shape)
  function safeRect(w, h) {
    var a = w / h, best = null, list = C.safe || [];
    for (var i = 0; i < list.length; i++) if (!best || Math.abs(Math.log(list[i].aspect / a)) < Math.abs(Math.log(best.aspect / a))) best = list[i];
    var s = best || { top: 0.06, right: 0.06, bottom: 0.08, left: 0.06 };
    return { x: s.left * w, y: s.top * h, w: w * (1 - s.left - s.right), h: h * (1 - s.top - s.bottom) };
  }

  // ---------- canvas: rows of whole words, right to left for RTL
  function fontOf(S, px) { return (S.weight || 700) + ' ' + px.toFixed(1) + 'px ' + S.fontFamily; }
  // a word's own direction: its first strong letter (Latin = ltr; Arabic, Hebrew = rtl); digits and signs alone = none
  var RTL_LETTER = /[֐-ࣿיִ-﷿ﹰ-﻿]/, LTR_LETTER = /[A-Za-zÀ-ɏͰ-ϿЀ-ӿ]/;
  function dirOf(s) {
    for (var i = 0; i < s.length; i++) { var c = s.charAt(i); if (RTL_LETTER.test(c)) return 'rtl'; if (LTR_LETTER.test(c)) return 'ltr'; }
    return '';
  }
  // a Latin word's leading / trailing signs (punctuation, an Urdu full stop or comma stuck to it): split off, so that in
  // a right-to-left row they can take the row's direction as the browser's bidi does
  var EDGES = /^([^A-Za-z0-9À-ɏͰ-ϿЀ-ӿ]*)([\s\S]*?)([^A-Za-z0-9À-ɏͰ-ϿЀ-ӿ]*)$/;
  var BREAK_AFTER = '/-_.?&=#:';
  function chars(s) { return s.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S]/g) || []; }
  // a word wider than the row (a long URL): pieces that fit, cut after "/", "-", "." and the like, else between characters
  function pieces(g, s, maxW) {
    var toks = [], cur = '', cs = chars(s), i, out = [], part = '';
    for (i = 0; i < cs.length; i++) { cur += cs[i]; if (BREAK_AFTER.indexOf(cs[i]) >= 0 && i < cs.length - 1) { toks.push(cur); cur = ''; } }
    if (cur) toks.push(cur);
    for (i = 0; i < toks.length; i++) {
      if (g.measureText(part + toks[i]).width <= maxW) { part += toks[i]; continue; }
      if (part) { out.push(part); part = ''; }
      if (g.measureText(toks[i]).width <= maxW) { part = toks[i]; continue; }
      var tc = chars(toks[i]);
      for (var q = 0; q < tc.length; q++) { if (part && g.measureText(part + tc[q]).width > maxW) { out.push(part); part = ''; } part += tc[q]; }
    }
    if (part) out.push(part);
    return out;
  }
  // rows of whole words (brk: a word wider than maxW is cut into pieces that keep its index, so the highlight and the
  // choice of rows still follow it); over: a word is wider than maxW
  function wrap(g, S, ws, px, maxW, brk) {
    g.font = fontOf(S, px);
    var space = g.measureText(' ').width || px * 0.3, rows = [], row = null, over = false;
    function add(wd) {
      if (row && row.w + space + wd.width > maxW) { rows.push(row); row = null; }
      if (!row) row = { w: 0, words: [] };
      row.words.push(wd); row.w += (row.words.length > 1 ? space : 0) + wd.width;
    }
    for (var i = 0; i < ws.length; i++) {
      var s = String(ws[i].w), d = dirOf(s), ww = g.measureText(s).width;
      if (ww > maxW) {
        over = true;
        if (brk) { var ps = pieces(g, s, maxW); for (var p = 0; p < ps.length; p++) add({ i: i, w: ps[p], width: g.measureText(ps[p]).width, dir: d }); continue; }
      }
      var wd = { i: i, w: s, width: ww, dir: d }, m = RTL && d === 'ltr' ? EDGES.exec(s) : null;
      if (m && (m[1] || m[3])) {
        wd.head = m[1]; wd.core = m[2]; wd.tail = m[3];
        wd.hw = m[1] ? g.measureText(m[1]).width : 0; wd.tw = m[3] ? g.measureText(m[3]).width : 0; wd.cw = g.measureText(m[2]).width;
        wd.width = wd.hw + wd.cw + wd.tw;
      }
      add(wd);
    }
    if (row) rows.push(row);
    return { rows: rows, space: space, over: over };
  }
  // The block stays inside the safe area: the font shrinks (to half its size at most) until every row fits in height and
  // every word in width; a word still too wide is cut into pieces; a line still too long then shows the rows around the
  // word being spoken (cur), never rows outside the area.
  function layout(g, line, w, h, cur) {
    var S = style(), u = Math.min(w, h) / 1080, px0 = (S.size || 64) * u, px = px0, area = safeRect(w, h);
    var maxW = area.w * (S.maxWidth || 0.9), lhK = S.lineHeight || 1.3;
    var ws = line.words && line.words.length ? line.words : line.text.split(/\s+/).map(function (x) { return { w: x }; });
    var wr = wrap(g, S, ws, px, maxW, false);
    while ((wr.over || wr.rows.length * px * lhK + px * 0.36 > area.h) && px > px0 * 0.5 + 0.01) { px = Math.max(px0 * 0.5, px * 0.9); wr = wrap(g, S, ws, px, maxW, false); }
    if (wr.over) wr = wrap(g, S, ws, px, maxW, true);
    // the plate's side padding never takes it past the safe area
    var rows = wr.rows, space = wr.space, lh = px * lhK, padX = Math.min(px * 0.5, Math.max(px * 0.15, (area.w - maxW) / 2)), padY = px * 0.18;
    var fit = Math.max(1, Math.floor((area.h - 2 * padY) / lh));
    if (rows.length > fit) {
      var at = 0;
      for (var r = 0; r < rows.length; r++) for (var q = 0; q < rows[r].words.length; q++) if (rows[r].words[q].i === cur) at = r;
      var from = Math.max(0, Math.min(rows.length - fit, at - Math.floor(fit / 2)));
      rows = rows.slice(from, from + fit);
    }
    var blockH = rows.length * lh;
    var cx = area.x + area.w / 2, top;
    if (S.position === 'top') top = area.y + padY;
    else if (S.position === 'center') top = area.y + (area.h - blockH) / 2;
    else top = area.y + area.h - blockH - padY;
    return { S: S, px: px, u: u, rows: rows, lh: lh, padX: padX, padY: padY, top: top, cx: cx, space: space, area: area };
  }
  // A row laid out as bidi runs: the words go from the row's start edge (right for RTL, left for LTR); a run of words in
  // the other direction (a Latin brand name or English phrase in an Urdu line, digits that follow its Latin words, or an
  // Urdu phrase in an English line) is placed as one unit with its own words in their own order. In a right-to-left row
  // the signs at the outer edge of a Latin run (an Urdu full stop or comma, a full stop) take the row's direction, glued
  // to the word (no space), so they sit on the run's left as in the browser; a comma between two Latin words stays inside.
  function tokensOf(ws) {
    if (!RTL) return ws;
    var out = [];
    for (var k = 0; k < ws.length; k++) {
      var wd = ws[k];
      if (wd.dir !== 'ltr' || !(wd.head || wd.tail)) { out.push(wd); continue; }
      var prevL = k > 0 && ws[k - 1].dir === 'ltr', nextL = k < ws.length - 1 && ws[k + 1].dir === 'ltr';
      var headOut = !!wd.head && (!prevL || RTL_LETTER.test(wd.head)), tailOut = !!wd.tail && (!nextL || RTL_LETTER.test(wd.tail));
      if (headOut) out.push({ i: wd.i, w: wd.head, width: wd.hw, dir: 'rtl' });
      out.push({ i: wd.i, w: (headOut ? '' : wd.head) + wd.core + (tailOut ? '' : wd.tail), width: (headOut ? 0 : wd.hw) + wd.cw + (tailOut ? 0 : wd.tw), dir: 'ltr', glue: headOut });
      if (tailOut) out.push({ i: wd.i, w: wd.tail, width: wd.tw, dir: 'rtl', glue: true });
    }
    return out;
  }
  function place(row, cx, space) {
    var ws = tokensOf(row.words), units = [], i = 0, other = RTL ? 'ltr' : 'rtl', u, q, x;
    while (i < ws.length) {
      var k = i + 1;
      if (ws[i].dir === other) while (k < ws.length && !ws[k].glue && (ws[k].dir === other || (other === 'ltr' && ws[k].dir === ''))) k++;
      units.push(ws.slice(i, k)); i = k;
    }
    var gap = function (tok) { return tok && !tok.glue ? space : 0; }, widths = [], total = 0;
    for (u = 0; u < units.length; u++) {
      var uw = 0; for (q = 0; q < units[u].length; q++) uw += (q ? gap(units[u][q]) : 0) + units[u][q].width;
      widths.push(uw); total += uw + (u ? gap(units[u][0]) : 0);
    }
    var out = [], edge = RTL ? cx + total / 2 : cx - total / 2;
    var put = function (wd, left) { out.push({ i: wd.i, w: wd.w, width: wd.width, dir: wd.dir, left: left }); };
    for (u = 0; u < units.length; u++) {
      var un = units[u], w = widths[u];
      if (u) edge = RTL ? edge - gap(un[0]) : edge + gap(un[0]);
      var uLeft = RTL ? edge - w : edge;
      // inside a unit of the other direction: its words in their own order (left to right for Latin in an RTL row)
      if (RTL) { x = uLeft; for (q = 0; q < un.length; q++) { put(un[q], x); x += un[q].width + gap(un[q + 1]); } }
      else { x = uLeft + w; for (q = 0; q < un.length; q++) { x -= un[q].width; put(un[q], x); x -= gap(un[q + 1]); } }
      edge = RTL ? edge - w : edge + w;
    }
    return out;
  }
  function rrect(g, x, y, w, h, r) {
    r = Math.min(r, h / 2, w / 2);
    g.beginPath(); g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r); g.lineTo(x + w, y + h - r);
    g.quadraticCurveTo(x + w, y + h, x + w - r, y + h); g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r); g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath();
  }
  function draw(g, t, w, h) {
    if (!g) return false;
    var cv = g.canvas;
    w = w || (cv && cv.width) || 1920; h = h || (cv && cv.height) || 1080;
    var line = lineAt(+t || 0);
    if (!line) return false;
    g.save();
    try {
      g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.filter = 'none'; g.shadowColor = 'transparent';
      // the spoken word picks the rows of an over-long line, highlighted or not
      var spoken = wordAt(line, +t || 0), L = layout(g, line, w, h, spoken), S = L.S, cur = S.highlightWord === false ? -1 : spoken;
      var widest = 0, r; for (r = 0; r < L.rows.length; r++) widest = Math.max(widest, L.rows[r].w);
      if (S.box === 'plate' && S.background) { g.fillStyle = S.background; rrect(g, L.cx - widest / 2 - L.padX, L.top - L.padY, widest + 2 * L.padX, L.rows.length * L.lh + 2 * L.padY, L.px * 0.35); g.fill(); }
      g.direction = RTL ? 'rtl' : 'ltr'; g.textBaseline = 'middle'; g.font = fontOf(S, L.px);
      for (r = 0; r < L.rows.length; r++) {
        var row = L.rows[r], cy = L.top + (r + 0.5) * L.lh;
        if (S.box === 'line' && S.background) { g.fillStyle = S.background; rrect(g, L.cx - row.w / 2 - L.padX * 0.6, cy - L.lh / 2, row.w + L.padX * 1.2, L.lh, L.px * 0.25); g.fill(); }
        var placed = place(row, L.cx, L.space);
        for (var j = 0; j < placed.length; j++) {
          var wd = placed[j], wr = wd.dir ? wd.dir === 'rtl' : RTL, x = wr ? wd.left + wd.width : wd.left;
          g.direction = wr ? 'rtl' : 'ltr'; g.textAlign = wr ? 'right' : 'left';
          if (S.outline > 0) { g.lineWidth = S.outline * L.u * 2; g.lineJoin = 'round'; g.strokeStyle = 'rgba(0,0,0,0.85)'; g.strokeText(wd.w, x, cy); }
          g.fillStyle = wd.i === cur ? (S.highlight || S.color) : S.color;
          g.fillText(wd.w, x, cy);
        }
      }
    } finally { g.restore(); }
    return true;
  }

  // ---------- DOM overlay (HTML pages, HyperFrames)
  var box = null, shown = '';
  function frameSize() {
    var f = W.__format, root = document.querySelector('[data-composition-id]');
    var w = (f && f.w) || (root && +root.getAttribute('data-width')) || W.innerWidth || 1920;
    var h = (f && f.h) || (root && +root.getAttribute('data-height')) || W.innerHeight || 1080;
    return { w: w, h: h };
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function update(t) {
    if (!document.body) return;
    var line = lineAt(+t || 0), S = style(), cur = line && S.highlightWord !== false ? wordAt(line, +t || 0) : -1;
    var key = line ? C.lines.indexOf(line) + ':' + cur : '';
    if (key === shown && box && box.isConnected) return;
    shown = key;
    if (!box || !box.isConnected) {
      box = document.createElement('div'); box.id = 'tl-captions'; box.setAttribute('aria-hidden', 'true');
      box.setAttribute('dir', RTL ? 'rtl' : 'ltr'); if (C.lang) box.setAttribute('lang', C.lang);
      document.body.appendChild(box);
    }
    var fs = frameSize(), u = Math.min(fs.w, fs.h) / 1080, px = (S.size || 64) * u, a = safeRect(fs.w, fs.h), padY = px * 0.18;
    var pos = S.position === 'top' ? 'top:' + (a.y + padY) + 'px;' : S.position === 'center' ? 'top:' + (a.y + a.h / 2) + 'px;transform:translate(-50%,-50%);' : 'bottom:' + (fs.h - a.y - a.h + padY) + 'px;';
    box.style.cssText = 'position:fixed;left:' + (a.x + a.w / 2) + 'px;' + pos + (S.position === 'center' ? '' : 'transform:translateX(-50%);') +
      'max-width:' + (a.w * (S.maxWidth || 0.9)) + 'px;width:max-content;z-index:2147483000;pointer-events:none;text-align:center;' +
      'font:' + (S.weight || 700) + ' ' + px + 'px/' + (S.lineHeight || 1.3) + ' ' + S.fontFamily + ';color:' + S.color + ';' +
      (S.box === 'plate' && S.background ? 'background:' + S.background + ';padding:' + padY + 'px ' + (px * 0.5) + 'px;border-radius:' + (px * 0.35) + 'px;' : '') +
      (S.outline > 0 ? '-webkit-text-stroke:' + (S.outline * u) + 'px rgba(0,0,0,.85);paint-order:stroke fill;' : '') +
      (line ? '' : 'display:none;');
    if (!line) { box.innerHTML = ''; return; }
    var ws = line.words && line.words.length ? line.words : [{ w: line.text }], html = [];
    var lineBg = S.box === 'line' && S.background ? 'background:' + S.background + ';box-decoration-break:clone;-webkit-box-decoration-break:clone;padding:0 ' + (px * 0.3) + 'px;border-radius:' + (px * 0.2) + 'px;' : '';
    for (var i = 0; i < ws.length; i++) html.push('<span' + (i === cur ? ' style="color:' + esc(S.highlight || S.color) + '"' : '') + '>' + esc(ws[i].w) + '</span>');
    box.innerHTML = '<span style="' + lineBg + '">' + html.join(' ') + '</span>';
    // inside the safe area: a block taller than it gets a smaller font (half the size at most), then is cut to the area
    var room = a.h - (S.position === 'center' ? 0 : padY), size = px;
    if (typeof box.offsetHeight === 'number' && box.offsetHeight > room) {
      while (box.offsetHeight > room && size > px * 0.5 + 0.01) { size = Math.max(px * 0.5, size * 0.9); box.style.fontSize = size + 'px'; }
      if (box.offsetHeight > room) { box.style.maxHeight = room + 'px'; box.style.overflow = 'hidden'; }
    }
  }

  // ---------- automatic mode: wrap renderOut / renderOutAsync whoever defines them
  function canvasOf() {
    var c = document.getElementById('c');
    if (c && c.getContext) return c;
    var all = document.getElementsByTagName('canvas'), best = null;
    for (var i = 0; i < all.length; i++) if (!best || all[i].width * all[i].height > best.width * best.height) best = all[i];
    return best;
  }
  var isDom = null;
  function domMode() {
    if (isDom == null && document.body) isDom = C.target === 'dom' || !!document.querySelector('[data-composition-id]') || !canvasOf();
    return isDom;
  }
  function after(t) {
    if (W.TL_CAPTIONS_MANUAL) return;
    if (domMode()) update(t);
    else { var cv = canvasOf(); if (cv) draw(cv.getContext('2d'), t, cv.width, cv.height); }
  }
  function trap(name, wrapper) {
    var cur;
    try {
      var had = W[name];
      Object.defineProperty(W, name, { configurable: true, enumerable: true, get: function () { return cur; }, set: function (f) { cur = typeof f === 'function' && !f.__tlCaptions ? wrapper(f) : f; } });
      if (had) W[name] = had;
    } catch (e) { }
  }
  var WRAPPERS = {
    renderOut: function (f) { var g = function (t) { var r = f.apply(this, arguments); try { after(+t || 0); } catch (e) { } return r; }; g.__tlCaptions = true; return g; },
    renderOutAsync: function (f) { var g = function (t) { try { if (!W.TL_CAPTIONS_MANUAL && domMode()) update(+t || 0); } catch (e) { } return f.apply(this, arguments); }; g.__tlCaptions = true; return g; }
  };
  trap('renderOut', WRAPPERS.renderOut);
  trap('renderOutAsync', WRAPPERS.renderOutAsync);
  // a classic script's top-level "function renderOut(t) {...}" replaces the trap with a plain (writable) property, and the
  // setter never runs: once the page's scripts ran (DOMContentLoaded, load, and whenever READY is read) a function that
  // is not wrapped yet is wrapped by assignment
  function rewrap() {
    for (var name in WRAPPERS) {
      try { var f = W[name]; if (typeof f === 'function' && !f.__tlCaptions) W[name] = WRAPPERS[name](f); } catch (e) { }
    }
  }
  try { document.addEventListener('DOMContentLoaded', rewrap); } catch (e) { }
  try { if (W.addEventListener) W.addEventListener('load', rewrap); } catch (e) { }

  // ---------- the caption font: loaded before the page counts as READY (at most 8 s)
  var filmReady = W.READY, fontsOk = false;
  try { Object.defineProperty(W, 'READY', { configurable: true, enumerable: true, get: function () { rewrap(); return filmReady === true ? fontsOk : filmReady; }, set: function (v) { filmReady = v; } }); } catch (e) { fontsOk = true; }
  var sample = C.lines.slice(0, 40).map(function (l) { return l.text; }).join(' ').slice(0, 2000);
  function fontsLoaded() {
    var S = style(), fams = (S.googleFamilies || []).slice(0, 3);
    if (!document.fonts || !fams.length) { fontsOk = true; return; }
    Promise.all(fams.map(function (f) { return document.fonts.load((S.weight || 700) + ' 64px "' + f + '"', sample).catch(function () { }); }))
      .then(function () { fontsOk = true; }, function () { fontsOk = true; });
  }
  function addFonts() {
    var head = document.head || document.documentElement;
    if (!head) { document.addEventListener('readystatechange', addFonts, { once: true }); return; }
    if (!C.fontsHref) { fontsLoaded(); return; }
    var have = document.querySelector('link[data-takeloop="caption-fonts"]');
    if (have) { if (have.sheet) fontsLoaded(); else { have.addEventListener('load', fontsLoaded); have.addEventListener('error', function () { fontsOk = true; }); } return; }
    var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = C.fontsHref; l.setAttribute('data-takeloop', 'caption-fonts');
    l.onload = fontsLoaded; l.onerror = function () { fontsOk = true; };
    head.appendChild(l);
  }
  setTimeout(function () { if (!fontsOk) { fontsOk = true; try { console.warn('[captions] the caption font did not load in 8 s: fallback fonts are used'); } catch (e) { } } }, 8000);
  addFonts();
})();
