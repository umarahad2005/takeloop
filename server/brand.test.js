// The browser UI keeps its own copy of the names it shows (it never imports server/): both copies stay equal.
import './test-env.js';   // first: keeps a lone `node --test` run out of the install's data/ folder
import test from 'node:test';
import assert from 'node:assert/strict';
import { BRAND, TOOL_NAMES, envName } from './brand.js';
import { BRAND as UI_BRAND } from '../ui/brand.js';

test('server and UI agree on the product name and tool prefix', () => {
  assert.equal(UI_BRAND.name, BRAND.name);
  assert.equal(UI_BRAND.toolPrefix, BRAND.toolPrefix);
});

test('names derived from the brand', () => {
  assert.equal(envName('PORT'), 'TAKELOOP_PORT');
  assert.ok(TOOL_NAMES.includes('tl_wait') && TOOL_NAMES.includes('tl_open') && TOOL_NAMES.every(n => n.startsWith('tl_')));
  assert.equal(BRAND.port, 7810);
});

test('the agent tools are exactly the brand tool names', async () => {
  const { TOOLS } = await import('./tools.js');
  assert.deepEqual(Object.keys(TOOLS).sort(), [...TOOL_NAMES].sort());
});
