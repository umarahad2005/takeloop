import './test-env.js';   // first: keeps a lone `node --test` run out of the install's data/ folder
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { refersToHub, isInside } from './util.js';
import { ENCODERS, LABELS, PROBE_ORDER, encoderEnv } from './encoders.js';
import { applyLegacyEnv, withLegacyEnv, legacyEnvName } from './compat.js';
import { HF_ENV, HF_CHUNK_FRAMES } from './hyperframes.js';
import { hfScenes, tidy } from '../ui/review/scenes.js';

// Run the actual queue with in-memory files and fake child processes: never renders a film.
const code = fs.readFileSync(new URL('./jobs.js', import.meta.url), 'utf8')
  .replace(/^import .+;\r?$/gm, '').replace(/\bexport /g, '');
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
function harness(platform = {}) {
  const base = path.resolve('.test-tmp', 'queue-fixture');
  const files = new Set(), children = [], timers = [], events = [], log = [];
  let pid = 100, workers = 1, maxParallel = 1, guard = { running: false }, encoder = 'auto';
  const projects = new Map(['p1', 'p2'].map(id => [id, { id, name: id, path: path.join(base, id), studio: base, outDir: path.join(base, 'out', id), outputs: [], render: {} }]));
  // every fixture film has its render script, and TakeLoop its HyperFrames template (tests that need them gone delete them)
  for (const p of projects.values()) files.add(path.join(p.path, 'render.js'));
  files.add(path.join(base, 'templates', 'hyperframes-film', 'render.js'));
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter(); child.pid = ++pid; child.cmd = cmd; child.args = args; child.opts = opts;
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => { child.killed = true; };
    children.push(child); return child;
  };
  const ctx = {
    fs: { existsSync: file => files.has(file), mkdirSync: dir => files.add(dir), statSync: () => ({ mtimeMs: 100 }),
      readdirSync: dir => [...files].filter(file => path.dirname(file) === dir).map(file => path.basename(file)),
      renameSync: (a, b) => { if (files.has(b)) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); for (const x of [...files]) if (x === a || x.startsWith(a + path.sep)) { files.delete(x); files.add(b + x.slice(a.length)); } },   // like Windows: never onto an existing name
      writeFileSync: file => files.add(file), appendFileSync() {}, copyFileSync: (a, b) => files.add(b),
      createWriteStream: () => ({ write: value => log.push(String(value)), end() {} }),
      promises: { copyFile: async (a, b) => files.add(b) } },
    path, spawn, randomUUID, DATA_DIR: path.join(base, 'data'), TOOLS: { node: 'node', ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' },
    renderSpawnOptions: { windowsHide: true },
    findBrowser: () => ({ path: '/tools/browser' }),
    shellCommand: cmd => ({ file: 'cmd.exe', args: ['/d', '/s', '/c', '"' + cmd + '"'], opts: { windowsVerbatimArguments: true } }),
    killTree: async pid => { spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }); },
    process: { env: {} }, setTimeout: fn => { timers.push(fn); return timers.length; },
    readJson: (file, fallback) => file.endsWith('project.json') ? { render: { workers } }
      : file.endsWith('manifest.json') ? { dur: 2, fps: 60, chunkFrames: 120, chunkSec: 2 } : fallback,
    writeJson() {}, config: () => ({ maxParallelRenders: maxParallel, render: { encoder } }), ENCODERS, LABELS, PROBE_ORDER, encoderEnv, applyLegacyEnv, withLegacyEnv, legacyEnvName, project: id => projects.get(id),
    guardState: () => guard, guardTrack: () => { }, guardUntrack: () => { }, ramHogsNow: async () => [], ramNote: () => null,
    vhDir: p => path.join(p.path, '.takeloop'), listNotes: () => [], updateNote() {},
    linkOutput: () => null, rescanProject: async () => {}, now: () => new Date().toISOString(),
    pLimit: async (items, n, fn) => Promise.all(items.map(fn)), pickFolderWin() {},
    HUB_DIR: base, audioOf: p => { const f = path.join(p.path, 'audio', 'mix.wav'); return files.has(f) ? f : null; }, refersToHub: s => refersToHub(s, base), isInside,   // the film's own mix, when the test put one there
    // HyperFrames sound (server/hfaudio.js): a fake that records calls; no film here is a HyperFrames film unless a test says so
    isHfProject: p => p.filmType === 'hyperframes', hfCalls: [],
    ensureHfMix: async (dir, opts) => { ctx.hfCalls.push({ dir, opts }); const f = path.join(dir, 'audio', 'mix.wav'); files.add(f); return { action: 'built', file: f, tracks: [{}], warnings: [] }; },
    describeMix: r => 'audio/mix.wav ' + r.action, quietFile: () => { }, MIX_REL: 'audio/mix.wav', OTHER_MIXES: ['audio/mix.mp3', 'audio/final.wav', 'audio/master.wav', 'mix.wav', 'audio/mix.m4a'],
    // the clip tree of a HyperFrames film's markup (server/hfaudio.js clipTree): none unless a test gives one
    hfClipTree: async () => null, HF_ENV, HF_CHUNK_FRAMES, hfScenes, tidy,
    ...platform,
  };
  vm.createContext(ctx); vm.runInContext(code + '\nglobalThis.queue = {create,cancel,approve,get,pump,spawnLogged,runJob,recipe,procs,executing,onJob,routes};', ctx);
  ctx.queue.onJob(event => events.push(event));
  return { ...ctx.queue, children, events, files, log, projects, timers, hfCalls: () => ctx.hfCalls,
    setWorkers: value => { workers = value; }, setGuard: value => { guard = value; }, setParallel: value => { maxParallel = value; }, setEncoder: value => { encoder = value; },
    async close(child, output = '', status = 0) {
      if (status === 0) {
        const p = projects.get(child.args[1]);
        if (child.args.includes('--chunks')) { const dir = path.join(p.outDir, 'render', 'chunks'); files.add(dir); files.add(path.join(dir, 'c_000.mp4')); }
        else if (child.cmd === 'ffmpeg' || child.args.includes('--mux')) files.add(child.args.at(-1));
      }
      if (output) child.stdout.emit('data', output);
      child.emit('close', status); await flush();
    } };
}

test('studio honors one requested worker and tracks concatenation and audio phases', async () => {
  const h = harness(), job = await h.create({ project: 'p1', mode: 'full', workers: 1 }); await flush();
  const render = h.children[0]; assert.equal(render.args.at(-1), '1');
  assert.equal((await h.recipe(h.projects.get('p1'))).workers, 1);
  await h.close(render, '1/1 chunks to render\nchunk 0 ok, 1 done of 1\n');
  const concat = h.children.at(-1); assert.equal(concat.cmd, 'ffmpeg'); assert.equal(h.get(job.id).phase, 'concat');
  assert.ok(h.procs.get(job.id).has(concat)); await h.close(concat);
  const mux = h.children.at(-1); assert.ok(mux.args.includes('--mux')); assert.equal(h.get(job.id).phase, 'audio');
  await h.close(mux); assert.equal(h.get(job.id).state, 'done'); assert.equal(h.executing.size, 0);
  assert.ok(h.get(job.id).phaseSeconds.render >= 0); assert.ok(h.get(job.id).phaseSeconds.audio >= 0);
});

test('concurrent submissions for the same project queue only one job', async () => {
  const h = harness();
  const requests = await Promise.allSettled([h.create({ project: 'p1', mode: 'full' }), h.create({ project: 'p1', mode: 'full' })]);
  assert.equal(requests.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(requests.find(r => r.status === 'rejected').reason.code, 409);
});

// a regular render script: render.js → concat → then the sound step under test
async function renderUpToSound(h, body = {}) {
  const project = h.projects.get('p1'); project.studio = null; h.files.add(path.join(project.path, 'render.js'));
  const job = await h.create({ project: 'p1', mode: 'full', workers: 1, ...body }); await flush();
  assert.equal(h.children[0].args[0], 'render.js');
  const dir = path.join(project.path, 'render', 'chunks'); h.files.add(dir); h.files.add(path.join(dir, 'c_000.mp4'));
  await h.close(h.children[0]); assert.equal(h.children.at(-1).cmd, 'ffmpeg');   // concat
  await h.close(h.children.at(-1));
  return { job, project };
}

test("a regular render gets the film's own audio/mix.wav", async () => {
  const h = harness(); h.files.add(path.join(h.projects.get('p1').path, 'audio', 'mix.wav'));
  const { job, project } = await renderUpToSound(h);
  const mux = h.children.at(-1); assert.equal(mux.cmd, 'ffmpeg'); assert.ok(mux.args.includes(path.join(project.path, 'audio', 'mix.wav')));
  await h.close(mux); assert.equal(h.get(job.id).state, 'done');
});

test('an English render takes audio/mix_en.wav and never the other mix', async () => {
  const h = harness(), base = h.projects.get('p1').path;
  h.files.add(path.join(base, 'audio', 'mix.wav')); h.files.add(path.join(base, 'audio', 'mix_en.wav'));
  const { job } = await renderUpToSound(h, { env: { FILMLANG: 'en' } });
  const mux = h.children.at(-1); assert.ok(mux.args.includes(path.join(base, 'audio', 'mix_en.wav'))); assert.ok(!mux.args.includes(path.join(base, 'audio', 'mix.wav')));
  await h.close(mux); assert.equal(h.get(job.id).state, 'done');
});

test('an English render cannot take a recently edited default-language mix', async () => {
  const h = harness({ readJson: (file, fallback) => file.endsWith('project.json') ? { render: { workers: 1 } }
    : file.endsWith('manifest.json') ? { dur: 2, fps: 60, chunkFrames: 120, chunkSec: 2 }
      : file.endsWith('sound.json') ? { written: 100, entries: 1 } : fallback });
  const base = h.projects.get('p1').path;
  h.files.add(path.join(base, 'audio', 'mix.wav')); h.files.add(path.join(base, 'audio', 'mix_en.wav'));
  await renderUpToSound(h, { env: { FILMLANG: 'en' } });
  const args = h.children.at(-1).args;
  assert.ok(args.includes(path.join(base, 'audio', 'mix_en.wav'))); assert.ok(!args.includes(path.join(base, 'audio', 'mix.wav')));
});

test('studio audio muxing receives the same language options as its rendered picture', async () => {
  const h = harness(); await h.create({ project: 'p1', mode: 'full', env: { FILMLANG: 'en' } }); await flush();
  await h.close(h.children[0]); await h.close(h.children.at(-1));
  const mux = h.children.at(-1); assert.ok(mux.args.includes('--mux')); assert.equal(mux.opts.env.FILMLANG, 'en');
});

test('no mix and no earlier video with sound: the render fails instead of making a silent film', async () => {
  const h = harness(); const { job } = await renderUpToSound(h);
  assert.equal(h.children.at(-1).cmd, 'ffprobe'); await h.close(h.children.at(-1), '2.0\n');
  assert.equal(h.get(job.id).state, 'failed'); assert.match(h.get(job.id).error || '', /sound/i);
});

test('a HyperFrames render builds audio/mix.wav from the composition and muxes it', async () => {
  const h = harness(); h.projects.get('p1').filmType = 'hyperframes';
  const { job, project } = await renderUpToSound(h, { env: { DUR: '6' } });
  const ctxCalls = h.hfCalls(); assert.equal(ctxCalls.length, 1); assert.equal(ctxCalls[0].dir, project.path); assert.equal(ctxCalls[0].opts.duration, 6);
  assert.equal(ctxCalls[0].opts.page, 'index.html', 'the mix is made from the page the film plays');
  const mux = h.children.at(-1); assert.equal(mux.cmd, 'ffmpeg'); assert.ok(mux.args.includes(path.join(project.path, 'audio', 'mix.wav')));
  await h.close(mux); assert.equal(h.get(job.id).state, 'done');
});

test('a film that is not HyperFrames never calls the HyperFrames mixer', async () => {
  const h = harness(); h.files.add(path.join(h.projects.get('p1').path, 'audio', 'mix.wav'));
  const { job } = await renderUpToSound(h); await h.close(h.children.at(-1));
  assert.equal(h.hfCalls().length, 0); assert.equal(h.get(job.id).state, 'done');
});

const clip = (name, start, dur, children = []) => ({ name, start, dur, audio: false, children });
function hfPartial(tree, extra = {}) {
  const h = harness({ readJson: (file, fallback) => file.endsWith('project.json') ? { render: { workers: 1, env: { DUR: '25' } } } : fallback,
    listNotes: () => [{ id: 1, t: 12.9 }], hfClipTree: async () => tree, ...extra });
  const p = h.projects.get('p1'); Object.assign(p, { studio: null, family: 'A', filmType: 'hyperframes', render: { fps: 30, chunkFrames: 60, supportsOnly: true } });
  return h.create({ project: 'p1', mode: 'partial', notes: [1] });
}

test('a HyperFrames note re-renders the whole clip it is on (12-16 s = chunks 6 and 7), from the markup', async () => {
  const job = await hfPartial(clip('main', 0, 25, [clip('intro', 8, 4), clip('title', 12, 4), clip('outro', 16, 4)]));
  assert.deepEqual([...job.chunks], [6, 7]); assert.deepEqual(JSON.parse(JSON.stringify(job.changedRanges)), [[12, 16]]);
});

test('the clip spans come from the markup, never from a scene lane the review page posted (may be stale or missing)', async () => {
  const job = await hfPartial(clip('main', 0, 25, [clip('bg', 0, 25)]), { scenesOf: () => ({ source: 'HyperFrames clips', scenes: [{ name: 'old', t0: 0, t1: 25 }] }) });
  assert.deepEqual([...job.chunks], [6], 'one span over the whole film is no clip split'); assert.deepEqual(JSON.parse(JSON.stringify(job.changedRanges)), [[12, 14]]);
});

test("a HyperFrames film's length for the queue is its root data-duration when nothing else gives one", async () => {
  const h = harness({ readJson: (file, fallback) => file.endsWith('project.json') ? { render: { workers: 1 } } : fallback });
  const p = h.projects.get('p1'); Object.assign(p, { studio: null, family: 'A', filmType: 'hyperframes', hyperframes: { duration: 25, fps: 30 }, render: { fps: 30, chunkFrames: 60 } });
  const rc = await h.recipe(p); assert.equal(rc.env.DUR, '25'); assert.equal(rc.chunks, 13); assert.equal(rc.chunkSec, 2);
});

test('a HyperFrames film without clips in its markup keeps the 2 s around the note', async () => {
  const job = await hfPartial(null);
  assert.deepEqual([...job.chunks], [6]);
});

test('every job runs with HyperFrames telemetry off, even when its own env tries to turn it on', async () => {
  const h = harness({ readJson: (file, fallback) => file.endsWith('project.json') ? { render: { workers: 1 } } : fallback });
  await h.create({ project: 'p1', mode: 'full', env: { DO_NOT_TRACK: '0', HYPERFRAMES_NO_TELEMETRY: '0' } }); await flush();
  const env = h.children[0].opts.env;
  assert.equal(env.HYPERFRAMES_NO_TELEMETRY, '1'); assert.equal(env.DO_NOT_TRACK, '1');
  // a command job (the HyperFrames CLI, say) too
  const c = harness({ readJson: (file, fallback) => file.endsWith('project.json') ? { render: { workers: 1 } } : fallback, config: () => ({ maxParallelRenders: 1, render: { confirmCommands: false } }) });
  await c.create({ project: 'p1', mode: 'command', cmd: 'npx hyperframes render', env: { DO_NOT_TRACK: '0' } }); await flush();
  assert.ok(c.children.length, 'the command started');
  assert.equal(c.children[0].opts.env.HYPERFRAMES_NO_TELEMETRY, '1'); assert.equal(c.children[0].opts.env.DO_NOT_TRACK, '1');
});

test('another project waits for a cancelled child to exit before starting', async () => {
  const h = harness(), first = await h.create({ project: 'p1', mode: 'full' }); await flush();
  const render = h.children[0]; h.cancel(first.id);
  const second = await h.create({ project: 'p2', mode: 'full' }); await flush();
  assert.notEqual(first.id, second.id); assert.equal(h.get(second.id).state, 'queued');
  assert.equal(h.children.filter(child => child.cmd === 'node').length, 1);
  await h.close(render, '', 1); await h.pump(); await flush();
  assert.equal(h.get(second.id).state, 'running'); assert.equal(h.children.filter(child => child.cmd === 'node').length, 2);
});

test('cancelled render retains the queue slot until child exit and stays cancelled', async () => {
  const h = harness(), job = await h.create({ project: 'p1', mode: 'full' }); await flush();
  const child = h.children[0]; assert.equal(h.cancel(job.id), true);
  assert.equal(h.get(job.id).state, 'cancelled'); assert.equal(h.executing.size, 1);
  assert.equal(h.children.at(-1).cmd, 'taskkill');
  await h.close(child, '', 1); assert.equal(h.get(job.id).state, 'cancelled'); assert.equal(h.executing.size, 0);
  assert.equal(h.events.some(e => e.type === 'failed'), false); assert.equal(h.cancel(job.id), false);
});

test('a cancelled root exiting cannot release the queue before its process tree finishes stopping', async () => {
  let stopped;
  const h = harness({ killTree: () => new Promise(resolve => { stopped = resolve; }) });
  const first = await h.create({ project: 'p1', mode: 'full' }); await flush();
  const root = h.children[0]; h.cancel(first.id);
  const second = await h.create({ project: 'p2', mode: 'full' }); await flush();
  await h.close(root, '', 1); await h.pump(); await flush();
  assert.equal(h.executing.size, 1); assert.equal(h.get(second.id).state, 'queued');
  await assert.rejects(h.create({ project: 'p1', mode: 'full' }), e => e.code === 409);
  stopped(); await flush(); await h.pump(); await flush();
  assert.equal(h.get(second.id).state, 'running'); assert.equal(h.get(first.id).state, 'cancelled');
});

test('cancellation during mux kills that process and does not register an output', async () => {
  const h = harness(), job = await h.create({ project: 'p1', mode: 'full' }); await flush();
  await h.close(h.children[0]); await h.close(h.children.at(-1));
  const mux = h.children.at(-1); assert.ok(mux.args.includes('--mux'));
  h.cancel(job.id); const kill = h.children.at(-1); assert.equal(kill.args[1], String(mux.pid));
  await h.close(mux, '', 1); assert.equal(h.get(job.id).state, 'cancelled'); assert.equal(h.get(job.id).output, undefined);
});

test('split stdout records retain progress and concurrent validation children stay tracked', async () => {
  const h = harness(), job = { id: 'logs', state: 'running', log: 'memory.log' };
  const result = h.spawnLogged(job, 'node', ['render.js']); const child = h.children[0];
  child.stdout.emit('data', '2/2 chunks to ren'); child.stdout.emit('data', 'der\nchunk 0 ok, ');
  child.stdout.emit('data', '1 done of 2\n'); assert.equal(job.progress, 0.5);
  const second = h.spawnLogged(job, 'ffprobe', ['chunk.mp4']); const probe = h.children.at(-1);
  assert.equal(h.procs.get(job.id).size, 2); await h.close(probe, '120,\n'); assert.equal((await second).stdout, '120,\n');
  assert.ok(h.procs.get(job.id).has(child)); await h.close(child, 'chunk 1 ok, 2 done of 2');
  assert.equal((await result).code, 0); assert.equal(job.progress, 0.99); assert.equal(h.procs.has(job.id), false);
});

test('closed and failed children immediately remove only their own render-protection tracking token', async () => {
  const tracked = [], removed = [];
  const h = harness({ guardTrack: pid => { const token = { pid }; tracked.push(token); return token; }, guardUntrack: (pid, token) => removed.push([pid, token]) });
  const first = h.spawnLogged({ id: 'closed', state: 'running', log: 'memory.log' }, 'node', []), a = h.children.at(-1);
  await h.close(a, '', 1); await first;
  const second = h.spawnLogged({ id: 'error', state: 'running', log: 'memory.log' }, 'missing', []), b = h.children.at(-1);
  b.emit('error', new Error('not found')); b.emit('close', 1); await second;
  assert.equal(removed.length, 2); assert.equal(removed[0][0], a.pid); assert.equal(removed[0][1], tracked[0]);
  assert.equal(removed[1][0], b.pid); assert.equal(removed[1][1], tracked[1]);
});

test('spawn errors settle once and invalid worker counts are rejected before starting processes', async () => {
  const h = harness();
  for (const workers of [0, -1, 1.5, 5]) await assert.rejects(h.create({ project: 'p1', mode: 'full', workers }), error => error.code === 400);
  assert.equal(h.children.length, 0);
  const result = h.spawnLogged({ id: 'missing', state: 'running', log: 'memory.log' }, 'missing.exe', []);
  h.children[0].emit('error', new Error('ENOENT')); h.children[0].emit('close', -1);
  assert.equal((await result).code, -1); assert.equal(h.procs.size, 0);
});

test('unknown modes are rejected; command mode hands cmd.exe the command quoted and verbatim', async () => {
  const h = harness();
  await assert.rejects(h.create({ project: 'p1', mode: 'fulll' }), error => error.code === 400); assert.equal(h.children.length, 0);
  const cmd = 'node -e "console.log(process.argv.slice(1))" "a b" c';
  // a custom command waits for the user's yes: nothing runs, and other films' renders do not wait behind it
  const held = await h.create({ project: 'p1', mode: 'command', cmd }); await flush();
  assert.equal(held.needsApproval, true); assert.equal(h.children.length, 0); assert.ok(h.events.some(e => e.type === 'approval'));
  assert.equal(h.approve('nope'), false); assert.equal(h.approve(held.id), true); assert.equal(h.approve(held.id), false); await flush();
  const child = h.children[0]; assert.equal(child.cmd, 'cmd.exe');
  assert.deepEqual([...child.args], ['/d', '/s', '/c', '"' + cmd + '"']); assert.equal(child.opts.windowsVerbatimArguments, true);
});

test('a full render after a failed one takes a free backup name instead of failing on the existing one', async () => {
  const h = harness(), p = h.projects.get('p1'), render = path.join(p.outDir, 'render'), dir = path.join(render, 'chunks');
  h.files.add(dir); h.files.add(path.join(dir, 'c_000.mp4')); h.files.add(path.join(render, 'chunks_v0'));
  const job = await h.create({ project: 'p1', mode: 'full' }); await flush();
  assert.equal(h.get(job.id).state, 'running'); assert.ok(h.files.has(path.join(render, 'chunks_v0_2', 'c_000.mp4')));
  assert.ok(/^chunks_(v\d|prev)/i.test('chunks_v0_2'));
});

test('a failed or cancelled partial render puts the backed-up chunks back and never overwrites a backup', async () => {
  const h = harness(), p = h.projects.get('p1'), dir = path.join(p.outDir, 'render', 'chunks'), bak = path.join(p.outDir, 'render', 'chunks_v0');
  const c0 = path.join(dir, 'c_000.mp4'); h.files.add(dir); h.files.add(c0);
  let job = await h.create({ project: 'p1', mode: 'partial', chunks: [0] }); await flush();
  assert.ok(!h.files.has(c0)); assert.ok(h.files.has(path.join(bak, 'c_000.mp4')));
  await h.close(h.children[0], '', 1); assert.equal(h.get(job.id).state, 'failed');
  assert.ok(h.files.has(c0)); assert.ok(!h.files.has(path.join(bak, 'c_000.mp4')));
  // a retry while a backup is there (e.g. after a hub restart): the chunk in the way goes aside, the backup stays
  h.files.add(path.join(bak, 'c_000.mp4'));
  job = await h.create({ project: 'p1', mode: 'partial', chunks: [0] }); await flush();
  assert.ok(h.files.has(path.join(bak, 'c_000.mp4'))); assert.ok(h.files.has(path.join(bak, 'c_000_2.mp4'))); assert.ok(!h.files.has(c0));
  const render = h.children.filter(c => c.cmd === 'node').at(-1); h.cancel(job.id); await h.close(render, '', 1);
  assert.equal(h.get(job.id).state, 'cancelled'); assert.ok(h.files.has(c0)); assert.ok(h.files.has(path.join(bak, 'c_000_2.mp4')));
});

test('renders by path: a film in Documents\\TakeLoop\\films is not ours; one waiting timer however often pump runs', async () => {
  const workspace = path.resolve('.test-tmp', 'Documents', 'TakeLoop'), film = path.join(workspace, 'films', 'x'), hub = path.resolve('.test-tmp', 'Some Install');
  assert.equal(refersToHub('node render.js 2 ' + film, hub), false); assert.equal(refersToHub('"' + film + String.raw`\render.js"`, hub), false);
  assert.equal(refersToHub(film, workspace), true);   // only when the install really is that folder
  assert.equal(refersToHub('node "' + hub + String.raw`\server\cli.js" tl_live`, hub), true);
  assert.equal(refersToHub('ffmpeg -i x ' + hub.split(path.sep).join('/') + '/data/proxy/a.mp4', hub), true);
  assert.equal(refersToHub('node ' + hub + String.raw`2\server\cli.js`, hub), false);
  const h = harness();
  h.setGuard({ running: true, renders: [{ rootPid: 1, cmd: 'node render.js 2', cwd: film, paused: false }] });
  const job = await h.create({ project: 'p1', mode: 'full' }); await flush();
  assert.equal(h.get(job.id).state, 'queued'); assert.match(h.get(job.id).waiting, /rendering/);
  const timers = h.timers.length; for (let i = 0; i < 5; i++) await h.pump();
  assert.equal(h.timers.length, timers); assert.equal(h.children.length, 0);
  h.setGuard({ running: true, renders: [{ rootPid: 1, cmd: 'node ' + path.resolve('.test-tmp', 'queue-fixture', 'server', 'cli.js'), cwd: film, paused: false }] });
  h.timers.shift()(); await flush(); assert.equal(h.get(job.id).state, 'running');
});

test('render scripts get the encoder from Settings as TAKELOOP_ENCODER, unless the job sets its own', async () => {
  const h = harness(), project = h.projects.get('p1'); project.studio = null; h.setEncoder('amf');
  await h.create({ project: 'p1', mode: 'full', workers: 1 }); await flush();
  assert.equal(h.children[0].opts.env.TAKELOOP_ENCODER, 'amf'); assert.equal(h.children[0].opts.env.WK, '1');
  const h2 = harness(); h2.projects.get('p1').studio = null; h2.setEncoder('amf');
  await h2.create({ project: 'p1', mode: 'full', env: { TAKELOOP_ENCODER: 'x264' } }); await flush();
  assert.equal(h2.children[0].opts.env.TAKELOOP_ENCODER, 'x264');
});

test('Unix command jobs retain approval, use the platform shell and start an isolated process group', async () => {
  const h = harness({ renderSpawnOptions: { detached: true }, shellCommand: cmd => ({ file: '/bin/sh', args: ['-c', cmd], opts: {} }) });
  const cmd = 'node render.js "a b"', held = await h.create({ project: 'p1', mode: 'command', cmd }); await flush();
  assert.equal(held.needsApproval, true); assert.equal(h.children.length, 0);
  h.approve(held.id); await flush(); const child = h.children[0];
  assert.equal(child.cmd, '/bin/sh'); assert.deepEqual([...child.args], ['-c', cmd]);
  assert.equal(child.opts.detached, true); assert.equal(child.opts.windowsVerbatimArguments, undefined);
});

test('render scripts receive the discovered browser and preserve a per-job override', async () => {
  const h = harness(); await h.create({ project: 'p1', mode: 'full' }); await flush();
  assert.equal(h.children[0].opts.env.TAKELOOP_BROWSER, '/tools/browser');
  assert.equal(h.children[0].opts.env.FFMPEG, 'ffmpeg'); assert.equal(h.children[0].opts.env.FFPROBE, 'ffprobe');
  assert.equal(h.children[0].opts.env.TAKELOOP_ENCODER_ORDER, PROBE_ORDER.join(','));
  const custom = harness(); await custom.create({ project: 'p1', mode: 'full', env: { TAKELOOP_BROWSER: '/custom/browser', FFMPEG: '/custom/ffmpeg' } }); await flush();
  assert.equal(custom.children[0].opts.env.TAKELOOP_BROWSER, '/custom/browser');
  assert.equal(custom.children[0].opts.env.FFMPEG, '/custom/ffmpeg');
  const rejected = harness({ process: { env: { TAKELOOP_BROWSER: '/snap/bin/chromium' } }, findBrowser: () => ({ path: null }) });
  await rejected.create({ project: 'p1', mode: 'full' }); await flush(); assert.equal(rejected.children[0].opts.env.TAKELOOP_BROWSER, undefined);
});

test('folder picker reports an unsupported dialog at the top level for the UI text fallback', async () => {
  const h = harness({ pickFolderWin: async () => ({ unsupported: true }) }), handlers = new Map();
  h.routes((method, url, fn) => handlers.set(method + ' ' + url, fn), async req => req);
  const result = await handlers.get('POST /api/pick-folder')({ start: '/home/me' });
  assert.equal(result.unsupported, true); assert.equal(result.path, undefined);
});

// ---------- HyperFrames films in the queue
const hfFilm = (h, extra = {}) => { const p = h.projects.get('p1'); Object.assign(p, { studio: null, family: 'hyperframes', filmType: 'hyperframes', hyperframes: { duration: 6, fps: 30 }, render: {} }, extra); return p; };

test("a HyperFrames film without render.js renders with TakeLoop's template script, in its own folder, chunked", async () => {
  const h = harness({ readJson: (file, fallback) => file.endsWith('project.json') ? { render: { workers: 1 } } : fallback });
  const p = hfFilm(h); h.files.delete(path.join(p.path, 'render.js'));
  const tpl = path.join(path.resolve('.test-tmp', 'queue-fixture'), 'templates', 'hyperframes-film', 'render.js');
  const rc = await h.recipe(p);
  assert.equal(rc.script, tpl); assert.equal(rc.hfTemplate, true); assert.equal(rc.chunkFrames, 60); assert.equal(rc.chunkSec, 2); assert.equal(rc.chunks, 3);
  await h.create({ project: 'p1', mode: 'full', workers: 1 }); await flush();
  const render = h.children[0]; assert.equal(render.cmd, 'node'); assert.equal(render.args[0], tpl); assert.equal(render.opts.cwd, p.path);
  // partial renders work the same way (ONLY= is honoured by the template)
  const h2 = harness({ readJson: (file, fallback) => file.endsWith('project.json') ? { render: { workers: 1 } } : fallback });
  const p2 = hfFilm(h2); h2.files.delete(path.join(p2.path, 'render.js'));
  const job = await h2.create({ project: 'p1', mode: 'partial', seconds: [[2.5, 3]] }); await flush();
  assert.deepEqual([...job.chunks], [1]); assert.equal(h2.children[0].opts.env.ONLY, '1');
});

test("a HyperFrames film with live.page renders that page with the template (PAGE), unless its env names one", async () => {
  const h = harness({ readJson: (file, fallback) => file.endsWith('project.json') ? { render: { workers: 1 }, live: { page: 'cut2.html' } } : fallback });
  const p = hfFilm(h); h.files.delete(path.join(p.path, 'render.js'));
  assert.equal((await h.recipe(p)).env.PAGE, 'cut2.html');
  const h2 = harness({ readJson: (file, fallback) => file.endsWith('project.json') ? { render: { workers: 1, env: { PAGE: 'own.html' } }, live: { page: 'cut2.html' } } : fallback });
  const p2 = hfFilm(h2); h2.files.delete(path.join(p2.path, 'render.js'));
  assert.equal((await h2.recipe(p2)).env.PAGE, 'own.html');
});

test('a render script that is missing is refused before anything is queued or moved', async () => {
  const h = harness(); const p = h.projects.get('p1'); p.studio = null; h.files.delete(path.join(p.path, 'render.js'));
  const chunks = path.join(p.path, 'render', 'chunks'); h.files.add(chunks);
  await assert.rejects(h.create({ project: 'p1', mode: 'full' }), e => e.code === 400 && /no render\.js/.test(e.message));
  assert.equal(h.children.length, 0); assert.ok(h.files.has(chunks), 'the chunks stay where they are');
  // a HyperFrames film whose settings name a script that is not there: the hint names the template
  const h2 = harness({ readJson: (file, fallback) => file.endsWith('project.json') ? { render: { workers: 1, script: 'make-film.js' } } : fallback });
  hfFilm(h2);
  await assert.rejects(h2.create({ project: 'p1', mode: 'full' }), e => e.code === 400 && /templates\/hyperframes-film\/render\.js/.test(e.message));
  // a custom command needs no script
  await h2.create({ project: 'p1', mode: 'command', cmd: 'npx hyperframes render' });
});

test('Settings → HyperFrames path reaches the render script as TAKELOOP_HF_RUNTIME (a job setting still wins)', async () => {
  const cfg = { maxParallelRenders: 1, render: { encoder: 'auto' }, hyperframes: { runtimeDir: 'D:/tools/hyperframes' } };
  const h = harness({ config: () => cfg }); hfFilm(h);
  await h.create({ project: 'p1', mode: 'full', workers: 1 }); await flush();
  assert.equal(h.children[0].opts.env.TAKELOOP_HF_RUNTIME, 'D:/tools/hyperframes');
  const h2 = harness({ config: () => cfg }); hfFilm(h2);
  await h2.create({ project: 'p1', mode: 'full', workers: 1, env: { TAKELOOP_HF_RUNTIME: 'E:/hf' } }); await flush();
  assert.equal(h2.children[0].opts.env.TAKELOOP_HF_RUNTIME, 'E:/hf');
  const h3 = harness(); hfFilm(h3); await h3.create({ project: 'p1', mode: 'full', workers: 1 }); await flush();
  assert.equal(h3.children[0].opts.env.TAKELOOP_HF_RUNTIME, undefined);
});

test("a HyperFrames root without data-duration: the mix takes the rendered picture's length", async () => {
  const h = harness({ readJson: (file, fallback) => file.endsWith('project.json') ? { render: { workers: 1 } } : fallback });
  hfFilm(h, { hyperframes: { duration: null, fps: 30 } });
  const { job } = await renderUpToSound(h);
  const probe = h.children.at(-1); assert.equal(probe.cmd, 'ffprobe'); assert.ok(probe.args.includes(path.join(h.projects.get('p1').path, 'render', 'video.mp4')));
  await h.close(probe, '7.5\n');
  assert.equal(h.hfCalls()[0].opts.duration, 7.5);
  const mux = h.children.at(-1); assert.equal(mux.cmd, 'ffmpeg'); await h.close(mux); assert.equal(h.get(job.id).state, 'done');
});

test('a HyperFrames mix that could not be made fails the render instead of laying another audio file under it', async () => {
  for (const action of ['skipped', 'failed']) {
    const h = harness({ ensureHfMix: async () => ({ action, reason: 'the root composition has no data-duration', tracks: [], warnings: [] }) });
    const p = hfFilm(h); h.files.add(path.join(p.path, 'audio', 'music.wav'));   // a clip the composition places itself: never the film's sound
    const { job } = await renderUpToSound(h, { env: { DUR: '6' } });
    assert.equal(h.get(job.id).state, 'failed', action); assert.match(h.get(job.id).error, new RegExp('audio/mix.wav ' + action));
    assert.ok(!h.children.some(c => c.cmd === 'ffmpeg' && c.args.includes(path.join(p.path, 'audio', 'music.wav'))));
  }
});
