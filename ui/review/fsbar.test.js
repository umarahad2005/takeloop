import test from 'node:test';
import assert from 'node:assert/strict';
import { fraction, timeAt, shouldHide, createFsBar, IDLE_MS } from './fsbar.js';

test('fsbar: position and time conversions stay inside the film', () => {
  assert.equal(fraction(5, 10), 0.5);
  assert.equal(fraction(12, 10), 1);
  assert.equal(fraction(-1, 10), 0);
  assert.equal(fraction(NaN, 10), 0);
  assert.equal(fraction(3, 0), 0);
  assert.equal(timeAt('0.25', 8), 2);
  assert.ok(timeAt(1, 8) < 8);           // never the end itself (the last frame stays visible)
  assert.equal(timeAt('x', 8), 0);
});

test('fsbar: hides only while playing, idle and not hovered', () => {
  assert.equal(shouldHide({ playing: true, idleFor: IDLE_MS, hovered: false }), true);
  assert.equal(shouldHide({ playing: false, idleFor: IDLE_MS * 4, hovered: false }), false);
  assert.equal(shouldHide({ playing: true, idleFor: IDLE_MS - 1, hovered: false }), false);
  assert.equal(shouldHide({ playing: true, idleFor: IDLE_MS * 4, hovered: true }), false);
});

test('fsbar: the bar plays, seeks, leaves and fades', () => {
  // a tiny DOM stand-in: enough for createFsBar
  const el = (tag, attrs = {}, ...kids) => {
    const cls = new Set(String(attrs.class || '').split(' ').filter(Boolean)), listeners = {};
    return { tag, attrs, kids, value: attrs.value, textContent: '', classList: { add: c => cls.add(c), remove: c => cls.delete(c), toggle: (c, on) => on ? cls.add(c) : cls.delete(c), contains: c => cls.has(c) },
      replaceChildren(...k) { this.kids = k; }, addEventListener: (n, f) => { listeners[n] = f; }, fire: n => listeners[n]?.() };
  };
  globalThis.document = { activeElement: null };
  let clock = 0, playing = false, seeked = null, exited = 0;
  const bar = createFsBar({ h: el, icon: name => 'icon:' + name, fmt: s => s.toFixed(1), now: () => clock,
    getTime: () => 2, getDur: () => 8, isPlaying: () => playing, onToggle: () => { playing = !playing; }, onSeek: t => { seeked = t; }, onExit: () => { exited++; } });
  const [playBtn, range, time, exit] = bar.el.kids;
  const stop = { stopPropagation() {} };
  bar.sync();
  assert.deepEqual(playBtn.kids, ['icon:play']);
  assert.equal(range.value, '0.25');
  assert.equal(time.textContent, '2.0 / 8.0');
  playBtn.attrs.onclick(stop);
  assert.equal(playing, true);
  assert.deepEqual(playBtn.kids, ['icon:pause']);
  range.attrs.oninput({ target: { value: '0.5' } });
  assert.equal(seeked, 4);
  clock = IDLE_MS + 10; bar.sync();
  assert.equal(bar.el.classList.contains('idle'), true);
  bar.poke();
  assert.equal(bar.el.classList.contains('idle'), false);
  bar.el.fire('pointerenter'); clock += IDLE_MS * 3; bar.sync();
  assert.equal(bar.el.classList.contains('idle'), false);   // hovering keeps it
  exit.attrs.onclick(stop);
  assert.equal(exited, 1);
  delete globalThis.document;
});
