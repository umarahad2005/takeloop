// The hub glue of Phase 9 sound (server/sound-hub.js) on scratch films: autosfx keeps the user's clips and the cues the
// user changed or deleted, places only its untouched cues again, a preset asked for stays through rebuilds, the base never carries clips twice, a brand with music off,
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

test('hub: autosfx keeps the user\'s clips and the cues the user moved, muted or deleted; a preset asked for stays; the base has no clip twice; music off', { skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 180e3 }, async () => {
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
  assert.ok(fs.existsSync(path.join(film, '.takeloop', 'autosfx.json')), 'the run is recorded');
  // the user moves the cut's whoosh, mutes the logo's impact, deletes the keyword pop and adds a clip of their own; a
  // new run keeps all of that as the user left it and places only the untouched cues again (as they were: same ids)
  const mine = { id: 'mine', name: 'my sound', src: a1.placed[0].src, kind: 'sfx', t: 3.5, gain: 1 };
  const before = tw(), byRule = r => before.find(c => c.auto === r);
  const edited = before.filter(c => c.auto !== 'keyword').map(c => (c.auto === 'cut' ? { ...c, t: c.t + 0.2 } : c.auto === 'logo' ? { ...c, mute: true } : c));
  write(path.join(film, 'tweaks.json'), { v: 1, shots: {}, audio: { clips: [...edited, mine] } });
  const a2 = await hub.ACTIONS.autosfx(p, {}, step);
  assert.equal(a2.kept, 1); assert.ok(tw().some(c => c.id === 'mine' && !c.auto));
  const after = tw(), get = r => after.filter(c => c.auto === r);
  assert.deepEqual(get('cut').map(c => [c.id, c.t]), [[byRule('cut').id, +(byRule('cut').t + 0.2).toFixed(3)]], 'the moved whoosh stays where the user put it, not twice');
  assert.deepEqual(get('logo').map(c => [c.id, c.mute]), [[byRule('logo').id, true]], 'the muted impact stays muted');
  assert.equal(get('keyword').length, 0, 'the deleted pop is not placed again');
  // the untouched cues are placed again exactly as they were: the same clips (also when the moved whoosh now shares a lane)
  for (const r of ['cta', 'button']) assert.deepEqual(get(r), [byRule(r)], `the untouched ${r} cue`);
  assert.deepEqual(a2.keptUser.map(c => c.kind).sort(), ['impact', 'whoosh']); assert.deepEqual(a2.skippedDeleted.map(c => c.kind), ['pop']);
  // a third run: still the same (the touched cues stay touched, the tombstone stays)
  await hub.ACTIONS.autosfx(p, {}, step);
  assert.deepEqual(tw().map(c => c.id).sort(), after.map(c => c.id).sort());
  // reset: every automatic cue placed afresh (the user's own clip still stays)
  const a3 = await hub.ACTIONS.autosfx(p, { reset: true }, step);
  assert.equal(a3.reset, true); assert.equal(tw().filter(c => c.auto).length, 5); assert.ok(tw().some(c => c.id === 'mine'));
  assert.ok(!tw().some(c => c.auto && c.mute), 'reset un-mutes'); assert.equal(a3.keptUser.length + a3.skippedDeleted.length, 0);
  // a copy the user made of a cue (an older timeline kept its "auto" mark) is the user's own: the next run keeps it; a
  // renamed scene gives the whoosh placed again its new name (same clip otherwise)
  const btn = tw().find(c => c.auto === 'button'), cut0 = tw().find(c => c.auto === 'cut');
  assert.match(cut0.name, /Offer/);
  write(path.join(film, 'tweaks.json'), { v: 1, shots: {}, audio: { clips: [...tw(), { ...btn, id: 'zdup01', t: +(btn.t + 0.6).toFixed(3) }] } });
  write(path.join(film, 'data', 'shots.json'), [{ name: 'Intro', t0: 0, t1: 1.6 }, { name: 'Deal', t0: 1.6, t1: 3 }, { name: 'Logo', t0: 3, t1: 4 }]);
  const a4 = await hub.ACTIONS.autosfx(p, {}, step);
  assert.ok(tw().some(c => c.id === 'zdup01'), 'the copied cue stays'); assert.equal(a4.kept, 2);
  const cut1 = tw().find(c => c.auto === 'cut');
  assert.equal(cut1.id, cut0.id); assert.match(cut1.name, /Deal/); assert.match(a4.placed.find(c => c.auto === 'cut').name, /Deal/);
  assert.equal(a4.placed.find(c => c.auto === 'cut').unchanged, undefined, 'a renamed cue is not reported unchanged');
  write(path.join(film, 'tweaks.json'), { v: 1, shots: {}, audio: { clips: tw().filter(c => c.id !== 'zdup01') } });
  // tweaks.json gone: the record cannot say what the user deleted; it is ignored (said in the notes) and the cues come back
  fs.rmSync(path.join(film, 'tweaks.json'));
  const a6 = await hub.ACTIONS.autosfx(p, {}, step);
  assert.equal(tw().filter(c => c.auto).length, 5); assert.equal(a6.skippedDeleted.length, 0);
  assert.ok(a6.notes.some(n => /does not match the clips/.test(n)));
  // every automatic cue deleted on the timeline (an empty list but for the user's clip): none comes back, no stale note
  write(path.join(film, 'tweaks.json'), { v: 1, shots: {}, audio: { clips: [mine] } });
  const a5 = await hub.ACTIONS.autosfx(p, {}, step);
  assert.equal(tw().filter(c => c.auto).length, 0, 'deleted cues stay deleted'); assert.equal(a5.skippedDeleted.length, 5);
  assert.ok(!a5.notes.some(n => /does not match/.test(n)));
  await hub.ACTIONS.autosfx(p, { reset: true }, step);
  assert.equal(tw().filter(c => c.auto).length, 5); assert.ok(tw().some(c => c.id === 'mine'));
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

test('hub: autosfx after both cuts shift +0.25 s: the deleted whoosh stays deleted, the kept one follows its own cut', { skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 120e3 }, async () => {
  const dir = scratch('shift'), lib = path.join(dir, 'lib'), film = path.join(dir, 'film');
  fs.mkdirSync(lib, { recursive: true });
  ff('-f', 'lavfi', '-i', 'anoisesrc=d=0.6:a=0.4', path.join(lib, 'air whoosh.wav'));
  write(path.join(film, 'data', 'shots.json'), [{ name: 'Intro', t0: 0, t1: 1 }, { name: 'Alpha', t0: 1, t1: 1.5 }, { name: 'Beta', t0: 1.5, t1: 4 }]);
  write(path.join(film, 'voice', 'words.json'), [{ w: 'Book', start: 2.8, end: 3.1 }]);
  write(path.join(film, '.takeloop', 'project.json'), { title: 'shift' });
  const p = { id: 'f2', path: film, filmDur: 4, outputs: [] };
  const hub = createSoundHub({ project: id => (id === 'f2' ? p : null), config: () => ({ sound: { localFolders: [lib], nonCommercial: false }, soundLibDir: path.join(dir, 'own') }), baseDir: () => path.join(dir, 'ws'),
    dataDir: path.join(dir, 'data'), brandsDir: () => path.join(dir, 'brands'), broadcast: () => { }, sfxDir: null });
  const step = () => { };
  const tw = () => JSON.parse(fs.readFileSync(path.join(film, 'tweaks.json'), 'utf8')).audio.clips;
  await hub.ACTIONS.autosfx(p, { reset: true }, step);
  const cuts = () => tw().filter(c => c.auto === 'cut');
  assert.deepEqual(cuts().map(c => c.name).sort(), ['whoosh · cut to Alpha', 'whoosh · cut to Beta']);
  write(path.join(film, 'tweaks.json'), { v: 1, shots: {}, audio: { clips: tw().filter(c => !/Beta/.test(c.name || '')) } });
  write(path.join(film, 'data', 'shots.json'), [{ name: 'Intro', t0: 0, t1: 1.25 }, { name: 'Alpha', t0: 1.25, t1: 1.75 }, { name: 'Beta', t0: 1.75, t1: 4 }]);
  const a = await hub.ACTIONS.autosfx(p, {}, step);
  assert.deepEqual(cuts().map(c => c.name), ['whoosh · cut to Alpha'], 'Alpha keeps its whoosh, Beta stays deleted');
  assert.deepEqual(a.skippedDeleted.map(c => [c.kind, c.at]), [['whoosh', 1.75]]);
});

test('hub: an Openverse sound with no category keeps only a guessed kind: place decides by its length, a music-off brand refuses a long one; a record with no licence link (written before) and a local CC0 sound get its licence link in the credit', { skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 120e3 }, async () => {
  const dir = scratch('ov-nocat'), film = path.join(dir, 'film'), quiet = path.join(dir, 'quiet'), brands = path.join(dir, 'brands');
  // a 24 s recording a real search would return as Freesound with no category; words that say "rain", not music
  const wav = path.join(dir, 'rain.wav'); ff('-f', 'lavfi', '-i', 'anoisesrc=d=24:a=0.2', wav);
  const answer = { result_count: 1, results: [{ id: '12121212-1111-4222-8333-444444444444', title: 'Rain on a roof', foreign_landing_url: 'https://freesound.example/s/1', url: 'https://cdn.freesound.example/previews/1-hq.wav', creator: 'someone', license: 'cc0', license_version: '1.0', provider: 'freesound', source: 'freesound', category: null, filetype: 'wav', duration: 24000, tags: [{ name: 'rain' }, { name: 'ambient' }] }] };
  const fetch = async u => (String(u).startsWith('https://api.openverse.org/') ? new Response(JSON.stringify(answer), { status: 200 }) : new Response(fs.readFileSync(wav), { status: 200, headers: { 'content-type': 'audio/wav' } }));
  for (const [f, brand] of [[film, null], [quiet, 'quiet']]) { write(path.join(f, '.takeloop', 'project.json'), brand ? { title: 'q', brand } : { title: 'f' }); fs.mkdirSync(path.join(f, 'audio'), { recursive: true }); ff('-f', 'lavfi', '-i', 'sine=f=300:d=4', '-ac', '2', path.join(f, 'audio', 'mix.wav')); }
  write(path.join(brands, 'quiet', 'brand.json'), { name: 'Quiet', music: false });
  const older = path.join(dir, 'older'); write(path.join(older, '.takeloop', 'project.json'), { title: 'o' }); fs.mkdirSync(path.join(older, 'audio'), { recursive: true }); ff('-f', 'lavfi', '-i', 'sine=f=300:d=4', '-ac', '2', path.join(older, 'audio', 'mix.wav'));
  const films = { f1: { id: 'f1', path: film, filmDur: 4, outputs: [] }, f2: { id: 'f2', path: quiet, filmDur: 4, outputs: [] }, f3: { id: 'f3', path: older, filmDur: 4, outputs: [] } };
  const lib = path.join(dir, 'lib'); fs.mkdirSync(lib, { recursive: true }); ff('-f', 'lavfi', '-i', 'sine=f=900:d=0.2', path.join(lib, 'pop.wav'));
  write(path.join(lib, 'library.json'), [{ file: 'pop.wav', name: 'Pop', tags: 'pop', kind: 'sfx', license: 'cc0', creator: 'Example Creator' }]);
  const hub = createSoundHub({ project: id => films[id] || null, config: () => ({ sound: { localFolders: [lib], nonCommercial: false, preset: 'punchy-social' }, soundLibDir: path.join(dir, 'own') }), baseDir: () => path.join(dir, 'ws'),
    dataDir: path.join(dir, 'data'), brandsDir: () => brands, sfxDir: null, fetch, lookup: async () => [{ address: '93.184.216.34', family: 4 }], env: { TAKELOOP_OPENVERSE: 'on' } });
  const step = () => { };
  const found = await hub.sources.search({ query: 'rain', kind: 'sfx', sources: ['openverse'] });
  assert.equal(found.items.length, 1, 'an effects search shows the long rain recording');
  const id = found.items[0].id;
  const got = await hub.sources.fetchItem(id);
  assert.equal(got.kind, null); assert.equal(got.record.kind, null); assert.equal(got.record.kindGuess, 'sfx');
  // a music-off brand: a 24 s sound with no kind from its source is a bed by length, so it is refused…
  await assert.rejects(hub.ACTIONS.place(films.f2, { file: id, at: 0 }, step), e => e.code === 409 && /music off/.test(e.message));
  // …unless placed as an effect on purpose
  const asSfx = await hub.ACTIONS.place(films.f2, { file: id, at: 0, kind: 'sfx' }, step);
  assert.equal(asSfx.placed.kind, 'sfx');
  const bed = await hub.ACTIONS.place(films.f1, { file: id, at: 0 }, step);
  assert.equal(bed.placed.kind, 'music', 'without kind: music by its length, as before');
  const src = JSON.parse(fs.readFileSync(path.join(film, '.takeloop', 'sources.json'), 'utf8'));
  assert.equal(src[0].license, 'CC0');
  // a download recorded before licence links were kept: its record has no licenceUrl; placed in a film with no credit for
  // it yet, the credit still gets CC0's own link (the search result's own link is not involved here)
  const licFile = path.join(path.dirname(path.dirname(got.file)), 'licences.json'), lic = JSON.parse(fs.readFileSync(licFile, 'utf8'));
  const rel = Object.keys(lic.items).find(k => lic.items[k].id === id); assert.ok(rel); delete lic.items[rel].licenceUrl; write(licFile, lic);
  await hub.ACTIONS.place(films.f3, { file: id, at: 0, kind: 'sfx' }, step);
  const src3 = JSON.parse(fs.readFileSync(path.join(older, '.takeloop', 'sources.json'), 'utf8'));
  assert.equal(src3.length, 1); assert.equal(src3[0].licenseUrl, 'https://creativecommons.org/publicdomain/zero/1.0/');
  // a record written before kindBy (the search's guess saved as its kind, "music"): no kind from the source, so placed as an
  // effect it is allowed in the music-off brand (its id and its library id alike)
  lic.items[rel].kind = 'music'; delete lic.items[rel].kindGuess; delete lic.items[rel].kindBy; write(licFile, lic);
  assert.equal((await hub.ACTIONS.place(films.f2, { file: id, at: 1, kind: 'sfx' }, step)).placed.kind, 'sfx');
  const libId = (await hub.sources.search({ query: 'rain', sources: ['library'] })).items[0];
  assert.deepEqual([libId.kind, libId.kindBy], ['sfx', 'words'], 'the library lists the guess from the words, marked as one');
  assert.equal((await hub.ACTIONS.place(films.f2, { file: libId.id, at: 2, kind: 'sfx' }, step)).placed.kind, 'sfx');
  // a local CC0 sound whose library.json gives no licence link: its credit gets CC0's own link
  await hub.ACTIONS.place(films.f1, { file: (await hub.sources.search({ query: 'pop', sources: ['local'] })).items[0].id, at: 1 }, step);
  const pop = JSON.parse(fs.readFileSync(path.join(film, '.takeloop', 'sources.json'), 'utf8')).find(x => x.title === 'Pop');
  assert.equal(pop.licenseUrl, 'https://creativecommons.org/publicdomain/zero/1.0/'); assert.equal(pop.creator, 'Example Creator');
});
