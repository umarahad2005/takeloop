// The control bar of the stage in fullscreen: play/pause, a scrubber, the time and "leave fullscreen". It sits at the
// bottom of the view, shows on mouse movement and fades after IDLE_MS while playing (paused, it stays). Outside
// fullscreen it is hidden by CSS (.rv2-fsbar only shows under .rv2-view:fullscreen). No Node, no server imports.
export const IDLE_MS = 2500;

// pure: 0..1 position of t on a film of length dur (never NaN), and the time for a scrubber value
export const fraction = (t, dur) => dur > 0 && Number.isFinite(t) ? Math.min(1, Math.max(0, t / dur)) : 0;
export const timeAt = (v, dur) => Math.min(Math.max(0, dur - 0.0005), Math.max(0, (+v || 0) * dur));
// pure: should the bar hide now? (only while playing, and only after IDLE_MS without movement or a hover on the bar)
export const shouldHide = ({ playing, idleFor, hovered }) => !!playing && !hovered && idleFor >= IDLE_MS;

export function createFsBar({ h, icon, fmt, now = () => performance.now(), getTime, getDur, isPlaying, onToggle, onSeek, onExit }) {
  const playBtn = h('button', { class: 'ghost', title: 'Play / pause (Space)', onclick: e => { e.stopPropagation(); onToggle(); sync(); } });
  const range = h('input', { type: 'range', min: 0, max: 1, step: 0.0001, value: 0, 'aria-label': 'Position',
    oninput: e => { onSeek(timeAt(e.target.value, getDur())); } });
  const time = h('span', { class: 'fs-time mono' }, '0:00.00');
  const exit = h('button', { class: 'ghost', title: 'Leave fullscreen (F · Esc)', onclick: e => { e.stopPropagation(); onExit(); } }, icon('x', { size: 16 }));
  const el = h('div', { class: 'rv2-fsbar', onpointerdown: e => e.stopPropagation(), onclick: e => e.stopPropagation() }, playBtn, range, time, exit);
  let lastMove = now(), hovered = false, wasPlaying = null, timer = 0;
  el.addEventListener('pointerenter', () => { hovered = true; show(); });
  el.addEventListener('pointerleave', () => { hovered = false; lastMove = now(); });
  function show() { el.classList.remove('idle'); }
  function poke() { lastMove = now(); show(); }
  function sync() {
    const playing = !!isPlaying(), t = getTime(), d = getDur();
    if (playing !== wasPlaying) { wasPlaying = playing; playBtn.replaceChildren(icon(playing ? 'pause' : 'play', { size: 16 })); }
    if (document.activeElement !== range) range.value = String(fraction(t, d));
    time.textContent = `${fmt(t)} / ${fmt(d)}`;
    el.classList.toggle('idle', shouldHide({ playing, idleFor: now() - lastMove, hovered }));
  }
  // the idle check runs while the bar exists; sync() from the frame loop keeps the time current
  function start() { stop(); poke(); sync(); timer = setInterval(sync, 400); }
  function stop() { if (timer) clearInterval(timer); timer = 0; }
  return { el, sync, poke, start, stop };
}
