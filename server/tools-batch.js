// tl_batch: batches of videos from a template and a CSV / published Google Sheet (server/batch.js). Registered from
// tools.js, which hands over its hub helpers (call, z) so this file needs no import of tools.js.
export function batchTools({ call, z, sessionFilms = async () => ({}) }) {
  return {
    tl_batch: {
      description: 'Batch videos: one template + the rows of a CSV = one real film per row (live preview, notes, versions like any film), rendered one at a time through the render queue. action "list": the batches. action "create": a batch from template `template` and ONE of `csv` (the CSV text), `csvPath` (a .csv file on this computer) or `csvUrl` (a Google Sheet published as CSV, or an https link ending in .csv), with optional `name`, `mapping` ({fieldId: "Column header"}; default: columns named like the field id or label), `namePattern` (output file names, e.g. "{package}_{date}_{format}"; default "{template}_{row}"), `formats` (format ids of the template; default its first) and `brand`. It checks every row (required, max characters, number/date/colour, files and links) and makes the films of the valid rows; it does NOT render. action "status": every row with its status (no film yet, ready, invalid, stale, queued, rendering, done vN, failed). action "preview": opens the batch page in TakeLoop for the user. action "render": queues `rows` ("all" or row ids like ["r1","r3"]) as one group, one render at a time; only when the user asks for renders. action "rerender_stale": after you changed the batch\'s template copy (the folder status shows) or rows changed, makes the affected row films again from the template (their notes and versions stay) and re-queues only them. action "set_rows": change row values (`rows`: [{id, values:{field: value}}]; no id adds a row). action "cancel": stops the batch\'s queued and running renders.',
      schema: {
        action: z.enum(['list', 'create', 'status', 'preview', 'render', 'rerender_stale', 'set_rows', 'cancel']),
        batch: z.string().optional().describe('status/preview/render/rerender_stale/set_rows/cancel: the batch id (its folder name, from list or create)'),
        template: z.string().optional().describe('create: the template id (tl_template({action:"list"}))'),
        csv: z.string().optional().describe('create: the CSV text, first line = column names; comma, semicolon or tab'),
        csvPath: z.string().optional().describe('create: full path of a .csv file on this computer (relative image/video/audio names in it are looked up next to it)'),
        csvUrl: z.string().optional().describe('create: a Google Sheet published as CSV (File > Share > Publish to web > CSV) or an https link ending in .csv'),
        folder: z.string().optional().describe('create: your session\'s working folder (absolute); the batch goes in its project\'s videos/ folder (tl_workspace). Default: the folder this agent runs in.'),
        name: z.string().optional().describe('create: the batch name (also its folder name)'),
        mapping: z.record(z.string(), z.string().nullable()).optional().describe('create: { fieldId: "Column header" } where the automatic match is wrong; null = leave the field at its default'),
        namePattern: z.string().optional().describe('create: output names from {field id or label}, {CSV column}, {template}, {batch}, {row}, {format}, {date}'),
        formats: z.array(z.string()).optional().describe('create: the template\'s format ids to render, e.g. ["reel","square"]'),
        brand: z.string().nullable().optional().describe('create: a brand kit name; null = none (default: demo when the template has a brand slot)'),
        rows: z.union([z.literal('all'), z.array(z.string()), z.array(z.object({ id: z.string().optional(), values: z.record(z.string(), z.union([z.string(), z.number()])) }))]).optional().describe('render: "all" or row ids; set_rows: [{id?, values}]'),
        all: z.boolean().optional().describe('rerender_stale: true = also queue stale rows that were never rendered (default: only rows rendered before; the others are made again without a render)'),
      },
      // the Stop guard (tools-stop.js): a film-scoped stop on any row film of the batch stops tl_batch too
      stopWho: a => ({ batch: typeof a.batch === 'string' ? a.batch.trim().toLowerCase() : null }),
      run: async a => {
        if (a.action === 'list') {
          const l = await call('GET', '/api/batches');
          if (!l.batches.length) return `No batches yet (they go in ${l.dir}). Start one with tl_batch({action:"create", template, csv|csvPath|csvUrl}).`;
          return [`Batches (in ${l.dir}; named outputs in ${l.outputs}):`, ...l.batches.map(b => `- ${b.id}: "${b.name}" · template ${b.template} · ${b.rows} rows${b.invalid ? ` (${b.invalid} invalid)` : ''} · formats ${b.formats.join(', ') || 'the template\'s own size'}`)].join('\n');
        }
        if (a.action === 'create') {
          if (!a.template) throw new Error('Give template: the template the rows fill in (tl_template({action:"list"}) shows them).');
          const s = await sessionFilms(a.folder);
          const r = await call('POST', '/api/batches', { template: a.template, csv: a.csv, csvPath: a.csvPath, csvUrl: a.csvUrl, name: a.name, mapping: a.mapping, namePattern: a.namePattern, formats: a.formats, brand: a.brand, ...(s.dir ? { into: s.dir } : {}) }, 300e3);
          return statusText(r, { created: true });
        }
        if (!a.batch) throw new Error('Give batch: the batch id (tl_batch({action:"list"}) shows them).');
        const id = encodeURIComponent(a.batch);
        if (a.action === 'status') return statusText(await call('GET', `/api/batch/${id}`));
        if (a.action === 'preview') {
          const st = await call('GET', `/api/batch/${id}`);
          const how = (await call('POST', '/api/show', { hash: `#/batches/${encodeURIComponent(st.id)}` }).catch(() => ({}))).how || 'none';
          return `${how === 'window' ? 'The open TakeLoop window shows' : how === 'opened' ? 'A TakeLoop window opened on' : 'Open TakeLoop to see'} the batch page of "${st.name}": every row with its status, its film's live preview and the render buttons. Tell the user to look at the rows (each film plays live without a render) and leave notes; call tl_wait on a row film for them.`;
        }
        if (a.action === 'render') {
          const rows = a.rows == null ? 'all' : a.rows;
          if (Array.isArray(rows) && rows.some(x => typeof x !== 'string')) throw new Error('render: rows is "all" or a list of row ids like ["r1","r2"].');
          return renderText(await call('POST', `/api/batch/${id}/render`, { rows }, 300e3), 'Queued');
        }
        if (a.action === 'rerender_stale') {
          const r = await call('POST', `/api/batch/${id}/rerender`, { all: a.all === true }, 300e3);
          if (!r.stale?.length) return [r.note || 'No row is stale.', r.revalidated?.length ? `Valid now (checked again with the template copy as it is): ${r.revalidated.join(', ')}; render them with action "render" when the user asks.` : ''].filter(Boolean).join('\n');
          return [`Stale rows: ${r.stale.join(', ')}.`, renderText(r, 'Re-queued'), r.rebuiltOnly?.length ? `Made again without a render (never rendered before): ${r.rebuiltOnly.join(', ')}; render them with action "render" when the user asks.` : ''].filter(Boolean).join('\n');
        }
        if (a.action === 'set_rows') {
          if (!Array.isArray(a.rows) || !a.rows.length || a.rows.some(x => typeof x !== 'object')) throw new Error('set_rows: rows is a list of { id?, values: { field: value } }.');
          const r = await call('PUT', `/api/batch/${id}/rows`, { rows: a.rows });
          return [`Changed: ${r.changed.join(', ') || 'none'} · added: ${r.added.join(', ') || 'none'}. Changed rows are stale until rendered or re-rendered (action "rerender_stale").`, statusText(r)].join('\n');
        }
        if (a.action === 'cancel') { const r = await call('POST', `/api/batch/${id}/cancel`); return r.cancelled ? `Cancelled ${r.cancelled} render${r.cancelled === 1 ? '' : 's'} of the batch.` : 'Nothing of this batch was queued or rendering.'; }
        throw new Error('Unknown action');
      },
    },
  };
}

// ---------- text for tl_batch
// the same words as the batch page (ui/batch-view.js): API value ok = "ready", pending = "no film yet"
const STATUS = { ok: 'ready (film made, not rendered from its current state)', invalid: 'INVALID (never rendered)', stale: 'STALE (template or values changed)', queued: 'queued', rendering: 'rendering', done: 'done', failed: 'FAILED', cancelled: 'cancelled', pending: 'no film yet (made when rendered)' };
export function rowLine(r) {
  const st = r.status === 'done' ? `done v${r.version}` : r.status === 'stale' ? `stale (${(r.stale || []).join(' + ')} changed${r.version ? `, last render v${r.version}` : ''})` : r.status === 'rendering' && r.progress != null ? `rendering ${Math.round(r.progress * 100)}%` : STATUS[r.status] || r.status;
  const vals = Object.entries(r.values || {}).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
  return `- ${r.id} [${st}] ${vals}${r.problems?.length ? `\n    problems: ${r.problems.join('; ')}` : ''}${r.error ? `\n    error: ${r.error}` : ''}${r.film ? `\n    film: ${r.film.path}` : ''}${(r.renders || []).filter(x => x.named).map(x => `\n    output ${x.format}: ${x.named}`).join('')}`;
}
export function statusText(s, { created = false } = {}) {
  const c = s.counts || {};
  const head = created ? `Batch "${s.name}" (${s.id}) made from template "${s.template}": ${s.rows.length} rows, ${s.rows.filter(r => r.film).length} films made, ${s.rows.filter(r => r.problems?.length).length} invalid (flagged, never rendered).` : `Batch "${s.name}" (${s.id}), template "${s.template}": ${Object.entries(c).map(([k, n]) => `${n} ${k}`).join(', ')}.`;
  const rep = created && s.report ? [s.report.unused?.length ? `Columns not used: ${s.report.unused.join(', ')}.` : '', `Mapping: ${Object.entries(s.mapping || {}).map(([f, col]) => `${f} ← ${col ?? '(default)'}`).join(', ')}.`, ...(s.report.warnings || []).map(w => 'CSV: ' + w), ...(s.report.mappingProblems || []).filter(p => !p.startsWith('mapping:'))] : [];
  return [head, ...rep.filter(Boolean),
    `Folder: ${s.dir} · formats: ${s.formats.length ? s.formats.map(f => `${f.id} ${f.w}x${f.h}`).join(', ') : 'the template\'s own size'} · names: ${s.namePattern}.mp4 in ${s.outputs}`,
    `The batch's own template copy (fix it ONCE here for every row, then tl_batch({action:"rerender_stale", batch:"${s.id}"})): ${s.templateDir}${s.templateProblems?.length ? ` — PROBLEMS: ${s.templateProblems.join('; ')}` : ''}`,
    ...s.rows.map(rowLine),
    created ? 'Nothing was rendered. Show it with tl_batch({action:"preview"}); render only when the user asks (action "render").' : '',
  ].filter(Boolean).join('\n');
}
function renderText(r, verb) {
  return [`${verb} ${r.queued.length} row${r.queued.length === 1 ? '' : 's'} (${r.jobs} render${r.jobs === 1 ? '' : 's'}) as one group: the queue renders them one at a time${r.queued.length ? ` (${r.queued.join(', ')})` : ''}.`,
    r.revalidated?.length ? `Valid now (checked again with the template copy as it is): ${r.revalidated.join(', ')}.` : '',
    r.made?.length ? `Films made first: ${r.made.join(', ')}.` : '', r.rebuilt?.length ? `Made again from the current template first: ${r.rebuilt.join(', ')}.` : '',
    ...(r.skipped || []).map(s => `Skipped ${s.row}${s.format ? ` (${s.format})` : ''}: ${s.why}`),
    r.jobs ? `Follow it with tl_batch({action:"status", batch:"${r.batch}"}) or on TakeLoop's Renders page; stop all of it with action "cancel".` : ''].filter(Boolean).join('\n');
}
