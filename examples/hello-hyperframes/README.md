# Hello, HyperFrames

An 8-second, 1920×1080 HyperFrames composition (a root plus one sub-composition, `compositions/scenes.html`, with three clips; one paused GSAP timeline per composition) that plays in TakeLoop's live
preview with no `window.renderOut` of its own: TakeLoop injects the HyperFrames runtime from this PC and its bridge
(`docs/PROJECT-CONTRACT.md` §2.1). `render.js` is a copy of `templates/hyperframes-film/render.js`, so it renders
through TakeLoop's queue in 2-second chunks (partial re-renders included).

- Needs the HyperFrames runtime on this PC once (`npx hyperframes --version` with `HYPERFRAMES_NO_TELEMETRY=1` and
  `DO_NOT_TRACK=1` set, or Settings → HyperFrames path).
- GSAP comes from its CDN at an exact version; it is not open source and is never copied into this folder.
- No media files, no sound: the clips are plain HTML and CSS.
