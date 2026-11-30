import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFilmStats, toCsv, csvCell, CSV_HEAD, noteCounts } from './film-stats.js';
import { NOTE_STATUSES, noteSplit } from '../ui/values.js';
import { createStyleMemory, themesOf, summarise, styleMd, settleReply, isSettleReply } from './style-memory.js';

const root = path.resolve(import.meta.dirname, '..');
const scratch = name => { const d = path.join(root, '.test-tmp', 'film-stats', name + '-' + process.pid + '-' + Math.random().toString(36).slice(2, 7)); fs.mkdirSync(d, { recursive: true }); return d; };

test('agent time: each ended turn of a session bound to the film is counted once; running turns apart', () => {
  const dir = scratch('turns'); let t = 1_000_000;
  const s = createFilmStats({ file: path.join(dir, 'film-stats.json'), now: () => t });
  const film = { id: 'f1', title: 'Film', sizes: { total: 5 * 1048576 }, outputs: [{ size: 1048576 }] };
  const sess = (over) => ({ agent: 'claude', id: 's1', film: { id: 'f1' }, state: 'idle', turnStartedAt: 100_000, endedAt: 160_000, ...over });
  s.noteSessions([sess()]);
  s.noteSessions([sess()]);   // the same turn again: counted once
  s.noteSessions([sess({ turnStartedAt: 200_000, endedAt: 290_000 })]);
  s.noteSessions([sess({ id: 's2', film: { id: 'other' } })]);
  s.noteSessions([sess({ id: 's3', state: 'working', turnStartedAt: t - 30_000, endedAt: null })]);
  const st = s.stats(film, { fresh: true });
  assert.equal(st.agent.sec, 150); assert.equal(st.agent.turns, 2); assert.equal(st.agent.sessions, 1); assert.equal(st.agent.runningSec, 30);
  s.flush();
  const again = createFilmStats({ file: path.join(dir, 'film-stats.json'), now: () => t });
  assert.equal(again.stats(film).agent.sec, 150, 'the ledger survives a restart');
});

test('render minutes from finished jobs (ledger + jobs.json), notes, rounds, assets, sounds, disk', () => {
  const dir = scratch('render'), meta = path.join(dir, 'meta');
  fs.mkdirSync(meta, { recursive: true });
  fs.writeFileSync(path.join(meta, 'sources.json'), JSON.stringify([{ kind: 'sound', file: 'a.wav' }, { kind: 'asset', file: 'b.png' }, { synthetic: true }]));
  fs.writeFileSync(path.join(meta, 'assets.json'), JSON.stringify({ version: 1, used: [{ id: 'a-1' }, { id: 'a-2' }] }));
  const s = createFilmStats({ file: path.join(dir, 'film-stats.json') });
  s.noteJob({ id: 'j1', project: 'f1', state: 'done', durationSec: 120, finishedAt: new Date().toISOString() });
  s.noteJob({ id: 'j1', project: 'f1', state: 'done', durationSec: 120 });
  s.noteJob({ id: 'j2', project: 'f1', state: 'failed', durationSec: 50 });
  const jobs = [{ id: 'j1', project: 'f1', state: 'done', durationSec: 120 }, { id: 'j3', project: 'f1', state: 'done', durationSec: 60 }];
  const notes = [{ status: 'open', sentAt: 'a' }, { status: 'approved', sentAt: 'a' }, { status: 'approved', sentAt: 'b', external: { name: 'x' } }, { status: 'fixed' }];
  const st = s.stats({ id: 'f1', title: 'Film, "quoted"', sizes: { total: 2097152 }, outputs: [{ size: 1048576 }, { size: 1048576 }] }, { jobs, notes, versions: [{}, {}], metaDir: () => meta, brand: 'acme' });
  assert.equal(st.render.sec, 180); assert.equal(st.render.count, 2);
  assert.equal(st.assets, 2); assert.equal(st.sounds, 1);
  // a use whose copy was removed from the film folder no longer counts
  const fdir = path.join(dir, 'film'); fs.mkdirSync(path.join(fdir, 'assets'), { recursive: true }); fs.writeFileSync(path.join(fdir, 'assets', 'kept.png'), 'x');
  fs.writeFileSync(path.join(meta, 'assets.json'), JSON.stringify({ version: 1, used: [{ id: 'a-1', file: 'assets/kept.png' }, { id: 'a-2', file: 'assets/gone.png' }] }));
  assert.equal(s.stats({ id: 'f2', path: fdir }, { metaDir: () => meta }).assets, 1);
  assert.deepEqual(st.notes, { total: 4, open: 1, withAgent: 0, fixed: 1, closed: 2, external: 1 });
  assert.equal(st.rounds, 2); assert.equal(st.versions, 2);
  // a file registered again counts once (the Versions list shows one row for it), whatever the slashes or case
  const again = [{ v: 1, file: 'render/a_v1.mp4' }, { v: 2, file: 'render\\a_v2.mp4' }, { v: 3, file: 'Out/Final.mp4' }, { v: 4, file: 'render/A_v2.mp4' }];
  assert.equal(s.stats({ id: 'f3', outputs: [] }, { versions: again, metaDir: () => meta }).versions, 3);
  const csv = toCsv([st]);
  const [head, row] = csv.trim().split('\r\n');
  assert.equal(head, CSV_HEAD.join(','));
  assert.match(row, /^f1,"Film, ""quoted""",acme,0\.0,0,0,3\.0,2,2\.0,2\.0,2,1,4,1,2,1,2,2,0,1$/);
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('-3.5'), '-3.5');
  assert.equal(csvCell('@cmd'), "'@cmd");
});

test('style memory: themes and directions are counted from the user\'s closed notes', () => {
  assert.deepEqual(themesOf('Make the title bigger please').map(t => [t.id, t.dir]), [['text-size', 'bigger']]);
  assert.deepEqual(themesOf('too much animation, calmer').map(t => [t.id, t.dir]), [['motion', 'less']]);
  assert.ok(themesOf('Music is too loud').some(t => t.id === 'audio' && t.dir === 'quieter'));
  assert.deepEqual(themesOf('nice'), []);
  const lines = ['Text too small', 'make the headline bigger', 'title bigger', 'less motion please', 'too much zoom animation', 'music too loud', 'great'].map((text, i) => ({ text, filmTitle: 'F' + i }));
  const { themes, loose } = summarise(lines);
  assert.equal(themes[0].id, 'text-size'); assert.equal(themes[0].count, 3); assert.deepEqual(themes[0].dirs, [['bigger', 3]]);
  assert.equal(themes.find(t => t.id === 'motion').count, 2);
  assert.equal(loose.length, 1);
  const md = styleMd(lines, { now: new Date('2026-11-29T00:00:00Z') });
  assert.match(md, /## Repeated themes/); assert.match(md, /\*\*Text size\*\*: bigger ×3/); assert.match(md, /\*\*Motion amount\*\*: less ×2/);
  assert.match(md, /## Seen once[\s\S]*Audio level/);
});

test('style memory keeps closed notes per film, skips external reviewers, writes STYLE.md per brand, edits and deletes', () => {
  const dir = scratch('style'); let on = true;
  const m = createStyleMemory({ file: path.join(dir, 'style-memory.json'), styleDir: path.join(dir, 'style'), enabled: () => on, now: () => new Date('2026-11-29T00:00:00Z') });
  const p = { id: 'f1', title: 'Film one' }, q = { id: 'f2', title: 'Film two' };
  assert.equal(m.record(p, [{ id: 1, text: 'title bigger', reply: 'raised to 96 px', status: 'approved' }, { id: 2, text: 'From reviewer X (external, imported): text bigger', external: { name: 'X' } }, { id: 3, text: '' }], 'acme'), 1);
  m.record(p, [{ id: 1, text: 'title bigger', reply: 'again' }], 'acme');   // approved again: one line
  m.record(q, [{ id: 1, text: 'text too small' }, { id: 2, text: 'less motion' }], null);
  const lines = m.list();
  assert.equal(lines.length, 3);
  assert.ok(!lines.some(l => /external/.test(l.text)), 'external reviewer text is never kept');
  assert.equal(lines.find(l => l.film === 'f1').reply, 'again');
  const general = fs.readFileSync(path.join(dir, 'style', 'STYLE.md'), 'utf8');
  assert.match(general, /Text size\*\*: bigger ×2/);
  const acme = fs.readFileSync(path.join(dir, 'style', 'acme', 'STYLE.md'), 'utf8');
  assert.match(acme, /brand acme/); assert.match(acme, /1 closed review note/);
  assert.equal(m.styleText('acme').file, path.join(dir, 'style', 'acme', 'STYLE.md'));
  assert.equal(m.styleText('nobrand').file, path.join(dir, 'style', 'STYLE.md'));
  assert.ok(m.styleText(null, 120).text.length <= 122);
  const id = lines.find(l => l.text === 'less motion').id;
  m.update(id, 'much less motion'); assert.equal(m.list().find(l => l.id === id).text, 'much less motion');
  m.record(q, [{ id: 2, text: 'less motion' }]);   // an edited line keeps the user's edit
  assert.equal(m.list().find(l => l.id === id).text, 'much less motion');
  m.remove(id); assert.equal(m.list().length, 2);
  assert.throws(() => m.remove(id), /No such/);
  on = false;
  assert.equal(m.record(q, [{ id: 9, text: 'text bigger' }]), 0, 'switched off: nothing kept');
});

test('stats: the film\'s files are read only on a cache miss, and the ledger is grouped by film once', () => {
  const dir = scratch('lazy'); let t = 5_000_000;
  const s = createFilmStats({ file: path.join(dir, 'film-stats.json'), now: () => t });
  for (let i = 0; i < 300; i++) s.noteSessions([{ agent: 'claude', id: 's' + (i % 7), film: { id: 'f' + (i % 3) }, state: 'idle', turnStartedAt: 1000 * (i + 1), endedAt: 1000 * (i + 1) + 500 }]);
  for (let i = 0; i < 30; i++) s.noteJob({ id: 'j' + i, project: 'f' + (i % 3), state: 'done', durationSec: 10, finishedAt: new Date(t).toISOString() });
  let reads = 0; const ctx = () => { reads++; return { jobs: [], notes: [] }; };
  const a = s.stats({ id: 'f0' }, ctx), b = s.stats({ id: 'f1' }, ctx);
  assert.equal(reads, 2);
  assert.deepEqual([a.agent.turns, a.render.count, a.render.sec, b.agent.turns], [100, 10, 100, 100]);
  assert.equal(a.agent.sessions, 7);
  s.stats({ id: 'f0' }, ctx); assert.equal(reads, 2, 'cached: ctx not called');
  s.stats({ id: 'f0' }, ctx, { fresh: true }); assert.equal(reads, 3, 'fresh: called');
  // a new turn: the grouping is rebuilt and the cache cleared
  s.noteSessions([{ agent: 'codex', id: 'x', film: { id: 'f0' }, state: 'idle', turnStartedAt: 900_000, endedAt: 960_000 }]);
  const c = s.stats({ id: 'f0' }, ctx);
  assert.equal(reads, 4); assert.equal(c.agent.turns, 101); assert.equal(c.agent.sessions, 8);
});

test('style memory: STYLE.md is written whole (no temporary file left, never a half file)', () => {
  const dir = scratch('style-atomic');
  const m = createStyleMemory({ file: path.join(dir, 'style-memory.json'), styleDir: path.join(dir, 'style'), now: () => new Date('2026-11-29T00:00:00Z') });
  m.record({ id: 'f1', title: 'F' }, [{ id: 1, text: 'title bigger' }], 'acme');
  const left = d => fs.readdirSync(d, { recursive: true }).filter(n => /\.tmp$/.test(String(n)));
  assert.deepEqual(left(path.join(dir, 'style')), []);
  assert.match(fs.readFileSync(path.join(dir, 'style', 'acme', 'STYLE.md'), 'utf8'), /^# Style memory — brand acme/);
  // a reader in the middle of a rebuild: the file is replaced by rename, so it is the old or the new text, never empty
  const f = path.join(dir, 'style', 'STYLE.md'), origWrite = fs.writeFileSync, seen = [];
  fs.writeFileSync = function (file, ...rest) { const r = origWrite.call(this, file, ...rest); if (String(file).endsWith('.tmp')) try { seen.push(fs.readFileSync(f, 'utf8').length); } catch { seen.push(-1); } return r; };
  try { m.rebuild(); } finally { fs.writeFileSync = origWrite; }
  assert.ok(seen.length && seen.every(n => n > 0), 'STYLE.md is never truncated while it is rewritten');
});

test('agent time leaves out the time a turn waited for the user in tl_wait (ended and running turns)', () => {
  const dir = scratch('wait'); let t = 10_000_000;
  const s = createFilmStats({ file: path.join(dir, 'film-stats.json'), now: () => t });
  const film = { id: 'f1', title: 'Film' };
  const sess = over => ({ agent: 'claude', id: 's1', film: { id: 'f1' }, state: 'idle', turnStartedAt: 100_000, endedAt: 1_300_000, waitSec: 900, ...over });
  s.noteSessions([sess()]);   // a 20 min turn of which 15 min were the user's review
  s.noteSessions([sess({ id: 'old', waitSec: undefined, turnStartedAt: 2_000_000, endedAt: 2_060_000 })]);   // no waitSec: counted whole
  // a running turn inside tl_wait right now: frozen at this poll, its wait so far subtracted
  s.noteSessions([sess({ id: 's2', state: 'working', inWait: true, turnStartedAt: t - 600_000, endedAt: null, waitSec: 480 })]);
  let st = s.stats(film, { fresh: true });
  assert.equal(st.agent.sec, 300 + 60); assert.equal(st.agent.waitSec, 900); assert.equal(st.agent.runningSec, 120);
  t += 300_000;   // still waiting for the user, no new poll: no agent time grows
  assert.equal(s.stats(film, { fresh: true }).agent.runningSec, 120);
  // the same turn ended later with a longer wait: updated once, not counted twice
  s.noteSessions([sess({ waitSec: 1000 })]);
  st = s.stats(film, { fresh: true });
  assert.equal(st.agent.sec, 200 + 60); assert.equal(st.agent.turns, 2);
});

test('style memory never quotes TakeLoop\'s settle reply as the agent\'s fix (new lines and stored ones)', () => {
  const dir = scratch('style-settle');
  const file = path.join(dir, 'style-memory.json');
  const m = createStyleMemory({ file, styleDir: path.join(dir, 'style'), now: () => new Date('2026-11-29T00:00:00Z') });
  const p = { id: 'f1', title: 'Film one' };
  m.record(p, [{ id: 1, text: 'title text bigger please', reply: settleReply('render/f1_v2.mp4') }, { id: 2, text: 'text too small to read', reply: 'raised the title to 96 px' }]);
  assert.equal(m.list().find(l => l.note === 1).reply, null);
  let md = fs.readFileSync(path.join(dir, 'style', 'STYLE.md'), 'utf8');
  assert.doesNotMatch(md, /counted as fixed|f1_v2/); assert.match(md, /last fix: "raised the title to 96 px"/);
  // a line stored before this fix still carries it: not shown, not printed
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  j.lines.push({ id: 'abcdefabcdef', film: 'f1', note: 3, text: 'make the title text bigger', reply: settleReply('render\\f1_v3.mp4'), at: '2026-11-29T00:00:00Z' });
  fs.writeFileSync(file, JSON.stringify(j));
  m.rebuild();
  md = fs.readFileSync(path.join(dir, 'style', 'STYLE.md'), 'utf8');
  assert.doesNotMatch(md, /counted as fixed/); assert.match(md, /last fix: "raised the title to 96 px"/);
  assert.equal(m.list().find(l => l.note === 3).reply, null);
  assert.equal(isSettleReply('counted as fixed in render/x.mp4 (the note was writ'), true);
  assert.equal(isSettleReply('Counted the frames and fixed the title'), false);
});

test('note counts: open + with the agent + fixed + closed adds up to the total for every status', () => {
  const notes = [...NOTE_STATUSES, 'something-else'].map((status, i) => ({ status, ...(i === 0 ? { external: { name: 'r' } } : {}) }));
  const c = noteCounts(notes);
  assert.equal(c.total, NOTE_STATUSES.length + 1);
  assert.equal(c.open + c.withAgent + c.fixed + c.closed, c.total);
  assert.deepEqual(c, { total: 6, open: 3, withAgent: 1, fixed: 1, closed: 1, external: 1 });
  assert.deepEqual(noteCounts([]), { total: 0, open: 0, withAgent: 0, fixed: 0, closed: 0, external: 0 });
  // the card's words (ui/values.js noteSplit): every part shown, so the numbers on screen add up too
  assert.equal(noteSplit(c), '3 open, 1 with the agent, 1 fixed, 1 closed');
  assert.equal(noteSplit({ total: 4, open: 1, withAgent: 0, fixed: 1, closed: 2 }), '1 open, 1 fixed, 2 closed');
  assert.equal(noteSplit({ total: 4, open: 1, closed: 2 }), '2 open, 2 closed', 'an older hub: everything not closed counted as open');
});
