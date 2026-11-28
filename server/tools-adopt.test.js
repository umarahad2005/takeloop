import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveOrAdopt, latestOf, showLatest } from './tools-adopt.js';
const tmp = () => { const d = path.resolve('.test-tmp', 'adopt-' + randomUUID()); fs.mkdirSync(d, { recursive: true }); return d; };
const notFound = () => Object.assign(new Error('This folder is not a project TakeLoop knows'), { status: 404 });

test('a known project resolves as before; an unknown absolute folder is adopted and the reply says so', async () => {
  const d = tmp(), calls = [];
  const known = await resolveOrAdopt(d, null, async q => ({ id: 'p1', path: q }), async () => { throw new Error('no adopt'); });
  assert.deepEqual(known, { p: { id: 'p1', path: d }, adopted: null });
  let first = true;
  const resolve = async q => { if (first) { first = false; throw notFound(); } return { id: 'p2', path: q }; };
  const call = async (m, u, b) => { calls.push([m, u, b]); return { path: d, dir: d, added: true }; };
  const r = await resolveOrAdopt(d, null, resolve, call, d);
  assert.deepEqual(calls[0], ['POST', '/api/adopt', { path: d, cwd: d }]); assert.match(r.adopted, /now as a project folder/); assert.equal(r.p.id, 'p2');
});

test('an absolute video without a project names its own film; names, ids and other errors are never adopted', async () => {
  const d = tmp(), v = path.join(d, 'edit.mp4'); fs.writeFileSync(v, 'x');
  const asked = []; let first = true;
  const resolve = async q => { asked.push(q); if (first) { first = false; throw notFound(); } return { id: 'p3', path: d }; };
  const calls = [];
  await resolveOrAdopt(undefined, v, resolve, async (m, u, b) => { calls.push(b); return { path: d, dir: d, added: false }; }, path.resolve('/somewhere/else'));
  assert.equal(asked[0], v, 'looked up by the video, not by the working folder'); assert.deepEqual(calls[0], { file: v, cwd: path.resolve('/somewhere/else') });
  await assert.rejects(resolveOrAdopt('My Film', null, async () => { throw notFound(); }, async () => { throw new Error('must not adopt'); }), /not a project/);
  await assert.rejects(resolveOrAdopt(d, null, async () => { throw Object.assign(new Error('boom'), { status: 500 }); }, async () => { throw new Error('must not adopt'); }), /boom/);
});

test('latestOf: the latest final, else the newest video (a silent edit has no final)', () => {
  assert.equal(latestOf({ latest: 'v2.mp4' }), 'v2.mp4');
  assert.equal(latestOf({ latest: null, outputs: [{ rel: 'a.mp4', mtime: 1, role: 'silent' }, { rel: 'b.mp4', mtime: 3, role: 'silent' }, { rel: 'chunks/c_001.mp4', mtime: 9, role: 'chunk' }] }), 'b.mp4');
  assert.equal(latestOf({ outputs: [] }), null);
});

test("showLatest: a file name with ( ) ! ' * still passes /api/show's page check (it opens instead of failing silently)", async () => {
  const shown = [], SHOW_RE = /^#\/[\w\-/~%.]*$/;   // the hash check of POST /api/show (server/hub.js) and desktop/hub-link.js
  const call = async (m, u, b) => { shown.push(b.hash); return SHOW_RE.test(b.hash) ? { how: 'opened' } : Promise.reject(Object.assign(new Error('bad hash'), { status: 400 })); };
  for (const name of ['render/final (2).mp4', "it's done!*.mp4"]) {
    const out = await showLatest({ id: 'abc', title: 'Film', latest: name }, true, call);
    assert.match(shown.at(-1), SHOW_RE); assert.equal(decodeURIComponent(shown.at(-1).replace('#/review/abc/', '')), name);
    assert.match(out, /A TakeLoop window opened on it/);
  }
});
