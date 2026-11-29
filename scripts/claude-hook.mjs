// TakeLoop's hook in Claude Code's ~/.claude/settings.json (setup --auto-open yes): two entries running this install's
// hooks/claude-video-hook.mjs — PostToolUse on Bash|Write|Edit|MultiEdit (new videos open in TakeLoop) and PreToolUse on
// every tool (the Stop button). Ours = a command naming this install's hook file (the same ownership rule as the MCP
// entries; no extra keys, Claude Code validates its settings). Every other hook, key and another install's entry stay as
// they are; an unreadable file is left unchanged; the file is backed up before a write.
// Codex and OpenCode have no equivalent hook here (docs/ARCHITECTURE.md).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const HOOK_MATCHER = 'Bash|PowerShell|Write|Edit|MultiEdit';   // PowerShell: Claude Code's Windows shell tool
// Stop / UserPromptSubmit (no matcher): notes sent from TakeLoop while no tl_wait listens are told to the session (server/nudge.js)
export const HOOK_EVENTS = [{ event: 'PreToolUse', matcher: '*' }, { event: 'PostToolUse', matcher: HOOK_MATCHER }, { event: 'Stop' }, { event: 'UserPromptSubmit' }];
export const HOOK_TIMEOUT = 5;   // seconds; the hook itself gives up after about 2
export const hookScript = hub => path.join(hub, 'hooks', 'claude-video-hook.mjs');
export const hookCommand = hub => `node "${hookScript(hub).replace(/\\/g, '/')}"`;
export const settingsFile = home => path.join(home, '.claude', 'settings.json');
const key = p => { const s = path.resolve(String(p)).replace(/\\/g, '/'); return process.platform === 'win32' ? s.toLowerCase() : s; };
const real = p => { try { return fs.realpathSync.native(p); } catch { return null; } };
// the hook file a command runs, or null
export function hookFileOf(command) {
  const m = /(?:"([^"]*claude-video-hook\.mjs)"|'([^']*claude-video-hook\.mjs)'|(\S*claude-video-hook\.mjs))/.exec(String(command || ''));
  return m ? m[1] || m[2] || m[3] : null;
}
export function ownsCommand(command, hub) {
  const f = hookFileOf(command); if (!f) return false;
  const mine = hookScript(hub);
  return key(f) === key(mine) || (real(f) != null && real(f) === real(mine));
}
const object = v => v && typeof v === 'object' && !Array.isArray(v);

// the new text of settings.json, or null when nothing changes. action: add | refresh | remove.
// { text, other } — other: another install's TakeLoop hook is there (add leaves it and adds nothing)
export function editSettings(text, hub, action) {
  const src = String(text || '').replace(/^﻿/, '');
  let j = {};
  if (src.trim()) { try { j = JSON.parse(src); } catch (e) { throw new Error(`not readable JSON; left unchanged (${e.message})`); } }
  if (!object(j)) throw new Error('not a JSON object; left unchanged');
  if (j.hooks != null && !object(j.hooks)) throw new Error('"hooks" is not an object; left unchanged');
  for (const { event } of HOOK_EVENTS) if (j.hooks?.[event] != null && !Array.isArray(j.hooks[event])) throw new Error(`"hooks.${event}" is not a list; left unchanged`);
  const found = {}; let mineAny = false, otherAny = false;
  for (const { event } of HOOK_EVENTS) {
    const groups = j.hooks?.[event] || [], mine = [], other = [];
    groups.forEach((g, gi) => (Array.isArray(g?.hooks) ? g.hooks : []).forEach((h, hi) => { if (typeof h?.command === 'string' && hookFileOf(h.command)) (ownsCommand(h.command, hub) ? mine : other).push({ gi, hi }); }));
    found[event] = { mine, other }; mineAny ||= mine.length > 0; otherAny ||= other.length > 0;
  }
  const entry = () => ({ type: 'command', command: hookCommand(hub), timeout: HOOK_TIMEOUT });
  if (action === 'add' && !mineAny && otherAny) return { text: null, other: true };
  if (action === 'remove') {
    if (!mineAny) return { text: null, other: otherAny };
    for (const { event } of HOOK_EVENTS) {
      const { mine } = found[event]; if (!mine.length) continue;
      const groups = j.hooks[event], emptied = new Set();
      for (const { gi, hi } of [...mine].reverse()) { groups[gi].hooks.splice(hi, 1); if (!groups[gi].hooks.length) emptied.add(gi); }
      j.hooks[event] = groups.filter((_, i) => !emptied.has(i));
      if (!j.hooks[event].length) delete j.hooks[event];
    }
    if (!Object.keys(j.hooks).length) delete j.hooks;
  } else if (action === 'add' || (action === 'refresh' && mineAny)) {
    // every event gets our entry (a refresh brings an older install's hook up to date, the Stop entry included)
    for (const { event, matcher } of HOOK_EVENTS) {
      const { mine } = found[event];
      if (!mine.length) { j.hooks ||= {}; j.hooks[event] ||= []; j.hooks[event].push({ matcher, hooks: [entry()] }); continue; }
      const groups = j.hooks[event];
      for (const { gi, hi } of mine) { groups[gi].hooks[hi] = { ...groups[gi].hooks[hi], ...entry() }; if (groups[gi].hooks.length === 1) groups[gi].matcher = matcher; }
    }
  } else return { text: null, other: otherAny };
  const indent = (/\n([ \t]+)"/.exec(src) || [, '  '])[1], eol = /\r\n/.test(src) ? '\r\n' : '\n';
  const out = JSON.stringify(j, null, indent).replace(/\n/g, eol) + eol;
  return { text: out === src ? null : out, other: otherAny };
}
export function hasHook(text, hub) { try { const j = JSON.parse(String(text || '').replace(/^﻿/, '') || '{}'); return HOOK_EVENTS.some(({ event }) => (j?.hooks?.[event] || []).some(g => (g?.hooks || []).some(h => ownsCommand(h?.command, hub)))); } catch { return false; } }

// setup (autoOpen true adds / refreshes, false removes ours, null leaves it), refresh (only an existing entry), uninstall
export function claudeHook({ action = 'setup', hub, home = os.homedir(), autoOpen = null, dryRun = false, say = () => { } } = {}) {
  const file = settingsFile(home), text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const op = action === 'uninstall' ? 'remove' : action === 'refresh' ? 'refresh' : autoOpen === true ? 'add' : autoOpen === false ? 'remove' : null;
  if (!op) return { changed: false };
  if (op !== 'add' && !text.includes('claude-video-hook.mjs')) return { changed: false };   // nothing of ours: never parse (or complain about) the file
  let r; try { r = editSettings(text, hub, op); } catch (e) { throw new Error(`${file} is ${e.message}`); }
  if (r.other && op === 'add') say('leave the Claude Code hook of another TakeLoop install unchanged');
  if (r.text == null) return { changed: false };
  say(`${op === 'remove' ? 'remove' : op === 'refresh' ? 'refresh' : 'add'} TakeLoop's Claude Code hook (auto-open, Stop button, waiting notes) in ${file}`);
  if (!dryRun) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) fs.copyFileSync(file, file + '.takeloop-backup');
    fs.writeFileSync(file, r.text);
  }
  return { changed: true };
}
