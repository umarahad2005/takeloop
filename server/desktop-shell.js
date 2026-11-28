// Is TakeLoop's desktop window (Electron in <hub>/desktop/node_modules) installed? No imports from the rest of the
// server, so server/platform.js (shortcuts) and server/window.js (which window opens) can both use it.
import fs from 'node:fs';
import pathDefault from 'node:path';

export const DESKTOP_HELP = 'cd desktop && npm install && npm start (the first start downloads Electron), or run setup again with --desktop yes';
const isFile = f => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const readText = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

// The Electron program installed in <hub>/desktop/node_modules/electron. The electron package's own index.js says where
// it is (dist/<path.txt>), but requiring it downloads a missing binary synchronously, so its two files are read here.
export function desktopShell({ hubDir, exists = isFile, read = readText, path = pathDefault } = {}) {
  const dir = path.join(hubDir, 'desktop'), mainJs = path.join(dir, 'main.js'), pkg = path.join(dir, 'node_modules', 'electron');
  const out = { available: false, electronPath: null, mainJs, dir, reason: null };
  if (!exists(mainJs)) return { ...out, reason: 'This copy of TakeLoop has no desktop folder.' };
  if (!exists(path.join(pkg, 'package.json'))) return { ...out, reason: 'The desktop window is not installed: ' + DESKTOP_HELP + '.' };
  const rel = (read(path.join(pkg, 'path.txt')) || '').trim();
  const exe = rel && path.join(pkg, 'dist', rel);
  if (!exe || !exists(exe)) return { ...out, reason: 'Electron is installed but its program was not downloaded yet: run npm start once in the desktop folder (or run setup again with --desktop yes).' };
  return { ...out, available: true, electronPath: exe };
}

