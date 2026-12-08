import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Recent renders with an in-memory scan, queue and versions.json: no hub, no files
const source = fs.readFileSync(new URL('./outputs.js', import.meta.url), 'utf8')
  .replace(/^import .+;\r?$/gm, '').replace(/\bexport /g, '');
function harness({ projects, versions, jobs = [] }) {
  const ctx = {
    fs: { statSync: () => ({ isFile: () => true, size: 10, mtimeMs: 1 }) }, path, notify() {},
    index: () => ({ projects }), project: () => null, jobs: { list: () => jobs }, guardHistory: () => [],
    vhDir: p => path.join(p.path, '.takeloop'), DATA_DIR: path.resolve('.test-tmp', 'outputs-fixture'), DESKTOP: '', HOME: '',
    readJson: (file, fb) => file.endsWith('versions.json') ? versions : fb, writeJson() {}, refersToHub: () => false, norm: s => path.resolve(s).toLowerCase(),
  };
  vm.createContext(ctx); vm.runInContext(source + '\nglobalThis.api = {outputs,newestByFile};', ctx);
  return ctx.api;
}

test('Recent renders: a file registered again shows its newest number and time, whatever the slashes or case', () => {
  const dir = path.resolve('.test-tmp', 'outputs-fixture', 'vt2');
  // the scan names a file with this system's separator (render\x.mp4 on Windows, render/x.mp4 elsewhere); versions.json
  // may hold either slash, in any case
  const nat = rel => path.join(...rel.split('\\'));
  const out = r => { const rel = nat(r); return { rel, name: path.basename(rel), path: path.join(dir, rel), role: 'final', mtime: 1 }; };
  const p = { id: 'vt2', name: 'vt2', path: dir, outputs: [out('render\\vt2_v1.mp4'), out('render\\vt2_v2.mp4'), out('out\\Final.mp4')] };
  const at = n => new Date(Date.UTC(2026, 10, 1, 10, n)).toISOString();
  const versions = [
    { v: 1, file: 'render\\vt2_v1.mp4', created: at(1), job: 'j1' },
    { v: 2, file: 'render\\vt2_v2.mp4', created: at(2), job: 'j2' },
    { v: 3, file: 'out\\Final.mp4', created: at(3), job: 'manual' },
    { v: 4, file: 'OUT/final.mp4', created: at(4), job: 'manual', session: { title: 'Claude Code' } },
    { v: 5, file: 'render/vt2_v1.mp4', created: at(5), job: 'manual', session: { title: 'Claude Code' } },
  ];
  // the queue still lists the first render of render/vt2_v1.mp4 (v1, its own finish time)
  const jobs = [{ id: 'j1', state: 'done', outputPath: path.join(dir, 'render', 'vt2_v1.mp4'), output: nat('render\\vt2_v1.mp4'), log: 'j1.log', durationSec: 30, project: 'vt2', projectName: 'vt2', version: 1, finishedAt: at(1) }];
  const { items } = harness({ projects: [p], versions, jobs }).outputs();
  const by = rel => items.find(it => it.rel === nat(rel));
  assert.equal(items.length, 3, 'one row per file');
  assert.deepEqual([by('out\\Final.mp4').version, by('out\\Final.mp4').finishedAt], [4, at(4)]);
  assert.deepEqual([by('render\\vt2_v1.mp4').version, by('render\\vt2_v1.mp4').finishedAt, by('render\\vt2_v1.mp4').session], [5, at(5), 'Claude Code']);
  assert.equal(by('render\\vt2_v2.mp4').version, 2);
  assert.equal(by('out\\Final.mp4').source, 'chat', 'registered by a chat (job "manual"), not the queue');
  assert.deepEqual([by('render\\vt2_v1.mp4').source, by('render\\vt2_v1.mp4').jobId, by('render\\vt2_v1.mp4').log, by('render\\vt2_v1.mp4').durationSec], ['chat', null, null, null], 'the old job\'s facts are not v5\'s');
});

test('newestByFile keeps the last entry of each path', () => {
  const { newestByFile } = harness({ projects: [], versions: [] });
  assert.deepEqual([...newestByFile([{ v: 1, file: 'a\\x.mp4' }, { v: 2, file: 'b.mp4' }, { v: 3, file: 'A/X.mp4' }, null, { v: 4 }])].map(v => v.v), [3, 2]);
  assert.equal(newestByFile(null).length, 0);
});
