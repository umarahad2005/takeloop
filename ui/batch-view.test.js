// The Batches page's pure helpers (ui/batch-view.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { statusView, countsLine, renderable, staleCount, busyCount, valuesLine, groupActive, batchOfGroup } from './batch-view.js';

test('row status labels and pill classes', () => {
  assert.deepEqual(statusView({ status: 'done', version: 3 }).text, 'done v3');
  assert.equal(statusView({ status: 'rendering', progress: 0.256 }).text, 'rendering 26%');
  assert.equal(statusView({ status: 'queued', position: 2 }).text, 'queued (2)');
  assert.equal(statusView({ status: 'invalid' }).cls, 'revision');
  assert.match(statusView({ status: 'stale', stale: ['template', 'values'], version: 1 }).title, /template and values changed; last render v1/);
  assert.equal(statusView({ status: 'failed', error: 'boom' }).title, 'boom');
  assert.equal(statusView({ status: 'ok' }).text, 'ready');
  assert.equal(statusView({ status: 'weird' }).text, 'weird');
});
test('the counts line, what can render, stale and busy counts', () => {
  assert.equal(countsLine({ done: 3, invalid: 1, stale: 2 }), '6 rows · 3 done · 2 stale · 1 invalid');
  assert.equal(countsLine({}, 1), '1 row');
  const rows = [{ status: 'ok' }, { status: 'invalid' }, { status: 'queued' }, { status: 'rendering' }, { status: 'stale' }, { status: 'done' }];
  assert.deepEqual(rows.map(renderable), [true, false, false, false, true, true]);
  assert.equal(staleCount(rows), 1); assert.equal(busyCount(rows), 2); assert.equal(staleCount(null), 0);
});
test('values line follows the field order and is cut', () => {
  assert.equal(valuesLine({ price: 9, title: 'Gold' }, [{ id: 'title' }, { id: 'price' }]), 'Gold · 9');
  assert.equal(valuesLine({ a: 'x'.repeat(100) }, null, 10), 'xxxxxxxxx…');
  assert.equal(valuesLine({}), '');
});
test('the Renders page groups a batch\'s renders and keeps the others', () => {
  const rows = [{ key: 1, job: { group: 'batch:a', groupLabel: 'Batch "A"' } }, { key: 2, job: null }, { key: 3, job: { group: 'batch:a' } }, { key: 4, job: { group: 'batch:b' } }];
  const g = groupActive(rows);
  assert.deepEqual(g.groups.map(x => [x.group, x.label, x.rows.map(r => r.key)]), [['batch:a', 'Batch "A"', [1, 3]], ['batch:b', 'batch:b', [4]]]);
  assert.deepEqual(g.loose.map(r => r.key), [2]);
  assert.equal(batchOfGroup('batch:spring-offers'), 'spring-offers'); assert.equal(batchOfGroup('other'), null); assert.equal(batchOfGroup(null), null);
});

test('a chosen CSV file is decoded like the hub does: Windows-1252, UTF-16 with or without a BOM, UTF-8', async () => {
  const { decodeCsvBytes } = await import('./batch-view.js');
  const cp = new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x2c, 0x80]);
  assert.deepEqual(decodeCsvBytes(cp), { text: 'Café,€', encoding: 'windows-1252' });
  const u16 = new Uint8Array([0xff, 0xfe, 0x50, 0, 0x2c, 0, 0xe9, 0]);
  assert.deepEqual(decodeCsvBytes(u16.buffer), { text: 'P,é', encoding: 'utf-16le' });
  assert.deepEqual(decodeCsvBytes(new Uint8Array([0xfe, 0xff, 0, 0x50, 0, 0x2c])), { text: 'P,', encoding: 'utf-16be' });
  assert.deepEqual(decodeCsvBytes(new Uint8Array([0x50, 0, 0x2c, 0, 0x51, 0])), { text: 'P,Q', encoding: 'utf-16le' });
  assert.deepEqual(decodeCsvBytes(new TextEncoder().encode('a,ü')), { text: 'a,ü', encoding: 'utf-8' });
});
test('a batch row asks for a frame only where one can exist: HyperFrames films, or rendered rows', async () => {
  const { rowThumbUrl } = await import('./batch-view.js');
  const film = { id: 'f 1' };
  assert.equal(rowThumbUrl({ film }, { templateKind: 'canvas' }), null, 'a canvas film with no render has no live frame (the hub would answer 404)');
  assert.equal(rowThumbUrl({ film: null }, { templateKind: 'hyperframes' }), null);
  assert.equal(rowThumbUrl({ film }, { templateKind: 'hyperframes', templateHash: 'ab' }), '/api/thumb/f%201?source=live&v=ab');
  assert.match(rowThumbUrl({ film, renders: [{ format: 'square' }] }, { templateKind: 'canvas' }), /^\/api\/thumb\/f%201\?/);
});
