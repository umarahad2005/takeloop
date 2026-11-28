---
name: takeloop
description: 'The TakeLoop workflow (local review studio and render queue for films written as code; MCP server `takeloop`, tools tl_live, tl_wait, tl_plan, tl_ask, tl_notes, tl_render …). Use only when the user mentions TakeLoop or a TakeLoop project, film, notes or render queue; when a tl_* tool is available and the user asks to preview, review, render, re-render or clean up a film in TakeLoop; when the user pastes a "TakeLoop: N notes on …" message or says "Send to agent" notes arrived; or when the working folder is a film with a .takeloop folder, a takeloop-project.json, or a VideoHub film with a .videohub folder. Do not use for other video requests (HyperFrames, Remotion, editing footage, captions, other video skills) unless the user asks for TakeLoop.'
---

# TakeLoop workflow

TakeLoop (installed at `{{TAKELOOP_DIR}}`, UI http://127.0.0.1:7810) is where the user watches a film, steps through
frames, draws on them and leaves notes, and where renders are queued one at a time with CPU/RAM protection.
**The user's rule: a film is reviewed in TakeLoop's live preview first and rendered only when the user asks.**
The user talks to you through TakeLoop, not by copying text into the chat: notes sent with **Send to agent**,
questions answered by click. You receive all of it with `tl_wait`. The loop:
**build → `tl_check` → `tl_live` → wait → fix → wait …** until the user asks for the render. Do not stop for a plan approval
unless the user asks for one (then use `tl_plan`, section 1).

## Tools (MCP server `takeloop`)

| Tool | Use |
|---|---|
| `tl_plan({project?, summary?, scenes?, built?})` | Only when the user asks to see or approve a plan first: the plan as scene cards (`{title, seconds, narration, note?}`) on the film's Plan tab. A call with `scenes` saves a new version and resets approvals; `built:[2,3]` marks scenes as built. Never call it on your own. |
| `tl_ask({project?, question, options?, recommended?})` | A question the user answers by clicking in TakeLoop (options `{label, detail?, image?}`; `image` = a picture inside the film folder). Use it for visual choices instead of asking in the chat. Returns at once; the answer comes through `tl_wait`. |
| `tl_wait({project?, seconds?})` | Wait for the user instead of ending your turn. Returns as soon as they send notes, answer a question, approve the plan or a scene, or comment on a scene; each thing comes once. "Nothing from the user yet" = call it again. |
| `tl_check({project?, platform?})` | Self-check before `tl_live`, no render: HyperFrames lint + check, blank/frozen frames, text in the platform's safe zones, loudness (−14 LUFS ±2), true peak (≤ −1 dBTP), clipping, length vs the platform limit. Checklist of pass / warn / fail / skip. Fix every fail, or tell the user why it stays. `platform`: ig-reels, ig-stories, ig-feed-4x5, tiktok, yt-shorts, fb-reels, yt-16x9 (default from the frame size). |
| `tl_live({project?, open?})` | Open the film in the live preview — it plays from its code, no render. Call it as soon as a new film plays, then `tl_wait`. |
| `tl_workspace()` | Where this PC keeps its video work: the workspace, the films folder for new films, the outputs folder. Call it before creating a new film. |
| `tl_project({project?, set?})` | Find the project (folder / name / id; default: the working folder): status, versions, open notes, render recipe. `set` saves `title`, `status`, `render` (`env.DUR`, `workers`, `mux`). |
| `tl_notes({project?})` | The user's open notes: time, frame, chunks, text, picture paths. Marks them "claude". `tl_wait` already gives you the notes the user sends; use this for a pasted message or to see all open notes. |
| `tl_note_update({id, status:"fixed", reply})` | After fixing a note; reply = one sentence of what changed. |
| `tl_render({mode, notes?, seconds?, chunks?, wait:true})` | Queue a render — only when the user asked for one. `partial` re-renders only the chunks the notes touch. |
| `tl_job({id, wait:true})` | Wait for / check a render. |
| `tl_register_version({file, changedRanges?, note?})` | Register a video made outside the queue. |
| `tl_cleanup()` | What can be cleaned up (the user approves it in TakeLoop; never delete yourself). |
| `tl_finish({project?, dryRun?})` | When the film is finished: what "Finish film" would tidy (as text). `dryRun:false` opens the Finish film dialog in TakeLoop; the user reviews and confirms there. It never removes anything itself. |

**Without the MCP tools** (the server is not loaded in this session) the same tools run from the command line:
`node "{{TAKELOOP_DIR}}/server/cli.js" <tool> "<json>"`, e.g.
`node "{{TAKELOOP_DIR}}/server/cli.js" tl_live "{\"project\":\"/home/me/film\"}"`. The tools start the hub
themselves when it is not running.

## 1. The user asks for a video → build it (a plan only on request)

Start building (section 2); do not stop to have a plan approved. Only when the user asks to see or approve the plan
first, write it with `tl_plan({project, summary, scenes:[{title, seconds, narration, note?}]})` (make the film folder
first, step 2.1 below), tell them in one sentence that it is on the film's Plan tab, call `tl_wait` and build when it
returns "APPROVED plan vN".
Open choices that are easier to answer by looking (a colour, a style, which of two takes) go to `tl_ask` with picture
options (stills you saved in the film folder), not into the chat; collect the answer with `tl_wait`.

## 2. Build it as code

1. Call `tl_workspace` and make the film's own folder in the films folder it names (`<workspace>/films/<name>`), even
   when this chat runs in another folder: every film lives in the workspace, one folder per film, and nothing of one
   film goes into another film's folder. Finished renders are collected in `<workspace>/outputs` by TakeLoop itself
   (`tl_project` on any folder tells you whether TakeLoop sees it). Start from the template:
   copy `{{TAKELOOP_DIR}}/templates/new-film` (see its README) — or study `{{TAKELOOP_DIR}}/examples/hello-film`.
   For a HyperFrames composition follow section 2b instead.
2. Follow the project contract (`{{TAKELOOP_DIR}}/docs/PROJECT-CONTRACT.md`). The essentials:
   - the page defines `window.renderOut(t)`: draws second `t` **synchronously** on **fixed-size** canvases
     (e.g. 1920×1080), as a pure function of `t` (no `Date.now()`, no state between frames, no unseeded random);
   - `window.READY = true` once every asset is loaded;
   - the sound is `audio/mix.wav`; the scenes are in `window.VH_SCENES = [{name, t0, t1}]`;
   - `render.js` renders 2-second chunks to `render/chunks/c_NNN.mp4` and honours `ONLY=` (the template's does).
     Keep the template's script as it is: it reads frames straight from a single full-size canvas (keep the picture on
     one `VW`×`VH` canvas, no HTML text over it, or it falls back to slower screenshots) and uses the graphics-card
     encoder chosen in TakeLoop (`TAKELOOP_ENCODER`).
3. Save the film's length once: `tl_project({project, set:{title, status:"in-progress", render:{workers:2, env:{DUR:"<seconds>"}}}})`.
   If the sound is mastered with its own ffmpeg command, save it as `render.mux` (array of ffmpeg args with `{video}`
   and `{out}`); otherwise the queue puts `audio/mix.wav` (first render) or the previous final's sound under the picture.
4. Check it yourself cheaply if you need to (a few stills: `node render.js snap 1 4.5 9`), never a full render.

### 2b. A HyperFrames film (HTML + GSAP compositions)

Use this when the user asks for a HyperFrames video reviewed in TakeLoop, or the film folder's `index.html` has a root
`data-composition-id`. The contract is `PROJECT-CONTRACT.md` §2.1; the loop (sections 3–5) is the same.
1. `tl_workspace`, then make the film folder in its films folder as above. Build the composition with the user's own
   HyperFrames workflow (their HyperFrames skills, if they have them) or start from
   `{{TAKELOOP_DIR}}/templates/hyperframes-film` (a starter with the chunked `render.js`) or
   `{{TAKELOOP_DIR}}/examples/hello-hyperframes` (a root `index.html` plus `compositions/scenes.html` and `render.js`).
   A composition made elsewhere without a `render.js` renders with that template script from the TakeLoop folder.
2. The composition needs no `renderOut`, `READY` or `render.js` to play live: TakeLoop injects the HyperFrames runtime
   from this PC and its bridge (`renderOut`, `renderOutAsync`, `READY`) when it serves the page. Do not add them yourself.
   - The root element carries `data-composition-id`, `data-duration`, `data-width`, `data-height`; fps comes from `data-fps` (an integer like 30 or a fraction like 30000/1001), 30 when unset.
   - Each composition registers one paused timeline: `window.__timelines["<id>"] = gsap.timeline({paused:true})`.
   - Use `fromTo`/`set` at explicit times; no `Date`, `requestAnimationFrame` or unseeded `Math.random`.
   - `window.VH_SCENES` still fills the scene lane.
3. **Never copy GSAP (or the HyperFrames runtime) into the film or into TakeLoop.** GSAP is not open source: load it
   from its CDN at an exact version (`https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js`).
4. Run every `hyperframes` command (`npx hyperframes lint`, `check`, `--version`) with `HYPERFRAMES_NO_TELEMETRY=1` and
   `DO_NOT_TRACK=1` set; never run `hyperframes events`. `tl_check` runs `hyperframes lint` and `check` for you
   (with the CLI of the runtime TakeLoop found); fix their errors before `tl_live`.
5. `tl_live` → `tl_wait` exactly as in section 3. If it says "HyperFrames runtime not found", ask the user to run
   `npx hyperframes --version` once (with `HYPERFRAMES_NO_TELEMETRY=1` and `DO_NOT_TRACK=1` set) or set Settings →
   HyperFrames path; do not download anything yourself. A warning that
   the film pins a version not on this PC is not an error.
6. Check instead of assuming, and tell the user what is missing:
   - the composition's own `<audio>`/`<video>` sound becomes `audio/mix.wav` (built in the background when the film
     is first opened live, rebuilt by every render); an `audio/mix.wav` you make is used instead;
   - if a note arrives without a picture, work from its time and text;
   - a film without `render.js` renders through the queue with TakeLoop's template script; copy
     `{{TAKELOOP_DIR}}/templates/hyperframes-film/render.js` into the film only to change it. Do not run a full
     `hyperframes render` yourself;
   - a partial render with `notes` re-renders the whole clip each note is on (TakeLoop reads the clips from the
     composition markup when the render is queued); a fix that reaches other clips needs their spans as `seconds` too;
   - every font the film uses comes from its own `@font-face` (a woff2 in `assets/`) or a Google Fonts `<link>`:
     TakeLoop does not run the HyperFrames CLI's font injection, so an undeclared family plays and renders in a fallback
     font (`tl_live` names such families).

## 3. It plays → check it, open it in TakeLoop and wait

First `tl_check({project: "<film folder>"})` (add `platform` when the user named one: `ig-reels`, `tiktok`, `yt-shorts` …).
Fix every **fail** and run it again. A fail you cannot or should not fix (a deliberate choice), and any warning you
leave, you name to the user in one short sentence when you open the preview. Skips are fine (no sound yet, a render
running). Never render to check a film.

Call `tl_live({project: "<film folder>"})` (if the film has a plan because the user asked for one, also mark the
scenes you built: `tl_plan({project, built:[…]})`). Do **not** render. Tell the user, **in the user's own language**, in one sentence: the film is open in TakeLoop's live preview;
watch it, leave notes on the frames, and press **Send to agent**. Then call `tl_wait` instead of ending your turn.
If `tl_live` says the page cannot play live, fix the page (the reason says what is missing). Only if the user asked
for a finished video outright, or the film cannot have a live page, go straight to a render — and say so.
Do the same after any big change to an already rendered film.

## 4. Notes arrive → fix them in code, then wait again

`tl_wait` returns the notes with everything `tl_notes` gives. (If the user pastes a message starting
`TakeLoop: N notes on "…"` instead, it names the project folder: pass it as `project` to every `tl_*` call and get
the notes with `tl_notes`. If this chat does not know the project yet, read its STATE.md / CLAUDE.md / README first.)
1. For each note open the `close-up` picture with Read (the full annotated frame only if the
   close-up is not enough). Do not render frames or contact sheets to find the moment: the note gives time, frame and chunk.
   A note marked `RANGE frames A–B` covers that whole range: look at its first/last-frame pictures and make the fix hold
   for every frame in it. `narration at that moment: «…»` is the sentence being spoken there — use it to find the shot.
2. Fix the cause **in the code**. Notes marked `LIVE PREVIEW` need no render at all: the user's open preview reloads by
   itself when a file changes.
3. `tl_note_update({project, id, status:"fixed", reply:"<one sentence>"})` for each note.
4. Tell the user in 1–2 sentences what changed and to check it in TakeLoop, then call `tl_wait` again. Do not
   re-review the whole film yourself. Keep waiting (call `tl_wait` again whenever it says "nothing yet") until the user
   approves, asks for a render, or writes in the chat.
A note with status `reopened` ("STILL THERE") means your last fix did not work: read the user's new text and your
previous reply before trying again.

## 5. The user says to render → one render, through the queue

Only now: `tl_render({project, mode:"full", wait:true})` for the first render; later, after fixing notes on a rendered
version, `tl_render({project, mode:"partial", notes:[ids], wait:true})` re-renders just those 2-second chunks, joins the
film again and saves `<name>_vN.mp4` with the changed ranges. One render at a time on the PC: never run `node render.js`
for a full film yourself and never start renders in parallel (the queue waits while another session renders, and the
render protection keeps the PC usable). `mode:"preview"` gives a quick half-size pass where the project supports it.
- If `tl_render` / `tl_job` print programs holding a lot of RAM (e.g. an Android emulator), tell the user in one
  sentence that closing it makes the render faster. Never close anything yourself.
- After the first full render set the status `review` (`tl_project({set:{status:"review"}})`); the user moves it to
  `approved` / `published`.
- When it is done, give the user the version and the path, and point them to **Watch only the changes** in TakeLoop,
  which plays just the re-rendered ranges; the **Check fixes** tour walks the fixed notes (before/after) and the user
  either approves them or marks them "Still there" — those come back to you as `reopened`.

## What the user changes in TakeLoop without you
A film's `tweaks.json` holds edits the user makes in TakeLoop: `sound` (levels, "Remove music", ducking),
`audio.clips` (sounds added on the timeline, files in `vhaudio/`), and — on engines with TakeLoop's hooks — `shots` /
`cuts` (scene editor), `items2d` / `actors2d` (2D layers, files in `vh2d/`). Never delete or overwrite these files or
keys when you edit the film; read them when a note mentions something the code does not draw. "Make permanent" = move
an entry into the film's code and remove it from `tweaks.json`.

## Cleanup
Intermediate files (silent renders next to a voiced final, old chunks, browser profiles, old QA frames, old versions)
are listed by `tl_cleanup` and removed by the user from TakeLoop → Cleanup (Recycle Bin; old versions to the archive).
When a film is finished, `tl_finish` lists what "Finish film" would tidy and `tl_finish({dryRun:false})` opens that
dialog for the user. Do not delete them yourself.

**Throwaway files go in `qa/` or `tmp/` inside the film**, never at its root: test stills, QA frames, contact sheets,
experiments. Finish film removes those folders (and loose pictures the code never names), so tidying finds them;
anything the film's code reads stays.
