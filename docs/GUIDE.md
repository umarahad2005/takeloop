# TakeLoop guide: from install to a posted video

This guide walks through one complete session with Claude Code: install, a first check without an agent, a film made with Claude, notes, a render, a second version, formats and the export. The short version is in the [README](../README.md#getting-started); every command here is the same on Windows, Linux and macOS unless a line says otherwise.

## 1. Before you start
You need Node.js 22 or newer, ffmpeg on PATH, a native Chrome, Chromium or Edge, and Claude Code (Codex and OpenCode work too). The README's [requirements table](../README.md#1-requirements) has the install command for each platform. Check:

```
node --version      # v22 or newer
ffmpeg -version
claude --version
```

Optional: `pip install faster-whisper` (Python 3.9+) to dictate notes on this computer, and `npx hyperframes --version` once (with `HYPERFRAMES_NO_TELEMETRY=1` and `DO_NOT_TRACK=1` set) for HyperFrames films.

## 2. Install
1. Put TakeLoop in a folder you keep (`git clone <repository URL> TakeLoop`, or unpack the ZIP), then `cd TakeLoop` and `npm ci`.
2. Look before you change anything:
   - Windows: `node scripts/install.mjs setup --dry-run --agents claude --desktop yes --auto-open yes --global-rule yes`
   - Linux / macOS: `bash setup.sh --dry-run --agents claude --desktop yes --auto-open yes --global-rule yes`

   The dry run lists what would happen: the workspace folders (`Documents/TakeLoop` with `films`, `outputs`, `sounds`, `archive`), the MCP server `takeloop` for Claude Code, the skill, the rule in `~/.claude/CLAUDE.md`, the hook in `~/.claude/settings.json`, the desktop window, shortcuts and the example film.
3. Run the same command without `--dry-run` (or double-click `SETUP.cmd` on Windows and answer the questions). What the four recommended flags do:
   - `--agents claude`: Claude Code gets the `tl_*` tools and the `takeloop` skill.
   - `--desktop yes`: TakeLoop gets its own window (Electron, about 100 MB) and, on Windows, a Start-menu entry.
   - `--auto-open yes`: every video Claude makes opens in TakeLoop by itself, and TakeLoop's Stop button can end Claude's turn.
   - `--global-rule yes`: Claude is told to show every video in TakeLoop for your review and to render only when you ask.
4. Close Claude Code sessions that were open and start a new one: the tools load when a session starts. `claude mcp list` shows `takeloop`.

## 3. A first check without an agent
Open TakeLoop (Desktop shortcut, Start menu, `open.cmd` or `./open.sh`). The Films page lists the example film.

![The Films page](screenshots/films.png)

Click *hello-film*: it plays in the live preview, straight from its code. Leave a note by clicking the picture, then press **Render…** → *Full film*. The Renders page shows the render; when it ends, `hello-film_v1.mp4` is in the film folder and in `outputs/<day>/`.

![The Renders page while a render runs](screenshots/renders.png)

## 4. A film with Claude
In a new Claude Code session, in any folder:

> Make a 10-second 9:16 teaser for my podcast in TakeLoop. Show me the plan first.

1. **The plan.** Claude writes the plan as scene cards and TakeLoop opens the film's **Plan** tab. Approve a scene, approve the whole plan, or press **Note** on a scene to ask for a change. Claude gets your answer at once, because it is waiting in `tl_wait`.

   ![The Plan tab](screenshots/plan.png)

2. **Questions.** When a choice is easier to make by looking (a colour, one of two takes), Claude asks in TakeLoop. Click the agent pill in the top bar to open the **agent drawer** and pick an answer; you can add a few words.

   ![The agent drawer with a question, the plan and Stop](screenshots/agent-drawer.png)

3. **The self-check.** Before it shows you the film, Claude can run `tl_check`. The **Check** chip on the Review tab opens the result; click an item with a time to jump there.

   ![The Check chip opened](screenshots/check.png)

4. **The live preview.** Claude opens the film with `tl_live`. Turn on **Safe zones** (S) and pick a platform to see where its buttons and captions cover the picture.

   ![The live preview with safe zones](screenshots/review-live.png)

## 5. Notes
- **Click** the picture to pin a note, or choose a tool first (Pen P, Arrow A, Box R, Circle E, Text T, Marker M) and draw. Type what is wrong and press Enter.
- **Dictate:** hold **D** (or the mic button) and talk; let go and the words are added to the note. A short tap starts and stops instead; Esc cancels.

  ![Dictating a note](screenshots/dictation.png)

- **Send:** press **Send to Claude (n)**. Claude receives every note with its time and frame pictures, fixes the code and marks each note fixed with a one-line reply; the preview reloads by itself. **Check fixes** walks you through each fixed note with before and after.
- **No notes?** Type in **Message to Claude**, or press **Looks good ✓**, **Render this** or **Continue**.

![A drawn note, the notes list and the quick answers](screenshots/notes.png)

If you need to interrupt Claude, press **Stop** (top bar or agent drawer) and confirm: Claude Code stops at its next step.

## 6. Render, compare, formats, export
- **Render:** say "render it" or press **Render this**. One render runs at a time, at low priority and with RAM protection.
- **Second version:** leave notes on the render, let Claude fix them, then ask for "only the changed parts": only the touched 2-second chunks are rendered again and `film_v2.mp4` is saved. **Watch only the changes** plays them.
- **Compare:** open v2 and choose *Compare with…* → v1. **Wipe** puts a handle over the picture; **Side by side**, **Difference** and **Changed only** are next to it.

  ![v1 and v2 compared with a wipe](screenshots/compare.png)

- **Formats:** ask Claude to make the film "also as 1:1 and 16:9". The live preview gets a format switcher; notes are kept per format, and each format renders to its own file (`film_square_v1.mp4`).

  ![The format switcher](screenshots/formats.png)

- **Export:** Film details → **Export…** (or "export it for Instagram and YouTube") writes a folder with one MP4 per platform, a cover, captions, a caption template and credits, ready to post.

  ![The Export pack dialog](screenshots/export.png)

## 7. Settings worth knowing
Settings → **Window** chooses where TakeLoop opens (desktop window or browser). **Optional parts on this computer** shows what TakeLoop found: ffmpeg, the render browser, HyperFrames, the desktop window. **Dictation** picks the engine, model and language. **Open new videos from Claude automatically** switches the auto-open hook off and on; **Show agent activity** controls the Now page.

![Settings: Window, optional parts and Dictation](screenshots/settings.png)

## 8. When something does not work
See [Troubleshooting](../README.md#troubleshooting) in the README. The most common one: the `tl_*` tools are missing in `/mcp` because the Claude Code session was started before setup; start a new session.
