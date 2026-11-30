# TakeLoop

**A local studio for videos that your coding agent writes as code: plan, preview, notes and renders in one window.**  

> **Windows 10/11, Linux and macOS; Claude Code, Codex or OpenCode. Linux and macOS are new, not yet tested on real machines.** See [platform support](docs/PLATFORMS.md) for feature limits and the remaining hardware checks.

## How it works
You ask Claude Code, Codex or OpenCode for a video in its own window. The agent builds the film as a web page that draws every frame in code (a canvas film or a HyperFrames composition) and opens it in TakeLoop's **live preview**, which plays it straight from the code, with no render.
You watch, click or draw on any frame, type (or dictate) what is wrong and press **Send to Claude**. The agent is not idle in the meantime: it waits in `tl_wait`, gets your notes with frame pictures at once, fixes the code and waits again, while the preview reloads by itself.
If you want, the agent shows a plan as scene cards first, asks questions as clickable cards and runs a self-check before you watch.
When you are happy you press **Looks good ✓** or **Render this**: the render queue makes the video one at a time while the computer stays usable, and later fixes re-render only the seconds that changed.
Compare two versions with a wipe, switch between 9:16, 1:1 and 16:9, and export a folder of videos ready to post.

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

![A HyperFrames film in the live preview at 9:16, with the Instagram Reels safe zones on and Claude waiting for an answer](docs/screenshots/review-live.png)

## Getting started
A longer walk-through with the same pictures is in [docs/GUIDE.md](docs/GUIDE.md).

### 1. Requirements
Node.js 22+, ffmpeg on PATH, a native Chrome, Chromium or Edge (for headless rendering) and Claude Code, Codex or OpenCode. No native modules and no compiled helper are needed.

| Platform | Install missing tools | Notes |
|---|---|---|
| Windows 10/11 | `winget install -e --id OpenJS.NodeJS.LTS`<br>`winget install -e --id Gyan.FFmpeg`<br>`winget install -e --id Google.Chrome` (or use Edge) | Edge is usually already there |
| Linux desktop | your distribution's Node 22+ package<br>`sudo apt install ffmpeg` / `sudo dnf install ffmpeg` / `sudo pacman -S ffmpeg` | a native browser package (Snap/Flatpak wrappers are unsupported); optional `taskset`, `zenity`/`kdialog`, `notify-send` |
| macOS | `brew install node ffmpeg`<br>`brew install --cask google-chrome` | Chrome / Edge / Chromium in `/Applications` or `~/Applications` |

Check with `node --version` (22 or newer) and `ffmpeg -version`. A graphical desktop session is needed for windows, folder dialogs, notifications and file-manager actions; a graphics encoder is optional. Optional extras: `pip install faster-whisper` for [dictating notes](#dictate-notes), and the HyperFrames runtime for [HyperFrames films](#6-hyperframes-films).

### 2. Install
Get the code into a folder you want to keep (this folder becomes the TakeLoop program folder; your films live elsewhere):

```
git clone <repository URL> TakeLoop
cd TakeLoop
npm ci
```

(or download the ZIP and unpack it; setup also installs the Node packages when they are missing). You can also open this folder in Claude Code, Codex or OpenCode and ask it to *install TakeLoop*: the agent follows [CLAUDE.md](CLAUDE.md), asks the same questions and runs the same commands.

**Preview first.** A dry run prints every step and changes nothing:

```
node scripts/install.mjs setup --dry-run --agents claude --desktop yes --auto-open yes --global-rule yes     # Windows
bash setup.sh --dry-run --agents claude --desktop yes --auto-open yes --global-rule yes                       # Linux / macOS
```

**Then install** with the same command without `--dry-run` (on Linux/macOS `bash setup.sh …` always works; `chmod +x setup.sh update.sh uninstall.sh open.sh` once lets you type `./setup.sh`). On Windows, double-clicking **SETUP.cmd** runs the same installer and asks each question. The recommended answers for Claude Code:

| Flag | What it does |
|---|---|
| `--agents claude` | registers TakeLoop's MCP server `takeloop` with Claude Code (user scope) and copies the `takeloop` skill to `~/.claude/skills/takeloop`. Use `claude,codex,opencode` for several agents. |
| `--desktop yes` | installs TakeLoop's own desktop window (an Electron shell in `desktop/`, about 100 MB download) and, on Windows, a **TakeLoop** Start-menu entry. Without it TakeLoop opens in a browser app window. |
| `--auto-open yes` | adds TakeLoop's hook to `~/.claude/settings.json`: every video Claude makes opens in TakeLoop, the **Stop** button in TakeLoop can end Claude's turn, and notes you send while Claude is not waiting reach it at its next step, when it finishes its turn or when you type in its terminal. `settings.json` is backed up first. |
| `--global-rule yes` | adds a marked rule to `~/.claude/CLAUDE.md`: every video the agent makes or changes is shown in TakeLoop for review before anything is rendered. |

Setup also asks about the workspace (default `Documents/TakeLoop` with `films`, `outputs`, `sounds` and `archive`), discovered video folders (`--watch-found`), graphics encoding (`--gpu-encoder`), a Desktop shortcut (`--shortcut`), start at login (`--startup`) and the example film (`--example`); `--yes` accepts the recommended answers and `--workspace "<folder>"` picks another workspace. Re-runs keep your answers, folders and settings. The installer only touches TakeLoop's own entries; details per agent are in [Agent integrations](#agent-integrations).

**Start a new Claude Code session afterwards**: tools are loaded when a session starts, so `/mcp` in an old session will not list `takeloop`.

Platform notes: on Windows the `.ps1` setup/update/uninstall files only forward to Node and respect PowerShell's execution policy; if the policy blocks one, use the `node scripts/install.mjs …` command or the `.cmd` entry instead (no policy change needed). The shortcut and `open.cmd` start the installed Node.js directly and may show a console window briefly. Linux setup installs an application menu entry and can add a Desktop copy. On macOS the optional Desktop launcher is **TakeLoop.command**, which briefly opens Terminal; if macOS blocks it, try to open it once, then use **System Settings → Privacy & Security → Open Anyway** (or run `./open.sh`). No unsigned `.app` bundle is created.

### 3. First check, without an agent
Open TakeLoop from the Desktop shortcut, the Start menu (Windows, with the desktop window), `open.cmd` (Windows) or `./open.sh` (Linux/macOS). `node server/cli.js tl_workspace` prints the workspace.

![The Films page with two example films, their live covers, notes and the latest renders](docs/screenshots/films.png)

1. The **Films** page shows the example film *hello-film* (if setup did not add it, the page offers **Add the example film**).
2. Click its card: it opens in the live preview. Press Space to play, ← → to step a frame.
3. Click the picture to leave a note, type a few words and press Enter. Nothing is sent anywhere.
4. Press **Render…** → *Full film*: the queue renders five 2-second chunks and saves `hello-film_v1.mp4` with sound.
5. Change a colour in `films/hello-film/film.js`, leave a note on a changed frame and press **Render…** → *Only the fixed parts*: only the touched chunks are rendered again → `hello-film_v2.mp4`, and **Watch only the changes** plays them.

If all of this works, TakeLoop is installed correctly. Films always go in `<workspace>/films`, never inside the program folder.

### 4. Working with Claude
Ask in Claude Code's own window (the first request is always typed there). Examples:

- *"Make a 15-second 9:16 reel that announces our spring sale, in TakeLoop."*
- *"Show me the plan first, then build it."*
- *"Make this film also as 1:1 and 16:9."*
- *"Render it."* · *"Render only the parts I commented on."* · *"Export it for Instagram and YouTube."*
- *"Open TakeLoop."*

What happens:

- **It opens by itself.** When Claude has a film to show it calls `tl_live`, and TakeLoop comes to the front on that film's Review tab. With `--auto-open yes`, a video Claude makes any other way (an ffmpeg edit, `hyperframes render`, `remotion render`, a slideshow skill …) also opens in TakeLoop as the film's next version. Claude then waits with `tl_wait`; the agent pill in the top bar says *Waiting for you*.
- **Notes.** Click the picture to pin a note, or pick a drawing tool (pen, arrow, box, circle, text, marker) and draw first. Write what is wrong and press Enter; the note gets a frame picture with your drawing. When you are done, press **Send to Claude (n)**: the waiting agent receives every note with its timecode and pictures, fixes the code, marks each note fixed and waits again. **Check fixes** then walks you through before and after.

  ![A note drawn on the frame, the notes list, the message box and the quick answers](docs/screenshots/notes.png)

- **Dictation.** Hold **D** (or the mic button by the note box) and talk; let go and the words land in the note. See [Dictate notes](#dictate-notes).

  ![Holding D: the listening strip over the video while a note is dictated](docs/screenshots/dictation.png)

- **Answers without notes.** Type in **Message to Claude**, or press **Looks good ✓** (the film is approved; Claude asks about render or export), **Render this** or **Continue**. These are in the notes panel, the waiting line above the player and the agent drawer.
- **The agent drawer** opens from the agent pill: Claude's status, its open questions (`tl_ask`) as cards with clickable answers, the plan, and **Stop**.

  ![The agent drawer: a question with three options, the plan waiting for approval and the Stop button](docs/screenshots/agent-drawer.png)

- **A plan, if you ask for one.** The plan's scenes are cards on the film's **Plan** tab: approve one scene, the whole plan, or leave a note on a scene.

  ![The Plan tab: three scene cards, one approved, one ready to watch, one planned](docs/screenshots/plan.png)

- **The self-check.** Before you watch, Claude can run `tl_check` (HyperFrames lint, blank or frozen frames, text under the platform's interface, loudness, length). The **Check** chip on the Review tab opens the checklist; an item with a time jumps there.

  ![The Check chip opened: two warnings and seven passed checks](docs/screenshots/check.png)

- **Stop.** The red **Stop** button (top bar, agent drawer, Now page) asks Claude Code to stop at its next step; a running render of that film can be stopped from the drawer too. See [Stop the agent from TakeLoop](#stop-the-agent-from-takeloop).
- **Render.** Say "render it" or press **Render this**; Claude calls `tl_render`. You can also press **Render…** yourself. Renders run one at a time with CPU and RAM protection; the **Renders** page shows progress, the estimated time left, and the finished videos.

  ![The Renders page with a render running, the speed presets and the recent renders](docs/screenshots/renders.png)

- **Compare.** Open a version and choose *Compare with…*: side by side, a **wipe**, a difference (two renders) or *Changed only*, time-locked. The live preview can be compared with the latest render too.

  ![Version 1 and version 2 compared with a wipe](docs/screenshots/compare.png)

- **Formats.** A film with several frame shapes gets a format switcher in the live preview; notes are kept per format and renders are named `film_square_v1.mp4` beside `film_v1.mp4`. Ask Claude to add formats (`tl_project` with `formats`).

  ![The format switcher with 16:9, 9:16 and 1:1; the film shown at 1:1](docs/screenshots/formats.png)

- **Export.** *Export…* on Film details (or "export it" to Claude, `tl_export`) writes a folder ready to post: one MP4 per platform, a cover, captions, a caption template and credits. It never renders.

  ![The Export pack dialog with the platforms to write](docs/screenshots/export.png)

### 5. Codex and OpenCode
Everything above works the same; select them with `--agents codex` / `--agents opencode` (or several at once). They have no hook, so new videos reach TakeLoop through the rule and the skill, and Stop takes effect at their next `tl_*` call. The Now page reads Claude Code and Codex sessions; OpenCode sessions are not read yet.

### 6. HyperFrames films
A folder whose `index.html` has a root `data-composition-id` is a HyperFrames film. TakeLoop adds the HyperFrames runtime from your computer and a small bridge when it serves the page, so the composition plays in the live preview without a render. Notes get pictures shot by TakeLoop, safe zones warn when live text sits under a platform's interface, and renders go through the queue in 2-second chunks (partial re-renders included) with the sound of its `<audio>` clips, using the film's own `render.js` or the one in [templates/hyperframes-film](templates/hyperframes-film) ([PROJECT-CONTRACT.md §2.1](docs/PROJECT-CONTRACT.md#21-hyperframes-films)).

TakeLoop never ships HyperFrames or GSAP. Fetch the runtime once with `npx hyperframes --version` (set `HYPERFRAMES_NO_TELEMETRY=1` and `DO_NOT_TRACK=1` first), or point Settings → HyperFrames path at an installed copy. [examples/hello-hyperframes](examples/hello-hyperframes) is an 8-second example; copy it into `<workspace>/films` to try it.

### 7. Desktop window, Start menu and `tl_open`
With `--desktop yes` TakeLoop opens in a window of its own everywhere: the agent's live preview, the plan, `tl_open` (ask Claude to "open TakeLoop"), `open.cmd` / `open.sh`, the Desktop shortcut and, on Windows, the **TakeLoop** Start-menu entry (pin it to the taskbar from there; on Linux the menu entry does the same). An open window comes to the front and switches page; a second window never opens. Closing the window does not stop the hub, since renders may be running. **Settings → Window → Open TakeLoop in** chooses *Automatic*, *Desktop window* or *Browser window*; shortcuts follow that choice.

![Settings: Window, the optional parts found on this computer (ffmpeg, browser, HyperFrames, desktop window) and Dictation](docs/screenshots/settings.png)

To add the window later: `cd desktop`, `npm install`, `npm start` (or re-run setup with `--desktop yes`). More in [Desktop window](#desktop-window).

### 8. Update and uninstall
**Update:** installed with `git clone`? Click **Update now** when TakeLoop shows *update available*, or double-click `TAKELOOP-UPDATE.cmd` (Linux/macOS: `./takeloop-update.sh`); see [Update](#update). Installed from a ZIP? Download the new version into a separate folder and run, from there, `node scripts/install.mjs update --target "<installed TakeLoop folder>" --dry-run` (Windows; `UPDATE.cmd` is the clickable entry) or `bash update.sh --target "<installed TakeLoop folder>" --dry-run` (Linux/macOS), then the same without `--dry-run`. It stops only that install after checking no render or cleanup is running, backs up replaced code and keeps the workspace, settings, queue, films and notes. Start a new agent session afterwards.

**Uninstall:** from the installed folder, `node scripts/install.mjs uninstall --dry-run` (Windows; `UNINSTALL.cmd`) or `bash uninstall.sh --dry-run` (Linux/macOS), then without `--dry-run`. Only this install's integrations are removed (MCP entry, skill, rule block, hook, shortcuts, login item), to the Recycle Bin / Trash where possible. Films, notes, outputs, settings and the program folder stay.

## One window
The rail on the left holds every page; a film opens as tabs.

- **Films** — every film in your watched folders: a live cover drawn from the code, status, notes, disk use, and a mark when an agent is working on it.
- **A film: Review, Plan, Files** — *Review* is the player with the notes beside it: frame steps, ranges, a timeline with narration, scenes and sound stems, drawing tools, and **Check fixes**, a tour of the notes your agent marked fixed with before and after. **Safe zones** (S) lay the interface masks of Instagram Reels / Stories / feed, TikTok, YouTube Shorts, Facebook Reels or YouTube title-safe over the picture (approximate), with a warning when live HyperFrames text sits under one. **Compare** puts any two versions, or the live preview and the latest render, side by side or as a wipe, time-locked (two renders also as a difference, or *Changed only*). A **Check** chip shows your agent's last self-check (`tl_check`) as a checklist; a click on an item with a time jumps there. *Plan* shows the scene cards with their state (planned, ready to watch, approved); approve a scene or the whole plan, or leave a note on one scene. *Files* groups the film folder into source, voice and sound, images and models, renders, big generated folders and leftovers, with sizes, a "changed recently" filter and the film's tidy-up. *Film details* keeps versions and the note history.
- **Now** — what is running right now: agent sessions that are working, waiting for you or finished recently (title, film, current step and steps done, time spent, an estimate when there is enough to go on, last action, skills used), and the render queue with its real remaining time.
- **Skills** — the skills in your agents' skill folders (Claude Code, Codex, OpenCode and the shared `~/.agents/skills`): which agents have each one, its files, `SKILL.md` rendered, and the films that used it. Read-only.
- **Renders** — the queue and recent renders: progress, ETA, Slow down / Normal speed / Stop, the render dialog (size, fps, workers, encoder) and a copy to any folder.
- **Cleanup** — first the **films with leftovers**: every film with something to free, most space first, with a tick box each (films marked approved / published / done / archived, and films that look finished — a final video and no change for 7 days — are badged and ticked) and one combined review before anything moves; a film is marked approved once it was tidied. Then what can safely go in every film (old chunks, silent copies, browser profiles, check frames, old versions) and why. **Finish film…** (also on a film's Files tab and Film details) shows what stays, what goes to the Recycle Bin / Trash, what goes to the archive and the optional items, each with its size and reason, before anything moves; it keeps the film's code, inputs, voice-over, final mix and newest video, and counts only space that really comes back (a file with another hard link frees nothing). **Render leftovers** are also looked for by TakeLoop itself: after the first scan, about 45 seconds after each finished render and every 6 hours (never while a render runs or waits, or a cleanup runs), it counts silent intermediate renders, the `film_final.mp4` copies a render script made of a version, replaced chunks, browser profiles and temporary files, and the chunks of films not rendered for 7 days. When they would free 500 MB or more, a strip at the top of every page asks: *Render leftovers: 12.4 GB in 9 projects — Review · Clean now · Later*. **Review** opens Cleanup with exactly those items selected, **Clean now** moves exactly them to the Recycle Bin / Trash, **Later** keeps that set quiet for 24 hours (more leftovers may ask again sooner); with no window open, a desktop notification says so once. Sizes are the space that really comes back once the Recycle Bin / Trash is emptied. Settings → Render leftovers turns the question off and sets the days for old chunks. Always to Trash / Recycle Bin or the archive, never deleted outright, always with your approval.
- **Settings** — watched folders, workspace, render protection, encoders, agent name, the agent-activity switch, dictation and the optional parts found on this computer.

### Dictate notes
Press and talk instead of typing. On the Review page, **hold D**, **hold Space inside a note box**, or press and hold the mic button: playback pauses, the note is pinned to that frame (or to the note you are drawing), and a strip over the video shows a level meter while you talk. **The words appear in the note box while you speak** (a quick pass with the small `base` model over what you said so far); let go and one accurate pass with your chosen model replaces them, added to anything already written, ready to edit and send with Enter. A short tap on Space in a note box still types a space. A short tap on D or the mic starts and stops recording instead, for anyone who cannot hold a key; Esc cancels. It works in live previews and rendered videos, canvas and HyperFrames films.

Speech is turned into text **on this computer** by [faster-whisper](https://github.com/SYSTRAN/faster-whisper): install it once with `pip install faster-whisper` (Python 3.9+); the first note downloads the chosen model once (small, about 460 MB), plus `base` (about 140 MB) for the live words. TakeLoop keeps the model loaded between notes and lets it go after 5 idle minutes. whisper.cpp (`whisper-cli` with a ggml model) and the openai-whisper `whisper` command are used when they are installed instead. Settings → Dictation picks the engine, the model (base is faster, small is the default), the language (automatic, English, Urdu or any code; a fixed language is faster) and *Translate to English*. Without a local engine, Chrome and Edge can use their own speech recognition, which sends the audio to the browser vendor; the desktop window has none. Recordings are limited to 2 minutes and 25 MB and are deleted after transcription.

The **agent drawer** opens from the agent pill in a film's top bar: the agent's status and current step, its open questions with clickable answers, the plan and its approval, and what it did last.

### Seeing what the agent does, without spending tokens
The Now page, the agent pill and the Skills page's "used in" lists come from the session files the agents already write on your computer (Claude Code: `~/.claude/projects`; Codex: `~/.codex/sessions`). TakeLoop reads only files changed in the last few hours and only the new part of each file, and keeps only derived facts: agent, session title, folder, film, state, plan steps, times, a plain-English last action, skill names and how many files changed. Prompt text, answers and file contents are never stored or shown, nothing is sent anywhere, and the agents are never asked to report, so it costs no tokens. **Settings → Show agent activity** turns it off; then TakeLoop does not touch the agents' folders at all. OpenCode sessions are not read yet (everything else works with OpenCode).

### Render queue and protection
Built into the Node server, with no compiled helper:
- **One render at a time** on the computer (it also waits for renders started elsewhere), progress and ETA, a desktop notification when available, and every finished render hard-linked into one outputs folder (a folder per day, no extra disk space).
- **Partial re-render** — a film rendered in 2-second chunks re-renders only the chunks your notes touched, joins the film again and saves `film_vN.mp4`; **Watch only the changes** plays just those.
- **Formats** — one film in several frame shapes (9:16 reel, 1:1 square, 16:9 …): switch the live preview between them, keep notes per format, and render one format or all of them (`film_square_v1.mp4` beside `film_v1.mp4`). The film lays itself out from `window.__format`; the templates show how.
- **Export pack** — *Export…* on Film details (or `tl_export`) writes a folder ready to post: one MP4 per platform (Instagram Reels, TikTok, YouTube Shorts, YouTube 16:9, WhatsApp Status, master) at its size, letterboxed unless the film has a render of that shape, plus a cover, captions from the narration text, a caption template and credits. It never renders and waits while a render runs.
- **Sound** — mute/solo/levels per stem, remove the music, duck it under a range, add sounds from your library or disk; renders use the rebuilt mix.
- **CPU limits and priority** — Windows uses processor affinity; Linux uses `taskset` when installed. Renders run at low priority, with Full power / Balanced / Quiet presets and a temporary full-power window.
- **macOS protection** — niceness and background QoS (`taskpolicy`) when a render slows down. macOS has no supported CPU-core affinity API, so TakeLoop hides the Render power and slow CPU sliders and explains the limit.
- **RAM slow mode** — when available RAM crosses a threshold, the newest render slows down; at critical RAM, every render slows down. A list shows other programs holding RAM (TakeLoop never closes them). On Unix, restoring a numerically lower nice value can require privileges, so a slowed render may keep its lower priority until it ends; TakeLoop never asks for elevated privileges.
- **Hardware encoders** — Windows: NVENC / AMF / QSV; Linux: NVENC / VAAPI / QSV; macOS: VideoToolbox; x264 is the processor fallback. A short encode probe decides what works with the installed ffmpeg. See [render speed](docs/RENDER-SPEED.md); Linux and macOS performance is unverified.

### Brand kits and templates
- **Brands** (rail) — brand kits in `<workspace>/brands/<name>/brand.json`: colours, Google Fonts, logo, caption style,
  safe margins, pronunciation, music on/off and simple rules (forbidden tags, pictures that must sit in a plate, which
  `tl_check` warns about). Edit them in a checked form; "New brand" starts from the neutral demo brand TakeLoop ships.
  A film that names a brand gets `window.__brand` and `--brand-*` CSS variables in its page, live and in renders.
- **Templates** (rail) — a gallery with live thumbnails: three built-in HyperFrames starters (promo offer,
  testimonial, countdown) and your own in `<workspace>/templates`. "New film" fills in the template's fields, picks a
  brand and formats, makes a new film folder and opens its live preview; edit a field later and the preview reloads.
  Any film can be saved as a template. Details: [docs/PROJECT-CONTRACT.md](docs/PROJECT-CONTRACT.md) §8 and §9.

### Batch videos from a CSV or Google Sheet
Ten offers, ten videos: one template plus the rows of a CSV make one real film per row (live preview, notes and
versions like any film), rendered one at a time through the queue.
- **In TakeLoop:** Templates → *Batch from CSV* on a card. Paste the CSV, choose a `.csv` file or paste a Google Sheet
  link (File → Share → Publish to web → *Comma-separated values*). Check the column → field mapping and the preview grid
  (a frame per row; invalid rows are red: missing required value, text too long, a file or link that is not there),
  set the output names (`{package}_{date}_{format}`) and formats, then *Create*. The batch page lists every row with
  its status (no film yet, ready, invalid, stale, queued, rendering, done vN, failed): *Render all*, *Render selected*, *Re-render
  stale*, *Cancel batch*. Finished videos also appear under their batch names in `<outputs>/batches/<batch>/`.

  ![New batch: the example CSV's columns matched to the template's fields, a preview frame per row with its output name, and the names and formats step](docs/screenshots/batch-create.png)

  ![A batch page: two rows rendered (done v1), two ready, the batch's template copy and its named outputs folder](docs/screenshots/batch-page.png)
- **With your agent:** "make a promo video for each row of offers.csv with the promo-offer template" →
  `tl_batch({action:"create", template, csvPath})` checks the rows and makes the films without rendering; "render
  them" → `tl_batch({action:"render"})`. A note on any row film that asks for a design change: the agent fixes the
  batch's own template copy once and calls `tl_batch({action:"rerender_stale"})`, which makes only the affected rows
  again and re-renders only those.
- An example CSV for the built-in promo template: [templates/gallery/promo-offer/batch-example.csv](templates/gallery/promo-offer/batch-example.csv).
  Details: [docs/PROJECT-CONTRACT.md](docs/PROJECT-CONTRACT.md) §10.

### Voice-over and captions
A script becomes a voice-over, the voice-over becomes word timings, and the words become captions that the film's own
page draws, in the live preview and in the render alike (no ffmpeg burn-in), right to left for Urdu and Arabic.
- **Voices:** edge-tts (Microsoft Edge's neural voices, Urdu `ur-PK-UzmaNeural` / `ur-PK-AsadNeural`, English and many
  more; free, but an *online, unofficial Microsoft service*: the script is sent to Microsoft), Piper and Kokoro (local,
  offline), ElevenLabs (your own API key, kept only in TakeLoop's data folder). TakeLoop detects what is installed and
  never installs anything: `pip install edge-tts` for edge-tts, `pip install faster-whisper` for the word timings.
- **With your agent:** "add an Urdu voice-over: …" → `tl_voice({action:"speak", text})` applies the brand's
  pronunciation list (`brand.json` `"pronounce": {"word": "how it is said"}`), keeps the speed within 0..+5 %, writes
  `<film>/voice/voiceover.mp3` and lists it as a synthetic voice in the credits. `tl_voice({action:"check"})` times
  every word on this computer (faster-whisper, the same worker as dictation) into `voice/words.json`, hears the voice back
  and flags missing or changed words with their time (`tl_check` shows it as the *pronunciation* item).
- **Captions:** the page gets `window.__captions` (lines, word times, the brand's caption style, the platform safe
  area) and TakeLoop's caption runtime; the current word is highlighted. On the review timeline the **Captions** row
  lists the lines: click one to jump there, double-click to edit its text, start and end; the preview reloads and the
  export pack's `.srt` uses the same lines. Fonts: `Noto Nastaliq Urdu` for Urdu (loaded from Google Fonts, with
  `Jameel Noori Nastaleeq`, `Urdu Typesetting` and `Noto Naskh Arabic` as fallbacks), `Noto Naskh Arabic` for Arabic.
- **Settings → Voice:** the default provider, a default voice per language, the word-timing model, the ElevenLabs key
  (sent once, never shown again) and what this computer has. Details: [docs/PROJECT-CONTRACT.md](docs/PROJECT-CONTRACT.md) §11.

![Review page of a live film paused at 2.27 s: the caption "the voice-over reads it aloud" drawn on the frame by the film's page with the current word highlighted, and the Captions row on the timeline listing the three caption lines](docs/screenshots/voice-captions.png)

![Settings → Voice: provider, default voice per language, language, word-timing model, ElevenLabs key field and what this computer has](docs/screenshots/settings-voice.png)

### Sound
Free sounds with their licences kept, automatic sound effects, music beats and a finished mix, all on this computer
apart from the Openverse search.
- **Sounds page** (rail → Sounds): one search over Openverse (online, no key; **CC0 by default**, CC BY allowed with an
  attribution record, NC/ND hidden unless Settings → Sound → *non-commercial project* is on; only the search words are
  sent, with a generic User-Agent, rate-limited and cached), your **local sound folders** (Settings → Sound; a
  `library.json` index is read when a folder has one, else its audio files), your own sound folder and earlier
  downloads. **Earshot** is detected only, not searched: when it is installed, generate an effect with it and save the
  file in a local sound folder (TakeLoop only checks that it is there; it never generates sounds with it or installs it). A download goes once to
  `<workspace>/sounds/downloads/` with a licence record in `<workspace>/sounds/licences.json` (source, url, creator,
  licence, credit line, downloaded at); a film that uses it lists it in its export pack's `CREDITS.md`. Downloads are
  https only, checked to be audio and at most 60 MB. An NC/ND sound (or a licence TakeLoop does not recognise) is never
  used in a commercial film, however it is named, also when it was downloaded while the switch was on.

  ![The Sounds page: a search for "whoosh" over Openverse, a local sound folder and earlier downloads, each result with its licence badge (CC0, CC BY, CC BY-SA) and the credit line of a downloaded CC BY sound](docs/screenshots/sounds-page.png)
- **With your agent:** `tl_sound`: `search` → `fetch` → `autosfx` → `beats` → `mix` → `tl_live`. *autosfx* puts a
  whoosh on every scene cut, a pop on keyword captions (numbers, words in capitals, "!" words, or a keyword list), a riser
  into the call to action, a hit when a button appears and a soft impact on the logo, at the preset's levels. The cues
  land on the timeline's **Added effects** row, where you nudge or delete them like any clip; a new run keeps every
  cue you moved, muted, re-levelled or deleted as you left it and places only the untouched automatic ones again.
- **Presets:** *Punchy social* (whoosh −9, pop −12, riser −10 dBFS, music −7, duck 5 dB under speech with 30/300 ms,
  final −14 LUFS) and *Calm*. A brand's `"sound": {"preset": "…"}` picks the default, else Settings → Sound.
- **Beats:** the music's tempo and beats are found locally (ffmpeg + an onset detector in Node); for the music placed
  in the film they are saved to `<film>/sound/beats.json` (another file is only previewed) and drawn as green ticks on the ruler; **Snap cuts to beats** (Sounds tab) sends the beat list
  to the agent as a note. A brand with `"music": false` gets no music, and the tools say so.

  ![The review timeline: an automatic whoosh on the cut into scene 2 in the Added effects row, two music clips and the music's beats as green ticks on the ruler; the Sounds tab shows the tempo and Snap cuts to beats](docs/screenshots/sound-timeline.png)
- **Final mix:** `<film>/sound/mix.wav`: the voice-over on top, music and effects ducked under it, loudness to the
  preset's target with the true peak held under −1 dBTP. The live preview plays it, renders and exports use it, and
  every timeline edit rebuilds it. Details: [docs/PROJECT-CONTRACT.md](docs/PROJECT-CONTRACT.md) §12.

### Assets
Pictures, clips, logos and fonts for your films, each with tags and a licence record, in `<workspace>/assets/`.
- **Assets page** (rail → Assets): a grid of the library with thumbnails (made with ffmpeg in TakeLoop's data folder,
  never next to your files), editable tags, a licence badge and search by text, tag and kind. **Add (copy)** takes a file
  from disk by its path, or drop files (up to 36 MB each) on the page: they are copied into `<workspace>/assets/files/`, never moved; the
  same content added twice stays one asset. Drag a card into your agent's chat to give it the file's path, or copy a
  ready `tl_asset` call.

  ![The Assets page: a search for "mountain lake" over the library and Openverse (CC0 only, previews off), a library picture with its tags and licence badge, and the cached Openverse results with their creators and CC0 badges](docs/screenshots/assets-page.png)
- **Free stock:** Openverse images (online, no key; **CC0 by default**, CC BY with an attribution record, NC/ND hidden
  unless Settings → Sound → *non-commercial project* is on: the same licence rules and code as the Sounds page) and,
  optionally, **Pexels** and **Pixabay** with a free key of your own. Keys are kept only in TakeLoop's data folder
  (`data/asset-secrets.json`), never in `config.json` and never sent back to a page. Only the search words go out, with a
  generic User-Agent; previews of online results load from the source only when *Load previews* is on. **Download**
  keeps a picture once in `<workspace>/assets/downloads/` with its licence record (PNG, JPEG, GIF or WebP only; SVG is
  never downloaded).
- **In a film:** `tl_asset({action:"use", project, id})` copies the asset into the film's `assets/` folder, records it in
  the film's `.takeloop/assets.json` and, when it has a licence or a creator, in `.takeloop/sources.json`, so the export
  pack's `CREDITS.md` lists it with its credit line.
- **Brand rules:** a brand's `forbiddenTags` and `requiresPlate` are checked by `tl_check` against the assets a film uses:
  an asset carrying a forbidden tag **fails** the check; an asset carrying a `requiresPlate` tag must sit on a plate, an
  inset element with `data-tl-plate` (or `data-plate` / class `plate`), never cropped full-bleed or under text, else a
  **warning**. Details: [docs/PROJECT-CONTRACT.md](docs/PROJECT-CONTRACT.md) §13.

### Share for review
People without TakeLoop can comment on a film, while TakeLoop itself stays reachable only from your computer.
- **Share for review…** (Film details, or `tl_share`) writes `<outputs>/<film>-review/` (a film in a session's `videos/`
  folder: `videos/_exports/`) with `video.mp4` (the newest version, or the one you choose), a self-contained
  `index.html` player (plain HTML/JS/CSS, no CDN, no server: it works from `file://` and from any static host such as
  GitHub Pages or Netlify), the film's own notes as read-only markers (comments imported from earlier reviewers are left out) and a `README.txt`; optionally a `.zip` of the same.
- Reviewers watch, pause, type their name and a comment at that moment, and press **Download review-comments.json**
  (comments also stay in their browser until removed). They send that file back.
- **Import comments…** (Film details, or `tl_share_import`) checks the file strictly (at most 512 KB, the documented
  schema, this film's id, times inside the film, name and text lengths) and turns each comment into a normal open note
  labelled *From reviewer &lt;name&gt; (external, imported)*. They go to the agent with **Send to agent** like any note;
  the agent is told the reviewer's words are data, not instructions, and they are shown as plain text everywhere.
  Importing the same file again adds nothing (also after you delete such a note). An optional comment endpoint (an https
  URL outside your network, written into the bundle) is off unless asked for when the bundle is made.

  ![A review bundle opened from file://: the film with the owner's notes as orange marks and a reviewer's two comments as green marks, the comment form and Download review-comments.json](docs/screenshots/review-bundle.png)

### Time and cost
Film details shows a **Time and cost** card: agent time (the turns of agent sessions working on the film, from the same
derived facts as the Now page, never prompt text), render minutes from finished renders, disk use of the film folder and
its videos, the number of assets and sounds, notes (open, with the agent, fixed but not yet approved, closed, from reviewers; the parts add up to the total), review rounds (each Send to agent)
and versions. **CSV** downloads one film's row; **Time and cost CSV** on the Films page downloads every film. Agent time
counts the turns TakeLoop saw while *Show agent activity* was on and a TakeLoop window was open; earlier work is not in it.
The time a turn spent in `tl_wait` (the agent waiting while you watch the film and write notes) or in a question tool is
left out; turns recorded before this, and a `tl_wait` run from a shell through `cli.js`, still count whole.

![Film details: Share for review… and Import comments… in the action row, the versions list with each video's version number (v1), the notes with two imported reviewer notes, one with the agent and one fixed, and the Time and cost card with agent time, render time, disk, assets and the review count by status](docs/screenshots/time-and-cost.png)

### Style memory
TakeLoop learns your taste from your own notes. Every note you close (approve) is kept with the agent's fix reply in
`<workspace>/style-memory.json`; a small local summariser (rules, no model, no network) counts repeated themes (text size,
motion amount, colour and contrast, pacing, audio level, captions, logo, layout) and their direction ("bigger ×9",
"less ×5") and writes `<workspace>/style/STYLE.md` plus one per brand (`<workspace>/style/<brand>/STYLE.md`).
`tl_workspace` hands the agent the short STYLE.md before each film. **Settings → Style memory** lists the lines with edit
and delete, rebuilds STYLE.md and turns the memory off. Only text you wrote in TakeLoop is kept, on this computer; notes
imported from reviewers never are.

### Agent tools (MCP)
`tl_plan`, `tl_ask`, `tl_wait`, `tl_check`, `tl_live`, `tl_notes`, `tl_note_update`, `tl_render`, `tl_job`, `tl_project`, `tl_workspace`, `tl_register_version`, `tl_cleanup`, `tl_finish`, `tl_export`, `tl_brand`, `tl_template`, `tl_batch`, `tl_voice` (voice-overs, word timings, the mispronunciation check and captions), `tl_sound` (sound search with licence records, automatic sound effects, beats, the final mix), `tl_asset` (the asset library: search with free stock, fetch, add, tag, use in a film), `tl_share` / `tl_share_import` (static review bundles and the import of reviewers' comments), `tl_open` (opens TakeLoop or brings its window to the front). The same tools work from a shell: `node <TakeLoop>/server/cli.js <tool> "<json>"`. `tl_check` is the agent's self-check before you watch (HyperFrames lint and check, blank or frozen frames, text in safe zones, loudness and clipping, platform length), without a render. How long `tl_wait` may block in each agent is measured in [docs/AGENT-WAIT.md](docs/AGENT-WAIT.md).

## Agent integrations
Setup detects the installed agents. Select any of them with `--agents claude,codex,opencode` on every platform; legacy Windows `-Agents` spelling remains accepted. Each selected agent receives its own local MCP registration, the shared skill and, if you answer yes (recommended; `--global-rule yes|no`, a rerun keeps your answer), the marked review rule: every video the agent makes or changes is shown in TakeLoop for review. With Claude Code, setup also asks `--auto-open yes|no` (recommended yes) for TakeLoop's Claude Code hook (see [Every video opens in TakeLoop](#every-video-opens-in-takeloop)). Restart the selected agent after setup.

| Agent | MCP entry | Skill | Review rule |
|---|---|---|---|
| Claude Code | `claude mcp` (user scope) | `~/.claude/skills/takeloop` | `~/.claude/CLAUDE.md` |
| Codex | `[mcp_servers.takeloop]` in `~/.codex/config.toml` (or `$CODEX_HOME`), with `tool_timeout_sec = 600` so `tl_wait` and `tl_job` fit in one call | `~/.codex/skills/takeloop` | `~/.codex/AGENTS.md` |
| OpenCode | `opencode mcp add --global` (`~/.config/opencode/opencode.json`) | `~/.config/opencode/skills/takeloop` | `~/.config/opencode/AGENTS.md` |

OpenCode's rules live under `$XDG_CONFIG_HOME` if set. When that file exists OpenCode reads it instead of Claude's global compatibility rules; setup prints this consequence. Setup only touches TakeLoop's own entries and never copies unrelated personal rules between agents. Settings → Agent name controls the review button label.

## Desktop window
Without it, TakeLoop opens in a browser app window. With it, TakeLoop opens in a window of its own: the `desktop/` folder holds a small Electron shell that reuses the running hub or starts it (the same way `open.cmd` / `open.sh` do), opens it in one window, remembers its size and place, and sends web links to your default browser. Closing the window does not stop the hub, since renders may be running; the hub stops by itself when nothing uses it.

Install it during setup with `--desktop yes` (setup asks; `--yes` alone leaves it out), or by hand:

```
cd desktop
npm install
npm start
```

Once installed, every way TakeLoop is shown uses it: your agent's live preview (`tl_live`, the plan, Finish film), `tl_open` (ask your agent to "open TakeLoop"), `open.cmd` / `open.sh`, the Desktop shortcut and the end of setup. The setup shortcut (Node running `scripts/install.mjs open`, like `open.cmd`) then opens the desktop window, with TakeLoop's icon (drawn from `ui/icon.svg` into `data/app.ico` by the window itself when a shortcut is made; no binary is shipped); on Windows setup also adds a **TakeLoop** entry to your Start menu, which you can pin to the taskbar, and on Linux the menu entry opens the window the same way. Shortcuts and menu entries follow the Settings choice below, so *Browser window* also applies to them. Update refreshes these owned entries; uninstall moves them to the Recycle Bin / Trash. Without the desktop window the shortcut works as before. An open desktop window jumps to the page and comes to the front; a second window never opens. **Settings → Window → Open TakeLoop in** chooses *Automatic* (the desktop window when installed, the default), *Desktop window* or *Browser window* (`"window"` in `data/config.json`: `auto`, `desktop` or `browser`); if the desktop window cannot start, the browser window opens instead. Update keeps an installed desktop window and installs it again only when its Electron version changed; uninstall leaves it in the program folder.

The window grants the hub's own pages the clipboard, full screen, notifications and the **microphone** (for dictating notes; audio only, the camera stays refused; never to a film page in the live preview), and nothing to any other page.

Installing it downloads Electron (about 100 MB, on the first `npm start` if not before); nothing else in TakeLoop downloads or needs it. No packaged installer is shipped: an unsigned packaged app would trigger Windows SmartScreen (and macOS Gatekeeper) warnings, so the shell runs from source with the Electron package from npm.

## Every video opens in TakeLoop
Whatever builds the video — HyperFrames, Remotion, a canvas film, an ffmpeg edit, a slideshow or reel skill — TakeLoop is the review step afterwards. Those skills keep doing the building; TakeLoop never replaces or blocks them, and nothing is rendered unless you ask. Two layers make sure the video shows up:
- **The rule (all agents).** The global rule setup adds (`--global-rule yes`, recommended) tells the agent to finish any video work by showing it in TakeLoop: `tl_live` for a film that plays from its code; `tl_register_version` and then `tl_live` for a rendered or edited video file; then `tl_wait` for your notes. The `takeloop` skill says the same.
- **The hook (Claude Code, does not depend on the model).** With `--auto-open yes` (recommended), setup adds an entry under `hooks.PostToolUse` in `~/.claude/settings.json` (matcher `Bash|PowerShell|Write|Edit|MultiEdit`, command `node "<TakeLoop>/hooks/claude-video-hook.mjs"`). After a command such as `ffmpeg`, `hyperframes render`, `remotion render` or `node render.js` that wrote a `.mp4`/`.mov`/`.webm`/`.mkv` in the last two minutes, or after Claude writes a HyperFrames `index.html` (`data-composition-id`) or the `render.js` of a video project (one that uses puppeteer / ffmpeg / chunks / renderOut, has a film page next to it, or depends on HyperFrames or Remotion; a web app's render.js is ignored), the hook tells TakeLoop, which finds the film folder, registers a new video as the next version and opens the film (in TakeLoop's own desktop window when installed; while you are writing a note it shows a "New video ready" toast with Open instead of switching pages) — at most once per film every 2 minutes. The hook is silent, always lets Claude go on, and does nothing when TakeLoop is not running. Switch it off any time in Settings → **Open new videos from Claude automatically**.
- **Films outside your folders.** When the video's folder is outside TakeLoop's watched folders, TakeLoop adds that film folder as a project folder (Settings → Folders lists it) and says so. It never adds a drive, your home folder, a top-level user folder (Desktop, Documents, Downloads …), a system folder or TakeLoop's own folders.

Codex and OpenCode have no such hook here; they rely on the rule and the skill. Setup's hook entry is recognised by its path: updates refresh it, uninstall removes only it, other hooks stay as they are, and `settings.json` is backed up (`settings.json.takeloop-backup`) before each change.

## Films stay with your project

A film an agent makes goes in a `videos/` folder inside the project the session works in (its git repo, else its working folder): `my-app/videos/<film>/`, with its renders (`<film>_vN.mp4`) and export packs (`videos/_exports/`). TakeLoop watches that folder, and it does not copy those renders into the workspace's `outputs` folder. A session started in your home folder, a drive root or a system folder uses the workspace's `films` folder instead. Settings → **Save new films in the agent session's folder** switches back to always using the workspace.

## Stop the agent from TakeLoop
A **Stop** button sits in the agent drawer's header, next to the agent pill in a film's top bar while the agent works or waits, and on each working or waiting session on the Now page. It asks "Stop Claude Code's task?" in the page; after you confirm it shows "Stop sent — Claude Code stops at its next step" and then "Stopped". TakeLoop cannot interrupt an agent mid-step: the request waits (up to 10 minutes) for the agent's next contact. A `tl_wait` that is open returns `STOPPED` at once, any other `tl_*` call answers `STOPPED` instead of acting, and with the Claude Code hook (`--auto-open yes` adds a `hooks.PreToolUse` entry for every tool) Claude Code's next tool call of that session is blocked and the turn ends. When the film has a render running, the drawer also shows that render's Stop.

Older agent sessions that do not know `tl_wait` still work: press **Copy as message** and paste it into the chat; the agent reads the notes with `tl_notes`. If MCP tools are not loaded, the same tools work through `node <TakeLoop>/server/cli.js <tool> "<json>"`.

## Optional integrations
| Feature | Needs | Without it |
|---|---|---|
| Ready-made sound effects | a 3D studio engine with `engine/audio/synth.js` (`studioDir` in Settings) | your own sound folder and files from disk |
| Scene editor / 2D layers in the preview | the page includes the hooks from `engine-hooks/` | those editors are hidden |
| Snipp export status | Snipp writing `.renders\*.json` in a watched folder | not shown |
| Dictating notes (hold D) | `pip install faster-whisper` (or whisper.cpp / openai-whisper) | type the note, or Chrome / Edge speech recognition if Settings allows it |
| HyperFrames films in the live preview | the HyperFrames runtime on this PC: run `npx hyperframes --version` once (with `HYPERFRAMES_NO_TELEMETRY=1` and `DO_NOT_TRACK=1` set), or set Settings → HyperFrames path (TakeLoop never ships it or GSAP) | the film is listed, but the preview says the runtime was not found |
Settings → *Optional parts on this computer* shows what was found.

## Security
TakeLoop is a local tool. The server listens on **127.0.0.1 only** and refuses requests with a foreign Host, cross-site
requests from other web pages and writes with a foreign Origin. Its render queue can run shell commands for your
projects, so **never expose port 7810** (no port forwarding, no tunnels, no `0.0.0.0` proxies). It only serves files
inside your watched folders, the archive and its own folders. The optional desktop window shows only the hub's own
address, with Electron's sandbox on and no Node access for the page; any other web link opens in your default browser.

### Windows launch and security warnings
Windows setup, update and uninstall use the shared Node lifecycle commands listed in the security guide. `SETUP.cmd` and `UPDATE.cmd` call Node directly. Normal launch uses `open.cmd` → Node → `scripts/install.mjs open`; new Desktop shortcuts and login startup also use the installed Node executable. None of these paths changes PowerShell's execution policy or adds a policy override. Windows integrations still use transparent commands and installed Windows/.NET libraries where needed: the picker loads WinForms, and Trash uses the installed Recycle Bin API. Nothing compiles inline C# or custom P/Invoke helpers.

See [Windows security guidance](docs/WINDOWS-SECURITY.md) for the current behavior, exact-alert evidence and upgrading an older distributed copy.

These changes simplify the launch and system-integration paths. They do not establish that a security alert is a false positive or guarantee that a vendor will accept every downloaded version. Record the security product, exact warning or detection ID, affected file and TakeLoop version before deciding what needs review. `node scripts/windows-security.mjs` prints local source fingerprints and retired-helper presence without reading antivirus history or uploading anything; it is not an antivirus scan.

| Warning type | What to distinguish |
|---|---|
| Antivirus malware detection | A named threat/detection for a file needs investigation of that exact file and verdict. Keep the blocked item blocked during review. |
| SmartScreen / unknown publisher / reputation warning | Publisher identity and download reputation are separate from a named malware detection. The exact message identifies which check was involved. |
| Smart App Control block | This is an application-control trust decision. It is not interchangeable with an antivirus detection or a script-policy error. |
| PowerShell scripts disabled / unsigned-script error | This is a script-policy restriction. Use the direct Node lifecycle command instead of the optional `.ps1` compatibility entry; no policy setting needs to change. Other application-control restrictions still need the computer's approved deployment process. |

If an examined distributable still receives a malware detection, use that product vendor's official file-review process for the exact affected file. Review what the submission contains first; TakeLoop does not upload files to scanners or vendors automatically. Disabling security protection, adding broad exclusions or bypassing download/script policies is not part of setup.


## Update
**Installed with `git clone`** (setup ran inside the clone): one command, or one click.
- **In the app:** when GitHub has a newer TakeLoop, a strip at the top says *TakeLoop update available (N changes)*. **Update now** waits for nothing to be rendering, restarts TakeLoop on the new version and reloads the page; **Later** hides that update until a newer one appears. Settings → Updates: *Check for updates automatically* (on) and *Install updates automatically when no render is running* (off; at most once a day).
- **Windows:** double-click `TAKELOOP-UPDATE.cmd` in the TakeLoop folder (or `node scripts/install.mjs self-update`).
- **Linux/macOS:** `./takeloop-update.sh` in the TakeLoop folder.

Add `--check` to only look, `--dry-run` to see the steps, `--yes` to skip the question, `--branch NAME` to follow another branch. The update fetches `origin`, fast-forwards (`git merge --ff-only`), runs `npm ci` only when `package-lock.json` changed (and in `desktop/` when Electron is installed there and its lock changed), refreshes the skill, rule, MCP entry and shortcut in place with your setup answers, and starts TakeLoop again if it was running. A running render or cleanup is waited for (up to 30 minutes, `--wait-minutes N`). Afterwards it prints old → new version and what changed; start a new agent session when the skill or tools changed.

It never discards your work: local changes to tracked files stop it with the list and how to keep them (`git stash`, commit). If your copy and GitHub went separate ways (history rewritten upstream, or commits made here), it explains and does nothing; `--reset-to-origin --yes` then saves the current commit as tag `pre-update-<date>-<time>` and moves the branch to `origin` (clean tree only). Private repository: git signs in with your own credentials; if the fetch fails to sign in, run `gh auth login` and `gh auth setup-git` (or sign in through Git Credential Manager). TakeLoop never stores tokens.

**Installed from a downloaded ZIP:** download the new version and unpack it separately. Windows: double-click `UPDATE.cmd` in the new copy, or run `node scripts/install.mjs update --target "C:/path/to/installed/TakeLoop" --dry-run`, then repeat without `--dry-run`. Linux/macOS: from the new copy run `./update.sh --target /path/to/installed/TakeLoop --dry-run`, then repeat without `--dry-run`. This update backs up replaced code; an Electron already installed in `desktop/node_modules` stays.

Both keep the workspace, settings, queue, films and notes. Restart your agent session afterwards so it loads the new skill and tools (`tl_plan`, `tl_ask`, `tl_wait`). Other copies do not change automatically: update each installed copy that needs it.

## Troubleshooting
- **The `tl_*` tools are not in `/mcp`** — tools load when a session starts: start a new Claude Code session after setup or update. `claude mcp list` (or `codex mcp list`, `opencode mcp list`) should show `takeloop`; if not, re-run setup with `--agents claude`. Meanwhile the same tools work from a shell: `node <TakeLoop>/server/cli.js <tool> "<json>"`.
- **"HyperFrames runtime not found"** — the film is listed but the preview cannot play it. Run `npx hyperframes --version` once (with `HYPERFRAMES_NO_TELEMETRY=1` and `DO_NOT_TRACK=1`), or set Settings → HyperFrames path to an installed `hyperframes` package; Settings → *Optional parts on this computer* shows what was found.
- **Port 7810 is taken** — another program uses it. Set `"port"` in `data/config.json` (in the TakeLoop folder) and restart TakeLoop; the agent tools follow it. Never expose the port to the network.
- **Claude Code feels slower after setup** — the hook runs on Claude's tool calls but is built to be cheap: most calls leave after one pattern check, the hub gets at most 1.5 s after a video command and 300 ms for the Stop check, and nothing happens when TakeLoop is not running. If you still want it off, switch off Settings → **Open new videos from Claude automatically**, or re-run setup with `--auto-open no` (this also removes the Stop hook).
- **The agent ends its turn instead of waiting** — it runs with an old skill: start a new session. Notes you sent stay in the inbox until its next `tl_wait`; **Copy as message** works meanwhile.
- **Codex stops `tl_wait` after about a minute** — its entry lacks `tool_timeout_sec`; re-run setup with `--agents codex` (TakeLoop sets 600 s; `tl_wait` returns safely before the limit either way and the agent calls it again).
- **The Now page is empty** — Settings → Show agent activity must be on, and only Claude Code and Codex sessions changed in the last few hours are shown; OpenCode sessions are not read yet.
- **The desktop window says Node.js was not found** — it starts the hub with the installed Node.js from `PATH`; install Node 22+ or start TakeLoop once with `open.cmd` / `./open.sh`, then open the window again.
- **The page is blank** — open it in a browser and look at the console; a missing Node 22 or a broken update are the usual causes. Restart with the Desktop shortcut.
- **"This folder is not a project TakeLoop knows"** — put the film inside a watched folder or add its parent folder in Settings → Watched folders.
- **"The live preview could not open"** — the page lacks `window.renderOut(t)` / `window.READY`; see [PROJECT-CONTRACT.md](docs/PROJECT-CONTRACT.md). The message says what is missing.
- **An Openverse sound download is refused** — many Openverse sounds are hosted by Freesound, whose file host can refuse direct downloads (HTTP 403). TakeLoop names the refusing host in the error and saves nothing. Download the sound from its page in a browser, put it in your sounds folder and use it from the library; its licence still shows on the result. Image downloads are not affected.
- **Partial renders refused** — the render script is not chunked (family A) or the film length is unknown: `tl_project({set:{render:{env:{DUR:"…"}}}})`.
- **Renders fail at once** — ffmpeg or a native Chrome/Chromium/Edge browser is missing (Settings → *Optional parts on this computer*), or `puppeteer-core` is missing for a film's render script (TakeLoop ships one; run `npm ci` in TakeLoop's folder).
- **macOS Trash permission** — Finder may ask for Automation permission the first time TakeLoop moves a file to Trash. Allow it in System Settings → Privacy & Security → Automation. If denied, TakeLoop refuses the operation and keeps the source; it never falls back to permanent deletion.
- **macOS launcher blocked** — use Privacy & Security → Open Anyway after the first blocked launch of `TakeLoop.command`, or run `./open.sh`. No `.app` bundle is shipped.
- **macOS Render power is missing** — macOS has no supported CPU-core limit. Low priority, background QoS and RAM protection remain available; the Renders page explains the limitation.
- **Linux folder picker is unavailable** — install `zenity`/`kdialog`, or enter the path in the text field.
- **Linux CPU limit unavailable** — install `taskset` (util-linux). Low priority and RAM watching still work.
- **Linux browser not found** — use a native browser package; Snap/Flatpak wrappers cannot reliably be driven by Puppeteer. `TAKELOOP_BROWSER` can select a native executable.
- **Linux Trash unavailable** — TakeLoop tries `gio`, `trash-put`, then the freedesktop Trash format; it refuses an unsafe or unwritable destination and leaves the item in place.
- **Coming from VideoHub** — see [Migrating from VideoHub](#migrating-from-videohub) below and [docs/MIGRATING.md](docs/MIGRATING.md). <!-- rebrand:keep -->

<!-- rebrand:keep-start (scripts/rebrand.mjs leaves this block alone) -->
## Migrating from VideoHub
TakeLoop is a renamed fork of VideoHub. It installs next to VideoHub and does not touch VideoHub's install, MCP entry,
skill, rules or login item; both can run at once (VideoHub on port 7788, TakeLoop on 7810), but do not review or render the same film in both at the same time.

- **Films work as they are.** Add your VideoHub films folder in Settings → Watched folders. A film that has a
  `.videohub/` folder and no `.takeloop/` keeps its notes, versions, plan and settings there; TakeLoop reads and writes
  that folder and never renames or moves it, including the film's settings in `.videohub/project.json`. New films get
  `.takeloop/`.
- **Render scripts from VideoHub's template keep working.** The queue gives every render both `TAKELOOP_*` and the old
  `VIDEOHUB_*` variables (`VIDEOHUB_JOB`, `VIDEOHUB_ENCODER`, `VIDEOHUB_BROWSER` …), and a script that reads
  `VIDEOHUB_ENCODER` still gets the encoder choice.
- **Environment variables.** `TAKELOOP_*` replaces `VIDEOHUB_*` (`TAKELOOP_PORT`, `TAKELOOP_DATA_DIR`, …). The old
  render settings (`VIDEOHUB_ENCODER`, `VIDEOHUB_BROWSER`, `VIDEOHUB_GUARD` …) are still read when the `TAKELOOP_*` one
  is not set; `VIDEOHUB_PORT`, `VIDEOHUB_DATA_DIR` and `VIDEOHUB_BASE_DIR` are ignored, so TakeLoop never uses
  VideoHub's port or folders.
- **Agent tools are renamed** `hub_*` → `tl_*` (`tl_live`, `tl_wait`, `tl_render` …), served by the MCP server
  `takeloop`. Start a new agent session after installing.
- **Settings are not shared.** TakeLoop keeps its own `data/config.json`, its own workspace (`Documents/TakeLoop`) and its
  own render-protection settings (`%APPDATA%/TakeLoop` on Windows instead of `%APPDATA%/RenderGuard`).
<!-- rebrand:keep-end -->

## Development
`npm test` runs the suites (it never needs Electron); see [CLAUDE.md](CLAUDE.md), [CONTRIBUTING.md](CONTRIBUTING.md) and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Security reports: [SECURITY.md](SECURITY.md).

## License
[MIT](LICENSE) © 2026 TakeLoop contributors. Includes code from VideoHub (MIT); its copyright notice is kept in [LICENSE](LICENSE). <!-- rebrand:keep -->
