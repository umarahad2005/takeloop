# Moving to this version

<!-- rebrand:keep-start (scripts/rebrand.mjs leaves this block alone) -->
## From VideoHub to TakeLoop
TakeLoop is a renamed fork of [VideoHub](https://github.com/TensaikunYT/Videohub) (MIT). Install it as a new program
(it does not update or remove a VideoHub install, and both can run side by side: VideoHub on port 7788, TakeLoop on 7810; just not on the same film at the same time).

| VideoHub | TakeLoop |
|---|---|
| `hub_live`, `hub_wait`, `hub_render` … (MCP server `videohub`) | `tl_live`, `tl_wait`, `tl_render` … (MCP server `takeloop`) |
| `VIDEOHUB_PORT`, `VIDEOHUB_DATA_DIR`, `VIDEOHUB_*` | `TAKELOOP_PORT`, `TAKELOOP_DATA_DIR`, `TAKELOOP_*`. The old port, data and workspace names are ignored, so TakeLoop never uses VideoHub's port or folders; the render settings (`VIDEOHUB_ENCODER`, `VIDEOHUB_BROWSER`, `VIDEOHUB_GUARD` …) are still read when the new name is unset |
| port 7788 | port 7810 |
| `<film>/.videohub/` | `<film>/.takeloop/` for new films; a film with only `.videohub/` keeps using it, never moved |
| `videohub-project.json` (in the bundled example) | `takeloop-project.json` (a film's settings live in `.videohub/project.json` or `.takeloop/project.json`, read as above) |
| `Documents/VideoHub` | `Documents/TakeLoop` |
| `%APPDATA%/RenderGuard` (render protection) | `%APPDATA%/TakeLoop` (fresh settings; VideoHub's are not shared) |
| `~/.config/videohub`, `~/Library/Application Support/VideoHub` | `~/.config/takeloop`, `~/Library/Application Support/TakeLoop` |
| skill `videohub`, Electron data `VideoHub Desktop` | skill `takeloop`, Electron data `TakeLoop Desktop` |

To bring your films over, add VideoHub's films folder in Settings → Watched folders (or move the film folders into
`Documents/TakeLoop/films`). Render scripts copied from VideoHub's template keep working: the queue passes both the
`TAKELOOP_*` and the `VIDEOHUB_*` variables. Start a new agent session so it loads the `tl_*` tools.

The sections below are VideoHub's own history from before the fork; the names in them are already TakeLoop's.
<!-- rebrand:keep-end -->

## From the previous English version
Update as usual (`UPDATE.cmd` / `node scripts/install.mjs update --target …` or `./update.sh --target …`); films, notes,
versions, the queue and settings carry over unchanged. Then start a new agent session so it loads the new skill.

- **One window.** A rail on the left replaces the top menu: Films (was Projects), Now, Skills, Renders,
  Cleanup (was Disk), Settings. A film opens as tabs: **Review**, **Plan**, **Files**, and *Film details* (the old
  project page). Old `#/…` links still open the same pages.
- **New pages.** *Now* shows what agent sessions and renders are doing; *Skills* lists the skills in your agents' skill
  folders; a film's *Files* tab groups its folder with sizes and leftovers.
- **New tools.** `tl_plan` (scene cards on the Plan tab), `tl_ask` (a question you answer by click in the agent
  drawer) and `tl_wait` (the agent waits for you instead of ending its turn). The skill and the optional review rule
  teach the loop plan → build → live preview → `tl_wait` → fix.
- **The channel.** **Send to agent** now delivers your notes straight to an agent waiting in `tl_wait`, so nothing
  has to be pasted. Each film keeps `plan.json`, `questions.json` and `inbox.json` in its `.takeloop` folder.
  **Copy as message** and `tl_notes` still work for older sessions.
- **Codex.** Setup and update can integrate Codex next to Claude Code and OpenCode: `--agents claude,codex,opencode`.
  Codex gets `[mcp_servers.takeloop]` in `~/.codex/config.toml` (with `tool_timeout_sec = 600`), the skill in
  `~/.codex/skills/takeloop` and the optional rule in `~/.codex/AGENTS.md`. Update refreshes the integrations that
  belong to this install; to add Codex to an existing install, run setup again with `--agents` including `codex`.
- **Agent activity.** The Now page reads the session files Claude Code and Codex already write on this computer
  (derived facts only, no prompt text, no tokens). It is on by default; **Settings → Show agent activity** turns it
  off, and then TakeLoop never reads the agents' folders. Skill use is indexed in `data/skill-usage.json`.
- **Desktop window.** An optional Electron window lives in `desktop/` (`npm install`, `npm start` there). The main
  install never downloads Electron.
- **Thumbnail Studio was removed** (its page, the `hub_thumb*` tools and its Settings folders); existing thumbnail
  folders and an old `thumbstudio` key in `config.json` are left on disk and ignored.

## From an older (Turkish) install
Older VideoHub builds (before the fork) were Turkish and had folder defaults for one particular PC. This version is English and its <!-- rebrand:keep -->
defaults live under `Documents\TakeLoop`. Nothing is lost when you switch, but a few settings should be written down
first so TakeLoop keeps using your current folders.

### What carries over by itself
- **Notes, versions, project settings** (`<project>\.takeloop\notes.json`, `versions.json`, `project.json`),
  `tweaks.json`, the render queue (`data\jobs.json`) and the agent history: old Turkish values (`açık`,
  `düzeltildi`, `hâlâ var`, `yapım`, `inceleme`, `onaylandı` …) are read as the English ones
  (`open`, `fixed`, `reopened`, `in-progress`, `review`, `approved` …) and saved in English the next time the
  file is written. The `tl_*` tools still accept the Turkish words.
- **Watched folders**: `data\config.json` → `roots` is kept exactly as it is (an existing config is never re-discovered).
- **Archive folder**: `archiveDir` is kept if it is in your config.
- **Sound edits** stored with the old range key (`aralık a–b`) still work; new ones are written as `range a–b`.

### What to set in `data\config.json` before or right after switching
Old builds derived these folders from a `Desktop\<your video folder>` when the key was missing. The new defaults are
under `Documents\TakeLoop`, so add the keys you want to keep (use your real paths; JSON needs double backslashes):

```json
{
  "outputsDir": "C:\\Users\\<you>\\Desktop\\<your video folder>\\ciktilar",
  "soundLibDir": "C:\\Users\\<you>\\Desktop\\<your video folder>\\sesler",
  "studioDir": "C:\\Users\\<you>\\Desktop\\<your video folder>\\motorlar\\3d-studyo",
  "skipFolders": ["tools", "fonts", "test", "tr", "stiller", "thumbnails", "ref_analiz", "render", "videos"]
}
```

- `outputsDir` — the global outputs folder (hard links of every render).
- `soundLibDir` — your sound library for "Add sound".
- `studioDir` — the 3D studio engine; needed for the ready-made sound effects and studio scenes.
- `skipFolders` — the old build skipped a fixed list of helper folder names inside container roots; put your own
  names here (the new default is `tools, fonts, test, render, videos, thumbnails, assets`).
All of these can also be set on the Settings page.

### Other changes to know about
- Script names: `KURULUM.cmd` → `SETUP.cmd`, `GUNCELLE.cmd` → `UPDATE.cmd`, `guncelle.ps1` → `update.ps1`.
  The installed skill (`~/.claude/skills/takeloop`) is replaced by the English one; setup asks before adding the
  review-before-render rule to `~/.claude/CLAUDE.md` (keep your own rule if you have one and answer "no").
- The first queue render of a project with no film yet is now `_v1` (it used to be `_v2`).
- A first render with no earlier film takes its sound from the film's own `audio/mix.wav` (it used to be silent
  without a `render.mux`).
- The "Send to Claude" message and `tl_notes` now tell Claude to render only when you ask for it, also for notes on
  rendered videos.
- Ready-made sound effects get English names (`whoosh fast`, `sparkle` …): the old Turkish-named files in
  `data\sfx-lib` stay usable; delete that folder to have them rebuilt with the new names.
- Render protection is built into the hub. Old history is still readable; no separate agent needs rebuilding.
