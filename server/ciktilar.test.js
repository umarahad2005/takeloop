import './test-env.js';   // first: the outputs folder and its index live under .test-tmp
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { linkOutput } from './ciktilar.js';

test('outputs folder: a file registered again under a new number renames its link (overwritten in place, same file id)', () => {
  const dir = path.resolve('.test-tmp', 'ciktilar-' + randomUUID().slice(0, 8), 'render');
  fs.mkdirSync(dir, { recursive: true });
  const title = 'link-' + randomUUID().slice(0, 8), file = path.join(dir, 'clip_v1.mp4');
  fs.writeFileSync(file, 'one');
  const a = linkOutput(file, { title, v: 1 });
  assert.ok(a && path.basename(a).endsWith(` ${title} v1.mp4`), a);
  // overwritten in place (the same file id, as ffmpeg -y does) and registered again as v5
  fs.writeFileSync(file, 'five');
  const b = linkOutput(file, { title, v: 5 });
  assert.ok(b && path.basename(b).endsWith(` ${title} v5.mp4`), b);
  assert.equal(path.dirname(b), path.dirname(a), 'the link stays in its day folder');
  assert.ok(!fs.existsSync(a), 'the old name is gone'); assert.equal(fs.readFileSync(b, 'utf8'), 'five');
  // the same number again: nothing moves
  assert.equal(linkOutput(file, { title, v: 5 }), b);
  // linked without a number first (sync() before the file was registered), then registered as v3
  const f2 = path.join(dir, 'Final.mp4'); fs.writeFileSync(f2, 'final');
  const c = linkOutput(f2, { title: title + '-f' });
  assert.ok(path.basename(c).endsWith(` ${title}-f.mp4`), c);
  const d = linkOutput(f2, { title: title + '-f', v: 3 });
  assert.ok(path.basename(d).endsWith(` ${title}-f v3.mp4`), d); assert.ok(!fs.existsSync(c));
});
