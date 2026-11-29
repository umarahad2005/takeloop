import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL = new Set(['.git', '.test-tmp', 'node_modules', 'data', '.claude']);   // .claude: agent-local worktrees (gitignored, never shipped)
const EXECUTABLE = /\.(exe|dll|com|scr|msi|msp|ocx|sys|cpl|node)$/i;

test('the source distribution contains no compiled executable helpers or application bundles', () => {
  const bad = [];
  function walk(dir, relative = '') {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = relative ? relative + '/' + entry.name : entry.name;
      // desktop/node_modules: Electron for the optional desktop shell, installed only on request (never in git or uploads)
      if ((!relative && LOCAL.has(entry.name)) || entry.isDirectory() && (/^examples\/[^/]+\/(?:node_modules|render)$/.test(name) || name === 'desktop/node_modules')) continue;
      if (entry.isSymbolicLink() || entry.isDirectory() && /\.app$/i.test(entry.name) || entry.isFile() && EXECUTABLE.test(entry.name)) bad.push(name);
      else if (entry.isDirectory()) walk(path.join(dir, entry.name), name);
    }
  }
  walk(root);
  assert.deepEqual(bad, [], 'TakeLoop ships source and uses installed Node/browser/ffmpeg executables; do not ship compiled helpers');
});

// A committed file never carries a personal local path (a developer's own project folder or user profile). Generic
// placeholders (C:\Users\me, /home/me,%USERPROFILE%, <name>) and the product default Documents/TakeLoop are fine.
export const PERSONAL_PATH = /\b[A-Za-z]:[\\/]+personal[\\/]|\b[A-Za-z]:[\\/]+Users[\\/]+(?!(?:me|u|you|user|username|name|Public|Default|runneradmin)\b|[<%$*.{])[A-Za-z0-9._-]+|\/(?:home|Users)\/(?!(?:me|u|you|user|username|name|runner|Shared)\b|[<$*.{])[A-Za-z][A-Za-z0-9._-]*\//;
const TEXT = /\.(md|js|mjs|cjs|json|html|css|txt|cmd|ps1|sh|yml|yaml|toml|svg)$/i;

test('the personal-path check catches a real profile path and lets placeholders through', () => {
  // samples are joined at run time so this file itself never holds one of the paths it forbids
  const win = (...p) => p.join('\\'), nix = (...p) => p.join('/');
  for (const s of [win('D:', 'personal', 'projects', 'x'), win('C:', 'Users', 'alice', 'film'), nix('c:', 'Users', 'bob.smith', 'x'), nix('', 'home', 'carol', 'work', ''), nix('', 'Users', 'dave', 'Documents', '')]) assert.match(s, PERSONAL_PATH, s);
  for (const s of [win('C:', 'Users', 'me', 'film'), '/home/me/x.mp4', '/Users/me/Documents/TakeLoop', win('C:', 'Users', '<name>', 'x'), win('%USERPROFILE%', 'Documents', 'TakeLoop'), win('Documents', 'TakeLoop'), win('D:', 'Videos', 'TakeLoop')]) assert.doesNotMatch(s, PERSONAL_PATH, s);
});

test('no shipped text file contains a personal local path', () => {
  const bad = [];
  function walk(dir, relative = '') {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = relative ? relative + '/' + entry.name : entry.name;
      if ((!relative && LOCAL.has(entry.name)) || entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { if (!/^examples\/[^/]+\/render$/.test(name)) walk(path.join(dir, entry.name), name); continue; }
      if (!entry.isFile() || !TEXT.test(entry.name)) continue;
      fs.readFileSync(path.join(dir, entry.name), 'utf8').split(/\r?\n/).forEach((line, i) => { if (PERSONAL_PATH.test(line)) bad.push(`${name}:${i + 1}`); });
    }
  }
  walk(root);
  assert.deepEqual(bad, [], 'use neutral wording or a placeholder such as C:\\Users\\me instead of a real local path');
});
