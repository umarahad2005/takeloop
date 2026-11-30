// E3 time and cost per film: agent time, render minutes, disk use, assets and sounds, review rounds and notes. Shown as
// the "Time and cost" card on Film details and exported as CSV (one film, or every film from the Films page).
// Agent time comes from the activity reader's derived facts only (server/activity.js: session id, film, when the current
// turn started and ended; never prompt text). That reader keeps only the current turn of recent sessions, so each turn
// it sees end is added to a small ledger (data/film-stats.json, keyed by agent, session and turn start, so a turn is
// counted once). Agent time therefore counts the turns TakeLoop saw while it watched the agents (Settings → Show agent
// activity on, a TakeLoop window open); turns from before that are not in it. A turn still running is shown apart.
// The time a turn spent waiting for the user (tl_wait long-polls while they watch the film and write notes; a question
// tool) is not agent work: the reader's waitSec per turn is subtracted. Turns recorded before that field existed, and a
// tl_wait run through the command line (cli.js in a shell) instead of the tool, still count whole.
// Render minutes: every finished render job is added to the same ledger (jobs.json keeps only the last 200 jobs); jobs
// still in jobs.json and missing from the ledger are counted too.
// Reading is cheap: the ledger and the film's own small JSON files, the scan's sizes, a 15 s cache per film. No
// transcript is read on a request.
import fs from 'node:fs';
import path from 'node:path';

const MAX_TURNS = 20000, MAX_RENDERS = 20000, CACHE_MS = 15e3;
const readJ = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

export function createFilmStats({ file, now = () => Date.now() }) {
  let led = null, dirty = false, timer = null;
  const load = () => {
    if (led) return led;
    const j = readJ(file, null);
    led = { version: 1, turns: j?.turns && typeof j.turns === 'object' ? j.turns : {}, renders: j?.renders && typeof j.renders === 'object' ? j.renders : {} };
    return led;
  };
  const running = new Map();   // session key → { film, start, at } (a turn not ended yet)
  function flush() {
    clearTimeout(timer); timer = null; if (!dirty) return;
    dirty = false; byFilm = null;   // pruning below may drop entries
    const L = load();
    for (const [k, n] of [['turns', MAX_TURNS], ['renders', MAX_RENDERS]]) { const ks = Object.keys(L[k]); if (ks.length > n) for (const x of ks.sort((a, b) => (L[k][a].end || L[k][a].at || 0) - (L[k][b].end || L[k][b].at || 0)).slice(0, ks.length - n)) delete L[k][x]; }
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); const t = file + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(L)); fs.renameSync(t, file); } catch (e) { console.error('[film-stats]', e.message); }
  }
  const later = () => { dirty = true; cache.clear(); byFilm = null; if (!timer) timer = setTimeout(flush, 2000); timer.unref?.(); };
  const cache = new Map();
  // the ledger grouped by film once (rebuilt after a change), so the CSV of every film does not walk 40 000 entries per film
  let byFilm = null;
  function grouped() {
    if (byFilm) return byFilm;
    const L = load(), m = new Map(), at = id => { let e = m.get(id); if (!e) m.set(id, e = { turns: [], sessions: new Set(), renders: [] }); return e; };
    for (const [k, t] of Object.entries(L.turns)) { if (!t?.film) continue; const e = at(t.film); e.turns.push(t); e.sessions.add(k.split(':').slice(0, 2).join(':')); }
    for (const [id, r] of Object.entries(L.renders)) if (r?.film) at(r.film).renders.push([id, r]);
    return (byFilm = m);
  }

  // the activity reader's sessions (derived facts) after a poll: ended turns go into the ledger once
  function noteSessions(sessions) {
    const L = load(), seen = new Set();
    for (const s of sessions || []) {
      if (!s?.film?.id || !s.turnStartedAt) continue;
      const k = `${s.agent}:${s.id}:${s.turnStartedAt}`;
      if (s.endedAt && s.endedAt > s.turnStartedAt) {
        running.delete(`${s.agent}:${s.id}`);
        const cur = L.turns[k];
        const wait = Math.max(0, Math.round(+s.waitSec || 0));
        if (!cur || cur.end !== s.endedAt || cur.film !== s.film.id || (cur.wait || 0) !== wait) { L.turns[k] = { film: s.film.id, start: s.turnStartedAt, end: s.endedAt, agent: s.agent, ...(wait ? { wait } : {}) }; later(); }
      } else if (s.state === 'working' || s.state === 'waiting') {
        // a running turn: its agent time up to this poll, less the time it waited for the user so far
        running.set(`${s.agent}:${s.id}`, { film: s.film.id, start: s.turnStartedAt, at: now(), wait: Math.max(0, +s.waitSec || 0), waiting: s.state === 'waiting' || !!s.inWait });
        seen.add(`${s.agent}:${s.id}`);
      }
    }
    // a running turn not seen for 15 minutes is forgotten (its end, when seen, lands in the ledger)
    for (const [k, r] of running) if (!seen.has(k) && now() - r.at > 15 * 60e3) running.delete(k);
  }
  // a finished render (jobs.onJob 'done')
  function noteJob(job) {
    if (!job?.id || !job.project || job.state !== 'done') return;
    const sec = +job.durationSec || (Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000;
    if (!(sec > 0)) return;
    const L = load(); if (L.renders[job.id]) return;
    L.renders[job.id] = { film: job.project, sec: Math.round(sec), at: Date.parse(job.finishedAt) || now(), mode: job.mode || null };
    later();
  }

  // one film's numbers. ctx: { jobs: [...] (jobs.list()), notes: [...], versions: [...], metaDir, brand } or a function that
  // returns it, called only when the 15 s cache has no answer (then nothing of the film is read for a cached one);
  // opts.fresh skips the cache (an object ctx may carry fresh too)
  function stats(p, ctx0 = {}, opts = {}) {
    const c = cache.get(p.id);
    if (c && now() - c.at < CACHE_MS && !(opts.fresh || ctx0?.fresh)) return c.v;
    const ctx = (typeof ctx0 === 'function' ? ctx0() : ctx0) || {};
    const G = grouped().get(p.id) || { turns: [], sessions: new Set(), renders: [] };
    const turns = G.turns;
    const agentSec = Math.round(turns.reduce((s, t) => s + Math.max(0, (t.end - t.start) / 1000 - (+t.wait || 0)), 0));
    const waitSec = Math.round(turns.reduce((s, t) => s + Math.min(Math.max(0, (t.end - t.start) / 1000), +t.wait || 0), 0));
    const run = [...running.values()].filter(r => r.film === p.id);
    // a turn waiting for the user right now stops at the last poll (its wait so far is subtracted); a working one runs on
    const runningSec = Math.round(run.reduce((s, r) => s + Math.max(0, ((r.waiting ? r.at : now()) - r.start) / 1000 - r.wait), 0));
    const renders = G.renders;
    const inLedger = new Set(renders.map(([id]) => id));
    const extra = (ctx.jobs || []).filter(j => j.project === p.id && j.state === 'done' && !inLedger.has(j.id) && (+j.durationSec > 0));
    const renderSec = Math.round(renders.reduce((s, [, r]) => s + r.sec, 0) + extra.reduce((s, j) => s + +j.durationSec, 0));
    const meta = ctx.metaDir ? ctx.metaDir(p) : null;
    const src = meta ? readJ(path.join(meta, 'sources.json'), null) : null;
    const srcList = Array.isArray(src) ? src : Array.isArray(src?.sources) ? src.sources : [];
    const used = meta ? readJ(path.join(meta, 'assets.json'), null) : null;
    // uses whose copy is still in the film folder (as tl_check counts them)
    const assets = Array.isArray(used?.used) ? used.used.filter(u => u && (!p.path || typeof u.file !== 'string' || fs.existsSync(path.join(p.path, ...u.file.split('/'))))).length : 0;
    const sounds = srcList.filter(s => s && s.kind === 'sound').length;
    const notes = ctx.notes || [];
    const rounds = new Set(notes.map(n => n.sentAt).filter(Boolean)).size;
    const outputs = (p.outputs || []).reduce((s, o) => s + (+o.size || 0), 0);
    const v = {
      film: p.id, title: p.title || p.name, brand: ctx.brand || null,
      agent: { sec: agentSec, waitSec, turns: turns.length, sessions: G.sessions.size, runningSec, since: turns.length ? Math.min(...turns.map(t => t.start)) : null },
      render: { sec: renderSec, count: renders.length + extra.length },
      disk: { film: +(p.sizes?.total || 0), videos: outputs },
      assets, sounds,
      notes: noteCounts(notes),
      // versions: the videos registered (a file registered again counts once, as the Versions list shows it)
      rounds, versions: new Set((ctx.versions || []).map((x, i) => (x?.file ? String(x.file).replaceAll('\\', '/').toLowerCase() : '#' + i))).size || (p.outputs || []).filter(o => o.role === 'final').length,
      at: new Date(now()).toISOString(),
    };
    cache.set(p.id, { at: now(), v });
    return v;
  }
  return { noteSessions, noteJob, stats, flush, ledger: load };
}

// the notes by where they stand; open + withAgent + fixed + closed always adds up to total: closed = approved by the
// user, fixed = the agent says it is fixed and the user has not approved it yet, withAgent = sent and being worked on,
// open = everything else (open, reopened, a status TakeLoop does not know)
export function noteCounts(notes = []) {
  const n = st => notes.filter(x => x?.status === st).length;
  const withAgent = n('claude'), fixed = n('fixed'), closed = n('approved');
  return { total: notes.length, open: notes.length - withAgent - fixed - closed, withAgent, fixed, closed, external: notes.filter(x => x?.external).length };
}

// ---------- CSV
export const CSV_HEAD = ['film', 'title', 'brand', 'agent_minutes', 'agent_turns', 'agent_sessions', 'render_minutes', 'renders', 'film_folder_mb', 'videos_mb', 'assets', 'sounds', 'notes', 'notes_open', 'notes_closed', 'notes_external', 'review_rounds', 'versions', 'notes_with_agent', 'notes_fixed'];
// a cell: quoted when needed; a value starting with = + - @ (or a tab / return) gets a leading ' so a spreadsheet never runs it as a formula
export function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const mb = b => (b / 1048576).toFixed(1), min = s => (s / 60).toFixed(1);
export const csvRow = st => [st.film, st.title, st.brand || '', min(st.agent.sec), st.agent.turns, st.agent.sessions || 0, min(st.render.sec), st.render.count, mb(st.disk.film), mb(st.disk.videos), st.assets, st.sounds, st.notes.total, st.notes.open, st.notes.closed, st.notes.external, st.rounds, st.versions, st.notes.withAgent || 0, st.notes.fixed || 0];
export const toCsv = list => [CSV_HEAD, ...list.map(csvRow)].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
