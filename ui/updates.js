// "TakeLoop update available (N changes) — Update now · Later": a quiet strip above the notices slot (server/updates.js
// answers GET /api/update; only installs that are git clones ever see it). "Update now" starts the self-update on the
// hub; the hub stops, the clone moves forward and the hub starts again, while this page says "Updating…" and reloads
// as soon as the new hub answers. "Later" hides this update until a newer one appears. Settings → Updates has the two
// switches (updateSettings below).
import { h, api, toast, onHubEvent } from './app.js';
import { icon } from './icons.js';
import { shellBanner } from './shell.js';
import { BRAND } from './brand.js';

let state = null, bar = null, updating = null, started = false, pollTimer = null;

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
export function stripText(s) {
  if (!s || !s.enabled || !s.isRepo || !s.behind || s.dismissed || !s.canFastForward) return null;
  return { title: `${BRAND.name} update available (${plural(s.behind, 'change')})`, detail: `${s.current || '?'} → ${s.latest || '?'}${s.subjects?.length ? ' · ' + s.subjects.slice(0, 3).map(x => x.replace(/^\w+\s/, '')).join(' · ') : ''}` };
}

function slot() {
  if (bar?.isConnected) return bar;
  const banner = shellBanner(); if (!banner) return null;
  bar = h('div', { class: 'upd-slot', role: 'region', 'aria-label': `${BRAND.name} update` }); banner.before(bar);
  return bar;
}

function draw() {
  const el = slot(); if (!el) return;
  document.body.toggleAttribute('data-updating', !!updating);
  if (updating) {
    el.replaceChildren(h('div', { class: 'lo-bar upd-bar', role: 'status' }, icon('spin', { cls: 'spin' }),
      h('div', { class: 'lo-text' }, h('b', {}, `Updating… ${BRAND.name} will reload`), h('span', { class: 'dim' }, updating.message || 'The server stops for a moment, gets the new version and starts again.'))));
    return;
  }
  const t = stripText(state); if (!t) { el.replaceChildren(); return; }
  const busy = b => { for (const x of el.querySelectorAll('button')) x.disabled = b; };
  const now = h('button', { class: 'primary', title: 'Get the new version from GitHub and restart TakeLoop', onclick: async () => {
    busy(true);
    try { const pid0 = (await api('/api/ping').catch(() => null))?.pid ?? null; await api('/api/update/run', { method: 'POST' }); startWaiting(pid0); }
    catch (e) { busy(false); toast('Update did not start: ' + e.message, true); }
  } }, 'Update now');
  const later = h('button', { class: 'ghost', title: 'Hide this update until a newer one appears', onclick: async () => {
    busy(true);
    try { state = await api('/api/update/later', { method: 'POST' }); } catch (e) { toast(e.message, true); }
    draw();
  } }, 'Later');
  el.replaceChildren(h('div', { class: 'lo-bar upd-bar' }, icon('refresh'),
    h('div', { class: 'lo-text' }, h('b', {}, t.title), h('span', { class: 'dim', title: (state.subjects || []).join('\n') }, t.detail)),
    h('div', { class: 'lo-actions' }, now, later)));
}

// after "Update now": the old hub stops; reload once a hub with another pid answers, or say what went wrong
function startWaiting(pid0) {
  updating = { at: Date.now(), message: '' }; draw();
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    let p = null; try { p = await api('/api/ping'); } catch { }
    if (p && pid0 != null && p.pid !== pid0) { location.reload(); return; }
    if (p) {   // the same hub still answers: still fetching or waiting for a render, or the update refused
      let s = null; try { s = await api('/api/update'); } catch { }
      const r = s?.lastRun;
      if (s && !s.updating && r && r.at >= updating.at - 5000 && (r.state === 'failed' || r.state === 'done')) {
        clearInterval(pollTimer); updating = null; state = s; draw();
        if (r.ok) location.reload(); else toast('Update did not finish: ' + (r.message || 'see data/self-update.log'), true);
        return;
      }
    } else if (!updating.message) { updating.message = 'Getting the new version and starting again…'; draw(); }
    if (Date.now() - updating.at > 15 * 60e3) { clearInterval(pollTimer); updating = null; draw(); toast(`The update is taking long. Look at data/self-update.log in the ${BRAND.name} folder.`, true); }
  }, 2000);
}

async function refresh() { try { state = await api('/api/update'); } catch { return; } draw(); }

export function initUpdates() {
  if (started) return; started = true;
  onHubEvent('update', s => { if (s) { state = s; draw(); } });
  refresh();
}

// Settings → Updates (only shown for git clones; a downloaded copy is updated with UPDATE.cmd / update.sh)
export function updateSettings(c) {
  const box = h('div', {});
  api('/api/update').then(s => {
    if (!s?.isRepo) return;
    const save = async (patch, ok, undo) => { try { await api('/api/config', { method: 'POST', body: { updates: patch } }); toast(ok); } catch (e) { undo(); toast('Could not save: ' + e.message, true); } };
    const u = c.updates || {};
    const chk = h('input', { type: 'checkbox', checked: u.check !== false, onchange: e => { const on = e.target.checked; save({ check: on }, on ? 'TakeLoop will look for updates' : 'TakeLoop will no longer look for updates', () => { e.target.checked = !on; }); } });
    const auto = h('input', { type: 'checkbox', checked: u.auto === true, onchange: e => { const on = e.target.checked; save({ auto: on }, on ? 'Updates will be installed automatically when nothing is rendering' : 'Updates will wait for you', () => { e.target.checked = !on; }); } });
    const status = s.behind ? `${plural(s.behind, 'change')} available (${s.current} → ${s.latest})` : s.error ? s.error : s.current ? `Up to date (${s.current})` : 'Not checked yet';
    const look = h('button', { class: 'ghost', onclick: async () => { look.disabled = true; try { const r = await api('/api/update/check', { method: 'POST' }); state = r; draw(); toast(r.behind ? `${plural(r.behind, 'change')} available` : r.error || r.hint || 'TakeLoop is up to date'); } catch (e) { toast(e.message, true); } look.disabled = false; } }, icon('refresh'), ' Check now');
    box.append(h('h2', {}, 'Updates'),
      h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', marginBottom: '8px' } }, h('span', {}, status), look),
      h('label', { class: 'check-row' }, chk, h('span', {}, h('b', {}, 'Check for updates automatically'), h('span', { class: 'dim' }, ' · When TakeLoop starts and every 12 hours while a window is open, it asks GitHub (git fetch) whether a newer version exists, with your own git sign-in. A strip at the top offers the update.'))),
      h('label', { class: 'check-row', style: { marginTop: '8px' } }, auto, h('span', {}, h('b', {}, 'Install updates automatically when no render is running'), h('span', { class: 'dim' }, ' · At most once a day, only when nothing renders, cleans up or waits for you, and only when this folder has no local changes. TakeLoop restarts by itself.'))),
      h('p', { class: 'sub' }, 'From a terminal: TAKELOOP-UPDATE.cmd (Windows) or ./takeloop-update.sh (Linux/macOS) in the TakeLoop folder.'));
  }).catch(() => { });
  return box;
}
