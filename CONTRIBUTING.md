# Contributing to TakeLoop

Thanks for helping. TakeLoop is a local review studio and render queue for videos that coding agents write as code.
It is plain Node 22+ with ES modules, no build step and a vanilla-JS UI. Read [CLAUDE.md](CLAUDE.md) (the rules every
contributor and agent follows) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first.

## Set up
```sh
npm ci
npm test
```
`npm test` must stay green on Windows, Linux and macOS (CI runs all three with Node 22). It never needs Electron,
ffmpeg or a browser, and it keeps its home, temp, workspace and data folders under `.test-tmp`.

## Trying a change in the app
Never run your change against your own TakeLoop install, its port 7810 or your films. Start a scratch hub on a free test
port (7797, 7798 or 7799; check `/api/ping` first) with scratch folders:

```sh
TAKELOOP_PORT=7797 TAKELOOP_DATA_DIR=/tmp/tl-data TAKELOOP_BASE_DIR=/tmp/tl-base \
TAKELOOP_GUARD=off TAKELOOP_JOBS=off TAKELOOP_NO_WINDOW=1 node server/hub.js
```
Pass the same `TAKELOOP_PORT` to every `node server/cli.js tl_… "<json>"` call, and stop the hub when you are done.
Installer work uses `--dry-run` or a fake home under `.test-tmp`; never register agents against your real profile.

## Rules of thumb
- Keep the compact ES-module style; English code, comments and UI.
- The UI (`ui/`) never imports `server/` or Node modules. Product names live in `server/brand.js` and `ui/brand.js`.
- Per-film paths go through `filmMetaDir` (`server/compat.js`), so films made before the rename keep working.
- No native modules, compiled helpers, telemetry or network calls home. Third-party tools are detected, not bundled.
- Never hard-delete user files: cleanup goes to the Recycle Bin / Trash or the archive, after the user approves.
- Do not commit private brand content (fonts, logos, footage, sound libraries); the repo ships neutral demo material only.
- Run `npm test` and `node --check` on changed files before opening a pull request, and look at the diff for private
  paths, names or tokens.

## Pull requests
Small, focused pull requests with a short description of what changed and how you checked it (tests, a scratch hub,
screenshots of UI changes made with synthetic data). By contributing you agree that your work is released under the
[MIT License](LICENSE).
