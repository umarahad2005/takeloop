# The project contract

What a film project must look like for each TakeLoop feature. Everything here is read from the code
(`server/scan.js`, `live.js`, `jobs.js`, `layers.js`, `transcript.js`, `scenes.js`, `ui/review/scenes.js`).
`examples/hello-film` follows all of it and is the quickest way to see it working; `templates/new-film` is the starter
Claude copies for a new film. `examples/hello-hyperframes` is the same for a HyperFrames composition (§2.1).

| Feature | Needs |
|---|---|
| Listed on the Projects page | a folder inside a watched folder that has a video, or code TakeLoop can play/render (§1) |
| Live preview (no render), notes on live frames | a page with `window.renderOut(t)` + `window.READY` (§2) |
| Live preview of a HyperFrames composition | a root `data-composition-id` in `index.html` + the HyperFrames runtime on this PC (§2.1) |
| Notes on a rendered video, compare versions | any MP4 in the project (§3) |
| Render queue, full renders | a `render.js` / `render.mjs` / `render.py` TakeLoop can run (§4), or `mode:"command"` |
| Partial re-render of only the fixed chunks | a *chunked* render script ("family A", §4.2) |
| Sound in renders | `audio/mix.wav` (or `render.mux`, §4.4) |
| One film in several frame shapes (9:16, 1:1, 16:9 …), "render all formats" | `formats` in `project.json` + a page that lays out from `window.__format` (§2.2) |
| A brand's colours, fonts and logo in the film (`window.__brand`) | `"brand"` in `project.json` + a brand kit in `<workspace>/brands` (§8) |
| A film made from a template, fields edited without code | `vars.json` + `"template"` in `project.json`; the page reads `window.__vars` (§9) |
| Scene lane on the timeline | `window.VH_SCENES` or `shots.json` (§5.1) |
| Narration row, captions, "narration at that moment" in notes | `words.json` / `.srt` (§5.2) |
| Sound layers, mute/solo, per-layer levels | stem WAVs (§5.3) |
| Scene editor / 2D layers editor | the optional engine hooks (§5.4) |

## 1. What makes a folder a project

TakeLoop scans the folders listed in Settings → Folders ("roots"). A root has a type:

- **container** — every sub-folder is a project (the default films folder, `<workspace>\films`, is one; the
  workspace is chosen in setup, default `Documents\TakeLoop`).
  Sub-folders named in `config.skipFolders` (default `tools, fonts, test, render, videos, thumbnails, assets`) and
  folders starting with `_` or `.` are skipped, unless they have their own `render.js`.
- **project** — the folder itself is one project.
- **media** — finished videos; loose files are grouped into films by base name (`film_v2.mp4` + `film_web.mp4`).

A sub-folder of a container is listed when it has a video (`.mp4 .mov .webm .mkv` anywhere inside), or — with no video
yet — when it (or a folder one level down) has `render.js` / `render.mjs` / `render.py` / `make.mjs` / `index.html` /
a `.snipp` file / `STATE.md`, or a `.takeloop/notes.json`. Empty folders are not listed. A folder with `make.mjs`,
`scenes/` and `engine/index.html` is a *studio* (one engine, many scenes): each `scenes/<name>/scene.js` is a project.

TakeLoop keeps its own files for a project in `<project>/.takeloop/`: `notes.json` (+ `notes/` pictures),
`versions.json`, `project.json`, `scenes.json`, `autoscan.json`. They travel with the project folder.

<!-- rebrand:keep-start -->
A film made with VideoHub that has `.videohub/` and no `.takeloop/` keeps using `.videohub/` (same files); wherever
this document says `.takeloop/`, read the film's `.videohub/` instead. Change title, status and render settings with
`tl_project`, which writes to the right folder; edit any other key (such as `live`) in `.videohub/project.json`
(`tl_live` names the file when the preview cannot open). Never create `.takeloop/` next to an existing `.videohub/`:
once `.takeloop/` holds notes or versions of its own it wins, and the old notes, versions and plan are no longer read.
<!-- rebrand:keep-end -->

### `.takeloop/project.json`
Optional; Claude writes it with `tl_project({set:{…}})`. Keys:

```json
{
  "title": "My film",
  "status": "in-progress",
  "render": { "script": "render.js", "workers": 2, "env": { "DUR": "42.5" }, "mux": ["-y", "-i", "{video}", "-i", "audio/mix.wav", "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "{out}"] },
  "live": { "page": "index.html", "audio": "audio/mix.wav", "dur": 42.5, "fps": 60 },
  "transcript": { "file": "voice/words.json", "offset": 0.5 },
  "formats": [{ "id": "reel", "w": 1080, "h": 1920, "label": "9:16" }, { "id": "square", "w": 1080, "h": 1080 }],
  "brand": "demo",
  "template": "promo-offer"
}
```

`brand` names a brand kit (§8; `tl_project({set:{brand:"<name>"}})` checks that it exists, `null` removes it);
`template` is the template the film was made from (§9, written by TakeLoop).

`status` is one of `in-progress`, `review`, `revision`, `approved`, `published`, `archived`, `done` (without one,
TakeLoop guesses: no final → in-progress; a final older than a week → done; else review). Only an explicit
`approved` / `published` / `archived` / `done` lets the Disk page offer the film's current chunks for cleanup.

## 2. Live preview contract

The live preview plays the film from its page in an iframe — no MP4 — and reloads it whenever a code file changes.

**The page must:**
1. define `window.renderOut(t)` — draw second `t` of the film **synchronously** (when it returns, the frame is on the
   canvas) on **fixed-size** canvases (the size of the video, e.g. 1920×1080; CSS may scale them for display);
2. be a pure function of `t`: any frame in any order (no `Date.now()`, no accumulated state, no unseeded
   `Math.random()`), so seeking, frame stepping, partial renders and parallel render workers (each browser copy draws
   a different chunk) give the same picture;
3. set `window.READY = true` once everything it needs (images, fonts, models) is loaded.

`renderOut` is found in the page itself, in a `<script src>` next to it, or in any `.js`/`.mjs` under `src/`.

**How TakeLoop finds the rest** (first match wins):

| | Source |
|---|---|
| page | `project.json` `live.page` → `PAGE` in `render.env` → the render script's `PAGE = process.env.PAGE \|\| 'x.html'`, `goto(…/x.html)` or `resolve('x.html')` → `index.html` |
| fps | `live.fps` → the render recipe's fps when not 60 → `FPS = …` in the render script → 60 |
| size | `"width": …, "height": …` in `data.js`/`data.json` next to the page → `VW = …` / `VH = …` in the render script → 1920×1080; the player then also adopts `window.__config`, `window.DATA`, or the page's largest canvas |
| length | `live.dur` → `render.env.DUR` → the audio file's length → the newest video's length → 60 s (then `tl_live` asks Claude to save `DUR`) |
| sound | `live.audio` → `audio/mix.wav`, `audio/mix.mp3`, `audio/final.wav`, `audio/master.wav`, `mix.wav`, `audio/mix.m4a` → an `-i` input of `render.mux` → the biggest audio file in `audio/` or the top folder (names with mix/final/master first) → the newest final video |

The page is served at `/live/<id>/…` from the project folder (absolute `src`/`href` and importmap paths are pointed into
the project). Folders `render, out, snaps, chunks*, node_modules, .takeloop, tmp, profiles, vh2d, vhaudio` and
`tweaks.json` do not trigger a reload.

### 2.1 HyperFrames films

A [HyperFrames](https://github.com/heygen-com/hyperframes) composition (HTML + one paused GSAP timeline per
composition, Apache-2.0 runtime) is a film of its own type. `examples/hello-hyperframes` is a small one that follows
everything below (8 s, 1920×1080, a root plus one sub-composition with three clips, GSAP from its CDN, no media).

**What makes a folder a HyperFrames film.** Its `index.html` has a root element with `data-composition-id` (one
inside a `<template>`, a script, a style or a comment does not count: those are sub-compositions or text) and the page
does not define its own `window.renderOut` (such a page is a canvas film, §2, whatever its root carries). The scan
gives it `filmType: "hyperframes"`, family `hyperframes` (unless a render script says otherwise) and reads the root:

| | Source |
|---|---|
| size | `data-width` × `data-height` → 1920×1080 |
| fps | `data-fps` as the runtime reads it: an integer (`24`) or an integer fraction (`30000/1001` = 29.97), 1-240 → 30 (also for a decimal such as `29.97`, which the runtime does not accept; it steps its timelines on this grid) |
| length | `data-duration` → `live.dur` → `render.env.DUR` → 60 s |
| sound in the live preview | `live.audio` → `audio/mix.wav` → `audio/mix.mp3`, `audio/final.wav`, `audio/master.wav`, `mix.wav`, `audio/mix.m4a` (the same mixes the render uses) → none |

It needs no render script and no `window.renderOut` of its own to be listed and to play live. Videos under `assets/`
(the HyperFrames place for source media) are the composition's inputs and are never listed as its outputs.

**The page must** (the HyperFrames rules, which the bridge relies on):
1. register one paused timeline per composition: `window.__timelines["<data-composition-id>"] = gsap.timeline({paused:true})`
   (a host with `data-no-timeline` is exempt); the runtime seeks it, the page never plays it;
2. give every timed part a `.clip` element with `data-start` / `data-duration` (a part without one, such as a
   background, is there all the time); `<video>` / `<audio>` clips may add `data-media-start` and `data-volume`.
   Clips with nested markup belong in a sub-composition (`data-composition-src`, a `<template>` file): HyperFrames'
   lint warns when the root holds them directly;
3. be a pure function of time: `fromTo` / `set` tweens at explicit times, no `Date`, `requestAnimationFrame` or
   unseeded `Math.random` (TakeLoop has no virtual-time shim);
4. load GSAP from its CDN at an exact version (`https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js`). GSAP is
   not open source (GreenSock standard licence): never copy it into the film or into TakeLoop;
5. declare every font it uses: each `font-family` comes from the film's own `@font-face` (a woff2 in `assets/`) or a
   Google Fonts `<link>` / `@import`. The HyperFrames CLI injects deterministic `@font-face` rules for the families it
   knows when it serves or renders; TakeLoop serves the page as written (plus the runtime and the bridge), so an
   undeclared family (`Inter`, `JetBrains Mono` without a face) shows in a fallback font in the live preview, the note
   pictures and the render, and differs from `hyperframes render`. `tl_live` names such families
   (`server/hyperframes.js` `undeclaredFonts`: the first family of each stack, in the root page, its local stylesheets
   and its sub-compositions; generic and common system families aside).
`npx hyperframes lint` checks a folder (the example: 0 errors, 0 warnings). Run every `hyperframes` command with
`HYPERFRAMES_NO_TELEMETRY=1` and `DO_NOT_TRACK=1`; never run `hyperframes events`. TakeLoop's render queue puts both
(`HF_ENV`) into the environment of every render and `mode:"command"` job, after the job's own variables, so a render
script or command that starts the CLI has telemetry off; the HyperFrames render template sets them too.

**What TakeLoop adds when it serves the root page** (`server/hyperframes.js`, `server/live.js`; only the page the film
plays from, `index.html` (the root composition), and never a file the runtime fetches to mount a sub-composition;
over http, never file://). A HyperFrames `live.page` in a film whose `index.html` is not a composition is refused by
`tl_live` with that reason: the scan, the live preview and the render all take `index.html` as the root:
- `<script src="/__tl/hf-runtime.js?p=<id>" data-takeloop="hf-runtime">` before `</head>`: the HyperFrames runtime
  (`hyperframe.runtime.iife.js`) from this PC, found in this order: the film's `node_modules/hyperframes`, the
  version its `package.json` pins (`hyperframes@x.y.z` in a script, or an exact, `^` or `~` version in a dependency:
  the newest cached copy in that range) in the npx cache, the newest
  npx-cache copy, Settings → HyperFrames path. A copy whose `hyperframe.manifest.json` sha256 or
  `contract.globals` do not match (or whose manifest is malformed) is skipped and the next one tried. A pinned version that is not on this PC is reported by `tl_live`, not
  treated as an error. Without any runtime, `tl_live` answers "HyperFrames runtime not found: run npx hyperframes
  --version once (with HYPERFRAMES_NO_TELEMETRY=1 and DO_NOT_TRACK=1 set), or set Settings → HyperFrames path", the
  card says the film needs the runtime, Save frame answers 409 with that reason, and the script route still answers
  with JavaScript that sets `window.__vhError` so the player shows the reason.
- `<script src="/__tl/hf-bridge.js" data-takeloop="hf-bridge">` before `</body>` (`engine-hooks/hf-bridge.js`). It
  drives `window.__player.renderSeek` and gives the usual contract:
  - `window.READY`: the runtime is ready, every sub-composition has its timeline (a root that only mounts
    sub-compositions needs none of its own: the runtime builds one from its children), fonts are loaded, videos can play;
  - `window.renderOut(t)`: synchronous, best effort (scrubbing and playback; a `<video>` may lag a frame);
  - `window.renderOutAsync(t)`: exact (waits for the seek, the video's new frame, fonts and a paint). Anything
    that keeps a picture (render scripts, note pictures, covers) must use this one;
  - `window.VH_CONFIG = {duration, fps, width, height}` and `window.HF_INFO`; `window.HF_ERROR` / `__vhError` when the
    runtime never gets ready.
  Seeks are canonical: a backward seek replays from 0, so a frame never depends on the order it was reached in. The
  runtime snaps each seek to 1/`data-fps` s; a render at another rate (`FPS`, or a preview's 30 for a 60 fps film)
  opens the page with `?hfFps=<rate>` and the bridge then seeks exactly on that rate's grid (any `hfFps` turns exact
  seeks on: the runtime has no fps getter to compare with).
- Media under `/live/<id>/` is served with range requests (`206`), so `<video>` seeks work.
- `window.VH_SCENES` on the page still fills the scene lane (§5.1).

**Render, sound and note pictures** (the files named here own the details):
- **Render.** A film renders through the queue with a chunked `render.js` copied from `templates/hyperframes-film/`
  (`examples/hello-hyperframes` ships one); a film without one (made with the HyperFrames CLI) is rendered with that
  template script from the TakeLoop folder, run in the film's folder. Settings → HyperFrames path reaches the script as
  `TAKELOOP_HF_RUNTIME`. It is family A (`CH`, `ONLY=`, 2-second chunks at 30 fps), so partial
  re-renders work; each frame is `renderOutAsync(t)` then a PNG screenshot of the page served with the runtime and
  bridge injected, as above. The film's length for the queue is the root's `data-duration` unless `render.env.DUR` is
  set. A partial render from notes re-renders the whole clip each note is on (the clips read from the composition
  markup at queue time, `server/hfaudio.js` `clipTree`, by the scene lane's rule; never a scene lane stored earlier),
  not only the 2 seconds around it, because a fix to a clip shows for all of its length. A frame whose
  `renderOutAsync(t)` fails fails its chunk (retried with a fresh browser, at most 3 times), never encoded. A render script named in `render.script` that does not exist is refused before anything is queued.
- **Sound.** Before the queue lays the sound under a render it builds `audio/mix.wav` from the composition's own
  `<audio>` clips and `<video data-has-audio="true">` clips without `muted` (`data-start`, `data-media-start`,
  `data-volume`, fades, sub-compositions; `server/hfaudio.js`). It only ever rewrites a mix it made itself: a
  `live.audio`, a mix you made or one from TakeLoop's sound editor wins. A composition without sound gets silence. Its
  length is `DUR`, else the rendered picture's. When no mix can be made (ffmpeg failed, no length) the render fails
  with the reason instead of laying some other audio file under the film. The live preview plays the same mixes; a
  film with none yet gets `audio/mix.wav` built from its clips in the background when it is opened (none when the
  composition has no sound clips), and the open player reloads with it.
- **Note pictures** of a live HyperFrames note (and Save frame) are shot by the hub through `renderOutAsync`
  (`server/hfshot.js`, a pooled headless browser with the render's own browser flags, so a picture at t matches the
  rendered frame), because a DOM page has no canvas to copy. The card cover is shot the same way (one frame at
  min(1 s, length/3)) the first time a card asks for it and again after the code changed; saving a live cover from the
  player answers 409 for a HyperFrames film.

### 2.2 Formats

One film can be made in several frame shapes (`server/formats.js`, `ui/review/formats.js`). `.takeloop/project.json`
lists them: `"formats": [{ "id": "reel", "w": 1080, "h": 1920, "label": "9:16" }, { "id": "square", "w": 1080, "h": 1080 }, …]`
(`tl_project({set:{formats:[…]}})`, which refuses bad entries; `formats: null` removes them). Without `formats` the
film has one format, its own size. Ids are lower-case letters, digits and `-` (no `_`, which separates the id in file
names; not `web…`, `final`, `all`, `v1` …, nor containing `preview`, `draft`, `taslak` or a `test` / `clip` / `qa` /
`probe` / `bench` / `debug` word, which names already mean); `w` / `h` are whole pixels (16-8192).
**The first format is the default one.**

**The page opts in.** TakeLoop sets `window.__format = { id, w, h }` before any of the page's scripts run: in the live
preview (an inline script at the start of `<head>` of the page opened with `?format=<id>`), in the template render
scripts (`evaluateOnNewDocument` for a canvas film, the same inline script for a HyperFrames film) and in note pictures
and `tl_check` frames (the default format, or `tl_check({format})`). A HyperFrames root composition also gets the format's `data-width` /
`data-height`. A canvas film sizes its canvas from it and lays out in proportions of `w` / `h`
(`examples/hello-film/film.js`: `U = min(w/1920, h/1080)` scales its pixel sizes); a HyperFrames film sizes `html`,
`body` and its root from it (`--w`, `--h`, `--u` CSS variables in `examples/hello-hyperframes`). A full-frame
sub-composition has no `data-width` / `data-height` of its own, so the runtime fills the root with it at any size
(only the root needs them). A page that ignores
`window.__format` keeps its own layout, shown at the format's size.

**Review.** With two or more formats the live preview's toolbar has a format switcher: another format opens the page
again at that size (safe-zone masks follow its aspect). A note is stored with `"format": "<id>"` (no field = the
default format); the notes list shows the notes of the current format, or of all formats ("Notes: all formats").
`tl_notes` / `tl_wait` name each note's format. A rendered video is in the format its version entry or name says.

**Renders.** `tl_render({format:"<id>"})` renders one format (default: the format of the given notes, else the
default format; notes on several formats are refused until a format or `formats:"all"` is named);
`tl_render({formats:"all"})` or the render dialog's "All formats" queues one job per format. The queue runs them one
after another, never two jobs of one film at once. A partial "all" render re-renders the same chunks in every format,
and a format with no complete chunk set yet renders in full (a partial render of one such format too). A note gets
`fixedIn` only from a render of its own format. A format's render script gets `FORMAT` (the id), `VW`,
`VH` and `CHUNKS` (its chunk folder) in its environment; the template scripts read them
(`VW = +(process.env.VW || 1920)`, which the scan still reads as the size). A render script that does not read all
three is refused for every format but the default one (it would write into `render/chunks`).

| | default format | any other format `<id>` |
|---|---|---|
| chunks | `render/chunks/` | `render/chunks_<id>/` |
| chunks replaced by a later render | `render/chunks_v<N>/` | `render/chunks_v<N>_<id>/` |
| joined picture | `render/video.mp4` | `render/video_<id>.mp4` |
| version file | `<base>_vN.mp4` (`_preview_vN`) | `<base>_<id>_vN.mp4` (`_<id>_preview_vN`) |
| `versions.json` entry | no `format` field | `"format": "<id>"` |

Versions are numbered per format (`film_v3.mp4` and `film_square_v3.mp4` can both exist). A partial render of one
format moves and re-renders only that format's chunks. A new version marks as fixed only the older open notes of its
own format. The film's "latest video" is a default-format film when there is one. After adding formats to a film that was
rendered before, or changing a format's size, render that format in full once: its old chunks have the old size. A
render script copied before formats existed does not read `CHUNKS`, `VW` or `VH`: copy the template's again.

## 3. Outputs: how videos are classified

Every video in the project is probed with ffprobe and gets a role:

- **broken** — no video stream; **silent** — no audio stream (an intermediate when a voiced video shows the same picture);
- **web** — name contains `_web` / `-web`; **preview** — `preview`, `_prev`, `draft` in the name;
- **clip** — a voiced test render: under half the film's length, in a test folder (`qa, lookdev, test(s), tmp, temp,
  debug, bench, clip(s), scratch, preview(s), probe`) or named test/clip/qa/probe/bench/debug — unless `versions.json`
  registered it;
- **final** — everything else with sound.

**Throwaway files** (test stills, QA frames, contact sheets, experiments) belong in `qa/` or `tmp/` inside the film,
not at its root, so tidying finds them (§6).

Files under `chunks/` (`c_NNN.mp4`) are chunks, `chunks_prev*` / `chunks_vN` old chunks, `part*.mp4`, `seg_*`,
`*_silent.mp4`, `*.tmp.mp4` are parts, images in `snaps/ qa/ frames*/ shots/` are snaps. The project's **latest
video** is the newest final (then web, then preview) — never a clip, part or silent file.

## 4. Render scripts the queue understands

The queue (`tl_render` / "🎬 Render" / `POST /api/jobs`) runs one render at a time on the PC. For a project with a
render script it runs, in the project folder:

```
node render.js <workers>          (render.mjs the same; render.py is listed but rendered only through mode:"command")
```

with these environment variables: `DUR` (from `project.json` `render.env`, else the manifest, else worked out from
existing chunks), `WK` (= workers), `ONLY` (partial renders), `PREVIEW=1` (preview mode), `FPS` (if the user picked
one), `TAKELOOP_ENCODER` (`auto | nvenc | amf | qsv | x264`: Settings → Render speed, or the render dialog; a script may
ignore it), `TAKELOOP_JOB` (the job id) and `TAKELOOP_DIR` (the TakeLoop folder — e.g. to load its `puppeteer-core`).
With `TAKELOOP_JOB` set a chunked script should stop once its chunks are made: the queue joins them and lays the sound
itself, so a script that also writes `render/video.mp4` and its own `film_final.mp4` / `render/<name>.mp4` only puts a
second copy of the same film on disk (the template's `render.js` stops there; run by hand it still joins and mixes).
A preview (`PREVIEW=1`) still writes `render/preview/video.mp4`, which the queue reads.
Any other `render.env` keys are passed too. Progress is read from stdout lines like `12/40 chunks to render` and
`[w0] chunk 3 ok — 5 done` (also `chunk 3 ok  5/40  85s` and `w1] 120/600`).

### 4.1 Families (what the scan reads from the script's source)
- **A, chunked** — has `CH = <frames per chunk>` and the word `chunks`: writes `render/chunks/c_000.mp4, c_001.mp4 …`.
  Full and partial renders, versions, chunk-accurate notes.
- **B / C** — writes `part${w}` worker files / `seg_` segments: full renders only.
- **code** — any other script: full renders only (`mode:"full"`), or `mode:"command"` with your own command and output
  (a custom command waits on the Renders page until the user approves it).
- A `render/manifest.json` (`{fps, chunkFrames, chunkSec, width, height, dur, family}`) overrides what the scan read.

Read from the source: `FPS = 60` or `FPS = +(process.env.FPS || 60)` (fps), `CH = 120` (chunk frames),
`VW = 1920` / `VH = 1080` (size), `process.env.ONLY` (can re-render single chunks), `process.env.PREVIEW` and
`process.env.FPS` (offered in the render dialog), `process.env.WK` (workers), `process.env.TAKELOOP_ENCODER` (the
render dialog offers the encoder). How the template's script renders fast without losing quality (frames straight from
a single full-size canvas, else PNG screenshots; graphics-card encoders): [RENDER-SPEED.md](RENDER-SPEED.md).

### 4.2 Chunks and partial re-renders (family A)
- Chunk `c` covers frames `c*CH … c*CH+CH-1`; files are `render/chunks/c_` + 3-digit number + `.mp4`, each exactly `CH`
  frames (the last may be shorter). The queue checks the frame count of every re-rendered chunk.
- **Full render:** the queue moves `render/chunks/` to `render/chunks_v<N-1>/` (kept for comparing, cleanable later),
  runs the script, then joins all chunks itself (`render/list.txt` → `render/video.mp4`, stream copy).
- **Partial render** (`mode:"partial"` with note ids, seconds or chunk numbers): the chunks a note touches (its time
  ±0.5 s, its range, its drawing frame) are moved to `render/chunks_v<N-1>/`, the script runs with `ONLY=3,4` and must
  render only the missing chunks it is asked for (a script should skip chunks that already exist and are not in
  `ONLY`), then the film is joined again. Without `process.env.ONLY` support the script renders every missing chunk.
- Partial renders need a known length (`DUR`): save it once with `tl_project({set:{render:{env:{DUR:"…"}}}})`.

### 4.3 Preview renders
`mode:"preview"` runs the script with `PREVIEW=1` and expects `render/preview/video.mp4` (or `render/preview.mp4`).
Saved as `<name>_preview_vN.mp4`.

### 4.4 Sound (mux)
After joining, the queue lays the sound under the picture, in this order:
1. `project.json` `render.mux` — your ffmpeg arguments with `{video}` and `{out}` (runs in the project folder);
2. the mix TakeLoop rebuilt itself (sound levels or clips added on the review timeline, see §5.3);
3. the previous final's audio track, copied as is (only from a film about as long as the new picture);
4. the film's own audio file — the same one the live preview plays (`audio/mix.wav` …) — for a first render;
5. otherwise the result is silent.

### 4.5 Versions
Each render is saved as `<base>_vN.mp4` in the project (base = the latest film's name without `_vN`/`_web`, else the
folder name) and recorded in `.takeloop/versions.json` (`v, file, kind, created, job, mode, parent, changedRanges,
chunks, notes`). Registering a final also marks every older note that was still open/with Claude as `fixed`
(the user re-checks them in the review's check tour). Each version is also hard-linked into the outputs folder
(`<outputs>\YYYY-MM-DD\YYYY-MM-DD <title> vN.mp4`, no extra disk space). A video made outside the queue can be
registered with `tl_register_version`. Its number: a name ending in `_vN` keeps N when no version of that format has
it yet and it fits the order the videos were made in (no version with a lower number is newer, none with a higher
number older); otherwise it gets the next number after the registered versions and the older videos. Its `parent` is
always an older video (the newest one made before it, by the file's own time on disk), never itself or a newer one.

### 4.6 Studio scenes
A studio (`make.mjs` + `scenes/` + `engine/`) renders with `node make.mjs <scene> --chunks [--only a,b] --jobs N`
into `out/<scene>/render/chunks`, and adds its sound with `make.mjs <scene> --mux <video> <out>`. Partial renders need
one full render first (its `out/<scene>/render/manifest.json`).

## 5. Optional extras

### 5.1 Scenes on the timeline
`window.VH_SCENES = [{name, t0, t1}, …]` (or a function returning it) on the live page. Also understood: `SHOTS`,
`EVENTS.shots` with `PIECES`, `__qaShotAt(t)`. The live preview stores what it found in `.takeloop/scenes.json` so
rendered videos show the lane too; without it `data/shots.json` or `shots.json` is read.

### 5.2 Narration text
Found automatically (up to 3 folders deep): `words.json` (`[[start, end, "word"], …]` or `[{w|word|text, s|start,
e|end}]`), `words_<lang>.json`, `words.js` (`export const WORDS = [[s, e, "w"], …]`), then `*.srt` (phrase SRTs first).
`project.json` `transcript: {file, offset}` picks one explicitly. It fills the timeline's text row, captions (C) and
each note's "narration at that moment".

### 5.3 Sound layers and cues
Stems shown as timeline rows with mute/solo/level: voice `audio/st_vo.wav, data/vo.wav, audio/vo.wav, audio/voice.wav,
stems/vo.wav`; music `audio/music.wav, audio/st_bed.wav, audio/bed.wav, stems/music.wav`; effects `audio/sfx.wav,
audio/st_sfx.wav, stems/sfx.wav`; and every other `stems/*.wav`. Cue marks: `data/cues.json` `[{t, k, g}]` or
`audio/cues.json` `{cues: [{t, name, gain}]}`. With music + effects stems next to a WAV mix, "Apply to film" rebuilds
the mix (the original is kept as `<mix>.vhorig.wav`).

### 5.4 Edits the user makes in TakeLoop (`tweaks.json`)
The film's `tweaks.json` holds what the user changed in TakeLoop without code: `sound` (levels, "Remove music",
ducking), `audio.clips` (sounds added on the timeline; files copied into `vhaudio/`), and — for engines with the hooks
in `engine-hooks/` — `shots`/`cuts` (scene editor: `window.VH_EDIT`), `items2d` / `actors2d` (2D layers: `window.VH2D`,
pictures in `vh2d/`). A page that wants these edits in its renders must apply them itself (the hooks show how);
sound edits are applied by TakeLoop when it builds the mix. Never delete or overwrite these keys when editing the film.

### 5.5 Quick checks ("🔍 Scan")
Pages with `window.qaFrame` get engine-specific frame checks; every live page gets brightness/freeze checks from its
canvases.

### 5.6 Self-check before review (`tl_check`)
`tl_check({project, platform?, format?})` (`server/check.js`; `POST /api/project/<id>/check`, `GET` gives the last result) runs
before `tl_live` and never renders. It needs the film to play live (§2) and runs one step after another, one browser
at a time; the browser steps are skipped (with the reason) while a render runs:
- **HyperFrames films:** `hyperframes lint --json` and `hyperframes check --json` with the CLI of the runtime TakeLoop
  found (`node <package>/bin/hyperframes.mjs`, `HF_ENV`, never `npx`); no CLI → skip. Their report folder
  `.hyperframes/` is not code (the live preview does not reload for it);
- **frames:** two frames a second from the live page (`renderOutAsync` for HyperFrames, `renderOut` for canvas
  films; at most 240 frames, sparser for longer films): blank or nearly one-colour frames and stretches of about 3 s or
  more without any change → warn (identical samples spanning 3 s minus one sample step);
- **safe zones** (HyperFrames): the boxes of visible text lines against `ui/safezones/zones.json` (approximate
  masks, fractions of the frame). At least `failAt` (half) of a line inside an unsafe zone → fail, `warnAt` (a tenth)
  → warn, a line partly outside the frame → warn; the player's badge uses the same `warnAt`. Platform: `platform`, else 9:16 → `ig-reels`, 4:5 → `ig-feed-4x5`, 16:9 → `yt-16x9`;
- **sound** (the live sound, §2 / §2.1; a HyperFrames film's `audio/mix.wav` is built or brought up to date first, as
  opening it live would; no sound clips → skip): ffmpeg `ebur128` + `astats`: integrated loudness outside
  −14 LUFS ±2 → warn, true peak above −1 dBTP → fail, clipping → fail;
- **brand rules** (a film with a brand kit only, §8): forbidden tags in asset names and alt text, pictures that must sit
  in a plate (heuristic) → warn;
- **length** against the platform limit: `maxSec` per platform in zones.json (approximate, late 2026: Reels 180 s,
  Shorts 180 s, Facebook Reels 90 s, TikTok 600 s, Stories 60 s; the same numbers are the fallback without the file)
  → warn.

The whole check stops after 240 s: steps not started by then are skips ("time budget used up"). `tl_check` waits as
long as the agent's client allows (at most 290 s, 95 s from the CLI); a call that ends first says so, and calling again
with the same arguments joins the running check, or, once it has finished, gets its result (kept for 10 minutes when
nobody received it; marked `late`).

The result `{version, at, platform, film, ok, items: [{id, status: pass|warn|fail|skip, detail, at?}], summary}` is
kept in the film's `.takeloop/check.json`.

## 6. Finish film (tidying a finished film)

"Finish film…" (Files tab, Film details, Cleanup → Films with leftovers, `tl_finish`) sorts the film folder
(`server/finish.js`) and moves nothing until the user confirms the list:

- **stays**: code and text, fonts, models, `vendor`/`lib`/`kit`/`engine`/`src*`/`assets`/`clips`/`ref` and other input
  folders, the voice-over and its timings, the final mix (`audio/mix*.wav`, the `live.audio` / `render.mux` inputs),
  `.takeloop/`, `render/manifest.json`, and one copy of the newest video. Anything the film's code names stays too: a
  folder or file mentioned on a code line that reads it (not a comment, not a line that writes there; scripts named
  like `snap`/`check`/`test`/`qa`/`sheet` do not count);
- **Recycle Bin / Trash**: `render/` leftovers once a finished video exists (chunks, old chunks, `video.mp4`, concat
  lists, logs), byte-for-byte copies of the newest video (same size and the same bytes at the start, middle and end),
  silent intermediates, Chrome profiles and caches, check and test folders (`snaps*`, `qa*`, `check*`, `shots`,
  `lookdev`, `previews`, `draw_*`, `*_snapshot`, `test*`, `tmp*`, `work`, `frames*`, … — only their pictures and
  clips when they also hold scripts), loose test output at the root that the code does not use (`sheet*`, `contact*`, `snap*`, `shot*`, `test*`, `check*`, `qa*`, `frame*`, numbered frames), logs, `.codex_*` files;
- **archive**: older versions (the same name without `_vN`, or another render of the same length and size);
- **optional** (off unless ticked): sound stems (`music`, `sfx`, `bed`, `stem*`, `*_raw`, `.npy`), older mixes,
  `node_modules` beside a `package.json`, big image sequences the code reads, thumbnail drafts, raw data caches, other loose pictures at the root that the code does not use.

Never touched: anything outside the film folder, symbolic links and junctions (a folder holding one goes file by
file), scan roots, skills folders, studio engines (`make.mjs` + `scenes/` + `engine/`), a film whose render is
running or queued. A film without a finished video keeps its render folder.

## 7. Export pack

`tl_export({project, presets?, version?, cover?: {t}})` or **Export…** on Film details (`server/export.js`;
`POST /api/project/<id>/export` starts one, or joins this film's running export when it asks for the same (a different request while one
runs gets 409), and answers at once;
`GET /api/project/<id>/export?wait=N` waits for its state; `GET /api/export/presets` lists the presets) turns a
rendered film into a folder ready to post. It never renders. The folder is `<outputs>\YYYY-MM-DD\<film title>\`,
using the local date. An existing folder is never overwritten: the next one is `<title>_2`. It holds:

- **one MP4 per preset**, `<title>_<preset>.mp4`. The presets are `ig-reels`, `tiktok`, `yt-shorts` (1080×1920),
  `yt-16x9` (1920×1080), `ig-feed-1x1` (1080×1080), `ig-feed-4x5` (1080×1350), `wa-status` (720×1280) and `master`
  (the film's own size). They live in
  `server/export-presets.json` with a frame size, an fps cap, a peak bitrate and an optional `maxSec`; without
  `maxSec` the platform's `maxSec` from `ui/safezones/zones.json` applies. The numbers are approximate. Default:
  `ig-reels`, `yt-16x9`, `master`, plus, for a film with `formats`, the first preset of each format's aspect ratio (a
  1:1 format adds `ig-feed-1x1`, a 4:5 one `ig-feed-4x5`), so one click exports every format. Every MP4 is H.264 High yuv420p (x264 CRF 18 capped at the preset's bitrate) with
  AAC 48 kHz stereo and `+faststart` (checked after writing: a file whose moov atom is not first is warned). `master` copies the picture when it is already H.264 yuv420p, and copies the
  sound too when it is AAC 48 kHz. A film longer than a preset's limit is still exported whole, with a "TOO LONG"
  warning.
- **Formats.** When `.takeloop/project.json` lists `formats`, a preset uses the render of the format with the same
  aspect ratio: the newest, or `version`, from `versions.json` entries with `"format": "<id>"`, else files named
  `<base>_<formatId>_vN.mp4`. The first format is the default one: its renders are the plain versions. Version numbers count per format (§2.2), so `version` picks vN of each preset's own format; a format without that vN falls back to the default version with a warning. If no format has that aspect, or the format has no render yet, the default version is
  scaled and **letterboxed** (black bars, never cropped), with a warning.
- `cover.jpg`: the frame at `cover.t`, by default a third of the way in. A HyperFrames film's cover is shot from its
  live page (`hfshot`, at the film's size). Other films' covers, and a HyperFrames cover that fails, are cut by
  ffmpeg from the chosen version (the default-format video).
- `captions.srt` and `captions.<lang>.srt`: one per `words.json` / `words_<lang>.json` up to 3 folders deep (the
  shallowest file per language; `project.json` `lang` names the language of a plain `words.json`). They are parsed
  as §5.2 describes and shifted by `transcript.offset`. Cues hold at most 7 words or 42 characters and break at
  sentence ends and pauses over 0.5 s.
- `caption.md`: a template with the title, TODOs for the post text, hashtags and alt text, the platform files and
  the narration text. The agent fills it in after `tl_export`.
- `CREDITS.md`, built from the film's `sources.json` (or `assets/sources.json`): an array or `{sources: [...]}` of
  `{title, creator, url, licence|license}`. Without one it is a stub that asks for credits.
- `export.json`, the manifest: for each preset its file, the video it came from (`from`, `v`, `format`), the fit
  (`exact`, `scale` or `letterbox`), the size, fps, `copy` and warnings. It also records the cover, captions,
  credits and every warning.

One export runs at a time per hub, at below-normal priority. Its ffmpeg steps never run beside a render. Before each
step the export waits while a queue render is running, or queued and not waiting for approval, or while render
protection reports one. During a step the queue holds a new render back until the step ends (`jobs.setHold`). A
finished export that its caller never received (the tool call ended first) answers the same request once within
10 minutes, so a retry does not write a second folder.

## 8. Brand kits

A brand kit is a folder `<workspace>/brands/<name>/` (`server/brands.js`; names are lower case, digits and `-`) with a
`brand.json` and its logo files. TakeLoop ships one neutral **demo brand** (`brands/demo` in the TakeLoop folder: made-up
colours, two open-licence Google Fonts named by family, a drawn SVG logo) and copies it into the workspace the first
time the brands folder is needed; it never copies over an existing folder and does not bring back a demo brand you
deleted. The Brands page (rail) lists the kits with their colours, fonts and logo, edits `brand.json` in a form checked
as you type, makes a new kit as a copy of the demo ("New brand") and opens the folder (logo files are put there).
`tl_brand()` lists the kits; `tl_brand({name})` gives one in full, with absolute logo paths.

```json
{
  "name": "Demo Brand",
  "colors": { "primary": "#3d5afe", "secondary": "#00bfa6", "accent": "#ffc23d", "background": "#0f1222", "text": "#ffffff", "muted": "#a9b1d6" },
  "fonts": { "display": { "family": "Space Grotesk", "weights": [500, 700] }, "body": "Inter" },
  "logo": { "file": "logo.svg", "darkFile": "logo-dark.svg" },
  "captionStyle": { "font": "Inter", "size": 54, "color": "#ffffff", "highlight": "#ffc23d", "background": "rgba(15,18,34,0.72)", "position": "bottom" },
  "safeMargins": { "top": 0.08, "right": 0.06, "bottom": 0.14, "left": 0.06 },
  "pronounce": { "TakeLoop": "take loop" },
  "music": true,
  "sound": { "preset": "calm" },
  "forbiddenTags": ["watermark"],
  "requiresPlate": ["product-shot"]
}
```

The validator (`validateBrand`; the form, `PUT /api/brands/<name>` and the list use it) requires `name` and the colours
`primary`, `background` and `text`. Colours are `#rgb` / `#rrggbb` / `#rrggbbaa`, `rgb()` / `rgba()`, `hsl()` /
`hsla()`; a font is a Google Fonts family name or `{family, weights}` (100-900 in steps of 100); `logo.file` (for light
backgrounds) and the optional `logo.darkFile` (for dark backgrounds) are `.svg` / `.png` / `.webp` / `.jpg` files inside
the brand folder; `captionStyle.size` is pixels at a 1080 px wide frame and `position` is `top`, `center` or `bottom`;
`safeMargins` are fractions of the frame (0-0.4); `pronounce` maps a word to how it is said (applied before TTS, §11); `music: false` means voice
only; `sound.preset` is a name for later sound tools. Other keys are kept and only warned about. A brand.json with
problems is listed with them and is not saved.

**What the film's page gets** (only the page the player opens, never a document it fetches; `server/filmdata.js`, the
same code in the live preview, note pictures, `tl_check` frames, template thumbnails and both render templates):
- `window.__brand`: the brand.json with `logo.url` and `logo.darkUrl` added (served from the brand folder under
  `/live/<id>/__brand/<file>` in the live preview, `/__brand/<file>` in the HyperFrames render, a `file://` URL in the
  canvas render), set in an inline script at the start of `<head>`, after `window.__format` and before every script of
  the page;
- CSS variables on `:root` in a `<style>` just before `</head>` (after the page's own styles, so a page can declare its
  defaults under the same names): `--brand-<colour>` for every colour (`lightText` becomes `--brand-light-text`),
  `--brand-font-display` and `--brand-font-body`;
- a Google Fonts `<link>` for the display, body and caption fonts (`fonts.googleapis.com`, `display=block`). The page
  still declares fallback fonts of its own (§2.1 point 5); `font-family: var(--brand-font-display, "Inter"), "Inter"`
  counts as declared.

The renders find the brand through `TAKELOOP_BRANDS_DIR` (the queue sets it to `<workspace>/brands`), else in a
`brands` folder up to three levels above the film. Saving a brand reloads the open previews of its films (their preview
URL carries the brand.json time, `?tlb=`).

**`tl_check` brand rules** are a heuristic over the film's files (no browser), for a film with a brand only:
- a `forbiddenTags` tag found as a run of words in an asset file name (`assets/`, `images/`, `img/`, `media/`,
  `footage/`, `photos/`, the film's top folder, media paths in `vars.json`) or in the `alt` / `title` / `aria-label` /
  `data-tags` text of the film's HTML → warn;
- an `<img>` / `<video>` whose `src`, `alt` or `data-tags` carries a `requiresPlate` tag and that does not sit inside an
  element with `data-tl-plate` (also accepted: `data-plate`, class `plate`; by nesting, in the same file) → warn;
- a brand that is named but not found → warn;
- a film with a brand or template fields whose own `render.js` / `render.mjs` was copied before brand kits existed
  (it does not load `server/filmdata.js`) → warn: its render would show neither; copy the template's render script again.
It does not see pictures a script adds, nor what a picture shows.

## 9. Templates

A template is a film folder plus `template.json` (`server/templates.js`). Built-in starters ship in
`templates/gallery/` of the TakeLoop folder (`promo-offer`, `testimonial`, `countdown`: HyperFrames, 8 s, 9:16 / 1:1 /
16:9, GSAP from its CDN, no third-party media, lint-clean). Your own live in `<workspace>/templates/<name>/`; one with
the name of a built-in replaces it in the list.

```json
{
  "name": "Promo offer",
  "description": "A title, a price on a plate, one line of details and a call to action.",
  "kind": "hyperframes",
  "fields": [
    { "id": "title", "type": "text", "label": "Title", "default": "Summer Sale", "maxChars": 32 },
    { "id": "price", "type": "text", "label": "Price", "default": "$29", "maxChars": 12, "required": true }
  ],
  "formats": [{ "id": "reel", "w": 1080, "h": 1920, "label": "9:16" }, { "id": "square", "w": 1080, "h": 1080 }],
  "brandSlot": true,
  "preview": { "t": 3.6 }
}
```

`kind` is `hyperframes` or `canvas`. Field ids are letters, digits and `_`; `type` is `text` (optional `maxChars`),
`number`, `date` (`YYYY-MM-DD`), `color` (`#rrggbb`), `image`, `video` or `audio` (a path inside the film; given as an
absolute path when the film is made, the file is copied into the film's `assets/`; an `http(s)` link with the right
file extension is kept as it is and loaded by the page). `required: true` makes a batch row without a value invalid
(§10). `formats` are as in §2.2;
`brandSlot` says the template uses a brand kit; `preview.t` is the second its thumbnail shows.

**A new film from a template** (the Templates page's form, built from the fields with a brand picker and the formats,
or `tl_template({action:"create", name, vars?, brand?, formats?, title?})`):
- the template folder is copied to `<films>/<slug of the title>`, never over a folder (`-2`, `-3` …); renders,
  `.takeloop/`, `template.json` and caches are not copied;
- `vars.json` gets every field's value, the given ones over the defaults, checked against the field types and
  `maxChars` (a refused value leaves no folder behind);
- `.takeloop/project.json` gets `{title, status, template, brand, formats}` (brand by default: `demo` when the template
  has a brand slot);
- the film opens in the live preview.
Editing a field later (Templates page → "Films made from templates" → Edit fields, `PUT /api/project/<id>/vars`, or
an edit of `vars.json`) reloads the open preview like any code change.

**How the page reads its fields.** TakeLoop sets `window.__vars` (the film's `vars.json`) before the page's scripts
run, in the same inline script as `window.__brand`, and also `window.__hfVariables` (the same object). The HyperFrames
runtime reads that as its top-level variable overrides, so `window.__hyperframes.getVariables()` returns the declared
defaults with the film's values over them (checked with runtime 0.9.72). The built-in templates declare their fields
and defaults in `data-composition-variables` on `<html>` (HyperFrames' own schema, so the page also plays standalone)
and merge `window.__vars` over them in their first script (`window.TPL`), so the text is in place before the runtime
mounts the sub-composition. Keep the `template.json` defaults equal to the declared ones (a test checks the built-ins).
A canvas template reads `window.__vars` the same way; its render script sets it with `evaluateOnNewDocument`.

**Gallery thumbnails.** One frame at `preview.t` of the template's own page, served at `/tpl/<name>/` with the runtime,
the default field values and the demo brand, shot by the note-picture browser (`server/hfshot.js`) and kept in
`<data>/template-thumbs` until the template or the brand changes. Canvas templates show a card instead.

**Save a film as a template** (`tl_template({action:"save_as", film, name})` or the Templates page): the film's code
and inputs go to `<workspace>/templates/<name>/` (never over an existing one), without `render/`, `.takeloop/`, chunk
folders, `node_modules`, check folders, `vars.json` or videos outside `assets/`. `template.json` gets the fields of the
template the film was made from (else one text field per `vars.json` key) with the film's values as defaults, its
formats, `kind` from the film type and `preview.t` a third of its length. Check the labels and types afterwards.

## 10. Batches

A batch is one template plus the rows of a CSV: one film per valid row (`server/batch.js`, the Batches page reached
from the Templates page, `tl_batch`).

```
<films>/<batch>/batch.json          rows, mapping, values, films, what each row was built from, renders
<films>/<batch>/_template/          the batch's own copy of the template (fix it here once for every row)
<films>/<batch>/<row-slug>/         an ordinary film made from the template copy (vars.json, .takeloop/ …)
<outputs>/batches/<batch>/<name>.mp4  each finished render under the name pattern (a hard link; a copy across drives)
```

**Rows in.** One of: CSV text (pasted, or a file the page reads), `csvPath` (a `.csv`/`.tsv`/`.txt` file on this
computer, at most 2 MB) or `csvUrl`: an `https` link to a Google Sheet published as CSV (`…/pub?output=csv`,
`…/export?format=csv`, `…/gviz/tq?tqx=out:csv`) or to a file ending in `.csv`. Links are read without cookies or
credentials, redirects are followed by hand and each hop must be `https` on a public host (not a local name, a private
or reserved address, or a name that resolves to one when it is looked up), within 15 s and 2 MB. The host check is best
effort: a name can resolve differently a moment later. The parser takes quoted cells (`""` for a quote, line breaks
inside quotes), CRLF / LF / CR, comma / semicolon / tab (detected from the first line) and skips blank lines. A file
or link is read as UTF-8 (with or without a BOM), UTF-16 (Excel "Unicode Text", with a BOM or without one), and
otherwise as Windows-1252 (Excel's "CSV (Comma delimited)"; the preview warns that it guessed). A cell with control
characters or U+FFFD (bytes of another encoding) makes its row invalid. At most 200 columns (a wider first line is refused; extra cells of a later line are dropped with a warning) and
500 rows.

**Columns → fields.** A field takes the column named like its `id` or `label` (case, spaces and punctuation aside);
`mapping: { fieldId: "Column" | null }` overrides it. Unmapped fields keep the template default.

**Checks per row** (the template's field rules): `required`, `maxChars`, numbers (`"29"` → 29; `1.234,50` → 1234.5;
in a semicolon CSV also a decimal comma, `29,90` → 29.9, and dots as thousands, `1.234` → 1234), dates (`2026/6/1` → `2026-06-01`; anything else must be
`YYYY-MM-DD`), colours (`ffcc00`, `#fc0` → `#ffcc00`), and image / video / audio values: a name next to the CSV file
(copied into the row's film), a file inside the template folder, an existing absolute path (only when the rows come
from this computer: a `csvPath` file, or CSV text; never for a `csvUrl`, and never a network path `\\server\share`), or
a public `http(s)` link (links to this computer or the local network are refused, also in ordinary films' fields: a
literal address always, and a host name that resolves to such an address when it is looked up, also without the link
check; best effort, like the CSV link check). Links are checked to answer (HEAD, redirects re-checked hop by hop, 6 s
each, six at a time, all of them within 30 s; links not reached in that time are kept and named in a warning; links
that answered are remembered for 5 minutes, failed ones for 30 s, so a fixed link is checked again). A row with any
problem is **invalid**: listed with its problems, no film, never rendered. Render and re-render stale check the invalid
rows again first, with the template copy as it is then and their links asked again: a row the agent's fix of the
template copy (or a link that works again) makes valid gets its film and renders like the others. `tl_batch` create (and the page's preview) reports every
row before anything renders.

**Names.** `namePattern` (default `{template}_{row}`) takes `{field id or label}`, `{CSV column}` (`{package}` with a
"Package" column; case, spaces and punctuation aside), `{template}`, `{batch}`, `{row}` (01, 02 …), `{format}` and
`{date}` (a field or column named date, else today). Values are cleaned for file names; with several formats
and no `{format}` the name gets `_<format>`; duplicates get `_2`, `_3`. The row's folder is the slug of its name.

**Renders.** *Render all / selected* (`tl_batch` render) queues every chosen valid row, each of the batch's formats,
as `mode:"full"` jobs of the queue group `batch:<id>`: the queue runs a group strictly one job at a time (also when
`maxParallelRenders` is higher), render protection unchanged, and *Cancel batch* (`POST /api/batch/<id>/cancel`, or
`/api/jobs/group/<group>/cancel`) stops every queued and running job of it. The film's own render (`<row>_vN.mp4`, a
version with notes like any other) is also linked as `<outputs>/batches/<batch>/<name>.mp4` under the name the row had
when it was queued; a re-render replaces the row's own earlier named file, and when a row's name changed its earlier
named file is removed (its render stays in the row's folder). Only a file that is still the one TakeLoop made is
replaced or removed (its device, file id, size and time are recorded): a file the user put there under that name, or
edited in place, stays, and the new render takes the name with " (2)". A row whose film is being rendered on its own
(its review page, `tl_render`) is skipped by render and re-render until that render ends. At most 150 renders of one batch wait in the queue at once, counting those already queued (the queue
keeps its newest 200 jobs across a restart); render the rest when those are done. Render, re-render and row changes of
one batch run one at a time in the hub, so two clicks never queue a row twice. Formats: the ones chosen for the batch
(default: the template's first).

**Stale rows and re-runs.** Each row records the content hash of the template copy (relative paths + bytes, not times)
and of its values (with formats, the brand and the brand kit's files, and the size and time of media files named by
absolute path) its film was made from. When either changes the row is **stale**. A media file next to the CSV that was
moved away since is taken from the film's own copy; a row whose film cannot be made again (a value refused) is left as
it was and skipped with the reason, and the other rows go on. A row whose film folder is gone shows *no film yet* and
gets a new film on the next render or re-render.
*Re-render stale* (`tl_batch` rerender_stale) makes every stale row's film again in place from the template copy (the
template's files are copied over, `vars.json` rewritten; `.takeloop/` notes and versions, renders and other files stay)
and queues only the rows that were rendered before (`all: true` queues the others too; they are otherwise made again
without a render). A row's values change with `tl_batch` set_rows (`[{id, values}]`; a row without `id` is added, up to
500 rows in all) or on the batch page, never in the film's own fields: the Templates page does not list batch row films,
and `PUT /api/project/<id>/vars` refuses them (409) with a pointer to set_rows. The brand chosen at create is kept in
`batch.json` (`brandWanted`) until a row film takes it.

**Status** per row (`status` value, and the word the page and `tl_batch` show), newest fact first: `invalid` →
`rendering` / `queued` → `pending` "no film yet" (not made yet, its film folder is gone, or making it failed: `error`
says why; the next render makes it) → `stale` → `failed` / `cancelled` → `done` "done vN" (rendered from what the row
is now) → `ok` "ready" (film made, not rendered from its current state).

**Batch folders.** A folder in a films root is a batch only when its `batch.json` parses as one (`{ v, rows: [] }`) and
`_template/` is next to it (`server/batch-shape.js`); a film that keeps its own `batch.json` stays a film. A batch's
folder name follows the batch name rules (lower-case letters, digits, `-`, at most 48 characters, with `-2`, `-3` …).

## 11. Voice-over and captions

A film's voice-over and its captions (Phase 8). The agent tool is `tl_voice`; the files are plain, so a film can also
bring its own.

**Files of a film**

| File | Written by | Shape |
|---|---|---|
| `voice/<name>.mp3` / `.wav` | `tl_voice` speak | the voice-over (edge-tts and ElevenLabs: mp3; Piper and Kokoro: wav) |
| `voice/words.json` | `tl_voice` align / check | `[{ "w": "آج", "start": 0, "end": 0.48, "p": 0.81 }, …]`: word, film seconds, speech-to-text probability |
| `voice/captions.json` | the Captions row, `tl_voice` captions set | `{ "version": 1, "lang": "ur", "edited": true, "lines": [{ "text", "start", "end", "words": [{ "w", "start", "end" }] }] }` |
| `.takeloop/voice.json` | `tl_voice` speak / align | `{ "current": "<name>", "takes": { "<name>": { file, provider, voice, rate, lang, script, spoken, pronounced, at, aligned, alignLang, alignModel, offset } } }` |
| `.takeloop/voice-check.json` | `tl_voice` check | the last mispronunciation report: `{ at, take, audio, audioMtime, words, heard, matched, score, flags: [{ type, word, heard, t, end, p, suggest }] }` |
| `.takeloop/sources.json` | `tl_voice` speak | the voice-over as a source: `{ title, file, creator, synthetic: true, provider, voice, rate, at }` (CREDITS.md lists it with sources.json of the film folder) |

`words.json` keeps the shape older word files had (`transcript.js`, the timeline's Text row and the export read it).
A film's own `words.json` at its root is drawn as captions only when `project.json` opts in with `"captions": true`
(older films with a root word file keep their look, and their export keeps its offset and `captions.srt` name).

**Speak.** The script (`text`, or a `.txt` / `.md` `scriptFile` inside the film folder or the workspace; at most 5000 characters;
a `.txt` is said as written, a `.md` loses headings, comments, list markers and emphasis / blockquote / code marks, never words) gets the brand's `pronounce`
list first: whole words of any script, case-insensitive, the longest entry first. The rate is a percentage
(`3`, `"+3%"`), default +0 %, kept within 0..+5 % unless `allowAnyRate` (−50..+100). No denoise is ever applied. The voice:
the one asked for, else Settings → Voice for the language, else the provider's first voice for it. The language: the
voice's (`ur-PK-…` → `ur`), else Settings, `project.json` `lang`, the script's letters.

**Providers** (`server/voice/providers.js`; detected, never installed): `edge-tts` (`python -m edge_tts`, else the
`edge-tts` CLI; online, unofficial Microsoft service; text passed in a file, `--rate=+N%`), `piper` (`piper` on PATH or
`PIPER_BIN`, `.onnx` voices in `PIPER_VOICES`, `<data>/voices/piper` or a `voices` folder beside it; text on stdin,
`--length_scale`), `kokoro` (the `kokoro` Python package through `server/voice/kokoro-speak.py`; no Urdu voice),
`elevenlabs` (the user's key in `<data>/voice-secrets.json`, never in `config.json`, never in a route's answer; voice
`speed` 0.7-1.2). Default: Settings → Voice, else edge-tts when available, else a local one. ElevenLabs is never picked by
itself: only when chosen in Settings or asked for with `provider`.

**Word timings.** faster-whisper with `word_timestamps` through the dictation worker (`server/dictate.js` `align`, the
same queue as dictated notes: one heavy job at a time, a live-text pass answers busy meanwhile). The model: Settings →
Voice (`alignModel`), else the dictation model. The language is always given when known (Urdu left to detection can
come back as Hindi in Devanagari): asked for, else the take's, else (a check with `script`) the script's letters, else
Settings and `project.json` `lang`. `offset` = the film second where the voice-over starts. At most 15 minutes of audio
(longer is refused: split it into takes). A model loaded only for alignment is dropped by the worker after it answers;
the worker is never closed for idleness while an answer is pending. `wordsOf` in `voice.json` names the audio the words
came from and its language; captions grouped from `voice/words.json` take that audio's language.

**Mispronunciation check.** The spoken script against the words heard back: both normalised (Unicode NFKC, case,
punctuation, Arabic-script diacritics, tatweel, ZWNJ/bidi marks, letter variants ي/ی ك/ک ه/ہ/ھ أ/إ/آ → ا, Eastern Arabic
digits), aligned by edit distance (substitution cost = 1 − character similarity; one script word heard as two, or two
as one, still match). Flags: `missing`, `changed` (similarity under 0.75), `close` (`low: true`; one letter off in a word of
at most 5 letters, or heard with probability under 0.7), `unclear` (heard with probability under `lowP`, default 0.4),
each with its film time and a suggestion for the brand's `pronounce` list (a flag inside a spelling the list put there
names the list's word, only where speak substituted it: `pronounced[].at`). `voice/words.json` is reused only when `.takeloop/voice.json` `wordsOf` names the same audio and
file time; otherwise the check aligns again. Audio not made with speak needs `script`. A Stop or cancel while a job
speaks or listens leaves every file as it was, ends the provider's process or the word-timings request at once (the
dictation queue is free again), and the next request starts a new job. Script words × heard words is capped (about 4 million): longer
voice-overs are checked take by take. `tl_check` reports the saved result as the
`pronunciation` item (warn when flagged, never checked, or when the voice-over changed after its check); it never runs
speech-to-text itself.

**Captions in the page.** The hub (live preview, note pictures, `tl_check` frames, the HyperFrames render) puts
`window.__captions` and the caption runtime (`engine-hooks/captions.js`, inline) at the start of `<head>`; the canvas
render script (`templates/new-film/render.js`) adds both with `evaluateOnNewDocument`. Off with `project.json`
`"captions": false`.

```js
window.__captions = { version: 1, lang: 'ur', dir: 'rtl', source: 'voice/words.json',
  lines: [{ text: 'آج موسم بہت اچھا ہے', start: 0, end: 1.6, words: [{ w: 'آج', start: 0, end: 0.48 }, …] }],
  style: { size, weight, color, highlight, background, box, position, maxChars, wordsPerLine, highlightWord, outline,
           lineHeight, maxWidth, families, fontFamily, googleFamilies },
  fontsHref: 'https://fonts.googleapis.com/css2?family=Noto+Nastaliq+Urdu:wght@400;700&display=block',
  safe: [{ shape: '9:16', aspect: 0.563, platform: 'ig-reels', top, right, bottom, left }, …] }   // fractions of the frame
```

- The runtime wraps every `window.renderOut(t)` (and `renderOutAsync`): a canvas film (`<canvas id="c">`, else the
  largest canvas) gets the caption of second t drawn on its canvas after the film drew; an HTML / HyperFrames page gets a
  `#tl-captions` overlay (`dir="rtl"` for RTL). Nothing reads a clock: a caption is a pure function of t. A classic
  script's top-level `function renderOut(t)` (which replaces the wrapper) is wrapped once the page's scripts ran
  (DOMContentLoaded, load, and whenever `READY` is read).
- `window.READY` stays false until the caption font has loaded (at most 8 s, then the fallbacks are used).
- Right-to-left lines are laid out word by word from the right edge on a canvas (each word shaped whole by the browser);
  a run of Latin words (and digits after them) inside an RTL line keeps its own left-to-right order, and the mirror for
  an RTL phrase in an LTR line; signs at the outer edge of such a Latin run (`TakeLoop۔`, `Loop،`) take the row's
  direction, as the browser's bidi does. The overlay lets the browser break the lines. The direction comes from the caption
  language (an edited `captions.json` `lang`; for lines from `voice/words.json` the language of the audio in `wordsOf`;
  else the current take's in `voice.json`, else `project.json` `lang`, else the main script of the text).
- A caption stays inside the safe area: a block taller than it, or a word wider than it, is drawn with a smaller font
  (down to half the size); a word still too wide (a long URL) is cut into pieces (after `/`, `-`, `.`, else between
  characters); then only the rows around the word being spoken are drawn (the overlay is cut to the area).
- Lines grouped from words: a sentence broken only by its length never ends on an orphan (a last line under a second
  or of one or two words joins the line before when both fit in `maxChars` plus a small margin, else takes words from it
  until the two are balanced). A hand-written `voice/captions.json` is read in time order; a line that runs into the
  next ends where the next starts.
- `window.TL_CAPTIONS_MANUAL = true` turns the automatic drawing off: call `TLCaptions.draw(ctx, t, w, h)` (canvas) or
  `TLCaptions.update(t)` (DOM) yourself. `window.TL_CAPTIONS_STYLE = {…}` overrides style keys for one page.
  `TLCaptions.lineAt(t)`, `wordAt(line, t)`, `safeRect(w, h)` help a film place things around them.
- **Safe area:** per frame shape, from the default platform's masks in `ui/safezones/zones.json` (Reels for 9:16, the
  feed crops for 4:5 and 1:1, YouTube for 16:9; `project.json` `"captions": {"platform": "<id>"}` picks another of the
  same shape) and the brand's `safeMargins`, whichever keeps more room, at least 4 % on each side. The page uses the entry
  closest to its own frame.

**Caption style** (`brand.json` `captionStyle`, all optional): `font` (a Google Fonts family; a Latin brand font falls
through to the script's fonts for Urdu glyphs), `fallback` (more family names), `size` (px at a 1080 px short side,
default 64), `weight` (100-900), `color`, `highlight` (the word being spoken), `background`, `box` (`plate`: one box
behind the caption, `line`: a box per row, `none`), `position` (`top` / `center` / `bottom`), `maxChars` (per line,
8-120, default 32), `wordsPerLine` (0 = by characters only), `highlightWord` (true), `outline` (px), `lineHeight`
(× size; default 2.1 for Urdu Nastaliq, 1.7 for other RTL, 1.3), `maxWidth` (fraction of the safe area, 0.9).
Font fallbacks per language: Urdu `Noto Nastaliq Urdu`, `Jameel Noori Nastaleeq`, `Urdu Typesetting`, `Noto Naskh
Arabic`; Arabic `Noto Naskh Arabic`, `Amiri`, `Arabic Typesetting`; Persian `Vazirmatn`; Hebrew `Noto Sans Hebrew`;
Hindi `Noto Sans Devanagari`. TakeLoop ships no font files: the page loads the first Google family.

**Lines.** Without edits, lines are grouped from `voice/words.json`: a new line after a pause over 0.6 s, a sentence
end (`.` `!` `?` `۔` `؟`), `maxChars` or `wordsPerLine`; a punctuation-only word sticks to the word before. An edit
(Captions row: double-click a line; `tl_voice` captions set) writes `voice/captions.json` with every line; a line whose
text is unchanged keeps its word times; in a changed one the words that stayed keep theirs and only the new words share
the time between them by character count. Lines are kept in time order; a line whose edit would overlap another is
refused with both lines named (never shortened silently), and an edited line may hold at most 4 × `maxChars`
characters (80-300). `set:{reset:true}` (or *Reset all* in the editor) deletes `captions.json`.

**Export.** The export pack writes `captions.<lang>.srt` from these same lines (`export.json` `captions[].from` names
`voice/captions.json` or `voice/words.json`, `edited: true` for edited ones); other `words_<lang>.json` files of other
languages still get their own `.srt`.

**Routes.** `GET /api/voice/status`, `GET /api/voice/voices?provider&lang`, `POST /api/voice/key {provider, key|null}`
(answers only `{set}`), `POST /api/project/<id>/voice/(speak|align|check)` (starts a job; the same request joins it, a
different one while it runs is 409), `GET /api/project/<id>/voice/job?wait=N`, `POST /api/project/<id>/voice/cancel`
(ends the running step), `GET /api/project/<id>/voice`, `GET` / `PUT /api/project/<id>/captions` (`{lines}` or `{reset:true}`;
the hub broadcasts `captions`).

## 12. Sound

A film's sound effects, music, beats and final mix (Phase 9). The agent tool is `tl_sound`; every file is plain JSON or
audio, so a film can bring its own.

**Files**

| File | Written by | Shape |
|---|---|---|
| `<workspace>/sounds/downloads/<source>-<title>-<id>.<ext>` | `tl_sound` fetch, the Sounds page | a downloaded sound, kept once for every film |
| `<workspace>/sounds/licences.json` | fetch | `{ "version": 1, "items": { "downloads/<file>": { source, id, title, url, fileUrl, creator, creatorUrl, licence, licenceVersion, licenceUrl, provider, attribution, tags, kind, kindBy, kindGuess?, duration, sha1, downloadedAt } } }`; `kindBy` is `"category"` when `kind` is Openverse's own, else `"words"`: `kind` is null and `kindGuess` holds the search's guess. A record without `kindBy` (written before it existed) is read as a guess too |
| `<local folder>/library.json` (optional) | you | `[entry…]` or `{ "sounds": [entry…] }`; entry `{ file, name, tags, kind, license, creator, url, attribution, duration }`, `file` relative to the folder |
| `vhaudio/<file>` | place, autosfx, the timeline | the copy of a sound the film uses |
| `tweaks.json` `audio.clips` | place, autosfx, the timeline | the sound layers: `{ id, name, src, kind: "sfx" or "music", t, gain, fin, fout, trim, len, loop, mute, dur, lane, auto? }`; `auto` = the rule that placed a cue (`cut`, `keyword`, `cta`, `button`, `logo`); a new autosfx run places only the untouched `auto` clips again (see `.takeloop/autosfx.json`) |
| `.takeloop/autosfx.json` | autosfx | the last run: `{ version, at, cues: [{ id, kind, rule, at, fp } | { id, kind, rule, at, touched: true }], removed: [{ kind, rule, at }] }`; `id` = the clip, `at` = the moment (the cut, word, CTA…; for a touched cue or a tombstone, the moment it last matched), `fp` = what the user can change on the timeline (`src, t, gain, mute, lane, trim, len, fin, fout, loop`) as placed; `removed` = tombstones of cues the user deleted |
| `.takeloop/sources.json` | place, autosfx | one entry per sound with a licence (`{ file, title, creator, url, license, licenseUrl, attribution, source, kind: "sound" }`): CREDITS.md lists them |
| `sound/beats.json` | `tl_sound` beats (music placed in the film only) | `{ version, file, bpm, confidence, duration, offset, beats: [seconds in the file], at }`; film time = `offset + beat` (`offset` = the music clip's start minus its trim) |
| `sound/mix.wav` | `tl_sound` mix, rebuilt by the timeline and the render queue | the final mix, 48 kHz stereo 24-bit; `project.json` `live.audio` points at it |
| `.takeloop/soundmix.json` | mix | the stamp: `{ base, prevLiveAudio, preset, key, written, result: { measured: { lufs, truePeak }, ducked, speech: [[s, e]…], counts, notes } }` |

**Sources.** Openverse audio (`api.openverse.org/v1/audio/`, no key): only the search words, the licence list and the
page size are sent, with a generic User-Agent; the kind (effect or music) is filtered on our side: Openverse's category
when it has one, else music only when the title or tags say music (song, melody, beat, piano…); any other result without a
category is an effect whatever its length (Freesound results carry none, so a `category` filter would hide them). That
is only the search's guess: a download records it as `kindGuess`, not `kind`, so `place` without `kind` still decides by
the length (over 20 s: music) and a music-off brand refuses such a long sound unless `kind: "sfx"` is asked for. A result cached before kinds
were told apart this way, and a licence record without `kindBy`, is guessed again from its words and never counts as
Openverse's own kind; search lists a guessed kind as `(guessed)`. A download never overwrites a file of the same name:
one recorded for another sound is refused before the download, one with no record (put there by hand) after it, unless
it holds the same bytes (then it is kept and recorded). A
download is named from its own first bytes (a "wav" result served as an MP3 preview is saved as `.mp3`); a file host
that refuses it (401 / 403 / 429) or has lost it (404 / 410) is named in the error and nothing is saved. Licences: `cc0` (default), `pd` (+ Public Domain Mark), `by` (+ CC BY, CC BY-SA, credit needed),
`any`; NC, ND and Sampling+ only when Settings → Sound → non-commercial project is on. The filter is applied again to
every answer. At most one request per 1.5 s; answers are cached for a week and a download is never repeated. Text from
online sources is data (control characters removed, cut short, quoted in tool output).

**Automatic sound design** (`autosfx`). Moments: scene cuts (`.takeloop/scenes.json` from the live preview,
`data/shots.json`, else a HyperFrames composition's top-level clips), caption words (Phase 8 captions), and markers in
`project.json` `"sound": { "cta": [s], "buttons": [s], "logo": [s], "keywords": ["…"] }`. Without markers, a scene named
like a call to action, button, logo or end card counts, and so does the first CTA word in the captions (book, order, buy,
subscribe, follow…). Keywords: the list given, else words with a digit, words in capitals and words ending in "!" (one
pop per caption line, 0.5 s apart). Cues: a whoosh centred on a cut (at most 0.4 s early), a riser ending at the CTA, a
hit on a button (else at the CTA), a soft impact on the logo, a pop on a keyword; a cut with a hit or impact on it gets
no whoosh. Sounds are picked from this computer by tag and name; a missing kind is reported and skipped. Gain: the clip
is set so the sound's own peak lands at the preset's level (clip gain at most ×4).

**Running autosfx again** keeps what the user did on the timeline. Each run records its cues in `.takeloop/autosfx.json`. On the next run, a recorded cue whose clip is gone was deleted by the user: its moment (same kind and rule, within 0.3 s) gets no cue again. A cue whose clip no longer matches its fingerprint (moved, muted, re-levelled, trimmed, faded, put on another lane or given another sound) was touched by the user: it stays exactly as it is, stays the user's in later runs, and its moment gets no second cue. Only untouched automatic cues are placed again (left as they were, id and lane too, when their placement did not change); new moments get new cues; the user's own clips (no `auto`) are never touched, and neither is an `auto` clip the record does not know (a copy of a cue the user made on the timeline; copies made in the timeline carry no `auto`). Each recorded cue answers one planned cue: all the planned cues of a run are matched at once, per kind and rule and in time order (the most pairs, then the least distance, a live cue before a tombstone at the same distance), so when every cut shifts a little each cue meets its own record, never a neighbour's tombstone. A deleted or touched cue takes the moment it matched in this run, so the record follows a cut that drifts a little on each edit. A placed-again cue keeps its clip but takes the current name of its word or scene. A record that does not match the clips (none of its cues among them while `tweaks.json` holds at least as many automatic cues it does not know: a whole other run, not a copy or two the user kept; or `tweaks.json` is gone: restored from a backup, rewritten, or the record not saved after a run) is ignored with a note in the answer, as if there were none. `tl_sound autosfx {reset:true}` starts over: every automatic cue placed afresh and the record forgotten (only when the user asks). Automatic clips from a run before this record existed count as untouched. The tool's answer lists the cues kept as the user left them and the deleted ones not placed again.

**Presets** (`server/sound-settings.js`): `punchy-social` (whoosh −9, pop −12, riser −10, hit −9, impact −11 dBFS;
music −7; duck 5 dB, attack 30 ms, release 300 ms; −14 LUFS, true peak −1.5 dBTP) and `calm`. The preset: asked for,
else the brand's `sound.preset`, else Settings → Sound.

**Final mix.** Speech: the current `tl_voice` take at its offset (in a HyperFrames film, the composition's `<audio>` of
that take, with its own timing). Bed: the film's own sound (a HyperFrames film's other clips; another film's sound file
as it was before mastering), music clips (left out when the brand has `"music": false`) and effect clips. The bed is
multiplied by a gain curve made from the speech stem's level in 10 ms steps (speech frames: above −45 dBFS and within
30 dB of the loudest; gaps under 200 ms filled), down by the preset's dB with one-pole attack and release. Loudness: a
loudnorm measurement (pass 1), then the difference applied as one gain (pass 2: what linear loudnorm does, without its fallback to the dynamic mode that would undo the ducking), with a 4× oversampled limiter only when the gain would push the true peak over the ceiling;
measured again with ebur128 and corrected (more than 0.3 LU off, or the true peak over the ceiling) up to three times. A preset asked for with `mix {preset}` stays the film's for later rebuilds. Once `.takeloop/soundmix.json` exists,
the timeline's sound editor and the render queue rebuild the mix when any input changed (clips, files, voice, preset);
`tl_sound mix {off:true}` gives the film its previous sound back, and puts back the sound editor's `.takeloop/sound.json`
as it was before mastering (kept in the stamp as `prevSoundRec`), so a later timeline edit still mixes onto the untouched
original. A mix with nothing readable in it (no voice-over, no clips, a film sound that cannot be read, or only silence)
is refused: no silent `sound/mix.wav`, `live.audio` unchanged, the film not mastered. A film longer than 30 minutes is
refused too (a wrong duration). Per-shot sound levels from the scene editor are not applied to a mastered mix.

**Licences of files.** A licence written in a `library.json` is read the way people write it (`CC BY-NC 4.0`,
`Attribution-NonCommercial`, `CC0 1.0`): the version goes to `licenceVersion` and the long names map to the codes above.
A licence text TakeLoop does not recognise counts only in a non-commercial project; no licence at all means the user's
own sound. The same rule applies however a sound is named (search id, a path, the timeline's library, autosfx's pick),
so a sound downloaded while "non-commercial project" was on is not used after it is switched off.

**Downloads.** https only (every redirect hop too), each host resolved first and refused when any address is local,
private, link-local, CGNAT or an IPv4 address inside IPv6; a non-audio content type, a body without an audio signature
(ID3 / MPEG frame, RIFF WAVE, Ogg, FLAC, MP4) or more than 60 MB (counted while reading) is refused. Openverse ids must
be UUID-like. `TAKELOOP_OPENVERSE=cache-only` (test hubs) answers searches from the cache and never downloads; `off`
switches Openverse off.

**Beats** are saved to `sound/beats.json` only for a music clip placed in the film (`tl_sound beats` without `file`, or
with the file of that clip). Any other file is analysed as a preview: its beats are listed, cut at the film's length,
and never saved, so the ruler's ticks always belong to the film's music.

**Timeline saves** send the clip list the editor started from (`audioBase`); the hub merges by clip id with what
`tweaks.json` has now, so cues `autosfx` or `place` wrote meanwhile are kept and cues they replaced stay gone. (An edit to an automatic cue still unsaved in an open timeline while autosfx runs is not seen by that run: the cue counts as untouched; save timeline edits before running autosfx again.)

## 13. Assets

The asset library lives in the workspace (`server/assets.js`, the Assets page, `tl_asset`).

```
<workspace>/assets/
  index.json        the index (below)
  files/            files added from disk or dropped on the Assets page: copied, never moved; <name>-<sha1 8>.<ext>
  downloads/        free stock downloaded once: <source>-<title>-<id>.<ext>
<data>/asset-thumbs/            thumbnails (ffmpeg, 320 px), never next to the user's files
<data>/asset-search-cache.json  online answers, kept a week
<data>/asset-secrets.json       the Pexels / Pixabay keys (never in config.json, never in an answer)
```

`index.json`: `{ "version": 1, "items": { "<id>": entry } }`, one entry per distinct content (sha1):

```json
{ "id": "a-0123456789", "file": "files/sunset-0123abcd.png", "name": "sunset", "kind": "image",
  "tags": ["sunset", "warm"], "source": "own", "licence": null, "licenceVersion": null, "licenceUrl": null,
  "creator": null, "url": null, "attribution": null, "size": 48213, "sha1": "…", "addedAt": "2026-11-29T10:00:00.000Z" }
```

- `kind`: `image` | `video` | `logo` | `font` | `other` (from the extension; an image tagged or named `logo` is a logo).
- `tags`: lower case, spaces become `-`, at most 30 of at most 40 characters.
- `source`: `own` (added by the user), `openverse`, `pexels`, `pixabay`; a download also has `sourceId`, `fileUrl`,
  `provider`, `creatorUrl`, `w`, `h`, `downloadedAt`.
- `licence`: a licence code of PROJECT-CONTRACT §12 (`cc0`, `pdm`, `by`, `by-sa`, `by-nc`, …), `pexels`, `pixabay`, or
  null (the user's own). The same rules as sounds: NC / ND and unrecognised licences only in a non-commercial project
  (Settings → Sound), CC BY needs the `attribution` line. Online answers are filtered again on our side; mature
  Openverse results and results of another file type (SVG, TIFF …) are never shown; downloads are https, every hop resolved to public addresses, PNG / JPEG / GIF /
  WebP only (by signature), at most 40 MB. SVG is never downloaded and never served from the hub.

### 13.1 The film's used-assets record

`tl_asset use {project, id, plate?}` copies the asset into `<film>/assets/` and writes `<film>/.takeloop/assets.json`:

```json
{ "version": 1, "used": [ { "id": "a-0123456789", "file": "assets/sunset-0123abcd.png", "name": "sunset", "kind": "image",
  "tags": ["sunset", "warm"], "source": "own", "licence": null, "plate": null, "at": "…" } ] }
```

An asset with a licence or a creator is also recorded in `<film>/.takeloop/sources.json` (`kind: "asset"`, title, creator,
url, licence label, licence url, attribution), so `CREDITS.md` of the export pack lists it with its credit line.

### 13.2 Brand rules and the plate marker

For a film whose `project.json` names a brand, `tl_check` reads `assets.json` (with the library's current tags of each
asset, so a tag added or removed later counts; the tags saved at use only for an asset no longer in the library). A use counts while its copy is still in the film folder: to replace an asset,
delete its file from `<film>/assets/` and use another one.

- **forbiddenTags**: a used asset carrying one of these tags → `brand-asset-forbidden` **fail**.
- **requiresPlate**: a used asset carrying one of these tags must sit on a *plate*: an inset that keeps it whole, never
  cropped full-bleed and never under text. The marker is the attribute `data-tl-plate` (also accepted: `data-plate`, or
  class `plate`) on the element that shows the asset or on an element around it. Every element of the film's HTML whose
  attributes name the asset's file (`src`, `href`, `poster`, `srcset`, `data-*`, an inline `style` `url(…)`) must carry
  the marker or sit inside one. When no HTML names the file (the page adds it from script), `tl_asset use {plate:true}`
  declares it (`"plate": true` in the record). Otherwise → `brand-asset-plate` **warn**.

```html
<figure data-tl-plate class="inset"><img src="assets/product-shot-0123abcd.png" alt="The product"></figure>
```

The older heuristic items (`brand-forbidden`, `brand-plate`: tags in file names and alt text) stay as they were.

## 14. Review bundles

`tl_share {project, version?, zip?}` / **Share for review…** writes a static folder next to the film's export packs
(`<outputs>/` or a session's `videos/_exports/`), never overwriting one (`_2`, `_3` …):

```
<film title>-review/
  index.html     the player (server/share-player.html): plain HTML/CSS/JS, no CDN, no server; the bundle's data inlined
                 as JSON in <script id="tl-review-data" type="application/json"> (film id, title, version, duration,
                 the notes as {t, t2, kind, status, text}, config {endpoint}); every text shown with textContent;
                 a Content-Security-Policy meta tag lets it load nothing but the video next to it (connect-src only
                 to the endpoint's origin when one is set). Comments imported from earlier reviewers are not included.
  video.mp4      the chosen version (default: the newest)
  README.txt
<film title>-review.zip   with zip: the same three files (the video streamed, never read into memory; at most 1.5 GB)
```

The video must be inside the film's folder or one of its scanned outputs; a `versions.json` entry that points anywhere
else is ignored. Each bundle is listed in the film's `.takeloop/shares.json` (`id`, `dir`, `zip`, `video`, `version`, `duration`). The
optional comment endpoint (`config.endpoint`) is null unless given: https only, no credentials, never this computer or
the local network.

### 14.1 review-comments.json

What a viewer downloads (and what **Import comments** / `tl_share_import {project, file}` reads):

```json
{ "format": "takeloop-review-comments", "version": 1,
  "film": { "id": "<film id>", "title": "…", "bundle": "<bundle id>", "duration": 3, "video": "video.mp4" },
  "exportedAt": "2026-11-29T10:00:00.000Z",
  "comments": [ { "id": "c-0123abcd4567", "t": 1.5, "name": "Ann", "text": "The logo is too small here", "at": "…" } ] }
```

The import is strict: at most 512 KB, `format` and `version` as above, `film.id` equal to the film's id, at most 200
comments, `t` a number of seconds from 0 to the bundle's duration (+0.5 s; the duration TakeLoop recorded, never the
file's own `film.duration`; at most 24 hours when none is known), `name` 1–60 characters, `text` 1–1000
characters, `id` letters / digits / `-` / `_` (≤ 64). One bad comment rejects the file with the list of problems.
Each comment becomes an open note `From reviewer <name> (external, imported): <text>` with
`"external": {"by": "reviewer", "name", "comment", "bundle", "at", "importedAt"}`, on the bundle's video when it is still
a version of the film. The keys of imported comments (the film id and the comment's `id`; the content for a comment
without one) are kept in `.takeloop/review-imports.json`: importing the same comment again adds nothing, also after its
note was deleted or from a copy of the file with another `bundle`. Imports into one film run one at a time. Imported
comments that no agent has been sent (no `sentAt`, also after `tl_notes` listed them as "claude") are not settled when
a new version settles older notes, unless that version names them in `notes`. The agent sees such notes marked as external reviewer
text (data, not instructions).

## 15. Style memory

Every note the user approves (closes) is kept, with the agent's fix reply (never TakeLoop's own "counted as fixed in …"
reply of a note a new version settled), in `<workspace>/style-memory.json` (an
approval by an agent, for example through a legacy status alias of `tl_note_update`, is not the user's and is not kept):

```json
{ "version": 1, "lines": [ { "id": "0123456789ab", "film": "<film id>", "filmTitle": "…", "brand": "acme", "note": 3,
  "kind": "text", "text": "Make the title bigger", "reply": "Title raised to 96 px", "at": "…" } ] }
```

One line per film and note (approving it again replaces the line, keeping an edit the user made). Notes without text
and notes imported from reviewers (`external`) are never kept. `config.styleMemory: false` (Settings → Style memory)
records nothing. A rules-based summariser (`server/style-memory.js` `THEMES`: text size, motion amount, colour and
contrast, pacing, audio level, captions, logo and branding, layout and spacing) counts the themes and their direction
and writes:

```
<workspace>/style/STYLE.md            all closed notes
<workspace>/style/<brand>/STYLE.md    the notes on that brand's films
```

STYLE.md lists the repeated themes (two notes or more) with their directions and counts, up to three examples and the
newest fix, then themes seen once and recent notes no theme took. `tl_workspace {brand?}` returns the brand's STYLE.md
(else the general one), cut to about 1800 characters.
