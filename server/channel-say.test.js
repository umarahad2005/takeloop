import './test-env.js';   // first: keeps a lone `node --test` run out of the install's data/ folder
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// What the user tells the agent without notes (channel.js say()): a message, "Looks good", "Render this", "Continue";
// each delivered once through the inbox like notes, and how tl_wait words it.
fs.mkdirSync(path.resolve('.test-tmp'), { recursive: true });
const root = fs.mkdtempSync(path.join(path.resolve('.test-tmp'), 'say-'));
const dir = path.join(root, 'film');
fs.mkdirSync(path.join(dir, 'render'), { recursive: true });
const p = { id: 'say-test-0001', path: dir, name: 'film', title: 'Film', outputs: [], render: { chunkSec: 2 }, latest: 'render/film_v3.mp4' };
const getProject = id => id === p.id ? p : null;
test.after(() => { try { fs.rmSync(root, { recursive: true }); } catch { } });

const ch = await import('./channel.js'), notes = await import('./notes.js');
const { inboxText } = await import('./tools.js');
const waitOnce = (seconds = 5) => new Promise(res => ch.wait(getProject, p.id, { seconds, agent: 'Claude Code' }, res));

test('a message with zero notes reaches a waiting agent at once, once', async () => {
  let got = null;
  ch.wait(getProject, p.id, { seconds: 5, agent: 'Claude Code' }, items => { got = items; });
  const r = ch.say(p, { action: 'message', text: '  use this one  ' });
  assert.equal(r.waiting.agent, 'Claude Code'); assert.equal(r.count, 0); assert.deepEqual(r.items, ['message']);
  assert.equal(got.length, 1); assert.equal(got[0].type, 'message'); assert.equal(got[0].text, 'use this one');
  assert.equal(ch.deliver(p).length, 0, 'delivered once');
  assert.throws(() => ch.say(p, { action: 'message', text: ' ' }), e => e.code === 400);
  assert.throws(() => ch.say(p, { action: 'dance' }), e => e.code === 400);
});

test('with nobody waiting it is kept for the next tl_wait (the cursor moves only on delivery)', async () => {
  await new Promise(r => setTimeout(r, 2700));   // past the grace of the previous wait
  const r = ch.say(p, { action: 'continue' });
  assert.equal(r.waiting, null);
  assert.equal(ch.undelivered(p).length, 1);
  const items = await waitOnce();
  assert.deepEqual(items.map(i => i.type), ['continue']);
  assert.equal(ch.undelivered(p).length, 0);
  assert.deepEqual(await waitOnce(1), [], 'nothing twice');
});

test('notes and a message go in one delivery', async () => {
  const n1 = await notes.add(p, { t: 1, text: 'too dark', file: '~live' });
  let got = null, calls = 0;
  ch.wait(getProject, p.id, { seconds: 5 }, items => { got = items; calls++; });
  const r = ch.say(p, { action: 'message', text: 'and make it warmer', notes: true });
  assert.equal(r.count, 1); assert.deepEqual(r.ids, [n1.id]);
  assert.equal(calls, 1); assert.equal(got.length, 1);
  assert.equal(got[0].type, 'notes'); assert.equal(got[0].text, 'and make it warmer'); assert.equal(got[0].notes[0].id, n1.id);
  // sendNotes (the button without the box) can carry a message too
  const n2 = await notes.add(p, { t: 2, text: 'faster', file: '~live' });
  const s = ch.sendNotes(p, null, 'please');
  assert.equal(s.count, 1); assert.equal(s.message, true);
  const d = ch.deliver(p); assert.equal(d[0].notes[0].id, n2.id); assert.equal(d[0].text, 'please');
});

test('a message sent with notes still arrives when the notes were taken with tl_notes first', async () => {
  const n = await notes.add(p, { t: 3, text: 'x', file: '~live' });
  ch.say(p, { action: 'message', text: 'also this', notes: true });
  notes.update(p, n.id, { status: 'claude' }, 'claude');
  const d = ch.deliver(p);
  assert.deepEqual(d.map(i => [i.type, i.text]), [['message', 'also this']]);
});

test('"Looks good" records the version looked at; "Render this" picks partial only for fixed notes on a render', async () => {
  fs.mkdirSync(path.join(dir, '.takeloop'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.takeloop', 'versions.json'), JSON.stringify([{ v: 2, file: 'render/film_v2.mp4' }, { v: 3, file: 'render/film_v3.mp4' }]));
  ch.say(p, { action: 'approve', file: 'render/film_v2.mp4', text: 'love it' });
  ch.say(p, { action: 'approve' });
  ch.say(p, { action: 'approve', file: '~live' });
  ch.say(p, { action: 'render' });
  const d = ch.deliver(p);
  assert.deepEqual(d.map(i => [i.type, i.file, i.version]), [['approve', 'render/film_v2.mp4', 2], ['approve', 'render/film_v3.mp4', 3], ['approve', '~live', null], ['render-request', 'render/film_v3.mp4', 3]]);
  assert.equal(d[0].text, 'love it');
  assert.equal(d[3].mode, 'full', 'no fixed note on a rendered version');
  assert.equal(ch.renderMode(p, [{ status: 'fixed', file: 'render/film_v3.mp4' }]), 'full', 'a script the queue cannot re-render in parts');
  const pa = { ...p, family: 'A' };
  assert.equal(ch.renderMode(pa, [{ status: 'fixed', file: 'render/film_v3.mp4' }]), 'partial');
  assert.equal(ch.renderMode({ ...p, filmType: 'hyperframes' }, [{ status: 'claude', file: 'render/film_v3.mp4' }]), 'partial');
  assert.equal(ch.renderMode(pa, [{ status: 'fixed', file: '~live' }]), 'full');
  assert.equal(ch.renderMode({ ...pa, render: {} }, [{ status: 'fixed', file: 'render/film_v3.mp4' }]), 'full', 'no chunks: full');
  assert.equal(ch.versionOf({ ...p, latest: null }, 'out/film_v7.mp4').version, 7, 'a version-named file');
  // a file registered again (overwritten in place): its newest entry stands for it, whatever the slashes or case
  const reLog = [{ v: 2, file: 'render\\vtest_v2.mp4' }, { v: 3, file: 'Out/Final.mp4' }, { v: 10, file: 'render\\vtest_v2.mp4' }];
  assert.equal(ch.versionOf({ ...p, versionsLog: reLog }, 'render\\vtest_v2.mp4').version, 10, 'the newest entry, not the first');
  assert.equal(ch.versionOf({ ...p, versionsLog: reLog }, 'render/VTEST_v2.mp4').version, 10, 'slashes and case do not matter');
  assert.equal(ch.versionOf({ ...p, versionsLog: reLog }, 'out\\final.mp4').version, 3);
  ch.say(p, { action: 'render', mode: 'partial' });
  assert.equal(ch.deliver(p)[0].mode, 'partial');
  // a fixed note on the rendered version: partial, with its id for tl_render
  const n = await notes.add(p, { t: 1, text: 'x', file: 'render/film_v3.mp4' });
  notes.update(p, n.id, { status: 'fixed' }, 'claude');
  p.family = 'A';
  try { ch.say(p, { action: 'render' }); const it = ch.deliver(p)[0]; assert.equal(it.mode, 'partial'); assert.deepEqual(it.notes, [n.id]); }
  finally { delete p.family; }
});

test('tl_wait words each kind so the agent knows what to do', () => {
  const note = { id: 4, t: 1, frame: 30, kind: 'visual', file: '~live', status: 'claude', text: 'too dark' };
  const film = { title: 'Film', path: '/films/film' };
  const t = inboxText(film, [
    { type: 'notes', ids: [4], notes: [note], text: 'and warmer' },
    { type: 'message', text: 'use this\n one' },
    { type: 'approve', file: 'render/xyz_v3.mp4', version: 3 },
    { type: 'render-request', file: 'render/xyz_v3.mp4', version: 3, mode: 'partial', notes: [4, 9] },
    { type: 'continue' },
  ]);
  assert.match(t, /#4 \[claude\]/);
  assert.match(t, /MESSAGE from the user \(sent with these notes\): "and warmer"/);
  assert.match(t, /MESSAGE from the user: "use this one"/);
  assert.match(t, /APPROVED: the user approved v3 \(render\/xyz_v3\.mp4\) as it is/);
  assert.match(t, /tl_project\(\{set:\{status:"approved"\}\}\)/);
  assert.match(t, /RENDER REQUESTED: the user asks you to render "Film" now \(only the fixed parts/);
  assert.match(t, /tl_render\(\{mode:"partial", notes:\[4,9\]/);
  assert.match(t, /CONTINUE: the user says go ahead/);
  assert.doesNotMatch(t, /Render only when the user asks\./, 'no contradiction with the render request');
  const live = inboxText(film, [{ type: 'approve', file: '~live', version: null }, { type: 'render-request', file: '~live', version: null, mode: 'full' }]);
  assert.match(live, /approved the live preview as it is/);
  assert.match(live, /render "Film" now \(full;/); assert.match(live, /tl_render\(\{mode:"full"/);
  assert.match(inboxText(film, [{ type: 'message', text: 'hi' }]), /Render only when the user asks\./);
});

test('"Copy as message" carries the typed message, also with no notes', () => {
  const msgOnly = notes.prompt(p, [], 'looks good, render it');
  assert.match(msgOnly, /^TakeLoop: a message on "Film"/);
  assert.match(msgOnly, /Message from the user: "looks good, render it"/);
  assert.doesNotMatch(notes.prompt(p, []), /Message from the user/);
});

test('a film with formats: "Looks good" / "Render this" name the format (the version\'s, else the page\'s)', () => {
  const fp = { ...p, id: 'say-test-fmt1', formats: [{ id: 'vertical', w: 1080, h: 1920 }, { id: 'square', w: 1080, h: 1080 }],
    versionsLog: [{ v: 2, file: 'render/film_square_v2.mp4', format: 'square' }] };
  assert.deepEqual(ch.versionOf(fp, 'render/film_square_v2.mp4'), { file: 'render/film_square_v2.mp4', version: 2, format: 'square' });
  assert.deepEqual(ch.versionOf(fp, '~live', 'square'), { file: '~live', version: null, format: 'square' });
  assert.deepEqual(ch.versionOf(fp, '~live', 'nope'), { file: '~live', version: null }, 'unknown format ignored');
  assert.deepEqual(ch.versionOf(p, '~live', 'square'), { file: '~live', version: null }, 'no formats: no format');
  const t = inboxText(fp, [{ type: 'render-request', file: '~live', version: null, format: 'square', mode: 'full' }]);
  assert.match(t, /format square/); assert.match(t, /tl_render\(\{mode:"full", format:"square", wait:true\}\)/);
});
