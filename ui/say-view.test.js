import test from 'node:test';
import assert from 'node:assert/strict';
import { sendLabel, messagePlaceholder, canSend, QUICK, enterSends, viewedFile, sentText, keptHint } from './say-view.js';
import { waitLine, itemText } from './channel-view.js';

test('one label everywhere: "Send to <agent name>"', () => {
  assert.equal(sendLabel('Claude', 0), 'Send to Claude');
  assert.equal(sendLabel('Codex', 3), 'Send to Codex (3)');
  assert.equal(sendLabel('', 1), 'Send to Claude (1)');
  assert.equal(messagePlaceholder('Codex'), 'Message to Codex');
});

test('the button works with zero notes when a message is typed', () => {
  assert.equal(canSend(0, ''), false);
  assert.equal(canSend(0, '   '), false);
  assert.equal(canSend(0, 'looks good'), true);
  assert.equal(canSend(2, ''), true);
});

test('quick actions and Enter / Shift+Enter', () => {
  assert.deepEqual(QUICK.map(q => q.label), ['Looks good ✓', 'Render this', 'Continue']);
  assert.deepEqual(QUICK.map(q => q.action), ['approve', 'render', 'continue']);
  assert.equal(enterSends({ key: 'Enter' }), true);
  assert.equal(enterSends({ key: 'Enter', shiftKey: true }), false);
  assert.equal(enterSends({ key: 'Enter', isComposing: true }), false);
  assert.equal(enterSends({ key: 'a' }), false);
});

test('the drawer knows which version the Review tab shows', () => {
  assert.equal(viewedFile('#/review/abc/render%2Ffilm_v3.mp4', 'abc'), 'render/film_v3.mp4');
  assert.equal(viewedFile('#/review/abc/~live?tour=1', 'abc'), '~live');
  assert.equal(viewedFile('#/review/other/x.mp4', 'abc'), null);
  assert.equal(viewedFile('#/plan/abc', 'abc'), null);
});

test('after sending: delivered now, or kept for the next check', () => {
  assert.equal(sentText({ count: 0, items: ['message'], waiting: { agent: 'Codex' } }, 'message', 'Claude'), 'Sent to Codex: your message.');
  assert.equal(sentText({ count: 2, items: ['notes'], waiting: { agent: 'Claude Code' } }, 'message', 'Claude', true), 'Sent to Claude Code: 2 notes and your message.');
  assert.match(sentText({ count: 0, items: ['approve'], waiting: null }, 'approve', 'Claude'), /^Kept for Claude: “Looks good”\. It gets it the next time/);
  assert.equal(sentText({ count: 0, items: ['render-request'], waiting: { agent: 'Claude Code' } }, 'render', 'Claude'), 'Sent to Claude Code: the render request.');
  assert.equal(sentText({ count: 0, items: [] }, 'message', 'Claude'), 'Nothing new to send.');
  assert.match(keptHint('Claude'), /not waiting right now/);
});

test('the waiting line offers notes, "Looks good", "Render this" or a message', () => {
  const w = waitLine({ waiting: { agent: 'Claude Code', since: 1 }, questions: [] }, 'Claude');
  assert.equal(`${w.lead} ${w.text}.`, 'Claude Code is waiting for you: leave notes on frames, or tell it “Looks good” / “Render this” / send a message.');
  assert.equal(w.quick, true);
  assert.doesNotMatch(w.text, /Send to agent/);
  assert.equal(waitLine({ questions: [{ id: 'q1', state: 'open' }] }, 'Claude').quick, false, 'not waiting: no quick answers');
  assert.match(itemText({ type: 'message', text: 'use v3' }).text, /You wrote: use v3/);
  assert.match(itemText({ type: 'approve', version: 3, file: 'a_v3.mp4' }).text, /Looks good.*v3/);
  assert.match(itemText({ type: 'render-request', mode: 'partial' }).text, /render \(only the fixed parts\)/);
  assert.match(itemText({ type: 'continue' }).text, /Continue/);
  assert.match(itemText({ type: 'notes', ids: [1], text: 'x' }).text, /1 note with a message/);
});
