// The agent's self-check on the Review tab (PLAN C2): the last tl_check result (GET /api/project/<id>/check, kept in
// the film's check.json) as a chip in the top bar ("Check: 2 fail · 1 warn", "Check passed", nothing before the first
// check). A click opens the whole checklist; an item with a time seeks the player there. The hub sends 'check' when a
// check finishes, so the chip follows the agent without polling. In live review the chip is marked out of date when the
// film's code changed after the check (result.film.revision vs the live revision).
// DOM only, no server/ import; the pure parts are tested in node (checklist.test.js).
import { openPop } from './dock.js';
import { icon } from '../icons.js';

const STATUS_ORDER = { fail: 0, warn: 1, skip: 2, pass: 3 };
const STATUS_ICON = { fail: 'x', warn: 'warn', skip: 'dot', pass: 'check' };
const STATUS_WORD = { fail: 'Fail', warn: 'Warn', skip: 'Skipped', pass: 'Pass' };
export const fmtTime = s => { const v = Math.max(0, +s || 0), m = Math.floor(v / 60), r = v - m * 60; return `${m}:${r.toFixed(1).padStart(4, '0')}`; };

// result (or null / { none: true }) + the live revision (null: rendered review) → what the chip shows, or null for none
export function chipState(result, liveRevision = null) {
  if (!result || result.none || !Array.isArray(result.items)) return null;
  const n = s => result.items.filter(i => i.status === s).length;
  const fail = n('fail'), warn = n('warn');
  const stale = liveRevision != null && result.film?.revision != null && String(result.film.revision) !== String(liveRevision);
  const parts = [fail ? `${fail} fail` : '', warn ? `${warn} warn` : ''].filter(Boolean);
  return { level: fail ? 'fail' : warn ? 'warn' : 'pass', text: parts.length ? `Check: ${parts.join(' · ')}` : 'Check passed', fail, warn, stale };
}
// the items in the order to read them: failures first, then warnings, skips, passes (stable within a status)
export const sortedItems = items => (items || []).map((it, i) => ({ it, i })).sort((a, b) => (STATUS_ORDER[a.it.status] ?? 9) - (STATUS_ORDER[b.it.status] ?? 9) || a.i - b.i).map(x => x.it);
export function ago(iso, now = Date.now()) {
  const t = Date.parse(iso); if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
}

const el = (tag, cls, props = {}, ...kids) => {
  const e = document.createElement(tag); if (cls) e.className = cls;
  for (const [k, v] of Object.entries(props)) if (v != null) { if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e[k] = v; }
  for (const k of kids.flat()) if (k != null) e.append(typeof k === 'string' ? document.createTextNode(k) : k);
  return e;
};

// opts: projectId; getJson(url) → Promise<json>; onHubEvent(type, fn) → off(); revision() → live revision or null;
// seek(t)
export function createChecklist({ projectId, getJson, onHubEvent, revision = () => null, seek = () => { } }) {
  let result = null, pop = null, destroyed = false, seq = 0;
  const btn = el('button', 'ghost ck-chip', { hidden: true, onclick: () => toggle() });
  function draw() {
    const st = chipState(result, revision());
    btn.hidden = !st; if (!st) { pop?.close(); return; }
    for (const l of ['fail', 'warn', 'pass']) btn.classList.toggle('ck-' + l, st.level === l);   // classList: fitRow's own class stays
    btn.classList.toggle('ck-stale', st.stale);
    btn.replaceChildren(...[icon(st.level === 'pass' ? 'check' : st.level === 'fail' ? 'x' : 'warn', { cls: 'il' }), st.text, st.stale ? el('span', 'ck-old', { textContent: 'out of date' }) : null].filter(Boolean));
    btn.title = `${result.summary || st.text}${st.stale ? '\nThe film changed after this check: the agent should run tl_check again.' : ''}\nChecked ${ago(result.at)}. Click for the checklist.`;
    if (pop) { pop.close(); open(); }
  }
  function list() {
    const st = chipState(result, revision());
    const head = el('div', 'ck-head', {}, el('b', '', { textContent: 'Agent self-check' }),
      el('span', 'ck-meta', { textContent: [result.platform ? `for ${result.platform}` : '', ago(result.at)].filter(Boolean).join(' · ') }));
    const rows = sortedItems(result.items).map(it => {
      const at = Number.isFinite(+it.at) && it.at != null ? +it.at : null;
      const row = el(at != null ? 'button' : 'div', `ck-row ck-${it.status}`, at != null ? { title: `Go to ${fmtTime(at)}`, onclick: () => { seek(at); } } : {},
        el('span', 'ck-ic', { title: STATUS_WORD[it.status] || it.status }, icon(STATUS_ICON[it.status] || 'dot', { cls: 'il' })),
        el('span', 'ck-body', {}, el('span', 'ck-id', { textContent: it.id }), at != null ? el('span', 'ck-at', { textContent: fmtTime(at) }) : null, el('span', 'ck-detail', { textContent: it.detail || '' })));
      return row;
    });
    return el('div', 'ck-pop', {}, head,
      st?.stale ? el('div', 'ck-note', { textContent: 'The film changed after this check: these results may be out of date until the agent runs tl_check again.' }) : null,
      ...rows);
  }
  function open() { if (!result) return; pop = openPop({ anchor: btn, content: list(), onClose: () => { pop = null; } }); }
  function toggle() { if (pop) pop.close(); else open(); }
  async function refresh() {
    const my = ++seq;
    try { const r = await getJson(`/api/project/${projectId}/check`); if (destroyed || my !== seq) return; result = r && !r.none ? r : null; }
    catch { if (destroyed || my !== seq) return; }
    draw();
  }
  const off = onHubEvent('check', ev => { if (ev?.project === projectId) refresh(); });
  refresh();
  return {
    el: btn, refresh, redraw: draw, result: () => result,
    destroy() { destroyed = true; off?.(); pop?.close(); btn.remove(); },
  };
}
