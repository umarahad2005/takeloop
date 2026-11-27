import test from 'node:test';
import assert from 'node:assert/strict';
import { scenesFromPage, mapPieces, sample, tidy, hfScenes } from './scenes.js';

test('VH_SCENES wins, as array or function', () => {
  const a = scenesFromPage({ VH_SCENES: [{ name: 'a', t0: 0, t1: 2 }], SHOTS: [{ id: 'x', t0: 0, t1: 9 }] }, 10);
  assert.equal(a.source, 'VH_SCENES'); assert.deepEqual(a.scenes.map(s => s.name), ['a']);
  const b = scenesFromPage({ VH_SCENES: () => [{ id: 'f', t0: 1, t1: 3 }] }, 10);
  assert.equal(b.scenes[0].name, 'f');
});

test('SHOTS: missing t1 takes the next start, last one the film end', () => {
  const r = scenesFromPage({ SHOTS: [{ id: 's1', t0: 0 }, { id: 's2', t0: 4 }] }, 9);
  assert.deepEqual(r.scenes.map(s => [s.name, s.t0, s.t1]), [['s1', 0, 4], ['s2', 4, 9]]);
});

test('hd2d pieces map old shot times to film time, black pieces skipped', () => {
  const shots = [{ id: 'A', t0: 0, t1: 5 }, { id: 'B', t0: 5, t1: 10 }];
  const P = [{ a: 3, d: 4, s: 0 }, { black: true, d: 1, s: 4 }, { a: 0, d: 2, s: 5 }];
  assert.deepEqual(mapPieces(shots, P).map(s => [s.name, s.t0, s.t1]), [['A', 0, 2], ['B', 2, 4], ['A', 5, 7]]);
});

test('sampled shot names become runs; same-name neighbours join', () => {
  const r = sample(t => (t < 1 ? 'one' : t < 2.5 ? 'two' : 'one'), 4);
  assert.deepEqual(r.map(s => s.name), ['one', 'two', 'one']);
  assert.ok(Math.abs(r[1].t0 - 1) < 0.06 && Math.abs(r[1].t1 - 2.5) < 0.06);
  assert.deepEqual(tidy([{ name: 'a', t0: 0, t1: 1 }, { name: 'a', t0: 1, t1: 2 }, { name: 'b', t0: 2, t1: 2.01 }], 5).map(s => [s.name, s.t1]), [['a', 2]]);
});

test('nothing exposed: empty', () => {
  assert.deepEqual(scenesFromPage({}, 10), { scenes: [], source: null });
  assert.deepEqual(scenesFromPage(null, 10), { scenes: [], source: null });
});

test('a null end means the film end (film2d VH_SCENES)', () => {
  const r = scenesFromPage({ VH_SCENES: () => [{ name: 'a', t0: 0, t1: 3 }, { name: 'b', t0: 3, t1: null }] }, 8);
  assert.deepEqual(r.scenes.map(s => [s.name, s.t0, s.t1]), [['a', 0, 3], ['b', 3, 8]]);
});

// HyperFrames: a root with one sub-composition over the whole film -> its clips; a video and its caption share 6-9
const clip = (name, start, dur, children = [], audio = false) => ({ name, start, dur, audio, children });
test('HyperFrames clips: enters a whole-film sub-composition, skips audio, overlapping clips give one scene', () => {
  const beats = [clip('a1', 0, 6), clip('clip2', 6, 3), clip('caption2', 6, 3), clip('a3', 9, 5), clip('a4', 14, 3), clip('a5', 17, 4), clip('a6', 21, 1)];
  const tree = clip('main', 0, 22, [clip('sub', 0, 22, beats), clip('bed', 0, 22, [], true)]);
  assert.deepEqual(hfScenes(tree, 22).map(s => [s.name, s.t0, s.t1]),
    [['a1', 0, 6], ['clip2', 6, 9], ['a3', 9, 14], ['a4', 14, 17], ['a5', 17, 21], ['a6', 21, 22]]);
  // a sub-composition placed later in the film: its clips move with it; a full-length background is not a scene
  const t2 = clip('main', 0, 20, [clip('bg', 0, 20), clip('a', 0, 5), clip('sub', 5, 15, [clip('x', 0, 5), clip('y', 5, 10)])]);
  assert.deepEqual(hfScenes(t2, 20).map(s => [s.name, s.t0, s.t1]), [['a', 0, 5], ['sub', 5, 20]]);
  assert.deepEqual(hfScenes(clip('main', 0, 10, [clip('only', 0, 10)]), 10), []);
  assert.deepEqual(hfScenes(null, 10), []);
});
