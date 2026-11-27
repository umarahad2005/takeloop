// The film's scenes from the live page, for the timeline's scene lane: [{ name, t0, t1 }] in film seconds.
// What the engines expose (first one found wins):
//   window.VH_SCENES      the contract: an array (or a function returning one) of {name|id, t0, t1}
//   window.SHOTS          spotlight-shorts (3D and 2D template): [{id, set, t0, t1}]
//   window.EVENTS.shots   hd2d: shots on its "old" timeline, mapped to film time through window.PIECES
//   window.__qaShotAt(t)  3D studio 2D films (film2d.js): the shot name at a time, sampled every 1/20 s
//   HyperFrames pages     (window.HF_INFO, engine-hooks/hf-bridge.js) the composition's clips: elements with numeric
//                         data-start / data-duration, read once from the DOM (hfClipTree), turned into scenes by hfScenes
// Pure (no DOM): tested by ui/review/scenes.test.js.

export function scenesFromPage(win, dur) {
  if (!win) return { scenes: [], source: null };
  const D = +dur || 0;
  try {
    let v = win.VH_SCENES;
    if (typeof v === 'function') v = v();
    if (Array.isArray(v) && v.length) return { scenes: tidy(v, D), source: 'VH_SCENES' };
  } catch { }
  try {
    const s = win.SHOTS;
    if (Array.isArray(s) && s.length) return { scenes: tidy(s.map((x, i) => ({ name: x.name ?? x.id ?? `scene ${i + 1}`, set: x.set, t0: x.t0, t1: x.t1 ?? s[i + 1]?.t0 ?? D })), D), source: 'SHOTS' };
  } catch { }
  try {
    const sh = win.EVENTS && win.EVENTS.shots, P = win.PIECES;
    if (Array.isArray(sh) && sh.length) {
      if (!Array.isArray(P) || !P.length) return { scenes: tidy(sh.map((x) => ({ name: x.id, set: x.set, t0: x.t0, t1: x.t1 })), D), source: 'EVENTS' };
      return { scenes: tidy(mapPieces(sh, P), D), source: 'EVENTS+PIECES' };
    }
  } catch { }
  try {
    if (win.HF_INFO && win.document) {
      const sc = hfScenes(hfClipTree(win.document), D);
      if (sc.length) return { scenes: tidy(sc, D), source: 'HyperFrames clips' };
    }
  } catch { }
  try {
    if (typeof win.__qaShotAt === 'function' && D > 0) return { scenes: tidy(sample((t) => win.__qaShotAt(t), D), D), source: '__qaShotAt' };
  } catch { }
  return { scenes: [], source: null };
}

// hd2d: each piece plays old time a..b at film time s..s+d (black gaps and cards have no shot)
export function mapPieces(shots, pieces) {
  const out = [];
  for (const p of pieces) {
    if (p.black || p.card || !(p.d > 0)) continue;
    const a = +p.a, b = a + +p.d;
    for (const s of shots) {
      const x0 = Math.max(a, +s.t0), x1 = Math.min(b, +s.t1);
      if (x1 - x0 > 1e-3) out.push({ name: s.id ?? s.name, set: s.set, t0: +p.s + (x0 - a), t1: +p.s + (x1 - a) });
    }
  }
  return out;
}

// runs of the same name, sampled every `step` seconds
export function sample(nameAt, dur, step = 0.05) {
  const out = []; let cur = null;
  for (let t = 0; t < dur + 1e-9; t += step) {
    let n = ''; try { n = String(nameAt(Math.min(t, dur - 1e-3)) ?? ''); } catch { }
    if (!cur || cur.name !== n) { if (cur) cur.t1 = t; cur = { name: n, t0: t, t1: dur }; out.push(cur); }
  }
  if (cur) cur.t1 = dur;
  return out.filter((s) => s.name);
}

// sorted, clipped to the film, neighbours with the same name joined, tiny slivers dropped
export function tidy(list, dur) {
  const D = dur > 0 ? dur : Infinity;
  const s = list.filter((x) => x && Number.isFinite(+x.t0))
    .map((x) => ({ name: String(x.name ?? x.id ?? '').slice(0, 60) || 'scene', ...(x.set ? { set: String(x.set) } : {}), t0: Math.max(0, +x.t0), t1: Math.min(D, x.t1 != null && Number.isFinite(+x.t1) ? +x.t1 : D) }))
    .filter((x) => x.t1 - x.t0 > 0.04)
    .sort((a, b) => a.t0 - b.t0);
  const out = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && last.name === x.name && Math.abs(x.t0 - last.t1) < 0.06) last.t1 = Math.max(last.t1, x.t1);
    else out.push(x);
  }
  return out;
}

// HyperFrames: the clip tree of a page, from the root composition down. Each node: { name, start, dur, audio, children }
// with start relative to its parent (a sub-composition's clips are timed inside it). Only numeric timings are kept.
export function hfClipTree(doc) {
  const root = doc.querySelector('[data-composition-id]'); if (!root) return null;
  const num = (el, a) => { const v = el.getAttribute(a); return v != null && /^\s*-?[\d.]+\s*$/.test(v) ? +v : NaN; };
  const node = (el, depth) => {
    const kids = depth > 5 ? [] : [...el.querySelectorAll('[data-start]')].filter(c => c.parentElement && c.parentElement.closest('[data-start], [data-composition-id]') === el);
    return {
      name: el.id || el.getAttribute('data-name') || el.getAttribute('data-composition-id') || '',
      // the runtime moves a sub-composition host's data-duration to data-hf-authored-duration once it is mounted
      start: num(el, 'data-start') || 0, dur: Number.isFinite(num(el, 'data-duration')) ? num(el, 'data-duration') : num(el, 'data-hf-authored-duration'),
      audio: el.tagName === 'AUDIO' || el.getAttribute('data-track-kind') === 'audio',
      children: kids.map(c => node(c, depth + 1)),
    };
  };
  return node(root, 0);
}

// The scenes of a clip tree: the first level (from the root down) whose picture clips split the film into at least two
// different spans. A level with a single span (one sub-composition over the whole film, or a background + an overlay)
// is entered: the child with the most clips. Overlapping clips (a video and its caption, 4-8 s both) give one scene,
// the first; a clip that mostly overlaps the scene before it is left out. Pure: tested by scenes.test.js.
export function hfScenes(tree, dur) {
  if (!tree) return [];
  const D = +dur || (Number.isFinite(tree.dur) ? tree.dur : 0);
  let node = tree, offset = 0;
  for (let depth = 0; node && depth < 6; depth++) {
    const vis = (node.children || []).filter(c => !c.audio && Number.isFinite(c.dur) && c.dur > 0);
    const spans = new Set(vis.map(c => `${(+c.start).toFixed(3)}|${(+c.dur).toFixed(3)}`));
    if (spans.size >= 2) {
      const segs = vis.map((c, i) => ({ name: c.name || `clip ${i + 1}`, t0: offset + +c.start, t1: offset + +c.start + +c.dur, i }))
        .sort((a, b) => a.t0 - b.t0 || a.i - b.i);
      const full = D > 0 ? D * 0.9 : Infinity;
      const out = [];
      for (const s of segs) {
        if (s.t1 - s.t0 >= full && segs.length > 1) continue;   // a background under everything
        const last = out[out.length - 1];
        if (last) {
          const ov = Math.min(last.t1, s.t1) - Math.max(last.t0, s.t0);
          if (ov > 0.5 * (s.t1 - s.t0)) continue;
          if (ov > 0) s.t0 = last.t1;
        }
        out.push({ name: s.name, t0: s.t0, t1: s.t1 });
      }
      return out;
    }
    const next = vis.filter(c => (c.children || []).length).sort((a, b) => b.children.length - a.children.length)[0];
    if (!next) return [];
    offset += +next.start || 0; node = next;
  }
  return [];
}
