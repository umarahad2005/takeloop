// tl_live and tl_register_version on a folder TakeLoop does not watch yet: instead of failing, the hub adopts the film
// folder as a 'project' root (POST /api/adopt, server/autoopen.js, with its guard: never a drive, the home folder or a
// system folder) and the reply says so. Only an absolute path that exists is adopted, never a project name or id.
import fs from 'node:fs';
import path from 'node:path';
import { pagePart } from './page-hash.js';

// { p, adopted }: the project, and a sentence for the reply when its folder was added just now (null otherwise)
export async function resolveOrAdopt(projectArg, file, resolve, call, cwd = process.cwd()) {
  const absFile = typeof file === 'string' && file ? (path.isAbsolute(file) ? file : path.resolve(projectArg && path.isAbsolute(projectArg) ? projectArg : cwd, file)) : null;
  // an absolute video without a project names its own film (not whatever folder the chat runs in)
  const q = projectArg || (absFile && path.isAbsolute(file) && fs.existsSync(absFile) ? absFile : undefined);
  try { return { p: await resolve(q), adopted: null }; }
  catch (e) {
    if (e?.status !== 404) throw e;
    const folder = projectArg && path.isAbsolute(projectArg) && fs.existsSync(projectArg) ? projectArg : null;
    const body = folder ? { path: folder, cwd } : absFile && fs.existsSync(absFile) ? { file: absFile, cwd } : !projectArg && fs.existsSync(cwd) ? { path: cwd, cwd } : null;
    if (!body) throw e;
    const r = await call('POST', '/api/adopt', body);
    const p = await resolve(r.path);
    return { p, adopted: r.added ? `TakeLoop was not watching ${r.dir}; it watches it now as a project folder (Settings → Folders lists it).` : null };
  }
}

// the video Review should open: the film's latest final, else its newest video of any kind (a silent ffmpeg edit has no final)
export function latestOf(p) {
  if (p?.latest) return p.latest;
  const vids = (p?.outputs || []).filter(o => o?.rel && /\.(mp4|mov|webm|mkv)$/i.test(o.rel) && !['chunk', 'part'].includes(o.role));
  return vids.sort((a, b) => (b.mtime || 0) - (a.mtime || 0))[0]?.rel || null;
}
// a film without live code (a rendered or edited video): open its newest video in Review instead
export async function showLatest(p, open, call) {
  let how = 'none'; const latest = latestOf(p);
  if (open !== false) how = (await call('POST', '/api/show', { hash: `#/review/${p.id}/${pagePart(latest)}` }).catch(() => ({}))).how || 'none';
  return [
    `"${p.title || p.name}" has no live code; its newest video is ${latest}.`,
    how === 'window' ? 'The open TakeLoop window switched to it.' : how === 'opened' ? 'A TakeLoop window opened on it.' : open === false ? '' : 'Open TakeLoop to watch it.',
    'Tell the user in one sentence (in their language): watch it in TakeLoop, leave notes on the frames and press "Send to agent". Then call tl_wait instead of ending your turn.',
  ].filter(Boolean).join('\n');
}
