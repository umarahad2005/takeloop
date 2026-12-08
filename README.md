# TakeLoop

**Review videos your coding agent writes as code, live from the code. Leave notes on the frame, and render once.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node 22+](https://img.shields.io/badge/node-%3E%3D22-339933.svg)](package.json)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6.svg)](docs/PLATFORMS.md)
[![Linux and macOS: untested](https://img.shields.io/badge/Linux%20%7C%20macOS-new%2C%20untested-lightgrey.svg)](docs/PLATFORMS.md)

When a coding agent makes a video as code, you usually see it only after a full render. If you spot one wrong frame, you describe it in chat, the agent changes the code and the whole film renders again.
TakeLoop plays canvas films and HyperFrames compositions live from their code as soon as the agent writes them (videos made any other way, such as a Remotion or ffmpeg render, open as versions for review). You click on the frame that is wrong, type a note and press **Send to agent**. The agent fixes the code through TakeLoop's MCP tools and the preview reloads by itself.
When you are happy, render once. Later fixes re-render only the 2-second chunks that changed.

![The Review page: a HyperFrames film playing live from its code at 9:16 with Instagram Reels safe zones, a note drawn on the frame, two open notes and Send to Claude](docs/screenshots/notes.png)

<p align="center"><img src="docs/media/demo.gif" alt="TakeLoop in 20 seconds: a note is typed on the wrong frame, sent to Claude, the code is fixed and the live preview updates without a render" width="800"></p>

<p align="center"><b>Watch the full 90-second promo:</b> <a href="https://github.com/umarahad2005/takeloop/releases/download/v0.1.0/takeloop-promo-16x9.mp4">16:9</a> · <a href="https://github.com/umarahad2005/takeloop/releases/download/v0.1.0/takeloop-promo-9x16.mp4">9:16 vertical</a> · <a href="https://github.com/umarahad2005/takeloop/releases/download/v0.1.0/takeloop-teaser-35s-9x16.mp4">35-second teaser</a></p>

TakeLoop is a local review studio and protected render queue for Claude Code, Codex and OpenCode. It runs on your computer, listens on `127.0.0.1` only, and works with Node 22+, ffmpeg and a Chrome, Chromium or Edge browser. **Windows 10/11 is the established platform. Linux and macOS support is new and not yet tested on real machines** (see [platform support](docs/PLATFORMS.md)).

## Why

| Without TakeLoop | With TakeLoop |
|---|---|
| The agent writes the video code, then you wait for a full render before you see anything. | The film plays in the live preview straight from its code. No render is needed to watch it. |
| You describe a problem in chat ("the third box around 4 seconds…"). | You click or draw on the exact frame. The note carries its timecode and a frame picture. |
| The agent stops after each answer and you prompt it again. | The agent waits in `tl_wait`, gets your notes at once, fixes them, marks each one fixed and waits again. |
| Every fix means rendering the whole film again. | The first render is split into 2-second chunks. A fix re-renders only the chunks your notes touched (`film_v2.mp4`), and **Watch only the changes** plays them. |
| A render can make the computer slow to use. | One render runs at a time at low priority, with CPU limits and RAM protection. |

<a id="getting-started"></a>

## Quick start

A longer walk-through with pictures is in the [guide](docs/GUIDE.md). Every option is described in the [reference](docs/REFERENCE.md#getting-started).

### 1. Requirements

- **Node.js 22+**, **ffmpeg** on PATH and a native **Chrome, Chromium or Edge** (for headless rendering).
- **Claude Code, Codex or OpenCode**.
- No native modules and no compiled helper are needed.

| Platform | Install missing tools |
|---|---|
| Windows 10/11 | `winget install -e --id OpenJS.NodeJS.LTS`, `winget install -e --id Gyan.FFmpeg`, `winget install -e --id Google.Chrome` (Edge is usually already installed) |
| Linux desktop | your distribution's Node 22+ package, `sudo apt install ffmpeg` / `sudo dnf install ffmpeg` / `sudo pacman -S ffmpeg`, and a native browser package (Snap/Flatpak wrappers are not supported) |
| macOS | `brew install node ffmpeg`, `brew install --cask google-chrome` |

Optional: `pip install faster-whisper` to dictate notes on your computer, and the HyperFrames runtime (`npx hyperframes --version` once) for [HyperFrames films](docs/REFERENCE.md#6-hyperframes-films).

### 2. Install

```
git clone https://github.com/umarahad2005/takeloop.git TakeLoop
cd TakeLoop
npm ci
```

Preview the setup first. A dry run prints every step and changes nothing:

```
node scripts/install.mjs setup --dry-run --agents claude --desktop yes --auto-open yes --global-rule yes   # Windows
bash setup.sh --dry-run --agents claude --desktop yes --auto-open yes --global-rule yes                     # Linux / macOS
```

Then run the same command without `--dry-run`. On Windows you can instead double-click **SETUP.cmd**, which asks each question. You can also open the folder in your agent and ask it to *install TakeLoop*: it follows [CLAUDE.md](CLAUDE.md).

| Flag | What it does |
|---|---|
| `--agents claude` | Registers the MCP server `takeloop` and the `takeloop` skill. Use `claude,codex,opencode` for several agents. |
| `--global-rule yes` | Adds a marked rule to the agent's global instructions: every video it makes or changes is shown in TakeLoop for review before anything is rendered. |
| `--auto-open yes` | Claude Code only. Adds TakeLoop's hook: new videos open in TakeLoop by themselves, and TakeLoop's **Stop** button can end Claude's turn. `settings.json` is backed up first. |
| `--desktop yes` | Optional. Installs TakeLoop's own Electron window (about 100 MB download). Without it, TakeLoop opens in a browser app window. |

Setup also asks about the workspace (default `Documents/TakeLoop`, with `films`, `outputs`, `sounds` and `archive`), shortcuts, start at login and the example film. Re-runs keep your answers. All flags: [reference](docs/REFERENCE.md#2-install).

**Start a new agent session afterwards.** Tools load when a session starts.

### 3. First check

Open TakeLoop from the Desktop shortcut, `open.cmd` (Windows) or `./open.sh` (Linux/macOS). Click the example film *hello-film*: it plays from its code. Click the picture to leave a note, then press **Render…** → *Full film*. Change a colour in `films/hello-film/film.js`, note the changed frame and choose **Render…** → *Only the fixed parts*: only the touched chunks render again and `hello-film_v2.mp4` is saved.

### 4. Ask your agent

In your agent's own window:

- *"Make a 15-second 9:16 reel that announces our spring sale, in TakeLoop."*
- *"Show me the plan first, then build it."*
- *"Make this film also as 1:1 and 16:9."*
- *"Render it."* · *"Render only the parts I commented on."* · *"Export it for Instagram and YouTube."*

## How it works with your agent

```mermaid
sequenceDiagram
    autonumber
    actor U as You
    participant A as Coding agent<br/>(Claude Code / Codex / OpenCode)
    participant T as TakeLoop hub<br/>127.0.0.1:7810
    participant F as Film folder
    participant Q as Render queue

    U->>A: "Make a 20 s reel about …" (typed in the agent's window)
    A->>T: tl_workspace
    T-->>A: films folder, outputs folder
    A->>F: build film from a template<br/>(HyperFrames index.html or canvas renderOut)
    opt you asked for a plan first
        A->>T: tl_plan (scene cards)
        U->>T: approve or comment a scene
    end
    A->>T: tl_check (lint, safe zones, loudness)
    A->>T: tl_live
    T->>U: live preview plays straight from the code (no render)
    A->>T: tl_wait (blocks, no tokens spent)
    U->>T: click or draw on a frame, write a note, Send to agent
    T-->>A: notes + frame pictures + narration at that moment
    A->>F: fix the code
    F-->>T: file changed → preview reloads by itself
    A->>T: tl_note_update (fixed, one-line reply)
    A->>T: tl_wait again
    Note over U,T: repeat until you are happy
    U->>A: "render it"
    A->>T: tl_render full
    T->>Q: one render at a time, CPU/RAM protected
    Q->>F: 2-second chunks → join → sound → film_v1.mp4
    U->>T: later notes on v1
    A->>T: tl_render partial (note ids)
    Q->>F: only the touched chunks → film_v2.mp4
```

The key tools (all 24 are listed in the [reference](docs/REFERENCE.md#agent-tools-mcp)):

| Tool | What the agent uses it for |
|---|---|
| `tl_workspace` | Where new films and outputs go, plus your style notes. |
| `tl_plan`, `tl_ask` | Show the plan as scene cards; ask a visual choice as clickable answers. |
| `tl_check` | Self-check before you watch: HyperFrames lint, blank or frozen frames, text under platform UI, loudness, length. |
| `tl_live` | Open the film in the live preview. |
| `tl_wait` | Wait for your notes, answers and approvals without spending tokens. |
| `tl_notes`, `tl_note_update` | Read notes; mark each one fixed with a one-line reply. |
| `tl_render`, `tl_job` | Queue a full or partial render; follow its progress. |
| `tl_register_version` | Add a video made another way (ffmpeg, `hyperframes render`, `remotion render`) as the film's next version. |
| `tl_export` | Write a folder ready to post: one MP4 per platform, cover, captions, credits. |

The same tools work from a shell: `node server/cli.js <tool> "<json>"`. You can also press **Looks good ✓**, **Render this** or **Continue**, or type a message, without writing notes. A red **Stop** button asks the agent to stop at its next step.

## Features

**Review**
- Live preview from code for canvas films (`window.renderOut(t)`) and HyperFrames compositions, with frame stepping, ranges and a timeline of scenes, narration and sound.
- Notes by click or drawing (pen, arrow, box, circle, text, marker), each with a frame picture; dictate notes by holding **D** (speech-to-text on your computer with faster-whisper).
- Platform safe zones (Instagram, TikTok, YouTube Shorts, Facebook Reels and more), **Check fixes** before/after tours, and version compare (side by side, wipe, difference, changed only).
- Plan tab with scene cards, an agent drawer with questions and status, and a Now page showing what agent sessions and renders are doing.

**Render**
- One render at a time, low priority, CPU limits (Windows affinity; Linux `taskset`; not available on macOS) and RAM slow mode.
- 2-second chunks and partial re-renders; hardware encoders where ffmpeg supports them (NVENC, AMF, QSV, VAAPI, VideoToolbox) with x264 as fallback.
- Formats: one film as 9:16, 1:1 and 16:9 with notes per format; an export pack per platform.

**Make**
- Brand kits (colours, fonts, logo, caption style, pronunciation, rules that `tl_check` enforces) and a template gallery.
- Batch videos from a CSV or a published Google Sheet: one film per row, rendered through the queue.
- Voice-over (edge-tts, Piper, Kokoro or ElevenLabs with your own key), word timings and page-drawn captions, including right-to-left Urdu and Arabic.
- Sound: Openverse search with licence records, local sound folders, automatic sound effects, beat detection and a final mix to a loudness target.
- An asset library with tags and licence records, with optional Pexels and Pixabay keys.

**Share and tidy**
- Static review bundles that people without TakeLoop open from a file or any static host; their comments import back as notes.
- Time and cost per film, style memory learned from your closed notes, and a cleanup that only moves files to the Recycle Bin / Trash or the archive, after you approve.

Every feature, with screenshots: [reference](docs/REFERENCE.md#one-window).

## Screenshots

<details>
<summary>Review, plan and agent</summary>

![A HyperFrames film in the live preview at 9:16, with the Instagram Reels safe zones on and Claude waiting for an answer](docs/screenshots/review-live.png)

![Holding D: the listening strip over the video while a note is dictated](docs/screenshots/dictation.png)

![The Plan tab: three scene cards, one approved, one ready to watch, one planned](docs/screenshots/plan.png)

![The agent drawer: a question with three options, the plan waiting for approval and the Stop button](docs/screenshots/agent-drawer.png)

![The Check chip opened: two warnings and seven passed checks](docs/screenshots/check.png)

![The Films page with two example films, their live covers, notes and the latest renders](docs/screenshots/films.png)

</details>

<details>
<summary>Render, compare, formats and export</summary>

![The Renders page with a render running, the speed presets and the recent renders](docs/screenshots/renders.png)

![Version 1 and version 2 compared with a wipe](docs/screenshots/compare.png)

![The format switcher with 16:9, 9:16 and 1:1; the film shown at 1:1](docs/screenshots/formats.png)

![The Export pack dialog with the platforms to write](docs/screenshots/export.png)

![Settings: Window, the optional parts found on this computer (ffmpeg, browser, HyperFrames, desktop window) and Dictation](docs/screenshots/settings.png)

</details>

<details>
<summary>Batches, voice, sound and assets</summary>

![New batch: the example CSV's columns matched to the template's fields, a preview frame per row with its output name, and the names and formats step](docs/screenshots/batch-create.png)

![A batch page: two rows rendered (done v1), two ready, the batch's template copy and its named outputs folder](docs/screenshots/batch-page.png)

![A live film with a caption drawn by the film's page, the current word highlighted, and the Captions row on the timeline](docs/screenshots/voice-captions.png)

![Settings → Voice: provider, default voice per language, word-timing model, ElevenLabs key field and what this computer has](docs/screenshots/settings-voice.png)

![The Sounds page: a search over Openverse, a local sound folder and earlier downloads, each result with its licence badge](docs/screenshots/sounds-page.png)

![The review timeline: an automatic whoosh on a scene cut, two music clips and the music's beats as green ticks on the ruler](docs/screenshots/sound-timeline.png)

![The Assets page: a library picture with its tags and licence badge, and cached Openverse results with their creators and CC0 badges](docs/screenshots/assets-page.png)

</details>

<details>
<summary>Sharing and time and cost</summary>

![A review bundle opened from file://: the owner's notes as orange marks, a reviewer's comments as green marks and the comment form](docs/screenshots/review-bundle.png)

![Film details: Share for review, Import comments, versions, notes with imported reviewer notes and the Time and cost card](docs/screenshots/time-and-cost.png)

</details>

## Platform status

| | Status |
|---|---|
| Windows 10/11 | Established. |
| Linux desktop | Implemented and covered by injected tests; real-machine checks pending. Optional `taskset`, `zenity`/`kdialog`, `notify-send`. |
| macOS | Implemented and covered by injected tests; real-machine checks pending. No CPU-core limit (priority, background QoS and RAM protection remain). The launcher is `TakeLoop.command`; no `.app` bundle. |
| Claude Code | MCP tools, skill, rule and hook (auto-open, Stop). |
| Codex, OpenCode | MCP tools, skill and rule; no hook. The Now page does not read OpenCode sessions yet. |

Details per feature: [docs/PLATFORMS.md](docs/PLATFORMS.md).

## Privacy and local-first

- The hub listens on `127.0.0.1` only and refuses foreign Host and cross-site requests. Never expose port 7810.
- Films, notes, renders and settings stay on your computer.
- The Now page reads your agents' local session files and keeps only derived facts, never prompt text. Settings → **Show agent activity** turns it off.
- TakeLoop sends no telemetry. Some optional features go online, for example: the update check against GitHub (Settings → Updates), Openverse, Pexels and Pixabay searches (only the search words are sent), edge-tts and ElevenLabs voices (the script is sent to that service), Google Fonts for brand kits and Urdu/Arabic captions, fetching a published Google Sheet for a batch, the browser speech fallback for dictation (audio goes to the browser vendor), and one-time downloads such as speech models, the HyperFrames runtime or Electron. Local alternatives exist for voices and dictation. Each feature's section in the [reference](docs/REFERENCE.md) says what it sends.
- Cleanup never hard-deletes: files go to the Recycle Bin / Trash or the archive after your approval.

More in [SECURITY.md](SECURITY.md) and the [reference](docs/REFERENCE.md#security).

## Troubleshooting

- **The `tl_*` tools are missing** — start a new agent session after setup or update. `claude mcp list` (or `codex mcp list`, `opencode mcp list`) should show `takeloop`.
- **"HyperFrames runtime not found"** — run `npx hyperframes --version` once, or set Settings → HyperFrames path.
- **Renders fail at once** — ffmpeg or a native browser is missing; Settings → *Optional parts on this computer* shows what was found.

All entries, including Linux and macOS: [reference](docs/REFERENCE.md#troubleshooting).

## Documentation

| Document | What is in it |
|---|---|
| [docs/GUIDE.md](docs/GUIDE.md) | One session from install to a posted video, with pictures. |
| [docs/REFERENCE.md](docs/REFERENCE.md) | The full manual: setup flags, every page and feature, agent integrations, desktop window, update, uninstall, troubleshooting. |
| [docs/PROJECT-CONTRACT.md](docs/PROJECT-CONTRACT.md) | What a film folder must contain: live preview, render scripts, formats, brands, templates, batches, voice, sound, assets. |
| [docs/PLATFORMS.md](docs/PLATFORMS.md) | Windows, Linux and macOS support per feature. |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Processes, code map and pitfalls for contributors. |
| [docs/RENDER-SPEED.md](docs/RENDER-SPEED.md) | Render pipeline and encoder details. |
| [docs/AGENT-WAIT.md](docs/AGENT-WAIT.md) | How long `tl_wait` may block in each agent. |
| [docs/WINDOWS-SECURITY.md](docs/WINDOWS-SECURITY.md) | Windows security warnings and what to collect. |
| [docs/MIGRATING.md](docs/MIGRATING.md) | Moving from VideoHub. <!-- rebrand:keep --> |
| [TESTING.md](TESTING.md) | A guide for testers. |

## Update and uninstall

- **Git clone:** click **Update now** when TakeLoop shows an update, or run `node scripts/install.mjs self-update` (`TAKELOOP-UPDATE.cmd`; `./takeloop-update.sh` on Linux/macOS). It never discards local changes.
- **ZIP download:** from the new copy, `node scripts/install.mjs update --target "<installed folder>" --dry-run` (`UPDATE.cmd`) or `bash update.sh --target "<installed folder>" --dry-run`, then without `--dry-run`.
- **Uninstall:** from the installed folder, `node scripts/install.mjs uninstall --dry-run` (`UNINSTALL.cmd`) or `bash uninstall.sh --dry-run`, then without `--dry-run`. Only TakeLoop's own integrations are removed; films, notes, outputs and settings stay.

Details: [reference](docs/REFERENCE.md#update).

## Contributing

Plain Node 22+ with ES modules, no build step and a vanilla-JS UI. `npm test` runs the suites on Windows, Linux and macOS in CI and never needs Electron, ffmpeg or a browser. Read [CONTRIBUTING.md](CONTRIBUTING.md), [CLAUDE.md](CLAUDE.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first. Linux and macOS reports from real machines are especially welcome. Security reports: [SECURITY.md](SECURITY.md).

Issues and pull requests: [github.com/umarahad2005/takeloop](https://github.com/umarahad2005/takeloop).

## License

[MIT](LICENSE) © 2026 TakeLoop contributors. Includes code from VideoHub (MIT); its copyright notice is kept in [LICENSE](LICENSE). <!-- rebrand:keep -->
