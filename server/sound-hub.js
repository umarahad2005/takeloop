// The hub side of sound (Phase 9): the Sounds page's search / download / play, and the jobs behind tl_sound
// (fetch, place, autosfx, beats, mix). Heavy work runs as jobs in ONE lane for the whole hub (a download, a beat
// detection or a mix at a time); tl_sound polls a job and cancels it when the user presses Stop.
//   GET  /api/sound/sources                  the sources and what this computer has (Earshot detected only)
//   GET  /api/sound/search?q=&license=&kind=&sources=
//   POST /api/sound/job {action, project?, args}   → a job; GET /api/sound/job/:id?wait=s; POST /api/sound/job/:id/cancel
//   GET  /api/sound/play?id=                 a downloaded / local sound for the Sounds page player
//   GET  /api/project/:id/sound/beats        <film>/sound/beats.json (the timeline draws its ticks)
//   GET  /api/project/:id/sound/master       the film's mix stamp (.takeloop/soundmix.json) and its preset
//   POST /api/project/:id/sound/snap         "Snap cuts to beats": the beat list goes to the agent as a note
import fs from 'node:fs';
import path from 'node:path';
import { createSoundSources, AUDIO_RE, LICENCES } from './sound-sources.js';
import { PRESETS, DEFAULT_PRESET, presetOf, SFX_KINDS } from './sound-settings.js';
import { planCues, pickSounds, kindScore, placement, gainFor, laneFor, autoState, cueFates, autoRecord, cueFingerprint, layLanes } from './autosfx.js';
import { decodeMono, detectBeats } from './beats.js';
import { buildMaster, gatherInputs, enableStamp, readStamp, isMastered, stampFile, MIX_REL } from './soundmix.js';
import { runProcess, clipTree } from './hfaudio.js';
import { filmMetaDir } from './compat.js';
import { filmBrandName, findBrandDir, readBrandJson } from './filmdata.js';
import { readCaptions } from './captions.js';
import { scenesOf } from './scenes.js';
import { readVoiceMeta, recordSource } from './voice/index.js';
import { readTweaksStrict, mergeTweaks, writeTweaks } from './tweaks.js';
import * as soundEdit from './soundedit.js';
import { audioOf } from './live.js';
import { isInside, norm } from './util.js';

const err = (m, code = 400) => Object.assign(new Error(m), { code });
const readJ = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const r3 = x => Math.round(x * 1000) / 1000;
const TYPES = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac' };

export function createSoundHub({
  project, config, baseDir, dataDir, brandsDir = () => null, tools = {}, run = runProcess, fetch: fetchFn = globalThis.fetch, decode = decodeMono,
  broadcast = () => { }, addNote = null, env = process.env, now = () => new Date(), sfxDir = null, lookup = null,
} = {}) {
  const ffmpeg = () => tools.ffmpeg || 'ffmpeg', ffprobe = () => tools.ffprobe || 'ffprobe';
  const soundsDir = () => path.join(baseDir(), 'sounds');
  const runOpts = (cmd, args, o = {}) => run(cmd, args, o);
  const sources = createSoundSources({ fetch: fetchFn, run: runOpts, settings: () => config().sound, soundsDir, cacheDir: path.join(dataDir, 'sound-cache'), libDir: () => config().soundLibDir, sfxDir, env, now, ...(lookup ? { lookup } : {}) });
  soundEdit.setExtraSoundRoots(f => sources.knownFile(f));
  // the timeline's sound picker and its "add from library" obey the same licence rule as tl_sound (an NC download
  // is not offered once "non-commercial project" is off)
  soundEdit.setSoundGate?.(f => sources.fileUsable(f));

  // ---------- a film's sound facts
  const metaOf = p => readJ(path.join(filmMetaDir(p.path), 'project.json'), {}) || {};
  function brandOf(p) { const meta = metaOf(p), name = filmBrandName(meta); return { meta, name, brand: name ? readBrandJson(findBrandDir(p.path, name, brandsDir(), env)) : null }; }
  function presetFor(p, asked = null) {
    const { brand, name } = p ? brandOf(p) : {};
    if (asked) { const x = presetOf(asked); if (!x) throw err(`Unknown preset "${asked}" (presets: ${Object.values(PRESETS).map(v => v.label).join(', ')})`); return { preset: x, from: 'asked' }; }
    const b = presetOf(brand?.sound?.preset); if (b) return { preset: b, from: `brand ${name}` };
    const s = presetOf(config().sound?.preset); if (s) return { preset: s, from: 'Settings → Sound' };
    return { preset: PRESETS[DEFAULT_PRESET], from: 'default' };
  }
  const musicOn = p => brandOf(p).brand?.music !== false;
  const isHf = p => !!(p && !p.studio && p.filmType === 'hyperframes');
  // the film's length: the scan's (rendered output, render.env.DUR, composition), else project.json read now (live.dur,
  // then render.env.DUR: a hand edit counts before the next scan); 0 = not known
  const durationOf = p => { if (+p.filmDur || +p.hyperframes?.duration) return +p.filmDur || +p.hyperframes.duration; const m = metaOf(p); return +m.live?.dur || +m.render?.env?.DUR || 0; };
  // the preset of a film's clips and mix: asked for now, else the one asked for in an earlier call (the mix stamp)
  const presetNow = (p, asked) => { const kept = asked ? null : readStamp(p.path)?.presetAsked || null; const got = presetFor(p, asked || kept); return kept ? { ...got, from: 'an earlier call' } : got; };
  function voiceOf(p) {
    const vm = readVoiceMeta(p.path), name = vm.current && vm.takes[vm.current] ? vm.current : Object.keys(vm.takes).pop();
    const t = name ? vm.takes[name] : null; if (!t?.file) return null;
    const f = path.join(p.path, t.file); return fs.existsSync(f) ? { file: f, offset: +t.offset || 0, name } : null;
  }
  const tweaksFile = p => path.join(p.path, 'tweaks.json');
  // the last autosfx run: which cues it placed (server/autosfx.js autoState), so a new run keeps the user's changes
  const autoRecordFile = p => path.join(filmMetaDir(p.path), 'autosfx.json');
  function writeRecord(f, rec) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(rec, null, 1)); fs.renameSync(t, f); }
  const clipsOf = p => { try { return readTweaksStrict(tweaksFile(p)).audio?.clips || []; } catch { return []; } };
  // tweaks.json gone or without a clip list: the clips cannot say which recorded cues the user deleted (autoState clipsLost)
  const clipsLost = p => { try { return !Array.isArray(readTweaksStrict(tweaksFile(p)).audio?.clips); } catch { return true; } };
  function writeClips(p, clips) {
    const f = tweaksFile(p);
    const out = mergeTweaks(readTweaksStrict(f), { audio: { clips } }, { cleanAudio: soundEdit.cleanAudio });
    writeTweaks(f, out);
    broadcast('sound-clips', { project: p.id });
    return out.audio.clips;
  }
  // the film's scenes: stored by the live preview / shots.json, else a HyperFrames composition's top-level clips
  async function scenesFor(p) {
    const s = scenesOf(p);
    if (s.scenes.length) return { scenes: s.scenes, source: s.source };
    if (isHf(p)) {
      const tree = await clipTree(p.path, { page: metaOf(p).live?.page || 'index.html' });
      const kids = (tree?.children || []).filter(n => !n.audio && Number.isFinite(n.start)).sort((a, b) => a.start - b.start);
      if (kids.length) return { scenes: kids.map((n, i) => ({ name: n.name || `clip ${i + 1}`, t0: n.start, t1: Number.isFinite(n.dur) ? n.start + n.dur : (kids[i + 1]?.start ?? tree.dur ?? n.start + 1) })), source: 'composition timeline' };
    }
    return { scenes: [], source: null };
  }

  // ---------- the record of a sound used in a film (its .takeloop/sources.json → CREDITS.md)
  function creditFilm(p, src, rec, title) {
    if (!rec || !(rec.licence || rec.creator)) return false;
    recordSource(p.path, { file: src, title: rec.title || title, creator: rec.creator || null, url: rec.url || null, license: rec.licence ? (LICENCES[rec.licence] ? LICENCES[rec.licence].label + (rec.licenceVersion && !['cc0', 'pdm'].includes(rec.licence) ? ' ' + rec.licenceVersion : '') : rec.licence) : null,
      licenseUrl: rec.licenceUrl || LICENCES[rec.licence]?.url || null, attribution: rec.attribution || null, source: rec.source || 'sound', kind: 'sound', addedAt: now().toISOString() });
    return true;
  }
  // a sound file → copied into <film>/vhaudio/ (reused when it is there), its peak level measured
  async function bring(p, file) {
    const r = await soundEdit.addFromLibrary(p, file);
    const peak = await peakDb(path.join(p.path, r.src));
    return { ...r, peak };
  }
  async function peakDb(file) {
    const r = await run(ffmpeg(), ['-hide_banner', '-nostats', '-i', file, '-af', 'volumedetect', '-f', 'null', '-']);
    const m = /max_volume:\s*(-?[\d.]+|-inf) dB/.exec(String(r.stderr || ''));
    return m ? (m[1] === '-inf' ? -Infinity : +m[1]) : 0;
  }
  // a search id, a path in an allowed folder or a file in the film → { file, record }
  async function resolveSound(spec, p = null) {
    const s = String(spec || '').trim(); if (!s) throw err('Name the sound: an id from tl_sound search, or a file');
    if (/^(openverse|local|library):/.test(s)) return sources.fetchItem(s);
    // normalised first: "<film>\..\..\x.wav" is not inside the film
    const f = path.isAbsolute(s) ? path.resolve(s) : p ? path.resolve(p.path, s) : null;
    if (!f || !AUDIO_RE.test(f) || !fs.existsSync(f)) throw err(`No sound file ${s}`, 404);
    if (p && isInside(f, p.path)) return { file: f, record: null, inFilm: true };
    if (!sources.knownFile(f)) throw err('That file is outside your sound folders: add its folder in Settings → Sound (local sound folders), or put it in the film folder', 403);
    // a path gets the same licence check as its search id (an NC download stays out of a commercial film)
    const record = sources.checkFile(f);
    return { file: f, record, kind: record?.kind || null };
  }

  // ---------- actions (run as jobs)
  async function doFetch(_p, { id }, step) {
    step('fetching ' + id);
    const r = await sources.fetchItem(id);
    return { id, source: r.source, file: r.file, reused: !!r.reused, record: r.record || null };
  }
  async function doPlace(p, a, step) {
    if (!p) throw err('place needs a film (project)');
    const got = await resolveSound(a.file || a.id, p);
    const kind = a.kind === 'music' || a.kind === 'sfx' ? a.kind : null;
    step('copying the sound into the film');
    let src, name, dur, peak;
    if (got.inFilm && /^vhaudio[\\/]/.test(path.relative(p.path, got.file))) { src = path.relative(p.path, got.file).split(path.sep).join('/'); name = path.basename(got.file).replace(/\.[^.]+$/, ''); dur = 0; peak = await peakDb(got.file); }
    else if (got.inFilm) throw err('A file already in the film: put it in the film\'s vhaudio/ folder, or name it by its id from tl_sound search');
    else ({ src, name, dur, peak } = await bring(p, got.file));
    // music or effect: asked for, else what the source knows (library.json kind, the Openverse category, the licence
    // record, the words the search showed), else the length
    const known = got.kind === 'music' || got.kind === 'sfx' ? got.kind : got.record?.kind === 'music' || got.record?.kind === 'sfx' ? got.record.kind : null;
    const isMusic = kind ? kind === 'music' : known ? known === 'music' : dur > 20;
    // a sound its source calls music stays out of a music-off brand, also when it is placed as an effect
    if ((isMusic || known === 'music') && !musicOn(p)) throw err(`The film's brand (${brandOf(p).name}) has music off (brand.json "music": false): ${isMusic ? 'no music bed was placed' : 'this sound is music (its source says so), so it was not placed as an effect either'}.`, 409);
    const { preset } = presetNow(p, a.preset);
    // an effect's level: the preset's for the kind its name and tags fit best (pop, whoosh…), else a hit's
    const sfxKind = SFX_KINDS.map(k => [k, kindScore(k, { title: name, tags: got.record?.tags || [] })]).sort((x, y) => y[1] - x[1]).find(([, s]) => s >= 3)?.[0] || 'hit';
    const levelDb = Number.isFinite(+a.gain) ? +a.gain : isMusic ? preset.music : preset.levels[sfxKind];
    const t = Math.max(0, +a.at || 0), clips = clipsOf(p);
    const clip = { id: 'c' + Math.random().toString(36).slice(2, 8), name: String(a.name || name).slice(0, 80), src, kind: isMusic ? 'music' : 'sfx', t: r3(t), gain: r3(gainFor(levelDb, peak)), fin: isMusic ? 1.5 : 0, fout: isMusic ? 2 : 0, trim: 0, len: null, loop: !!a.loop, mute: false, dur: r3(dur || 0) };
    if (!isMusic) clip.lane = laneFor(clips, t, dur || 0.5);
    writeClips(p, [...clips, clip]);
    const credited = creditFilm(p, src, got.record, name);
    if (isMastered(p.path)) { step('rebuilding the mix'); await mixFilm(p, a.preset ? { preset: a.preset } : {}, step); }
    return { placed: clip, levelDb, peakDb: peak, credited, record: got.record || null, mastered: isMastered(p.path) };
  }

  async function doAutosfx(p, a, step) {
    if (!p) throw err('autosfx needs a film (project)');
    const { preset, from } = presetNow(p, a.preset);
    step('reading the film (scenes, captions, markers)');
    const { scenes, source: sceneSource } = await scenesFor(p);
    const { meta, brand } = brandOf(p);
    const cap = readCaptions(p.path, { meta, metaDir: filmMetaDir(p.path), brandStyle: brand?.captionStyle });
    const lines = cap.ok ? cap.lines : [], words = cap.ok ? lines.flatMap(l => l.words || []) : [];
    const markers = meta.sound && typeof meta.sound === 'object' ? meta.sound : {};
    const keywords = Array.isArray(a.keywords) && a.keywords.length ? a.keywords : Array.isArray(markers.keywords) ? markers.keywords : null;
    const duration = durationOf(p) || Math.max(0, ...scenes.map(s => s.t1), ...lines.map(l => l.end));
    const cues = planCues({ scenes, words, lines, markers, duration, keywords });
    step('picking sounds by tag');
    const picks = pickSounds(sources.offline());
    const missing = SFX_KINDS.filter(k => !picks[k] && cues.some(c => c.kind === k));
    const notes = [];
    if (!scenes.length) notes.push('no scene list: no whooshes on cuts (open the film in the live preview once, or give data/shots.json)');
    if (!cap.ok) notes.push('no captions: no pops on keywords (tl_voice align / captions first)');
    else if (!cues.some(c => c.kind === 'pop')) notes.push(`no keyword captions found (${keywords ? 'none of the keywords given is spoken' : 'no number, word in capitals or "!" word'}): pass keywords for pops`);
    if (!Object.values(picks).some(Boolean)) {
      return { placed: [], cues, preset: preset.label, presetFrom: from, missing: SFX_KINDS, notes: [...notes, 'No sound effects on this computer to pick from: download some first (tl_sound search {query:"whoosh", kind:"sfx"} → fetch), add a local sound folder in Settings → Sound, or build the ready-made effects.'], sceneSource };
    }
    for (const k of missing) notes.push(`no "${k}" sound in the library: its ${cues.filter(c => c.kind === k).length} cue(s) were skipped (tl_sound search {query:"${k}"} → fetch, then run autosfx again)`);
    // bring each picked sound into the film once
    const brought = {};
    for (const k of SFX_KINDS) if (picks[k] && cues.some(c => c.kind === k)) { step(`copying the ${k} sound`); const got = await sources.fetchItem(picks[k].id); brought[k] = { ...(await bring(p, got.file)), record: got.record, title: picks[k].title }; }
    // the user's own clips stay, and so do the automatic cues the user moved, muted, re-levelled or deleted (the record of
    // the last run, .takeloop/autosfx.json); only untouched automatic cues are placed again (reset: all of them)
    const recF = autoRecordFile(p), state = autoState(clipsOf(p), a.reset ? null : readJ(recF, null), { reset: !!a.reset, clipsLost: clipsLost(p) });
    if (state.stale) notes.push('the record of the last run (.takeloop/autosfx.json) does not match the clips in tweaks.json (restored, rewritten or not saved after a run): it was ignored, so the automatic cues were placed afresh and no cue counts as deleted by the user');
    const placed = [], made = [], keptUser = [], skippedDeleted = [], plan = [];
    // every planned cue meets its own recorded cue in one match (a neighbour's tombstone never takes it)
    const placeable = cues.filter(c => brought[c.kind]), fates = cueFates(state, placeable);
    for (const [ci, c] of placeable.entries()) {
      const b = brought[c.kind], fate = fates[ci];
      if (fate.fate === 'deleted') { skippedDeleted.push({ kind: c.kind, at: c.t, why: c.why }); continue; }
      if (fate.fate === 'touched') { keptUser.push({ kind: c.kind, at: c.t, why: c.why, id: fate.id }); continue; }
      const pl = placement(c.kind, c.t, b.dur);
      const len = pl.len ?? Math.max(0.05, (b.dur || 0.5) - pl.trim);
      const name = `${c.kind} · ${c.why}`.slice(0, 80);
      let clip = { id: 'a' + Math.random().toString(36).slice(2, 8), name, src: b.src, kind: 'sfx', t: r3(pl.t), gain: r3(gainFor(preset.levels[c.kind], b.peak)), fin: 0, fout: c.kind === 'riser' ? 0 : 0.02,
        trim: r3(pl.trim), len: pl.len != null ? r3(pl.len) : null, loop: false, mute: false, dur: r3(b.dur || 0), auto: c.rule };
      // the same cue placed the same way as last time: the clip stays as it was (its id and lane too, so an open timeline
      // sees no change; a lane shared with a cue the user moved onto it is the user's doing, not a reason to move this one).
      // Its name follows the word or scene it belongs to now (the name is not in the fingerprint).
      const same = !!fate.old && cueFingerprint({ ...fate.old, lane: null }) === cueFingerprint({ ...clip, lane: null });
      if (same) clip = fate.old.name === name ? fate.old : { ...fate.old, name };
      plan.push({ c, b, clip, len, same, old: fate.old || null });
    }
    const clips = layLanes(state.keep, plan);
    for (const { c, b, clip, same, old } of plan) {
      // a sound too quiet for the level even at the clip's ×4 gain: say where it really peaks
      const reach = Number.isFinite(b.peak) ? b.peak + 20 * Math.log10(clip.gain) : null;
      made.push({ id: clip.id, cue: c });
      placed.push({ ...clip, at: c.t, levelDb: preset.levels[c.kind], ...(reach != null && reach < preset.levels[c.kind] - 0.5 ? { reachDb: +reach.toFixed(1) } : {}), sound: b.title, ...(same && clip === old ? { unchanged: true } : {}) });
    }
    // the record is written from the clips as stored (tweaks.json cleans them), so the next run compares like with like
    const stored = new Map(writeClips(p, clips).map(c => [c.id, c]));
    writeRecord(recF, autoRecord(state, made.filter(m => stored.has(m.id)).map(m => ({ clip: stored.get(m.id), cue: m.cue })), now().toISOString()));
    for (const k of Object.keys(brought)) creditFilm(p, brought[k].src, brought[k].record, brought[k].title);
    let mix = null;
    if (isMastered(p.path)) { step('rebuilding the mix'); mix = await mixFilm(p, a.preset ? { preset: a.preset } : {}, step); }
    return { placed, cues, preset: preset.label, presetFrom: from, levels: preset.levels, missing, notes, sceneSource, kept: state.userKept, keptUser, skippedDeleted, reset: !!a.reset, mix };
  }

  async function doBeats(p, a, step, signal) {
    let file, rel = null, offset = 0, inFilm = null;
    if (a.file) { const got = await resolveSound(a.file, p); file = got.file; }
    else if (p) {
      const m = clipsOf(p).find(c => c.kind === 'music' && !c.mute);
      if (!m) throw err('No music in the film: give file (a music file or a sound id), or place a music bed first');
      file = path.join(p.path, m.src);
    } else throw err('beats needs file (a music file or a sound id)');
    // the film's own beats (beats.json, the ruler's ticks, "Snap cuts to beats") come only from music placed in it; any
    // other file is a preview whose beats are listed and never saved
    if (p) { rel = path.relative(p.path, file).split(path.sep).join('/'); inFilm = clipsOf(p).find(c => c.kind === 'music' && !c.mute && norm(path.resolve(p.path, c.src)) === norm(file)) || null; if (inFilm) offset = (+inFilm.t || 0) - (+inFilm.trim || 0); }
    const fd = p ? durationOf(p) : 0;
    step('decoding the music');
    // only the part that can play inside the film is decoded (a long file costs no more memory than the film needs)
    const x = await decode(file, { ffmpeg: ffmpeg(), signal, ...(fd ? { maxSec: Math.min(900, Math.max(30, Math.ceil(fd - offset + 5))) } : {}) });
    step('finding the beats');
    const r = detectBeats(x);
    const out = { version: 1, file: rel && !rel.startsWith('..') ? rel : path.basename(file), bpm: r.bpm, confidence: r.confidence, duration: r.duration, offset: r3(offset), beats: r.beats, at: now().toISOString(), ...(r.why ? { why: r.why } : {}) };
    // the beats in film seconds, inside the film (a preview file: from 0, cut at the film's length when there is a film)
    const fb = (r.beats || []).map(t => r3(t + offset)).filter(t => t >= 0 && (!fd || t <= fd + 0.01));
    const unknown = p && !fd ? { filmDurationUnknown: true } : {};
    if (!inFilm) return { ...out, filmBeats: fb, filmDuration: fd || null, ...unknown, saved: null, preview: true };
    out.filmDuration = fd || null;
    Object.assign(out, unknown);
    if (p) { const f = path.join(p.path, 'sound', 'beats.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(out, null, 1)); broadcast('sound-beats', { project: p.id }); out.saved = path.relative(p.path, f).split(path.sep).join('/'); }
    return { ...out, filmBeats: fb };
  }

  async function mixFilm(p, a = {}, step = () => { }, signal = null) {
    const metaF = path.join(filmMetaDir(p.path), 'project.json'), meta = readJ(metaF, {}) || {};
    if (a.off) {
      const st = readStamp(p.path); if (!st) return { off: true, note: 'the film was not mastered' };
      if (meta.live?.audio === MIX_REL) { const live = { ...(meta.live || {}) }; if (st.prevLiveAudio) live.audio = st.prevLiveAudio; else delete live.audio; writeMeta(metaF, { ...meta, live }); }
      // the sound editor's record of the film's own mix as it was before mastering, put back as it was: our record
      // (written for sound/mix.wav) would make the editor take its edited mix for a new untouched original
      const recF = path.join(filmMetaDir(p.path), 'sound.json');
      try { if ('prevSoundRec' in st) { if (st.prevSoundRec) fs.writeFileSync(recF, JSON.stringify(st.prevSoundRec, null, 2)); else fs.rmSync(recF, { force: true }); } else if (readJ(recF, null)?.master) fs.rmSync(recF, { force: true }); } catch { }
      fs.rmSync(stampFile(p.path), { force: true });
      return { off: true, note: 'the film plays its own sound again' + (st.prevLiveAudio ? ` (${st.prevLiveAudio})` : '') };
    }
    // a preset asked for once stays the film's (the timeline and the render queue rebuild without asking)
    const kept = readStamp(p.path)?.presetAsked || null;
    const got = presetFor(p, a.preset || kept), preset = got.preset, from = !a.preset && kept ? 'asked for in an earlier mix' : got.from;
    // the first time: what the film played before becomes the base of the mix (never our own output; the sound
    // editor's untouched copy when it had already mixed clips into that file, so no clip is mixed twice)
    let enabledNow = false;
    if (!isMastered(p.path)) {
      const prev = meta.live?.audio && meta.live.audio !== MIX_REL ? meta.live.audio : null;
      const soundRec = readJ(path.join(filmMetaDir(p.path), 'sound.json'), null);
      const cur = isHf(p) ? null : audioOf(p, meta);
      let base = cur && norm(cur) !== norm(path.join(p.path, MIX_REL)) && /\.(wav|mp3|m4a|flac|ogg|aac)$/i.test(cur) && !/\.vhorig\.wav$/i.test(cur) ? cur : null;
      if (base) {
        const orig = base.replace(/\.wav$/i, '.vhorig.wav'), rec = readJ(path.join(filmMetaDir(p.path), 'sound.json'), null);
        try { if (fs.existsSync(orig) && rec?.written && Math.abs(fs.statSync(base).mtimeMs - rec.written) <= 1500) base = orig; } catch { }
      }
      enableStamp(p.path, { base, prevLiveAudio: prev, preset: preset.id, prevSoundRec: soundRec && !soundRec.master ? soundRec : null });
      enabledNow = true;
    }
    let st = readStamp(p.path);
    if (a.preset && st.presetAsked !== preset.id) { st = { ...st, presetAsked: preset.id }; fs.writeFileSync(stampFile(p.path), JSON.stringify(st, null, 2)); }
    const inputs = await gatherInputs({ filmDir: p.path, isHf: isHf(p), page: meta.live?.page || 'index.html', voice: voiceOf(p), clips: clipsOf(p), base: st.base ? path.join(p.path, st.base) : null, music: musicOn(p), duration: durationOf(p) || null });
    let r;
    try { r = await buildMaster({ filmDir: p.path, inputs, preset, ffmpeg: ffmpeg(), ffprobe: ffprobe(), run, decode, force: !!a.force, step, signal, now, extraKey: { music: musicOn(p) } }); }
    catch (e) {
      // a first mix that could not be made leaves the film as it was (not mastered, its own sound playing)
      if (enabledNow) fs.rmSync(stampFile(p.path), { force: true });
      else if (e.code === 400) e.message += '. The film keeps its last mix; tl_sound({action:"mix", project, off:true}) makes it play its own sound again';
      throw e;
    }
    if (meta.live?.audio !== MIX_REL) writeMeta(metaF, { ...meta, live: { ...(meta.live || {}), audio: MIX_REL } });
    // the sound editor's stamp: this file is TakeLoop's mix with the clips in it (jobs.js editedMix, sound.js)
    const clipsN = clipsOf(p).length;
    try { fs.writeFileSync(path.join(filmMetaDir(p.path), 'sound.json'), JSON.stringify({ written: fs.statSync(r.file).mtimeMs, entries: 0, clips: clipsN, master: true, at: now().toISOString() }, null, 2)); } catch { }
    if (!r.fresh) broadcast('live-audio', { project: p.id });
    return { ...r, file: path.relative(p.path, r.file).split(path.sep).join('/'), presetLabel: preset.label, presetFrom: from, music: musicOn(p), brand: brandOf(p).name };
  }
  function writeMeta(f, m) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(m, null, 2)); fs.renameSync(t, f); }
  const doMix = (p, a, step, signal) => { if (!p) throw err('mix needs a film (project)'); return mixFilm(p, a, step, signal); };

  // ---------- jobs: one lane for the whole hub
  const ACTIONS = { fetch: doFetch, place: doPlace, autosfx: doAutosfx, beats: doBeats, mix: doMix };
  const jobs = new Map(); let chain = Promise.resolve();
  function start(action, p, args = {}) {
    if (!ACTIONS[action]) throw err('Unknown sound action ' + action);
    const sig = JSON.stringify([action, p?.id || null, args]);
    for (const j of jobs.values()) {
      if (j.sig === sig && ['queued', 'running'].includes(j.state) && !j.cancelled) return view(j);
      if (j.sig === sig && ['done', 'failed'].includes(j.state) && !j.delivered) { j.delivered = true; return view(j); }
    }
    const job = { id: Math.random().toString(36).slice(2, 10), sig, action, project: p?.id || null, args, state: 'queued', steps: [], startedAt: now().toISOString(), cancelled: false, ac: new AbortController() };
    jobs.set(job.id, job);
    if (jobs.size > 50) for (const [k, j] of jobs) { if (jobs.size <= 50) break; if (!['queued', 'running'].includes(j.state)) jobs.delete(k); }
    const step = name => { if (job.cancelled) throw err('Cancelled', 499); job.step = name; job.steps.push({ name, at: now().toISOString() }); };
    chain = chain.then(async () => {
      if (job.cancelled) { job.state = 'cancelled'; return; }
      job.state = 'running';
      try { job.result = await ACTIONS[action](p, args, step, job.ac.signal); job.state = job.cancelled ? 'cancelled' : 'done'; }
      catch (e) { job.state = job.cancelled ? 'cancelled' : 'failed'; job.error = String(e.message || e); job.code = e.code || 500; }
      finally { job.endedAt = now().toISOString(); }
    });
    return view(job);
  }
  const view = j => j && { id: j.id, action: j.action, project: j.project, state: j.state, step: j.step || null, steps: j.steps, startedAt: j.startedAt, endedAt: j.endedAt || null, result: j.result ?? null, error: j.error || null, code: j.code || null };
  async function wait(id, sec = 0) {
    const end = Date.now() + Math.min(100, Math.max(0, sec)) * 1000;
    let j = jobs.get(id); if (!j) throw err('No such sound job', 404);
    while (['queued', 'running'].includes(j.state) && Date.now() < end) await new Promise(r => setTimeout(r, 250));
    if (!['queued', 'running'].includes(j.state)) j.delivered = true;
    return view(j);
  }
  function cancel(id) { const j = jobs.get(id); if (!j || !['queued', 'running'].includes(j.state)) return { cancelled: false }; j.cancelled = true; try { j.ac.abort(); } catch { } if (j.state === 'queued') j.state = 'cancelled'; return { cancelled: true }; }
  // the render queue / sound editor: a mastered film's mix brought up to date (no-op when fresh); never throws
  function ensureFresh(p) {
    if (!p?.path || !isMastered(p.path)) return Promise.resolve(null);
    const job = chain.then(() => mixFilm(p, {}).catch(e => ({ ok: false, error: e.message })));
    chain = job.catch(() => { });
    return job;
  }

  function routes(route, readBody) {
    const film = id => { const p = project(id); if (!p) throw err('Project not found', 404); if (p.group || !p.path) throw err('Sound needs a film folder'); return p; };
    route('GET', '/api/sound/sources', async (req, url) => ({ sources: await sources.list(url.searchParams.get('refresh') === '1'), presets: Object.values(PRESETS), settings: config().sound, soundsDir: soundsDir() }));
    route('GET', '/api/sound/search', async (req, url) => {
      const q = url.searchParams;
      return sources.search({ query: q.get('q') || '', license: q.get('license') || 'cc0', kind: ['sfx', 'music'].includes(q.get('kind')) ? q.get('kind') : null, sources: q.get('sources') ? q.get('sources').split(',') : null });
    });
    route('POST', '/api/sound/job', async req => { const b = await readBody(req) || {}; return start(String(b.action || ''), b.project ? film(b.project) : null, b.args && typeof b.args === 'object' ? b.args : {}); });
    route('GET', '/api/sound/job/:id', (req, url, { id }) => wait(id, +(url.searchParams.get('wait') || 0)));
    route('POST', '/api/sound/job/:id/cancel', (req, url, { id }) => cancel(id));
    route('GET', '/api/sound/licences', () => sources.readLicences());
    route('GET', '/api/sound/play', async (req, url, _, res) => {
      let f = null;
      try { const id = url.searchParams.get('id') || ''; if (/^(local|library):/.test(id)) f = (await sources.fetchItem(id)).file; } catch { }
      if (!f || !AUDIO_RE.test(f) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream', 'Content-Length': fs.statSync(f).size, 'Cache-Control': 'no-store' });
      fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
    });
    route('GET', '/api/project/:id/sound/beats', (req, url, { id }) => { const p = film(id), fd = durationOf(p); return { ...readJ(path.join(p.path, 'sound', 'beats.json'), { beats: [] }), filmDuration: fd || null, ...(fd ? {} : { filmDurationUnknown: true }) }; });
    route('GET', '/api/project/:id/sound/master', (req, url, { id }) => { const p = film(id); const { preset, from } = presetFor(p); return { mastered: isMastered(p.path), stamp: readStamp(p.path), preset, presetFrom: from, music: musicOn(p) }; });
    route('POST', '/api/project/:id/sound/snap', async (req, url, { id }) => {
      const p = film(id), b = readJ(path.join(p.path, 'sound', 'beats.json'), null);
      if (!b?.beats?.length) throw err('No beats yet: tl_sound({action:"beats"}) finds them in the music first', 404);
      const fb = b.beats.map(t => r3(t + (+b.offset || 0))).filter(t => t >= 0 && (!durationOf(p) || t <= durationOf(p) + 0.01));   // only beats inside the film
      const text = snapText(b, fb);
      if (!addNote) throw err('Notes are not available', 500);
      const n = await addNote(p, text);
      return { ok: true, note: n?.id ?? null, text };
    });
  }
  return { sources, routes, start, wait, cancel, ensureFresh, mixFilm, presetFor, scenesFor, ACTIONS };
}

// the "Snap cuts to beats" note: the tempo and the beat times in film seconds, for the agent to move the cuts onto
export function snapText(b, filmBeats) {
  const list = filmBeats.slice(0, 64).map(t => t.toFixed(2)).join(', ');
  return `Snap cuts to beats: the music (${b.file}) runs at ${b.bpm || '?'} BPM. Move each scene cut to the nearest beat (film seconds): ${list}${filmBeats.length > 64 ? ` … (${filmBeats.length} beats in all, <film>/sound/beats.json)` : ''}.`;
}
