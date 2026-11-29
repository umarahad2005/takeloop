// Batches (server/batch.js): the CSV parser, CSV links, column mapping, row checks, output names, stale rows, and a
// whole batch (10 rows → 10 films, one queue group, re-render of only the affected rows) with an injected queue.
// Workspace operations run in a child process with their own data and workspace folders under .test-tmp.
import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseCsv, detectDelimiter, checkCsvUrl, fetchCsv, privateHost, autoMapping, rowInput, normalizeValue, validateRow, outputName, uniqueNames, patternProblems, rowStatus, valuesHash, readCsvSource, urlAnswers } from './batch.js';
import { templateSourceHash } from './templates.js';
import { batchTools, statusText, rowLine } from './tools-batch.js';

const TMP = path.resolve(import.meta.dirname, '..', '.test-tmp', 'batch-tests');
fs.mkdirSync(TMP, { recursive: true });

// ---------- CSV
test('CSV: quotes, escaped quotes, line breaks in quotes, CRLF, BOM, blank lines', () => {
  const r = parseCsv('\uFEFFname,price,note\r\n"Summer, big",29,"say ""hi"""\r\n\r\n"two\nlines", 5 ,x\r\n');
  assert.deepEqual(r.headers, ['name', 'price', 'note']);
  assert.deepEqual(r.rows, [['Summer, big', '29', 'say "hi"'], ['two\nlines', '5', 'x']]);
  assert.equal(r.delimiter, ',');
});
test('CSV: semicolons and tabs are detected; a lone CR ends a line; missing cells are empty; extra cells warn', () => {
  assert.equal(detectDelimiter('a;b;c\n1;2;3'), ';');
  assert.equal(detectDelimiter('a\tb\n1\t2'), '\t');
  assert.equal(detectDelimiter('"x;y",b\n'), ',', 'a delimiter inside quotes does not count');
  const r = parseCsv('a;b;c\r1;2\r3;4;5;6\r');
  assert.equal(r.delimiter, ';');
  assert.deepEqual(r.rows, [['1', '2', ''], ['3', '4', '5']]);
  assert.match(r.warnings[0], /line 3: 4 cells for 3 columns/);
});
test('CSV: duplicate and empty headers get unique names; an open quote is an error; empty input', () => {
  assert.deepEqual(parseCsv('a,A,,a\n1,2,3,4').headers, ['a', 'A (2)', 'column 3', 'a (3)']);
  assert.throws(() => parseCsv('a,b\n"open,1\n2,3'), /never closed/);
  assert.deepEqual(parseCsv('').headers, []);
  assert.deepEqual(parseCsv('\n\n a , b \n').headers, ['a', 'b']);
});

// ---------- links
test('CSV links: published Google Sheets and https .csv files pass; everything else is refused', () => {
  for (const ok of ['https://docs.google.com/spreadsheets/d/e/2PACX-abc/pub?gid=0&single=true&output=csv', 'https://docs.google.com/spreadsheets/d/abc123/export?format=csv&gid=7',
    'https://docs.google.com/spreadsheets/d/abc/gviz/tq?tqx=out:csv&sheet=S1', 'https://example.com/data/offers.CSV']) assert.ok(checkCsvUrl(ok).url, ok);
  assert.equal(checkCsvUrl('https://docs.google.com/spreadsheets/d/e/x/pub?output=csv').kind, 'google-sheet');
  const refuse = { 'http://example.com/a.csv': /https/, 'https://docs.google.com/spreadsheets/d/abc/edit#gid=0': /not a CSV link/, 'https://docs.google.com/spreadsheets/d/e/x/pub?output=xlsx': /not a CSV link/,
    'https://example.com/page': /\.csv/, 'https://user:pw@example.com/a.csv': /user name/, 'https://localhost/a.csv': /public/, 'https://127.0.0.1/a.csv': /public/,
    'https://192.168.1.5/a.csv': /public/, 'https://[::1]/a.csv': /public/, 'https://printer.local/a.csv': /public/, 'file:///C:/a.csv': /https/, 'not a url': /Not a link/ };
  for (const [u, re] of Object.entries(refuse)) assert.throws(() => checkCsvUrl(u), re, u);
  assert.equal(privateHost('10.1.2.3'), true); assert.equal(privateHost('172.20.0.1'), true); assert.equal(privateHost('8.8.8.8'), false); assert.equal(privateHost('docs.google.com'), false);
});
const resp = (status, body = '', headers = {}) => ({ status, ok: status >= 200 && status < 300, statusText: '', headers: new Headers(headers), body: null, text: async () => body });
test('fetching a CSV link: redirects followed and re-checked, no credentials, web pages and big files refused', async () => {
  const calls = [];
  const f = async (url, opts) => { calls.push({ url, opts });
    if (url.startsWith('https://docs.google.com/')) return resp(307, '', { location: 'https://doc-0s-sheets.googleusercontent.com/pub/abc?output=csv' });
    return resp(200, 'a,b\n1,2\n', { 'content-type': 'text/csv' }); };
  const r = await fetchCsv('https://docs.google.com/spreadsheets/d/e/x/pub?output=csv', { fetch: f });
  assert.equal(r.text, 'a,b\n1,2\n'); assert.equal(calls.length, 2);
  assert.ok(calls.every(c => c.opts.redirect === 'manual' && c.opts.credentials === 'omit' && !c.opts.headers.Cookie));
  await assert.rejects(fetchCsv('https://example.com/a.csv', { fetch: async () => resp(302, '', { location: 'http://example.com/b.csv' }) }), /not read/);
  await assert.rejects(fetchCsv('https://example.com/a.csv', { fetch: async () => resp(302, '', { location: 'https://10.0.0.2/b.csv' }) }), /not read/);
  await assert.rejects(fetchCsv('https://docs.google.com/spreadsheets/d/e/x/pub?output=csv', { fetch: async () => resp(200, '<html>', { 'content-type': 'text/html; charset=utf-8' }) }), /not published/);
  await assert.rejects(fetchCsv('https://example.com/a.csv', { fetch: async () => resp(200, 'x'.repeat(50), {}), maxBytes: 10 }), /larger/);
  await assert.rejects(fetchCsv('https://example.com/a.csv', { fetch: async () => resp(404) }), /404/);
  await assert.rejects(fetchCsv('https://example.com/a.csv', { fetch: (u, o) => new Promise((res, rej) => o.signal.addEventListener('abort', () => rej(o.signal.reason))), timeoutMs: 50 }), /did not answer within/);
  // a streamed body is cut at the cap
  const stream = { status: 200, ok: true, headers: new Headers({}), body: new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(8)); } }) };
  await assert.rejects(fetchCsv('https://example.com/a.csv', { fetch: async () => stream, maxBytes: 100 }), /larger/);
});
test('the CSV source: exactly one of text, file or link; files must be .csv and full paths', async () => {
  await assert.rejects(readCsvSource({}), /exactly one/);
  await assert.rejects(readCsvSource({ csv: 'a', csvUrl: 'https://x.com/a.csv' }), /exactly one/);
  const f = path.join(TMP, 'rows.csv'); fs.writeFileSync(f, 'a\n1\n');
  const r = await readCsvSource({ csvPath: f }); assert.equal(r.kind, 'file'); assert.equal(r.baseDir, path.dirname(f));
  await assert.rejects(readCsvSource({ csvPath: 'rows.csv' }), /full path/);
  const x = path.join(TMP, 'rows.json'); fs.writeFileSync(x, '{}'); await assert.rejects(readCsvSource({ csvPath: x }), /\.csv/);
  assert.equal((await readCsvSource({ csv: 'a,b' })).kind, 'text');
});

// ---------- mapping and row checks
const T = { id: 'promo', dir: TMP, fields: [
  { id: 'title', type: 'text', label: 'Package name', maxChars: 12, required: true }, { id: 'price', type: 'number', label: 'Price' },
  { id: 'date', type: 'date', label: 'Date' }, { id: 'accent', type: 'color', label: 'Accent colour' }, { id: 'photo', type: 'image', label: 'Photo' }] };
test('mapping: columns found by field id or label (case, spaces, punctuation aside), overrides, required without a column', () => {
  const m = autoMapping(T.fields, ['PACKAGE NAME', 'price', 'Accent-Colour', 'When']);
  assert.deepEqual(m.mapping, { title: 'PACKAGE NAME', price: 'price', date: null, accent: 'Accent-Colour', photo: null });
  assert.deepEqual(m.unused, ['When']); assert.deepEqual(m.problems, []);
  const o = autoMapping(T.fields, ['PACKAGE NAME', 'price', 'When'], { date: 'when', price: null, nope: 'x', accent: 'Missing' });
  assert.equal(o.mapping.date, 'When'); assert.equal(o.mapping.price, null);
  assert.ok(o.problems.some(p => /"nope" is not a field/.test(p))); assert.ok(o.problems.some(p => /no column "Missing"/.test(p)));
  assert.ok(autoMapping(T.fields, ['price']).problems.some(p => /required field "Package name"/.test(p)));
  assert.deepEqual(rowInput(T.fields, ['PACKAGE NAME', 'price'], ['Gold', '9'], m.mapping), { title: 'Gold', price: '9', accent: '' });
});
test('values from spreadsheets are made exact', () => {
  assert.equal(normalizeValue({ type: 'number' }, ' 29 '), 29); assert.equal(normalizeValue({ type: 'number' }, '1e3'), 1000); assert.equal(normalizeValue({ type: 'number' }, '$29'), '$29');
  assert.equal(normalizeValue({ type: 'color' }, 'FFCC00'), '#ffcc00'); assert.equal(normalizeValue({ type: 'color' }, '#fc0'), '#ffcc00'); assert.equal(normalizeValue({ type: 'color' }, 'red'), 'red');
  assert.equal(normalizeValue({ type: 'date' }, '2026/6/1'), '2026-06-01'); assert.equal(normalizeValue({ type: 'date' }, '1.6.2026'), '1.6.2026');
});
test('row checks: required, max characters, number, date, colour, files next to the CSV or in the template, links', async () => {
  const csvDir = path.join(TMP, 'csvdir'); fs.mkdirSync(csvDir, { recursive: true }); fs.writeFileSync(path.join(csvDir, 'beach.jpg'), 'x');
  fs.mkdirSync(path.join(TMP, 'assets'), { recursive: true }); fs.writeFileSync(path.join(TMP, 'assets', 'logo.png'), 'x');
  const dirs = { csv: csvDir, template: TMP };
  const ok = await validateRow(T, { title: 'Gold', price: '29', date: '2026/12/1', accent: 'abc', photo: 'beach.jpg' }, { dirs });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.values, { title: 'Gold', price: 29, date: '2026-12-01', accent: '#aabbcc', photo: path.join(csvDir, 'beach.jpg') });
  assert.equal((await validateRow(T, { title: 'Gold', photo: 'assets/logo.png' }, { dirs })).values.photo, 'assets/logo.png', 'a template file stays relative');
  const bad = await validateRow(T, { title: 'A much too long title', price: 'cheap', date: '01/12/2026', accent: 'blue', photo: 'missing.jpg' }, { dirs });
  assert.equal(bad.problems.length, 5);
  assert.match(bad.problems.join('\n'), /Package name: at most 12 characters \(has 21\)/);
  assert.match(bad.problems.join('\n'), /Price: a number expected/); assert.match(bad.problems.join('\n'), /Date: a date as YYYY-MM-DD/);
  assert.match(bad.problems.join('\n'), /Accent colour: a colour as #rrggbb/); assert.match(bad.problems.join('\n'), /Photo: file not found: missing\.jpg/);
  assert.deepEqual((await validateRow(T, { title: '  ' }, { dirs })).problems, ['Package name: required, but empty']);
  assert.match((await validateRow(T, {}, { dirs })).problems[0], /no column gives it/);
  const seen = [];
  const link = await validateRow(T, { title: 'X', photo: 'https://cdn.example.com/p/beach.jpg?w=2' }, { checkUrl: async u => { seen.push(u); return true; } });
  assert.deepEqual(link.problems, []); assert.equal(seen.length, 1);
  assert.match((await validateRow(T, { title: 'X', photo: 'https://cdn.example.com/p/beach.jpg' }, { checkUrl: async () => 'it answered 404' })).problems[0], /cannot be reached \(it answered 404\)/);
  assert.match((await validateRow(T, { title: 'X', photo: 'https://cdn.example.com/p/clip.mp4' }, {})).problems[0], /image file/);
  assert.match((await validateRow(T, { title: 'X', photo: 'ftp://x/a.png' }, {})).problems[0], /only http\(s\) links/);
  assert.equal(await urlAnswers('https://10.0.0.1/a.png', { fetch: async () => resp(200) }), 'not an address on the public internet');
  assert.equal(await urlAnswers('https://cdn.example.com/a.png', { fetch: async (u, o) => resp(o.method === 'HEAD' ? 405 : 206) }), true);
});

// ---------- names and status
test('output names: fields and words, cleaned for file names, {format} added for several formats, unique', () => {
  const d = new Date(2026, 10, 29);
  assert.equal(outputName('{title}_{date}_{format}.mp4', { values: { title: 'Summer: Big / Sale', date: '2026-06-01' }, format: 'reel', today: d }), 'Summer-Big-Sale_2026-06-01_reel');
  assert.equal(outputName('{template}_{row}', { template: 'promo', row: 3, rows: 120 }), 'promo_003');
  assert.equal(outputName('{title}', { values: { title: 'A' }, format: 'square', multi: true }), 'A_square');
  assert.equal(outputName('{date}', { today: d }), '2026-11-29', 'no date field: today');
  assert.equal(outputName('{title}', { values: { title: '' }, row: 7 }), 'row-07');
  assert.equal(outputName('{title}', { values: { title: 'CON' } }), '_CON');
  assert.deepEqual(uniqueNames(['a', 'A', 'b', 'a']), ['a', 'A_2', 'b', 'a_3']);
  assert.deepEqual(patternProblems('{title}_{nope}', T.fields).length, 1);
  assert.deepEqual(patternProblems('{title}_{format}_{row}_{date}_{batch}_{template}', T.fields), []);
  assert.match(patternProblems('{title', T.fields)[0], /without a name/); assert.match(patternProblems(' ', T.fields)[0], /empty/);
});
test('output names may use field labels and CSV columns: {package}_{date}_{format} with a "Package" column', () => {
  const cols = ['Package', 'Departure date', 'Call to action'];
  assert.deepEqual(patternProblems('{package}_{Departure date}_{format}', T.fields, cols), []);
  assert.deepEqual(patternProblems('{Package name}_{call to action}', T.fields, cols), [], 'a label and a column with spaces');
  assert.equal(patternProblems('{package}', T.fields, []).length, 1, 'no such column: refused');
  const raw = { Package: 'Gold Tour', 'Departure date': '2026-12-01', 'Call to action': 'Book now' };
  assert.equal(outputName('{package}_{departure date}_{format}', { values: { title: 'X' }, raw, fields: T.fields, format: 'reel' }), 'Gold-Tour_2026-12-01_reel');
  assert.equal(outputName('{Package name}', { values: { title: 'From the field' }, raw, fields: T.fields }), 'From-the-field', 'a field (by its label) before a column');
  assert.equal(outputName('{date}', { values: {}, raw: { Date: '2026-01-02' }, fields: [] }), '2026-01-02', 'a Date column before today');
});
test('row status: invalid, queued/rendering from its jobs, stale when the template or values changed, done when rendered from what it is', () => {
  const vh = valuesHash({ title: 'A' }), built = { templateHash: 't1', valuesHash: vh }, key = `t1:${vh}`;
  const row = { values: { title: 'A' }, film: { id: 'f' }, built, renders: { square: { v: 2, key } } };
  assert.equal(rowStatus({ problems: ['x'] }).status, 'invalid');
  assert.equal(rowStatus(row, { templateHash: 't1', valuesHash: vh }).status, 'done');
  assert.equal(rowStatus(row, { templateHash: 't1', valuesHash: vh }).version, 2);
  assert.deepEqual(rowStatus(row, { templateHash: 't2', valuesHash: vh }), { status: 'stale', stale: ['template'], version: 2 });
  assert.deepEqual(rowStatus(row, { templateHash: 't1', valuesHash: valuesHash({ title: 'B' }) }).stale, ['values']);
  assert.equal(rowStatus(row, { templateHash: 't1', valuesHash: vh, jobs: [{ state: 'queued', position: 3 }] }).status, 'queued');
  assert.equal(rowStatus(row, { templateHash: 't1', valuesHash: vh, jobs: [{ state: 'running', progress: 0.5 }] }).progress, 0.5);
  assert.equal(rowStatus(row, { templateHash: 't1', valuesHash: vh, jobs: [{ state: 'failed', error: 'boom' }] }).status, 'failed');
  assert.equal(rowStatus({ ...row, renders: {} }, { templateHash: 't1', valuesHash: vh }).status, 'ok');
  assert.equal(rowStatus({ values: {}, problems: [] }, {}).status, 'pending');
  assert.notEqual(valuesHash({ a: 1 }, [{ id: 'reel', w: 1, h: 2 }]), valuesHash({ a: 1 }, [{ id: 'square', w: 1, h: 1 }]), 'formats count');
  assert.equal(valuesHash({ a: 1, b: 2 }), valuesHash({ b: 2, a: 1 }), 'key order does not');
});
test('a template source hash follows its content, not its folder or file times', () => {
  const a = path.join(TMP, 'tpl-a'), b = path.join(TMP, 'tpl-b');
  for (const d of [a, b]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(path.join(d, 'compositions'), { recursive: true }); fs.writeFileSync(path.join(d, 'index.html'), '<p>x</p>'); fs.writeFileSync(path.join(d, 'template.json'), '{}'); fs.writeFileSync(path.join(d, 'compositions', 's.html'), 's'); }
  fs.mkdirSync(path.join(b, '.takeloop'), { recursive: true }); fs.writeFileSync(path.join(b, '.takeloop', 'notes.json'), '[]'); fs.writeFileSync(path.join(b, 'vars.json'), '{}');
  assert.equal(templateSourceHash(a), templateSourceHash(b), 'same files, other folder; TakeLoop data and vars.json do not count');
  fs.writeFileSync(path.join(b, 'compositions', 's.html'), 's2');
  assert.notEqual(templateSourceHash(a), templateSourceHash(b));
});

// ---------- a whole batch, with an injected queue
const MOD = pathToFileURL(path.join(import.meta.dirname, 'batch.js')).href;
function run(code) {
  const tmp = fs.mkdtempSync(path.join(TMP, 'ws-'));
  const env = { ...process.env, TAKELOOP_DATA_DIR: path.join(tmp, 'data'), TAKELOOP_BASE_DIR: path.join(tmp, 'base'), TAKELOOP_NO_WINDOW: '1' };
  const script = `const B = await import(${JSON.stringify(MOD)}); const fs = await import('node:fs'); const path = await import('node:path'); const TMP = ${JSON.stringify(tmp)};
    const out = await (async () => { ${code} })(); console.log(JSON.stringify(out)); process.exit(0);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  try { assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split('\n').pop()); }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
// a small workspace template (canvas: no runtime needed) and a fake queue that records what is queued
const SETUP = `
  const tdir = path.join(TMP, 'base', 'templates', 'card'); fs.mkdirSync(tdir, { recursive: true });
  fs.writeFileSync(path.join(tdir, 'index.html'), '<canvas></canvas><script src="film.js"></script>');
  fs.writeFileSync(path.join(tdir, 'film.js'), 'window.v = 1;');
  fs.writeFileSync(path.join(tdir, 'render.js'), '// render');
  fs.writeFileSync(path.join(tdir, 'template.json'), JSON.stringify({ name: 'Card', kind: 'canvas', brandSlot: false, fields: [{ id: 'title', type: 'text', label: 'Package', maxChars: 20, required: true }, { id: 'price', type: 'number', label: 'Price' }], formats: [{ id: 'square', w: 540, h: 540 }, { id: 'reel', w: 540, h: 960 }] }));
  const Q = { jobs: [], n: 0,
    create: async b => { const j = { id: 'j' + (++Q.n), state: 'queued', ...b }; Q.jobs.push(j); return j; },
    get: id => Q.jobs.find(j => j.id === id) || null, list: () => Q.jobs.slice().reverse(),
    cancelGroup: g => { let n = 0; for (const j of Q.jobs) if (j.group === g && ['queued', 'running'].includes(j.state)) { j.state = 'cancelled'; n++; } return n; } };
  const events = []; let rescans = 0;
  B.configureBatch({ jobs: Q, project: id => ({ id }), rescan: async () => { rescans++; }, emit: e => events.push(e) });
  const csv = ['Package,Price', ...Array.from({ length: 10 }, (_, i) => 'Offer ' + (i + 1) + ',' + (10 + i))].join('\\n');
  // the queue finishing a job: the render file and the queue's done event
  const finish = (j, v = 1) => { const p = path.join(TMP, 'out-' + j.id + '.mp4'); fs.writeFileSync(p, 'mp4 ' + j.id); j.state = 'done'; j.version = v; j.outputPath = p; j.finishedAt = new Date().toISOString(); B.onJobEvent({ type: 'done', job: j }); };
`;
test('a 10-row CSV makes 10 row films in <films>/<batch>/, renders queue one group in row order, one cancel stops it', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv, name: 'Autumn offers', namePattern: '{title}_{format}', formats: ['square'], checkUrls: false });
    const dirs = fs.readdirSync(made.dir).sort();
    const rows = made.rows.map(x => ({ id: x.id, status: x.status, film: !!x.film, inBatch: x.film && path.dirname(x.film.path) === made.dir, vars: x.film && JSON.parse(fs.readFileSync(path.join(x.film.path, 'vars.json'), 'utf8')), meta: x.film && JSON.parse(fs.readFileSync(path.join(x.film.path, '.takeloop', 'project.json'), 'utf8')) }));
    const queued = await B.renderBatch(made.id, { rows: 'all' });
    const again = await B.renderBatch(made.id, { rows: ['r1'] });
    const st = await B.batchStatus(made.id);
    const cancelled = await B.cancelBatch(made.id);
    return { id: made.id, dir: made.dir, dirs, rows, rescans, queued, again, jobs: Q.jobs.map(j => ({ project: j.project, mode: j.mode, format: j.format, group: j.group, item: j.groupItem })), statuses: st.rows.map(x => x.status), cancelled, after: Q.jobs.map(j => j.state), list: B.listBatches().map(b => b.id) };`);
  assert.equal(r.id, 'autumn-offers');
  assert.ok(r.dir.endsWith(path.join('base', 'films', 'autumn-offers')), r.dir);
  assert.ok(r.dirs.includes('batch.json') && r.dirs.includes('_template'));
  assert.equal(r.rows.length, 10); assert.ok(r.rows.every(x => x.film && x.inBatch && x.status === 'ok'));
  assert.deepEqual(r.rows[2].vars, { title: 'Offer 3', price: 12 });
  assert.equal(r.rows[0].meta.batch, 'autumn-offers'); assert.equal(r.rows[0].meta.batchRow, 'r1'); assert.equal(r.rows[0].meta.template, 'card');
  assert.deepEqual(r.rows[0].meta.formats.map(f => f.id), ['square']);
  assert.ok(r.rescans >= 1);
  assert.equal(r.queued.jobs, 10); assert.deepEqual(r.queued.queued, r.rows.map(x => x.id));
  assert.ok(r.jobs.every(j => j.mode === 'full' && j.format === 'square' && j.group === 'batch:autumn-offers'));
  assert.deepEqual(r.jobs.map(j => j.item), r.rows.map(x => x.id), 'one job per row, in row order');
  assert.equal(r.again.jobs, 0); assert.match(r.again.skipped[0].why, /already queued/);
  assert.ok(r.statuses.every(s => s === 'queued'));
  assert.equal(r.cancelled.cancelled, 10); assert.ok(r.after.every(s => s === 'cancelled'));
  assert.deepEqual(r.list, ['autumn-offers']);
});
test('invalid rows are flagged and never get a film or a render; no valid row refuses the batch', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv: 'Package,Price\\nGood,1\\n,2\\nThis package name is far too long,3\\nAlso good,cheap', checkUrls: false });
    const q = await B.renderBatch(made.id);
    let refused = null; try { await B.createBatch({ template: 'card', csv: 'Package\\n\\n,', checkUrls: false }); } catch (e) { refused = e.message; }
    let noCol = null; try { await B.createBatch({ template: 'card', csv: 'Price\\n1', checkUrls: false }); } catch (e) { noCol = e.message; }
    return { rows: made.rows.map(x => ({ s: x.status, film: !!x.film, p: x.problems })), q, refused, noCol };`);
  assert.deepEqual(r.rows.map(x => x.s), ['ok', 'invalid', 'invalid', 'invalid']);
  assert.deepEqual(r.rows.map(x => x.film), [true, false, false, false]);
  assert.match(r.rows[3].p[0], /Price: a number expected/);
  assert.equal(r.q.jobs, 1); assert.equal(r.q.skipped.length, 3); assert.match(r.q.skipped[0].why, /^invalid/);
  assert.match(r.noCol, /No valid row/);
  assert.match(r.refused, /No valid row|empty/);
});
test('finished renders get their pattern names; a template change marks rows stale; re-render queues only rendered rows; changed values mark only that row', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv, name: 'Promo', namePattern: '{title}_{format}', formats: ['square', 'reel'], checkUrls: false });
    await B.renderBatch(made.id, { rows: ['r1', 'r2', 'r3'] });
    for (const j of Q.jobs) finish(j);
    const named = fs.readdirSync(B.namedDir(made.id)).sort();
    const st1 = await B.batchStatus(made.id);
    // a review note and a version on row 1's film, which a rebuild must keep exactly
    const meta1 = path.join(st1.rows[0].film.path, '.takeloop');
    const NOTES = JSON.stringify([{ id: 'n1', t: 1.5, text: 'Logo bigger', status: 'open' }]), VERSIONS = JSON.stringify([{ v: 1, file: 'render/a_v1.mp4' }]);
    fs.writeFileSync(path.join(meta1, 'notes.json'), NOTES); fs.writeFileSync(path.join(meta1, 'versions.json'), VERSIONS);
    // the agent fixes the batch's template copy once
    fs.writeFileSync(path.join(st1.templateDir, 'film.js'), 'window.v = 2;');
    const st2 = await B.batchStatus(made.id);
    const before = Q.jobs.length;
    const re = await B.rerenderStale(made.id);
    const newJobs = Q.jobs.slice(before).map(j => j.groupItem + ':' + j.format);
    const filmJs = fs.readFileSync(path.join(st1.rows[5].film.path, 'film.js'), 'utf8');
    for (const j of Q.jobs.slice(before)) finish(j, 2);
    const st3 = await B.batchStatus(made.id);
    const named2 = fs.readdirSync(B.namedDir(made.id)).sort();
    const setr = await B.setRows(made.id, [{ id: 'r2', values: { price: 99 } }, { values: { title: 'Extra', price: 5 } }]);
    const re2 = await B.rerenderStale(made.id);
    const none = await B.rerenderStale(made.id);
    return { named, s1: st1.rows.map(x => x.status + (x.version ? x.version : '')), s2: st2.rows.map(x => x.status), stale2: st2.rows[0].stale, re, newJobs, filmJs, s3: st3.rows.map(x => x.status + (x.version || '')), named2,
      setr: { changed: setr.changed, added: setr.added, statuses: setr.rows.map(x => x.status) }, re2: { stale: re2.stale, queued: re2.queued }, none: none.note, notesKept: fs.readFileSync(path.join(meta1, 'notes.json'), 'utf8') === NOTES && fs.readFileSync(path.join(meta1, 'versions.json'), 'utf8') === VERSIONS };`);
  assert.deepEqual(r.named, ['Offer-1_reel.mp4', 'Offer-1_square.mp4', 'Offer-2_reel.mp4', 'Offer-2_square.mp4', 'Offer-3_reel.mp4', 'Offer-3_square.mp4']);
  assert.deepEqual(r.s1.slice(0, 4), ['done1', 'done1', 'done1', 'ok']);
  assert.ok(r.s2.every(s => s === 'stale'), 'every row film was made from the old template');
  assert.deepEqual(r.stale2, ['template']);
  assert.deepEqual(r.re.queued, ['r1', 'r2', 'r3'], 'only the rows rendered before are queued again');
  assert.deepEqual(r.newJobs, ['r1:square', 'r1:reel', 'r2:square', 'r2:reel', 'r3:square', 'r3:reel']);
  assert.equal(r.re.rebuiltOnly.length, 7, 'the other rows are made again without a render');
  assert.equal(r.filmJs, 'window.v = 2;', 'the row films have the fixed template');
  assert.deepEqual(r.s3.slice(0, 4), ['done2', 'done2', 'done2', 'ok']);
  assert.deepEqual(r.named2, r.named, 'the named outputs now point at the new renders (no second copies)');
  assert.deepEqual(r.setr.changed, ['r2']); assert.deepEqual(r.setr.added, ['r11']);
  assert.equal(r.setr.statuses[1], 'stale'); assert.equal(r.setr.statuses.filter(s => s === 'stale').length, 1, 'only the changed row is stale');
  assert.equal(r.setr.statuses[10], 'ok', 'the added row got its film');
  assert.deepEqual(r.re2.stale, ['r2']); assert.deepEqual(r.re2.queued, ['r2']);
  assert.match(r.none, /No row is stale/);
  assert.ok(r.notesKept);
});
test('a render that ends while later rows are still being queued keeps its result (no lost batch.json update)', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv, namePattern: '{title}', formats: ['square'], checkUrls: false });
    // this queue finishes each job as the next one is created, before create returns
    const create0 = Q.create; Q.create = async b => { const last = Q.jobs.at(-1); if (last && last.state === 'queued') finish(last); return create0(b); };
    await B.renderBatch(made.id, { rows: ['r1', 'r2', 'r3'] });
    finish(Q.jobs.at(-1));
    const st = await B.batchStatus(made.id);
    return st.rows.slice(0, 3).map(x => x.status + ':' + x.renders.length + ':' + x.jobs.length);`);
  assert.deepEqual(r, ['done:1:1', 'done:1:1', 'done:1:1']);
});
test('a batch named "test" (a helper-folder name) still lists its rows as films, never the batch folder', () => {
  const SCAN = pathToFileURL(path.join(import.meta.dirname, 'scan.js')).href, CFG = pathToFileURL(path.join(import.meta.dirname, 'config.js')).href;
  const r = run(`
    const films = path.join(TMP, 'base', 'films');
    for (const f of ['test/batch.json', 'test/row-a/index.html', 'test/row-b/index.html', 'test/_template/index.html', 'plain/index.html']) { fs.mkdirSync(path.dirname(path.join(films, f)), { recursive: true }); fs.writeFileSync(path.join(films, f), f.endsWith('.json') ? '{"v":1,"rows":[]}' : '<canvas></canvas>'); }
    const { saveConfig } = await import(${JSON.stringify(CFG)}); saveConfig({ roots: [{ path: films, type: 'container', enabled: true }] });
    const S = await import(${JSON.stringify(SCAN)}); await S.scan();
    return S.index().projects.map(p => p.name + ':' + (p.batch || '-')).sort();`);
  assert.deepEqual(r, ['plain:-', 'row-a:test', 'row-b:test']);
});
test('a normal film that keeps its own batch.json (a data file) stays one film; its subfolders are not listed as films', () => {
  const SCAN = pathToFileURL(path.join(import.meta.dirname, 'scan.js')).href, CFG = pathToFileURL(path.join(import.meta.dirname, 'config.js')).href;
  const r = run(`
    const films = path.join(TMP, 'base', 'films');
    const files = { 'promo/index.html': '<canvas></canvas>', 'promo/batch.json': '{"items":[1,2,3]}', 'promo/assets/a.png': 'x', 'promo/src/s.js': '1',
      'promo2/index.html': '<canvas></canvas>', 'promo2/batch.json': '{"v":1,"rows":[]}', 'promo2/compositions/c.html': '<p>' };
    for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(films, f)), { recursive: true }); fs.writeFileSync(path.join(films, f), t); }
    const { saveConfig } = await import(${JSON.stringify(CFG)}); saveConfig({ roots: [{ path: films, type: 'container', enabled: true }] });
    const S = await import(${JSON.stringify(SCAN)}); await S.scan();
    const B = await import(${JSON.stringify(MOD)});
    return { films: S.index().projects.map(p => p.name + ':' + (p.batch || '-')).sort(), batches: B.listBatches().map(b => b.id) };`);
  assert.deepEqual(r.films, ['promo2:-', 'promo:-'], 'a batch.json without the batch shape, or without _template next to it, is not a batch');
  assert.deepEqual(r.batches, []);
});
test('a failed row render is reported on the row', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv: 'Package\\nA', checkUrls: false });
    await B.renderBatch(made.id); const j = Q.jobs[0]; j.state = 'failed'; j.error = 'boom'; B.onJobEvent({ type: 'failed', job: j });
    const st = await B.batchStatus(made.id); return { s: st.rows[0].status, e: st.rows[0].error, ev: events.map(e => e.what) };`);
  assert.equal(r.s, 'failed'); assert.equal(r.e, 'boom'); assert.ok(r.ev.includes('created') && r.ev.includes('queued') && r.ev.includes('job'));
});

// ---------- tl_batch
test('tl_batch: actions reach the batch routes; texts name the template copy, statuses and outputs', async () => {
  const { z } = await import('zod');
  const calls = [];
  const st = { id: 'promo', name: 'Promo', template: 'card', dir: 'D:/w/films/promo', templateDir: 'D:/w/films/promo/_template', outputs: 'D:/w/outputs/batches/promo', namePattern: '{title}', formats: [{ id: 'square', w: 540, h: 540 }], mapping: { title: 'Package' }, counts: { done: 1, stale: 1, invalid: 1 },
    rows: [{ id: 'r1', status: 'done', version: 2, values: { title: 'A' }, film: { path: 'D:/w/films/promo/a' }, renders: [{ format: 'square', named: 'D:/w/outputs/batches/promo/A.mp4' }] },
      { id: 'r2', status: 'stale', stale: ['template'], version: 1, values: { title: 'B' } }, { id: 'r3', status: 'invalid', values: {}, problems: ['Package: required, but empty'] }] };
  const call = async (m, p, b) => { calls.push([m, p, b]); if (p === '/api/batches' && m === 'GET') return { batches: [], dir: 'D:/w/films', outputs: 'D:/o' };
    if (p.endsWith('/render') || p.endsWith('/rerender')) return { batch: 'promo', queued: ['r1'], jobs: 1, skipped: [], stale: ['r1'], rebuiltOnly: [] };
    if (p.endsWith('/cancel')) return { cancelled: 2 }; if (p === '/api/show') return { how: 'window' }; return { ...st, changed: ['r1'], added: [], report: { unused: [], warnings: [], mappingProblems: [] } }; };
  const t = batchTools({ call, z }).tl_batch;
  assert.match(await t.run({ action: 'list' }), /No batches yet/);
  const created = await t.run({ action: 'create', template: 'card', csv: 'a\n1' });
  assert.match(created, /does NOT|Nothing was rendered/); assert.match(created, /_template/);
  assert.deepEqual(calls.at(-1).slice(0, 2), ['POST', '/api/batches']);
  const s = await t.run({ action: 'status', batch: 'promo' });
  assert.match(s, /r1 \[done v2\]/); assert.match(s, /r2 \[stale \(template changed, last render v1\)\]/); assert.match(s, /r3 \[INVALID/); assert.match(s, /output square: .*A\.mp4/);
  assert.match(await t.run({ action: 'render', batch: 'promo', rows: ['r1'] }), /one at a time/); assert.deepEqual(calls.at(-1).slice(0, 3), ['POST', '/api/batch/promo/render', { rows: ['r1'] }]);
  assert.match(await t.run({ action: 'rerender_stale', batch: 'promo' }), /Stale rows: r1/);
  assert.match(await t.run({ action: 'preview', batch: 'promo' }), /batch page/); assert.deepEqual(calls.at(-1), ['POST', '/api/show', { hash: '#/batches/promo' }]);
  assert.match(await t.run({ action: 'cancel', batch: 'promo' }), /Cancelled 2 renders/);
  assert.match(await t.run({ action: 'set_rows', batch: 'promo', rows: [{ id: 'r1', values: { title: 'Z' } }] }), /Changed: r1/);
  await assert.rejects(t.run({ action: 'status' }), /Give batch/);
  await assert.rejects(t.run({ action: 'create' }), /Give template/);
  assert.ok(t.schema.action.options.includes('rerender_stale'));
  assert.match(rowLine({ id: 'r9', status: 'rendering', progress: 0.42, values: {} }), /rendering 42%/);
  assert.match(statusText(st), /fix it ONCE/);
});

test('the example CSV of the built-in promo template: every row valid, columns found by the field labels', async () => {
  const { getTemplate, GALLERY_DIR } = await import('./templates.js');
  const { prepare } = await import('./batch.js');
  const text = fs.readFileSync(path.join(GALLERY_DIR, 'promo-offer', 'batch-example.csv'), 'utf8');
  const p = await prepare(getTemplate('promo-offer'), { text, kind: 'text' }, { namePattern: '{title}_{format}', formats: ['reel', 'square'], checkUrls: false });
  assert.deepEqual(p.mapping, { title: 'Title', price: 'Price', details: 'Details', cta: 'Call to action' });
  assert.equal(p.counts.valid, 4); assert.equal(p.counts.invalid, 0); assert.deepEqual(p.problems, []);
  assert.deepEqual(p.rows[0].names, { reel: 'Spring-Sale_reel', square: 'Spring-Sale_square' });
});

// ---------- review fixes
test('a row whose CSV-side media file moved away is made again from the film\'s own copy; a row that cannot be made again is skipped, the rest go on', () => {
  const r = run(SETUP + `
    const csvDir = path.join(TMP, 'sheet'); fs.mkdirSync(csvDir, { recursive: true });
    const tj = JSON.parse(fs.readFileSync(path.join(tdir, 'template.json'), 'utf8')); tj.fields.push({ id: 'logo', type: 'image', label: 'Logo' }); tj.formats = [{ id: 'square', w: 540, h: 540 }];
    fs.writeFileSync(path.join(tdir, 'template.json'), JSON.stringify(tj));
    fs.writeFileSync(path.join(csvDir, 'logo.png'), 'png'); fs.writeFileSync(path.join(csvDir, 'other.png'), 'png2');
    fs.writeFileSync(path.join(csvDir, 'rows.csv'), 'Package,Price,Logo\\nA,1,logo.png\\nB,2,logo.png\\nC,3,other.png\\nD,4,\\n');
    const made = await B.createBatch({ template: 'card', csvPath: path.join(csvDir, 'rows.csv'), namePattern: '{title}', checkUrls: false });
    await B.renderBatch(made.id); for (const j of Q.jobs) finish(j);
    // the CSV folder is tidied up: logo.png goes, and row C's film loses its own copy of other.png too
    fs.renameSync(path.join(csvDir, 'logo.png'), path.join(csvDir, 'logo-old.png')); fs.rmSync(path.join(csvDir, 'other.png'));
    const cFilm = made.rows[2].film.path; fs.rmSync(path.join(cFilm, 'assets'), { recursive: true, force: true });
    const cIndexBefore = fs.readFileSync(path.join(cFilm, 'index.html'), 'utf8');
    const st0 = await B.batchStatus(made.id);
    fs.writeFileSync(path.join(st0.templateDir, 'index.html'), '<canvas id="v2"></canvas><script src="film.js"></script>');
    const before = Q.jobs.length;
    const re = await B.rerenderStale(made.id);
    const st = await B.batchStatus(made.id);
    const aVars = JSON.parse(fs.readFileSync(path.join(made.rows[0].film.path, 'vars.json'), 'utf8'));
    return { re: { queued: re.queued, skipped: re.skipped }, newJobs: Q.jobs.slice(before).map(j => j.groupItem), status: st.rows.map(x => x.status), cErr: st.rows[2].error,
      aIndex: fs.readFileSync(path.join(made.rows[0].film.path, 'index.html'), 'utf8'), aVars, cIndex: fs.readFileSync(path.join(cFilm, 'index.html'), 'utf8') === cIndexBefore };`);
  assert.deepEqual(r.re.queued, ['r1', 'r2', 'r4'], 'the other rows are queued');
  assert.deepEqual(r.newJobs, ['r1', 'r2', 'r4']);
  assert.equal(r.re.skipped.length, 1); assert.equal(r.re.skipped[0].row, 'r3'); assert.match(r.re.skipped[0].why, /could not be made again: .*logo: file not found/);
  assert.match(r.aIndex, /id="v2"/, 'row A has the new template'); assert.equal(r.aVars.logo, 'assets/logo.png', 'from its own copy');
  assert.ok(r.cIndex, 'the refused row\'s film was left as it was (nothing half-written)');
  assert.deepEqual(r.status, ['queued', 'queued', 'stale', 'queued']); assert.match(r.cErr, /logo: file not found/);
});
test('a second batch with a long name gets a folder name within the batch name rules (no orphan folder)', () => {
  const r = run(SETUP + `
    const name = 'Winter Offers For Every Branch Office Across The Region 2026';
    const a = await B.createBatch({ template: 'card', csv: 'Package\\nAlpha', name, checkUrls: false });
    const b = await B.createBatch({ template: 'card', csv: 'Package\\nAlpha', name, checkUrls: false });
    return { a: a.id, b: b.id, list: B.listBatches().map(x => x.id).sort(), folders: fs.readdirSync(path.join(TMP, 'base', 'films')).sort() };`);
  assert.equal(r.a, 'winter-offers-for-every-branch-office-across-the');
  assert.ok(r.b.length <= 48 && /-2$/.test(r.b), r.b);
  assert.deepEqual(r.list, [r.a, r.b].sort()); assert.deepEqual(r.folders, [r.a, r.b].sort());
});
test('a row whose film folder is gone shows as pending and render makes its film again', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv, formats: ['square'], checkUrls: false });
    const gone = made.rows[9].film.path; fs.renameSync(gone, path.join(TMP, 'moved-away'));
    const st = await B.batchStatus(made.id), row = st.rows[9];
    const scansBefore = rescans;
    const q = await B.renderBatch(made.id, { rows: ['r10'] });
    const st2 = await B.batchStatus(made.id);
    return { status: row.status, missing: row.missing, film: row.film, err: row.error, q: { made: q.made, queued: q.queued, jobs: q.jobs }, rescanned: rescans > scansBefore, back: fs.existsSync(path.join(gone, 'vars.json')), after: st2.rows[9].status };`);
  assert.equal(r.status, 'pending'); assert.equal(r.missing, true); assert.equal(r.film, null); assert.match(r.err, /film folder is gone/);
  assert.deepEqual(r.q, { made: ['r10'], queued: ['r10'], jobs: 1 });
  assert.ok(r.rescanned, 'the film list describes the new film'); assert.ok(r.back); assert.equal(r.after, 'queued');
  const s = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv: 'Package\\nA\\nB', formats: ['square'], checkUrls: false });
    fs.renameSync(made.rows[1].film.path, path.join(TMP, 'away'));
    return await B.rerenderStale(made.id, { all: true });`);
  assert.deepEqual(s.stale, ['r2']); assert.deepEqual(s.queued, ['r2']);
});
test('named outputs: a re-render replaces its own copy (no "(2)") even when the link count is 1; a renamed row leaves no old file; the film title follows', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv: 'Package\\nSummer Sale\\nWinter', namePattern: '{title}', formats: ['square'], checkUrls: false });
    await B.renderBatch(made.id); for (const j of Q.jobs) finish(j);
    // the row's own render file goes (Trash): the named file's link count drops to 1, as a copy on another drive has
    fs.rmSync(Q.jobs[0].outputPath);
    fs.writeFileSync(path.join((await B.batchStatus(made.id)).templateDir, 'film.js'), 'window.v = 3;');
    let n = Q.jobs.length; await B.rerenderStale(made.id); for (const j of Q.jobs.slice(n)) finish(j, 2);
    const afterRe = fs.readdirSync(B.namedDir(made.id)).sort();
    await B.setRows(made.id, [{ id: 'r1', values: { title: 'Summer Mega' } }]);
    n = Q.jobs.length; await B.rerenderStale(made.id); for (const j of Q.jobs.slice(n)) finish(j, 3);
    const afterRename = fs.readdirSync(B.namedDir(made.id)).sort();
    const title = JSON.parse(fs.readFileSync(path.join(made.rows[0].film.path, '.takeloop', 'project.json'), 'utf8')).title;
    return { afterRe, afterRename, title };`);
  assert.deepEqual(r.afterRe, ['Summer-Sale.mp4', 'Winter.mp4']);
  assert.deepEqual(r.afterRename, ['Summer-Mega.mp4', 'Winter.mp4'], 'the old name is gone');
  assert.match(r.title, /^Summer Mega · /);
});
test('renders of the same batch at once queue every row once', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv, formats: ['square'], checkUrls: false });
    const slow = Q.create; Q.create = async b => { await new Promise(res => setTimeout(res, 2)); return slow(b); };
    const [a, b, c] = await Promise.all([B.renderBatch(made.id), B.renderBatch(made.id), B.rerenderStale(made.id, { all: true })]);
    return { jobs: Q.jobs.length, items: Q.jobs.map(j => j.groupItem), a: a.jobs, b: b.jobs, bSkipped: b.skipped.length, c: c.jobs || 0 };`);
  assert.equal(r.jobs, 10, 'not 20'); assert.equal(new Set(r.items).size, 10);
  assert.equal(r.a, 10); assert.equal(r.b, 0); assert.equal(r.bSkipped, 10); assert.equal(r.c, 0);
});
test('MAX_JOBS counts the batch\'s renders already waiting in the queue', () => {
  const r = run(SETUP + `
    const big = ['Package', ...Array.from({ length: 100 }, (_, i) => 'Row ' + (i + 1))].join('\\n');
    const made = await B.createBatch({ template: 'card', csv: big, formats: ['square', 'reel'], checkUrls: false });
    const one = await B.renderBatch(made.id);
    const two = await B.renderBatch(made.id);
    return { one: one.jobs, two: two.jobs, total: Q.jobs.length, why: two.skipped.find(s => /at most/.test(s.why))?.why || null, max: B.MAX_JOBS };`);
  assert.equal(r.one, r.max); assert.equal(r.two, 0); assert.equal(r.total, r.max); assert.match(r.why, /wait in the queue/);
});
test('a film that cannot be made is not an invalid row: it shows the reason as pending and the next render tries again', () => {
  const r = run(SETUP + `
    const csvDir = path.join(TMP, 'sheet'); fs.mkdirSync(csvDir, { recursive: true });
    const tj = JSON.parse(fs.readFileSync(path.join(tdir, 'template.json'), 'utf8')); tj.fields.push({ id: 'logo', type: 'image', label: 'Logo' }); fs.writeFileSync(path.join(tdir, 'template.json'), JSON.stringify(tj));
    fs.writeFileSync(path.join(csvDir, 'logo.png'), 'png'); fs.writeFileSync(path.join(csvDir, 'rows.csv'), 'Package,Logo\\nA,logo.png\\nB,\\n');
    const made = await B.createBatch({ template: 'card', csvPath: path.join(csvDir, 'rows.csv'), formats: ['square'], checkUrls: false });
    fs.renameSync(made.rows[0].film.path, path.join(TMP, 'away')); fs.renameSync(path.join(csvDir, 'logo.png'), path.join(csvDir, 'gone.png'));
    const q1 = await B.renderBatch(made.id);
    const s1 = (await B.batchStatus(made.id)).rows[0];
    fs.renameSync(path.join(csvDir, 'gone.png'), path.join(csvDir, 'logo.png'));
    const q2 = await B.renderBatch(made.id, { rows: ['r1'] });
    const s2 = (await B.batchStatus(made.id)).rows[0];
    return { q1: { queued: q1.queued, skipped: q1.skipped }, s1: { status: s1.status, error: s1.error, problems: s1.problems }, q2: q2.queued, s2: { status: s2.status, error: s2.error || null } };`);
  assert.deepEqual(r.q1.queued, ['r2']); assert.match(r.q1.skipped[0].why, /could not be made: .*file not found/);
  assert.equal(r.s1.status, 'pending'); assert.match(r.s1.error, /file not found/); assert.deepEqual(r.s1.problems, []);
  assert.deepEqual(r.q2, ['r1']); assert.deepEqual(r.s2, { status: 'queued', error: null });
});
test('stale rows: a change of the brand kit\'s content or of a media file a row names by full path', () => {
  const r = run(SETUP + `
    const csvDir = path.join(TMP, 'sheet'); fs.mkdirSync(csvDir, { recursive: true });
    const tj = JSON.parse(fs.readFileSync(path.join(tdir, 'template.json'), 'utf8')); tj.fields.push({ id: 'logo', type: 'image', label: 'Logo' }); fs.writeFileSync(path.join(tdir, 'template.json'), JSON.stringify(tj));
    fs.writeFileSync(path.join(csvDir, 'logo.png'), 'png'); fs.writeFileSync(path.join(csvDir, 'rows.csv'), 'Package,Logo\\nA,logo.png\\nB,\\n');
    const made = await B.createBatch({ template: 'card', csvPath: path.join(csvDir, 'rows.csv'), formats: ['square'], checkUrls: false });
    const s0 = (await B.batchStatus(made.id)).rows.map(x => x.status);
    fs.writeFileSync(path.join(csvDir, 'logo.png'), 'a new logo');
    const s1 = (await B.batchStatus(made.id)).rows.map(x => x.status + (x.stale ? ':' + x.stale : ''));
    const bd = path.join(TMP, 'base', 'brands', 'acme'); fs.mkdirSync(bd, { recursive: true }); fs.writeFileSync(path.join(bd, 'brand.json'), '{"name":"Acme"}');
    const st1 = B.brandStamp('acme'); fs.writeFileSync(path.join(bd, 'brand.json'), '{"name":"Acme","colors":{"primary":"#ff0000"}}');
    return { s0, s1, brandChanges: st1 !== B.brandStamp('acme'), none: B.brandStamp('nope') };`);
  assert.deepEqual(r.s0, ['ok', 'ok']); assert.deepEqual(r.s1, ['stale:values', 'ok']);
  assert.ok(r.brandChanges); assert.equal(r.none, 'none');
});
test('CSV limits: at most MAX_COLUMNS columns (memory), extra cells of a later line dropped, more than MAX_ROWS rows refused early', async () => {
  const { MAX_COLUMNS, MAX_ROWS } = await import('./batch.js');
  assert.throws(() => parseCsv(Array.from({ length: MAX_COLUMNS + 1 }, (_, i) => 'c' + i).join(',') + '\n1\n'), /more than 200 columns/);
  assert.throws(() => parseCsv(','.repeat(200000) + '\n' + 'x\n'.repeat(500)), /more than 200 columns/);
  const wide = parseCsv('a,b\n1,2,' + 'x,'.repeat(5000) + '\n');
  assert.deepEqual(wide.rows, [['1', '2']]); assert.match(wide.warnings[0], /cells for 2 columns/);
  assert.throws(() => parseCsv('a\n' + 'x\n'.repeat(MAX_ROWS + 5)), /more than 500 rows/);
  assert.equal(parseCsv('a\n' + 'x\n'.repeat(MAX_ROWS)).rows.length, MAX_ROWS);
});
test('decimal commas: a semicolon CSV reads 29,90 as 29.9; 1.234,50 is read anywhere; a bare 1,234 elsewhere stays text', async () => {
  const n = { type: 'number' };
  assert.equal(normalizeValue(n, '29,90', { decimalComma: true }), 29.9);
  assert.equal(normalizeValue(n, '1.234,50'), 1234.5);
  assert.equal(normalizeValue(n, '1,234'), '1,234');
  assert.equal(normalizeValue(n, '-3,5', { decimalComma: true }), -3.5);
  const { prepare } = await import('./batch.js');
  const t = { ok: true, id: 'x', name: 'X', dir: TMP, formats: [], fields: [{ id: 'title', type: 'text' }, { id: 'count', type: 'number', label: 'Count' }] };
  const p = await prepare(t, { text: 'Title;Price;Count\nA;$1;29,90\nB;$2;3\n', kind: 'text' }, { checkUrls: false });
  assert.deepEqual(p.rows.map(r => r.problems), [[], []]); assert.equal(p.rows[0].values.count, 29.9); assert.equal(p.decimalComma, true);
});
test('links and paths a row may name: redirects re-checked hop by hop, names that lead inside, private hosts even unchecked, no full or network paths from a link', async () => {
  const { privateIp, resolvesPrivate, isUncPath } = await import('./netcheck.js');
  const { fieldProblem } = await import('./templates.js');
  // (1) a public link redirecting to this computer
  const hops = [];
  const f = async (u, o) => { hops.push([u, o.redirect]); return u.startsWith('https://cdn.example.com/') ? resp(302, '', { location: 'http://127.0.0.1:7810/api/x.png' }) : resp(200); };
  assert.match(await urlAnswers('https://cdn.example.com/a.png', { fetch: f }), /not on the public internet/);
  assert.deepEqual(hops, [['https://cdn.example.com/a.png', 'manual']], 'the private hop is never fetched');
  assert.equal(await urlAnswers('https://cdn.example.com/a.png', { fetch: async (u) => u.endsWith('a.png') ? resp(301, '', { location: '/b.png' }) : resp(200) }), true, 'a public redirect is followed');
  // (2) names: a trailing dot, reserved ranges, names that resolve inside
  for (const h of ['localhost.', 'LOCALHOST..', '192.0.2.1', '198.18.0.5', '192.0.0.8', 'printer.lan.', 'x.internal']) assert.equal(privateHost(h), true, h);
  assert.equal(privateHost('cdn.example.com.'), false);
  assert.equal(privateIp('10.0.0.1'), true); assert.equal(privateIp('::1'), true); assert.equal(privateIp('fd00::1'), true); assert.equal(privateIp('::ffff:192.168.1.1'), true); assert.equal(privateIp('2606:4700::1'), false); assert.equal(privateIp('8.8.8.8'), false);
  const lookup = async h => h === '127.0.0.1.nip.io' ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '93.184.216.34', family: 4 }];
  assert.equal(await resolvesPrivate('127.0.0.1.nip.io', lookup), true); assert.equal(await resolvesPrivate('cdn.example.com', lookup), false);
  assert.equal(await resolvesPrivate('nowhere.example', async () => { throw new Error('ENOTFOUND'); }), null);
  assert.match(await urlAnswers('https://127.0.0.1.nip.io/a.png', { fetch: async () => resp(200), lookup }), /leads to this computer/);
  await assert.rejects(fetchCsv('https://127.0.0.1.nip.io/a.csv', { fetch: async () => resp(200, 'a\n1'), lookup }), /public internet/);
  // (3) private links refused without a reachability check, and for normal films too
  assert.match((await validateRow(T, { title: 'X', photo: 'http://192.168.1.10/cam.png' }, {})).problems[0], /this computer or the local network/);
  assert.match(fieldProblem({ id: 'p', type: 'image' }, 'http://localhost:7810/x.png'), /local network/);
  assert.equal(fieldProblem({ id: 'p', type: 'image' }, 'https://cdn.example.com/x.png'), null);
  // (4) full paths only from rows of this computer; network paths never
  const abs = path.join(TMP, 'abs.png'); fs.writeFileSync(abs, 'x');
  assert.deepEqual((await validateRow(T, { title: 'X', photo: abs }, {})).problems, []);
  assert.match((await validateRow(T, { title: 'X', photo: abs }, { allowAbsolute: false })).problems[0], /full file path is refused/);
  assert.match((await validateRow(T, { title: 'X', photo: '\\\\host\\share\\x.png' }, {})).problems[0], /network path/);
  assert.match((await validateRow(T, { title: 'X', photo: '//host/share/x.png' }, {})).problems[0], /network path/);
  assert.match(fieldProblem({ id: 'p', type: 'image' }, '\\\\host\\share\\x.png'), /network path/);
  assert.ok(isUncPath('\\\\h\\s')); assert.ok(!isUncPath('C:\\x.png'));
  await assert.rejects(readCsvSource({ csvPath: '\\\\host\\share\\rows.csv' }), /network share/);
  const { prepare, mediaFromThisPc } = await import('./batch.js');
  assert.equal(mediaFromThisPc({ kind: 'google-sheet' }), false); assert.equal(mediaFromThisPc({ kind: 'file' }), true); assert.equal(mediaFromThisPc({ kind: 'text' }), true);
  const p = await prepare({ ...T, ok: true, name: 'P', formats: [] }, { text: `Package name,Photo\nA,${abs}\n`, kind: 'google-sheet', url: 'https://docs.google.com/x' }, { checkUrls: false });
  assert.match(p.rows[0].problems[0], /full file path is refused/);
});
test('URL checks: a few at a time, one deadline for all (the rest "not checked"), answers remembered', async () => {
  const { checkUrls, configureBatch } = await import('./batch.js');
  let open = 0, most = 0, calls = 0;
  const f = async () => { calls++; open++; most = Math.max(most, open); await new Promise(r => setTimeout(r, 20)); open--; return resp(200); };
  const urls = Array.from({ length: 20 }, (_, i) => `https://cdn.example.com/${i}.png`);
  const a = await checkUrls(urls, { fetch: f, concurrency: 4 });
  assert.equal(a.results.size, 20); assert.ok(most <= 4, 'at most 4 at once'); assert.deepEqual(a.unchecked, []);
  const hang = (u, o) => new Promise((res, rej) => o.signal.addEventListener('abort', () => rej(o.signal.reason)));
  const t0 = Date.now(); const b = await checkUrls(urls, { fetch: hang, concurrency: 6, deadlineMs: 80, timeoutMs: 300 });
  assert.ok(Date.now() - t0 < 2000, 'the deadline ends the wait'); assert.equal(b.unchecked.length, 20);
  // remembered across calls (with the hub's own fetch): a second check does not ask again
  calls = 0; configureBatch({ fetch: f });
  try { await checkUrls(urls.slice(0, 3)); await checkUrls(urls.slice(0, 3)); assert.equal(calls, 3); } finally { configureBatch(null); }
  // a link that did not answer is asked again after URL_FAIL_CACHE_MS (the user may have fixed it)
  const { URL_FAIL_CACHE_MS } = await import('./batch.js');
  let t = 1e12, up = false; const g = async () => resp(up ? 200 : 404); configureBatch({ fetch: g });
  try {
    const u = ['https://cdn.example.com/fixed-later.png'];
    assert.equal((await checkUrls(u, { now: () => t })).results.get(u[0]), 'it answered 404');
    up = true; assert.equal((await checkUrls(u, { now: () => t + 1000 })).results.get(u[0]), 'it answered 404', 'remembered a moment');
    assert.equal((await checkUrls(u, { now: () => t + URL_FAIL_CACHE_MS + 1 })).results.get(u[0]), true, 'asked again later');
  } finally { configureBatch(null); }
});
test('a batch of a template with a brand slot: rows stay ready while the brand kit is unchanged and go stale when it changes', () => {
  const r = run(SETUP + `
    const tj = JSON.parse(fs.readFileSync(path.join(tdir, 'template.json'), 'utf8')); tj.brandSlot = true; fs.writeFileSync(path.join(tdir, 'template.json'), JSON.stringify(tj));
    const made = await B.createBatch({ template: 'card', csv: 'Package\\nA\\nB', formats: ['square'], checkUrls: false });
    const s0 = made.rows.map(x => x.status);
    await B.createBatch({ template: 'card', csv: 'Package\\nC', formats: ['square'], checkUrls: false });   // another film from the demo kit
    const s1 = (await B.batchStatus(made.id)).rows.map(x => x.status);
    const kit = path.join(TMP, 'base', 'brands', made.brand, 'brand.json');
    const j = JSON.parse(fs.readFileSync(kit, 'utf8')); j.name = (j.name || 'Demo') + ' 2'; fs.writeFileSync(kit, JSON.stringify(j));
    const s2 = (await B.batchStatus(made.id)).rows.map(x => x.status + (x.stale ? ':' + x.stale : ''));
    return { brand: made.brand, s0, s1, s2 };`);
  assert.equal(r.brand, 'demo');
  assert.deepEqual(r.s0, ['ok', 'ok']); assert.deepEqual(r.s1, ['ok', 'ok'], 'unchanged kit: not stale');
  assert.deepEqual(r.s2, ['stale:values', 'stale:values']);
});
test('batch row preview frames are pruned: the newest are kept, none older than a week', async () => {
  const { pruneRowThumbs } = await import('./templates.js');
  const d = path.join(TMP, 'thumb-rows'); fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true });
  const now = Date.now();
  for (let i = 0; i < 8; i++) { const f = path.join(d, `t-${i}.jpg`); fs.writeFileSync(f, 'j'); fs.utimesSync(f, new Date(now - i * 1000), new Date(now - i * 1000)); }
  const old = path.join(d, 'old.jpg'); fs.writeFileSync(old, 'j'); fs.utimesSync(old, new Date(now - 8 * 864e5), new Date(now - 8 * 864e5));
  assert.equal(pruneRowThumbs(d, path.join(d, 't-7.jpg'), { now, max: 5 }), 3);
  assert.deepEqual(fs.readdirSync(d).sort(), ['t-0.jpg', 't-1.jpg', 't-2.jpg', 't-3.jpg', 't-4.jpg', 't-7.jpg']);
});
test('the template source hash is remembered while the files are unchanged and read again when one changes', () => {
  const d = path.join(TMP, 'tpl-cache'); fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'index.html'), 'aaaa'); fs.writeFileSync(path.join(d, 'template.json'), '{}');
  const later = Date.now() + 60e3, h1 = templateSourceHash(d, { now: later });
  assert.equal(templateSourceHash(d, { now: later }), h1);
  fs.writeFileSync(path.join(d, 'index.html'), 'bbbb');   // same size, just now
  assert.notEqual(templateSourceHash(d), h1, 'a same-size edit is seen');
});

// ---------- review round 3
const TPL_MOD = pathToFileURL(path.join(import.meta.dirname, 'templates.js')).href, BRANDS_MOD = pathToFileURL(path.join(import.meta.dirname, 'brands.js')).href;
test('CSV encodings: Windows-1252 (Excel "CSV (Comma delimited)") and UTF-16 with or without a BOM are read; stray control characters make a row invalid', async () => {
  const { decodeCsv, prepare } = await import('./batch.js');
  const cp = Buffer.from([...Buffer.from('Package,Price\nCaf'), 0xe9, ...Buffer.from(' M'), 0xfc, ...Buffer.from('nchen '), 0x80, ...Buffer.from(',5\n')]);
  assert.deepEqual(decodeCsv(cp), { text: 'Package,Price\nCafé München €,5\n', encoding: 'windows-1252' }, '0x80 is the euro sign: Windows-1252, not Latin-1');
  const u16 = 'Package\tPrice\nCafé\t5\n';
  assert.deepEqual(decodeCsv(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(u16, 'utf16le')])), { text: u16, encoding: 'utf-16le' });
  const be = Buffer.from(u16, 'utf16le'); for (let i = 0; i < be.length; i += 2) [be[i], be[i + 1]] = [be[i + 1], be[i]];
  assert.deepEqual(decodeCsv(Buffer.concat([Buffer.from([0xfe, 0xff]), be])), { text: u16, encoding: 'utf-16be' });
  assert.deepEqual(decodeCsv(Buffer.from(u16, 'utf16le')), { text: u16, encoding: 'utf-16le' }, 'no BOM: zeros in every other byte');
  assert.deepEqual(decodeCsv(Buffer.from('﻿a,b\nü,1\n')), { text: 'a,b\nü,1\n', encoding: 'utf-8' });
  assert.deepEqual(decodeCsv(Buffer.from('a,b\nü,1\n')), { text: 'a,b\nü,1\n', encoding: 'utf-8' });
  // a file on this computer and a link, as Excel saves them
  const f1 = path.join(TMP, 'excel-ansi.csv'); fs.writeFileSync(f1, cp);
  const s1 = await readCsvSource({ csvPath: f1 });
  assert.equal(s1.encoding, 'windows-1252'); assert.match(s1.text, /Café München €/);
  const card = { ok: true, id: 'c', name: 'C', dir: TMP, formats: [], fields: [{ id: 'title', type: 'text', label: 'Package', required: true }, { id: 'price', type: 'number', label: 'Price' }] };
  const p1 = await prepare(card, s1, { checkUrls: false });
  assert.equal(p1.rows[0].values.title, 'Café München €'); assert.ok(p1.warnings.some(w => /Windows-1252/.test(w)));
  const f2 = path.join(TMP, 'excel-unicode.txt'); fs.writeFileSync(f2, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Package\tPrice\nGold\t5\nSilver\t6\n', 'utf16le')]));
  const p2 = await prepare(card, await readCsvSource({ csvPath: f2 }), { checkUrls: false });
  assert.deepEqual(p2.columns, ['Package', 'Price']); assert.deepEqual(p2.rows.map(r => [r.values.title, r.problems.length]), [['Gold', 0], ['Silver', 0]]);
  const body = new Response(cp).body;
  const got = await fetchCsv('https://example.com/a.csv', { fetch: async () => ({ status: 200, ok: true, headers: new Headers({ 'content-type': 'text/csv' }), body }), lookup: null });
  assert.equal(got.encoding, 'windows-1252'); assert.match(got.text, /Café München €/);
  // what a wrong guess leaves behind is a row problem, never a film
  assert.match((await validateRow(card, { title: 'A\u0000B' }, {})).problems[0], /control characters/);
  assert.match((await validateRow(card, { title: 'Caf�' }, {})).problems[0], /replacement character/);
  assert.deepEqual((await validateRow(card, { title: 'two\nlines\tand a tab' }, {})).problems, [], 'line breaks and tabs are text');
});
test('decimal commas: in a semicolon CSV, 1.234 is one thousand two hundred thirty-four (dots group thousands); 0.500 and 1.5 stay decimals', async () => {
  const n = { type: 'number' };
  assert.equal(normalizeValue(n, '1.234', { decimalComma: true }), 1234);
  assert.equal(normalizeValue(n, '12.345.678', { decimalComma: true }), 12345678);
  assert.equal(normalizeValue(n, '0.500', { decimalComma: true }), 0.5);
  assert.equal(normalizeValue(n, '1.5', { decimalComma: true }), 1.5);
  assert.equal(normalizeValue(n, '1.234'), 1.234, 'a comma CSV keeps the dot as the decimal point');
  const { prepare } = await import('./batch.js');
  const t = { ok: true, id: 'x', name: 'X', dir: TMP, formats: [], fields: [{ id: 'title', type: 'text', label: 'Package' }, { id: 'price', type: 'number', label: 'Price' }] };
  const p = await prepare(t, { text: 'Package;Price\nA;1.234\nB;1,5\n', kind: 'text' }, { checkUrls: false });
  assert.deepEqual(p.rows.map(r => r.values.price), [1234, 1.5]);
});
test('names leading to this computer are refused without the link check too (batch rows, set_rows, ordinary films); IPv6 forms carrying an IPv4 address are judged by it', async () => {
  const { linkChecker, prepare, configureBatch } = await import('./batch.js');
  const { privateIp, resolvesPrivate } = await import('./netcheck.js');
  const { privateLinkProblems } = await import('./templates.js');
  const lookup = async h => /(^|\.)(localtest\.me|nip\.io)$/.test(h) ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '93.184.216.34', family: 4 }];
  const c = linkChecker(null, { lookup });
  assert.match(await c('http://localtest.me:7797/api/ping.png'), /leads to this computer/);
  assert.equal(await c('https://cdn.example.com/a.png'), true);
  assert.equal(await linkChecker({ results: new Map([['https://cdn.example.com/a.png', 'it answered 404']]) }, { lookup })('https://cdn.example.com/a.png'), 'it answered 404', 'a checked link keeps its answer');
  configureBatch({ lookup });
  try {
    const t = { ...T, ok: true, name: 'P', formats: [] };
    const p = await prepare(t, { text: 'Package name,Photo\nA,http://127.0.0.1.nip.io/x.png\nB,https://cdn.example.com/x.png\n', kind: 'text' }, { checkUrls: false });
    assert.match(p.rows[0].problems[0], /this computer or the local network/); assert.deepEqual(p.rows[1].problems, []);
  } finally { configureBatch(null); }
  assert.deepEqual(await privateLinkProblems([{ id: 'photo', type: 'image' }, { id: 'title', type: 'text' }], { photo: 'http://localtest.me:7797/x.png', title: 'http://localtest.me/' }, { lookup }), ['photo: a link to this computer or the local network is refused (the name localtest.me leads there)']);
  assert.deepEqual(await privateLinkProblems([{ id: 'photo', type: 'image' }], { photo: 'https://cdn.example.com/x.png' }, { lookup }), []);
  assert.equal(await resolvesPrivate('slow.example', () => new Promise(() => { }), { timeoutMs: 30 }), null, 'a lookup that never answers ends in time');
  for (const a of ['::7f00:1', '::127.0.0.1', '::ffff:7f00:1', '::ffff:127.0.0.1', '0:0:0:0:0:ffff:c0a8:101', '2002:7f00:1::', '2002:c0a8:101::1', '::', '::1', '0::5:1', 'fe80::1%eth0', '64:ff9b::808:808']) assert.equal(privateIp(a), true, a);
  for (const a of ['::ffff:8.8.8.8', '2002:808:808::1', '2606:4700::1']) assert.equal(privateIp(a), false, a);
});
test('large files are compared in chunks (no whole-file reads); short reads and differences anywhere are found', async () => {
  const { sameBytes } = await import('./templates.js');
  const a = path.join(TMP, 'same-a.bin'), b = path.join(TMP, 'same-b.bin');
  const data = Buffer.from(Array.from({ length: 1001 }, (_, i) => i % 251));
  fs.writeFileSync(a, data); fs.writeFileSync(b, data);
  assert.equal(sameBytes(a, b, { chunk: 64 }), true);
  const last = Buffer.from(data); last[1000] ^= 1; fs.writeFileSync(b, last);
  assert.equal(sameBytes(a, b, { chunk: 64 }), false, 'a difference in the last, partial chunk');
  fs.writeFileSync(b, data.subarray(0, 1000)); assert.equal(sameBytes(a, b, { chunk: 64 }), false, 'another size');
  fs.writeFileSync(b, ''); fs.writeFileSync(a, ''); assert.equal(sameBytes(a, b), true, 'two empty files');
  assert.equal(sameBytes(a, path.join(TMP, 'nope.bin')), false);
});
test('batch routes decode the batch id, so a refused name reads as typed', async () => {
  const { routes } = await import('./batch.js');
  const h = {}; routes((m, p, fn) => { h[m + ' ' + p] = fn; }, async () => ({}), {});
  await assert.rejects(async () => h['GET /api/batch/:id']({}, new URL('http://x/'), { id: '..%2Fx' }), e => /got "\.\.\/x"/.test(e.message));
  await assert.rejects(async () => h['GET /api/batch/:id']({}, new URL('http://x/'), { id: '%E0%A4%A' }), /Batch names are folder names/);
});
test('batch row films: their fields come from the batch\'s template copy, the Templates page does not list them, and their own field edits are refused', () => {
  const r = run(SETUP + `
    const T = await import(${JSON.stringify(TPL_MOD)});
    const made = await B.createBatch({ template: 'card', csv: 'Package\\nGold', formats: ['square'], checkUrls: false });
    const film = made.rows[0].film;
    const tj = path.join(made.templateDir, 'template.json'), j = JSON.parse(fs.readFileSync(tj, 'utf8')); j.fields[0].label = 'Offer name'; fs.writeFileSync(tj, JSON.stringify(j));
    const fields = T.filmFields({ path: film.path });
    let refused = null; try { T.saveFilmVars({ path: film.path }, { title: 'Edited on film page' }); } catch (e) { refused = { code: e.code, msg: e.message }; }
    const vars = JSON.parse(fs.readFileSync(path.join(film.path, 'vars.json'), 'utf8'));
    // an ordinary film with a stray "batch" key in project.json is not a batch row
    const own = T.createFilm('card', { vars: { title: 'Mine' }, parent: path.join(TMP, 'base', 'films'), meta: { batch: 'nope', batchRow: 'r1' } });
    const saved = T.saveFilmVars({ path: own.path }, { title: 'Mine 2' }).vars.title;
    const h = {}; T.routes((m, p, fn) => { h[m + ' ' + p] = fn; }, async () => ({}), { projects: () => [{ id: film.id, path: film.path }, { id: own.id, path: own.path }] });
    const listed = h['GET /api/templates/films']().map(x => x.id);
    let put = null; try { const h2 = {}; T.routes((m, p, fn) => { h2[m + ' ' + p] = fn; }, async () => ({ vars: { title: 'x' } }), { project: () => ({ id: film.id, path: film.path }) }); await h2['PUT /api/project/:id/vars']({}, null, { id: film.id }); } catch (e) { put = e.code; }
    return { fields: fields.fields.map(f => f.label), batch: fields.batch, row: fields.batchRow, refused, title: vars.title, saved, listed, own: own.id, put };`);
  assert.equal(r.fields[0], 'Offer name', 'the batch\'s template copy, not the workspace template');
  assert.equal(r.batch, 'card-batch'); assert.equal(r.row, 'r1');
  assert.equal(r.refused.code, 409); assert.match(r.refused.msg, /set_rows/); assert.equal(r.title, 'Gold', 'vars.json unchanged');
  assert.equal(r.saved, 'Mine 2');
  assert.deepEqual(r.listed, [r.own]); assert.equal(r.put, 409);
});
test('named outputs: a file the user put in place of ours, or edited in place, is never deleted; the new render takes "(2)"', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv: 'Package\\nGold\\nSilver\\nBronze', namePattern: '{title}', formats: ['square'], checkUrls: false });
    await B.renderBatch(made.id); for (const j of Q.jobs) finish(j);
    const nd = B.namedDir(made.id);
    fs.rmSync(path.join(nd, 'Gold.mp4')); fs.writeFileSync(path.join(nd, 'Gold.mp4'), 'graded by the user');   // replaced
    fs.writeFileSync(path.join(nd, 'Silver.mp4'), 'edited in place, longer');                                 // overwritten in place (a hard link: same file id)
    fs.writeFileSync(path.join((await B.batchStatus(made.id)).templateDir, 'film.js'), 'window.v = 9;');
    let n = Q.jobs.length; await B.rerenderStale(made.id); for (const j of Q.jobs.slice(n)) finish(j, 2);
    const afterRe = fs.readdirSync(nd).sort();
    // Bronze's own file was replaced too, then the row is renamed: the old name is the user's file now and stays
    fs.rmSync(path.join(nd, 'Bronze.mp4')); fs.writeFileSync(path.join(nd, 'Bronze.mp4'), 'mine');
    await B.setRows(made.id, [{ id: 'r3', values: { title: 'Copper' } }]);
    n = Q.jobs.length; await B.rerenderStale(made.id); for (const j of Q.jobs.slice(n)) finish(j, 3);
    const afterRename = fs.readdirSync(nd).sort();
    return { afterRe, afterRename, gold: fs.readFileSync(path.join(nd, 'Gold.mp4'), 'utf8'), silver: fs.readFileSync(path.join(nd, 'Silver.mp4'), 'utf8'), bronze: fs.readFileSync(path.join(nd, 'Bronze.mp4'), 'utf8') };`);
  assert.deepEqual(r.afterRe, ['Bronze.mp4', 'Gold (2).mp4', 'Gold.mp4', 'Silver (2).mp4', 'Silver.mp4']);
  assert.equal(r.gold, 'graded by the user'); assert.equal(r.silver, 'edited in place, longer');
  assert.deepEqual(r.afterRename, ['Bronze.mp4', 'Copper.mp4', 'Gold (2).mp4', 'Gold.mp4', 'Silver (2).mp4', 'Silver.mp4']); assert.equal(r.bronze, 'mine');
});
test('a finished render keeps the name it was queued with, even when the row changed while it rendered', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv: 'Package\\nGold', namePattern: '{title}', formats: ['square'], checkUrls: false });
    await B.renderBatch(made.id);
    await B.setRows(made.id, [{ id: 'r1', values: { title: 'Silver' } }]);
    finish(Q.jobs[0]);
    const st = await B.batchStatus(made.id);
    return { named: fs.readdirSync(B.namedDir(made.id)), status: st.rows[0].status };`);
  assert.deepEqual(r.named, ['Gold.mp4']); assert.equal(r.status, 'stale');
});
test('a row film rendered on its own (review page, tl_render) is not made again under that render', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv: 'Package\\nGold\\nSilver', formats: ['square'], checkUrls: false });
    const f1 = made.rows[0].film, f2 = made.rows[1].film;
    Q.jobs.push({ id: 'own1', project: f1.id, state: 'running' }, { id: 'own2', project: f2.id, state: 'queued' });
    fs.writeFileSync(path.join(made.templateDir, 'film.js'), 'window.v = 5;');
    const re = await B.rerenderStale(made.id);   // both never rendered by the batch: made again quietly, unless busy
    const rn = await B.renderBatch(made.id);
    const js = [f1, f2].map(f => fs.readFileSync(path.join(f.path, 'film.js'), 'utf8'));
    return { reSkipped: re.skipped.map(s => s.row + ':' + s.why), rebuiltOnly: re.rebuiltOnly, rnSkipped: rn.skipped.map(s => s.row + ':' + s.why), jobs: rn.jobs, js };`);
  assert.deepEqual(r.rebuiltOnly, []); assert.equal(r.reSkipped.length, 2); assert.match(r.reSkipped[0], /being rendered/);
  assert.equal(r.jobs, 0); assert.match(r.rnSkipped[0], /^r1:already queued or rendering \(by the batch, or its film on its own\)/);
  assert.deepEqual(r.js, ['window.v = 1;', 'window.v = 1;'], 'the films under their own renders are untouched');
});
test('invalid rows are checked again on render and re-render: a fix of the template copy makes them valid', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv: 'Package\\nGold\\nA package name of 26 chars\\nAnother name of 25 letter', formats: ['square'], checkUrls: false });
    const before = made.rows.map(x => x.status);
    const tj = path.join(made.templateDir, 'template.json'), j = JSON.parse(fs.readFileSync(tj, 'utf8')); j.fields[0].maxChars = 40; fs.writeFileSync(tj, JSON.stringify(j));
    const re = await B.rerenderStale(made.id);
    const mid = (await B.batchStatus(made.id)).rows.map(x => x.status);
    const rn = await B.renderBatch(made.id);
    return { before, revalidated: re.revalidated, rebuiltOnly: re.rebuiltOnly, mid, queued: rn.queued };`);
  assert.deepEqual(r.before, ['ok', 'invalid', 'invalid']);
  assert.deepEqual(r.revalidated, ['r2', 'r3']); assert.ok(r.rebuiltOnly.includes('r2') && r.rebuiltOnly.includes('r3'));
  assert.deepEqual(r.mid, ['ok', 'ok', 'ok']); assert.deepEqual(r.queued, ['r1', 'r2', 'r3']);
});
test('set_rows refuses to grow a batch past MAX_ROWS', () => {
  const r = run(SETUP + `
    const made = await B.createBatch({ template: 'card', csv, formats: ['square'], checkUrls: false });
    let msg = null; try { await B.setRows(made.id, Array.from({ length: B.MAX_ROWS - 9 }, (_, i) => ({ values: { title: 'N' + i } }))); } catch (e) { msg = e.message; }
    const ok = await B.setRows(made.id, [{ values: { title: 'One more' } }]);
    return { msg, rows: JSON.parse(fs.readFileSync(path.join(made.dir, 'batch.json'), 'utf8')).rows.length, added: ok.added };`);
  assert.match(r.msg, /at most 500 rows: this one has 10, and 491 more/); assert.equal(r.rows, 11); assert.deepEqual(r.added, ['r11']);
});
test('the brand chosen at create is kept until a film takes it (all first films failed); null = no brand is kept too', () => {
  const r = run(SETUP + `
    const BR = await import(${JSON.stringify(BRANDS_MOD)});
    const made = await B.createBatch({ template: 'card', csv: 'Package\\nGold', formats: ['square'], brand: 'nokit', checkUrls: false });
    const b0 = JSON.parse(fs.readFileSync(path.join(made.dir, 'batch.json'), 'utf8'));
    BR.createBrand('nokit');
    const rn = await B.renderBatch(made.id);
    const st = await B.batchStatus(made.id);
    const meta = JSON.parse(fs.readFileSync(path.join(st.rows[0].film.path, '.takeloop', 'project.json'), 'utf8'));
    const none = await B.createBatch({ template: 'card', csv: 'Package\\nX', formats: ['square'], brand: null, checkUrls: false });
    const b1 = JSON.parse(fs.readFileSync(path.join(none.dir, 'batch.json'), 'utf8'));
    return { first: made.rows[0].status, err: made.rows[0].error, wanted: b0.brandWanted, made: rn.made, brand: meta.brand, batchBrand: st.brand, noneHas: 'brandWanted' in b1, noneVal: b1.brandWanted };`);
  assert.equal(r.first, 'pending'); assert.match(r.err, /No brand "nokit"/); assert.equal(r.wanted, 'nokit');
  assert.deepEqual(r.made, ['r1']); assert.equal(r.brand, 'nokit'); assert.equal(r.batchBrand, 'nokit');
  assert.equal(r.noneHas, true); assert.equal(r.noneVal, null);
});
