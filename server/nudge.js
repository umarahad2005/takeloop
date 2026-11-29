// Notes the user sent while no tl_wait listens. "Send to agent" puts them in the film's inbox (server/channel.js), but
// only a tl_wait (or tl_notes) hands them over: when the agent ended its turn without one, they wait unseen. TakeLoop
// cannot push into an agent's chat, so the Claude Code hook (hooks/claude-video-hook.mjs) tells the session at the next
// moment Claude Code gives it:
//  - Stop (the agent is about to end its turn): block once with "call tl_wait on <film>";
//  - UserPromptSubmit (the user typed in the terminal) and PostToolUse (the agent is working): added context.
// Which session a film belongs to: the hook binds a session to a film when that session calls a tl_* tool with a
// project (PreToolUse on mcp__takeloop__tl_*, or the CLI through the shell); the activity reader's film for the session
// (server/activity.js) is the second source. Never by working folder alone: two sessions in one repo would take each
// other's notes. Each inbox item is told to a session once (per film, per inbox seq); a session the user just stopped
// from TakeLoop (server/stop.js) is never nudged, or the Stop hook would restart what the user stopped.
// The hook reads <data>/agent-inbox.json first ({sessions:[…]}: sessions with something to tell) and asks the hub only
// when its session is listed, so a normal tool call costs no network round trip.
import fs from 'node:fs';
import { isInside } from './util.js';

export const BIND_TTL_MS = 24 * 3600e3;
const MAX_BINDINGS = 200;
const clean = (v, n = 120) => typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null;

// films(): the catalog's films; pendingOf(film) → {count, seq} of undelivered inbox items; activityFilm(session) → film
// id or null; stopped(session, filmId) → true while a stop for them is pending or was delivered lately; waiting(filmId)
// → a tl_wait is open (it gets the items at once: nothing to tell)
export function createNudge({ file = null, markerFile = null, films = () => [], pendingOf = () => ({ count: 0, seq: 0 }),
  activityFilm = () => null, activitySessions = () => [], stopped = () => false, waiting = () => false, now = Date.now } = {}) {
  let bindings = {};   // session → {filmId: at}
  try { const j = file && JSON.parse(fs.readFileSync(file, 'utf8')); if (j && typeof j.bindings === 'object') bindings = j.bindings; } catch { }
  const told = new Map();   // `${session}|${film}` → inbox seq already told
  const prune = () => {
    const t = now();
    for (const [s, m] of Object.entries(bindings)) {
      for (const [f, at] of Object.entries(m || {})) if (!(t - at < BIND_TTL_MS)) delete m[f];
      if (!m || !Object.keys(m).length) delete bindings[s];
    }
    const keys = Object.keys(bindings);
    if (keys.length > MAX_BINDINGS) {
      const newest = s => Math.max(...Object.values(bindings[s]));
      for (const s of keys.sort((a, b) => newest(a) - newest(b)).slice(0, keys.length - MAX_BINDINGS)) delete bindings[s];
    }
  };
  const save = () => { if (!file) return; try { fs.writeFileSync(file, JSON.stringify({ bindings })); } catch { } };
  const filmById = id => films().find(f => f.id === id) || null;
  function bind(session, filmId) {
    session = clean(session); if (!session || !filmById(filmId)) return false;
    (bindings[session] ||= {})[filmId] = now(); prune(); save(); mark(); return true;
  }
  const filmsOf = session => {
    const ids = new Set(Object.keys(bindings[session] || {}));
    const a = activityFilm(session); if (a) ids.add(a);
    return [...ids].map(filmById).filter(Boolean);
  };
  // what this session has not been told yet
  function peek(session) {
    session = clean(session); if (!session) return [];
    const out = [];
    for (const f of filmsOf(session)) {
      if (waiting(f.id) || stopped(session, f.id)) continue;
      const { count, seq } = pendingOf(f) || {};
      if (!count || (told.get(`${session}|${f.id}`) || 0) >= seq) continue;
      out.push({ id: f.id, title: f.title || f.name || f.id, path: f.path, count, seq });
    }
    return out;
  }
  function take(session) {
    const list = peek(session);
    for (const f of list) told.set(`${clean(session)}|${f.id}`, f.seq);
    if (list.length) mark();
    return list;
  }
  // the marker the hook reads: every session (bound or seen by the activity reader) with something to tell
  function mark() {
    if (!markerFile) return;
    const sessions = new Set([...Object.keys(bindings), ...activitySessions()]);
    const live = [...sessions].filter(s => peek(s).length);
    try { if (live.length) fs.writeFileSync(markerFile, JSON.stringify({ sessions: live, at: now() })); else fs.rmSync(markerFile, { force: true }); } catch { }
  }
  return { bind, peek, take, mark, filmsOf, bindings: () => bindings };
}

// the text the hook gives the agent; cli = the command line fallback when the session has no takeloop tools
export function nudgeText(list, cli = 'node server/cli.js') {
  if (!list?.length) return null;
  const slash = p => String(p).replace(/\\/g, '/'), first = list[0], where = slash(first.path), arg = JSON.stringify({ project: where });
  const one = f => `${f.count} new item${f.count === 1 ? '' : 's'} on the film "${f.title}" (${slash(f.path)})`;
  const it = list.length === 1 && first.count === 1 ? 'it' : 'them';
  return `TakeLoop: the user sent ${list.map(one).join(' and ')} from TakeLoop (review notes, answers or approvals) and no tl_wait is listening. `
    + `Call tl_wait({project: ${JSON.stringify(where)}}) now to receive ${it}, act on ${it} as usual, then call tl_wait again. `
    + `Without the takeloop tools in this session: ${cli} tl_wait ${JSON.stringify(arg)}`;
}

// routes: POST /api/agent/bind {session, project, cwd?}; GET /api/agent/inbox?session= (reads only);
// POST /api/agent/inbox/take {session} (marks it told; the hook prints it)
export function routes(route, readBody, { index, nudge, cli = 'node server/cli.js' }) {
  const projects = () => (index?.().projects || []).filter(p => !p.group && p.path);
  const resolve = (q, cwd) => {
    if (!q) return null;
    const list = projects(), byId = list.find(p => p.id === q); if (byId) return byId.id;
    const abs = /^([a-zA-Z]:[\\/]|[\\/])/.test(q) ? q : cwd ? `${cwd.replace(/[\\/]+$/, '')}/${q}` : null;
    const inside = abs && list.filter(p => isInside(abs, p.path)).sort((a, b) => b.path.length - a.path.length)[0]; if (inside) return inside.id;
    const lq = String(q).toLowerCase(); return (list.find(p => p.name?.toLowerCase() === lq || (p.title || '').toLowerCase() === lq) || {}).id || null;
  };
  route('POST', '/api/agent/bind', async req => {
    const b = await readBody(req) || {}, str = (k, n) => clean(b[k], n);
    const id = resolve(str('project', 1000), str('cwd', 1000));
    return { ok: !!id && nudge.bind(str('session'), id), project: id };
  });
  route('GET', '/api/agent/inbox', (req, url) => ({ films: nudge.peek(url.searchParams.get('session')) }));
  route('POST', '/api/agent/inbox/take', async req => {
    const b = await readBody(req) || {}, films = nudge.take(clean(b.session));
    return { films, text: nudgeText(films, cli) };
  });
}
