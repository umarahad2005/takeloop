import test from 'node:test';
import assert from 'node:assert/strict';
import { holdNavigation, navigationHeld, typingIn, navigateDecision } from './nav-hold.js';

test('navigate: goes to the page unless the user is busy; then a toast ("New video ready: <film>" for auto-open)', () => {
  assert.deepEqual(navigateDecision({ hash: '#/review/a/~live' }, { current: '#/now' }), { action: 'go', hash: '#/review/a/~live' });
  assert.equal(navigateDecision({ hash: '#/now' }, { current: '#/now' }).action, 'none', 'already there');
  for (const d of [null, {}, { hash: 'javascript:x' }, { hash: 5 }]) assert.equal(navigateDecision(d).action, 'none');
  const t = navigateDecision({ hash: '#/review/a/cut.mp4', auto: true, film: 'Promo' }, { current: '#/review/b/~live', busy: true });
  assert.deepEqual(t, { action: 'toast', hash: '#/review/a/cut.mp4', text: 'New video ready: Promo — ', link: 'Open' });
  assert.equal(navigateDecision({ hash: '#/x', auto: true }, { busy: true }).text, 'New video ready — ');
  assert.match(navigateDecision({ hash: '#/x' }, { busy: true, agent: 'Codex' }).text, /^Codex wants to open a page/);
});

test('typing: text boxes, text-like inputs and editable elements count; buttons, sliders and read-only boxes do not', () => {
  const el = (tagName, extra = {}) => ({ tagName, getAttribute: k => extra[k] ?? null, ...extra });
  assert.equal(typingIn(el('TEXTAREA')), true);
  assert.equal(typingIn(el('TEXTAREA', { readOnly: true })), false);
  assert.equal(typingIn(el('INPUT')), true);
  assert.equal(typingIn(el('INPUT', { type: 'search' })), true);
  for (const type of ['range', 'checkbox', 'button', 'color']) assert.equal(typingIn(el('INPUT', { type })), false, type);
  assert.equal(typingIn(el('DIV', { isContentEditable: true })), true);
  assert.equal(typingIn(el('BUTTON')), false);
  assert.equal(typingIn(null), false);
});

test('holds: a page registers a check (the review draft, dictation) and removes it; a throwing check never blocks', () => {
  assert.equal(navigationHeld(), false);
  let drawing = true;
  const off = holdNavigation(() => drawing), offBad = holdNavigation(() => { throw new Error('gone'); });
  assert.equal(navigationHeld(), true);
  drawing = false; assert.equal(navigationHeld(), false);
  drawing = true; off(); offBad(); assert.equal(navigationHeld(), false);
});
