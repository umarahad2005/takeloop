// Spike static server: serves a HyperFrames project dir and injects the
// HyperFrames runtime (from the detected local install) + hf-bridge.js into
// index.html only -- the same split the HyperFrames CLI file server uses
// (createFileServer: headScripts=[runtime], bodyScripts=[..., HF_BRIDGE_SCRIPT]).
// Usage: node server.mjs <projectDir> <runtimeIifePath> [port]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };

export function startServer(root, runtimePath, port = 0) {
  root = path.resolve(root);
  const bridgePath = path.join(here, 'hf-bridge.js');
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    let p = decodeURIComponent(u.pathname);
    if (p === '/__tl/hf-runtime.js') return sendFile(res, runtimePath, req);
    if (p === '/__tl/hf-bridge.js') return sendFile(res, bridgePath, req);
    if (p === '/') p = '/index.html';
    const file = path.resolve(root, '.' + p);
    if (!file.startsWith(root + path.sep) && file !== root) { res.writeHead(403); return res.end(); }
    if (p === '/index.html') {
      let html;
      try { html = fs.readFileSync(file, 'utf8'); } catch { res.writeHead(404); return res.end(); }
      const head = '<script src="/__tl/hf-runtime.js"></script>\n';
      const body = '<script src="/__tl/hf-bridge.js"></script>\n';
      html = html.includes('</head>') ? html.replace('</head>', head + '</head>') : head + html;
      html = html.includes('</body>') ? html.replace(/<\/body>(?![\s\S]*<\/body>)/, body + '</body>') : html + body;
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
      return res.end(html);
    }
    sendFile(res, file, req);
  });
  return new Promise(r => srv.listen(port, '127.0.0.1', () => r(srv)));
}

function sendFile(res, file, req) {
  let st;
  try { st = fs.statSync(file); if (!st.isFile()) throw 0; } catch { res.writeHead(404); return res.end(); }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  if (range) { // media needs range support for seeking
    const start = range[1] ? +range[1] : 0, end = range[2] ? +range[2] : st.size - 1;
    res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': end - start + 1,
      'content-range': `bytes ${start}-${end}/${st.size}` });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'accept-ranges': 'bytes' });
  fs.createReadStream(file).pipe(res);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, rt, port] = process.argv.slice(2);
  startServer(root, rt, +port || 0).then(s => console.log('listening', s.address().port));
}
