// Pure helpers of the Batches page (ui/batch.js) and the Renders page's batch groups: no DOM, no imports, so node:test
// runs them (ui/batch-view.test.js).

// a row's status as the page shows it: { text, cls (a .pill class of style.css), title }
const INFO = {
  ok: ['ready', 'in-progress', 'Film made; not rendered from its current state yet'],
  pending: ['no film yet', 'done', 'The row is valid; its film is made when it is rendered'],
  invalid: ['invalid', 'revision', 'Flagged: fix the row (CSV or values); it is never rendered'],
  stale: ['stale', 'review', 'The template or the row\'s values changed since its film was made: re-render affected rows'],
  queued: ['queued', 'claude', 'Waiting in the render queue'],
  rendering: ['rendering', 'claude', 'Rendering now'],
  done: ['done', 'approved', 'Rendered from what the row is now'],
  failed: ['failed', 'revision', 'The last render failed'],
  cancelled: ['cancelled', 'done', 'The last render was cancelled'],
};
export function statusView(row) {
  const [text, cls, title] = INFO[row?.status] || [row?.status || '?', 'done', ''];
  if (row?.status === 'done') return { text: `done v${row.version}`, cls, title };
  if (row?.status === 'rendering') return { text: row.progress != null ? `rendering ${Math.round(row.progress * 100)}%` : text, cls, title };
  if (row?.status === 'queued' && Number.isFinite(row.position)) return { text: `queued (${row.position})`, cls, title };
  if (row?.status === 'stale') return { text, cls, title: `${title} (${(row.stale || []).join(' and ')} changed${row.version ? `; last render v${row.version}` : ''})${row.error ? ' — ' + row.error : ''}` };
  if (row?.status === 'failed' && row.error) return { text, cls, title: row.error };
  if (row?.status === 'pending' && row.error) return { text: row.missing ? 'film missing' : text, cls: 'revision', title: row.error };
  return { text, cls, title };
}
// the counts line: "10 rows · 3 done · 2 stale · 1 invalid"
const ORDER = ['rendering', 'queued', 'done', 'stale', 'ok', 'pending', 'failed', 'cancelled', 'invalid'];
export function countsLine(counts = {}, total = null) {
  const n = total ?? Object.values(counts).reduce((s, x) => s + x, 0);
  return [`${n} row${n === 1 ? '' : 's'}`, ...ORDER.filter(k => counts[k]).map(k => `${counts[k]} ${INFO[k]?.[0] || k}`)].join(' · ');
}
// rows a "render selected" may take: valid, not already in the queue
export const renderable = row => !!row && row.status !== 'invalid' && row.status !== 'queued' && row.status !== 'rendering';
export const staleCount = rows => (rows || []).filter(r => r.status === 'stale').length;
export const busyCount = rows => (rows || []).filter(r => r.status === 'queued' || r.status === 'rendering').length;
// the field values of a row as one short line
export function valuesLine(values = {}, fields = null, max = 90) {
  const keys = fields ? fields.map(f => f.id).filter(k => k in values) : Object.keys(values);
  const s = keys.map(k => String(values[k])).filter(Boolean).join(' · ');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
// the Renders page: the active rows of each job group, in queue order → [{ group, label, rows: [...] }] plus the rows
// of no group (in their own order)
export function groupActive(rows = []) {
  const groups = new Map(), loose = [];
  for (const r of rows) {
    const g = r.job?.group;
    if (!g) { loose.push(r); continue; }
    if (!groups.has(g)) groups.set(g, { group: g, label: r.job.groupLabel || g, rows: [] });
    groups.get(g).rows.push(r);
  }
  return { groups: [...groups.values()], loose };
}
// a batch id from a job group ("batch:<id>"), else null
export const batchOfGroup = g => typeof g === 'string' && g.startsWith('batch:') ? g.slice(6) : null;

// a chosen CSV file's bytes → { text, encoding }, the way the hub reads a CSV file (server/batch.js decodeCsv): a UTF-8
// BOM, UTF-16 with a BOM (Excel "Unicode Text") or without one (a zero in every other byte), UTF-8, else Windows-1252
// (Excel's "CSV (Comma delimited)" in Western locales)
export function decodeCsvBytes(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  const dec = (enc, from = 0) => ({ text: new TextDecoder(enc, { ignoreBOM: true }).decode(b.subarray(from)), encoding: enc });
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return dec('utf-8', 3);
  if (b[0] === 0xff && b[1] === 0xfe) return dec('utf-16le', 2);
  if (b[0] === 0xfe && b[1] === 0xff) return dec('utf-16be', 2);
  const n = Math.min(b.length, 4096) & ~1; let even = 0, odd = 0;
  for (let i = 0; i < n; i++) if (b[i] === 0) { if (i % 2) odd++; else even++; }
  if (n >= 4 && odd >= n / 4 && !even) return dec('utf-16le');
  if (n >= 4 && even >= n / 4 && !odd) return dec('utf-16be');
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(b), encoding: 'utf-8' }; } catch { }
  return dec('windows-1252');
}

// the frame a batch row shows: a live frame of its film exists for HyperFrames films (shot on request); a canvas film
// has one only once it was rendered (the video's cover). null: none to ask for (the page shows a placeholder).
export function rowThumbUrl(row, st = {}) {
  if (!row?.film) return null;
  if (st.templateKind !== 'hyperframes' && !(row.renders || []).length) return null;
  return `/api/thumb/${encodeURIComponent(row.film.id)}?source=live&v=${encodeURIComponent(st.templateHash || '')}`;
}
