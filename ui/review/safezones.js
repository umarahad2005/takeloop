// Platform safe-zone overlays (PLAN C1): the areas a platform's own interface covers (Reels buttons, captions,
// Stories reply bar...) drawn as translucent masks over the picture, live or rendered. The rectangles are data in
// ui/safezones/zones.json (fractions of the frame, origin top-left) so contributors can update them.
// The overlay is a pointer-events:none layer inside the review frame, positioned in percentages: it follows the
// fit, the picture zoom and fullscreen without reading layout.
// HyperFrames films in live preview also get warning badges where visible text crosses a mask. The text boxes come
// from the film page's own document (same origin) and are read only when paused / stepping / seeking, or at most
// once a second while playing, never per frame.
// The choice (on/off, platform) is kept per film in localStorage, like the review's other UI choices (dock.js ls); the
// platform per frame shape (a film with formats: the 9:16 reel and the 16:9 wide each keep their own).
// Only node-safe imports: the pure parts are tested in node (safezones.test.js).
import { ls } from './dock.js';
import { icon } from '../icons.js';

export const ZONES_URL = new URL('../safezones/zones.json', import.meta.url).href;
export const prefKey = projectId => 'vh-sz-' + projectId;

// "9:16" → 0.5625; also "9x16", "9/16"
export function parseAspect(s) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)\s*$/.exec(String(s ?? ''));
  return m && +m[1] > 0 && +m[2] > 0 ? +m[1] / +m[2] : null;
}
export const sameAspect = (a, b, tol = 0.03) => a > 0 && b > 0 && Math.abs(a / b - 1) <= tol;

const num01 = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
export const validRect = z => !!z && num01(z.x) && num01(z.y) && num01(z.w) && num01(z.h) && z.w > 0 && z.h > 0 && z.x + z.w <= 1 + 1e-9 && z.y + z.h <= 1 + 1e-9;
const validPlatform = p => !!p && typeof p.id === 'string' && p.id !== 'all' && parseAspect(p.aspect) != null && Array.isArray(p.unsafe);

// problems in a zones.json (empty = fine); the UI ignores a broken platform or rectangle instead of failing
export function validateZones(data) {
  const out = [];
  if (!data || data.version !== 1 || !Array.isArray(data.platforms)) return ['expected { version: 1, platforms: [...] }'];
  const ids = new Set();
  for (const p of data.platforms) {
    if (!validPlatform(p)) { out.push(`platform ${p?.id ?? '?'}: needs id, aspect "w:h" and unsafe[]`); continue; }
    if (ids.has(p.id)) out.push(`platform ${p.id}: duplicate id`); ids.add(p.id);
    if (!p.label) out.push(`platform ${p.id}: no label`);
    p.unsafe.forEach((z, i) => { if (!validRect(z)) out.push(`platform ${p.id}: unsafe[${i}] is not a rectangle inside 0..1`); if (!z?.label) out.push(`platform ${p.id}: unsafe[${i}] has no label`); });
    if (p.maxSec != null && !(typeof p.maxSec === 'number' && p.maxSec > 0)) out.push(`platform ${p.id}: maxSec must be a number of seconds`);
  }
  for (const k of ['warnAt', 'failAt']) if (data[k] != null && !frac(data[k])) out.push(`${k} must be a number above 0, at most 1`);
  if (frac(data.warnAt) && frac(data.failAt) && data.failAt < data.warnAt) out.push('failAt must not be below warnAt');
  return out;
}

// From which share of a text line under a mask it counts (the player's badge = tl_check's warn) and fails in tl_check.
// One source for both: zones.json's top-level warnAt / failAt (server/check.js zoneThresholds reads the same keys).
export const WARN_AT = 0.1, FAIL_AT = 0.5;
const frac = v => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1;
export function zoneThresholds(data) {
  const warnAt = frac(data?.warnAt) ? data.warnAt : WARN_AT, failAt = frac(data?.failAt) ? data.failAt : FAIL_AT;
  return failAt >= warnAt ? { warnAt, failAt } : { warnAt: WARN_AT, failAt: FAIL_AT };
}

// the platforms whose shape is the film's (within 3 %) and the rest
export function platformsFor(data, w, h) {
  const all = (data?.platforms || []).filter(validPlatform), r = w > 0 && h > 0 ? w / h : null;
  const match = r ? all.filter(p => sameAspect(parseAspect(p.aspect), r)) : [];
  return { match, other: all.filter(p => !match.includes(p)) };
}

// the rectangles to draw for a pick: a platform id, or 'all' (every platform of the film's shape)
export function zonesFor(data, pick, w, h) {
  if (!pick) return [];
  const list = pick === 'all' ? platformsFor(data, w, h).match : (data?.platforms || []).filter(p => validPlatform(p) && p.id === pick);
  return list.flatMap(p => p.unsafe.filter(validRect).map(z => ({ x: z.x, y: z.y, w: z.w, h: z.h, label: z.label || '', platform: p.label || p.id })));
}

// the platform shown when the film has no remembered choice: the first of its shape, else nothing
export function defaultPick(data, w, h, saved) {
  const { match, other } = platformsFor(data, w, h);
  if (saved === 'all' && match.length) return 'all';
  if (saved && [...match, ...other].some(p => p.id === saved)) return saved;
  return match[0]?.id || null;
}

// the pick for a frame shape from the saved choice { picks: { "<w>x<h>": pick }, pick? (before shapes were kept) }:
// the one saved for this shape, else the old single pick (a plain film has one shape), else the first platform of
// this shape. A pick saved for another shape never carries over (a 16:9 mask stretched over a 9:16 reel).
export const shapeKey = (w, h) => `${w}x${h}`;
export function pickForShape(data, w, h, saved = {}) {
  const picks = saved?.picks && typeof saved.picks === 'object' ? saved.picks : {}, k = shapeKey(w, h);
  if (Object.prototype.hasOwnProperty.call(picks, k)) return defaultPick(data, w, h, picks[k]);
  const legacy = !Object.keys(picks).length ? saved?.pick || null : null;
  return defaultPick(data, w, h, legacy);
}

export function overlapArea(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  return x1 > x0 && y1 > y0 ? (x1 - x0) * (y1 - y0) : 0;
}

// a client rect inside the film page → fractions of the composition root's box
export const toFractions = (r, root) => ({ x: (r.left - root.left) / root.width, y: (r.top - root.top) / root.height, w: r.width / root.width, h: r.height / root.height });

export const OUTSIDE = 'outside the frame';
// texts = [{ text, box, rects: [fraction rects of its lines] }] → those with a line under a mask (at least `min` of
// that line's area, so a descender touching a band edge is not a warning; tl_check's warnAt) or partly outside the
// frame (as tl_check counts it), with the zones they touch
export function textHits(texts, zones, min = WARN_AT) {
  const out = [];
  for (const t of texts || []) {
    const hit = new Set();
    for (const r of t.rects || [t.box]) {
      const a = r.w * r.h; if (!(a > 0)) continue;
      for (const z of zones) if (overlapArea(r, z) / a >= min) hit.add(z.platform && zones.some(o => o.platform !== z.platform) ? `${z.platform}: ${z.label}` : z.label);
      if (overlapArea(r, { x: 0, y: 0, w: 1, h: 1 }) / a < 0.98) hit.add(OUTSIDE);
    }
    if (hit.size) out.push({ text: t.text, box: t.box, zones: [...hit] });
  }
  return out;
}

// Visible text in a HyperFrames page, as fractions of its composition root: one entry per element that owns text,
// with the box of each line (Range.getClientRects, not the element box: a full-width block would be a false hit).
// Rects inside the iframe are in the page's own (composition) pixels; the review scales the iframe element itself.
export function measureText(win, max = 400) {
  const doc = win?.document; if (!doc?.body) return null;
  const root = doc.querySelector('[data-composition-id]') || doc.documentElement;
  const rr = root.getBoundingClientRect(); if (!(rr.width > 0 && rr.height > 0)) return null;
  const walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */), range = doc.createRange(), byEl = new Map();
  let n, seen = 0;
  while ((n = walker.nextNode()) && seen < max * 4) {
    if (!n.data.trim()) continue;
    const el = n.parentElement; if (!el || el.closest('script, style, noscript, template, head')) continue;
    seen++;
    const vis = el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : (() => { const cs = win.getComputedStyle(el); return cs.visibility !== 'hidden' && +cs.opacity > 0 && el.getClientRects().length > 0; })();
    if (!vis) continue;
    range.selectNodeContents(n);
    for (const c of range.getClientRects()) {
      if (c.width < 1 || c.height < 1) continue;
      const f = toFractions(c, rr); if (f.x >= 1 || f.y >= 1 || f.x + f.w <= 0 || f.y + f.h <= 0) continue;   // outside the frame
      let e = byEl.get(el); if (!e) { if (byEl.size >= max) break; byEl.set(el, e = { el, rects: [] }); }
      e.rects.push(f);
    }
  }
  return [...byEl.values()].map(({ el, rects }) => {
    const x0 = Math.min(...rects.map(r => r.x)), y0 = Math.min(...rects.map(r => r.y)), x1 = Math.max(...rects.map(r => r.x + r.w)), y1 = Math.max(...rects.map(r => r.y + r.h));
    return { text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60), box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, rects };
  });
}

const el = (tag, cls, props = {}, ...kids) => {
  const e = document.createElement(tag); if (cls) e.className = cls;
  for (const [k, v] of Object.entries(props)) if (v != null) { if (k === 'style') Object.assign(e.style, v); else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e[k] = v; }
  for (const k of kids.flat()) if (k != null) e.append(k);
  return e;
};
const pct = v => (Math.round(v * 100000) / 1000) + '%';
const place = (e, r) => { Object.assign(e.style, { left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) }); return e; };

// opts: projectId; media() → the playing element (a <video> or the live source); live: the live source or null;
// size() → { w, h } of the film; toast(msg)
export function createSafeZones({ projectId, media, live = null, size, toast = () => { } }) {
  const key = prefKey(projectId);
  const saved = ls.get(key, null) || {};
  const picks = saved.picks && typeof saved.picks === 'object' ? { ...saved.picks } : {};
  let legacyPick = saved.pick || null;   // a choice saved before picks were kept per shape: the first shape takes it
  let data = null, on = !!saved.on, pick = null, hits = [], timer = 0, lastPlayRead = 0, tries = 0, destroyed = false, drawnKey = '';
  const overlay = el('div', 'sz-ov', { hidden: true, ariaHidden: 'true' });
  const masks = el('div', 'sz-masks'), badges = el('div', 'sz-badges');
  overlay.append(masks, badges);
  const sel = el('select', 'sz-sel', { title: 'Which platform\'s interface to show', hidden: true, onchange: () => { pick = sel.value || null; remember(); save(); draw(); } });
  const warn = el('span', 'sz-warn', { hidden: true });
  const btn = el('button', 'ghost sz-btn', { title: 'Safe zones: show where Reels / TikTok / Shorts / Stories buttons and captions cover the picture (S)', onclick: () => toggle() }, icon('grid', { cls: 'il' }), 'Safe zones', warn);
  const wrap = el('span', 'sz', {}, btn, sel);

  const dims = () => { const s = size() || {}; return { w: +s.w || 0, h: +s.h || 0 }; };
  // the pick is remembered for the frame shape on screen (a format switch shows that shape's own pick)
  const remember = () => { const { w, h } = dims(); if (w && h && data) picks[shapeKey(w, h)] = pick; };
  const save = () => ls.set(key, { on, picks });
  function fillSelect() {
    const { w, h } = dims(), k = `${w}x${h}|${!!data}`; if (k === drawnKey) return; drawnKey = k;
    if (!data) return;
    const { match, other } = platformsFor(data, w, h);
    pick = pickForShape(data, w, h, { picks, pick: legacyPick });
    if (w && h) { if (legacyPick && !Object.keys(picks).length) picks[shapeKey(w, h)] = pick; legacyPick = null; }
    const opt = (v, t) => el('option', '', { value: v, textContent: t, selected: v === pick });
    sel.replaceChildren(
      match.length ? el('optgroup', '', { label: `This film's shape (${w}×${h})` }, match.map(p => opt(p.id, p.label)), match.length > 1 ? opt('all', `All ${match.length} of them`) : null) : null,
      other.length ? el('optgroup', '', { label: match.length ? 'Other shapes (stretched to this frame)' : `No platform has this shape (${w}×${h}); stretched` }, other.map(p => opt(p.id, `${p.label} (${p.aspect})`))) : null);
    if (!pick && other[0]) pick = other[0].id;
    sel.value = pick || '';
  }
  function draw() {
    if (destroyed) return;
    fillSelect();
    btn.classList.toggle('on', on); sel.hidden = !on; overlay.hidden = !on || !pick;
    const { w, h } = dims(), zs = on && data ? zonesFor(data, pick, w, h) : [];
    const multi = new Set(zs.map(z => z.platform)).size > 1;
    masks.replaceChildren(...zs.map(z => place(el('div', 'sz-r', { title: `${z.platform}: ${z.label}` }, el('span', 'sz-l', { textContent: multi ? `${z.platform}: ${z.label}` : z.label })), z)));
    if (!on) setHits([]); else schedule(0);
  }
  function setHits(list) {
    hits = list;
    badges.replaceChildren(...hits.map(t => place(el('div', 'sz-hit', { title: `"${t.text}": ${t.zones.map(z => z === OUTSIDE ? z : 'under ' + z).join(', ')}` }, el('span', 'sz-hl', {}, icon('warn', { cls: 'il' }), t.zones[0])), t.box)));
    warn.hidden = !hits.length; warn.replaceChildren(...(hits.length ? [icon('warn', { cls: 'il' }), String(hits.length)] : []));
    btn.title = hits.length ? `Text under the platform's interface on this frame: ${hits.map(t => `"${t.text}" (${t.zones.join(', ')})`).join('; ')}` : 'Safe zones: show where Reels / TikTok / Shorts / Stories buttons and captions cover the picture (S)';
  }

  // text badges: HyperFrames live preview only (the text is in the page's DOM; canvas films and videos have pixels)
  const textLive = () => !!(live && live.exact && live.win);
  function schedule(delay = 150) {
    if (destroyed || !on || !pick || !textLive()) { if (hits.length && !(on && textLive())) setHits([]); return; }
    const m = media();
    if (m && !m.paused) {   // playing: at most once a second, and a pending read is not pushed back by every timeupdate
      if (timer) return;
      timer = setTimeout(read, Math.max(0, lastPlayRead + 1000 - performance.now())); return;
    }
    clearTimeout(timer); timer = setTimeout(read, delay);
  }
  function read() {
    timer = 0; if (destroyed || !on || !textLive()) return;
    const m = media();
    if (m && !m.paused) lastPlayRead = performance.now();
    else if (live.seeking || (live.displayedTime !== live.currentTime && tries < 25)) { tries++; timer = setTimeout(read, 120); return; }   // the exact frame is still being drawn
    tries = 0;
    let texts = null; try { texts = measureText(live.win); } catch { texts = null; }
    const { w, h } = dims();
    setHits(texts ? textHits(texts, zonesFor(data, pick, w, h), zoneThresholds(data).warnAt) : []);
  }
  const EVENTS = ['pause', 'seeked', 'timeupdate', 'loadedmetadata', 'play'];
  const onMedia = e => { if (e.type === 'loadedmetadata') { drawnKey = ''; draw(); return; } if (on) schedule(); };
  const m0 = media(); for (const t of EVENTS) m0?.addEventListener?.(t, onMedia);

  function toggle(force) {
    on = force == null ? !on : !!force; draw(); remember(); save();
    if (on && !pick) toast('No safe-zone data for this film');
    else toast(on ? `Safe zones: ${pick === 'all' ? 'all platforms of this shape' : (data?.platforms.find(p => p.id === pick)?.label || pick)}` : 'Safe zones off');
    return on;
  }
  fetch(ZONES_URL).then(r => r.ok ? r.json() : null).then(d => { if (destroyed) return; if (validateZones(d).length && !d?.platforms) return; data = d; drawnKey = ''; draw(); }).catch(() => { });
  draw();
  return {
    el: wrap, overlay, toggle,
    hits: () => hits.slice(), isOn: () => on, pick: () => pick,
    refresh() { drawnKey = ''; draw(); },
    destroy() { destroyed = true; clearTimeout(timer); for (const t of EVENTS) m0?.removeEventListener?.(t, onMedia); wrap.remove(); overlay.remove(); },
  };
}
