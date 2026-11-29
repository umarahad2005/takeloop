import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editedLines, lineProblem } from './captions-core.js';
import { buildRows } from './tracks.js';

const L = [{ text: 'a', start: 0, end: 1, words: [] }, { text: 'b', start: 1, end: 2 }, { text: 'c', start: 2, end: 3 }];

test('editing a caption line: text and times replaced, time order kept, remove drops it', () => {
  assert.deepEqual(editedLines(L, 1, { text: '  new   text ', start: 1.234, end: 1.9 }), [{ text: 'a', start: 0, end: 1 }, { text: 'new text', start: 1.234, end: 1.9 }, { text: 'c', start: 2, end: 3 }]);
  assert.deepEqual(editedLines(L, 0, { start: 2.5, end: 2.9 }).map(l => l.text), ['b', 'c', 'a']);
  assert.deepEqual(editedLines(L, 2, { remove: true }).map(l => l.text), ['a', 'b']);
  assert.deepEqual(editedLines(L, 7, { text: 'x' }).map(l => l.text), ['a', 'b', 'c']);
  assert.ok(!('words' in editedLines(L, 1, {})[0]), 'only text and times go to the hub');
});

test('a caption line is checked before it is saved', () => {
  assert.equal(lineProblem('ok', 0, 1), null);
  assert.match(lineProblem(' ', 0, 1), /empty/); assert.match(lineProblem('x', 2, 1), /after the start/);
  assert.match(lineProblem('x', NaN, 1), /seconds/); assert.match(lineProblem('x', 0, 40), /30 seconds/);
});

test('the timeline shows a Captions row only when the film has caption lines', () => {
  assert.ok(!buildRows({ live: true, captions: null }).some(r => r.id === 'captions'));
  const rows = buildRows({ live: true, transcript: { ok: true }, captions: L });
  const i = rows.findIndex(r => r.id === 'captions');
  assert.ok(i > rows.findIndex(r => r.id === 'text'), 'under the Text row'); assert.equal(rows[i].label, 'Captions'); assert.equal(rows[i].kind, 'captions');
});
