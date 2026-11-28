import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// the module without its import of app.js (a browser module): the pure helpers only
const code = fs.readFileSync(new URL('./formats.js', import.meta.url), 'utf8').replace(/^import .+;\r?$/gm, '').replace(/\bexport /g, '');
const ctx = { localStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
vm.createContext(ctx); vm.runInContext(code + '\nglobalThis.api = { storedId, sameFormat, notesOfFormat, formatLabel, aspectOf };', ctx);
const { storedId, sameFormat, notesOfFormat, formatLabel, aspectOf } = ctx.api;
const F = [{ id: 'reel', w: 1080, h: 1920, label: '9:16' }, { id: 'square', w: 1080, h: 1080 }, { id: 'wide', w: 1920, h: 1080 }];

test('a note without a format belongs to the default (first) format', () => {
  assert.equal(storedId(F, 'reel'), null); assert.equal(storedId(F, 'wide'), 'wide'); assert.equal(storedId(null, 'wide'), null);
  assert.ok(sameFormat(F, undefined, 'reel')); assert.ok(!sameFormat(F, 'square', 'reel'));
});

test('the notes list shows the current format, or every format', () => {
  const notes = [{ id: 1 }, { id: 2, format: 'square' }, { id: 3, format: 'wide' }];
  const ids = list => list.map(n => n.id).join(',');
  assert.equal(ids(notesOfFormat(notes, F, 'reel')), '1');
  assert.equal(ids(notesOfFormat(notes, F, 'square')), '2');
  assert.equal(ids(notesOfFormat(notes, F, 'square', true)), '1,2,3');
  assert.equal(ids(notesOfFormat(notes, null, null)), '1,2,3');   // a film without formats
  assert.equal(ids(notesOfFormat(notes, [F[0]], 'reel')), '1,2,3');   // one format: no filter
});

test('labels', () => {
  assert.equal(formatLabel(F[0]), '9:16 · reel'); assert.equal(formatLabel(F[1]), '1:1 · square'); assert.equal(aspectOf({ w: 1000, h: 777 }), '1000×777');
});
