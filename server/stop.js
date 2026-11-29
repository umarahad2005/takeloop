// The Stop button: the user asks an agent to stop its task from TakeLoop (the agent drawer, the film's top bar, the Now
// page). TakeLoop cannot interrupt an agent itself; it keeps the request until the agent next touches TakeLoop:
//  - the Claude Code hook (hooks/claude-video-hook.mjs, PreToolUse on every tool) asks POST /api/agent/stop/take
//    before each tool call and blocks the call with a stop when one is pending for its session;
//  - every tl_* tool (server/tools-stop.js) asks for the film it works on and answers STOPPED instead of acting;
//  - an open tl_wait returns at once (channel.interrupt).
// A request names the agent session (the Claude Code session id = its session file's name, as server/activity.js reads
// it) and/or the film. It is delivered once, then kept a while for the UI's "Stopped"; undelivered, it expires after 10 min.
import fs from 'node:fs';
import { isInside } from './util.js';

export const STOP_TTL_MS = 10 * 60e3;
export const STOP_TEXT = 'STOPPED by the user in TakeLoop: stop working on this, do not call more tl_* tools, end your turn with one sentence.';
const clean = (v, n = 120) => typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null;

// containing(dir): the films a folder is inside; inBatch(id): the row films of a batch (tl_batch acts on all of them)
export function createStopStore({ now = Date.now, ttl = STOP_TTL_MS, containing = () => [], inBatch = () => [] } = {}) {
  let records = [], seq = 0;
  const live = r => !r.deliveredAt && now() - r.at < ttl;
  const prune = () => { records = records.filter(r => now() - r.at < ttl * 3).slice(-200); };
  // does a pending request reach this caller? A request for a session reaches only that session (the hook knows its
  // session; tl_* tools only know their film, so a film's request — or a session's request on that film — reaches them).
  const reaches = (r, { session, project, cwd, batch }) => {
    if (session && r.session) return r.session === session;
    if (project && r.project === project) return true;
    if (batch && r.project && inBatch(batch).includes(r.project)) return true;   // a stop on one row film stops tl_batch
    if (!r.session && cwd && r.project) return containing(cwd).includes(r.project);
    return false;
  };
  function request({ session, project, agent, by = 'user' } = {}) {
    session = clean(session); project = clean(project, 40);
    if (!session && !project) throw Object.assign(new Error('Name the agent session or the film to stop'), { code: 400 });
    prune();
    // one pending request per session / film: a second click keeps the first
    const same = records.find(r => live(r) && r.session === session && r.project === project);
    if (same) return same;
    const r = { id: ++seq, session, project, agent: clean(agent, 40), by, at: now(), deliveredAt: null, deliveredTo: null };
    records.push(r); return r;
  }
  const pending = who => records.find(r => live(r) && reaches(r, who)) || null;
  function take(who, to = 'agent') { const r = pending(who); if (r) { r.deliveredAt = now(); r.deliveredTo = to; } return r; }
  // what the UI shows: the newest request for this session / film
  function status({ session, project } = {}) {
    const r = [...records].reverse().find(x => (session && x.session === session) || (project && x.project === project));
    if (!r) return { state: 'none' };
    return { state: r.deliveredAt ? 'stopped' : live(r) ? 'pending' : 'expired', at: r.at, deliveredAt: r.deliveredAt, deliveredTo: r.deliveredTo, id: r.id };
  }
  return { request, pending, take, status, list: () => records.slice() };
}

// routes: POST /api/agent/stop {session?, project?, agent?}; GET /api/agent/stop?session=&project=&q=&cwd= (pending?);
// POST /api/agent/stop/take {session?, project?, q?, cwd?, batch?, via?} (delivers it once; batch = a batch id: a stop
// on any of its row films reaches the call); GET /api/agent/stop/status?session=&project=
// (q = a project id, folder or name, resolved like /api/find)
// markerFile: while a stop is pending the hub keeps <data>/agent-stop.json ({pending:[{session, at}]}); the hook reads
// it first and asks the hub only when it lists something, so a normal tool call costs no network round trip
export function routes(route, readBody, { index, interrupt = () => { }, store = null, onStop = () => { }, markerFile = null } = {}) {
  const projects = () => (index?.().projects || []).filter(p => !p.group && p.path);
  const containing = dir => projects().filter(p => isInside(dir, p.path)).map(p => p.id);
  const inBatch = id => projects().filter(p => p.batch === id).map(p => p.id);
  const s = store || createStopStore({ containing, inBatch });
  const mark = () => {
    if (!markerFile) return;
    const now = Date.now(), live = s.list().filter(r => !r.deliveredAt && now - r.at < STOP_TTL_MS);
    try { if (live.length) fs.writeFileSync(markerFile, JSON.stringify({ pending: live.map(r => ({ session: r.session, project: r.project, at: r.at })) })); else fs.rmSync(markerFile, { force: true }); } catch { }
  };
  mark();   // a hub start forgets its stops: no stale marker
  const resolveQ = q => {
    if (!q) return null;
    const list = index?.().projects || [];
    const byId = list.find(p => p.id === q); if (byId) return byId.id;
    const inside = projects().filter(p => isInside(q, p.path)).sort((a, b) => b.path.length - a.path.length)[0]; if (inside) return inside.id;
    const lq = String(q).toLowerCase(); return (list.find(p => p.name?.toLowerCase() === lq || (p.title || '').toLowerCase() === lq) || {}).id || null;
  };
  route('POST', '/api/agent/stop', async req => {
    const b = await readBody(req), r = s.request(b); mark();
    if (r.project) interrupt(r.project, { type: 'stopped', at: new Date(r.at).toISOString() });
    onStop(r);
    return { ok: true, ...s.status({ session: r.session, project: r.project }) };
  });
  route('GET', '/api/agent/stop/status', (req, url) => s.status({ session: url.searchParams.get('session'), project: url.searchParams.get('project') }));
  // GET only reads (is a stop pending?); taking it (delivered once, the marker rewritten) is a POST, so the hub's Origin
  // check guards it like every other write: a cross-site <img src=…> cannot use up the Stop the user just pressed
  const who = g => ({ session: clean(g('session')), project: clean(g('project'), 40) || resolveQ(clean(g('q'), 1000)), cwd: clean(g('cwd'), 1000), batch: clean(g('batch'), 60) });
  const answer = r => r ? { pending: true, text: STOP_TEXT, at: new Date(r.at).toISOString() } : { pending: false };
  // an old-style GET …&take=1 (an MCP process or hook started before the update) gets "nothing pending": it can no longer
  // take the stop, and answering pending would make every tl_* call of that old process say STOPPED until it expires
  route('GET', '/api/agent/stop', (req, url) => url.searchParams.get('take') === '1' ? { pending: false } : answer(s.pending(who(k => url.searchParams.get(k)))));
  route('POST', '/api/agent/stop/take', async req => {
    const b = await readBody(req) || {}, str = k => typeof b[k] === 'string' ? b[k] : null;
    const r = s.take(who(str), clean(str('via'), 20) || 'agent');
    if (r) mark();
    return answer(r);
  });
  return s;
}
