# HyperFrames film starter

A film written as a [HyperFrames](https://github.com/heygen-com/hyperframes) composition (HTML + GSAP), played live and
rendered by TakeLoop with partial re-renders. Copy this folder into one of TakeLoop's watched folders (default
`<workspace>\films\<film-name>`) and build the film in `index.html`.

| File | What it is | Adapt |
|---|---|---|
| `index.html` | the composition: a root `data-composition-id` element with `data-start="0"`, `data-width`, `data-height`, `data-duration`; three clips; one paused GSAP timeline in `window.__timelines["main"]` | everything; keep the root attributes and the timeline registration |
| `render.js` | TakeLoop's chunked renderer for HyperFrames films: 2-second chunks, `ONLY=` partial re-renders, PNG screenshots, graphics-card encoder (`TAKELOOP_ENCODER`) | usually nothing |
| `package.json` | `"type": "module"`, the HyperFrames version the film is checked with (`hyperframes@x.y.z` in its scripts), an optional `puppeteer-core` | the pinned version |

## The contract

- **The root.** TakeLoop treats a folder as a HyperFrames film when `index.html` has an element with
  `data-composition-id` outside any `<template>`. Its `data-width`, `data-height` and `data-duration` give the film's
  size and length (for the live preview, the render and the review player). `data-fps` is optional and defaults to 30;
  the runtime steps the timelines on that rate's grid, and the render uses the same rate unless `FPS` says otherwise.
- **Clips.** Direct children of the root (or of a sub-composition's root) with `class="clip"`, `data-start` and
  `data-duration` in seconds. Sub-compositions are `<div data-composition-id="x" data-composition-src="compositions/x.html">`
  hosts; their content sits in a `<template>` in that file, with its own timeline registered under its own id.
- **Timelines.** One `gsap.timeline({ paused: true })` per composition, stored in `window.__timelines[<id>]`. The
  HyperFrames runtime seeks them; the page never plays them. Every frame must depend only on the time: no `Date.now()`,
  `Math.random()` or `requestAnimationFrame` loops (they would differ between the two browsers that render in parallel).
- **GSAP.** GSAP is not open source (its licence is at gsap.com/standard-license). Load it from the CDN at a pinned
  version, as `index.html` does; never copy it into the film or into TakeLoop.
- **Fonts.** Every family comes from the film's own `@font-face` (a woff2 in `assets/`) or a Google Fonts `<link>` /
  `@import`. The HyperFrames CLI injects `@font-face` rules for the fonts it knows when it serves or renders; TakeLoop
  does not, so a family named without a face (`font-family: Inter` alone) plays and renders in a fallback font, with
  other glyph widths and line breaks than `hyperframes render`. `tl_live` names such families.
- **Media.** `<video>` must be `muted` and `playsinline` (picture only). Sound is an `<audio>` element per file, with
  `data-start`, `data-duration`, and optionally `data-media-start` (trim), `data-volume` (1 = 0 dB), `data-fade-in`,
  `data-fade-out` and `data-playback-rate`. A `<video data-has-audio="true">` without `muted` also counts as sound.
  Put the files in `assets/`.

## How TakeLoop plays it

The page does not load the HyperFrames runtime itself. TakeLoop's hub serves the film at `/live/<id>/` and adds two
scripts to the root page: the runtime from your own HyperFrames install (the film's `node_modules/hyperframes`, the
version `package.json` pins in the npx cache, the newest npx copy, or Settings → HyperFrames path) and TakeLoop's bridge
(`engine-hooks/hf-bridge.js`), which gives the review player `READY`, `renderOut(t)` and `renderOutAsync(t)`. If no
runtime is found, run `npx hyperframes --version` once (with `HYPERFRAMES_NO_TELEMETRY=1` and `DO_NOT_TRACK=1` set) or
set the path in Settings.

## How TakeLoop renders it

`render.js` serves the film from a small http server inside the script, with the same two scripts added, and opens it
in headless Edge/Chrome (`--force-color-profile=srgb --hide-scrollbars --mute-audio --disable-gpu`, device scale 1).
For every frame it awaits `window.renderOutAsync(t)` (the seek, the video's new frame, fonts, a paint) and takes a PNG
screenshot. Each worker renders its 60-frame chunks forward in time; the bridge seeks the same way whatever the page saw
before, so a chunk re-rendered alone (`ONLY=3`) is byte-identical to the same chunk from a full render. The chunks are
silent: before adding the sound, TakeLoop mixes the composition's `<audio>` clips (sub-compositions included) into
`audio/mix.wav` (48 kHz stereo). A mix you made yourself (`audio/mix.wav` TakeLoop did not write, or `audio/mix.mp3`) is
used as it is and never overwritten.

Then:
1. `tl_live({project: "<folder>"})`: the film plays in TakeLoop's live preview, no render.
2. The user leaves notes and presses **Send to Claude**; fix them in `index.html`; render (`tl_render({mode: "full"})`)
   only when the user asks for it. Later fixes: `tl_render({mode: "partial", notes: [ids]})` re-renders only those
   chunks.

Run by hand (`node render.js 2` in this folder, `TAKELOOP_DIR` set to the TakeLoop folder when the film is not inside
it): `render/chunks/`, `render/video.mp4`, `audio/mix.wav` and `render/<folder>.mp4` with sound. Settings in the
environment: `WK` (browsers in parallel), `DUR`, `FPS`, `VW`/`VH` (otherwise from the root), `PREVIEW=1` (half size),
`TAKELOOP_ENCODER`, `TAKELOOP_HF_RUNTIME` (a runtime folder), `TAKELOOP_HF_GPU=1` (keep the GPU: faster for WebGL-heavy
films, but partial re-renders may then differ from the full render by a level or two in a few pixels). `puppeteer-core`
comes from this folder's `node_modules` or TakeLoop's; `ffmpeg` must be on PATH (`FFMPEG` overrides).

Speed: about 5 frames per second per browser at 1080x1920 (PNG screenshots); two browsers render a 25-second reel
(750 frames) in about 75-80 seconds.

Checking the composition with the HyperFrames CLI (`npm run lint`, `npm run preview`) is optional. Both run through
`hf.mjs`, which starts the CLI with `HYPERFRAMES_NO_TELEMETRY=1` and `DO_NOT_TRACK=1` set; set them yourself when you
run `npx hyperframes` by hand.
