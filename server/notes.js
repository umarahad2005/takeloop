// Review notes: a moment (or range) in a video, a drawing on the frame, a text, and a status
// that goes  open → claude → fixed → approved  (or "reopened" back to Claude when a fix did not work).
// Stored with the project: <project>\.takeloop\notes.json + notes\nNN_*.{jpg,png}
// Older notes.json files with Turkish statuses/kinds are read through legacy.js and saved back in English.
import fs from 'node:fs';
import path from 'node:path';
import { project, setNoteCounts } from './scan.js';
import { spokenAt } from './transcript.js';
import { readNotes, NOTE_STATUSES, NOTE_KINDS, noteStatus, noteKind, byWho, isOpenNote } from './legacy.js';
import { DATA_DIR, readJson, writeJson, now, run, TOOLS, isInside } from './util.js';
import { filmMetaDir } from './compat.js';
import * as hfshot from './hfshot.js';
import { storedFormat } from './formats.js';

export const STATUSES = NOTE_STATUSES;
export const KINDS = NOTE_KINDS;

export const vhDir = p => p.group ? path.join(DATA_DIR, 'projects', p.id) : filmMetaDir(p.path);   // .takeloop, or the legacy folder of a film made before the rename (compat.js)
const notesFile = p => path.join(vhDir(p), 'notes.json');
// a picture path read from notes.json is only deleted or served when it is inside the project's notes folder: a downloaded
// project could carry a notes.json whose pictures point at any file on the PC ("Remove all old notes" would delete them)
const notesDir = p => path.join(vhDir(p), 'notes');
const inNotes = (dir, f) => typeof f === 'string' && path.isAbsolute(f) && isInside(path.dirname(path.resolve(f)), dir);
const unlinkImg = (dir, f) => { if (inNotes(dir, f)) try { fs.unlinkSync(f); } catch { } };
export const list = p => readNotes(notesFile(p)).map(n => {
  if (n.images) for (const [k, f] of Object.entries(n.images)) if (!f || !fs.existsSync(f)) delete n.images[k];   // removed from Disk page
  return n;
});
// an entry written before v0.1 could name itself as its parent (an existing file registered as a version): read as none
export const versions = p => { const v = readJson(path.join(vhDir(p), 'versions.json'), []);
  return Array.isArray(v) ? v.map(e => (e && e.parent && relKey(e.parent) === relKey(e.file) ? { ...e, parent: null } : e)) : []; };
// a path whatever the slashes or case (ui/review/compare.js relKey)
const relKey = r => String(r || '').replaceAll('\\', '/').toLowerCase();
const save = (p, notes) => writeJson(notesFile(p), notes);

// Pictures are cut after the answer, one job at a time for the whole hub (ffmpeg is heavy);
// the note is saved at once with pending: true and an SSE 'note' event brings its pictures when ready.
const subs = new Set();
export const onNote = fn => { subs.add(fn); return () => subs.delete(fn); };
const emit = (p, note, extra) => { for (const fn of subs) try { fn({ project: p.id, note, ...extra }); } catch { } };
export const noteChanged = (p, note, extra) => emit(p, note, extra);   // a change made outside the note routes (channel.js)
// a note the user approved (closed): the style memory (server/style-memory.js) keeps its text and the agent's reply.
// Called after the save, for every way a note is approved (one note, or many at once); a failing listener never fails it.
const closedSubs = new Set();
export const onClosed = fn => { closedSubs.add(fn); return () => closedSubs.delete(fn); };
function closed(p, list) { for (const fn of closedSubs) try { fn(p, list.map(n => ({ ...n }))); } catch (e) { console.error('[notes] closed:', e?.message || e); } }
let chain = Promise.resolve();
let queued = 0;
export function later(fn) { queued++; const job = chain.then(fn).finally(() => { queued--; }); chain = job.catch(e => console.error('[notes] pictures:', e?.message || e)); return job; }
export const busyPictures = () => queued > 0;
export const settled = () => chain;   // tests: wait until every picture is cut
const counts = p => setNoteCounts(p.id, readNotes(notesFile(p)));
// change one stored note in place (re-read: the user may have edited or deleted it meanwhile)
function patch(p, id, fn) {
  const notes = readNotes(notesFile(p)), n = notes.find(x => x.id === id); if (!n) return null;
  if (fn(n) === false) return null; save(p, notes); return n;
}

function saveDataUrl(dataUrl, file) {
  const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(dataUrl || ''); if (!m) return null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
  return file;
}

export function chunkOf(p, t) {
  const cs = p.render?.chunkSec; return cs ? Math.floor(t / cs) : null;
}
function noteChunks(p, t, t2, at) {
  let a = t2 == null ? t - 0.5 : t, b = (t2 ?? t) + 0.5;
  if (at != null) { a = Math.min(a, at); b = Math.max(b, at + 0.5); }
  const lo = chunkOf(p, Math.max(0, a)), hi = chunkOf(p, b);
  return lo == null ? null : Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
}
const frameOf = (t, fps) => Math.floor(t * fps + 1e-6);
// A HyperFrames film reviewed live: its pictures cannot come from the browser (a DOM page has no canvas to copy), so the
// hub shoots them itself with a headless browser (hfshot.js), in the same one-at-a-time picture queue.
export const hfLive = (p, file) => p?.filmType === 'hyperframes' && (!file || file === '~live');
// a note's format (G1, server/formats.js): its pictures are shot in that format (null = the default one)
async function hfShots(p, list, format = null) {
  try { return await hfshot.shoot(p, list, { format }); }
  catch (e) { console.error('[notes] HyperFrames pictures:', e?.message || e); return list.map(() => null); }
}
// the start/end pictures of a HyperFrames range note (same rule as rangeImages: start only when it is not the note's frame)
async function hfRangeImages(p, n, fps, dir, tag) {
  n.images = n.images || {};
  for (const k of ['start', 'end']) { if (n.images[k]) unlinkImg(dir, n.images[k]); delete n.images[k]; }
  if (n.t2 == null) return;
  const want = [['end', n.t2]]; if (n.frame != null && frameOf(n.t, fps) !== n.frame) want.push(['start', n.t]);
  const got = await hfShots(p, want.map(([k, t]) => ({ t, file: path.join(dir, `${tag}_${k}_frame.jpg`) })), n.format || null);
  want.forEach(([k], i) => { if (got[i]) n.images[k] = path.join(dir, `${tag}_${k}_frame.jpg`); });
}
// a range note also gets its first and last frame as pictures, so Claude sees where it starts and ends
async function rangeImages(n, out, fps, dir, tag) {
  n.images = n.images || {};
  for (const k of ['start', 'end']) { if (n.images[k]) unlinkImg(dir, n.images[k]); delete n.images[k]; }
  if (n.t2 == null || !out) return;
  const e = await frameImages(out, n.t2, fps, null, null, dir, tag + '_end'); if (e?.frame) n.images.end = e.frame;
  if (n.frame != null && frameOf(n.t, fps) !== n.frame) { const s = await frameImages(out, n.t, fps, null, null, dir, tag + '_start'); if (s?.frame) n.images.start = s.frame; }
}
function liveRangeImages(n, images, dir, tag) {
  n.images = n.images || {};
  for (const k of ['start', 'end']) { if (n.images[k]) unlinkImg(dir, n.images[k]); delete n.images[k]; }
  if (n.t2 == null) return;
  const e = images?.end && saveDataUrl(images.end, path.join(dir, tag + '_end_frame.jpg')); if (e) n.images.end = e;
  const s = images?.start && saveDataUrl(images.start, path.join(dir, tag + '_start_frame.jpg')); if (s) n.images.start = s;
}
// after the range of a note was edited: frames, chunks and the start/end pictures again
// same picture files: same queue. It works on the note as stored when its turn comes and only writes the range
// fields back (a copy taken before the wait used to undo the add job's pictures and Claude's status changes)
export function refreshRange(p, n, images) { return later(async () => { const cur = readNotes(notesFile(p)).find(x => x.id === n.id); return cur ? refreshRangeNow(p, { ...cur, images: { ...(cur.images || {}) } }, images) : n; }); }
async function refreshRangeNow(p, n, images) {
  const out = p.outputs.find(o => o.rel === n.file) || null, fps = n.fps || out?.fps || p.render?.fps || 30;
  n.frames = n.t2 != null ? [frameOf(n.t, fps), frameOf(n.t2, fps)] : null;
  n.chunks = noteChunks(p, n.t, n.t2, n.at);
  n.say = spokenAt(p, n.at ?? n.t, n.t2) || null;
  const dir = path.join(vhDir(p), 'notes'), tag = 'n' + String(n.id).padStart(3, '0');
  if (out) await rangeImages(n, out, fps, dir, tag); else if (hfLive(p, n.file)) await hfRangeImages(p, n, fps, dir, tag); else liveRangeImages(n, images, dir, tag);
  return patch(p, n.id, x => {
    x.frames = n.frames; x.chunks = n.chunks; x.say = n.say;
    const im = { ...(x.images || {}) }; delete im.start; delete im.end; if (n.images.start) im.start = n.images.start; if (n.images.end) im.end = n.images.end;
    x.images = im; x.imgV = Date.now();
  }) || n;
}

// The exact frame comes from ffmpeg (frame number -> time), not from the browser, whose
// canvas copy of a <video> can come back black. The browser only sends the drawing as a
// transparent PNG at 1280 px wide; ffmpeg lays it over the frame and cuts the close-up.
async function frameImages(out, t, fps, strokesPng, region, dir, tag) {
  const frameNo = Math.floor(t * fps + 1e-6), ss = (frameNo / fps).toFixed(6);
  const frame = path.join(dir, tag + '_frame.jpg');
  fs.mkdirSync(dir, { recursive: true });
  await run(TOOLS.ffmpeg, ['-v', 'error', '-y', '-ss', ss, '-i', out.path, '-frames:v', '1', '-vf', 'scale=1280:-2', '-q:v', '3', frame]);
  if (!fs.existsSync(frame)) return null;
  return { frameNo, ...(await annotate(frame, strokesPng, region, dir, tag)) };
}
// the drawing over a frame image + the close-up of the drawn region
async function annotate(frame, strokesPng, region, dir, tag) {
  const ann = path.join(dir, tag + '_ann.jpg'), crop = path.join(dir, tag + '_crop.jpg');   // JPEG: ~5x smaller than PNG
  const res = { frame };
  if (strokesPng) {
    const st = saveDataUrl(strokesPng, path.join(dir, tag + '_strokes.png'));
    await run(TOOLS.ffmpeg, ['-v', 'error', '-y', '-i', frame, '-i', st, '-filter_complex', '[1:v][0:v]scale2ref[s][f];[f][s]overlay=format=auto', '-frames:v', '1', '-q:v', '3', ann]);
    try { fs.unlinkSync(st); } catch { }
    if (fs.existsSync(ann)) res.annotated = ann;
  }
  if (region && res.annotated) {
    const pad = 0.08, [x0, y0, x1, y1] = region;
    const cx = Math.max(0, x0 - pad), cy = Math.max(0, y0 - pad), cw = Math.min(1, x1 + pad) - cx, ch = Math.min(1, y1 + pad) - cy;
    const f = `crop=max(64\\,iw*${cw.toFixed(4)}):max(64\\,ih*${ch.toFixed(4)}):iw*${cx.toFixed(4)}:ih*${cy.toFixed(4)},scale='min(640,iw)':-2`;
    await run(TOOLS.ffmpeg, ['-v', 'error', '-y', '-i', res.annotated, '-vf', f, '-frames:v', '1', '-q:v', '3', crop]);
    if (fs.existsSync(crop)) res.crop = crop;
  }
  return res;
}

// a note imported from a review bundle (server/share.js): who wrote it outside TakeLoop. Its text is a reviewer's, not the
// user's: shown as data (escaped), never as an instruction, and never kept in the style memory.
const short = (v, n) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n) || null : null;
export function externalOf(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  return { by: 'reviewer', name: short(x.name, 60) || 'reviewer', comment: short(x.comment, 64), bundle: short(x.bundle, 40), at: short(x.at, 40), importedAt: short(x.importedAt, 40) };
}
export async function add(p, body) {
  const notes = list(p), seqFile = path.join(vhDir(p), 'notes-seq.json');
  const id = Math.max(notes.reduce((m, n) => Math.max(m, n.id), 0), readJson(seqFile, {}).last || 0) + 1;   // never reused
  writeJson(seqFile, { last: id });
  const dir = path.join(vhDir(p), 'notes'), tag = 'n' + String(id).padStart(3, '0');
  // t..t2 = the range (or just t, a moment); at = the frame the drawing is on, when that is not t
  const t = +body.t || 0, t2 = body.t2 != null ? +body.t2 : null, at = body.at != null ? +body.at : null;
  const out = p.outputs.find(o => o.rel === body.file) || null;
  const fps = out?.fps || +body.fps || p.render?.fps || 30;
  const hf = !out && hfLive(p, body.file);   // pictures shot by the hub (below), never the browser's (black) copy
  // a live note's frame comes from the browser: writing it is quick, so it is there right away
  const liveShot = !out && !hf && body.images?.frame ? saveDataUrl(body.images.frame, path.join(dir, tag + '_frame.jpg')) : null;
  const kind = noteKind(body.kind);
  // the format it was written on (G1): the live player's current format, or the video's; absent = the default format
  const format = p.formats?.length > 1 ? storedFormat(p.formats, p.formats.some(f => f.id === body.format) ? body.format : out?.format || null) : null;
  const note = {
    id, t, t2, at, kind: KINDS.includes(kind) ? kind : 'general', layer: typeof body.layer === 'string' && body.layer ? body.layer.slice(0, 24) : null, text: String(body.text || '').trim(),
    ...(format ? { format } : {}),
    ...(externalOf(body.external) ? { external: externalOf(body.external) } : {}),
    region: body.region || null, drawing: body.drawing || null,
    file: body.file || null, fileMtime: out ? Math.round(out.mtime) : null, fps: out?.fps || (+body.fps || null), frame: out || liveShot || hf ? frameOf(at ?? t, fps) : null,
    frames: t2 != null ? [frameOf(t, fps), frameOf(t2, fps)] : null,
    chunks: noteChunks(p, t, t2, at),
    say: spokenAt(p, at ?? t, t2) || null,   // the sentence being narrated at the note
    images: {},
    status: 'open', reply: null, fixedIn: null, history: [{ at: now(), status: 'open', by: 'user' }], createdAt: now(),
  };
  if (liveShot) note.images.frame = liveShot;
  else if (!out && !hf) {   // the video is gone from disk: keep whatever the browser captured
    const fr = saveDataUrl(body.images?.frame, path.join(dir, tag + '_frame.jpg')), an = saveDataUrl(body.images?.annotated, path.join(dir, tag + '_ann.png'));
    if (fr) note.images.frame = fr; if (an) note.images.annotated = an;
  }
  if (t2 != null && !out && !hf) liveRangeImages(note, body.images, dir, tag);
  const work = out || hf || (liveShot && body.images?.strokes);
  if (work) note.pending = true;
  notes.push(note); save(p, notes);
  if (work) later(async () => {
    const imgs = {};
    if (out) {
      const fx = await frameImages(out, at ?? t, fps, body.images?.strokes, body.region, dir, tag);
      if (fx) Object.assign(imgs, { frame: fx.frame, annotated: fx.annotated, crop: fx.crop });
      if (t2 != null) { const tmp = { t, t2, frame: note.frame, images: {} }; await rangeImages(tmp, out, fps, dir, tag); Object.assign(imgs, tmp.images); }
    } else if (hf) {
      Object.assign(imgs, await hfNoteImages(p, { t, t2, at, frame: note.frame, format }, fps, body.images?.strokes, body.region, dir, tag));
    } else {
      const lx = await annotate(liveShot, body.images.strokes, body.region, dir, tag);
      Object.assign(imgs, { annotated: lx.annotated, crop: lx.crop });
    }
    const done = patch(p, id, n => { if (n.createdAt !== note.createdAt) return false; const im = { ...n.images }; for (const [k, v] of Object.entries(imgs)) if (v) im[k] = v; n.images = im; delete n.pending; n.imgV = Date.now(); });
    if (!done) { for (const v of Object.values(imgs)) if (v) try { fs.unlinkSync(v); } catch { } }   // deleted (or replaced) while its pictures were cut
    else emit(p, done);
  });
  return note;
}

// the frame (+ drawing and close-up) and, for a range, the first and last frame of a HyperFrames note
async function hfNoteImages(p, n, fps, strokes, region, dir, tag) {
  const imgs = {}, file = path.join(dir, tag + '_frame.jpg');
  const [shot] = await hfShots(p, [{ t: n.at ?? n.t, file }], n.format || null);
  if (shot) { imgs.frame = file; const ax = await annotate(file, strokes, region, dir, tag); Object.assign(imgs, { annotated: ax.annotated, crop: ax.crop }); }
  if (n.t2 != null) { const tmp = { t: n.t, t2: n.t2, frame: n.frame, format: n.format || null, images: {} }; await hfRangeImages(p, tmp, fps, dir, tag); Object.assign(imgs, tmp.images); }
  return imgs;
}

export function resumePending(projects) {
  for (const p of projects) {
    let ns = []; try { ns = readNotes(notesFile(p)); } catch { }
    for (const n of ns.filter(x => x.pending)) later(async () => {
      const out = p.outputs?.find(o => o.rel === n.file), fps = n.fps || out?.fps || 30, dir = path.join(vhDir(p), 'notes'), tag = 'n' + String(n.id).padStart(3, '0');
      const imgs = {};
      if (out && fs.existsSync(out.path)) {
        const fx = await frameImages(out, n.at ?? n.t, fps, null, null, dir, tag); if (fx?.frame) imgs.frame = fx.frame;
        if (n.t2 != null) { const tmp = { t: n.t, t2: n.t2, frame: n.frame, images: {} }; await rangeImages(tmp, out, fps, dir, tag); Object.assign(imgs, tmp.images); }
      } else if (!out && hfLive(p, n.file)) Object.assign(imgs, await hfNoteImages(p, n, fps, null, null, dir, tag));
      const done = patch(p, n.id, x => { if (x.createdAt !== n.createdAt) return false; x.images = { ...(x.images || {}), ...imgs }; delete x.pending; x.imgV = Date.now(); });
      if (done) emit(p, done);
    });
  }
}

export function update(p, id, patch, by = 'user') {
  const notes = list(p), n = notes.find(x => x.id === +id);
  if (!n) throw Object.assign(new Error('Note not found'), { code: 404 });
  if (patch.kind !== undefined) patch = { ...patch, kind: noteKind(patch.kind) };
  for (const k of ['text', 'kind', 'layer', 'reply', 'fixedIn', 't', 't2', 'at']) if (patch[k] !== undefined) n[k] = patch[k];
  const st = patch.status ? noteStatus(patch.status) : null;   // legacy (Turkish) words are accepted too
  // only the user closes a note: an agent's "approved" (a legacy alias tl_note_update still accepts) never reaches the
  // style memory, which learns from the user's own approvals
  const closing = st === 'approved' && n.status !== 'approved' && byWho(by) === 'user';
  if (st && STATUSES.includes(st) && st !== n.status) {
    n.status = st; n.history.push({ at: now(), status: n.status, by: byWho(by), note: patch.reply || patch.comment || undefined });
    if (st === 'open' || st === 'reopened') delete n.sentAt;   // back with the user: "Send to agent" counts it again
  }
  save(p, notes);
  if (closing) closed(p, [n]);
  return n;
}

// "Send to agent" (channel.js): these open notes went to the agent's inbox at `at`
export function markSent(p, ids, at = now()) {
  const notes = list(p), pick = new Set(ids.map(Number)); let changed = 0;
  for (const n of notes) if (pick.has(n.id)) { n.sentAt = at; changed++; }
  if (changed) save(p, notes);
  for (const n of notes) if (pick.has(n.id)) emit(p, n, { by: 'user' });
  return changed;
}

export function remove(p, id) {
  const notes = list(p), n = notes.find(x => x.id === +id); if (!n) return false;
  for (const f of Object.values(n.images || {})) unlinkImg(notesDir(p), f);
  save(p, notes.filter(x => x.id !== +id)); return true;
}

// notes written before the newest version. A film with no version yet (reviewed only in the live preview) has no
// "old" notes: listing every note there showed them all as "written before the latest version".
// A film with formats (G1): a note is old only next to a newer version of its own format.
export function oldNotes(p) {
  const versions = readJson(path.join(vhDir(p), 'versions.json'), []), fs0 = p.formats?.length > 1 ? p.formats : null;
  const lastOf = fmt => versions.filter(v => !fs0 || storedFormat(fs0, v.format) === storedFormat(fs0, fmt)).reduce((m, v) => Math.max(m, Date.parse(v.created || 0) || 0), 0);
  return list(p).filter(n => { const last = lastOf(n.format); return last && (Date.parse(n.createdAt || 0) || 0) < last; });
}
// many notes at once (after a new version): "approve" marks them approved; "remove" takes them off the list into
// .takeloop/notes-archive.json (text only) and deletes their pictures, like a single note's "Delete" (the pictures are
// cut from the video and can be made again)
export function bulk(p, action, ids) {
  const notes = list(p), pick = new Set((ids || oldNotes(p).map(n => n.id)).map(Number));
  const hit = notes.filter(n => pick.has(n.id));
  if (action === 'approve') {
    // approved notes keep their text, their frame pictures are deleted (frees the space)
    let freed = 0; const newly = [];   // only the notes this call approves reach the style memory (never one approved before)
    for (const n of hit) {
      if (n.status !== 'approved') { n.status = 'approved'; n.history.push({ at: now(), status: n.status, by: 'user', note: 'bulk approval' }); newly.push(n); }
      for (const f of Object.values(n.images || {})) if (inNotes(notesDir(p), f)) try { freed += fs.statSync(f).size; fs.unlinkSync(f); } catch { }
      n.images = {};
    }
    save(p, notes);
    closed(p, newly);
    return { ok: true, count: hit.length, freed };
  } else if (action === 'remove') {
    const af = path.join(vhDir(p), 'notes-archive.json'), arch = readJson(af, []);
    arch.push(...hit.map(n => ({ ...n, images: {}, archivedAt: now() })));
    writeJson(af, arch); save(p, notes.filter(n => !pick.has(n.id)));
    let freed = 0;
    for (const n of hit) for (const f of Object.values(n.images || {})) if (inNotes(notesDir(p), f)) try { freed += fs.statSync(f).size; fs.unlinkSync(f); } catch { }
    return { ok: true, count: hit.length, freed };
  } else throw Object.assign(new Error('action: approve | remove'), { code: 400 });
}

// the short message the user pastes into the chat ("Copy as message", the fallback of "Send to <agent>"); the text
// typed in the message box goes along (alone when there are no notes)
export function prompt(p, ids, message = '') {
  const open = list(p).filter(n => ids ? ids.includes(n.id) : isOpenNote(n));
  const msg = typeof message === 'string' ? message.trim().slice(0, 4000) : '';
  const said = msg ? `Message from the user: "${msg}"\n` : '';
  if (!open.length && msg) return `TakeLoop: a message on "${p.title || p.name}".\nProject folder: ${p.path}\n${said}`
    + `Act on it. DO NOT RENDER unless the message asks for a render. If this chat does not know the project yet, first read the STATE.md / CLAUDE.md / README files in its folder.`;
  return `TakeLoop: ${open.length} note${open.length === 1 ? '' : 's'} on "${p.title || p.name}" (${open.map(n => '#' + n.id).join(', ')}).\n`
    + `Project folder: ${p.path}\n` + said
    + `Get them with tl_notes({project: ${JSON.stringify(p.path)}}), fix the code (the open live preview reloads itself) and mark each note with tl_note_update. DO NOT RENDER: render only with tl_render when the user asks for a render. `
    + `If this chat does not know the project yet, first read the STATE.md / CLAUDE.md / README files in its folder.`;
}

export function routes(route, readBody) {
  const need = id => { const p = project(id); if (!p) throw Object.assign(new Error('Project not found'), { code: 404 }); return p; };
  const port = req => hfshot.setHubPort(req?.socket?.localPort);   // the headless shots open this same hub
  route('GET', '/api/project/:id/notes', (req, url, { id }) => list(need(id)));
  // a note change only moves the project's note counts: no rescan (that walks every file of a big project, once per note)
  route('POST', '/api/project/:id/notes', async (req, url, { id }) => { port(req); const p = need(id); const n = await add(p, await readBody(req)); counts(p); return n; });
  route('POST', '/api/project/:id/note/:nid', async (req, url, { id, nid }) => {
    port(req); const p = need(id); const b = await readBody(req); let n = update(p, nid, b, b.by || 'user');
    if (['t', 't2', 'at'].some(k => b[k] !== undefined)) n = await refreshRange(p, n, b.images);
    counts(p); emit(p, n, { by: byWho(b.by || 'user') }); return n;
  });
  route('POST', '/api/project/:id/note/:nid/delete', (req, url, { id, nid }) => { const p = need(id); const ok = remove(p, nid); counts(p); emit(p, null, { removed: +nid }); return { ok }; });
  route('GET', '/api/project/:id/notes/old', (req, url, { id }) => oldNotes(need(id)).map(n => n.id));
  route('POST', '/api/project/:id/notes/bulk', async (req, url, { id }) => { const p = need(id); const b = await readBody(req); const r = bulk(p, b.action, b.ids); counts(p); emit(p, null, { bulk: true }); return r; });
  route('POST', '/api/project/:id/prompt', async (req, url, { id }) => { const b = await readBody(req); return { text: prompt(need(id), b.ids, b.message) }; });
  // one frame of a HyperFrames film as a JPEG ("Save frame" in the live player: the page has no canvas to copy)
  route('GET', '/api/project/:id/liveframe', async (req, url, { id }, res) => {
    port(req); const p = need(id);
    if (p.filmType !== 'hyperframes') throw Object.assign(new Error('Only HyperFrames films are shot by the hub.'), { code: 400 });
    const t = +url.searchParams.get('t'); if (!Number.isFinite(t) || t < 0) throw Object.assign(new Error('t: seconds'), { code: 400 });
    // a film that cannot play (no HyperFrames runtime on this PC): the reason, as a condition the user can fix (409), not a
    // server error, and no browser is started
    const format = url.searchParams.get('format') || null;   // G1: the player's current format
    const info = await (await import('./live.js')).liveInfo(p, { format });
    if (!info?.ok) throw Object.assign(new Error(info?.reason || 'The film has no live preview.'), { code: 409 });
    const [buf] = await hfshot.shoot(p, [{ t }], { format: info.format || null });
    if (!buf) throw Object.assign(new Error('Could not shoot the frame.'), { code: 500 });
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'Content-Length': buf.length }); res.end(buf);
  });
  route('GET', '/api/project/:id/noteimg/:nid/:kind', (req, url, { id, nid, kind }, res) => {
    const p = need(id), n = readJson(notesFile(p), []).find(x => x.id === +nid), f = n?.images?.[kind];   // no existence check of every note's pictures
    if (!inNotes(notesDir(p), f) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    // the UI adds ?v=<imgV>: a recut picture gets a new URL, so the browser may keep it
    res.writeHead(200, { 'Content-Type': f.endsWith('.png') ? 'image/png' : 'image/jpeg', 'Cache-Control': url.searchParams.get('v') ? 'private, max-age=31536000, immutable' : 'no-cache' }); fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
  });
}
