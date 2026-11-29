import '../server/test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { editSettings, claudeHook, hookCommand, ownsCommand, hookFileOf, HOOK_MATCHER } from './claude-hook.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => { const d = path.join(ROOT, '.test-tmp', 'claude-hook-' + randomUUID()); fs.mkdirSync(d, { recursive: true }); return d; };
const HUB = path.join(ROOT, '.test-tmp', 'hook-install'), OTHER = path.join(ROOT, '.test-tmp', 'other-install');
const ours = hub => ({ type: 'command', command: hookCommand(hub), timeout: 5 });

test('the hook command names this install with forward slashes, and ownership follows the hook file path', () => {
  const c = hookCommand(HUB);
  assert.match(c, /^node ".+\/hooks\/claude-video-hook\.mjs"$/); assert.ok(!c.includes('\\'));
  assert.equal(ownsCommand(c, HUB), true); assert.equal(ownsCommand(hookCommand(OTHER), HUB), false);
  assert.equal(ownsCommand('prettier --write', HUB), false); assert.equal(hookFileOf("node '/x/hooks/claude-video-hook.mjs'"), '/x/hooks/claude-video-hook.mjs');
});

test('add: a PostToolUse entry (auto-open) and a PreToolUse entry on every tool (Stop), merged into existing hooks; indentation and CRLF kept; a second add changes nothing', () => {
  const src = JSON.stringify({ model: 'opus', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'log' }] }], PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'fmt' }] }] } }, null, 4).replace(/\n/g, '\r\n') + '\r\n';
  const r = editSettings(src, HUB, 'add'); const j = JSON.parse(r.text);
  assert.ok(r.text.includes('\r\n    "model"')); assert.equal(j.model, 'opus');
  assert.deepEqual(j.hooks.PreToolUse, [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'log' }] }, { matcher: '*', hooks: [ours(HUB)] }]);
  assert.deepEqual(j.hooks.PostToolUse, [{ matcher: 'Write', hooks: [{ type: 'command', command: 'fmt' }] }, { matcher: HOOK_MATCHER, hooks: [ours(HUB)] }]);
  assert.equal(editSettings(r.text, HUB, 'add').text, null);
  assert.equal(editSettings(r.text, HUB, 'refresh').text, null);
  const fresh = JSON.parse(editSettings('', HUB, 'add').text);
  assert.equal(fresh.hooks.PostToolUse.length, 1); assert.equal(fresh.hooks.PreToolUse.length, 1);
});

test('refresh only works on an install that has our hook, brings it up to date (adds the Stop entry); remove drops only ours', () => {
  assert.equal(editSettings('{"a":1}', HUB, 'refresh').text, null);
  const stale = { hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `node "${path.join(HUB, 'hooks', 'claude-video-hook.mjs')}"` }] }, { matcher: 'Write', hooks: [{ type: 'command', command: 'fmt' }] }] } };
  const r = JSON.parse(editSettings(JSON.stringify(stale), HUB, 'refresh').text);
  assert.equal(r.hooks.PostToolUse[0].matcher, HOOK_MATCHER); assert.deepEqual(r.hooks.PostToolUse[0].hooks[0], ours(HUB));
  assert.deepEqual(r.hooks.PreToolUse, [{ matcher: '*', hooks: [ours(HUB)] }]);
  const removed = JSON.parse(editSettings(JSON.stringify(r), HUB, 'remove').text);
  assert.deepEqual(removed.hooks, { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'fmt' }] }] });
  assert.deepEqual(JSON.parse(editSettings(editSettings('{}', HUB, 'add').text, HUB, 'remove').text), {});
  // our hook sharing a group with another command: only ours goes, the group stays
  const shared = { hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'x' }, { type: 'command', command: hookCommand(HUB) }] }] } };
  assert.deepEqual(JSON.parse(editSettings(JSON.stringify(shared), HUB, 'remove').text).hooks.PostToolUse, [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'x' }] }]);
});

test("another install's hook is never changed or removed, and add then adds nothing", () => {
  const theirs = JSON.stringify({ hooks: { PostToolUse: [{ matcher: HOOK_MATCHER, hooks: [{ type: 'command', command: hookCommand(OTHER) }] }] } });
  assert.deepEqual(editSettings(theirs, HUB, 'add'), { text: null, other: true });
  assert.equal(editSettings(theirs, HUB, 'remove').text, null); assert.equal(editSettings(theirs, HUB, 'refresh').text, null);
});

test('unreadable or odd settings are left unchanged with a clear error', () => {
  assert.throws(() => editSettings('{ "a": 1, // comment\n}', HUB, 'add'), /not readable JSON; left unchanged/);
  assert.throws(() => editSettings('[]', HUB, 'add'), /not a JSON object/);
  assert.throws(() => editSettings('{"hooks":{"PostToolUse":{}}}', HUB, 'add'), /not a list/);
  assert.throws(() => editSettings('{"hooks":{"PreToolUse":"x"}}', HUB, 'remove'), /not a list/);
});

test('claudeHook in a fake home: dry-run writes nothing, setup writes and backs up, uninstall removes; autoOpen null leaves it', () => {
  const home = tmp(), file = path.join(home, '.claude', 'settings.json'), said = [], say = s => said.push(s);
  claudeHook({ action: 'setup', hub: HUB, home, autoOpen: true, dryRun: true, say });
  assert.equal(fs.existsSync(file), false); assert.match(said[0], /add TakeLoop's Claude Code hook/);
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '{\n  "theme": "dark"\n}\n');
  assert.equal(claudeHook({ action: 'setup', hub: HUB, home, autoOpen: true, say }).changed, true);
  assert.equal(fs.readFileSync(file + '.takeloop-backup', 'utf8'), '{\n  "theme": "dark"\n}\n');
  const j = JSON.parse(fs.readFileSync(file, 'utf8')); assert.equal(j.theme, 'dark'); assert.deepEqual(Object.keys(j.hooks).sort(), ['PostToolUse', 'PreToolUse', 'Stop', 'UserPromptSubmit']);
  assert.equal(claudeHook({ action: 'setup', hub: HUB, home, autoOpen: null, say }).changed, false);
  assert.equal(claudeHook({ action: 'refresh', hub: HUB, home, say }).changed, false);
  assert.equal(claudeHook({ action: 'uninstall', hub: HUB, home, say }).changed, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { theme: 'dark' });
  fs.writeFileSync(file, '{ broken');
  assert.throws(() => claudeHook({ action: 'setup', hub: HUB, home, autoOpen: true, say }), /settings\.json is not readable JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
  // nothing of ours in a broken file: refresh, uninstall and "no" leave it alone without an error
  assert.equal(claudeHook({ action: 'refresh', hub: HUB, home, say }).changed, false);
  assert.equal(claudeHook({ action: 'uninstall', hub: HUB, home, say }).changed, false);
  assert.equal(claudeHook({ action: 'setup', hub: HUB, home, autoOpen: false, say }).changed, false);
});

test('a broken settings.json does not stop setup from installing the Claude Code skill and rule', async () => {
  const { integrateAgents } = await import('./agents.mjs');
  const home = tmp(), hub = tmp();
  fs.mkdirSync(path.join(hub, 'skill', 'takeloop'), { recursive: true }); fs.writeFileSync(path.join(hub, 'skill', 'takeloop', 'SKILL.md'), '---\nname: takeloop\ndescription: x\n---\n{{TAKELOOP_DIR}}/server/cli.js\n');
  fs.mkdirSync(path.join(hub, 'claude'), { recursive: true }); fs.writeFileSync(path.join(hub, 'claude', 'global-rule.md'), '{{TAKELOOP_DIR}}/server/cli.js\n');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true }); fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{ broken');
  const r = await integrateAgents({ agents: ['claude'], hub, home, env: { PATH: '' }, globalRule: true, autoOpen: true, find: () => null });
  assert.equal(r.errors.length, 1); assert.match(r.errors[0], /settings\.json is not readable JSON/);
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'takeloop', 'SKILL.md'))); assert.match(fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'), /takeloop:begin/);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'), '{ broken');
});
