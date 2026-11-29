import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createStopStore, routes, STOP_TEXT, STOP_TTL_MS } from './stop.js';
import * as channel from './channel.js';
import { guardTools, takeStop } from './tools-stop.js';

test('stop store: needs a session or a film, is delivered once, expires after 10 minutes', () => {
  let t = 1e12; const s = createStopStore({ now: () => t });
  assert.throws(() => s.request({}), /session or the film/);
  assert.deepEqual(s.status({ session: 'a' }), { state: 'none' });
  const r = s.request({ session: 'sess-1', project: 'p1' });
  assert.equal(s.request({ session: 'sess-1', project: 'p1' }).id, r.id, 'a second click keeps the first request');
  assert.equal(s.status({ session: 'sess-1' }).state, 'pending');
  assert.equal(s.pending({ session: 'sess-1' }).id, r.id);
  assert.equal(s.take({ session: 'sess-1' }, 'hook').id, r.id);
  assert.equal(s.take({ session: 'sess-1' }), null, 'only once');
  assert.equal(s.status({ project: 'p1' }).state, 'stopped'); assert.equal(s.status({ project: 'p1' }).deliveredTo, 'hook');
  s.request({ project: 'p2' }); t += STOP_TTL_MS + 1;
  assert.equal(s.pending({ project: 'p2' }), null); assert.equal(s.status({ project: 'p2' }).state, 'expired');
});

test('who a stop reaches: a session stop only that session (or its film for tools that only know the film); a film stop the film and sessions working inside it', () => {
  const s = createStopStore({ containing: dir => dir.startsWith('/films/p1') ? ['p1'] : [] });
  s.request({ session: 'A', project: 'p1' });
  assert.equal(s.pending({ session: 'B', cwd: '/films/p1' }), null, 'another session in the same film is not stopped by the hook');
  assert.ok(s.pending({ project: 'p1' }), 'a tl_* tool on that film (no session known) is');
  assert.ok(s.pending({ session: 'A' }));
  const f = createStopStore({ containing: dir => dir.startsWith('/films/p2') ? ['p2'] : [] });
  f.request({ project: 'p2' });
  assert.ok(f.pending({ session: 'X', cwd: '/films/p2/src' }), 'a film stop reaches a session working inside the film');
  assert.equal(f.pending({ session: 'X', cwd: '/elsewhere' }), null);
});

test('routes: POST records and interrupts the film\'s open waits; POST take delivers once (GET only reads); status follows', async () => {
  const table = {}, interrupted = [], stops = [];
  const dir = path.resolve('.test-tmp', 'stop-' + randomUUID()); fs.mkdirSync(dir, { recursive: true });
  const markerFile = path.join(dir, 'agent-stop.json'); fs.writeFileSync(markerFile, '{"pending":[{"session":"stale","at":1}]}');
  routes((m, p, fn) => { table[m + ' ' + p] = fn; }, async req => req.body, { markerFile, index: () => ({ projects: [{ id: 'p1', name: 'Film', path: path.resolve('/films/f') }] }), interrupt: (id, item) => interrupted.push([id, item.type]), onStop: r => stops.push(r.session) });
  assert.equal(fs.existsSync(markerFile), false, 'a hub start clears a stale marker');
  const url = q => ({ searchParams: new URLSearchParams(q) });
  assert.equal((await table['POST /api/agent/stop']({ body: { session: 'S1', project: 'p1' } })).state, 'pending');
  assert.equal(JSON.parse(fs.readFileSync(markerFile, 'utf8')).pending[0].session, 'S1', 'the hook reads this before asking');
  assert.deepEqual(interrupted, [['p1', 'stopped']]); assert.deepEqual(stops, ['S1']);
  assert.equal(table['GET /api/agent/stop'](null, url('q=Film')).pending, true, 'a project by name, like /api/find');
  // an old-style GET …&take=1 (a cross-site <img>, or a process from before the update) takes nothing and reads nothing
  assert.equal(table['GET /api/agent/stop'](null, url('session=S1&take=1&via=hook')).pending, false);
  assert.equal(table['GET /api/agent/stop'](null, url('session=S1')).pending, true, 'GET never delivers');
  assert.equal(fs.existsSync(markerFile), true);
  const got = await table['POST /api/agent/stop/take']({ body: { session: 'S1', via: 'hook' } });
  assert.equal(got.pending, true); assert.equal(got.text, STOP_TEXT); assert.equal(fs.existsSync(markerFile), false, 'delivered: marker gone');
  assert.equal((await table['POST /api/agent/stop/take']({ body: { session: 'S1' } })).pending, false);
  assert.equal(table['GET /api/agent/stop/status'](null, url('session=S1')).state, 'stopped');
  await assert.rejects(async () => table['POST /api/agent/stop']({ body: {} }), /session or the film/);
});

test('channel: an open tl_wait long-poll returns at once with the stop item', async () => {
  const dir = path.resolve('.test-tmp', 'stop-film-' + randomUUID()); fs.mkdirSync(dir, { recursive: true });
  const p = { id: 'f' + randomUUID().slice(0, 8), path: dir, name: 'f' };
  const got = new Promise(resolve => channel.wait(() => p, p.id, { seconds: 30, agent: 'Claude Code' }, resolve));
  assert.ok(channel.waitingOn(p.id));
  channel.interrupt(p.id, { type: 'stopped', at: 'now' });
  const items = await got; assert.deepEqual(items, [{ type: 'stopped', at: 'now' }]);
});

test('tool guard: a pending stop answers STOPPED instead of running the tool (once); tl_job still answers; no hub never blocks', async () => {
  let pending = true; const calls = [];
  const call = async (m, u, b) => { calls.push([m, u, b]); if (u !== '/api/agent/stop/take') throw new Error('unexpected'); const r = { pending }; pending = false; return r; };
  const ran = [];
  const tools = guardTools({ tl_live: { run: async () => { ran.push('live'); return 'opened'; } }, tl_job: { run: async () => { ran.push('job'); return 'state: running'; } } }, call, { env: {} });
  assert.equal(await tools.tl_job.run({}), 'state: running');
  assert.equal(await tools.tl_live.run({ project: 'C:/films/a' }), STOP_TEXT); assert.deepEqual(ran, ['job']);
  assert.deepEqual(calls[0], ['POST', '/api/agent/stop/take', { via: 'tool', q: 'C:/films/a' }]);
  assert.equal(await tools.tl_live.run({ project: 'C:/films/a' }), 'opened');
  assert.equal(await takeStop(async () => { throw new Error('ECONNREFUSED'); }, 'x'), false);
});

test('tl_wait against a hub: the long-poll ends with the stop item → STOPPED, and the stop is taken', async () => {
  const taken = []; let stopNow = false;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), send = j => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(j)); };
    if (u.pathname === '/api/ping') return send({ ok: true, app: 'takeloop', pid: 1 });
    if (u.pathname === '/api/find') return send({ id: 'p1', title: 'Film', path: '/films/f', notes: [] });
    if (u.pathname === '/api/agent/stop/take' && req.method === 'POST') { let t = ''; req.on('data', d => t += d); req.on('end', () => { taken.push(JSON.parse(t || '{}').via); const r = { pending: stopNow }; stopNow = false; send(r); }); return; }
    if (u.pathname === '/api/project/p1/wait') { stopNow = true; return setTimeout(() => send({ items: [{ type: 'stopped' }] }), 50); }
    res.statusCode = 404; send({ error: 'no' });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const before = process.env.TAKELOOP_PORT; process.env.TAKELOOP_PORT = String(server.address().port);
  try {
    const { TOOLS } = await import('./tools.js?stoptest');
    assert.equal(await TOOLS.tl_wait.run({ project: 'p1', seconds: 10 }), STOP_TEXT);
    assert.deepEqual(taken, ['tool', 'tool'], 'the guard looked first (nothing pending), the stopped wait took the stop');
  } finally { server.close(); if (before == null) delete process.env.TAKELOOP_PORT; else process.env.TAKELOOP_PORT = before; }
});

test('tl_batch: a film-scoped stop on one of the batch\'s row films (Codex, OpenCode, an unknown session) answers STOPPED', async () => {
  const { z } = await import('zod');
  const { batchTools } = await import('./tools-batch.js');
  const table = {};
  const films = path.resolve('/films/ten-rows');
  routes((m, p, fn) => { table[m + ' ' + p] = fn; }, async req => req.body, { index: () => ({ projects: [
    { id: 'row1', name: 'r1', path: path.join(films, 'r1'), batch: 'ten-rows' }, { id: 'row2', name: 'r2', path: path.join(films, 'r2'), batch: 'ten-rows' },
    { id: 'other', name: 'o', path: path.resolve('/films/other') }] }) });
  const queued = [];
  const call = async (m, u, b) => { if (u === '/api/agent/stop/take') return table['POST /api/agent/stop/take']({ body: b }); queued.push(u); return { batch: 'ten-rows', queued: ['r1'], jobs: 1, skipped: [] }; };
  const tools = guardTools(batchTools({ call, z }), call, { env: {} });
  await table['POST /api/agent/stop']({ body: { project: 'other', agent: 'codex' } });
  assert.notEqual(await tools.tl_batch.run({ action: 'render', batch: 'ten-rows', rows: ['r1'] }), STOP_TEXT, 'a stop on a film outside the batch does not');
  await table['POST /api/agent/stop']({ body: { project: 'row2', agent: 'codex' } });
  assert.equal(await tools.tl_batch.run({ action: 'render', batch: 'Ten-Rows', rows: ['r1', 'r2', 'r3'] }), STOP_TEXT);
  assert.equal(queued.length, 1, 'nothing more was queued');
  assert.equal(table['GET /api/agent/stop/status'](null, { searchParams: new URLSearchParams('project=row2') }).state, 'stopped');
});
