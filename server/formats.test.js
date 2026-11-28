import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFormats, formatProblems, pickFormat, storedFormat, sameFormat, chunkDirName, formatSuffix, formatOfName, stripFormat, formatEnv, formatHtml, validFormatId, aspectLabel, videoFormat } from './formats.js';

const F = parseFormats({ formats: [{ id: 'reel', w: 1080, h: 1920, label: '9:16' }, { id: 'square', w: 1080, h: 1080 }, { id: 'wide', w: 1920, h: 1080 }] });

test('parseFormats keeps valid entries, drops bad and repeated ones', () => {
  assert.deepEqual(F.map(f => f.id), ['reel', 'square', 'wide']);
  assert.equal(F[0].label, '9:16');
  const got = parseFormats({ formats: [{ id: 'Reel', w: '1080', h: 1920 }, { id: 'reel', w: 1, h: 1 }, { id: 'a_b', w: 100, h: 100 }, { id: 'web', w: 100, h: 100 }, { id: 'v2', w: 100, h: 100 }, { id: 'prevx', w: 100, h: 100 }, null, { id: 'x', w: 0, h: 10 }] });
  assert.deepEqual(got, [{ id: 'reel', w: 1080, h: 1920 }]);
  assert.deepEqual(parseFormats({}), []);
  assert.deepEqual(parseFormats({ formats: 'reel' }), []);
});

test('formatProblems explains what is wrong', () => {
  assert.deepEqual(formatProblems([{ id: 'reel', w: 1080, h: 1920 }]), []);
  assert.equal(formatProblems([{ id: 'a_b', w: 10, h: 1920 }]).length, 2);
  assert.equal(formatProblems([{ id: 'x', w: 100, h: 100 }, { id: 'x', w: 100, h: 100 }]).length, 1);
  assert.equal(formatProblems('x').length, 1);
  assert.ok(!validFormatId('preview') && !validFormatId('v1') && validFormatId('story-4x5'));
});

test('pickFormat: default, named, unknown', () => {
  assert.equal(pickFormat(F, null).id, 'reel');
  assert.equal(pickFormat(F, 'square').id, 'square');
  assert.throws(() => pickFormat(F, 'nope'), /Unknown format/);
  assert.equal(pickFormat([], null), null);
  assert.throws(() => pickFormat([], 'reel'), /no formats/);
});

test('stored format: null for the default', () => {
  assert.equal(storedFormat(F, 'reel'), null);
  assert.equal(storedFormat(F, 'square'), 'square');
  assert.equal(storedFormat([], 'square'), null);
  assert.ok(sameFormat(F, null, 'reel'));
  assert.ok(!sameFormat(F, 'square', 'reel'));
});

test('names per format', () => {
  assert.equal(chunkDirName(F, 'reel'), 'chunks');
  assert.equal(chunkDirName(F, 'wide'), 'chunks_wide');
  assert.equal(formatSuffix(F, 'square'), '_square');
  assert.equal(formatSuffix(F, null), '');
  assert.equal(formatOfName(F, 'hello_square_v3.mp4'), 'square');
  assert.equal(formatOfName(F, 'hello_wide_preview_v4.mp4'), 'wide');
  assert.equal(formatOfName(F, 'hello_v3.mp4'), null);
  assert.equal(formatOfName(F, 'hello_reel_v3.mp4'), null);   // the default format has plain names
  assert.equal(formatOfName(F, 'widescreen_v2.mp4'), null);
  assert.equal(stripFormat(F, 'hello_square'), 'hello');
  assert.deepEqual(formatEnv(F, F[2]), { FORMAT: 'wide', VW: '1920', VH: '1080', CHUNKS: 'render/chunks_wide' });
  assert.equal(formatEnv(F, F[0]).CHUNKS, 'render/chunks');
  assert.equal(aspectLabel(1080, 1920), '9:16');
});

test('formatHtml puts window.__format first in head and resizes a HyperFrames root', () => {
  const html = '<!doctype html><html><head><meta charset="utf-8"><script src="gsap.js"></script></head><body><div id="root" data-composition-id="main" data-width="1920" data-height="1080"><div data-composition-id="s" data-width="1920"></div></div></body></html>';
  const out = formatHtml(html, F[1], { hyperframes: true });
  assert.ok(out.indexOf('window.__format={"id":"square","w":1080,"h":1080}') < out.indexOf('gsap.js'));
  assert.match(out, /id="root" data-composition-id="main" data-width="1080" data-height="1080"/);
  assert.match(out, /data-composition-id="s" data-width="1920"/);   // only the root
  const canvas = formatHtml('<html><body><canvas></canvas></body></html>', F[0]);
  assert.match(canvas, /^<html><script data-takeloop="format">window.__format=\{"id":"reel","w":1080,"h":1920\};<\/script>/);
  assert.equal(formatHtml('x', null), 'x');
  assert.ok(!formatHtml('<head>', { id: '</script>', w: 1, h: 1 }).includes('</script><'));   // never closes its own tag
});

test('videoFormat: a registered version\'s entry decides (absent = default); only unregistered files go by name', () => {
  const F2 = [{ id: 'reel', w: 1080, h: 1920 }, { id: 'square', w: 1080, h: 1080 }];
  assert.equal(videoFormat(F2, { v: 1, file: 'brand-square_v1.mp4' }, 'brand-square_v1.mp4'), null);
  assert.equal(videoFormat(F2, undefined, 'brand-square_v1.mp4'), 'square');
  assert.equal(videoFormat(F2, { v: 2, file: 'x_v2.mp4', format: 'square' }, 'x_v2.mp4'), 'square');
  assert.equal(videoFormat(F2, { v: 2, file: 'x_reel_v2.mp4', format: 'reel' }, 'x_reel_v2.mp4'), null);   // the default format
  assert.equal(videoFormat(F2.slice(0, 1), undefined, 'brand-square_v1.mp4'), null);
});

test('format ids that a file name would read as another role or a clip are refused', () => {
  for (const id of ['draft', 'story-preview', 'taslak', 'web-1', 'web', 'a-web', 'test', 'clip2', 'my-qa', 'bench', 'debug', 'probe', 'v2', 'prev1']) assert.equal(validFormatId(id), false, id);
  for (const id of ['reel', 'square', 'wide', 'reel-a', 'quality', 'contest', 'feed-4x5']) assert.equal(validFormatId(id), true, id);
  assert.match(formatProblems([{ id: 'draft', w: 1080, h: 1080 }])[0], /reserved/);
});
