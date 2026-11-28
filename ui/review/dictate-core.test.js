import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HOLD_MS, KEY, pressKind, appendText, pickMime, chooseEngine, noEngineText, speechLang, levelOf, clock, errorText } from './dictate-core.js';

const here = import.meta.dirname;

test('a long press is push-to-talk, a short tap toggles', () => {
  assert.equal(pressKind(HOLD_MS), 'hold'); assert.equal(pressKind(2000), 'hold');
  assert.equal(pressKind(HOLD_MS - 1), 'tap'); assert.equal(pressKind(40), 'tap');
});

test('dictated text is appended to what is already written', () => {
  assert.equal(appendText('', ' Move the title up. '), 'Move the title up.');
  assert.equal(appendText('The logo', 'is too big'), 'The logo is too big');
  assert.equal(appendText('First line\n', 'second'), 'First line\nsecond');
  assert.equal(appendText('Keep me', '   '), 'Keep me');
  assert.equal(appendText(undefined, 'x'), 'x');
});

test('recorder format: webm/opus first, Safari falls back to mp4, nothing → browser default', () => {
  assert.equal(pickMime(() => true), 'audio/webm;codecs=opus');
  assert.equal(pickMime(t => t === 'audio/mp4'), 'audio/mp4');
  assert.equal(pickMime(() => false), '');
  assert.equal(pickMime(() => { throw new Error('no'); }), '');
});

test('engine choice: local first; browser only where it can work; off and missing explained', () => {
  const st = (engine, set = 'auto') => ({ engine, settings: { engine: set } });
  assert.equal(chooseEngine(null), 'pending');
  assert.equal(chooseEngine(st('local')), 'local');
  assert.equal(chooseEngine(st('local'), { speech: true }), 'local', 'this PC beats the cloud');
  assert.equal(chooseEngine(st('off', 'off'), { speech: true }), 'off');
  assert.equal(chooseEngine(st('browser'), { speech: true }), 'browser');
  assert.equal(chooseEngine(st('browser'), { speech: false }), 'none');
  assert.equal(chooseEngine(st('browser'), { speech: true, electron: true }), 'none', 'Electron has no speech service');
  assert.equal(chooseEngine(st('browser', 'browser'), { speech: true, electron: true }), 'browser', 'unless chosen in Settings');
  assert.equal(chooseEngine(st('none', 'local'), { speech: true }), 'none');
  assert.equal(chooseEngine(st('pending')), 'pending');
  assert.match(noEngineText(st('browser'), {}).join(' '), /pip install faster-whisper/);
  assert.match(noEngineText(st('browser'), { speech: true, electron: true }).join(' '), /Chrome or Edge/);
  assert.match(noEngineText(st('browser', 'browser'), { speech: false }).join(' '), /no speech recognition/);
});

test('speech language tags, level meter, clock, error line', () => {
  assert.equal(speechLang('auto', 'de-DE'), 'de-DE'); assert.equal(speechLang('ur'), 'ur-PK'); assert.equal(speechLang('en'), 'en-US'); assert.equal(speechLang('sw'), 'sw');
  assert.equal(levelOf(new Uint8Array(512).fill(128)), 0);
  assert.ok(levelOf(Uint8Array.from({ length: 512 }, (_, i) => i % 2 ? 200 : 56)) > 0.9);
  assert.equal(levelOf(null), 0);
  assert.equal(clock(0), '0:00'); assert.equal(clock(7.9), '0:07'); assert.equal(clock(125), '2:05');
  assert.equal(errorText({ error: 'No engine', hint: 'pip install faster-whisper' }, 503), 'No engine · pip install faster-whisper');
  assert.equal(errorText({}, 500), 'Transcription failed (HTTP 500)');
});

test('the dictation key is free on the review page and listed in the help', () => {
  const src = fs.readFileSync(path.join(here, '..', 'review.js'), 'utf8');
  const toolKeys = /const TOOL_KEYS = (\{[^}]*\})/.exec(src)[1];
  assert.equal(new RegExp(`\\b${KEY}:`).test(toolKeys), false, 'not a tool key');
  assert.notEqual(KEY, 'v'); assert.notEqual(KEY, ' ');
  assert.equal((src.match(new RegExp(`lk === '${KEY}'`, 'g')) || []).length, 1, 'one handler for the key');
  assert.match(src, /\['D \(hold\)', 'dictate a note/);
});
