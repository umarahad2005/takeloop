import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createNudge, nudgeText } from './nudge.js';
import { boundFilm, nudgeOutput, checkInbox, inboxMaybe } from '../hooks/claude-video-hook.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => { const d = path.join(ROOT, '.test-tmp', 'nudge-' + randomUUID()); fs.mkdirSync(d, { recursive: true }); return d; };

function setup(extra = {}) {
  const dir = tmp(), films = [{ id: 'f1', title: 'Film One', path: path.join(dir, 'f1') }, { id: 'f2', title: 'Film Two', path: path.join(dir, 'f2') }];
  const inbox = { f1: { count: 0, seq: 0 }, f2: { count: 0, seq: 0 } };
  let t = 1000;
  const n = createNudge({ file: path.join(dir, 'bind.json'), markerFile: path.join(dir, 'agent-inbox.json'), films: () => films, pendingOf: f => inbox[f.id], now: () => t, ...extra });
  return { dir, films, inbox, n, tick: ms => { t += ms; } };
}

test('a bound session is told once per inbox item; other sessions never', () => {
  const { n, inbox, dir } = setup();
  assert.equal(n.bind('s1', 'f1'), true);
  assert.equal(n.bind('s1', 'nope'), false);
  assert.deepEqual(n.take('s1'), []);
  inbox.f1 = { count: 1, seq: 3 }; n.mark();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'agent-inbox.json'), 'utf8')).sessions, ['s1']);
  assert.deepEqual(n.peek('s2'), []);   // never by folder or guess: s2 is not bound
  const got = n.take('s1');
  assert.equal(got.length, 1); assert.equal(got[0].id, 'f1'); assert.equal(got[0].count, 1);
  assert.deepEqual(n.take('s1'), []);   // told once
  assert.equal(fs.existsSync(path.join(dir, 'agent-inbox.json')), false);   // nothing left to tell: no marker
  inbox.f1 = { count: 2, seq: 4 };   // a newer item: told again
  assert.equal(n.take('s1')[0].count, 2);
});

test('the activity film binds too; a stopped session or an open tl_wait is never nudged; bindings persist and expire', () => {
  let stopped = false, waiting = false;
  const { n, inbox, dir, tick } = setup({ activityFilm: s => s === 'a1' ? 'f2' : null, activitySessions: () => ['a1'], stopped: () => stopped, waiting: () => waiting });
  inbox.f2 = { count: 1, seq: 1 };
  stopped = true; assert.deepEqual(n.peek('a1'), []);
  stopped = false; waiting = true; assert.deepEqual(n.peek('a1'), []);
  waiting = false; assert.equal(n.peek('a1')[0].id, 'f2');
  n.bind('s9', 'f1');
  const again = createNudge({ file: path.join(dir, 'bind.json'), films: () => [{ id: 'f1', path: dir }], pendingOf: () => ({ count: 1, seq: 1 }), now: () => 1000 });
  assert.equal(again.peek('s9').length, 1);
  tick(25 * 3600e3); n.bind('other', 'f2');   // a day later the old binding is gone
  assert.equal(n.bindings().s9, undefined);
});

test('nudgeText names the film, tl_wait and the CLI fallback', () => {
  const t = nudgeText([{ id: 'f1', title: 'A', path: 'D:/films/a', count: 2, seq: 2 }], 'node "X/cli.js"');
  assert.match(t, /2 new items on the film "A"/); assert.match(t, /tl_wait\(\{project: "D:\/films\/a"\}\)/); assert.match(t, /node "X\/cli\.js" tl_wait/);
  assert.equal(nudgeText([]), null);
});

test('hook: the film a tl_* call names (MCP and CLI), and the answers per event', () => {
  assert.equal(boundFilm({ tool_name: 'mcp__takeloop__tl_live', tool_input: { project: ' D:/f ' } }), 'D:/f');
  assert.equal(boundFilm({ tool_name: 'mcp__takeloop__tl_workspace', tool_input: {} }), null);
  assert.equal(boundFilm({ tool_name: 'mcp__other__tl_live', tool_input: { project: 'x' } }), null);
  assert.equal(boundFilm({ tool_name: 'Bash', tool_input: { command: 'node "D:/t/server/cli.js" tl_live "{\\"project\\":\\"D:/films/a b\\"}"' } }), 'D:/films/a b');
  assert.equal(boundFilm({ tool_name: 'PowerShell', tool_input: { command: `node cli.js tl_live '{"project":"C:\\\\films\\\\f"}'` } }), 'C:\\films\\f');
  assert.equal(boundFilm({ tool_name: 'Bash', tool_input: { command: 'echo project: x' } }), null);
  assert.deepEqual(nudgeOutput('Stop', 'go'), { decision: 'block', reason: 'go' });
  assert.deepEqual(nudgeOutput('UserPromptSubmit', 'go'), { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'go' } });
  assert.equal(nudgeOutput('PreToolUse', 'go'), null); assert.equal(nudgeOutput('Stop', null), null);
});

test('hook: no marker for the session = no request; stop_hook_active never blocks again; the hub answer is printed', async () => {
  const dir = tmp(), env = { TAKELOOP_DATA_DIR: dir, TAKELOOP_PORT: '7797' };
  let calls = 0; const fetchFn = async (url, o) => { calls++; assert.match(url, /:7797\/api\/agent\/inbox\/take$/); assert.equal(JSON.parse(o.body).session, 's1'); return { ok: true, json: async () => ({ text: 'call tl_wait' }) }; };
  const p = { hook_event_name: 'Stop', session_id: 's1' };
  assert.equal(await checkInbox(p, { env, fetchFn }), null); assert.equal(calls, 0);   // no marker file
  fs.writeFileSync(path.join(dir, 'agent-inbox.json'), JSON.stringify({ sessions: ['s2'] }));
  assert.equal(inboxMaybe('s1', env), false); assert.equal(await checkInbox(p, { env, fetchFn }), null); assert.equal(calls, 0);
  fs.writeFileSync(path.join(dir, 'agent-inbox.json'), JSON.stringify({ sessions: ['s1'] }));
  assert.equal(await checkInbox({ ...p, stop_hook_active: true }, { env, fetchFn }), null); assert.equal(calls, 0);
  assert.deepEqual(await checkInbox(p, { env, fetchFn }), { decision: 'block', reason: 'call tl_wait' });
  assert.deepEqual(await checkInbox({ hook_event_name: 'PostToolUse', session_id: 's1' }, { env, fetchFn }), { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'call tl_wait' } });
  assert.equal(await checkInbox(p, { env, fetchFn: async () => { throw new Error('no hub'); } }), null);   // no hub: never block
});
