// Batches (docs/PROJECT-CONTRACT.md "Batches"): one template + the rows of a CSV (pasted text, a local .csv file or a
// published Google Sheet CSV link) = one real film per row, rendered one after another through the queue.
//   <films>/<batch>/batch.json        rows, column → field mapping, field values, film per row, what each row was built
//                                     from (template source hash + values hash), last render per format
//   <films>/<batch>/_template/        the batch's own copy of the template: the agent fixes it once for every row
//   <films>/<batch>/<row-slug>/       a film made with server/templates.js createFilm (live preview, notes, versions)
//   <outputs>/batches/<batch>/<name>  each finished render under the batch's name pattern ({package}_{date}_{format}.mp4),
//                                     a hard link to the render in the row's folder (a copy on another drive)
// Invalid rows (missing required value, text too long, a file that is not there) are flagged and never rendered. A
// change of the template copy or of a row's values marks the row "stale"; re-render affected rows makes those films
// again from the template (notes and versions stay) and queues only them. Queue jobs carry group "batch:<id>": the queue
// runs a group one job at a time and one cancel stops it (server/jobs.js).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dns from 'node:dns';
import { config } from './config.js';
import { outputsDir } from './ciktilar-dir.js';
import { isInside, norm } from './util.js';
import { NAME_RE } from './filmdata.js';
import { formatProblems, parseFormats } from './formats.js';
import { getTemplate, readTemplateDir, createFilm, rebuildFilm, fieldProblem, MEDIA_EXT, isUrl, slugify, filmsTarget, copyDir, SKIP, templateSourceHash, isFileAt } from './templates.js';
import { brandsDir } from './brands.js';
import { BATCH_FILE, TEMPLATE_DIR, isBatchDir } from './batch-shape.js';
import { privateHost, resolvesPrivate, isUncPath } from './netcheck.js';
import { inSessionRoot, sessionInto } from './session-dir.js';
export { BATCH_FILE, TEMPLATE_DIR, privateHost };

// MAX_JOBS: renders of one batch in the queue at once, counting those already queued (the queue's jobs.json keeps its
// newest 200 entries across a restart)
// MAX_COLUMNS: a CSV's columns (every row is kept at the header's width, so a wide header would multiply memory);
// URL_*: media links are checked a few at a time, all of them within URL_DEADLINE_MS, and remembered URL_CACHE_MS
export const MAX_BYTES = 2 * 1024 * 1024, MAX_ROWS = 500, MAX_COLUMNS = 200, MAX_JOBS = 150, FETCH_MS = 15e3, URL_CHECK_MS = 6e3;
export const URL_CONCURRENCY = 6, URL_DEADLINE_MS = 30e3, URL_CACHE_MS = 5 * 60e3;
export const DEFAULT_PATTERN = '{template}_{row}';
const err = (message, code = 400) => Object.assign(new Error(message), { code });
const ACTIVE = new Set(['queued', 'running']);

// ---------- injectable parts (tests): fetch, the queue, the scan
// lookup: the host name check before a fetch; a stand-in fetch (tests) comes without one unless it is given too
const realDeps = () => ({ fetch: (...a) => globalThis.fetch(...a), lookup: dns.promises.lookup, jobs: null, project: null, rescan: async () => { }, emit: () => { } });
let deps = realDeps();
export function configureBatch(over) { deps = over ? { ...deps, ...(over.fetch && !('lookup' in over) ? { lookup: null } : {}), ...over } : realDeps(); }
const lookupFor = f => (f === deps.fetch ? deps.lookup : null);
const Q = async () => deps.jobs || (deps.jobs = await import('./jobs.js'));
const projectOf = async id => (deps.project || (deps.project = (await import('./scan.js')).project))(id);

// ---------- CSV
// the delimiter of the first record: comma, semicolon (spreadsheets in many European locales) or tab, outside quotes
export function detectDelimiter(text) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') { if (q && text[i + 1] === '"') { i++; continue; } q = !q; continue; }
    if (!q && (c === '\n' || c === '\r')) break;
    if (!q && c in counts) counts[c]++;
  }
  return counts[';'] > counts[','] && counts[';'] >= counts['\t'] ? ';' : counts['\t'] > counts[','] ? '\t' : ',';
}
// RFC 4180 and what spreadsheets write: quoted cells with "" for a quote, line breaks inside quotes, CRLF / LF / CR,
// a UTF-8 BOM, blank lines skipped. Returns { headers, rows: string[][], delimiter, warnings }. At most maxColumns
// columns (more in the first line is an error; extra cells in a later line are dropped) and maxRows rows.
export function parseCsv(input, { delimiter = null, maxColumns = MAX_COLUMNS, maxRows = MAX_ROWS } = {}) {
  const text = String(input ?? '').replace(/^\uFEFF/, '');
  const d = delimiter || detectDelimiter(text);
  const records = [], warnings = [];
  let row = [], cell = '', q = false, quoted = false, line = 1, startLine = 1, extra = 0;
  const endCell = () => {
    if (row.length >= maxColumns) {
      if (!records.length) throw err(`The CSV has more than ${maxColumns} columns; a batch takes at most ${maxColumns}.`);
      if ((quoted ? cell : cell.trim()) !== '') extra++;
    } else row.push(quoted ? cell : cell.trim());
    cell = ''; quoted = false;
  };
  const endRow = () => {
    endCell();
    if (row.some(c => c !== '')) {
      if (records.length > maxRows) throw err(`The CSV has more than ${maxRows} rows; a batch takes at most ${maxRows}.`);
      records.push({ cells: row, line: startLine, extra });
    }
    row = []; extra = 0;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else { if (c === '\n') line++; cell += c; }
      continue;
    }
    if (c === '"' && cell.trim() === '') { q = true; quoted = true; cell = ''; continue; }
    if (c === d) { endCell(); continue; }
    if (c === '\r' || c === '\n') { if (c === '\r' && text[i + 1] === '\n') i++; endRow(); line++; startLine = line; continue; }
    if (quoted) continue;   // text after a closing quote ("a"b): dropped, as spreadsheets do
    cell += c;
  }
  if (q) throw err(`The CSV has an opening quote that is never closed (the record starting on line ${startLine}).`);
  if (cell !== '' || row.length) endRow();
  if (!records.length) return { headers: [], rows: [], delimiter: d, warnings };
  const seen = new Map();
  const headers = records[0].cells.map((h, i) => {
    let n = String(h).trim() || `column ${i + 1}`;
    const k = n.toLowerCase(); if (seen.has(k)) { seen.set(k, seen.get(k) + 1); n = `${n} (${seen.get(k)})`; } else seen.set(k, 1);
    return n;
  });
  const rows = records.slice(1).map(r => {
    if ((r.cells.length > headers.length && r.cells.slice(headers.length).some(c => c !== '')) || r.extra) warnings.push(`line ${r.line}: ${r.cells.length + r.extra} cells for ${headers.length} columns (the extra cells are ignored)`);
    return headers.map((_, i) => r.cells[i] ?? '');
  });
  return { headers, rows, delimiter: d, warnings };
}

// ---------- CSV links
// privateHost (server/netcheck.js): public internet only, never this PC, the local network or a name only it knows
const SHEET_HINT = 'In Google Sheets: File → Share → Publish to web, pick the sheet and "Comma-separated values (.csv)", then copy that link.';
// a link TakeLoop may read a CSV from: https, public, and either a Google Sheet's published CSV
// (…/spreadsheets/d/e/<id>/pub?output=csv, …/spreadsheets/d/<id>/export?format=csv, …/gviz/tq?tqx=out:csv) or a file ending in .csv
export function checkCsvUrl(u) {
  let url; try { url = new URL(String(u ?? '').trim()); } catch { throw err('Not a link: give the full https:// address of the CSV.'); }
  if (url.protocol !== 'https:') throw err('Only https:// links are read (the CSV travels encrypted).');
  if (url.username || url.password) throw err('A link with a user name or password in it is refused.');
  if (privateHost(url.hostname)) throw err('Only addresses on the public internet are read, never this computer or the local network.');
  const q = url.searchParams;
  if (url.hostname === 'docs.google.com' && url.pathname.startsWith('/spreadsheets/')) {
    const ok = (/\/pub(html)?$/.test(url.pathname) && q.get('output') === 'csv') || (/\/export$/.test(url.pathname) && q.get('format') === 'csv') || (/\/gviz\/tq$/.test(url.pathname) && /out:csv/.test(q.get('tqx') || ''));
    if (!ok) throw err('This Google Sheets link is not a CSV link. ' + SHEET_HINT);
    return { url: url.href, kind: 'google-sheet' };
  }
  if (!/\.csv$/i.test(url.pathname)) throw err('The link must be a published Google Sheet CSV or a file ending in .csv.');
  return { url: url.href, kind: 'csv' };
}
const REDIRECT = new Set([301, 302, 303, 307, 308]);
// a time limit for one fetch: a timer that keeps the process alive while it waits (AbortSignal.timeout does not, so an
// answer that never comes could end the event loop before the limit), cleared when the fetch is done
function timeLimit(ms) {
  const c = new AbortController();
  const timer = setTimeout(() => c.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
  return { signal: c.signal, clear: () => clearTimeout(timer) };
}
// the CSV behind a link: redirects followed by hand (each hop https and public again), no cookies or credentials, a
// time limit for the whole fetch and at most maxBytes read
export async function fetchCsv(u, { fetch: f = deps.fetch, lookup = lookupFor(f), timeoutMs = FETCH_MS, maxBytes = MAX_BYTES } = {}) {
  const first = checkCsvUrl(u);
  let url = first.url;
  const { signal, clear } = timeLimit(timeoutMs);
  try {
    for (let hop = 0; hop < 6; hop++) {
      if (await resolvesPrivate(new URL(url).hostname, lookup)) throw err('Only addresses on the public internet are read, never this computer or the local network (the name leads there).');
      const r = await f(url, { method: 'GET', redirect: 'manual', credentials: 'omit', headers: { Accept: 'text/csv, text/plain;q=0.9, */*;q=0.1' }, signal });
      if (REDIRECT.has(r.status)) {
        const loc = r.headers?.get?.('location'); if (!loc) throw err(`The link answered ${r.status} without saying where to.`);
        const next = new URL(loc, url);
        if (next.protocol !== 'https:' || next.username || next.password || privateHost(next.hostname)) throw err('The link sent TakeLoop on to an address it does not read (not https, or not on the public internet).');
        url = next.href; continue;
      }
      if (!r.ok) throw err(`The link answered ${r.status}${r.statusText ? ' ' + r.statusText : ''}.${first.kind === 'google-sheet' && [401, 403, 404].includes(r.status) ? ' Is the sheet published? ' + SHEET_HINT : ''}`);
      const ct = r.headers?.get?.('content-type') || '';
      if (/text\/html/i.test(ct)) throw err('The link gave a web page, not a CSV' + (first.kind === 'google-sheet' ? ' (the sheet is not published as CSV). ' + SHEET_HINT : '.'));
      if (+(r.headers?.get?.('content-length') || 0) > maxBytes) throw err(`The CSV is larger than ${Math.round(maxBytes / 1048576)} MB.`);
      const { text, encoding } = await readCapped(r, maxBytes);
      return { text, encoding, url, kind: first.kind };
    }
    throw err('The link redirected too many times.');
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw err(`The link did not answer within ${Math.round(timeoutMs / 1000)} s.`);
    throw e;
  } finally { clear(); }
}
async function readCapped(r, maxBytes) {
  const chunks = []; let n = 0;
  const reader = r.body?.getReader?.();
  if (!reader) { const t = await r.text(); if (Buffer.byteLength(t) > maxBytes) throw err(`The CSV is larger than ${Math.round(maxBytes / 1048576)} MB.`); return { text: t, encoding: 'utf-8' }; }
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    n += value.byteLength;
    if (n > maxBytes) { try { await reader.cancel(); } catch { } throw err(`The CSV is larger than ${Math.round(maxBytes / 1048576)} MB.`); }
    chunks.push(Buffer.from(value));
  }
  return decodeCsv(Buffer.concat(chunks));
}
// CSV bytes → text, whatever a spreadsheet saved: a UTF-8 BOM, UTF-16 with a BOM (Excel "Unicode Text") or without
// one (a zero in every other byte), UTF-8, else Windows-1252 (Excel's "CSV (Comma delimited)" in Western locales).
// → { text, encoding } (the page's file reader does the same in ui/csv-decode.js)
export function decodeCsv(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const out = (text, encoding) => ({ text, encoding });
  const dec = (enc, from = 0) => new TextDecoder(enc, { ignoreBOM: true }).decode(b.subarray(from));
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return out(dec('utf-8', 3), 'utf-8');
  if (b[0] === 0xff && b[1] === 0xfe) return out(dec('utf-16le', 2), 'utf-16le');
  if (b[0] === 0xfe && b[1] === 0xff) return out(dec('utf-16be', 2), 'utf-16be');
  const n = Math.min(b.length, 4096) & ~1; let even = 0, odd = 0;
  for (let i = 0; i < n; i++) if (b[i] === 0) { if (i % 2) odd++; else even++; }
  if (n >= 4 && odd >= n / 4 && !even) return out(dec('utf-16le'), 'utf-16le');
  if (n >= 4 && even >= n / 4 && !odd) return out(dec('utf-16be'), 'utf-16be');
  try { return out(new TextDecoder('utf-8', { fatal: true }).decode(b), 'utf-8'); } catch { }
  return out(dec('windows-1252'), 'windows-1252');
}
// one of csv (text), csvPath (a .csv file on this PC) or csvUrl → { text, kind, path?, url?, baseDir? }
export async function readCsvSource({ csv, csvPath, csvUrl } = {}, { fetch: f } = {}) {
  const given = [csv != null && csv !== '', !!csvPath, !!csvUrl].filter(Boolean).length;
  if (given !== 1) throw err('Give exactly one of csv (the CSV text), csvPath (a .csv file on this computer) or csvUrl (a published Google Sheet CSV link).');
  if (csvPath && isUncPath(String(csvPath))) throw err('csvPath on a network share (\\\\server\\share) is refused: copy the CSV to this computer.');
  if (csvUrl) { const r = await fetchCsv(csvUrl, f ? { fetch: f } : {}); return { text: r.text, encoding: r.encoding, kind: r.kind, url: r.url }; }
  if (csvPath) {
    const p = path.resolve(String(csvPath));
    if (!path.isAbsolute(String(csvPath))) throw err('csvPath must be a full path (e.g. D:\\data\\offers.csv).');
    if (!/\.(csv|tsv|txt)$/i.test(p)) throw err('csvPath must be a .csv (or .tsv / .txt) file.');
    let st; try { st = fs.statSync(p); } catch { throw err('CSV file not found: ' + p, 404); }
    if (!st.isFile()) throw err('Not a file: ' + p);
    if (st.size > MAX_BYTES) throw err(`The CSV is larger than ${MAX_BYTES / 1048576} MB.`);
    const d = decodeCsv(fs.readFileSync(p));
    return { text: d.text, encoding: d.encoding, kind: 'file', path: p, baseDir: path.dirname(p) };
  }
  const text = String(csv);
  if (Buffer.byteLength(text) > MAX_BYTES) throw err(`The CSV is larger than ${MAX_BYTES / 1048576} MB.`);
  return { text, kind: 'text' };
}

// ---------- columns → fields
const key = s => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
// each field's column: the one named like its id or label (case, spaces and punctuation aside), unless `override`
// says otherwise ({ fieldId: "Column header" | null }). Returns { mapping, problems, unused }.
export function autoMapping(fields, headers, override = null) {
  const mapping = {}, problems = [], byKey = new Map(headers.map(h => [key(h), h]));
  for (const f of fields) mapping[f.id] = byKey.get(key(f.id)) ?? byKey.get(key(f.label)) ?? null;
  for (const [fid, col] of Object.entries(override || {})) {
    if (!fields.some(f => f.id === fid)) { problems.push(`mapping: "${fid}" is not a field of the template (fields: ${fields.map(f => f.id).join(', ')})`); continue; }
    if (col == null || col === '') { mapping[fid] = null; continue; }
    const hit = headers.find(h => h === col) ?? byKey.get(key(col));
    if (!hit) problems.push(`mapping: no column "${col}" for ${fid} (columns: ${headers.join(', ')})`);
    else mapping[fid] = hit;
  }
  for (const f of fields) if (f.required && !mapping[f.id]) problems.push(`No column for the required field "${f.label || f.id}" (columns: ${headers.join(', ') || 'none'}).`);
  const used = new Set(Object.values(mapping).filter(Boolean));
  return { mapping, problems, unused: headers.filter(h => !used.has(h)) };
}
// a row's cells → { fieldId: text } by the mapping (unmapped fields absent)
export function rowInput(fields, headers, cells, mapping) {
  const out = {};
  for (const f of fields) { const col = mapping[f.id]; if (col) out[f.id] = String(cells[headers.indexOf(col)] ?? ''); }
  return out;
}

// ---------- values and their checks
// spreadsheet spellings made exact: "29" → 29, "ffcc00" / "#fc0" → "#ffcc00", "2026/12/1" → "2026-12-01"
// decimalComma (a semicolon CSV, as spreadsheets in comma-decimal locales write it): "29,90" → 29.9; "1.234,50" (dots
// for thousands, a decimal comma) is read anywhere; a bare "1,234" elsewhere stays text (it may mean one thousand);
// in a semicolon CSV "1.234" is 1234 (dots group thousands there; "0.500" and "1.5" stay decimals)
export function normalizeValue(f, s, { decimalComma = false } = {}) {
  if (typeof s === 'number') return s;
  const v = String(s ?? '').trim();
  if (v === '') return '';
  if (f.type === 'number') {
    let t = v.replace(/[\s\u00a0]/g, '');
    if (/^[-+]?\d{1,3}(\.\d{3})+,\d+$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
    else if (decimalComma && /^[-+]?\d+,\d+$/.test(t)) t = t.replace(',', '.');
    else if (decimalComma && /^[-+]?[1-9]\d{0,2}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');   // 1.234: dots group thousands there
    return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? Number(t) : v;
  }
  if (f.type === 'color') { let c = v.startsWith('#') ? v : /^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v) ? '#' + v : v; if (/^#[0-9a-f]{3}$/i.test(c)) c = '#' + [...c.slice(1)].map(x => x + x).join(''); return /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : v; }
  if (f.type === 'date') { const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(v); return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : v; }
  return v;
}
const label = f => f.label || f.id;
// does a media URL answer? true, or the reason it does not. Redirects are followed by hand, each hop checked again
// (http(s), public, its name not leading to this computer or the local network).
export async function urlAnswers(u, { fetch: f = deps.fetch, lookup = lookupFor(f), timeoutMs = URL_CHECK_MS } = {}) {
  let url; try { url = new URL(u); } catch { return 'not a valid URL'; }
  const refused = x => !/^https?:$/.test(x.protocol) || privateHost(x.hostname) || x.username || x.password;
  if (refused(url)) return 'not an address on the public internet';
  const { signal, clear } = timeLimit(timeoutMs);
  try {
    let method = 'HEAD';
    for (let hop = 0; hop < 6; hop++) {
      if (await resolvesPrivate(url.hostname, lookup)) return 'not an address on the public internet (the name leads to this computer or the local network)';
      const r = await f(url.href, { method, ...(method === 'GET' ? { headers: { Range: 'bytes=0-0' } } : {}), redirect: 'manual', credentials: 'omit', signal });
      if (REDIRECT.has(r.status)) {
        const loc = r.headers?.get?.('location'); if (!loc) return `it answered ${r.status} without saying where to`;
        const next = new URL(loc, url); if (refused(next)) return 'it sent TakeLoop on to an address that is not on the public internet';
        url = next; continue;
      }
      if ((r.status === 405 || r.status === 501) && method === 'HEAD') { method = 'GET'; hop--; continue; }
      return r.ok || r.status === 206 ? true : `it answered ${r.status}`;
    }
    return 'it redirected too many times';
  } catch (e) { return e?.name === 'TimeoutError' || e?.name === 'AbortError' ? `no answer within ${timeoutMs / 1000} s` : String(e?.message || e); }
  finally { clear(); }
}
// many links at once: URL_CONCURRENCY at a time, all within deadlineMs; what is left is "not checked" (not a row
// problem: a warning). A link that answered is remembered URL_CACHE_MS, one that did not for URL_FAIL_CACHE_MS (the
// page reads the rows again on every mapping change, create checks them again, and a link the user just fixed must not
// stay refused). → { results: Map(url → true | reason), unchecked: [url] }
export const URL_FAIL_CACHE_MS = 30e3;
const urlCache = new Map();   // url → { at, ok }
export async function checkUrls(urls, { fetch: f = null, lookup, concurrency = URL_CONCURRENCY, deadlineMs = URL_DEADLINE_MS, timeoutMs = URL_CHECK_MS, now = Date.now } = {}) {
  const list = [...new Set(urls || [])], results = new Map(), cached = !f;
  const opts = { fetch: f || deps.fetch, ...(lookup !== undefined ? { lookup } : {}), timeoutMs };
  const todo = [];
  for (const u of list) { const c = cached && urlCache.get(u); if (c && now() - c.at < (c.ok === true ? URL_CACHE_MS : URL_FAIL_CACHE_MS)) results.set(u, c.ok); else todo.push(u); }
  let next = 0, timer = null;
  const worker = async () => { while (next < todo.length) { const u = todo[next++]; const ok = await urlAnswers(u, opts); results.set(u, ok); if (cached) { if (urlCache.size > 5000) urlCache.clear(); urlCache.set(u, { at: now(), ok }); } } };
  const deadline = new Promise(res => { timer = setTimeout(res, deadlineMs); });   // referenced, cleared below
  try { await Promise.race([Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker)), deadline]); }
  finally { clearTimeout(timer); next = todo.length; }
  return { results: new Map(results), unchecked: list.filter(u => !results.has(u)) };
}
// checkUrl for validateRow from a checkUrls result: a link it answered for, as it answered; any other (not checked in
// time, or no check wanted: c null) still has its name looked up, so a name leading to this computer or the local
// network (127.0.0.1.nip.io) is refused without the reachability check
export function linkChecker(c = null, { lookup = deps.lookup, timeoutMs = 4e3 } = {}) {
  const names = new Map();
  return async u => {
    if (c?.results?.has(u)) return c.results.get(u);
    let host; try { host = new URL(u).hostname; } catch { return 'not a valid URL'; }
    if (!names.has(host)) names.set(host, resolvesPrivate(host, lookup, { timeoutMs }));
    return (await names.get(host)) === true ? 'not an address on the public internet (the name leads to this computer or the local network)' : true;
  };
}
// the media links of a row's input worth checking (well-formed, public)
export function urlsOf(t, input, opts = {}) {
  const out = [];
  for (const f of t.fields) {
    if (!MEDIA_EXT[f.type]) continue;
    const v = normalizeValue(f, input?.[f.id], opts);
    if (isUrl(v) && !fieldProblem(f, v)) out.push(v);
  }
  return out;
}
// may a row name a file on this computer by its full path? Only when the rows came from this computer (a .csv file, or
// text pasted / given by the agent), never from a link: a remote sheet must not pull local files into a film.
export const mediaFromThisPc = src => !src || src.kind === 'file' || src.kind === 'text';
// one row's input → { values (only fields given a value; the rest keep the template default), problems }.
// dirs: { csv: folder of a CSV file (relative file names there are copied in), template: the template folder }.
// checkUrl: (url) → true | reason, or null to only check the URL's form (links to this computer or the local network
// are refused either way). allowAbsolute: full paths of files on this computer (never network paths) may be given.
export async function validateRow(t, input, { dirs = {}, checkUrl = null, allowAbsolute = true, decimalComma = false } = {}) {
  const values = {}, problems = [];
  for (const f of t.fields) {
    const given = input[f.id];
    if (typeof given === 'string' && BAD_CHARS.test(given)) { problems.push(`${label(f)}: ${given.includes('\uFFFD') ? 'has a replacement character (\uFFFD): the file was not read in its own encoding (save it as "CSV UTF-8")' : 'has control characters (save the sheet as "CSV UTF-8" text)'}`); continue; }
    let v = normalizeValue(f, given, { decimalComma });
    if (v === '') { if (f.required) problems.push(`${label(f)}: required, but ${input[f.id] === undefined ? 'no column gives it' : 'empty'}`); continue; }
    if (MEDIA_EXT[f.type] && typeof v === 'string') {
      if (isUrl(v)) {
        const e = fieldProblem(f, v); if (e) { problems.push(`${label(f)}: ${e}`); continue; }
        if (checkUrl) { const ok = await checkUrl(v); if (ok !== true) { problems.push(`${label(f)}: ${v} cannot be reached (${ok})`); continue; } }
        values[f.id] = v; continue;
      }
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) { problems.push(`${label(f)}: only http(s) links or files on this computer`); continue; }
      if (isUncPath(v)) { problems.push(`${label(f)}: a network path (\\\\server\\share) is refused: copy the file to this computer`); continue; }
      if (path.isAbsolute(v) && !allowAbsolute) { problems.push(`${label(f)}: a full file path is refused for rows read from a link (use an https link, or a file name inside the template folder)`); continue; }
      const found = findMedia(v, dirs);
      if (!found) { problems.push(`${label(f)}: file not found: ${v}${dirs.csv || dirs.template ? ` (looked ${[dirs.csv && 'next to the CSV', dirs.template && 'in the template folder'].filter(Boolean).join(' and ')})` : ''}`); continue; }
      v = found;
    }
    const e = fieldProblem(f, v);
    if (e) { problems.push(`${label(f)}: ${e}`); continue; }
    values[f.id] = v;
  }
  return { values, problems };
}
// characters no spreadsheet cell holds on purpose: control characters (tab and line breaks aside) and U+FFFD, the mark a
// decoder leaves for bytes of another encoding
const BAD_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uFFFD]/;
function isFile(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }
// an absolute path that exists, a name next to the CSV (made absolute: createFilm copies it into the film), or a name
// inside the template folder (kept relative: the film has the same file)
function findMedia(v, dirs) {
  if (isUncPath(v)) return null;
  if (path.isAbsolute(v)) return isFile(v) ? v : null;
  if (dirs.csv) { const a = path.resolve(dirs.csv, v); if (!isUncPath(a) && isFile(a)) return a; }
  if (dirs.template) { const a = path.resolve(dirs.template, v); if (isInside(a, dirs.template) && isFile(a)) return v.replace(/\\/g, '/'); }
  return null;
}

// ---------- output names
const TOKEN_RE = /\{([^{}]+)\}/g;
const WORDS = ['template', 'batch', 'row', 'format'];
// what {token} names, case, spaces and punctuation aside: a field (its id or label), one of template / batch / row /
// format, a CSV column ({package} with a "Package" column), else date = today. null: nothing.
export function tokenSource(k, fields = [], columns = []) {
  const n = key(k);
  const f = fields.find(x => key(x.id) === n) || fields.find(x => key(x.label) === n);
  if (f) return { field: f.id };
  if (WORDS.includes(n)) return { word: n };
  const c = columns.find(x => key(x) === n);
  if (c) return { column: c };
  if (n === 'date') return { word: 'date' };
  return null;
}
export function patternProblems(pattern, fields, columns = []) {
  const p = String(pattern ?? '').trim();
  if (!p) return ['The name pattern is empty.'];
  const out = [];
  for (const m of p.matchAll(TOKEN_RE)) if (!tokenSource(m[1], fields, columns)) out.push(`Name pattern: {${m[1]}} is not a field, a column or a known word (fields: ${fields.map(f => '{' + f.id + '}').join(', ') || 'none'}${columns.length ? `; columns: ${columns.map(c => '{' + c + '}').join(', ')}` : ''}; words: {template}, {batch}, {row}, {format}, {date}).`);
  if (/[{}]/.test(p.replace(TOKEN_RE, ''))) out.push('Name pattern: a "{" or "}" without a name.');
  return out;
}
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
const cleanPart = v => String(v ?? '').trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, '-').slice(0, 60);
// a row's file name (without .mp4) from the pattern: {field id or label}, {CSV column}, {template}, {batch}, {row}
// (01, 02 …), {format}, {date} (a field or column named date, else today). Several formats and no {format}: _<format> is
// added so the names differ. raw: the row's cells by column.
export function outputName(pattern, { values = {}, raw = {}, fields = [], template = '', batch = '', row = 1, rows = 1, format = null, multi = false, today = new Date() } = {}) {
  let p = String(pattern || DEFAULT_PATTERN).trim().replace(/\.mp4$/i, '');
  if (multi && format && !p.includes('{format}')) p += '_{format}';
  const d = today, iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const tok = k => {
    if (k in values) return values[k];
    const src = tokenSource(k, fields.length ? fields : Object.keys(values).map(id => ({ id })), Object.keys(raw));
    if (src?.field) return values[src.field] ?? '';
    if (src?.column) return raw[src.column] ?? '';
    const w = src?.word;
    return w === 'template' ? template : w === 'batch' ? batch : w === 'row' ? String(row).padStart(Math.max(2, String(rows).length), '0') : w === 'format' ? format || '' : w === 'date' ? iso : '';
  };
  let name = p.replace(TOKEN_RE, (m, k) => cleanPart(tok(k)));
  name = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, '-').replace(/([_-])[_-]+/g, '$1').replace(/^[\s._-]+|[\s._-]+$/g, '').slice(0, 120).replace(/[\s._-]+$/, '');
  if (!name) name = `row-${String(row).padStart(2, '0')}`;
  if (RESERVED.test(name)) name = '_' + name;
  return name;
}
// the same name twice: _2, _3 … (case aside, as on Windows)
export function uniqueNames(names) {
  const seen = new Set();
  return names.map(n => { let x = n, k = 2; while (seen.has(x.toLowerCase())) x = `${n}_${k++}`; seen.add(x.toLowerCase()); return x; });
}

// ---------- hashes and status
// stamps: what else a row's video depends on (the brand kit's content, the media files it names by absolute path), only
// when there is any
export function valuesHash(values, formats = [], brand = null, stamps = null) {
  const sorted = Object.fromEntries(Object.keys(values || {}).sort().map(k => [k, values[k]]));
  const parts = [sorted, (formats || []).map(f => [f.id, f.w, f.h]), brand || null];
  if (stamps && Object.keys(stamps).length) parts.push(Object.fromEntries(Object.keys(stamps).sort().map(k => [k, stamps[k]])));
  return crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}
const builtKey = b => b ? `${b.templateHash}:${b.valuesHash}` : null;
const fileStamp = f => { try { const st = fs.statSync(f); return st.isFile() ? `${st.size}:${Math.round(st.mtimeMs)}` : null; } catch { return null; } };
// a brand kit's content as sizes and times of its files (brand.json, logo, fonts)
export function brandStamp(name) {
  if (!name || !NAME_RE.test(String(name))) return null;
  const parts = [], root = path.join(brandsDir(), String(name));
  const walk = (d, rel) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) { const r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else if (e.isFile()) parts.push(r + ':' + fileStamp(path.join(d, e.name))); } };
  walk(root, '');
  return parts.length ? crypto.createHash('sha1').update(parts.sort().join('\n')).digest('hex').slice(0, 12) : 'none';
}
// a row's values hash with its batch's formats and brand, the brand kit's content and its absolute media files (a file
// that is gone but was copied into the film keeps the stamp it had then). cache: { brand } shared by one pass over rows.
function rowHash(b, r, cache = {}) {
  const stamps = {};
  if (b.brand) { if (!('brand' in cache)) cache.brand = brandStamp(b.brand); if (cache.brand) stamps.brand = cache.brand; }
  for (const [k, v] of Object.entries(r.values || {})) {
    if (typeof v !== 'string' || !path.isAbsolute(v) || isUrl(v)) continue;
    stamps['file:' + k] = fileStamp(v) || (r.media?.[k]?.from === v ? r.media[k].stamp : 'missing');
  }
  return valuesHash(r.values, b.formats, b.brand, stamps);
}
// a row's state, newest fact first: invalid → rendering / queued (its jobs) → no film yet → stale (template or values
// changed since its film was made) → failed / cancelled (its last jobs) → done vN (rendered from what it is now) → ok
export function rowStatus(row, { templateHash, valuesHash: vh, jobs = [] } = {}) {
  if (row.problems?.length) return { status: 'invalid' };
  const mine = jobs.filter(Boolean), running = mine.find(j => j.state === 'running');
  if (running) return { status: 'rendering', progress: running.progress ?? null, format: running.format || null };
  if (mine.some(j => j.state === 'queued')) return { status: 'queued', position: Math.min(...mine.filter(j => j.state === 'queued').map(j => j.position || Infinity)) };
  // filmError: the film could not be made (or made again) last time; it is tried again on the next render
  if (!row.film) return { status: 'pending', ...(row.filmError ? { error: row.filmError } : {}) };
  const stale = [];
  if (row.built?.templateHash !== templateHash) stale.push('template');
  if (row.built?.valuesHash !== vh) stale.push('values');
  const renders = Object.values(row.renders || {}), version = renders.length ? Math.max(...renders.map(r => r.v || 0)) : null;
  if (stale.length) return { status: 'stale', stale, version, ...(row.filmError ? { error: row.filmError } : {}) };
  const bad = mine.find(j => j.state === 'failed' || j.state === 'cancelled');
  if (bad) return { status: bad.state, error: bad.error || null, version };
  if (row.lastError && !mine.length) return { status: 'failed', error: row.lastError, version };
  const current = renders.filter(r => r.key === builtKey(row.built));
  if (current.length) return { status: 'done', version: Math.max(...current.map(r => r.v || 0)) };
  return { status: 'ok', version };
}

// ---------- prepare (shared by the preview and create): parse, map, check every row, name it
function resolveFormats(t, formats) {
  if (formats == null) return t.formats.length ? [t.formats[0]] : [];
  if (!Array.isArray(formats)) throw err('formats: a list of format ids (e.g. ["reel","square"]) or { id, w, h } objects');
  const out = formats.map(f => {
    if (typeof f === 'string') { const hit = t.formats.find(x => x.id === f.toLowerCase()); if (!hit) throw err(`No format "${f}" in template "${t.id}" (formats: ${t.formats.map(x => x.id).join(', ') || 'none'})`); return hit; }
    return f;
  });
  const p = formatProblems(out); if (p.length) throw err(p.join('; '));
  return parseFormats({ formats: out });
}
export async function prepare(t, source, { mapping: override = null, namePattern = null, formats = null, name = null, checkUrls: checkUrlsOn = true } = {}) {
  if (!t.ok) throw err(`Template "${t.id}" has problems: ${t.errors.join('; ')}`);
  const csv = parseCsv(source.text);
  if (!csv.headers.length) throw err('The CSV is empty: the first line must name the columns.');
  if (csv.rows.length > MAX_ROWS) throw err(`The CSV has ${csv.rows.length} rows; a batch takes at most ${MAX_ROWS}.`);
  const decimalComma = csv.delimiter === ';', allowAbsolute = mediaFromThisPc(source);
  const fl = resolveFormats(t, formats);
  const pattern = String(namePattern || DEFAULT_PATTERN).trim();
  const problems = [...patternProblems(pattern, t.fields, csv.headers)];
  const m = autoMapping(t.fields, csv.headers, override);
  problems.push(...m.problems.filter(p => p.startsWith('mapping:')));
  const dirs = { csv: source.baseDir || null, template: t.dir };
  const batchName = String(name || '').trim() || `${t.name} batch`;
  const inputs = csv.rows.map(cells => rowInput(t.fields, csv.headers, cells, m.mapping));
  const warnings = [...csv.warnings];
  if (source.encoding === 'windows-1252') warnings.push('The file is not UTF-8: it was read as Windows-1252 (Excel\'s "CSV (Comma delimited)"). Check accented letters in the rows; Excel\'s "CSV UTF-8" avoids the guess.');
  let checkUrl = linkChecker(null);
  if (checkUrlsOn) {
    const c = await checkUrls(inputs.flatMap(x => urlsOf(t, x, { decimalComma })));
    checkUrl = linkChecker(c);
    if (c.unchecked.length) warnings.push(`${c.unchecked.length} link${c.unchecked.length === 1 ? ' was' : 's were'} not checked within ${URL_DEADLINE_MS / 1000} s (they are kept; the render shows whether they load): ${c.unchecked.slice(0, 3).join(', ')}${c.unchecked.length > 3 ? ' …' : ''}`);
  }
  const rows = [];
  for (let i = 0; i < csv.rows.length; i++) {
    const v = await validateRow(t, inputs[i], { dirs, checkUrl, allowAbsolute, decimalComma });
    rows.push({ id: 'r' + (i + 1), n: i + 1, raw: Object.fromEntries(csv.headers.map((h, k) => [h, csv.rows[i][k] ?? ''])), input: inputs[i], values: v.values, problems: v.problems });
  }
  nameRows(rows, { t, pattern, formats: fl, batch: slugify(batchName) });
  return { template: t.id, templateName: t.name, columns: csv.headers, delimiter: csv.delimiter, decimalComma, absoluteMedia: allowAbsolute, warnings, mapping: m.mapping, unused: m.unused, mappingProblems: m.problems,
    problems, namePattern: pattern, formats: fl, name: batchName, source: { kind: source.kind, ...(source.path ? { path: source.path } : {}), ...(source.url ? { url: source.url } : {}) },
    rows, counts: { rows: rows.length, valid: rows.filter(r => !r.problems.length).length, invalid: rows.filter(r => r.problems.length).length } };
}
// every row's output names (one per format) and folder slug, unique within the batch
function nameRows(rows, { t, pattern, formats, batch }) {
  const fmts = formats.length ? formats : [null], multi = formats.length > 1;
  const ctx = r => ({ values: { ...defaultsFor(t), ...r.values }, raw: r.raw || {}, fields: t.fields, template: t.id, batch, row: r.n, rows: rows.length, multi });
  const all = uniqueNames(rows.flatMap(r => fmts.map(f => outputName(pattern, { ...ctx(r), format: f?.id || null }))));
  rows.forEach((r, i) => { r.names = Object.fromEntries(fmts.map((f, k) => [f?.id || 'default', all[i * fmts.length + k]])); });
  const slugs = uniqueNames(rows.map(r => slugify(outputName(pattern.replace(/[_-]?\{\s*format\s*\}/gi, ''), { ...ctx(r), multi: false })) || `row-${r.n}`));
  rows.forEach((r, i) => { r.slug = slugs[i]; });
}
const defaultsFor = t => Object.fromEntries(t.fields.map(f => [f.id, f.default ?? '']));

// ---------- batch folders
function batchRoots() {
  const out = [filmsTarget(), ...(config().roots || []).filter(r => r.enabled !== false && r.type === 'container').map(r => r.path)];
  return [...new Map(out.filter(d => { try { return fs.statSync(d).isDirectory(); } catch { return false; } }).map(d => [norm(d), d])).values()];
}
export function batchDir(id) {
  const n = String(id ?? '').trim().toLowerCase();
  if (!NAME_RE.test(n)) throw err(`Batch names are folder names: lower-case letters, digits and "-" (got "${id}")`);
  for (const r of batchRoots()) { const d = path.join(r, n); if (isBatchDir(d)) return d; }
  throw err(`No batch "${id}" (batches: ${listBatches().map(b => b.id).join(', ') || 'none'})`, 404);
}
export function readBatch(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, BATCH_FILE), 'utf8').replace(/^\uFEFF/, '')); }
  catch (e) { throw err(`${path.join(dir, BATCH_FILE)}: ${e.message}`, 500); }
}
function writeBatch(dir, b) {
  b.updated = new Date().toISOString();
  const f = path.join(dir, BATCH_FILE), tmp = f + '.tltmp';
  fs.writeFileSync(tmp, JSON.stringify(b, null, 2) + '\n'); fs.renameSync(tmp, f);
}
// read, change, write in one synchronous step (no await between): the queue's job events (onJobEvent) and the routes
// write the same file, and a copy read before an await would drop what they wrote meanwhile
function mutate(dir, fn) { const b = readBatch(dir); const out = fn(b); writeBatch(dir, b); return out; }
const groupOf = id => 'batch:' + id;
// one change of a batch at a time in this hub (render, re-render, row changes): two calls at once (a double click, the
// agent and the page) would both see a row as not queued yet and queue it twice. The queue's job events (onJobEvent)
// stay outside: they write with mutate, which never awaits.
const locks = new Map();
function withLock(id, fn) {
  const k = String(id ?? '').trim().toLowerCase(), prev = locks.get(k) || Promise.resolve();
  const run = prev.then(fn), tail = run.catch(() => { });
  locks.set(k, tail); tail.then(() => { if (locks.get(k) === tail) locks.delete(k); });
  return run;
}
// a row's film folder is still there (it may have been moved or put in the Trash outside the batch)
const filmHere = (dir, r) => !!r.film && fs.existsSync(path.join(dir, r.film.dir));
// a new batch's folder: its name stays a batch name (NAME_RE, at most 48 characters) with its -2, -3 …
export function batchFolder(parent, slug) {
  const base = String(slug || 'batch').slice(0, 48).replace(/-+$/, '') || 'batch';
  for (let k = 1; k < 1000; k++) {
    const sfx = k === 1 ? '' : '-' + k, name = (base.slice(0, 48 - sfx.length).replace(/-+$/, '') || 'batch') + sfx;
    const d = path.join(parent, name);
    if (!fs.existsSync(d)) { if (!NAME_RE.test(name)) throw err(`Not a batch name: "${name}"`); return d; }
  }
  throw err('No free folder name for the batch');
}
const templateOf = (dir, b) => { const t = readTemplateDir(path.join(dir, b.templateDir || TEMPLATE_DIR), 'batch'); return { ...t, id: b.template }; };
// a batch in an agent session's videos/ folder keeps its named files next to its rows (<batch>/_outputs, never listed as
// a row); every other batch in <outputs>/batches/<batch>
export const namedDir = id => { let d = null; try { d = batchDir(id); } catch { } return d && inSessionRoot(d, config().roots) ? path.join(d, '_outputs') : path.join(outputsDir(), 'batches', id); };

export function listBatches() {
  const out = [];
  for (const r of batchRoots()) {
    let es = []; try { es = fs.readdirSync(r, { withFileTypes: true }); } catch { continue; }
    for (const e of es) {
      if (!e.isDirectory() || !NAME_RE.test(e.name) || !isBatchDir(path.join(r, e.name))) continue;
      try { const d = path.join(r, e.name), b = readBatch(d); out.push({ id: e.name, name: b.name, template: b.template, dir: d, rows: b.rows.length, invalid: b.rows.filter(x => x.problems?.length).length, formats: (b.formats || []).map(f => f.id), created: b.created, updated: b.updated }); } catch { }
    }
  }
  return out.sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));
}

// the whole batch as the page and tl_batch show it: rows with their status, film, outputs
export async function batchStatus(id) {
  const dir = batchDir(id), b = readBatch(dir);
  const tdir = path.join(dir, b.templateDir || TEMPLATE_DIR);
  let th = null, tProblems = [], kind = null;
  try { th = templateSourceHash(tdir); const t = templateOf(dir, b); tProblems = t.errors || []; kind = t.kind || null; } catch (e) { tProblems = [e.message]; }
  const q = await Q(), all = q.list ? q.list() : [];
  const jobOf = jid => all.find(j => j.id === jid) || q.get?.(jid) || null;
  const cache = {};
  const rows = b.rows.map(r => {
    const jobs = (r.jobs || []).map(x => jobOf(x.id)).filter(Boolean);
    // a film folder that is gone counts as no film: render (or re-render stale) makes it again
    const here = filmHere(dir, r), missing = !!r.film && !here;
    const st = rowStatus(here ? r : { ...r, film: null, ...(missing && !r.filmError ? { filmError: `its film folder is gone (${path.join(dir, r.film.dir)}); render makes it again` } : {}) }, { templateHash: th, valuesHash: rowHash(b, r, cache), jobs });
    return { id: r.id, n: r.n, input: r.input, values: r.values, problems: r.problems || [], names: r.names, slug: r.slug,
      film: here ? { id: r.film.id, path: path.join(dir, r.film.dir) } : null, ...(missing ? { missing: true } : {}), ...st,
      renders: Object.entries(r.renders || {}).map(([format, x]) => ({ format, v: x.v, file: x.file, named: x.named || null, current: x.key === builtKey(r.built), at: x.at })),
      jobs: jobs.map(j => ({ id: j.id, state: j.state, format: j.format || null, progress: j.progress ?? null, error: j.error || null })) };
  });
  const counts = {}; for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;
  return { id: path.basename(dir), name: b.name, dir, template: b.template, templateKind: kind, templateDir: tdir, templateHash: th, templateProblems: tProblems, source: b.source, columns: b.columns, mapping: b.mapping,
    namePattern: b.namePattern, formats: b.formats || [], brand: b.brand || null, group: groupOf(path.basename(dir)), outputs: namedDir(path.basename(dir)), created: b.created, updated: b.updated, counts, rows };
}

// ---------- create
export async function previewCsv(opts = {}) {
  const t = getTemplate(opts.template);
  const source = await readCsvSource(opts);
  const p = await prepare(t, source, { ...opts, checkUrls: opts.checkUrls !== false });
  // the page's preview frame per row: the template page with the row's values (GET /api/templates/<id>/thumb?v=…)
  for (const r of p.rows) r.v = Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(r.values).filter(([, x]) => typeof x === 'number' || (typeof x === 'string' && !path.isAbsolute(x)))))).toString('base64url');
  return p;
}
export async function createBatch(opts = {}) {
  const t = getTemplate(opts.template);
  const source = await readCsvSource(opts);
  const p = await prepare(t, source, { ...opts, checkUrls: opts.checkUrls !== false });
  if (p.problems.length) throw err(p.problems.join(' '));
  if (!p.counts.valid) throw err(`No valid row: ${p.rows.slice(0, 5).map(r => `row ${r.n}: ${r.problems.join('; ')}`).join(' · ')}`);
  const parent = opts.into || filmsTarget(); fs.mkdirSync(parent, { recursive: true });
  const dir = batchFolder(parent, slugify(opts.slug || p.name)), id = path.basename(dir);
  const tdir = path.join(dir, TEMPLATE_DIR);
  copyDir(t.dir, tdir, SKIP); fs.copyFileSync(path.join(t.dir, 'template.json'), path.join(tdir, 'template.json'));
  const bt = { ...readTemplateDir(tdir, 'batch'), id: t.id };
  const th = templateSourceHash(tdir);
  const b = { v: 1, name: p.name, template: t.id, templateDir: TEMPLATE_DIR, created: new Date().toISOString(), source: p.source, columns: p.columns, mapping: p.mapping,
    namePattern: p.namePattern, formats: p.formats, brand: undefined, ...(opts.brand !== undefined && opts.brand !== '' ? { brandWanted: opts.brand } : {}), absoluteMedia: p.absoluteMedia, decimalComma: p.decimalComma,
    rows: p.rows.map(r => ({ id: r.id, n: r.n, raw: r.raw, input: r.input, values: r.values, problems: r.problems, names: r.names, slug: r.slug, film: null, built: null, renders: {}, jobs: [] })) };
  writeBatch(dir, b);   // first: a scan from now on lists the rows as films, never the batch folder as one
  for (const r of b.rows) if (!r.problems.length) makeRowFilm(dir, b, bt, r, th, opts.brand);
  writeBatch(dir, b);
  await deps.rescan();
  deps.emit({ id, what: 'created' });
  return { ...(await batchStatus(id)), created: true, report: p };
}
function rowTitle(b, t, r) {
  const first = t.fields.find(f => f.type === 'text' && r.values[f.id]);
  return `${first ? String(r.values[first.id]).slice(0, 60) : t.name} · ${b.name} #${r.n}`;
}
// where each absolute media value (a file next to the CSV) went in the film: { field: { from, stamp, rel } }, so a film
// can be made again from its own copy once the original is moved away
function recordMedia(bt, r, vars) {
  const media = {};
  for (const f of bt.fields) {
    const v = r.values[f.id], old = r.media?.[f.id];
    if (!MEDIA_EXT[f.type] || typeof v !== 'string' || !path.isAbsolute(v) || typeof vars?.[f.id] !== 'string' || path.isAbsolute(vars[f.id])) continue;
    if (isFileAt(v)) media[f.id] = { from: v, stamp: fileStamp(v), rel: vars[f.id] };
    else if (old?.from === v) media[f.id] = old;   // moved away: the film's copy, as it was
  }
  if (Object.keys(media).length) r.media = media; else delete r.media;
}
// a film that cannot be made is not an invalid row: the reason is kept in filmError (shown on the row) and the next
// render tries again. The brand: the one the batch's first film got, else the one asked for at create (brandWanted:
// kept in batch.json, so a batch whose first films all failed still makes them with that kit later).
function makeRowFilm(dir, b, bt, r, th, brand) {
  try {
    const made = createFilm(bt, { vars: r.values, brand: b.brand !== undefined ? b.brand : b.brandWanted !== undefined ? b.brandWanted : brand, formats: b.formats.length ? b.formats : null, title: rowTitle(b, bt, r), slug: r.slug, parent: dir, root: path.dirname(dir), meta: { batch: path.basename(dir), batchRow: r.id } });
    if (b.brand === undefined) b.brand = made.brand || null;   // the brand the first film got (the demo kit by default): every row uses it
    r.film = { id: made.id, dir: path.basename(made.path) }; recordMedia(bt, r, made.vars);
    r.built = { templateHash: th, valuesHash: rowHash(b, r) }; delete r.lastError; delete r.filmError;
    return true;
  } catch (e) { r.filmError = 'the film could not be made: ' + e.message; return false; }
}
// the row's film made again from the template copy; false (the reason in filmError, the film untouched) when a value
// is refused. A media file that was moved away since is taken from the film's own copy of it.
function rebuildRow(dir, b, bt, r, th) {
  const filmDir = path.join(dir, r.film.dir), vars = { ...r.values };
  for (const [k, v] of Object.entries(vars)) {
    const m = r.media?.[k];
    if (typeof v === 'string' && path.isAbsolute(v) && !isFileAt(v) && m?.from === v && m.rel && isInside(path.resolve(filmDir, m.rel), filmDir) && isFileAt(path.resolve(filmDir, m.rel))) vars[k] = m.rel;
  }
  try {
    const out = rebuildFilm(bt, filmDir, { vars, title: rowTitle(b, bt, r) });
    recordMedia(bt, r, out.vars);
    r.built = { templateHash: th, valuesHash: rowHash(b, r) }; delete r.lastError; delete r.filmError;
    return true;
  } catch (e) { r.filmError = 'the film could not be made again: ' + e.message; return false; }
}

// ---------- render
// rows: 'all' | [row ids]. Every chosen valid row is made current first (a stale row's film is made again from the
// template, a missing film made anew) and then queued, all formats, in row order, as one group the queue runs one job
// at a time. A row already queued or rendering is skipped; a row whose film cannot be made is skipped with the reason.
export const renderBatch = (id, opts = {}) => withLock(id, () => renderNow(id, opts));
// a row film being rendered: by the batch (its jobs) or on its own (its review page, tl_render). Its files must not be
// made again under that render.
function busyRows(q) {
  const all = q.list ? q.list() : [];
  const projects = new Set(all.filter(j => ACTIVE.has(j.state)).map(j => j.project));
  return r => (r.jobs || []).some(x => { const j = q.get(x.id); return j && ACTIVE.has(j.state); }) || (!!r.film && projects.has(r.film.id));
}
// invalid rows checked again with the template copy as it is now (the agent may have fixed a rule there) and links that
// failed for a moment checked again; a row whose values changed meanwhile (set_rows) is left as it is. → [row ids now valid]
async function recheckInvalid(dir) {
  const snap = readBatch(dir), bad = snap.rows.filter(r => r.problems?.length);
  if (!bad.length) return [];
  const bt = templateOf(dir, snap); if (!bt.ok) return [];
  const dirs = { csv: snap.source?.path ? path.dirname(snap.source.path) : null, template: bt.dir };
  const opts = { allowAbsolute: mediaFromThisPc(snap.source), decimalComma: !!snap.decimalComma };
  const c = await checkUrls(bad.flatMap(r => urlsOf(bt, r.input || {}, opts)));
  const checked = [];
  for (const r of bad) checked.push({ id: r.id, input: JSON.stringify(r.input || {}), ...(await validateRow(bt, r.input || {}, { dirs, checkUrl: linkChecker(c), ...opts })) });
  return mutate(dir, b => {
    const fixed = []; let changed = false;
    for (const x of checked) {
      const r = b.rows.find(y => y.id === x.id);
      if (!r || !r.problems?.length || JSON.stringify(r.input || {}) !== x.input) continue;
      if (JSON.stringify(r.problems) !== JSON.stringify(x.problems) || JSON.stringify(r.values) !== JSON.stringify(x.values)) changed = true;
      r.values = x.values; r.problems = x.problems;
      if (!x.problems.length) fixed.push(r.id);
    }
    if (changed) nameRows(b.rows, { t: bt, pattern: b.namePattern, formats: b.formats, batch: slugify(b.name) });
    return fixed;
  });
}
async function renderNow(id, { rows = 'all', only = null, recheck = true } = {}) {
  const q = await Q(), dir = batchDir(id);
  const revalidated = recheck ? await recheckInvalid(dir) : [];
  const b = readBatch(dir), bid = path.basename(dir);
  const bt = templateOf(dir, b);
  if (!bt.ok) throw err(`The batch's template copy has problems: ${bt.errors.join('; ')} (${path.join(dir, b.templateDir || TEMPLATE_DIR)})`);
  const th = templateSourceHash(path.join(dir, b.templateDir || TEMPLATE_DIR));
  const want = rows === 'all' || rows == null ? null : new Set((Array.isArray(rows) ? rows : [rows]).map(String));
  if (want) for (const w of want) if (!b.rows.some(r => r.id === w || String(r.n) === w)) throw err(`No row "${w}" in batch "${id}" (rows r1 … r${b.rows.length})`);
  const chosen = b.rows.filter(r => (!want || want.has(r.id) || want.has(String(r.n))) && (!only || only(r)));
  const report = { queued: [], skipped: [], rebuilt: [], made: [], jobs: 0, ...(revalidated.length ? { revalidated } : {}) };
  const active = busyRows(q);
  const cache = {};
  for (const r of chosen) {
    if (r.problems?.length) { report.skipped.push({ row: r.id, why: 'invalid: ' + r.problems.join('; ') }); continue; }
    if (active(r)) { report.skipped.push({ row: r.id, why: 'already queued or rendering (by the batch, or its film on its own)' }); continue; }
    if (r.film && !filmHere(dir, r)) { r.film = null; r.built = null; }   // its folder was moved or put in the Trash
    if (!r.film) { if (!makeRowFilm(dir, b, bt, r, th)) { report.skipped.push({ row: r.id, why: r.filmError }); continue; } report.made.push(r.id); }
    else if (builtKey(r.built) !== `${th}:${rowHash(b, r, cache)}`) { if (!rebuildRow(dir, b, bt, r, th)) { report.skipped.push({ row: r.id, why: r.filmError }); continue; } report.rebuilt.push(r.id); }
  }
  writeBatch(dir, b);
  const todo = chosen.filter(r => r.film && !r.problems?.length && !report.skipped.some(s => s.row === r.id));
  // a film made again in a folder the film list knew: the list must describe it afresh (its formats, its files)
  if (todo.length) { let missing = report.made.length > 0; if (!missing) for (const r of todo) if (!(await projectOf(r.film.id))) missing = true; if (missing) await deps.rescan(); }
  const fmts = b.formats.length ? b.formats : [null];
  // the batch's renders already waiting count against MAX_JOBS too (Render all twice, render then re-render)
  const waiting = (q.list ? q.list() : []).filter(j => j.group === groupOf(bid) && ACTIVE.has(j.state)).length;
  for (const r of todo) {
    if (!(await projectOf(r.film.id))) { report.skipped.push({ row: r.id, why: 'its film is not in the film list (is the films folder still watched?)' }); continue; }
    if (waiting + report.jobs + fmts.length > MAX_JOBS) { report.skipped.push({ row: r.id, why: `at most ${MAX_JOBS} renders of a batch wait in the queue at once: render the rest when these are done` }); continue; }
    const made = [], key0 = builtKey(r.built);
    for (const f of fmts) {
      try {
        const j = await q.create({ project: r.film.id, mode: 'full', ...(f ? { format: f.id } : {}), group: groupOf(bid), groupLabel: `Batch "${b.name}"`, groupItem: r.id, session: { title: `Batch "${b.name}" · row ${r.n}`, via: 'batch' } });
        made.push({ id: j.id, format: f?.id || null, key: key0, name: r.names?.[f?.id || 'default'] || null }); report.jobs++;
      } catch (e) { report.skipped.push({ row: r.id, format: f?.id || null, why: e.message }); }
    }
    if (made.length) report.queued.push(r.id);
    // each row's jobs as soon as they exist, written into the file as it is now (a job may have ended already)
    mutate(dir, fresh => { const row = fresh.rows.find(x => x.id === r.id); if (row) { row.jobs = made; if (made.length) delete row.lastError; } });
  }
  deps.emit({ id: bid, what: 'queued' });
  return { ...report, batch: bid, group: groupOf(bid) };
}
// re-render affected rows: every stale row's film is made again from the template copy; the ones rendered before (or
// all of them with all: true) are queued again. Rows that are current are left alone. A row whose film folder is gone
// counts as stale and gets a new film.
export const rerenderStale = (id, opts = {}) => withLock(id, () => rerenderNow(id, opts));
async function rerenderNow(id, { all = false } = {}) {
  const q = await Q(), dir = batchDir(id);
  const revalidated = await recheckInvalid(dir);
  const b = readBatch(dir), bid = path.basename(dir);
  const th = templateSourceHash(path.join(dir, b.templateDir || TEMPLATE_DIR));
  const cache = {};
  const stale = b.rows.filter(r => !r.problems?.length && (!filmHere(dir, r) || builtKey(r.built) !== `${th}:${rowHash(b, r, cache)}`));
  if (!stale.length) return { batch: bid, stale: [], queued: [], rebuilt: [], made: [], skipped: [], jobs: 0, ...(revalidated.length ? { revalidated } : {}), note: 'No row is stale: every row was made from the current template and values.' };
  const queue = stale.filter(r => all || Object.keys(r.renders || {}).length || (r.jobs || []).length).map(r => r.id);
  const quiet = stale.filter(r => !queue.includes(r.id));
  const rebuiltOnly = [], failed = [];
  if (quiet.length) {
    const bt = templateOf(dir, b);
    if (!bt.ok) throw err(`The batch's template copy has problems: ${bt.errors.join('; ')}`);
    const active = busyRows(q);
    for (const r of quiet) {
      if (active(r)) { failed.push({ row: r.id, why: 'its film is being rendered: it is made again after that render' }); continue; }
      if (r.film && !filmHere(dir, r)) { r.film = null; r.built = null; }
      const ok = r.film ? rebuildRow(dir, b, bt, r, th) : makeRowFilm(dir, b, bt, r, th);
      if (ok) rebuiltOnly.push(r.id); else failed.push({ row: r.id, why: r.filmError });
    }
    writeBatch(dir, b);
    if (rebuiltOnly.length) await deps.rescan();
  }
  const res = queue.length ? await renderNow(id, { rows: queue, recheck: false }) : { queued: [], skipped: [], rebuilt: [], made: [], jobs: 0 };
  deps.emit({ id: bid, what: 'rerender' });
  return { ...res, skipped: [...failed, ...(res.skipped || [])], batch: bid, stale: stale.map(r => r.id), rebuiltOnly, ...(revalidated.length ? { revalidated } : {}) };
}
export async function cancelBatch(id) {
  const dir = batchDir(id), q = await Q();
  const n = q.cancelGroup ? q.cancelGroup(groupOf(path.basename(dir))) : 0;
  deps.emit({ id: path.basename(dir), what: 'cancelled' });
  return { batch: path.basename(dir), cancelled: n };
}
// change rows: [{ id, values: { field: value } }] patches a row (its film becomes stale until rendered or re-rendered);
// a row without id is added. Values are checked like the CSV's (files by absolute path only when the batch's rows came
// from this computer, never from a link).
export const setRows = (id, rows = []) => withLock(id, () => setRowsNow(id, rows));
async function setRowsNow(id, rows) {
  if (!Array.isArray(rows) || !rows.length) throw err('rows: a list of { id?, values: { field: value } }');
  const dir = batchDir(id), snap = readBatch(dir), bt = templateOf(dir, snap);
  const dirs = { csv: snap.source?.path ? path.dirname(snap.source.path) : null, template: bt.dir };
  const plan = [];   // { id | null, input, values, problems }
  for (const x of rows) {
    if (!x || typeof x.values !== 'object' || Array.isArray(x.values)) throw err('each row needs values: { field: value }');
    for (const k of Object.keys(x.values)) if (!bt.fields.some(f => f.id === k)) throw err(`"${k}" is not a field of the template (fields: ${bt.fields.map(f => f.id).join(', ')})`);
    const r = x.id != null ? snap.rows.find(y => y.id === String(x.id) || String(y.n) === String(x.id)) : null;
    if (x.id != null && !r) throw err(`No row "${x.id}" in batch "${id}"`);
    const input = { ...(r?.input || {}), ...Object.fromEntries(Object.entries(x.values).map(([k, v]) => [k, v == null ? '' : typeof v === 'number' ? v : String(v)])) };
    plan.push({ id: r ? r.id : null, input });
  }
  const adding = plan.filter(x => !x.id).length;
  if (adding && snap.rows.length + adding > MAX_ROWS) throw err(`A batch holds at most ${MAX_ROWS} rows: this one has ${snap.rows.length}, and ${adding} more were asked for.`);
  const checked = await checkUrls(plan.flatMap(x => urlsOf(bt, x.input)));
  const allowAbsolute = mediaFromThisPc(snap.source);
  for (const x of plan) {
    const v = await validateRow(bt, x.input, { dirs, checkUrl: linkChecker(checked), allowAbsolute, decimalComma: !!snap.decimalComma });
    x.values = v.values; x.problems = v.problems;
  }
  const th = templateSourceHash(path.join(dir, snap.templateDir || TEMPLATE_DIR));
  const changed = [], added = [];
  mutate(dir, b => {
    for (const x of plan) {
      let r = x.id ? b.rows.find(y => y.id === x.id) : null;
      if (!r) { const n = Math.max(0, ...b.rows.map(y => y.n)) + 1; r = { id: 'r' + n, n, raw: {}, input: {}, values: {}, problems: [], film: null, built: null, renders: {}, jobs: [] }; b.rows.push(r); added.push(r.id); }
      else changed.push(r.id);
      r.input = x.input; r.values = x.values; r.problems = x.problems;
    }
    nameRows(b.rows, { t: bt, pattern: b.namePattern, formats: b.formats, batch: slugify(b.name) });
    for (const r of b.rows) if (added.includes(r.id) && !r.problems.length) makeRowFilm(dir, b, bt, r, th);
  });
  if (added.length) await deps.rescan();
  deps.emit({ id: path.basename(dir), what: 'rows' });
  const st = await batchStatus(id);
  return { ...st, changed, added };
}

// ---------- the queue tells: a finished row render gets its name in <outputs>/batches/<batch>/
export function onJobEvent(ev) {
  const j = ev?.job; if (!j?.group || !String(j.group).startsWith('batch:')) return;
  const id = String(j.group).slice(6);
  if (['done', 'failed', 'cancelled'].includes(ev.type)) {
    try {
      mutate(batchDir(id), b => { const r = b.rows.find(x => x.id === j.groupItem);
      if (r) {
        const entry = (r.jobs || []).find(x => x.id === j.id);
        if (ev.type === 'done' && j.outputPath) {
          const fk = j.format || (b.formats[0]?.id ?? 'default');
          const prev = r.renders?.[fk];
          // the name the job was queued with: the row's values may have changed while it rendered (it is stale then)
          const named = linkNamed(id, entry?.name || r.names?.[fk] || r.names?.default || `row-${r.n}`, j.outputPath, prev);
          const namedId = named ? fileIdent(named) : null;
          r.renders = { ...(r.renders || {}), [fk]: { v: j.version, file: j.outputPath, named, ...(namedId ? { namedId } : {}), at: j.finishedAt || new Date().toISOString(), key: entry?.key || builtKey(r.built) } };
          // the row's name changed (its values, or the row numbers): its older named file would sit next to the new one
          if (named && prev?.named && norm(prev.named) !== norm(named)) dropNamed(id, b, prev);
          delete r.lastError;
        } else if (ev.type === 'failed') r.lastError = j.error || 'the render failed';
      } });
    } catch (e) { console.error('[batch]', id, e?.message || e); }
  }
  deps.emit({ id, what: 'job', row: j.groupItem || null, state: j.state, type: ev.type });
}
// a file's identity: device, file id, size and modification time (nanoseconds). A file the user put in place of ours
// under the same name, or overwrote in place, has another identity.
export function fileIdent(f) {
  try { const st = fs.statSync(f, { bigint: true }); return st.isFile() ? { dev: String(st.dev), ino: String(st.ino), size: String(st.size), mtime: String(st.mtimeNs) } : null; } catch { return null; }
}
const sameIdent = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtime === b.mtime;
// is the file at `file` still the named file this row's previous render made (prev: its renders entry)? Recorded
// identity must match; an entry from before identities were kept counts only while the file is still a hard link of
// that render (same device and file id as prev.file).
export function stillOurs(file, prev) {
  if (!prev?.named || norm(prev.named) !== norm(file)) return false;
  const now = fileIdent(file); if (!now) return false;
  if (prev.namedId) return sameIdent(now, prev.namedId);
  const src = prev.file ? fileIdent(prev.file) : null;
  return !!src && src.dev === now.dev && src.ino === now.ino && now.ino !== '0';
}
// an older named file of ours (recorded in batch.json, inside <outputs>/batches/<batch>/, no row's current name, and
// still the file we made: never a file the user put there under that name): its render stays in the row's folder
function dropNamed(id, b, prev) {
  const file = prev?.named;
  try {
    if (!file || !isInside(file, namedDir(id)) || norm(path.dirname(file)) !== norm(namedDir(id))) return;
    if (b.rows.some(x => Object.values(x.renders || {}).some(y => y?.named && norm(y.named) === norm(file)))) return;
    if (stillOurs(file, prev)) fs.unlinkSync(file);
  } catch (e) { console.error('[batch] name:', e?.message || e); }
}
// the render under its batch name: a hard link (no extra space), a copy when the outputs folder is on another drive.
// The name it had before (previous: this row's previous renders entry) is replaced only while that file is still the
// link or copy we made; any other file (the user's own edit under that name) keeps its name and the render takes "(2)".
export function linkNamed(id, name, file, previous = null) {
  try {
    const dir = namedDir(id); fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(file) || '.mp4';
    let target = path.join(dir, name + ext);
    if (fs.existsSync(target)) {
      const ours = stillOurs(target, previous);
      if (ours) fs.unlinkSync(target);   // only our second name (or copy) of the older render, which stays in the row's folder
      else { let k = 2; while (fs.existsSync(target)) target = path.join(dir, `${name} (${k++})${ext}`); }
    }
    try { fs.linkSync(file, target); } catch { fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL); }
    return target;
  } catch (e) { console.error('[batch] name:', e?.message || e); return null; }
}

// ---------- HTTP (hub.js registers these with one line). ctx: { project(id), rescan(), emit(ev), onJob(fn) }
export function routes(route, readBody, ctx = {}) {
  configureBatch({ ...(ctx.project ? { project: ctx.project } : {}), ...(ctx.rescan ? { rescan: ctx.rescan } : {}), ...(ctx.emit ? { emit: ctx.emit } : {}), ...(ctx.jobs ? { jobs: ctx.jobs } : {}) });
  ctx.onJob?.(onJobEvent);
  const dec = id => { try { return decodeURIComponent(id); } catch { return id; } };
  const opts = b => ({ template: b?.template, csv: b?.csv, csvPath: b?.csvPath, csvUrl: b?.csvUrl, name: b?.name, slug: b?.slug, mapping: b?.mapping || null, namePattern: b?.namePattern || null, formats: b?.formats ?? null, brand: b?.brand, checkUrls: b?.checkUrls, into: sessionInto(b?.into, config().roots) });
  route('GET', '/api/batches', () => ({ batches: listBatches(), dir: filmsTarget(), outputs: path.join(outputsDir(), 'batches') }));
  route('POST', '/api/batches', async req => createBatch(opts(await readBody(req))));
  route('POST', '/api/batch/preview-csv', async req => previewCsv(opts(await readBody(req))));
  route('GET', '/api/batch/:id', (req, url, { id }) => batchStatus(dec(id)));
  route('POST', '/api/batch/:id/render', async (req, url, { id }) => renderBatch(dec(id), { rows: (await readBody(req))?.rows ?? 'all' }));
  route('POST', '/api/batch/:id/rerender', async (req, url, { id }) => rerenderStale(dec(id), { all: (await readBody(req))?.all === true }));
  route('POST', '/api/batch/:id/cancel', (req, url, { id }) => cancelBatch(dec(id)));
  route('PUT', '/api/batch/:id/rows', async (req, url, { id }) => setRows(dec(id), (await readBody(req))?.rows));
  // the named outputs or the template copy in the file manager (test hubs answer without opening)
  route('POST', '/api/batch/:id/open', async (req, url, { id }) => {
    const what = (await readBody(req))?.what, dir = batchDir(dec(id)), b = readBatch(dir);
    const target = what === 'template' ? path.join(dir, b.templateDir || TEMPLATE_DIR) : namedDir(path.basename(dir));
    fs.mkdirSync(target, { recursive: true });
    if (!process.env.TAKELOOP_NO_WINDOW) await ctx.reveal?.(target, { select: false });
    return { ok: true, path: target };
  });
}
