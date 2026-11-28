// Renders a HyperFrames film (index.html + GSAP timelines in window.__timelines) to MP4 in 2-second chunks with
// headless Edge/Chrome (puppeteer-core) + ffmpeg, so TakeLoop can re-render only the chunks a note touches.
//
//   node render.js [workers]          → render/chunks/c_000.mp4 … (+ render/video.mp4 and render/<name>.mp4 when run by hand)
//   ONLY=2,3 node render.js           → re-renders only chunks 2 and 3 (TakeLoop's partial re-render)
//   PREVIEW=1 node render.js          → half size, at most 30 fps, render/preview/video.mp4 (quick look)
//   node render.js snap 1.5 4 8.2     → snaps/<t>.jpg stills
//
// What TakeLoop reads from this file (docs/PROJECT-CONTRACT.md): FPS, CH (frames per chunk) and the word "chunks" make
// it a chunked ("family A") script; process.env.ONLY means it can re-render single chunks; VW/VH give the size;
// PAGE is the page it opens. TakeLoop runs it as `node render.js <workers>` in this folder with DUR, WK, ONLY, PREVIEW,
// FPS, TAKELOOP_ENCODER, TAKELOOP_JOB and TAKELOOP_DIR in the environment, then joins the chunks and adds the sound
// itself (audio/mix.wav, built from the composition's <audio> clips by TakeLoop's server/hfaudio.js): with TAKELOOP_JOB
// set this script stops after the chunks. Keep those names if you adapt this script.
//
// Size, fps and length come from the composition root (data-width, data-height, data-fps, data-duration) unless VW, VH,
// FPS or DUR are set. Formats (a film with "formats" in .takeloop/project.json): TakeLoop renders each one with FORMAT,
// VW, VH and CHUNKS (render/chunks_<id> for all but the first) set; the page gets window.__format = { id, w, h } before
// its scripts and the root's data-width / data-height of the format (server/formats.js, as in the live preview). HyperFrames' runtime steps its timelines on the root's data-fps (30 when it is not set); a render at
// another rate (FPS, or PREVIEW's 30 for a 60 fps film) asks the bridge for exact seeks on its own frame grid (?hfFps=).
//
// How a frame is made (docs/takeloop/spike-hyperframes/REPORT.md in the TakeLoop folder):
// - the film is served over http by a small server inside this script, which adds the HyperFrames runtime (from the
//   film's own node_modules, the npx cache or TAKELOOP_HF_RUNTIME; never copied) and TakeLoop's bridge
//   (engine-hooks/hf-bridge.js) to the page, exactly like TakeLoop's live preview does (server/hyperframes.js);
// - per frame: await window.renderOutAsync(t) (seek, the video's new frame, fonts, a paint), then a PNG screenshot;
// - each worker renders its chunks forward in time; the bridge's canonical seek makes a chunk rendered alone (ONLY=)
//   identical to the same chunk rendered in a full run.
// Encoder: TAKELOOP_ENCODER = auto | nvenc | amf | qsv | x264 (auto: the first graphics-card encoder whose test encode
// works, else x264). A named encoder that does not work here falls back to x264.
//
// This file is neither CommonJS nor ESM specific (only dynamic import()), so it runs in a "type": "module" HyperFrames
// project as well as in a CommonJS folder.
'use strict';
(async () => {
  const fs = await import('node:fs'), path = await import('node:path'), os = await import('node:os'), http = await import('node:http');
  const { spawn, spawnSync, execFileSync } = await import('node:child_process');
  const { pathToFileURL } = await import('node:url');
  const { createRequire } = await import('node:module');
  const die = (msg, code = 2) => { console.error(msg); process.exit(code); };

  // ---------- TakeLoop's own files: TAKELOOP_DIR (set by the render queue), TAKELOOP_HOME, else a folder above this
  // script or the film that holds server/hyperframes.js (the template inside the TakeLoop folder)
  function takeloopDir() {
    const has = d => d && fs.existsSync(path.join(d, 'server', 'hyperframes.js')) && fs.existsSync(path.join(d, 'engine-hooks', 'hf-bridge.js'));
    for (const d of [process.env.TAKELOOP_DIR, process.env.TAKELOOP_HOME]) if (has(d)) return path.resolve(d);
    for (const start of [path.dirname(path.resolve(process.argv[1] || '.')), process.cwd()]) {
      for (let d = start, i = 0; i < 6; i++) { if (has(d)) return d; const up = path.dirname(d); if (up === d) break; d = up; }
    }
    return null;
  }
  const TL = takeloopDir();
  if (!TL) die('TakeLoop not found: render this film through TakeLoop, or set TAKELOOP_DIR to the TakeLoop folder.');
  const hf = await import(pathToFileURL(path.join(TL, 'server', 'hyperframes.js')).href);
  Object.assign(process.env, hf.HF_ENV);   // any HyperFrames tool started from here: no telemetry
  const BRIDGE = path.join(TL, 'engine-hooks', 'hf-bridge.js');

  // a package from this folder's node_modules, else the one TakeLoop ships with
  function load(name) {
    for (const d of [process.cwd(), TL, process.env.TAKELOOP_HOME].filter(Boolean)) { try { return createRequire(path.join(path.resolve(d), 'package.json'))(name); } catch (e) { } }
    return null;
  }
  // the browser: CHROME env (the film's own choice), else the hub's browser (TAKELOOP_BROWSER), else Edge/Chrome/Chromium
  function browserPath() {
    const c = [process.env.CHROME, process.env.TAKELOOP_BROWSER,
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Google/Chrome/Application/chrome.exe', path.join(os.homedir(), 'AppData/Local/Google/Chrome/Application/chrome.exe')].filter(Boolean);
    for (const dir of (process.env.PATH || '').split(path.delimiter)) for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable']) { if (dir && !/snap|flatpak/i.test(dir)) c.push(path.join(dir, name)); }
    for (const dir of ['/Applications', path.join(os.homedir(), 'Applications')]) for (const name of ['Google Chrome', 'Microsoft Edge', 'Chromium']) c.push(path.join(dir, name + '.app', 'Contents', 'MacOS', name));
    const f = c.find(x => {
      if (!fs.existsSync(x) || /[\\/](snap|flatpak)[\\/]/i.test(x)) return false;
      try { const real = fs.realpathSync(x), st = fs.statSync(real); if (!st.isFile() || /[\\/](snap|flatpak)[\\/]/i.test(real)) return false; fs.accessSync(real, fs.constants.X_OK); if (st.size < 65536 && /snap run|\/snap\/|flatpak run/.test(String(fs.readFileSync(real, 'utf8')))) return false; } catch { return false; }
      return true;
    });
    if (!f) die('No native Edge, Chrome or Chromium found (set TAKELOOP_BROWSER to its executable).');
    return f;
  }
  const FFMPEG = process.env.FFMPEG || 'ffmpeg';

  // ---------- the film: size, fps and length from the composition root unless the environment says
  const PAGE = process.env.PAGE || 'index.html';
  let ROOT = null; try { ROOT = hf.readRootAttrs(fs.readFileSync(path.resolve(PAGE), 'utf8')); } catch (e) { die(`${PAGE} not found in ${process.cwd()}`); }
  if (!ROOT) die(`${PAGE} is not a HyperFrames composition (no root element with data-composition-id).`);
  const PREVIEW = process.env.PREVIEW === '1';
  const FPS = +(process.env.FPS || ROOT.fps || hf.DEFAULT_FPS), CH = 60;
  const VW = +(process.env.VW || ROOT.width || 1920), VH = +(process.env.VH || ROOT.height || 1080);
  let DUR = +(process.env.DUR || ROOT.duration || 0);
  const fps = PREVIEW ? Math.min(FPS, 30) : FPS, scale = PREVIEW ? 0.5 : 1;
  // the runtime snaps every seek to 1/data-fps s (an integer or a fraction such as 30000/1001; 30 when unset or a decimal,
  // which ROOT.fps already says: hf.parseFps): a render at another rate asks the bridge to seek exactly on its own frame
  // grid instead (engine-hooks/hf-bridge.js hfFps), else frames would repeat or be unevenly spaced
  const PAGE_QUERY = Math.abs(fps - ROOT.fps) > 1e-6 ? '?hfFps=' + fps : '';
  const OUT = PREVIEW ? path.resolve('render/preview') : path.resolve(process.env.CHUNKS || 'render/chunks');
  const FORMAT = process.env.FORMAT ? { id: String(process.env.FORMAT), w: VW, h: VH } : null;
  const formats = FORMAT ? await import(pathToFileURL(path.join(TL, 'server', 'formats.js')).href) : null;
  // a brand kit and template fields (docs/PROJECT-CONTRACT.md "Brand kits", "Templates"): window.__brand and window.__vars
  // go into the page as in the live preview (server/filmdata.js); the brand's files are served under /__brand/. The
  // brand folder: TAKELOOP_BRANDS_DIR (set by the queue), else a "brands" folder above the film.
  const fd = await import(pathToFileURL(path.join(TL, 'server', 'filmdata.js')).href).catch(() => null);
  const compat = await import(pathToFileURL(path.join(TL, 'server', 'compat.js')).href).catch(() => null);
  let META = {}; try { META = JSON.parse(fs.readFileSync(path.join(compat ? compat.filmMetaDir(process.cwd()) : '.takeloop', 'project.json'), 'utf8')); } catch (e) { }
  const DATA = fd ? fd.filmData(process.cwd(), META, { logoBase: '/__brand/' }) : { brand: null, vars: null, brandDir: null };
  if (fd && fd.filmBrandName(META) && !DATA.brand) console.log(`brand "${fd.filmBrandName(META)}" not found (TAKELOOP_BRANDS_DIR or a brands folder above the film): the page renders without window.__brand`);
  // what happens once the chunks are made: a preview is renamed, a partial render stops, a render run by TakeLoop's queue
  // (TAKELOOP_JOB) stops too (the queue joins the chunks and lays the sound itself), and a render run by hand joins the
  // chunks and adds audio/mix.wav
  const afterChunks = env => env.PREVIEW === '1' ? 'preview' : env.ONLY ? 'partial' : env.TAKELOOP_JOB ? 'queue' : 'join';

  // ---------- encoders (the same table as TakeLoop's server/encoders.js; quality checked against a lossless reference)
  const ENCODER_ARGS = {
    nvenc: [['-c:v', 'h264_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', '20', '-b:v', '0', '-maxrate', '250M', '-bufsize', '500M', '-level', '5.2', '-spatial-aq', '1', '-temporal-aq', '1', '-rc-lookahead', '32', '-bf', '3', '-b_ref_mode', 'middle']],
    amf: [['-c:v', 'h264_amf', '-usage', 'transcoding', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '14', '-qp_p', '16', '-qp_b', '18', '-bf', '3'],
      ['-c:v', 'h264_amf', '-usage', 'transcoding', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '14', '-qp_p', '16', '-qp_b', '18']],
    qsv: [['-c:v', 'h264_qsv', '-preset', 'veryslow', '-global_quality', '18', '-look_ahead', '1']],
    vaapi: [['-vaapi_device', '/dev/dri/renderD128', '-vf', 'format=nv12,hwupload', '-c:v', 'h264_vaapi', '-qp', '18']],
    videotoolbox: [['-c:v', 'h264_videotoolbox', '-q:v', '65'], ['-c:v', 'h264_videotoolbox', '-b:v', '10M']],
    x264: [['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16']],
    lossless: [['-c:v', 'libx264rgb', '-preset', 'ultrafast', '-qp', '0']],   // for checks only (huge files)
  };
  const probe = args => spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=30', '-frames:v', '5', '-pix_fmt', 'yuv420p', ...args, '-f', 'null', '-'], { stdio: 'ignore', timeout: 20000, windowsHide: true }).status === 0;
  function pickEncoder() {
    const want = String(process.env.TAKELOOP_ENCODER || 'auto').toLowerCase();
    const works = n => { const candidates = ENCODER_ARGS[n] || []; return (n === 'videotoolbox' && os.arch?.() !== 'arm64' ? [...candidates].reverse() : candidates).find(probe) || null; };
    if (want === 'x264' || want === 'lossless') return { name: want, args: ENCODER_ARGS[want][0] };
    for (const n of want === 'auto' ? (process.env.TAKELOOP_ENCODER_ORDER?.split(',') || ({ Linux: ['nvenc', 'vaapi', 'qsv'], Darwin: ['videotoolbox'] })[os.type?.()] || ['nvenc', 'amf', 'qsv']) : [want]) { const a = works(n); if (a) return { name: n, args: a }; }
    if (want !== 'auto') console.log(`encoder ${want} does not work on this PC: using x264`);
    return { name: 'x264', args: ENCODER_ARGS.x264[0] };
  }
  let ENC = null;
  // ffmpeg for one chunk: PNG screenshots in, the chosen encoder out (RGB → YUV with the BT.601 matrix, flagged as such,
  // the same as TakeLoop's other films)
  function encoder(out) {
    const encodeArgs = [...ENC.args], filterAt = encodeArgs.indexOf('-vf'), extraFilter = filterAt >= 0 ? encodeArgs.splice(filterAt, 2)[1] : '';
    const pix = ENC.name === 'lossless' ? ['-pix_fmt', 'rgb24'] : ['-vf', `scale=out_color_matrix=bt601:out_range=tv${extraFilter ? ',' + extraFilter : ''}`, '-pix_fmt', 'yuv420p', '-colorspace', 'smpte170m', '-color_range', 'tv'];
    return spawn(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-', ...encodeArgs, ...pix, '-r', String(fps), out], { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
  }

  // ---------- the runtime and the film server (the same injection as TakeLoop's live preview)
  const rt = await hf.locateRuntime({ filmDir: process.cwd(), config: process.env.TAKELOOP_HF_RUNTIME ? { hyperframes: { runtimeDir: process.env.TAKELOOP_HF_RUNTIME } } : null });
  if (!rt.ok) die(rt.reason);
  console.log(`HyperFrames runtime ${rt.version || '?'} (${rt.source})${rt.pinMissing ? `; the film pins ${rt.pinned}, which is not on this PC` : ''}`);
  const MIME = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
    '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.aac': 'audio/aac', '.flac': 'audio/flac',
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json' };
  const FILM = process.cwd(), PAGE_FILE = path.resolve(FILM, PAGE);
  const samePath = (a, b) => process.platform === 'win32' || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b;
  function sendFile(req, res, file, type) {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); return res.end(); }
      const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
      const m = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range).trim());
      if (m && (m[1] || m[2])) {   // media seeks need range requests
        let a = m[1] ? +m[1] : Math.max(0, st.size - +m[2]), b = m[1] && m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
        if (a > b || a >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
        res.writeHead(206, { ...head, 'Content-Length': b - a + 1, 'Content-Range': `bytes ${a}-${b}/${st.size}` });
        return req.method === 'HEAD' ? res.end() : fs.createReadStream(file, { start: a, end: b }).pipe(res);
      }
      res.writeHead(200, { ...head, 'Content-Length': st.size });
      return req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(res);
    });
  }
  const server = http.createServer((req, res) => {
    let rel; try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
    if (rel === hf.RUNTIME_PATH) return sendFile(req, res, rt.runtimeFile, MIME['.js']);
    if (rel === hf.BRIDGE_PATH) return sendFile(req, res, BRIDGE, MIME['.js']);
    if (rel === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (rel.startsWith('/__brand/')) { const bf = fd && fd.brandFile(DATA.brandDir, rel.slice(9)); if (!bf) { res.writeHead(404); return res.end(); } return sendFile(req, res, bf, MIME[path.extname(bf).toLowerCase()] || 'application/octet-stream'); }
    const f = path.resolve(FILM, '.' + (rel.endsWith('/') ? rel + 'index.html' : rel));
    if (f !== FILM && !f.startsWith(FILM + path.sep)) { res.writeHead(403); return res.end(); }
    const type = MIME[path.extname(f).toLowerCase()] || 'application/octet-stream';
    if (/\.html?$/i.test(f)) {
      // the runtime and the bridge go into the film's page only: a sub-composition file without a <template> wrapper looks
      // like a root page, and the runtime fetch()es it (Sec-Fetch-Dest: empty) to mount it, where a second runtime must
      // never arrive
      const isPage = samePath(f, PAGE_FILE) && req.headers['sec-fetch-dest'] !== 'empty';
      return fs.readFile(f, 'utf8', (err, html) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); const page = isPage ? (FORMAT ? formats.formatHtml(hf.injectHyperframes(html), FORMAT, { hyperframes: true }) : hf.injectHyperframes(html)) : html;
        res.end(isPage && fd ? fd.dataHtml(page, DATA) : page);
      });
    }
    sendFile(req, res, f, type);
  });
  await new Promise((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', ok); });
  const BASE = `http://127.0.0.1:${server.address().port}/`;
  const stopServer = () => { try { server.closeAllConnections?.(); server.close(); } catch (e) { } };

  // ---------- one browser per worker
  const puppeteer = load('puppeteer-core');
  if (!puppeteer) die('puppeteer-core not found: run "npm install" in this folder (or render through TakeLoop, which ships it).');
  const exe = browserPath();
  // --disable-gpu: with GPU rasterisation, large animated text came out 1-2 levels different in a few dozen pixels
  // from one run to the next (measured on a real reel: 1-20 frames of a 60-frame chunk); in software every run gave the
  // same bytes, so a chunk rendered alone (ONLY=) matches the full render. TAKELOOP_HF_GPU=1 keeps the GPU (WebGL-heavy
  // films render faster, partial re-renders may then differ at that noise level). TakeLoop's note pictures use the same
  // flags (server/hyperframes.js HF_BROWSER_ARGS; a test keeps the two lists equal).
  // a cold browser start can take longer than puppeteer's 30 s on a busy PC (then a misleading "already running"
  // error follows): 90 s, and one more try with a fresh profile
  const launch = async (n = 1) => { try { return await launchOnce(); } catch (e) { if (n >= 2) throw e; console.log(`the browser did not start (${String(e.message).split(String.fromCharCode(10))[0]}); trying again`); return launch(n + 1); } };
  // every browser gets its own profile folder in the temp folder, removed once it exits (each try a fresh one). With
  // puppeteer's default folder, Windows reported any failed start ("Target closed" on a busy PC) as "The browser is
  // already running for …puppeteer_dev_chrome_profile…" (the new browser's own lockfile) and the folder stayed behind
  const profiles = new Set(), dropProfile = d => { if (profiles.delete(d)) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { } };
  process.on('exit', () => { for (const d of [...profiles]) dropProfile(d); });
  const launchOnce = async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tl-chrome-${process.pid}-`)); profiles.add(dir);
    try {
      const br = await puppeteer.launch({ executablePath: exe, headless: true, protocolTimeout: 0, timeout: 90000, userDataDir: dir,
        args: ['--force-color-profile=srgb', '--hide-scrollbars', '--mute-audio', '--force-device-scale-factor=1', '--no-first-run', '--autoplay-policy=no-user-gesture-required',
          '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--font-render-hinting=none',
          ...(process.env.TAKELOOP_HF_GPU === '1' ? [] : ['--disable-gpu'])] });
      const proc = br.process(); if (proc) proc.once('exit', () => dropProfile(dir));
      return br;
    } catch (e) { dropProfile(dir); throw e; }
  };
  async function openPage(br) {
    const p = await br.newPage();
    p.on('pageerror', e => console.error('PAGE ERROR', e.message));
    await p.setViewport({ width: VW, height: VH, deviceScaleFactor: 1 });
    // a script from a CDN (GSAP) that fails to load leaves the page without its timelines: say which request failed and
    // load the page again (3 tries in all) before giving up
    const failed = [];
    p.on('requestfailed', r => { if (!/^data:/.test(r.url()) && !/\.(mp3|wav|m4a|aac|ogg|mp4|webm|mov)(\?|$)/i.test(r.url())) failed.push(r.url() + ' (' + (r.failure()?.errorText || 'failed') + ')'); });
    for (let attempt = 1; ; attempt++) {
      failed.length = 0;
      await p.goto(BASE + PAGE.split(/[\\/]/).map(encodeURIComponent).join('/') + PAGE_QUERY, { waitUntil: 'load', timeout: 120000 });
      await p.waitForFunction('window.READY === true || !!window.HF_ERROR', { timeout: 120000 });
      const err = await p.evaluate('window.HF_ERROR || null');
      if (!err) break;
      if (failed.length) console.error('the page could not load: ' + failed.join(', '));
      if (attempt >= 3 || !failed.length) throw Object.assign(new Error(err), { fatal: true });
      console.error(`loading the page again (try ${attempt + 1} of 3)`);
    }
    const cdp = await p.target().createCDPSession();
    const shot = async (t, format = 'png') => {
      const e = await p.evaluate(async t => { try { await window.renderOutAsync(t); return null; } catch (e) { return String(e.stack || e); } }, t);
      // a failed seek is never encoded: the chunk fails, and the retry loop restarts the browser and renders it again
      if (e) throw new Error('renderOutAsync(' + t + ') failed: ' + e);
      const { data } = await cdp.send('Page.captureScreenshot', { format, ...(format === 'jpeg' ? { quality: 92 } : {}), optimizeForSpeed: true, clip: { x: 0, y: 0, width: VW, height: VH, scale } });
      return Buffer.from(data, 'base64');
    };
    return { page: p, shot };
  }
  async function shotChunk(w, a, b, tmp, hold) {
    const ff = hold.ff = encoder(tmp), closed = new Promise(r => ff.on('close', r));
    ff.stdin.on('error', () => { });
    for (let f = a; f < b; f++) { const buf = await w.shot(f / fps); if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r)); }
    ff.stdin.end(); return { ff, code: await closed };
  }

  try {
    if (process.argv[2] === 'snap') {
      const br = await launch();
      try { const w = await openPage(br); fs.mkdirSync('snaps', { recursive: true }); for (const a of process.argv.slice(3)) fs.writeFileSync(`snaps/${a}.jpg`, await w.shot(+a, 'jpeg')); }
      finally { await br.close(); }
      return;
    }
    // no data-duration on the root and no DUR: the runtime's own length
    if (!(DUR > 0)) {
      const br = await launch();
      try { const w = await openPage(br); DUR = +(await w.page.evaluate('window.HF_INFO && window.HF_INFO.duration')) || 0; } finally { await br.close(); }
      if (!(DUR > 0)) die('The film has no length: set data-duration on the root composition (or DUR).');
      console.log(`length from the runtime: ${DUR}s`);
    }
    const TOTAL = Math.round(DUR * fps);
    const W = Math.max(1, +process.argv[2] || +process.env.WK || 2);
    fs.mkdirSync(OUT, { recursive: true });
    const chunkFrames = PREVIEW ? TOTAL : CH, nCh = Math.ceil(TOTAL / chunkFrames);
    const cf = c => path.join(OUT, `c_${String(c).padStart(3, '0')}.mp4`);
    const only = !PREVIEW && process.env.ONLY ? process.env.ONLY.split(',').map(Number) : null;
    // a chunk already on disk is kept (a stopped render resumes); TakeLoop moves the chunks it wants again out of the way
    const queue = []; for (let c = 0; c < nCh; c++) if ((PREVIEW || !fs.existsSync(cf(c))) && (!only || only.includes(c))) queue.push(c);
    console.log(`${queue.length}/${nCh} chunks to render`);   // TakeLoop reads this line and the "chunk N ok — D done" ones for its progress bar
    if (!queue.length) { console.log('done 0s'); return; }
    console.log(`${VW}x${VH}, ${fps} fps, ${DUR}s, ${TOTAL} frames`);
    if (PAGE_QUERY) console.log(`${fps} fps differs from the composition's ${ROOT.fps}: exact seeks on the ${fps} fps grid`);
    ENC = pickEncoder(); console.log(`encoder: ${ENC.name} (${ENC.args[1]})`);
    const T0 = Date.now(); let done = 0, frames = 0;
    // a chunk that takes far longer than it should (a hung page or ffmpeg) is killed and rendered again, up to 3 times
    const budget = n => 60000 + n * 2000;
    await Promise.all(Array.from({ length: Math.min(W, queue.length) }, async (_, id) => {
      let br = await launch(), w;
      try { w = await openPage(br); } catch (e) { await br.close().catch(() => { }); throw e; }
      const restart = async () => { try { await Promise.race([br.close(), new Promise(r => setTimeout(r, 5000))]); } catch (e) { } try { br.process() && br.process().kill(); } catch (e) { } br = await launch(); w = await openPage(br); };
      try {
        while (queue.length) {
          const c = queue.shift(), a = c * chunkFrames, b = Math.min(TOTAL, a + chunkFrames), tmp = cf(c) + '.tmp.mp4';
          for (let attempt = 1; ; attempt++) {
            const hold = {}; let timer = null;
            const run = shotChunk(w, a, b, tmp, hold).then(r => r.code);
            const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`chunk ${c} took longer than ${budget(b - a) / 1000}s`)), budget(b - a)); });
            try {
              const code = await Promise.race([run, timeout]);
              if (code !== 0) throw new Error(`ffmpeg failed on chunk ${c} (code ${code})`);
              break;
            } catch (e) {
              run.catch(() => { }); try { hold.ff && hold.ff.kill(); } catch (x) { }
              if (attempt >= 4 || e.fatal) throw e;
              console.log(`[w${id}] chunk ${c}: ${e.message}; trying again (${attempt}/3)`);
              await restart();
            } finally { clearTimeout(timer); }
          }
          fs.renameSync(tmp, cf(c));
          done++; frames += b - a; console.log(`[w${id}] chunk ${c} ok — ${done} done, ${queue.length} queued, ${((Date.now() - T0) / 1000).toFixed(0)}s`);
        }
      } finally { await br.close().catch(() => { }); }
    }));
    const sec = (Date.now() - T0) / 1000;
    console.log(`rendered ${frames} frames in ${sec.toFixed(1)}s (${(frames / sec).toFixed(1)} fps, encoder ${ENC.name})`);

    const next = afterChunks(process.env);
    if (next === 'preview') { fs.renameSync(cf(0), path.join(OUT, 'video.mp4')); console.log('preview done: render/preview/video.mp4'); return; }
    if (next === 'partial') { console.log('partial done'); return; }
    if (next === 'queue') { console.log('chunks done: TakeLoop joins them and adds the sound'); return; }
    // run by hand: the joined picture, the composition's sound (audio/mix.wav) and the film with its sound
    const sfx = FORMAT && process.env.CHUNKS && !/[\\/]chunks$/.test(process.env.CHUNKS) ? '_' + FORMAT.id : '';   // a non-default format
    fs.writeFileSync(`render/list${sfx}.txt`, Array.from({ length: nCh }, (_, c) => `file '${cf(c).split(path.sep).join('/')}'`).join('\n'));
    execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', `render/list${sfx}.txt`, '-c', 'copy', `render/video${sfx}.mp4`]);
    try {
      const au = await import(pathToFileURL(path.join(TL, 'server', 'hfaudio.js')).href);
      console.log(au.describeMix(await au.ensureMix(FILM, { page: PAGE, ffmpeg: FFMPEG, duration: DUR })));
    } catch (e) { console.log('sound: ' + e.message); }
    if (fs.existsSync('audio/mix.wav')) {
      const name = path.basename(process.cwd()) + sfx;
      execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', `render/video${sfx}.mp4`, '-i', 'audio/mix.wav', '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', `render/${name}.mp4`]);
      console.log(`done: render/${name}.mp4`);
    }
    console.log('done', sec.toFixed(0) + 's');
  } finally { stopServer(); }
})().catch(e => { console.error(e.stack || e); process.exit(1); });
