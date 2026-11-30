// Version compare (PLAN C3): which two pictures, which one is older, what changed between them.
// Pure helpers (no DOM at import): review.js owns the two players and calls these for labels, the wipe and the
// "changed seconds only" plan. Versions come from the film's .takeloop/versions.json (p.versionsLog).

export const LIVE = '~live';

// merge overlapping / touching [a, b] second ranges, sorted
export function mergeRanges(rs) {
  const out = [];
  for (const [a, b] of (rs || []).filter(r => Array.isArray(r) && r[1] > r[0]).map(r => [+r[0], +r[1]]).sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1e-6) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}

// the versions.json entry that stands for a video: the newest (last) one, its path matched whatever the slashes or case
// (a file registered again gets a new number). server/channel.js versionOf follows the same rule
const relKey = r => String(r || '').replaceAll('\\', '/').toLowerCase();
export const versionEntry = (log, rel) => { const k = relKey(rel); return rel ? (log || []).filter(v => v && v.file && relKey(v.file) === k).pop() || null : null; };
const entryOf = versionEntry;

// order of two pictures: live is always newest, then the version number, then the file time; -1 when a is older
export function age(log, vids, rel) {
  if (rel === LIVE) return Infinity;
  const e = entryOf(log, rel); if (e?.v) return e.v;
  const o = (vids || []).find(x => x.rel === rel); const m = o?.name?.match?.(/_v(\d+)/i);
  return m ? +m[1] : 0;
}
export function olderFirst(log, vids, relA, relB) {
  const a = age(log, vids, relA), b = age(log, vids, relB);
  if (a !== b) return a < b ? -1 : 1;
  const ta = (vids || []).find(x => x.rel === relA)?.mtime || 0, tb = (vids || []).find(x => x.rel === relB)?.mtime || 0;
  return ta <= tb ? -1 : 1;
}

// the seconds that differ between two rendered versions: the union of changedRanges walking the newer one's parent
// chain back to the older one. null = unknown (a full render on the way, the chain does not meet, or live)
export function changedBetween(log, relA, relB) {
  if (!relA || !relB || relA === relB || relA === LIVE || relB === LIVE) return null;
  const [older, newer] = olderFirst(log, null, relA, relB) < 0 ? [relA, relB] : [relB, relA];
  const rs = []; let e = entryOf(log, newer), guard = 0;
  while (e && guard++ < 200) {
    if (!Array.isArray(e.changedRanges)) return null;
    rs.push(...e.changedRanges);
    if (relKey(e.parent) === relKey(older)) return mergeRanges(rs);
    if (relKey(e.parent) === relKey(e.file)) return null;   // an old entry that names itself as its parent: the chain ends here
    e = e.parent ? entryOf(log, e.parent) : null;
  }
  return null;
}

// picker options for the "B" side: every other rendered video, newest first, labelled with its version; in live mode
// the latest render comes first ("Latest render vN"). keep (optional): which videos may be compared, e.g. only those of
// the viewed format (ui/review/formats.js sameFormat); a wipe between a square and a wide picture compares nothing useful
export function compareChoices({ vids = [], log = [], cur = '', latest = null, keep = null } = {}) {
  if (typeof keep === 'function') vids = vids.filter(o => o.rel === cur || keep(o));
  const list = vids.filter(o => o.rel !== cur).slice().sort((a, b) => -olderFirst(log, vids, a.rel, b.rel));
  // an entry written before v0.1 can name itself as its parent: no parent then. Paths are compared whatever the slashes
  // or case, and the parent is named by the video's own rel (the picker's value)
  const parent = (e => (e?.parent && relKey(e.parent) !== relKey(cur) ? vids.find(o => relKey(o.rel) === relKey(e.parent))?.rel || null : null))(entryOf(log, cur));
  const label = o => { const e = entryOf(log, o.rel); return (e?.v ? `v${e.v} · ` : '') + o.rel + (e?.kind === 'preview' ? ' (preview)' : ''); };
  const opts = list.map(o => ({ value: o.rel, label: 'Compare with: ' + label(o) }));
  // no parent in versions.json (videos made outside the queue): the newest one older than this
  const first = cur === LIVE ? (latest && vids.some(o => o.rel === latest) ? latest : list[0]?.rel)
    : parent ? parent : list.find(o => olderFirst(log, vids, o.rel, cur) < 0)?.rel || null;
  if (first) {
    const i = opts.findIndex(o => o.value === first);
    const [o] = opts.splice(i, 1);
    opts.unshift({ value: o.value, label: (cur === LIVE ? 'Compare with latest render: ' : 'Compare with previous: ') + label(vids.find(v => v.rel === first)) });
  }
  return { options: opts, suggested: first };
}

// the wipe: B is drawn over A and clipped; the older picture always sits on the left of the line
export const wipeClip = (pos, bLeft) => bLeft ? `inset(0 ${((1 - pos) * 100).toFixed(3)}% 0 0)` : `inset(0 0 0 ${(pos * 100).toFixed(3)}%)`;

// side by side (n = 2) or single: the largest picture size that fits the view; works for 9:16 and 16:9 alike
export function fitFrames(W, H, vw, vh, n = 1, gap = 8) {
  if (!W || !H || !vw || !vh) return { w: 0, h: 0 };
  const s = Math.min((W - gap * (n - 1)) / n / vw, H / vh);
  return { w: Math.floor(vw * s), h: Math.floor(vh * s) };
}

// "changed seconds only": play each range (with lead-in / tail), skip the rest, stop after the last.
// check(t) returns a time to seek to, 'end', or null (keep playing)
export function changedPlan(ranges, { lead = 1, tail = 0.5 } = {}) {
  const rs = mergeRanges((ranges || []).map(([a, b]) => [Math.max(0, a - lead), b + tail]));
  if (!rs.length) return null;
  let i = 0;
  return {
    ranges: rs, start: rs[0][0],
    check(t) {
      if (t < rs[i][1]) return null;
      i++;
      return i >= rs.length ? 'end' : rs[i][0];
    },
  };
}
