// TakeLoop's names in one place. No imports, so platform.js, util.js, desktop/ and scripts/ can all read it.
// The browser UI has its own copy of what it shows (ui/brand.js): the UI never imports server/.
// Names TakeLoop still reads from the upstream project (films, environment) live in server/compat.js.
export const BRAND = Object.freeze({
  name: 'TakeLoop',
  slug: 'takeloop',                         // MCP server name, skill folder, rule markers, Linux config/autostart names
  toolPrefix: 'tl_',                        // agent tools: tl_live, tl_wait …
  envPrefix: 'TAKELOOP_',                   // TAKELOOP_PORT, TAKELOOP_DATA_DIR …
  port: 7810,                               // default local port (data/config.json "port" or TAKELOOP_PORT override it)
  filmDir: '.takeloop',                     // per film: notes, versions, plan, project.json
  projectFile: 'takeloop-project.json',     // visible project settings (a browser upload drops dot folders)
  workspaceFolder: 'TakeLoop',              // Documents/TakeLoop: films, outputs, sounds, archive
  guardFolder: 'TakeLoop',                  // Windows render-protection settings: %APPDATA%/TakeLoop
  macSupportFolder: 'TakeLoop',             // ~/Library/Application Support/TakeLoop
  desktopUserData: 'TakeLoop Desktop',      // Electron's own files (window place, cache)
  launchAgent: 'com.takeloop.hub',          // macOS login item
});
export const TOOL_NAMES = Object.freeze(['plan', 'ask', 'wait', 'live', 'notes', 'note_update', 'render', 'job', 'project', 'workspace', 'register_version', 'cleanup', 'finish', 'check', 'export', 'open', 'brand', 'template', 'batch', 'voice', 'sound', 'asset', 'share', 'share_import'].map(n => BRAND.toolPrefix + n));
export const envName = key => BRAND.envPrefix + key;   // envName('PORT') → 'TAKELOOP_PORT'
