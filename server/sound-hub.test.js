// The hub glue of Phase 9 sound (server/sound-hub.js) on scratch films: autosfx keeps the user's clips and replaces only
// its own cues, a preset asked for stays through rebuilds, the base never carries clips twice, a brand with music off,
// and a HyperFrames composition's voice clip becomes the speech stem.
import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createSoundHub } from './sound-hub.js';
import { gatherInputs, readStamp } from './soundmix.js';

const root = path.resolve(import.meta.dirname, '..');
const scratch = name => { const d = path.join(root, '.test-tmp', 'sound-hub', name + '-' + process.pid + '-' + Math.random().toString(36).slice(2, 7)); fs.mkdirSync(d, { recursive: true }); return d; };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
const ff = (...args) => assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { windowsHide: true }).status, 0, args.join(' '));

test('HyperFrames: the composition\'s <audio> of the voice take is the speech stem (its own timing); the rest is bed', async () => {
  const dir = scratch('hf');
  const html = '<div data-composition-id="root" data-duration="6"><audio id="vo" src="voice/vo.wav" data-start="1.5" data-volume="0.8"></audio><audio id="bgm" src="audio/bed.wav" data-start="0"></audio></div>';
  const r = await gatherInputs({ filmDir: dir, isHf: true, voice: { file: path.join(dir, 'voice', 'vo.wav'), offset: 0 }, clips: [{ src: 'vhaudio/w.wav', kind: 'sfx', t: 2 }], readFile: async () => html });
  assert.equal(r.duration, 6);
  assert.equal(r.speech.id, 'vo'); assert.equal(r.speech.start, 1.5); assert.equal(r.speech.volume, 0.8);
  assert.deepEqual(r.bed.map(t => [t.id, t.role]), [['bgm', 'film'], [null, 'sfx']]);
});

test('hub: autosfx keeps the user\'s clips and replaces its own cues; a preset asked for stays; the base has no clip twice; music off', { skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 180e3 }, async () => {
  const dir = scratch('glue'), lib = path.join(dir, 'lib'), film = path.join(dir, 'film'), brands = path.join(dir, 'brands');
  fs.mkdirSync(lib, { recursive: true });
  ff('-f', 'lavfi', '-i', 'anoisesrc=d=0.6:a=0.4', path.join(lib, 'air whoosh.wav'));
  ff('-f', 'lavfi', '-i', 'sine=f=900:d=0.15', path.join(lib, 'pop blip.wav'));
  ff('-f', 'lavfi', '-i', 'anoisesrc=d=2:a=0.3', path.join(lib, 'tension riser.wav'));
  ff('-f', 'lavfi', '-i', 'sine=f=70:d=0.5', path.join(lib, 'punch hit.wav'));
  ff('-f', 'lavfi', '-i', 'sine=f=45:d=0.8', path.join(lib, 'soft impact.wav'));
  ff('-f', 'lavfi', '-i', 'aevalsrc=0.2*sin(2*PI*220*t):s=48000:d=8', '-ac', '2', path.join(lib, 'calm music bed.wav'));
  write(path.join(film, 'data', 'shots.json'), [{ name: 'Intro', t0: 0, t1: 1.6 }, { name: 'Offer', t0: 1.6, t1: 3 }, { name: 'Logo', t0: 3, t1: 4 }]);
  write(path.join(film, 'voice', 'words.json'), [{ w: 'Save', start: 0.5, end: 0.8 }, { w: '50%', start: 0.9, end: 1.3 }, { w: 'Book', start: 2, end: 2.3 }]);
  write(path.join(film, '.takeloop', 'voice.json'), { current: 'vo', takes: { vo: { file: 'voice/vo.wav', offset: 0 } } });
  write(path.join(film, '.takeloop', 'project.json'), { title: 'glue' });
  ff('-f', 'lavfi', '-i', 'sine=f=1000:d=4', '-af', "volume='if(between(t,0.5,2.5),0.4,0)':eval=frame", path.join(film, 'voice', 'vo.wav'));
  // the film's own mix, which the timeline's sound editor already rebuilt with a clip in it (sound.json + .vhorig.wav)
  fs.mkdirSync(path.join(film, 'audio'), { recursive: true });
  ff('-f', 'lavfi', '-i', 'sine=f=300:d=4', '-ac', '2', path.join(film, 'audio', 'mix.vhorig.wav'));
  ff('-f', 'lavfi', '-i', 'sine=f=300:d=4', '-ac', '2', path.join(film, 'audio', 'mix.wav'));
  write(path.join(film, '.takeloop', 'sound.json'), { written: fs.statSync(path.join(film, 'audio', 'mix.wav')).mtimeMs, entries: 0, clips: 1 });
  write(path.join(brands, 'quiet', 'brand.json'), { name: 'Quiet', music: false, sound: { preset: 'calm' } });
  const p = { id: 'f1', path: film, filmDur: 4, outputs: [] };
  const events = [];
  const hub = createSoundHub({ project: id => (id === 'f1' ? p : null), config: () => ({ sound: { localFolders: [lib], nonCommercial: false, preset: 'punchy-social' }, soundLibDir: path.join(dir, 'own') }), baseDir: () => path.join(dir, 'ws'),
    dataDir: path.join(dir, 'data'), brandsDir: () => brands, broadcast: (t, d) => events.push(t), sfxDir: null });
  const step = () => { };
  const tw = () => JSON.parse(fs.readFileSync(path.join(film, 'tweaks.json'), 'utf8')).audio.clips;
  const a1 = await hub.ACTIONS.autosfx(p, {}, step);
  assert.deepEqual(a1.placed.map(c => c.auto).sort(), ['button', 'cta', 'cut', 'keyword', 'logo']);
  assert.ok(events.includes('sound-clips'));
  // the user nudges one cue, deletes one and adds a clip of their own; a new run replaces only the automatic cues
  const mine = { id: 'mine', name: 'my sound', src: a1.placed[0].src, kind: 'sfx', t: 3.5, gain: 1 };
  const edited = tw().filter(c => c.auto !== 'keyword').map(c => (c.auto === 'cut' ? { ...c, t: c.t + 0.2 } : c));
  write(path.join(film, 'tweaks.json'), { v: 1, shots: {}, audio: { clips: [...edited, mine] } });
  const a2 = await hub.ACTIONS.autosfx(p, {}, step);
  assert.equal(a2.kept, 1); assert.ok(tw().some(c => c.id === 'mine' && !c.auto));
  assert.equal(tw().filter(c => c.auto).length, 5, 'the deleted cue is back, the nudged one reset');
  // the first mix: Calm asked for; the base is the untouched copy, not the file the sound editor mixed clips into
  const m1 = await hub.mixFilm(p, { preset: 'calm' });
  assert.equal(readStamp(film).base, 'audio/mix.vhorig.wav');
  assert.ok(Math.abs(m1.measured.lufs + 16) <= 1, 'calm loudness ' + m1.measured.lufs);
  assert.equal(JSON.parse(fs.readFileSync(path.join(film, '.takeloop', 'project.json'), 'utf8')).live.audio, 'sound/mix.wav');
  // a timeline edit, then a rebuild without a preset (the sound editor / render queue): still Calm
  write(path.join(film, 'tweaks.json'), { v: 1, shots: {}, audio: { clips: tw().map(c => (c.id === 'mine' ? { ...c, gain: 0.5 } : c)) } });
  const m2 = await hub.ensureFresh(p);
  assert.equal(m2.fresh, false); assert.equal(m2.preset, 'calm'); assert.match(m2.presetFrom, /earlier mix/);
  assert.equal((await hub.ensureFresh(p)).fresh, true, 'nothing changed: not rebuilt');
  // a brand with music off: no music bed placed, a music clip already there is left out of the mix; its preset applies
  const q = { id: 'f2', path: path.join(dir, 'film2'), filmDur: 4, outputs: [] };
  fs.cpSync(film, q.path, { recursive: true });
  fs.rmSync(path.join(q.path, '.takeloop', 'soundmix.json'));
  write(path.join(q.path, '.takeloop', 'project.json'), { title: 'quiet', brand: 'quiet' });
  const musicId = (await hub.sources.search({ query: 'music', sources: ['local'] })).items[0].id;
  await assert.rejects(hub.ACTIONS.place(q, { file: musicId, at: 0, kind: 'music' }, step), e => e.code === 409 && /music off/.test(e.message));
  const placed = await hub.ACTIONS.place(q, { file: (await hub.sources.search({ query: 'pop', sources: ['local'] })).items[0].id, at: 1 }, step);
  assert.ok(Math.abs(placed.levelDb - -18) < 1e-9, 'the brand\'s Calm preset level for an effect');
  write(path.join(q.path, 'tweaks.json'), { v: 1, shots: {}, audio: { clips: [...JSON.parse(fs.readFileSync(path.join(q.path, 'tweaks.json'), 'utf8')).audio.clips, { id: 'bed', src: placed.placed.src, kind: 'music', t: 0, gain: 1 }] } });
  const m3 = await hub.mixFilm(q, {});
  assert.equal(m3.presetFrom, 'brand quiet'); assert.equal(m3.music, false);
  assert.ok(m3.notes.some(n => /music off/.test(n))); assert.equal(m3.counts.music, 0);
});
