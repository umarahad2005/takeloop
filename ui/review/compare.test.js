import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeRanges, changedBetween, compareChoices, olderFirst, wipeClip, fitFrames, changedPlan, LIVE } from './compare.js';

const log = [
  { v: 1, file: 'film_v1.mp4', kind: 'final', parent: null, changedRanges: null },
  { v: 2, file: 'film_v2.mp4', kind: 'final', parent: 'film_v1.mp4', changedRanges: [[2, 4]] },
  { v: 3, file: 'film_v3.mp4', kind: 'final', parent: 'film_v2.mp4', changedRanges: [[3, 6], [8, 10]] },
  { v: 4, file: 'film_v4.mp4', kind: 'final', parent: 'film_v3.mp4', changedRanges: null },
];
const vids = log.map((e, i) => ({ rel: e.file, name: e.file, mtime: 1000 + i }));

test('mergeRanges sorts, joins touching and drops empty ranges', () => {
  assert.deepEqual(mergeRanges([[8, 10], [2, 4], [4, 5], [3, 3], [9, 12]]), [[2, 5], [8, 12]]);
  assert.deepEqual(mergeRanges(null), []);
});

test('changedBetween walks the parent chain, either order', () => {
  assert.deepEqual(changedBetween(log, 'film_v1.mp4', 'film_v2.mp4'), [[2, 4]]);
  assert.deepEqual(changedBetween(log, 'film_v3.mp4', 'film_v1.mp4'), [[2, 6], [8, 10]]);
  assert.equal(changedBetween(log, 'film_v3.mp4', 'film_v4.mp4'), null, 'a full render: every second may differ');
  assert.equal(changedBetween(log, 'film_v1.mp4', 'film_v1.mp4'), null);
  assert.equal(changedBetween(log, LIVE, 'film_v2.mp4'), null, 'live vs render: unknown');
  assert.equal(changedBetween(log, 'film_v2.mp4', 'other.mp4'), null, 'chain never meets');
});

test('olderFirst: version number, then live is newest, then file time', () => {
  assert.equal(olderFirst(log, vids, 'film_v1.mp4', 'film_v2.mp4'), -1);
  assert.equal(olderFirst(log, vids, 'film_v3.mp4', 'film_v2.mp4'), 1);
  assert.equal(olderFirst(log, vids, LIVE, 'film_v4.mp4'), 1);
  const plain = [{ rel: 'a.mp4', name: 'a.mp4', mtime: 5 }, { rel: 'b.mp4', name: 'b.mp4', mtime: 2 }];
  assert.equal(olderFirst([], plain, 'a.mp4', 'b.mp4'), 1);
});

test('compareChoices: previous version first, live suggests the latest render', () => {
  const r = compareChoices({ vids, log, cur: 'film_v3.mp4' });
  assert.equal(r.suggested, 'film_v2.mp4');
  assert.deepEqual(r.options.map(o => o.value), ['film_v2.mp4', 'film_v4.mp4', 'film_v1.mp4']);
  assert.match(r.options[0].label, /previous: v2 · film_v2\.mp4/);
  const l = compareChoices({ vids, log, cur: LIVE, latest: 'film_v4.mp4' });
  assert.equal(l.suggested, 'film_v4.mp4'); assert.match(l.options[0].label, /latest render: v4/);
  assert.equal(compareChoices({ vids: [], log: [], cur: LIVE }).suggested, undefined);
  const loose = [{ rel: 'tall_v1.mp4', name: 'tall_v1.mp4', mtime: 1 }, { rel: 'tall_v2.mp4', name: 'tall_v2.mp4', mtime: 2 }, { rel: 'tall_v3.mp4', name: 'tall_v3.mp4', mtime: 3 }];
  assert.equal(compareChoices({ vids: loose, log: [], cur: 'tall_v3.mp4' }).suggested, 'tall_v2.mp4', 'no versions.json: the next older file');
  assert.equal(compareChoices({ vids: loose, log: [], cur: 'tall_v1.mp4' }).suggested, null, 'nothing older');
});

test('wipeClip keeps the older picture on the left of the line', () => {
  assert.equal(wipeClip(0.5, false), 'inset(0 0 0 50.000%)');   // B newer: shown right of the line
  assert.equal(wipeClip(0.25, true), 'inset(0 75.000% 0 0)');    // B older: shown left of the line
});

test('fitFrames: 9:16 and 16:9, single and side by side', () => {
  assert.deepEqual(fitFrames(1000, 600, 1080, 1920, 2), { w: 337, h: 600 });   // tall: height-bound
  assert.deepEqual(fitFrames(1000, 600, 1920, 1080, 2), { w: 496, h: 279 });   // wide: width-bound
  assert.deepEqual(fitFrames(1000, 600, 1920, 1080, 1), { w: 1000, h: 562 });
  assert.deepEqual(fitFrames(0, 600, 1920, 1080), { w: 0, h: 0 });
});

test('changedPlan plays each range with lead-in and stops after the last', () => {
  const p = changedPlan([[5, 6], [2, 3]]);
  assert.deepEqual(p.ranges, [[1, 3.5], [4, 6.5]]); assert.equal(p.start, 1);
  assert.equal(p.check(2), null);
  assert.equal(p.check(3.5), 4);
  assert.equal(p.check(5), null);
  assert.equal(p.check(6.6), 'end');
  assert.equal(changedPlan([]), null);
});

test('compareChoices: only videos of the viewed format (a wide v2 is not compared with the square v2)', () => {
  const F = [{ id: 'wide', w: 1920, h: 1080 }, { id: 'square', w: 1080, h: 1080 }];   // live names the default format by its id
  // ui/review/formats.js sameFormat (that module needs a page): the default format is null or its id
  const id = f => !f || f === F[0].id ? null : f, sameFormat = (_, a, b) => id(a) === id(b);
  const vids = [{ rel: 'f_v1.mp4', mtime: 1 }, { rel: 'f_v2.mp4', mtime: 3 }, { rel: 'f_square_v2.mp4', mtime: 4, format: 'square' }, { rel: 'f_square_v1.mp4', mtime: 2, format: 'square' }];
  assert.deepEqual(compareChoices({ vids, log: [], cur: 'f_v2.mp4', keep: o => sameFormat(F, o.format, 'wide') }).options.map(o => o.value), ['f_v1.mp4']);
  assert.deepEqual(compareChoices({ vids, log: [], cur: 'f_square_v2.mp4', keep: o => sameFormat(F, o.format, 'square') }).options.map(o => o.value), ['f_square_v1.mp4']);
  assert.equal(compareChoices({ vids, log: [], cur: 'f_v2.mp4' }).options.length, 3, 'no keep: every other video, as before');
});

test('an old versions.json entry naming itself as its parent: never compared with itself', () => {
  const bad = [{ v: 1, file: 'film_v1.mp4', kind: 'final', parent: null, changedRanges: null },
    { v: 2, file: 'film_v2.mp4', kind: 'final', parent: 'film_v2.mp4', changedRanges: [[1, 2]] }];
  const bv = bad.map((e, i) => ({ rel: e.file, name: e.file, mtime: 1000 + i }));
  const r = compareChoices({ vids: bv, log: bad, cur: 'film_v2.mp4' });
  assert.equal(r.suggested, 'film_v1.mp4');
  assert.deepEqual(r.options.map(o => o.value), ['film_v1.mp4']);
  assert.equal(changedBetween(bad, 'film_v1.mp4', 'film_v2.mp4'), null, 'the chain ends at the self-parent');
});

test('versionEntry: a file registered again is its newest entry, matched whatever the slashes or case', async () => {
  const { versionEntry, age } = await import('./compare.js');
  const re = [{ v: 2, file: 'render\\vtest_v2.mp4' }, { v: 3, file: 'Out/Sub/Final Cut.MP4' }, { v: 10, file: 'render\\vtest_v2.mp4' }];
  assert.equal(versionEntry(re, 'render/vtest_v2.mp4').v, 10);
  assert.equal(versionEntry(re, 'out\\sub\\final cut.mp4').v, 3);
  assert.equal(versionEntry(re, 'render/other.mp4'), null); assert.equal(versionEntry(re, ''), null); assert.equal(versionEntry(null, 'x'), null);
  assert.equal(age(re, [], 'render/vtest_v2.mp4'), 10, 'the compare order uses the same entry');
});

test('parents are compared whatever the slashes or case: the self-parent guard, the suggested previous version and the chain', () => {
  const log = [{ v: 1, file: 'render\\film_v1.mp4', kind: 'final', parent: null, changedRanges: null },
    { v: 2, file: 'render\\film_v2.mp4', kind: 'final', parent: 'render\\film_v1.mp4', changedRanges: [[1, 2]] },
    { v: 3, file: 'render\\film_v3.mp4', kind: 'final', parent: 'RENDER/film_v3.mp4', changedRanges: [[4, 5]] }];
  const vids = log.map((e, i) => ({ rel: e.file.replace('\\', '/'), name: e.file, mtime: 1000 + i }));
  // the UI's forward-slash rel; the entry's own spelling of itself as parent is no parent
  const r = compareChoices({ vids, log, cur: 'render/film_v3.mp4' });
  assert.equal(r.suggested, 'render/film_v2.mp4'); assert.ok(!r.options.some(o => o.value === 'render/film_v3.mp4'));
  // the parent named with backslashes is the video with forward slashes (its own rel is the picker value)
  assert.equal(compareChoices({ vids, log, cur: 'render/film_v2.mp4' }).suggested, 'render/film_v1.mp4');
  assert.deepEqual(changedBetween(log, 'render/film_v1.mp4', 'render/film_v2.mp4'), [[1, 2]]);
  assert.equal(changedBetween(log, 'render/film_v2.mp4', 'render/film_v3.mp4'), null, 'the self-parent ends the chain');
});
