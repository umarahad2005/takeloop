// Reading what VideoHub (the project TakeLoop is forked from) left behind, so its users can switch:
// - a film folder with .videohub/ and no .takeloop/ keeps its notes, versions, plan and settings there (filmMetaDir),
//   also when an empty or history-less .takeloop/ appears next to it;
//   new films get .takeloop/. A user's .videohub/ is never renamed or moved.
// - the render and test settings in LEGACY_ENV_KEYS are read under their VIDEOHUB_* name when the TAKELOOP_* one is
//   unset (applyLegacyEnv), and render scripts the queue starts get both names, because a film made with VideoHub's
//   template reads VIDEOHUB_JOB, VIDEOHUB_ENCODER …
// Names that pick an install, a port or a folder (PORT, DATA_DIR, BASE_DIR, DIR, HOME …) have no VideoHub fallback, so
// a leftover VIDEOHUB_PORT or VIDEOHUB_DATA_DIR never points TakeLoop's hub, tools or installer at VideoHub's. Installer,
// agent registration and Windows/macOS/Linux startup entries have none either: TakeLoop never claims a VideoHub
// install's MCP entry, skill, rule block or login item. Importing this module applies the environment fallback to
// process.env, so it is imported before anything reads TAKELOOP_* at load time.
import fs from 'node:fs';
import path from 'node:path';
import { BRAND } from './brand.js';

export const LEGACY = Object.freeze({ name: 'VideoHub', envPrefix: 'VIDEOHUB_', filmDir: '.videohub' });
// The upstream project's retired compiled render-protection helper (<install>/guard/*.exe, its C# source and a Windows
// Run value). TakeLoop never builds or ships it; update and windows-security.mjs only recognize it, never execute it.
export const RETIRED_HELPER = Object.freeze({
  exes: ['VideoHubAgent.exe', 'RenderGuard.exe'],
  exeName: /^(?:VideoHubAgent|RenderGuard)\.exe$/i,
  exeOrBackup: /^(?:VideoHubAgent|RenderGuard)(?:\.old)*\.exe$/i,   // also renamed copies: x.old.exe, x.old.old.exe
  source: 'RenderGuard.cs',
  runValue: 'RenderGuard',
});
export const FILM_DIRS = Object.freeze([BRAND.filmDir, LEGACY.filmDir]);
// regex source matching either per-film folder name, for the walkers' skip lists: new RegExp(`^${FILM_DIR_RE}$`, 'i')
export const FILM_DIR_RE = '\\.(?:takeloop|videohub)';
export const isFilmDirName = n => FILM_DIRS.includes(String(n).toLowerCase());

// The files that hold a film's history (notes, versions, plan, chat). A folder with none of them has no history to lose.
export const FILM_HISTORY_FILES = Object.freeze(['notes.json', 'notes-seq.json', 'versions.json', 'plan.json', 'inbox.json', 'questions.json', 'sound.json']);

// The folder holding a film's TakeLoop files: .takeloop when it exists, else an existing .videohub, else .takeloop.
// When both exist, .videohub stays in use while it holds the film's history and .takeloop holds none, so a .takeloop/
// made later (an agent writing .takeloop/project.json by hand) never hides a VideoHub film's notes, versions and plan.
export function filmMetaDir(filmPath, { exists = fs.existsSync } = {}) {
  const now = path.join(filmPath, BRAND.filmDir), old = path.join(filmPath, LEGACY.filmDir);
  const hasHistory = dir => FILM_HISTORY_FILES.some(f => exists(path.join(dir, f)));
  if (exists(now)) return exists(old) && !hasHistory(now) && hasHistory(old) ? old : now;
  return exists(old) ? old : now;
}

// The settings an older film's render script, or an older test setup, may give under the VIDEOHUB_* name. Never PORT,
// DATA_DIR, BASE_DIR, DIR or HOME: those would point TakeLoop at VideoHub's hub, data, workspace or install.
export const LEGACY_ENV_KEYS = Object.freeze(['JOB', 'ENCODER', 'ENCODER_ORDER', 'BROWSER', 'TRANSPORT', 'GUARD', 'JOBS', 'NO_WINDOW', 'IDLE_SEC']);

// TAKELOOP_X ← VIDEOHUB_X for each X in LEGACY_ENV_KEYS set only under the old name. Returns env (changed in place).
export function applyLegacyEnv(env = process.env) {
  for (const k of LEGACY_ENV_KEYS) {
    const old = LEGACY.envPrefix + k, name = BRAND.envPrefix + k;
    if (env[old] !== undefined && env[name] === undefined) env[name] = env[old];
  }
  return env;
}

// VIDEOHUB_X ← TAKELOOP_X for a render script's environment (older films' render.js reads the old names). The new
// name wins: call applyLegacyEnv first so a value given only under the old name is kept. Returns env (changed in place).
export function withLegacyEnv(env) {
  for (const k of Object.keys(env)) if (k.startsWith(BRAND.envPrefix)) env[LEGACY.envPrefix + k.slice(BRAND.envPrefix.length)] = env[k];
  return env;
}

// 'TAKELOOP_ENCODER' → 'VIDEOHUB_ENCODER'
export const legacyEnvName = name => name.startsWith(BRAND.envPrefix) ? LEGACY.envPrefix + name.slice(BRAND.envPrefix.length) : name;

applyLegacyEnv(process.env);
