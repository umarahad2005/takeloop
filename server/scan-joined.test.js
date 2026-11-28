// The queue's silent joined picture render/video[_<format>].mp4 is a part, not a version: the Review file list and the
// Compare menu offer only the real films. A film rendered by hand without sound keeps it as its only video.
import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
const { describeProject } = await import('./scan.js');

const film = files => {
  const dir = path.resolve('.test-tmp', 'scan-joined-' + randomUUID().slice(0, 8));
  for (const f of files) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x'); }
  return { id: 'j' + randomUUID().slice(0, 8), name: path.basename(dir), path: dir, rootType: 'project' };
};
const rels = d => d.outputs.map(o => o.rel.split(path.sep).join('/')).sort();

test('render/video.mp4 and render/video_<format>.mp4 are parts next to the real versions', async () => {
  const d = await describeProject(film(['render.js', 'render/video.mp4', 'render/video_reel.mp4', 'render/video_square.mp4', 'f_v2.mp4', 'f_reel_v2.mp4', 'render/preview/video.mp4']));
  const list = rels(d);
  for (const r of ['render/video.mp4', 'render/video_reel.mp4', 'render/video_square.mp4']) assert.ok(!list.includes(r), r + ' is no version');
  assert.ok(list.includes('f_v2.mp4') && list.includes('f_reel_v2.mp4'));
  assert.ok(list.includes('render/preview/video.mp4'), 'the preview is not the joined picture');
  assert.ok(d.sizes.part >= 3);
});

test('a film rendered by hand without sound: the joined picture is its only video and stays listed', async () => {
  const d = await describeProject(film(['render.js', 'render/video.mp4']));
  assert.deepEqual(rels(d), ['render/video.mp4']);
});

test("a HyperFrames film's footage in assets/ does not count: its hand-run silent render stays listed", async () => {
  const p = film(['assets/clip.mp4', 'render/video.mp4']);
  fs.writeFileSync(path.join(p.path, 'index.html'), '<html><body><div id="root" data-composition-id="main" data-duration="2" data-width="320" data-height="180"></div></body></html>');
  const d = await describeProject(p);
  assert.deepEqual(rels(d), ['render/video.mp4']);
});
