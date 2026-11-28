// The Stop button (server/stop.js): stops an agent's task from TakeLoop. A danger button, a confirmation in the page
// ("Stop Claude Code's task?", never window.confirm), then "Stop sent — Claude Code stops at its next step" until the
// agent got it ("Stopped"). One control per session / film, kept across redraws (the drawer and the Now page redraw
// every few seconds). renderStops(film) adds the Renders page's own Stop for a render of that film that is running.
// No imports from app.js: the shell and the drawer build this while app.js is still loading.
import { icon } from './icons.js';

const el = (tag, cls, attrs = {}, ...kids) => {
  const e = document.createElement(tag); if (cls) e.className = cls;
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
};
async function req(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
const q = o => Object.entries(o).filter(([, v]) => v).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
export const STOP_SENT = name => `Stop sent — ${name} stops at its next step`;

const controls = new Map();
const keyOf = (session, project) => (session || '') + '|' + (session ? '' : project || '');
// show the control while the agent works or waits, and afterwards while it says "Stop sent" / "Stopped"
export const stopVisible = ({ session = null, project = null, active = false } = {}) => (!!session || !!project) && (active || !!controls.get(keyOf(session, project))?.busy());
// { session?, project?, agentName?, place? } → one element per place (drawer, top bar, Now card) for a session / film;
// the state (asking, sent, stopped) is shared by all of them
export function stopControl({ session = null, project = null, agentName = 'Claude Code', compact = false, place = compact ? 'bar' : 'main' } = {}) {
  const key = keyOf(session, project);
  if (!session && !project) return null;
  const known = controls.get(key);
  if (known) { known.update({ agentName, project }); return known.view(place, compact); }
  let name = agentName, film = project, phase = 'idle', timer = 0, err = '';
  const views = new Map();   // place → element
  const drawOne = (box, focus) => {
    const kids = [];
    if (phase === 'idle') kids.push(el('button', 'danger sm stop-btn', { type: 'button', title: `Stop ${name}'s task`, onclick: e => { e.stopPropagation(); phase = 'confirm'; draw(box); } }, icon('stop'), 'Stop'));
    else if (phase === 'confirm') kids.push(el('span', 'stop-ask', { role: 'group', 'aria-label': 'Confirm stop' },
      el('span', '', {}, `Stop ${name}'s task?`),
      el('button', 'danger sm stop-yes', { type: 'button', onclick: e => { e.stopPropagation(); send(); } }, 'Stop'),
      el('button', 'ghost sm', { type: 'button', onclick: e => { e.stopPropagation(); phase = 'idle'; draw(); } }, 'Cancel')));
    else if (phase === 'sending') kids.push(el('span', 'stop-msg', {}, 'Sending…'));
    else if (phase === 'sent') kids.push(el('span', 'stop-msg', { role: 'status' }, icon('hourglass'), STOP_SENT(name)));
    else if (phase === 'stopped') kids.push(el('span', 'stop-msg done', { role: 'status' }, icon('check'), 'Stopped'));
    if (err) kids.push(el('span', 'stop-err', { role: 'alert' }, err));
    box.replaceChildren(...kids);
    if (focus) box.querySelector('.stop-yes')?.focus();
  };
  const draw = focusIn => { for (const box of views.values()) drawOne(box, box === focusIn); };
  async function send() {
    phase = 'sending'; err = ''; draw();
    try { const r = await req('POST', '/api/agent/stop', { session, project: film, agent: name }); phase = r.state === 'stopped' ? 'stopped' : 'sent'; }
    catch (e) { phase = 'idle'; err = 'Could not send: ' + e.message; }
    draw(); if (phase === 'sent') poll();
  }
  // until the agent took the stop (its next tool call), then "Stopped"; an expired request offers the button again
  function poll() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const s = await req('GET', '/api/agent/stop/status?' + q({ session, project: session ? null : film }));
        if (s.state === 'stopped') { phase = 'stopped'; draw(); setTimeout(() => { if (phase === 'stopped') { phase = 'idle'; draw(); } }, 60e3); return; }
        if (s.state === 'expired' || s.state === 'none') { phase = 'idle'; draw(); return; }
      } catch { }
      if (phase === 'sent') poll();
    }, 2000);
  }
  const view = (where, small) => {
    let box = views.get(where);
    if (!box) { box = el('span', 'stop-ctl' + (small ? ' compact' : ''), { 'data-stop': key, 'data-place': where }); views.set(where, box); drawOne(box); }
    return box;
  };
  const c = { view, busy: () => phase !== 'idle', update: o => { if (o.agentName && o.agentName !== name) { name = o.agentName; if (phase === 'idle') draw(); } if (o.project) film = o.project; } };
  controls.set(key, c);
  return view(place, compact);
}

// the Stop control for a film's agent (drawer, top bar): s = the activity session on the film (server/activity.js), its
// id is the Claude Code session id; active = it works or waits for you in TakeLoop
export function agentStopFor({ filmId = null, s = null, active = false, agent = null, compact = false } = {}) {
  const session = s?.agent === 'claude' ? s.id : null;
  if (!stopVisible({ session, project: filmId, active })) return null;
  return stopControl({ session, project: filmId, agentName: s?.agentName || agent || 'Claude Code', compact });
}

// a running or queued render of this film: the Renders page's Stop (POST /api/jobs/:id/cancel), same confirmation style
const renderBoxes = new Map();
export function renderStops(filmId) {
  if (!filmId) return null;
  const known = renderBoxes.get(filmId) || { box: el('div', 'stop-renders'), at: 0, ids: '' };
  renderBoxes.set(filmId, known);
  if (Date.now() - known.at < 3000 || known.box.querySelector('.stop-render .ghost')) return known.box;   // fresh, or a confirmation is open
  known.at = Date.now();
  const box = known.box;
  req('GET', '/api/jobs').then(list => {
    const jobs = (Array.isArray(list) ? list : []).filter(j => j.project === filmId && ['running', 'queued'].includes(j.state));
    const ids = jobs.map(j => j.id + j.state).join(','); if (ids === known.ids) return; known.ids = ids;
    box.replaceChildren(...jobs.map(j => {
      const row = el('div', 'stop-render');
      const idle = () => row.replaceChildren(el('span', '', {}, icon('renders'), j.state === 'running' ? `Rendering ${j.mode || ''}` : 'Render waiting in the queue'),
        el('button', 'danger sm', { type: 'button', onclick: () => row.replaceChildren(el('span', '', {}, 'Stop this render?'),
          el('button', 'danger sm', { type: 'button', onclick: async () => { try { await req('POST', '/api/jobs/' + encodeURIComponent(j.id) + '/cancel'); row.replaceChildren(el('span', 'stop-msg done', {}, icon('check'), 'Render stopped')); } catch (e) { idle(); row.append(el('span', 'stop-err', {}, e.message)); } } }, 'Stop'),
          el('button', 'ghost sm', { type: 'button', onclick: idle }, 'Cancel')) }, icon('stop'), 'Stop render'));
      idle(); return row;
    }));
  }).catch(() => { });
  return box;
}
