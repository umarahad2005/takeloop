import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chipState, sortedItems, ago, fmtTime } from './checklist.js';

const res = (items, revision = 'r1') => ({ version: 1, at: '2026-11-28T10:00:00Z', platform: 'ig-reels', film: { revision }, items, summary: 's' });

test('chip: nothing before the first check, counts of fails and warnings, passed', () => {
  assert.equal(chipState(null), null);
  assert.equal(chipState({ none: true, project: 'x' }), null);
  const st = chipState(res([{ id: 'a', status: 'fail' }, { id: 'b', status: 'fail' }, { id: 'c', status: 'warn' }, { id: 'd', status: 'pass' }]));
  assert.equal(st.text, 'Check: 2 fail · 1 warn'); assert.equal(st.level, 'fail');
  assert.equal(chipState(res([{ id: 'c', status: 'warn' }])).text, 'Check: 1 warn');
  const ok = chipState(res([{ id: 'd', status: 'pass' }, { id: 'e', status: 'skip' }]));
  assert.equal(ok.text, 'Check passed'); assert.equal(ok.level, 'pass');
});

test('chip: out of date in live review once the code revision moved on; never in rendered review', () => {
  const r = res([{ id: 'a', status: 'pass' }], 'r1');
  assert.equal(chipState(r, 'r1').stale, false);
  assert.equal(chipState(r, 'r2').stale, true);
  assert.equal(chipState(r, null).stale, false);
  assert.equal(chipState(res([{ id: 'a', status: 'pass' }], null), 'r2').stale, false);
});

test('checklist order: fail, warn, skip, pass; stable inside a status', () => {
  const items = [{ id: 'p1', status: 'pass' }, { id: 'w1', status: 'warn' }, { id: 'f1', status: 'fail' }, { id: 's1', status: 'skip' }, { id: 'w2', status: 'warn' }];
  assert.deepEqual(sortedItems(items).map(i => i.id), ['f1', 'w1', 'w2', 's1', 'p1']);
  assert.deepEqual(sortedItems(null), []);
});

test('times', () => {
  assert.equal(fmtTime(67.25), '1:07.3'); assert.equal(fmtTime(0), '0:00.0');
  const now = Date.parse('2026-11-28T10:05:00Z');
  assert.equal(ago('2026-11-28T10:04:30Z', now), 'just now'); assert.equal(ago('2026-11-28T10:00:00Z', now), '5 min ago'); assert.equal(ago('x', now), '');
});
