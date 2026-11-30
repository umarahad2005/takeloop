// Machine-local settings in data/config.json. Created on first run (or by setup: scripts/init-config.mjs), so the same
// code works on any PC. Every folder TakeLoop writes to has a default inside one workspace folder (baseDir: films,
// outputs, sounds, archive; Documents\TakeLoop unless setup chose another) and can be changed in Settings
// or in data/config.json. See docs/MIGRATING.md for older installs.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, DESKTOP, DOCUMENTS, norm, readJson, writeJson } from './util.js';
import { BRAND } from './brand.js';
import { ENCODERS } from './encoders.js';
import { dictationSettings, DEFAULTS as DICTATION } from './dictate.js';
import { voiceSettings, DEFAULTS as VOICE } from './voice/settings.js';
import { soundSettings, SOUND_DEFAULTS, okSoundFolder } from './sound-settings.js';

const FILE = path.join(DATA_DIR, 'config.json');

// root types:
//   container : every sub-folder is a project (a "films" folder)
//   project   : the folder itself is one project
//   media     : finished videos lying around (an export folder)
const SKIP = new Set(['node_modules', '.git', '.claude', 'TakeLoop', '$RECYCLE.BIN']);

// the workspace: the base folder for everything TakeLoop creates by default. TAKELOOP_BASE_DIR (tests and test hubs
// point it at a scratch folder) → config.baseDir (chosen in setup) → Documents\TakeLoop. Installs from before baseDir
// existed have no key and keep Documents\TakeLoop; their explicit folders are kept anyway (see config()).
const okBase = b => typeof b === 'string' && path.isAbsolute(b) ? b : null;
export const DEFAULT_BASE = () => path.join(DOCUMENTS, BRAND.workspaceFolder);
export const baseDir = () => process.env.TAKELOOP_BASE_DIR || okBase(cfg ? cfg.baseDir : savedBase) || DEFAULT_BASE();
export const defaultFilmsDir = () => path.join(baseDir(), 'films');
// container sub-folders never listed as projects (helpers next to films) unless they have their own render script.
// Overridable with config.skipFolders.
export const DEFAULT_SKIP_FOLDERS = ['tools', 'fonts', 'test', 'render', 'videos', 'thumbnails', 'assets'];

function hasRenderCode(dir) {
  try { return fs.readdirSync(dir).some(f => /^(render\.(m?js|py)|anim_render\.\w+|manifest\.json|index\.html|.*\.snipp)$/i.test(f)); } catch { return false; }
}
function countMp4(dir) { try { return fs.readdirSync(dir).filter(f => /\.mp4$/i.test(f)).length; } catch { return 0; } }

// Desktop / Documents folders that look like video work: suggested in Settings, switched off until the user turns
// them on. The default films folder (Documents\TakeLoop\films) is a root from the start and is on.
export function discoverRoots() {
  const roots = [];
  const add = (p, type, enabled) => { if (fs.existsSync(p) && !roots.some(r => norm(r.path) === norm(p))) roots.push({ path: p, type, enabled }); };
  const lower = norm;
  for (const top of [DESKTOP, DOCUMENTS]) {
    let entries = []; try { entries = fs.readdirSync(top, { withFileTypes: true }); } catch { }
    for (const e of entries) {
      if (!e.isDirectory() || SKIP.has(e.name) || e.name.startsWith('.')) continue;
      const p = path.join(top, e.name), lp = lower(p);
      if (lp === lower(baseDir())) continue;
      // skip folders that are a root, sit inside one, or contain one
      if (roots.some(r => lower(r.path) === lp || lp.startsWith(lower(r.path) + path.sep) || lower(r.path).startsWith(lp + path.sep))) continue;
      if (fs.existsSync(path.join(p, 'server', 'hub.js'))) continue;   // a TakeLoop install
      if (hasRenderCode(p)) { add(p, 'project', false); continue; }
      let subs = []; try { subs = fs.readdirSync(p, { withFileTypes: true }).filter(s => s.isDirectory() && !SKIP.has(s.name)); } catch { }
      if (subs.filter(s => hasRenderCode(path.join(p, s.name))).length >= 2) add(p, 'container', false);
      else if (countMp4(p) >= 3) add(p, 'media', false);
    }
  }
  return roots;
}

// the workspace's sub-folders (setup creates them and a README.txt that says what each is for)
export const WORKSPACE_FOLDERS = { films: 'films', outputs: 'outputs', sounds: 'sounds', archive: 'archive' };
// every key but the roots (roots are found once, on the very first run)
export const DEFAULTS = (base = baseDir()) => ({
  port: BRAND.port,
  agentName: 'Claude',
  outputsDir: path.join(base, 'outputs'),
  soundLibDir: path.join(base, 'sounds'),
  archiveDir: path.join(base, 'archive'),
  studioDir: null,
  // HyperFrames runtime folder (the hyperframes package or its dist/), used only when no film install or npx-cache copy
  // is found (server/hyperframes.js locateRuntime)
  hyperframes: { runtimeDir: null },
  skipFolders: DEFAULT_SKIP_FOLDERS,
  maxParallelRenders: 1,
  secondRenderMinFreeMB: 8000,
  snapsMaxAgeDays: 14,
  tempMaxAgeDays: 14,
  bloatWarnRatio: 3,
  // render.encoder: auto | nvenc | amf | qsv | x264, passed to render scripts as TAKELOOP_ENCODER (server/encoders.js)
  render: { encoder: 'auto' },
  // the Now page reads the agents' own session files on this PC (server/activity.js); off = never touched
  agentActivity: true,
  // voice dictation of review notes (server/dictate.js): engine auto | local | browser | off, model, language, translate
  dictation: { ...DICTATION },
  // voice-overs (server/voice): default provider, default voice per language, word-timing model (no secrets here)
  voice: { ...VOICE, voices: {} },
  // where TakeLoop is shown (tl_live, open.cmd / open.sh, the shortcut): auto = its own desktop window when desktop/ has
  // Electron installed, else a browser app window; 'desktop' | 'browser' choose one (server/window.js)
  window: 'auto',
  // a video an agent made or changed opens in TakeLoop by itself (the Claude Code hook → POST /api/auto-open, server/autoopen.js)
  autoOpen: true,
  // where a film an agent session makes goes (server/session-dir.js): 'session' = a videos/ folder in the session's own
  // project folder (its git repo, else its working folder); 'workspace' = the workspace's films folder
  filmsLocation: 'session',
  sessionFilmsFolder: 'videos',
  // render leftovers (server/leftovers.js): ask about them by itself (a banner, nothing moves without a click), not below
  // autoCleanMinMB; render chunks of a film not rendered for chunkDays count as leftovers (janitor rule staleChunks)
  autoCleanPrompt: true,
  autoCleanMinMB: 500,
  chunkDays: 7,
  // sound (server/sound-sources.js, autosfx.js, soundmix.js): the local sound folders the Sounds page searches, whether
  // NC/ND licences may show (a non-commercial project), the default sound preset (a brand's sound.preset comes first)
  sound: { ...SOUND_DEFAULTS, localFolders: [] },
  // style memory (server/style-memory.js): closed notes → <workspace>/style-memory.json and STYLE.md; false = nothing recorded
  styleMemory: true,
});
function firstRoots() {
  const films = defaultFilmsDir();
  try { fs.mkdirSync(films, { recursive: true }); } catch { }
  return [{ path: films, type: 'container', enabled: true }, ...discoverRoots()];
}

let cfg = null, savedBase = null;
export function config() {
  if (cfg) return cfg;
  const saved = readJson(FILE, null);
  savedBase = saved && typeof saved === 'object' ? saved.baseDir : null;
  // an existing config keeps every value it has; keys it lacks get the defaults. Roots are never discovered again
  // for an existing config, so an older install keeps exactly its folders.
  cfg = { ...DEFAULTS(), roots: [], ...(saved || {}) };
  if (!saved) { cfg.roots = firstRoots(); if (!process.env.TAKELOOP_BASE_DIR) cfg.baseDir = baseDir(); }
  normalise(cfg, DEFAULTS().port);
  if (!saved) writeJson(FILE, cfg);
  return cfg;
}
// the shapes every route relies on (a "roots" that is not a list used to break every request until config.json was fixed by hand)
function normalise(c, port) {
  c.agentName = typeof c.agentName === 'string' && c.agentName.trim() ? c.agentName.trim().slice(0, 40) : 'Claude';
  c.roots = (Array.isArray(c.roots) ? c.roots : []).filter(r => r && typeof r.path === 'string' && r.path)
    .map(r => ({ ...r, type: ['container', 'project', 'media'].includes(r.type) ? r.type : 'container', enabled: r.enabled !== false }));
  c.port = /^\d{1,5}$/.test(String(c.port)) && +c.port > 0 && +c.port < 65536 ? +c.port : port;
  const r = c.render && typeof c.render === 'object' && !Array.isArray(c.render) ? c.render : {};
  c.render = { ...r, encoder: ENCODERS.includes(r.encoder) ? r.encoder : 'auto' };
  c.agentActivity = c.agentActivity !== false;
  c.window = ['auto', 'desktop', 'browser'].includes(c.window) ? c.window : 'auto';
  c.autoOpen = c.autoOpen !== false;
  c.filmsLocation = c.filmsLocation === 'workspace' ? 'workspace' : 'session';
  c.sessionFilmsFolder = typeof c.sessionFilmsFolder === 'string' && /^[\w][\w .-]{0,63}$/.test(c.sessionFilmsFolder.trim()) && !/^\.+$/.test(c.sessionFilmsFolder.trim()) ? c.sessionFilmsFolder.trim() : 'videos';
  const hf = c.hyperframes && typeof c.hyperframes === 'object' && !Array.isArray(c.hyperframes) ? c.hyperframes : {};
  c.hyperframes = { ...hf, runtimeDir: typeof hf.runtimeDir === 'string' && hf.runtimeDir.trim() ? hf.runtimeDir.trim() : null };
  c.dictation = dictationSettings(c.dictation);
  c.voice = voiceSettings(c.voice);
  c.sound = soundSettings(c.sound);
  c.autoCleanPrompt = c.autoCleanPrompt !== false;
  c.styleMemory = c.styleMemory !== false;
  const u = c.updates && typeof c.updates === 'object' && !Array.isArray(c.updates) ? c.updates : {};
  c.updates = { check: u.check !== false, auto: u.auto === true };   // server/updates.js
  c.chunkDays = Number.isFinite(+c.chunkDays) && +c.chunkDays >= 1 ? Math.min(365, Math.round(+c.chunkDays)) : 7;
  c.autoCleanMinMB = Number.isFinite(+c.autoCleanMinMB) && +c.autoCleanMinMB >= 0 ? Math.min(1e6, Math.round(+c.autoCleanMinMB)) : 500;
  return c;
}
export function saveConfig(patch) {
  const prev = config(); if (!patch || typeof patch !== 'object' || Array.isArray(patch)) patch = {};
  if ('roots' in patch && !Array.isArray(patch.roots)) { const { roots, ...rest } = patch; patch = rest; }   // not a list: keep the folders there are
  if ('baseDir' in patch) { const { baseDir: b, ...rest } = patch; patch = rest; }   // the workspace is chosen in setup only (it never moves folders)
  if (patch.render && typeof patch.render === 'object') patch = { ...patch, render: { ...prev.render, ...patch.render } };
  if (patch.dictation && typeof patch.dictation === 'object') patch = { ...patch, dictation: { ...prev.dictation, ...patch.dictation } };
  if (patch.updates && typeof patch.updates === 'object') patch = { ...patch, updates: { ...prev.updates, ...patch.updates } };
  if (patch.voice && typeof patch.voice === 'object') patch = { ...patch, voice: { ...prev.voice, ...patch.voice, voices: patch.voice.voices && typeof patch.voice.voices === 'object' ? { ...prev.voice.voices, ...patch.voice.voices } : prev.voice.voices } };
  if (patch.sound && typeof patch.sound === 'object') {
    // a folder Settings → Sound cannot keep is refused out loud (the stored list would silently drop it)
    const bad = (Array.isArray(patch.sound.localFolders) ? patch.sound.localFolders : []).filter(f => !okSoundFolder(f));
    if (bad.length) throw Object.assign(new Error(`Not a full folder path: ${bad.slice(0, 3).map(f => JSON.stringify(String(f).slice(0, 80))).join(', ')} (give an absolute path such as C:\\Sounds or /home/me/sounds)`), { code: 400 });
    patch = { ...patch, sound: { ...prev.sound, ...patch.sound } };
  }
  cfg = normalise({ ...prev, ...patch }, prev.port); writeJson(FILE, cfg); return cfg;
}
