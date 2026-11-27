# Phase 0b — HyperFrames spike report (2026-11-26)

Scripts here are the spike as run; the test composition (a private project) is not included.

VERDICT: PASS, with conditions. The bridge plays, seeks out of order, shows the right clips, keeps the video in sync, renders deterministically, and works for chunked and partial renders. Two conditions:
(a) the bridge must use the "canonical seek" described below, because raw renderSeek depends on seek history;
(b) render.js must call the async path (renderOutAsync), not the sync renderOut.
Scope: proven on one real composition (GSAP plus a sub-composition plus <video> plus <audio>). Audio output was not covered.

Spike folder (all files kept): <scratch>
- hf-bridge.js: the bridge (final version). hf-bridge.v1.js is the older version, replaced by it.
- server.mjs: static server that injects the runtime and the bridge into index.html.
- lib.mjs: puppeteer helpers.
- test.mjs: play, visibility, determinism and 2-worker chunks.
- test2.mjs: continuing worker vs fresh worker, play → pause → seek back, repeated t=13 check, 404 hunt.
- bench.mjs, diffbox.mjs, probe*.mjs.
- comps/reel/: the copied composition.
- out/report.json (run 3, final), out2/report2.json, report_run1_noncanonical.json (raw renderSeek, for evidence).
- cmp/side.png: spike frames next to the shipped MP4.
Nothing was written in the repo. No hub was started (none was needed). No npm test was run. My browsers and servers are all closed. 18 leftover Chrome processes belong to someone else's render_vo.mjs and were left alone.

1. AVAILABILITY / LICENCE / TELEMETRY
- No global install and not on PATH. Two copies are in the npx cache:
  - ~/AppData/Local/npm-cache/_npx/702923228c2ce1e6/node_modules/hyperframes (0.9.72, used for the spike)
  - ~/AppData/Local/npm-cache/_npx/110f701c48e68d66 (0.9.52)
- Latest on npm is 0.9.98. The copied project pins `npx --yes hyperframes@0.9.61` in its package.json scripts.
- `hyperframes --version` printed 0.9.72; `--help` worked. I did not run `hyperframes events`.
- Skills: ~/.claude/skills/hyperframes, -core, -cli, -animation, -audio, -creative, -keyframes, -registry.
- Licence: package.json says "Apache-2.0", and `npm view hyperframes license` also says 'Apache-2.0'. The npm package ships no LICENSE file (only README, bin, dist). Repo: github.com/heygen-com/hyperframes, packages/cli.
- GSAP is a separate licence and is not open source. The compositions load it from a CDN.
  - `npm view gsap license`: "Standard 'no charge' license: https://gsap.com/standard-license." (latest 3.15.1)
  - CDN banner: "@license Copyright 2026, GreenSock. All rights reserved. Subject to the terms at https://gsap.com/standard-license."
  - TakeLoop should not bundle GSAP; the templates should load it from the CDN.
- Telemetry opt-out names actually checked in the dist (chunk-AWD2MWWL.js telemetryRuntimeOverride): HYPERFRAMES_NO_TELEMETRY and DO_NOT_TRACK (values 1/true/yes/on).
  - HYPERFRAMES_TELEMETRY appears nowhere in the dist.
  - The browser runtime has no sendBeacon or analytics URL.

2. COMPOSITION
- Copied a private 9:16 reel project into comps/reel (left out .hyperframes/).
  - 1080x1920, 25 s.
  - Root "main" plus sub-composition "strike" (compositions/strike.html, loaded through <template>).
  - Clips: b1 0–4, b2vid <video> 4–8 (data-media-start=3.6), b2t 4–8, b3 8–12, b4 12–16, b5 16–20, b6 20–25. Plus a root <audio> clip.
- It must be served over http. The runtime is injected by a server, and data-composition-src is fetched. Over file://, no runtime is present (__player undefined).

3. SEEK ENTRY POINT (0.9.72; minified names like DC/Vc change between builds, so code must depend on the globals, not these names)
- The page does not load the runtime itself. The CLI file server injects it: chunk-2YWPQARF.js createFileServer (~L1398) puts `headScripts=[getVerifiedHyperframeRuntimeSource()]` (dist/hyperframe.runtime.iife.js, sha256 in hyperframe.manifest.json) into the head of index.html, and `bodyScripts=[buildRenderModeScript(fps), HF_BRIDGE_SCRIPT]` at the end of the body. preHeadScripts are HF_EARLY_STUB and VIRTUAL_TIME_SHIM.
- The CLI bridge (HF_BRIDGE_SCRIPT, chunk-2YWPQARF.js ~L1281–1360) defines:
  `hf.seek = function(t, options) { p.renderSeek(t, options); ...__HF_VIRTUAL_TIME__.seekToTime(ms); seekSameOriginChildFrames(...) }` with `p = window.__player`.
- The engine calls it in chunk-4G6ETZGT.js:
  - seekPageTimeline (~L9659): `window.__hf.seek(t, opts)`
  - then waitForPendingSeekCompletion: `await window.__hfWaitForSeekCompletion()`
  - pollHfReady waits for `__hf.seek && __hf.duration > 0`
- Runtime's real entry, window.__player.renderSeek (hyperframe.runtime.iife.js):
  `renderSeek:(n,r)=>{let o=e.getTimeline(),i=e.getCanonicalFps(),s=o?(p3(registry,o),DC(o,n,i,r)):Vc(...);e.onDeterministicSeek(s,r),e.setIsPlaying(!1),e.onSyncMedia(s,!1),e.onRenderFrameSeek(s),e.onStatePost(!0)}`
  - DC = pause, then `tl.totalTime(quantize(t,fps))`. `{exact:true}` skips quantizing.
  - onDeterministicSeek runs the CSS/WAAPI/Lottie/anime/three adapters.
  - onSyncMedia sets <video>/<audio> currentTime.
  - onRenderFrameSeek handles clip visibility.
- Checked in the browser: in a plain page, `window.__hf.seek` is NOT callable (typeof undefined, getter `()=>b`), because only the CLI bridge installs it. So TakeLoop must call `__player.renderSeek` directly.
- Same globals in 0.9.52 and 0.9.72: renderSeek, __hfWaitForSeekCompletion, __renderReady, setPausedVideoFrameProvider.
- Manifest contract.globals: player=__player, playerReady=__playerReady, renderReady=__renderReady, timelines=__timelines, clipManifest=__clipManifest.

4. BRIDGE (hf-bridge.js, about 160 lines)
- READY = all of: `__renderReady`, `__player.renderSeek` exists, `getDuration()>0`, every [data-composition-id] has a `__timelines` entry, `document.fonts.ready`, and every video at readyState ≥ 2.
- HF_INFO = {duration, width, height, fps, ...} from the root data-duration / data-width / data-height and the canonical fps (30). Boot takes about 1.0–1.5 s.
- renderOut(t) = canonical renderSeek(t), synchronous.
- renderOutAsync(t):
  1. Register requestVideoFrameCallback on each video before the seek.
  2. renderOut(t).
  3. await __hfWaitForSeekCompletion().
  4. For each video whose currentTime changed: await 'seeked', then the frame callback (1 s timeout).
  5. Wait for fonts, then two rAF.
- Canonical seek: at boot, seek to the end and back to 0 (this primes every tween). On a backward seek, seek to 0 first, then forward to t. Both compare against `__player.getTime()`, so a play() in between is handled.
  - Why it is needed (run 1, raw renderSeek, report_run1_noncanonical.json): 4 of 11 times differed across browsers (t=6.5/9/13/17, up to 913k px, Δ≤23), and re-seeking within the same browser also differed.
  - Causes found: GSAP .to() tweens record their start values on first render (transform `none` vs `matrix(1,0,0,1,0,0)`), and overlapping fromTo tweens on #bgpulse give opacity 0 vs 0.22 when the time is reached from above.
  - The HF CLI does the same raw renderSeek. It only avoids this because each worker renders forward from 0.

5. MEASURED (run 3, final bridge; ms/frame is an upper bound because other Chrome renders were running)
- Clip visibility: 14 out-of-order seeks at frame-aligned times, including the edges 119/30, 4, 239/30, 8, 15.967, 16 and 24.9. 0 wrong, judged by computed display/visibility against ground truth taken from strike.html.
- Video sync: currentTime = 3.6 + (t−4) exactly (error 0) at every in-clip seek.
- Play: in-page rate 1.000. Video −20 ms vs the timeline after 1.8 s; about 160–200 ms behind just after the clip starts. pause → seek 4.0 / 3.5 matched a fresh browser byte for byte.
- Determinism, two separate browsers with different seek orders: 10 of 11 times byte-identical, including all 4 video times.
  - t=13 differed every time it was reached by different histories (4–56 px, max Δ1, bbox ≈ x324–823 y464–489). Cause not isolated; at raster-noise level.
  - Re-seeking within the same browser: identical.
- Sync vs async on a video frame (t=5.2): 89,034 px differed in run 2 and 0 in run 3. That is a race, so render.js must use renderOutAsync.
- Chunked render, t 4–8 s (crosses video), 30 fps, 2 chunks × 60 frames, 2 browsers in parallel, then swapped:
  - 0 of 120 frames differ between workers.
  - ffprobe -count_frames: c_000 = 60, c_001 = 60; concat (-c copy) video.mp4 = 120 frames, 1080x1920 at 30/1.
- Continuing vs fresh (the ONLY= case): one worker rendered 6–10 s straight through, a fresh worker rendered only 8–10 s. 0 of 60 frames differ (crosses the 8.0 clip edge and the video exit).
- Correctness check by eye: frames at t=5/13/21 vs the shipped HF-CLI MP4 (the project's shipped MP4) have SSIM 0.985 / 0.970 / 0.982 and look the same (cmp/side.png). The only HTTP error is a 404 on favicon.ico; the mp3 requests show ERR_ABORTED, which is normal for media range requests.
- Speed:
  - Non-video frame: renderOutAsync about 33–50 ms, PNG capture 150–245 ms.
  - Video frame: renderOutAsync about 150 ms (was 354 ms before the frame callback was registered before the seek). 0 frame-callback timeouts.
  - Chunk workers: 300–380 ms/frame.
  - Faster option for later: the runtime exposes `__hf.setPausedVideoFrameProvider`, which the CLI uses to inject frames extracted with ffmpeg.
- Not replicated: the CLI's VIRTUAL_TIME_SHIM (Date, rAF, seeded Math.random), its compile/CSS-scoping step, its video frame injection, and its deterministic font injection (dist/deterministicFonts-*.js injectDeterministicFontFaces: @font-face rules from fontData.generated for the families it knows). Compositions that use time or randomness outside GSAP would need the shim. A composition that names a family without its own @font-face or font link (the test reel's compositions/strike.html: Inter, "JetBrains Mono") renders in a fallback font in TakeLoop: other glyph widths, word spacing and line breaks than the CLI's MP4 (settled text frames SSIM 0.93-0.95 against it; TakeLoop's own renders and note pictures agree with each other). TakeLoop's rule: films declare their fonts (PROJECT-CONTRACT.md §2.1), and tl_live names undeclared families.

6. RECOMMENDED TAKELOOP INTEGRATION
- scan.js
  - filmKind: a folder whose index.html has `data-composition-id` (on the root, not inside <template>) gets the film type 'hyperframes'.
  - Read data-duration / data-width / data-height from the root; fps defaults to 30.
  - Detect the runtime in this order:
    1. the film's own node_modules/hyperframes/dist
    2. the version pinned in package.json `hyperframes@x` from the npx cache
    3. the newest `_npx/*/node_modules/hyperframes`
    4. a configured path
  - Check that the manifest exists and its sha256 matches the runtime file, and that contract.globals has player/renderReady.
  - If none is found: show "HyperFrames not found" under Optional parts and use the plan's fallback (CLI render through mode:"command").
- live.js
  - liveInfo: skip the `hasHook` renderOut check for the hyperframes type. Take fps/dur/w/h from the root attributes.
  - serve(): for the hyperframes type and index.html only, insert `<script src="/__tl/hf-runtime.js">` before </head> and `<script src="/__tl/hf-bridge.js">` before </body>, and serve both from TakeLoop (engine-hooks/hf-bridge.js plus the detected runtime). Keep it http-only, with range requests for media.
  - The UI player (ui/review/live.js) already uses READY/renderOut. It should prefer renderOutAsync when present. Note pictures cannot come from canvases, so use a server-side Puppeteer screenshot at the note time through renderOutAsync.
- templates/hyperframes-film/render.js
  - Copy of the upstream chunked script. Keep the names FPS, CH, ONLY, VW, VH, PAGE, DUR, the word "chunks", and TAKELOOP_JOB.
  - Open the page over http: a small in-process server like server.mjs that injects the runtime and the bridge. Not file://.
  - Always use the PNG screenshot path (no raw-canvas path).
  - Per frame: `await page.evaluate(t=>renderOutAsync(t))`, then Page.captureScreenshot.
  - Each worker renders its chunk forward. Canonical seek makes ONLY= re-renders byte-identical.
  - Launch Chrome with `--force-color-profile=srgb --hide-scrollbars --mute-audio`, viewport VW×VH at DSF 1.
  - Open item: the audio mix. Chunks are silent, so build audio/mix.wav from the <audio>/<video> data-start / data-media-start / data-volume / data-fade-* attributes, or use the CLI's audio, before TakeLoop muxes.
- Set HYPERFRAMES_NO_TELEMETRY=1 and DO_NOT_TRACK=1 whenever TakeLoop runs `hyperframes lint` / `check`. Never run `events`.
