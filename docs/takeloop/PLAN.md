# TakeLoop — implementation plan (v2)

> **TakeLoop** — an open-source local studio where your coding agent makes videos as code, and you review them the
> way a director does: watch → note on the frame → agent fixes → next take.

Decisions so far (2026-11-26):

| Decision | Answer |
|---|---|
| Name | **TakeLoop**. Tool prefix `tl_`, env prefix `TAKELOOP_`, per-film folder `.takeloop/`, MCP server `takeloop`, default port **7810** |
| Audience | **General / open-source** (public GitHub repo, MIT) |
| Engine | **HyperFrames first**, VideoHub-style canvas films still supported |
| Priorities | Templates + batch, review quality, export + sharing, assets + sound, **free open-source sound/voice sources** |

Base: fork of [TensaikunYT/Videohub](https://github.com/TensaikunYT/Videohub) (MIT, ~19.7k lines, Node 22, no build step).

## Status (updated 2026-11-29)

Legend: ✅ done · 🔄 in progress · ⏸ waiting for a decision · ⬜ not started

| Phase | What | Status | Evidence |
|---|---|---|---|
| 0 | Import upstream, first commit, baseline tests | ✅ | commit `3f87dca`, tag `upstream-2026-11-21`; baseline 367/369 (2 upstream failures) |
| 0b | HyperFrames spike | ✅ PASS with conditions | commit `a1e6975`; [spike-hyperframes/REPORT.md](spike-hyperframes/REPORT.md) |
| 1 | Rebrand → TakeLoop, VideoHub compat, CI/CONTRIBUTING/SECURITY | ✅ | commit `7fce80d`; 382/382 tests; 3 review rounds, 12 issues fixed |
| 2 | Real install into Claude Code | ✅ installed from `86cb86f`; first real film test pending | clean install copy in a separate folder; MCP `takeloop` (user scope) connected; skill copied; workspace in the default location; no global rule / startup / shortcut |
| 3 | HyperFrames as a first-class film type | ✅ | Phase 3 commit; 466/466 tests; 3 review rounds (48 issues) + 8 small fixes |
| 4 | Review quality: safe zones, `tl_check`, version compare | ✅ | Phase 4 commit; 506 tests; 2 review rounds, 14 issues fixed; checklist chip on the Review tab |
| 5 | Export pack + multi-format | ✅ | Phase 5 commit; 538 tests; 2 review rounds (25 issues fixed) |
| 5a | Open in TakeLoop's own desktop window (Electron) whenever TakeLoop is shown | ✅ merged (`b574f41`, branch `feature/desktop-window`) | user request 2026-11-29 |
| 5b | Voice dictation for notes (hold a key, local faster-whisper; browser fallback) | ✅ merged (`e6bf8a3`, branch `feature/dictation`; key D) | user request 2026-11-29 |
| 5c | Fix: tell the waiting agent "Looks good" / "Render this" / a message without any notes (Send button was disabled at 0 notes) | ✅ merged (`7ef005e`, branch `fix/send-without-notes`; Looks good / Render this carry the viewed format) | user bug report 2026-11-29 |
| 5d | Every video Claude makes opens in TakeLoop (global rule + Claude Code PostToolUse hook + auto-add folders) | ✅ merged (`428ceb3`, branch `feature/auto-open`); after the merge: shows through the desktop window like /api/show (`b9dbe10`), a toast instead of a jump while a note is written (`83d2c21`), render.js only in real video projects (`203163e`), format from the file name (`b8aca92`) | user request 2026-11-29 |
| 5a+ | "Open TakeLoop" command (`tl_open`) + Start-menu/desktop "TakeLoop" app shortcut to the desktop window | ✅ merged (`b574f41`); the shortcuts and the Linux menu entry now run `install.mjs open`, so Settings → Window (Browser) applies to them too (`507d728`); real .lnk creation still to verify at install | user request 2026-11-29 |
| 5e | Stop button: stop a waiting or working agent (and its render) from the TakeLoop panel | ✅ merged (`428ceb3`, branch `feature/auto-open`) | user request 2026-11-29 |
| 5f | Flaky render fix: every headless browser (templates, examples, hfshot, check) gets its own temp profile folder, removed after; one relaunch | ✅ `7e67136` | "already running for …puppeteer_dev_chrome_profile" after 'Target closed' |
| 5g | Big view fix: fullscreen shows the stage only (real fullscreen button, end-frame clamp) + a fading control bar | ✅ merged (`fix/fullscreen-live`), bar in `1b21987` | user request 2026-11-29 |
| 5h | Update from GitHub: `TAKELOOP-UPDATE.cmd` / `takeloop-update.sh` / `install.mjs self-update` + in-app "update available" strip | ✅ merged (`50a6729`) | user request 2026-11-29 |
| → | **v0.1 public release** | ⬜ | — |
| 6 | Brand kits + templates | ✅ merged (`fa162c2`) | Brands + Templates pages, `tl_brand`, `tl_template`, demo brand, 3 starter templates; PROJECT-CONTRACT §8-9 |
| 7 | Batch from CSV / Sheets | ✅ merged (`47c5422`) | Batches page (from Templates), `tl_batch`, queue job groups, stale rows + re-render affected; PROJECT-CONTRACT §10 |
| 7a | Films stay with the project + live dictation | ✅ (`bed88d4`, `235fcb5`) | New films from an agent session go in `<repo>/videos` (renders and exports there too); dictation shows words while you speak; hold Space in a note box; the hook ignores `.test-tmp` |
| 8 | Voice + captions (edge-tts / Piper / whisper, RTL Urdu) | ✅ merged (`0ecab97`) | `tl_voice` (speak / align / check / captions), page-drawn RTL captions (`window.__captions`, `engine-hooks/captions.js`), Captions timeline row, Settings → Voice, `.srt` from the same lines; PROJECT-CONTRACT §11; dictation live text reads only the last ~25 s |
| 9 | Sound: Openverse CC0, local SFX folders, Earshot, auto-SFX, beats | ✅ merged (`bf01961`) | `tl_sound` (sources / search / fetch / place / autosfx / beats / mix), Sounds page, Settings → Sound, beat ticks + Snap cuts to beats, mastered `sound/mix.wav` (ducked, −14 LUFS) used by preview, render and export; PROJECT-CONTRACT §12 |
| 10 | Assets, team review pages, style memory, stats | ✅ merged | `tl_asset` (search with Openverse images / Pexels / Pixabay, fetch, add, tag, use), Assets page, brand `forbiddenTags` (fail) / `requiresPlate` (`data-tl-plate`, warn) in `tl_check`; static review bundle (`tl_share`, file:// player, zip) and strict `review-comments.json` import as external reviewer notes (`tl_share_import`); Time and cost card + CSV; style memory → STYLE.md (per brand) returned by `tl_workspace`, Settings → Style memory; PROJECT-CONTRACT §13-15 |
| → | **v0.2 release** | ⬜ | — |

Roughly **60–70 % of the roadmap** is done by estimated working days: phases 0–8 add up to about 29.5 days, against about 41.5 days for all rows in section 5 (about 70 %) or the 44–52 day total that includes slack (about 60 %). Left: the v0.1 release, Phase 9, Phase 10 and the v0.2 release.

### Phase 3 detail
- [x] Foundation: `server/hyperframes.js` (runtime locator, root attrs), scan + live injection, `engine-hooks/hf-bridge.js`, Optional parts in Settings
- [x] Review UI: player uses `renderOutAsync`; note pictures from `server/hfshot.js`; clip lane on the timeline
- [x] Render: `templates/hyperframes-film/` chunked render (screenshot path); `server/hfaudio.js` builds `audio/mix.wav` from `<audio>`/`<video>` clips
- [x] Docs/skill/example: PROJECT-CONTRACT §2.1, SKILL.md, `examples/hello-hyperframes`, the Welcome panel offers both ("Add the example film", "Add the HyperFrames example": `POST /api/example/install {name}`)
- [x] End-to-end on a scratch hub: live → note at 13 s → Send to agent → `tl_wait` → full renders with sound → partial re-render (untouched chunks byte-identical)
- [x] Extra: a note on a HyperFrames film re-renders the whole clip it sits on
- [x] Independent review (3 lenses) + 3 fix rounds: 18 + 16 + 14 issues, all majors fixed
- [x] 8 small leftovers + test-isolation leak fixed (`server/test-env.js`)
- [x] Commit
- [ ] Still open: the first full render of the test reel failed once and passed on repeat; watch for it in Phase 2

### Deferred small items
- Some names are still literals instead of read from `server/brand.js` / `ui/brand.js` (works; only matters for a future rename)
- `docs/MIGRATING.md`: put VideoHub-era history under its own heading

---

## 1. What we start from (VideoHub in short)

- A local web app (`127.0.0.1`) plus an MCP server for Claude Code / Codex / OpenCode.
- Films are code: a page with `window.renderOut(t)` on a fixed canvas, which plays live with no render.
- You click or draw on a frame and press **Send to agent**. The agent is blocked in `hub_wait`, gets the note at once, fixes the code and waits again.
- The render queue (Puppeteer + ffmpeg) runs one render at a time with CPU/RAM protection, in 2-second chunks with partial re-renders.
- Extras: plan cards, click-to-answer questions, a "Now" page from agent session files, a Skills browser, and disk cleanup to the Recycle Bin.

**Fork, don't rebuild.** It's one-time: upstream history is upload snapshots, so merging later isn't realistic.
**License:** keep `LICENSE` with "Copyright (c) 2026 VideoHub contributors", add "Copyright (c) 2026 TakeLoop contributors" under it, and put a "Based on VideoHub" credit in the README.

## 2. Open-source rules (because the repo is public)

- **No private brand content in the repo.** Your own brand kit (fonts, logos, footage, sfx files) and brand rules stay on your machine. TakeLoop only ships a neutral **demo brand kit**. Your own kit lives in your workspace (`<workspace>/brands/<your-brand>/`), outside the repo.
- **Third-party tools are detected, not bundled:** HyperFrames, edge-tts, whisper, Earshot, ffmpeg. Settings → *Optional parts* shows what was found, the same way upstream does.
- **No telemetry.** TakeLoop never sends data anywhere. The HyperFrames CLI has its own usage beacon, so TakeLoop must not trigger `hyperframes events`, and the docs explain how to opt out.
- **Every downloaded asset gets a licence record:** title, creator, URL, licence, date, in `<film>/sources.json`, plus a generated `CREDITS.md`. Only licences that are safe for commercial use pass by default.
- Check the **HyperFrames licence** before shipping templates built on it (spike task).
- Repo hygiene: GitHub Actions CI on Windows/Linux/macOS with Node 22 (`npm test`), `CONTRIBUTING.md`, issue templates, `SECURITY.md` (local-only, never expose the port).

## 3. Rename (VideoHub → TakeLoop, deep)

Measured on the clone: 130 files, about 770 `videohub` hits.

- **Central names:** `server/brand.js` holds the name, slug `takeloop`, prefix `tl_`, env prefix `TAKELOOP_`, port 7810 and the data folder name. The UI copy goes in `ui/brand.js`, because the UI never imports from `server/`.
- **Codemod** `scripts/rebrand.mjs`, in this order:
  1. `VIDEOHUB_` → `TAKELOOP_`
  2. `videohub`/`VideoHub` → `takeloop`/`TakeLoop`
  3. tool names one exact name at a time (`hub_wait` → `tl_wait` …)
  
  `hub_` is a substring of `videohub_`, so this order matters. `HUB_DIR` is an internal constant, so leave it.
- **Also rename:** port 7788 (hard-coded in 8 files), `%APPDATA%/RenderGuard/`, `videohub-project.json`, the skill folder, the global-rule text and the Electron userData name.
- **Keep as is:** `VH_SCENES`, `vh2d/`, `vhaudio/`, `__vhRaw`. These are page-contract names, and films depend on them.
- **Migration reader:** a film with `.videohub/` and no `.takeloop/` is read as-is, so VideoHub users can switch. This becomes a selling point in the README.

## 4. Features

Each feature lists the gap it closes, the plan and the files it touches. ★ = in the first public release (v0.1).

### A. Engine

**A1 ★ HyperFrames as a first-class film type** *(highest risk → 1-day spike first)*
- **Gap:** upstream plays only canvas pages with synchronous `renderOut(t)`, and live-note pictures are read from canvases. HyperFrames is DOM + one paused GSAP timeline in `window.__timelines`, with clips, sub-compositions and `<video>` owned by its runtime.
- **What helps:** upstream `render.js` already falls back to PNG screenshots for non-canvas pages.
- **Plan:**
  - **Detection:** `index.html` with `data-composition-id` → film type `hyperframes` (`server/scan.js`, `server/live.js`).
  - **Bridge:** `engine-hooks/hf-bridge.js` is injected into `/live/<id>/`. It gives `renderOut(t)`/`renderOutAsync(t)` by driving the HyperFrames runtime's seek. *To confirm in the spike:* a public seek that also drives clip visibility, sub-comps and media. Known so far: the `hf-seek` event and `window.__timelines`.
  - **Length / size / fps** come from the root `data-duration` / `data-width` / `data-height`.
  - **Note pictures:** a server-side Puppeteer screenshot at the note's time.
  - **Render:** a new chunked `templates/hyperframes-film/render.js` (screenshot path, 2-second chunks, `ONLY=` support), so **partial re-renders work for HyperFrames too**.
  - **Checks:** `npx hyperframes lint` / `check` are run by the agent (see C2) and shown as a status chip.
- **Fallback if the spike fails:** render with the HyperFrames CLI through `mode:"command"` and review the MP4. That loses live preview and partial re-renders, and each render waits for approval.

**A2 ★ Canvas films** (upstream engine). They stay as they are, as the second film type, with the template kept.

### B. Templates and batch

**B1 Template gallery**
- **Gap:** every video starts from zero.
- **Plan:** `<workspace>/templates/<name>/` holds a film plus `template.json`: fields `{id, type: text|number|date|image|video|audio|color, label, default, maxChars}`, formats, brand slot and preview frame. The page reads `window.__vars` (HyperFrames: its composition variables).
- **Templates page:** a gallery with live thumbnails, then "New film from template" with a form.
- **Tool:** `tl_template({action: list|create|save_as})`. The agent can turn a finished film into a template.
- **Built-in starters (generic):** promo/offer card, testimonial, countdown, itinerary/map route, before/after, list of 3, quote, event announcement.

**B2 Batch videos from CSV / Google Sheet**
- **Gap:** ten package videos means ten manual runs.
- **Plan:**
  - **Inputs:** a template plus a CSV (or a published Google Sheet CSV URL). Columns map to fields, there's a preview grid of first frames per row, and invalid rows are flagged (text too long, missing image).
  - **Render:** the rows are rendered **one at a time through the queue** (render protection stays). Outputs are named from a pattern (`{package}_{date}_{format}.mp4`).
  - **Re-runs:** batch notes apply to the template, then "re-render affected rows".
- **Files:** new `server/batch.js` and `ui/batch.js`, plus `server/jobs.js` (job groups).

**B3 Voiceover pipeline** (free providers first)
- **Plan:** a script → voice → word timings → captions chain. Provider adapters live in `server/voice/`:
  - **edge-tts** (free Microsoft neural voices, Urdu `ur-PK-AsadNeural`/`UzmaNeural`, English and more). It's an *online, unofficial* service, so it's labelled that way in the UI.
  - **Piper / Kokoro**: fully local, offline, open-source voices (detected if installed).
  - **ElevenLabs** (optional, your own API key, stored locally only).
- **Timing:** `whisper` (local) aligns the words and writes `words.json`, and the same pass checks intelligibility and mispronunciation (TTS → transcribe back → diff).
- **Pronunciation list:** per brand (`brand.json.pronounce`) with phonetic spellings, for names TTS gets wrong.
- **Rules** (from your proven settings): rate 0–+5%, no denoise on TTS, and `sources.json` marks the voice as synthetic.

### C. Review quality

**C1 ★ Platform safe-zone overlays**
- A toggle in the player: Instagram Reels / TikTok / YouTube Shorts / Stories / Facebook UI masks drawn over the preview.
- Text inside a masked zone gets a warning badge.
- Masks are JSON data in `ui/safezones/`, so contributors can update them.

**C2 ★ Agent self-check before you watch**
- A tool `tl_check({project})` runs:
  - HyperFrames `lint`/`check` (when it's a HyperFrames film)
  - TakeLoop checks: blank or frozen stretches, text outside safe zones, low contrast, audio clipping, loudness (target −14 LUFS, true peak ≤ −1 dB), length vs platform limits
- Results show as a checklist on the Review tab. The skill tells the agent: *don't call `tl_live` until `tl_check` passes or you explain the failures.*

**C3 ★ Version compare**
- A/B wipe slider, side-by-side, or "only changed seconds", for any two versions (rendered, or live vs rendered).
- Builds on upstream's `changedRanges` and "Watch only the changes".

**C4 Style memory**
- **Plan:** every closed note (text + fix reply) goes to `<workspace>/style-memory.json`. A small local summariser (rules, no LLM) counts repeated themes ("text bigger" ×9, "less motion" ×5) and writes `STYLE.md` per user/brand.
- `tl_workspace` returns it, so the agent reads your taste before every film.
- You can edit or delete any line on the Settings → Style memory page.

### D. Assets and sound

**D1 Free sound sources** *(your request)*
- **Sounds page** (expanding upstream's sound library), one search box over several sources:
  - **Openverse API**: free, no key, `api.openverse.org/v1/audio/?q=…&license=cc0`. **CC0 by default.** CC-BY is allowed with automatic attribution; NC/ND are hidden unless you switch "non-commercial project" on.
  - **Local libraries**: any folder you add (e.g. an existing sound-effects folder with a `library.json`).
  - **Earshot** (open-source generated SFX, CPU) when installed. Detected, never auto-installed, because it needs a torch CPU build.
  - **Your own files** from disk.
- **Downloads** go to `<workspace>/sounds/` once, with a licence record, so they can be reused across films.
- **Tool:** `tl_sound({query, license?, kind?})`, so the agent searches and places sounds itself.

**D2 Auto sound design**
- **Plan:** rules turn the film's scene cuts, caption keywords and CTA moments into SFX cues. Defaults: whoosh on cuts, pop on keyword captions, riser into the CTA, hit when a button appears, soft impact on the logo.
- **Presets** carry levels and ducking; the "Punchy social" preset uses your proven values: whoosh −8…−10, pops −12, riser −10, duck 5 dB under speech (30/300 ms), music −7 dB, final −14 LUFS.
- **Editing:** cues land on the timeline's sound row, where you nudge or delete them.
- **Files:** new `server/autosfx.js`, plus upstream `soundedit.js` / `vhsound.mjs` / `layers.js`.

**D3 Music with beat markers**
- Openverse/local music, beats detected locally (ffmpeg plus a simple onset detector in Node), beat ticks shown on the timeline.
- "Snap cuts to beats" hands the beat list to the agent.
- A brand can switch music off (e.g. voice-only brands).

**D4 Asset library with rules**
- `<workspace>/assets/` with tags, search and thumbnails.
- Brand rules from `brand.json`: `forbiddenTags` and `requiresPlate` (e.g. sacred imagery must sit in a plate, never cropped or overlaid). `tl_check` flags violations.
- Free stock search (Openverse images; Pexels/Pixabay with your own key, optional), with licence records like D1.

### E. Export and sharing

**E1 ★ Export pack**
- One click gives you:
  - an MP4 per platform preset (resolution, bitrate, length limit, `+faststart`)
  - a cover image (chosen frame or template cover)
  - `.srt` captions per language
  - `caption.md` (post text, hashtags, alt text, written by the agent from the film's script)
  - `CREDITS.md`
- Saved to `<outputs>/<date>/<film>/`. Tool: `tl_export({project, presets})`.

**E2 Review page for team / clients**
- **Gap:** the app is local-only (its queue runs commands, so the port must never be exposed), yet other people need to comment.
- **Plan:** export a **static review bundle**: the MP4, a player, and existing notes as read-only markers.
  - **Hosting:** a folder, a zip, or any static host (GitHub Pages, Netlify). Viewers add time-stamped comments that are saved as a `review-comments.json` they send back.
  - **Import:** an optional, configurable comment endpoint. "Import comments" turns them into normal notes that go to the agent through `tl_wait`.
  - Nothing in TakeLoop itself is reachable from outside.

**E3 Cost and time per film**
- Agent time (from the existing activity reader), render minutes, disk use and asset count, on Film details and as a CSV export.

### F. Brand kits (generic, since the tool is open-source)
- **`brand.json`:** colours, fonts, logo files, caption style, safe margins, pronunciation list, music on/off, `forbiddenTags`/`requiresPlate` and sound preset.
- **UI:** a Brands page. Tool: `tl_brand({name})`. `project.json.brand` points to one.
- **Use:** templates read brand tokens as CSS vars and JS constants.
- **Demo:** the repo ships `brands/demo/`. Your own kit is built privately from your private brand skill.

### G. Multi-format and captions (from plan v1)
- **G1 Formats:** one film → 9:16 / 1:1 / 4:5 / 16:9, with a format switcher in the player, notes per format and "render all formats".
- **G2 Captions:** burned-in captions from `words.json`, styled by the brand, in any language, with RTL support (Urdu Nastaliq, Arabic) and a Captions timeline row where each line can be edited.

## 5. Phases and releases

**Test rules** (from upstream):
- Test hubs run only on ports **7797–7799** with scratch data and base dirs, guard off, jobs off where possible, and no window.
- **Before Phase 1 the env vars are still `VIDEOHUB_*`** (`VIDEOHUB_PORT`, `VIDEOHUB_DATA_DIR`, `VIDEOHUB_BASE_DIR`, `VIDEOHUB_GUARD=off`, `VIDEOHUB_JOBS=off`, `VIDEOHUB_NO_WINDOW=1`). After Phase 1 they're `TAKELOOP_*`.
- `npm test` must be green at the end of every phase.

| Phase | Work | Done when | Days |
|---|---|---|---|
| **0. Safe start** | `git init`. First commit = upstream unchanged, tagged `upstream-2026-11-21`. `npm ci && npm test`. Read `install.mjs`/`agents.mjs` and run only `setup --dry-run`. | Tests pass. Dry-run is understood. | 0.5 |
| **0b. HyperFrames spike** | Bridge prototype on a scratch hub with one real HyperFrames comp. Check the HyperFrames licence. | The comp plays, steps frame-by-frame, a note picture is correct, and a 4 s chunked render is identical across 2 workers. If not, pick the fallback and write down why. | 1–2 |
| **1. Rebrand → TakeLoop** | Section 3, plus a new icon and colours, README credit, CI, CONTRIBUTING, SECURITY. | `npm test` green. `grep -ri "videohub\|RenderGuard"` hits only in LICENSE, credits and the migration reader. Example film plays and renders on a scratch hub. | 3 |
| **2. Real install** | Narrow the skill description (upstream's claims every video request and would fight your HyperFrames and brand skills). Setup with `--agents claude --global-rule no --startup no`. | A new Claude Code session: "make a 10 s test film" → note → fix → partial render. | 0.5 |
| **3. HyperFrames first-class** | A1 plus the `hyperframes-film` template, skill update, CONTRACT docs. | A HyperFrames 9:16 reel goes through live → notes → fix → partial render. | 4–5 |
| **4. Review quality** | C1 safe zones, C2 `tl_check`, C3 compare. | A deliberately broken film (text under the Reels UI, clipping audio) is caught by `tl_check` before `tl_live`. | 4 |
| **5. Export pack** | E1 plus G1 formats. | One click → 9:16 + 1:1 MP4s, cover, SRT, caption.md, CREDITS.md. | 3–4 |
| → **v0.1 public release** | Screenshots, docs, demo brand and demo template, fresh-install test on a second Windows account and in CI. | Someone else can install from the README alone. | 1–2 |
| **6. Brands + templates** | F, B1. | New film from a template with the demo brand. Save a film as a template. | 4 |
| **7. Batch** | B2. | A 10-row CSV → 10 videos through the queue, one at a time. A note on the template re-renders the affected rows. | 3–4 |
| **8. Voice + captions** | B3, G2. | Urdu edge-tts VO → whisper `words.json` → burned-in RTL captions. A mispronounced word is flagged. | 4–5 |
| **9. Sound** | D1, D2, D3. | Search Openverse CC0 → download with licence record. Auto-SFX places cues on cuts and keywords at preset levels. Final mix −14 LUFS. | 5 |
| **10. Assets + sharing + stats** | D4, E2, E3, C4. | Static review bundle → comments imported as notes. A forbidden-tag asset is flagged. STYLE.md is generated from past notes. | 5–6 |
| **v0.1 polish: Close the gaps before v0.1** | (1) real Openverse sound + image downloads, (2) tl_register_version numbering, (3) autosfx rerun keeps user edits, (4) honest Earshot wording, (5) Phase 8 README screenshots, privacy sweep. | ✅ merged (known gap: real Openverse sound downloads refused by Freesound with 403, documented in README Troubleshooting) — details: (2), (3), (4), the Phase 8 screenshots of (5), the privacy sweep, Film details version numbers and Time and cost note counts (open + with the agent + fixed + closed = total) built. Round-3 review fixes (cues matched at once on an autosfx rerun, a stale record only for a whole other run, version numbers kept only in time order, a file's time from disk) are unit- and hub-module-tested; Compare with an old self-parent versions.json was not checked in a browser. (1), real Openverse: on a scratch hub one real CC0 audio search ("rain": 20 shown of 240, all Freesound with no category, which is why a category filter found nothing) and one real CC0 image search + download (a Flickr JPEG through `tl_asset fetch` into `assets/downloads` with its licence record, used in a scratch film, its credit in the export pack's CREDITS.md) worked; the one real sound download was refused by the file host (403 from cdn.freesound.org, cause not determined) and was not retried, so a real sound download is still unproven (the credit path for sounds was checked with a synthetic local CC0 sound). Fixes from the real answers: no-category results are effects unless their words say music, downloads named from their bytes, a refusing host named in the error, accented titles. A no-category result's music/effect guess is kept as kindGuess, so place still decides by length and a music-off brand still refuses a long one. Round-4 review fixes: a kind cached before kindBy is guessed again from the words (never saved as the source's kind), a name already holding another sound is refused before the download, a file registered again shows and is approved by its newest version number everywhere (review page, Film details, approve, outputs folder link; Time and cost counts it once), time-and-cost.png retaken with the new Review wording and the version tag. README sounds-page.png, review-bundle.png and assets-page.png (it showed real Openverse creators) retaken, voice-captions.png and settings-voice.png added, all from synthetic data; the sweep read all 21 PNGs and grepped every tracked file. Open: a real sound download (needs the owner's OK for a few more calls to find the cause of the 403); TESTING.md's clone URL names the owner's GitHub account and older commits carry the owner's e-mail in their author field (owner to decide). | 2–3 |
| → **v0.2 release** | | | |

**Total:** about **44–52 working days**. **v0.1 (phases 0–5) is about 17–20 days.** Ship it first, get feedback, then build v0.2.

## 6. New tools the agent gets (on top of upstream's 13, renamed to `tl_*`)

`tl_check`, `tl_export`, `tl_template`, `tl_batch`, `tl_brand`, `tl_voice`, `tl_sound`, `tl_assets`. Every one also works through `node <TakeLoop>/server/cli.js <tool> "<json>"`.

## 7. Still open (I'll use the bold default unless you say otherwise)

1. GitHub owner/org for the public repo: **your personal account**.
2. Agents in the installer: **Claude Code first**, Codex/OpenCode kept as upstream has them (untested by us).
3. Default voice provider: **edge-tts** (free, online, unofficial) vs **Piper** (local, open-source).
4. Is the comment endpoint for E2 worth building, or is file round-trip enough? **File round-trip in v0.2.**
