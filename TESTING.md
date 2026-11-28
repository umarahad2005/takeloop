# Testing TakeLoop

Thanks for testing! This guide gets you from zero to a reviewed and rendered film in about 20 minutes.
TakeLoop is a local studio: your coding agent (Claude Code) writes a video as code, TakeLoop plays it live, you leave
notes on frames, and the agent fixes them while it waits for you. Renders happen only when you ask.

> Status: pre-release (v0.1 in progress). Windows 10/11 is the main platform; Linux and macOS should work but are less tested.

## 1. What you need

| Tool | Check | Install (Windows) |
|---|---|---|
| Node.js 22 or newer | `node -v` | `winget install -e --id OpenJS.NodeJS.LTS` |
| ffmpeg on PATH | `ffmpeg -version` | `winget install -e --id Gyan.FFmpeg` |
| Chrome or Edge | already installed on most PCs | — |
| Claude Code | `claude --version` | see claude.com/claude-code |
| Git | `git --version` | `winget install -e --id Git.Git` |
| HyperFrames (optional, for HyperFrames films) | `npx hyperframes --version` | running that command once caches it |

Linux: your distribution's `nodejs` (22+) and `ffmpeg` packages plus a native Chrome/Chromium. macOS: `brew install node ffmpeg` and Chrome.

## 2. Install

The repo is private: accept the GitHub invitation first, then:

```
git clone https://github.com/umarahad2005/takeloop.git
cd takeloop
npm ci
```

Preview what setup will do (changes nothing):

```
node scripts/install.mjs setup --dry-run --agents claude
```

Install (Windows: you can also double-click `SETUP.cmd`; Linux/macOS: `./setup.sh` with the same flags):

```
node scripts/install.mjs setup --yes --agents claude --global-rule yes --auto-open yes --startup no --shortcut yes --example yes --desktop no
```

- `--global-rule yes` + `--auto-open yes`: every video Claude makes opens in TakeLoop, and the **Stop** button works. They add a marked block to `~/.claude/CLAUDE.md` and a hook to `~/.claude/settings.json`; uninstall removes both. Use `no` to keep your Claude config untouched.
- `--desktop yes` (optional): TakeLoop opens in its own desktop window instead of a browser tab. Downloads Electron (about 100 MB).

This registers the `takeloop` MCP server in Claude Code, copies the `takeloop` skill, creates the workspace
`Documents/TakeLoop` (films, outputs, sounds, archive) and adds an example film. TakeLoop opens at
**http://127.0.0.1:7810**. It listens on your own computer only.

Keep the cloned folder: TakeLoop runs from it.

## 3. First check (no agent needed)

1. Open http://127.0.0.1:7810 (or run `open.cmd` / `./open.sh`). The **Films** page shows **Hello, TakeLoop**.
2. Click it. It plays in the **live preview** straight from its code. Space = play/pause, ← → = step a frame.
3. Click on the video, type a note, press Enter. Draw on the frame with the tools in the toolbar.
4. Press **S** to show platform safe zones (Instagram Reels, TikTok, Shorts…).
5. Press **Render…** → *Full film*. The queue renders 2-second chunks and saves `hello-film_v1.mp4` with sound.
6. Optional: on the Welcome panel or Films page, add the **HyperFrames example** too (needs HyperFrames, see step 1).

## 4. The real test: with Claude Code

Start a **new** Claude Code session (the `tl_*` tools only load in new sessions). Check with `/mcp` that `takeloop` is connected. Then try:

1. **"Make a 10-second HyperFrames test film in TakeLoop about coffee."**
   Expected: the agent creates a film in `Documents/TakeLoop/films`, runs `tl_check`, opens it with `tl_live`, and says it is waiting for your notes.
2. In TakeLoop, leave a note on a frame ("make the title bigger") and press **Send to agent**.
   Expected: the agent receives it right away, fixes the code, the preview reloads by itself, the note shows as fixed.
3. Ask a visual question: **"Give me two colour options to choose from in TakeLoop."** Expected: a question card with options in the agent drawer (agent pill in the film's top bar).
4. **"Render it."** Expected: one render through the queue, `<film>_v1.mp4` in the film folder and in `Documents/TakeLoop/outputs/<date>/`.
5. Leave another note on v1, let the agent fix it, then **"Render only the fixed parts."** Expected: only the touched chunks re-render; `_v2.mp4`. Open **Compare** to see v1 against v2.
6. Optional: **"Show me the plan first"** for a new film → scene cards on the **Plan** tab that you approve or comment on.

### Also worth trying

- **Dictate a note:** open a note on a frame, hold **D** (or click the mic) and speak. Works offline when `faster-whisper` is installed (Settings → Dictation shows what was found), otherwise the browser's speech recognition.
- **Talk to the agent without notes:** **Looks good**, **Render this** or a typed message reach a waiting agent even with 0 notes.
- **Stop:** while the agent works on a film, press **Stop** in the top bar or the agent drawer. The agent stops at its next step.
- **Big view:** the fullscreen button (or **F**) shows only the picture, with a small control bar that fades while playing.
- **Formats and export:** add a square or vertical format, then **Export** for a pack (videos, cover, captions).
- **Brands and templates:** the **Templates** page starts a film from a template; **Brands** holds colours, fonts and logo that the agent uses (`tl_brand`).
- **"Open TakeLoop"** in Claude: the agent calls `tl_open` and the TakeLoop window comes to the front.

## 5. What to report

Please open a GitHub issue (or send a message) with:
- what you did, what you expected, what happened;
- your OS, `node -v`, `ffmpeg -version` (first line), `npx hyperframes --version`;
- a screenshot, and the agent's last messages if the agent was involved.

Especially useful: setup problems, the agent not seeing the `tl_*` tools, notes not reaching the agent, wrong frames in note pictures, renders that fail or have no sound, anything confusing in the UI.

## 6. Update or remove

- Update: click **Update now** when TakeLoop shows *update available*, or double-click `TAKELOOP-UPDATE.cmd` (Linux/macOS: `./takeloop-update.sh`). It waits for renders, pulls, runs `npm ci` when needed and restarts TakeLoop. Then start a new Claude Code session.
- Uninstall: `node scripts/install.mjs uninstall --dry-run`, then the same without `--dry-run` (or `UNINSTALL.cmd` / `./uninstall.sh`). It removes TakeLoop's own entries only; your films stay.

## Known limits right now

- Batch films from a CSV / Sheet, voice-over and captions, and the sound library are the next phases.
- Sound in HyperFrames films comes from their `<audio>`/`<video>` clips; very complex mixes are untested.
- Safe-zone sizes are approximations of each platform's UI.
