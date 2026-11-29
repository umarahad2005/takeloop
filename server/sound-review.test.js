// Phase 9 sound: the bugs a review found, each on a scratch film (server/sound-hub.js, soundmix.js, sound.js,
// soundedit.js, export.js, hfaudio.js, tools-sound.js). Heavy cases need ffmpeg and are skipped without it.
import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createSoundHub } from './sound-hub.js';
import { readStamp, MAX_MIX_SEC, buildMaster } from './soundmix.js';
import { applySound } from './sound.js';
import { mergeClips } from './soundedit.js';
import { creditsMd } from './export.js';
import { runProcess } from './hfaudio.js';
import { clickTrack } from './beats.js';
import { resultText } from './tools-sound.js';
import { PRESETS } from './sound-settings.js';

const root = path.resolve(import.meta.dirname, '..');
const scratch = name => { const d = path.join(root, '.test-tmp', 'sound-review', name + '-' + process.pid + '-' + Math.random().toString(36).slice(2, 7)); fs.mkdirSync(d, { recursive: true }); return d; };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
const readJ = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const sha = f => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
const ff = (...args) => assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { windowsHide: true }).status, 0, args.join(' '));
const step = () => { };
// a hub on a scratch workspace; decode can be injected (no ffmpeg for beats)
function hubFor(dir, { lib = [], nonCommercial = false, brands = null, decode, events = [] } = {}, films = {}) {
  return createSoundHub({ project: id => films[id] || null, config: () => ({ sound: { localFolders: lib, nonCommercial, preset: 'punchy-social' }, soundLibDir: path.join(dir, 'own') }), baseDir: () => path.join(dir, 'ws'),
    dataDir: path.join(dir, 'data'), brandsDir: () => brands, broadcast: t => events.push(t), sfxDir: null, ...(decode ? { decode } : {}), env: { TAKELOOP_OPENVERSE: 'off' } });
}

test('beats of a file that is not music in the film: listed inside the film\'s length, never saved as the film\'s beats', async () => {
  const dir = scratch('beats'), lib = path.join(dir, 'lib'), film = path.join(dir, 'film');
  write(path.join(lib, 'long track.wav'), 'x');   // decode is injected: the bytes are never read
  write(path.join(film, '.takeloop', 'project.json'), {});
  const p = { id: 'f1', path: film, filmDur: 4, outputs: [] };
  const hub = hubFor(dir, { lib: [lib], decode: async () => clickTrack(120, 20) }, { f1: p });
  const r = await hub.ACTIONS.beats(p, { file: path.join(lib, 'long track.wav') }, step);
  assert.equal(r.saved, null); assert.equal(r.preview, true);
  assert.ok(!fs.existsSync(path.join(film, 'sound', 'beats.json')), 'the ruler keeps the film\'s own beats');
  assert.ok(r.beats.length > 30, 'the whole file was analysed');
  assert.ok(r.filmBeats.length > 0 && r.filmBeats.every(t => t <= 4.01), 'only beats inside the 4 s film are listed');
  const text = resultText('beats', r);
  assert.match(text, /NOT saved/); assert.ok(!/1[0-9]\.\d\d/.test(text.split('\n').find(l => /^Beat times/.test(l))), 'no beat time past the film');
  // a raw path that climbs out of the film ("<film>\..\outside.wav", not normalised) is not "in the film": it is
  // outside the film and the sound folders, so it is refused and nothing is decoded or saved
  write(path.join(dir, 'outside.wav'), 'x');
  let decoded = 0;
  const hub2 = hubFor(dir, { lib: [lib], decode: async () => { decoded++; return clickTrack(120, 20); } }, { f1: p });
  await assert.rejects(hub2.ACTIONS.beats(p, { file: film + path.sep + '..' + path.sep + 'outside.wav' }, step), e => e.code === 403);
  assert.equal(decoded, 0, 'never decoded');
  await assert.rejects(hub2.ACTIONS.place(p, { file: film + path.sep + '..' + path.sep + 'outside.wav', at: 0 }, step), e => e.code === 403);
  assert.ok(!fs.existsSync(path.join(film, 'sound', 'beats.json')));
});

test('place: a direct path to an NC download is refused once "non-commercial project" is off', async () => {
  const dir = scratch('nc-path'), film = path.join(dir, 'film');
  const dl = path.join(dir, 'ws', 'sounds', 'downloads', 'openverse-whoosh-nc-00000003.wav');
  write(dl, 'x');
  write(path.join(dir, 'ws', 'sounds', 'licences.json'), { version: 1, items: { 'downloads/openverse-whoosh-nc-00000003.wav': { source: 'openverse', id: 'openverse:00000003-aaaa', licence: 'by-nc', tags: ['whoosh'] } } });
  write(path.join(film, '.takeloop', 'project.json'), {});
  const p = { id: 'f1', path: film, filmDur: 4, outputs: [] };
  const hub = hubFor(dir, {}, { f1: p });
  await assert.rejects(hub.ACTIONS.place(p, { file: dl, at: 1 }, step), e => e.code === 403 && /non-commercial/.test(e.message));
  // the same file named another way: "a/../a", another case (Windows / macOS), its library id
  const sounds = path.join(dir, 'ws', 'sounds'), base = 'openverse-whoosh-nc-00000003.wav';
  const variants = [sounds + path.sep + 'downloads' + path.sep + '..' + path.sep + 'downloads' + path.sep + base];
  if (process.platform === 'win32' || process.platform === 'darwin') variants.push(path.join(sounds, 'DOWNLOADS', base), path.join(sounds, 'downloads', base.toUpperCase()), dl.toUpperCase());
  for (const v of variants) {
    await assert.rejects(hub.ACTIONS.place(p, { file: v, at: 1 }, step), e => e.code === 403 && /non-commercial/.test(e.message), v);
    await assert.rejects(hub.ACTIONS.place(p, { file: 'library:' + Buffer.from(v).toString('base64url'), at: 1 }, step), e => e.code === 403, 'library id of ' + v);
  }
  assert.equal((await hub.ACTIONS.autosfx(p, {}, step)).placed.length, 0, 'autosfx does not pick it either');
  assert.ok(!fs.existsSync(path.join(film, 'vhaudio')), 'nothing copied into the film');
  assert.ok(!fs.existsSync(path.join(film, 'tweaks.json')) || !(readJ(path.join(film, 'tweaks.json')).audio?.clips || []).length, 'no clip written');
});

test('mix: nothing readable to mix is refused; the film stays unmastered and keeps what it played', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const dir = scratch('nothing'), a = path.join(dir, 'a'), b = path.join(dir, 'b');
  write(path.join(a, '.takeloop', 'project.json'), { title: 'a' });
  write(path.join(b, '.takeloop', 'project.json'), { title: 'b', live: { audio: 'audio/mix.wav' } });
  write(path.join(b, 'audio', 'mix.wav'), 'not a wav file at all, just text that ffprobe cannot read'.repeat(20));
  const pa = { id: 'a', path: a, filmDur: 3, outputs: [] }, pb = { id: 'b', path: b, filmDur: 3, outputs: [] };
  const hub = hubFor(dir, {}, { a: pa, b: pb });
  await assert.rejects(hub.mixFilm(pa, {}), e => e.code === 400 && /Nothing to mix/.test(e.message));
  assert.equal(readStamp(a), null, 'not mastered'); assert.ok(!fs.existsSync(path.join(a, 'sound', 'mix.wav')));
  assert.equal(readJ(path.join(a, '.takeloop', 'project.json')).live, undefined);
  await assert.rejects(hub.mixFilm(pb, {}), e => e.code === 400 && /could not be read/.test(e.message));
  assert.equal(readStamp(b), null);
  assert.equal(readJ(path.join(b, '.takeloop', 'project.json')).live.audio, 'audio/mix.wav', 'the preview still plays its own file');
  // an already mastered film whose last clip is deleted: the rebuild is refused with the way back, the stamp and the
  // last mix stay (the preview keeps playing it)
  const c = path.join(dir, 'c'); write(path.join(c, '.takeloop', 'project.json'), { title: 'c' });
  fs.mkdirSync(path.join(c, 'vhaudio'), { recursive: true });
  ff('-f', 'lavfi', '-i', 'sine=f=900:d=0.4', '-ac', '2', path.join(c, 'vhaudio', 'pop.wav'));
  write(path.join(c, 'tweaks.json'), { v: 1, shots: {}, audio: { clips: [{ id: 'c1', name: 'pop', src: 'vhaudio/pop.wav', kind: 'sfx', t: 1, gain: 1 }] } });
  const pc = { id: 'c', path: c, filmDur: 3, outputs: [] }, hubC = hubFor(dir, {}, { c: pc });
  await hubC.mixFilm(pc, {});
  const mixed = sha(path.join(c, 'sound', 'mix.wav'));
  write(path.join(c, 'tweaks.json'), { v: 1, shots: {}, audio: { clips: [] } });
  await assert.rejects(hubC.mixFilm(pc, {}), e => e.code === 400 && /off:true/.test(e.message));
  assert.ok(readStamp(c), 'still mastered'); assert.equal(sha(path.join(c, 'sound', 'mix.wav')), mixed, 'the last mix is untouched');
  assert.equal(readJ(path.join(c, '.takeloop', 'project.json')).live.audio, 'sound/mix.wav');
  // a silent level reads -inf, not null
  assert.match(resultText('mix', { file: 'sound/mix.wav', measured: { lufs: null, truePeak: null }, target: { lufs: -14 }, presetLabel: 'P', presetFrom: 'x', counts: { speech: 0, film: 1, music: 0, sfx: 0 }, speech: [], notes: [] }), /-inf LUFS.*true peak -inf dBTP/);
  // a wrong (huge) duration is refused before any memory is asked for
  await assert.rejects(buildMaster({ filmDir: a, inputs: { duration: MAX_MIX_SEC + 1, speech: null, bed: [{ kind: 'audio', src: 'x', file: path.join(a, '.takeloop', 'project.json'), start: 0, end: null, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0, rate: 1, loop: false, role: 'film' }], notes: [] }, preset: PRESETS['punchy-social'],
    run: async () => ({ code: 0, stdout: JSON.stringify({ format: { duration: '5000' }, streams: [{ codec_type: 'audio', channels: 2 }] }), stderr: '' }) }), e => e.code === 400 && /at most/.test(e.message));
});

test('mix off puts back the sound editor\'s record: a later timeline edit keeps the untouched original and mixes the clips once', { skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 120e3 }, async () => {
  const dir = scratch('off'), film = path.join(dir, 'film');
  write(path.join(film, '.takeloop', 'project.json'), { title: 'off' });
  fs.mkdirSync(path.join(film, 'audio'), { recursive: true }); fs.mkdirSync(path.join(film, 'vhaudio'), { recursive: true });
  ff('-f', 'lavfi', '-i', 'sine=f=300:d=3', '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', path.join(film, 'audio', 'mix.wav'));
  ff('-f', 'lavfi', '-i', 'sine=f=900:d=0.4', '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', path.join(film, 'vhaudio', 'pop.wav'));
  write(path.join(film, 'tweaks.json'), { v: 1, shots: {}, audio: { clips: [{ id: 'c1', name: 'pop', src: 'vhaudio/pop.wav', kind: 'sfx', t: 1, gain: 1 }] } });
  const p = { id: 'f1', path: film, filmDur: 3, outputs: [] };
  const hub = hubFor(dir, {}, { f1: p });
  const original = sha(path.join(film, 'audio', 'mix.wav'));
  await applySound(p);   // the sound editor: original kept as .vhorig.wav, the clip mixed into audio/mix.wav
  const orig = path.join(film, 'audio', 'mix.vhorig.wav'), recF = path.join(film, '.takeloop', 'sound.json');
  assert.equal(sha(orig), original);
  // the editor wrote its mix a while ago (so a record written now would not match it by accident)
  const old = new Date(Date.now() - 20000); fs.utimesSync(path.join(film, 'audio', 'mix.wav'), old, old);
  write(recF, { ...readJ(recF), written: fs.statSync(path.join(film, 'audio', 'mix.wav')).mtimeMs });
  const rec = readJ(recF), edited = sha(path.join(film, 'audio', 'mix.wav'));
  await hub.mixFilm(p, {});
  assert.equal(readStamp(film).base, 'audio/mix.vhorig.wav');
  assert.ok(readJ(recF).master, 'the master writes its own record while mastered');
  const off = await hub.mixFilm(p, { off: true });
  assert.equal(off.off, true);
  assert.deepEqual(readJ(recF), rec, 'the editor\'s record is back as it was');
  await applySound(p);   // a timeline edit after "off"
  assert.equal(sha(orig), original, 'the untouched original is not overwritten by the edited mix');
  assert.equal(sha(path.join(film, 'audio', 'mix.wav')), edited, 'the clip is mixed once, not twice');
});

test('a preset asked for in autosfx / place is the preset of the mix it rebuilds; place takes music vs effect from the source', { skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 180e3 }, async () => {
  const dir = scratch('preset'), lib = path.join(dir, 'lib'), film = path.join(dir, 'film'), brands = path.join(dir, 'brands');
  fs.mkdirSync(lib, { recursive: true });
  ff('-f', 'lavfi', '-i', 'anoisesrc=d=0.6:a=0.4', path.join(lib, 'air whoosh.wav'));
  ff('-f', 'lavfi', '-i', 'aevalsrc=0.2*sin(2*PI*220*t):s=48000:d=3', '-ac', '2', path.join(lib, 'upbeat-music-bed-120.wav'));
  // the index says it is music; its file is short (3 s) and its name alone would not decide it
  write(path.join(lib, 'library.json'), [{ file: 'upbeat-music-bed-120.wav', kind: 'music', tags: ['music', 'bed'], license: 'CC0' }, { file: 'air whoosh.wav', kind: 'sfx', tags: ['whoosh'], license: 'CC0' }]);
  write(path.join(film, 'data', 'shots.json'), [{ name: 'A', t0: 0, t1: 1.5 }, { name: 'B', t0: 1.5, t1: 3 }]);
  write(path.join(film, '.takeloop', 'project.json'), { title: 'preset', brand: 'calmco' });
  fs.mkdirSync(path.join(film, 'audio'), { recursive: true });
  ff('-f', 'lavfi', '-i', 'sine=f=300:d=3', '-ac', '2', '-af', 'volume=0.2', path.join(film, 'audio', 'mix.wav'));
  write(path.join(brands, 'calmco', 'brand.json'), { name: 'Calm co', sound: { preset: 'calm' } });
  write(path.join(brands, 'nomusic', 'brand.json'), { name: 'No music', music: false });
  const p = { id: 'f1', path: film, filmDur: 3, outputs: [] };
  const hub = hubFor(dir, { lib: [lib], brands }, { f1: p });
  const m0 = await hub.mixFilm(p, {});
  assert.equal(m0.preset, 'calm');
  const a = await hub.ACTIONS.autosfx(p, { preset: 'Punchy social' }, step);
  assert.ok(a.placed.length > 0);
  assert.equal(a.mix.preset, 'punchy-social', 'the rebuilt mix uses the preset asked for');
  assert.ok(Math.abs(a.mix.measured.lufs + 14) <= 1, 'punchy loudness ' + a.mix.measured.lufs);
  // later calls without a preset level their clips with the preset asked for earlier, not the brand's (calm)
  const a2 = await hub.ACTIONS.autosfx(p, {}, step);
  assert.equal(a2.preset, PRESETS['punchy-social'].label); assert.match(a2.presetFrom, /earlier/);
  assert.ok(a2.placed.length > 0 && a2.placed.every(c => c.levelDb === PRESETS['punchy-social'].levels[c.name.split(' ')[0]]), 'cues at the punchy levels');
  assert.equal(a2.mix.preset, 'punchy-social');
  // place: the library.json kind decides (a 3 s music bed is music, at the preset's music level, with fades)
  const id = (await hub.sources.search({ query: 'music', kind: 'music', sources: ['local'] })).items[0].id;
  const pl = await hub.ACTIONS.place(p, { file: id, at: 0.5, preset: 'calm' }, step);
  assert.equal(pl.placed.kind, 'music'); assert.equal(pl.levelDb, PRESETS.calm.music); assert.ok(pl.placed.fin > 0 && pl.placed.fout > 0);
  assert.equal(readStamp(film).presetAsked, 'calm', 'the mix place rebuilt used the preset asked for');
  const beats = await hub.ACTIONS.beats(p, {}, step).catch(e => e);
  assert.ok(!(beats instanceof Error) || !/No music in the film/.test(beats.message), 'beats finds the music bed');
  // a brand with music off refuses it as music (it is not slipped in as an effect)
  write(path.join(film, '.takeloop', 'project.json'), { ...readJ(path.join(film, '.takeloop', 'project.json')), brand: 'nomusic' });
  await assert.rejects(hub.ACTIONS.place(p, { file: id, at: 1 }, step), e => e.code === 409);
  // ... nor when it is placed as an effect (kind sfx): its source says it is music
  const before = readJ(path.join(film, 'tweaks.json')).audio.clips.length;
  await assert.rejects(hub.ACTIONS.place(p, { file: id, at: 1, kind: 'sfx' }, step), e => e.code === 409 && /source says/.test(e.message));
  assert.equal(readJ(path.join(film, 'tweaks.json')).audio.clips.length, before, 'no clip written');
  // an effect is still placed for that brand
  const fx = (await hub.sources.search({ query: 'whoosh', sources: ['local'] })).items[0].id;
  assert.equal((await hub.ACTIONS.place(p, { file: fx, at: 2 }, step)).placed.kind, 'sfx');
});

test('place without a preset after a mix with one: the clip is levelled with the film\'s asked preset', { skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 120e3 }, async () => {
  const dir = scratch('preset-place'), lib = path.join(dir, 'lib'), film = path.join(dir, 'film');
  fs.mkdirSync(lib, { recursive: true });
  ff('-f', 'lavfi', '-i', 'aevalsrc=0.2*sin(2*PI*220*t):s=48000:d=3', '-ac', '2', path.join(lib, 'long-loop.wav'));
  write(path.join(lib, 'library.json'), [{ file: 'long-loop.wav', kind: 'music', tags: ['music'], license: 'CC0' }]);
  write(path.join(film, '.takeloop', 'project.json'), { title: 'pp' });
  fs.mkdirSync(path.join(film, 'audio'), { recursive: true });
  ff('-f', 'lavfi', '-i', 'sine=f=300:d=3', '-ac', '2', '-af', 'volume=0.2', path.join(film, 'audio', 'mix.wav'));
  const p = { id: 'f1', path: film, filmDur: 3, outputs: [] };
  const hub = hubFor(dir, { lib: [lib] }, { f1: p });   // Settings → Sound: Punchy social
  await hub.mixFilm(p, { preset: 'Calm' });
  assert.equal(readStamp(film).presetAsked, 'calm');
  const pl = await hub.ACTIONS.place(p, { file: 'local:0:long-loop.wav', kind: 'music' }, step);
  assert.equal(pl.levelDb, PRESETS.calm.music, 'calm music level, not the Settings preset');
});

test('the film\'s length: project.json DUR read at once; unknown length is said and limits nothing silently; beats decode only what the film can play', async () => {
  const dir = scratch('dur'), lib = path.join(dir, 'lib'), film = path.join(dir, 'film');
  write(path.join(lib, 'long-loop.wav'), 'x');
  write(path.join(film, '.takeloop', 'project.json'), {});
  const p = { id: 'f1', path: film, filmDur: null, outputs: [] };
  const asked = [];
  const hub = hubFor(dir, { lib: [lib], decode: async (f, o) => { asked.push(o.maxSec); return clickTrack(120, 30); } }, { f1: p });
  const r0 = await hub.ACTIONS.beats(p, { file: path.join(lib, 'long-loop.wav') }, step);
  assert.equal(r0.filmDuration, null); assert.equal(r0.filmDurationUnknown, true);
  assert.equal(asked[0], undefined, 'no film length: the decoder\'s own cap');
  assert.match(resultText('beats', r0), /length is not known/);
  // a hand edit of project.json counts before the next scan
  write(path.join(film, '.takeloop', 'project.json'), { render: { env: { DUR: 10 } } });
  const r1 = await hub.ACTIONS.beats(p, { file: path.join(lib, 'long-loop.wav') }, step);
  assert.equal(r1.filmDuration, 10); assert.ok(!r1.filmDurationUnknown);
  assert.ok(r1.filmBeats.length > 0 && r1.filmBeats.every(t => t <= 10.01));
  assert.equal(asked[1], 30, 'decoded no further than the film needs (at least 30 s for a steady tempo)');
  write(path.join(film, '.takeloop', 'project.json'), { render: { env: { DUR: 120 } } });
  await hub.ACTIONS.beats(p, { file: path.join(lib, 'long-loop.wav') }, step);
  assert.equal(asked[2], 125);
  // a length the scan knows (rendered output, composition) is kept; project.json is read only when it knows none
  p.filmDur = 4;
  assert.equal((await hub.ACTIONS.beats(p, { file: path.join(lib, 'long-loop.wav') }, step)).filmDuration, 4);
  p.filmDur = null;
  // the mix of a film of unknown length is not cut to its longest music bed
  const probe = async () => ({ code: 0, stdout: JSON.stringify({ format: { duration: '30' }, streams: [{ codec_type: 'audio', channels: 2 }] }), stderr: '' });
  const bed = [{ kind: 'audio', src: 'x', file: path.join(lib, 'long-loop.wav'), start: 0, end: null, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0, rate: 1, loop: false, role: 'music' }];
  await assert.rejects(buildMaster({ filmDir: film, inputs: { duration: null, speech: null, bed, notes: [] }, preset: PRESETS['punchy-social'], run: probe }), e => e.code === 400 && /length is not known/.test(e.message));
});

test('timeline save merged with clips the hub wrote meanwhile (autosfx cues are not lost; replaced cues stay gone)', () => {
  const c = (id, t, extra = {}) => ({ id, src: 'vhaudio/x.wav', kind: 'sfx', t, gain: 1, ...extra });
  const base = [c('mine', 1), c('a1', 2, { auto: 'cut' }), c('gone', 3)];
  // the editor nudged "mine", deleted "gone"; meanwhile autosfx replaced a1 with b1 and b2
  const mine = [c('mine', 1.2), c('a1', 2, { auto: 'cut' })];
  const theirs = [c('mine', 1), c('gone', 3), c('b1', 2.1, { auto: 'cut' }), c('b2', 2.6, { auto: 'keyword' })];
  const r = mergeClips(base, mine, theirs);
  assert.deepEqual(r.clips.map(x => [x.id, x.t]), [['mine', 1.2], ['b1', 2.1], ['b2', 2.6]]);
  assert.equal(r.changed, true);
  // a cue the user edited is kept even though the hub replaced it
  assert.deepEqual(mergeClips(base, [c('a1', 2.5, { auto: 'cut' })], [c('b1', 2.1)]).clips.map(x => x.id), ['a1', 'b1']);
  // a cue the user nudged after autosfx replaced it with a new cue of the same rule near it: one whoosh per cut
  const b2 = [c('alr', 3.3, { auto: 'cut' })];
  const m2 = mergeClips(b2, [c('alr', 3.5, { auto: 'cut' })], [c('ap9', 3.3, { auto: 'cut' })]);
  assert.deepEqual(m2.clips.map(x => x.id), ['ap9']); assert.equal(m2.changed, true);
  // ... but a new cue of another rule, or far from it, does not replace the user's edit
  assert.deepEqual(mergeClips(b2, [c('alr', 3.5, { auto: 'cut' })], [c('k1', 3.4, { auto: 'keyword' })]).clips.map(x => x.id), ['alr', 'k1']);
  assert.deepEqual(mergeClips(b2, [c('alr', 3.5, { auto: 'cut' })], [c('far', 8, { auto: 'cut' })]).clips.map(x => x.id), ['alr', 'far']);
  // the editor's protocol over two saves (ui/review/soundedit.js save): save 1 adds N and comes back merged (the hub had
  // added X); before the editor shows that list the user deletes N; save 2 sends the list save 1 sent as its base
  const b0 = [c('k', 1)], sent1 = [c('k', 1), c('N', 2)], hubNow = [c('k', 1), c('X', 4, { auto: 'cut' })];
  const s1 = mergeClips(b0, sent1, hubNow);
  assert.equal(s1.changed, true); assert.deepEqual(s1.clips.map(x => x.id), ['k', 'N', 'X']);
  const s2 = mergeClips(sent1, [c('k', 1.1)], s1.clips);
  assert.deepEqual(s2.clips.map(x => [x.id, x.t]), [['k', 1.1], ['X', 4]], 'X kept, N stays deleted');
  assert.deepEqual(mergeClips(b0, [c('k', 1.1)], s1.clips).clips.map(x => x.id), ['k', 'N', 'X'], 'the old base would bring N back');
  assert.deepEqual(mergeClips(s1.clips, [c('k', 1.1)], s1.clips).clips.map(x => x.id), ['k'], 'the merged list as base would drop X');
  // nothing changed on the hub: the editor's list as it is
  const same = mergeClips(base, mine, base);
  assert.deepEqual(same.clips, mine); assert.equal(same.changed, false);
});

test('CREDITS.md: a licence URL with Markdown characters is left out', () => {
  const md = creditsMd('T', [{ title: 'S', creator: 'C', licence: 'CC BY', licenceUrl: 'https://x.org/a)](https://evil.example/x', kind: 'sound' }, { title: 'S2', licence: 'CC0', licenceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/' }]);
  assert.ok(!/evil/.test(md), md);
  assert.match(md, /\(CC BY\)/); assert.match(md, /CC0: https:\/\/creativecommons\.org\/publicdomain\/zero\/1\.0\//);
});

test('runProcess: a timeout kills a hanging child and answers at once', async () => {
  const t0 = Date.now();
  const r = await runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { timeout: 400 });
  assert.equal(r.code, -1); assert.equal(r.timedOut, true);
  assert.ok(Date.now() - t0 < 5000, 'answered in ' + (Date.now() - t0) + ' ms');
  assert.equal((await runProcess(process.execPath, ['-e', 'process.stdout.write("ok")'])).stdout, 'ok', 'the two-argument call still works');
});
