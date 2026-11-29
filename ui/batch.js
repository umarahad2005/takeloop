// The Batches page (server/batch.js): #/batches lists them, #/batches/new/<template> makes one (template → CSV text, a
// .csv file or a published Google Sheet link → column mapping → a preview grid with each row's first frame and its
// problems → name pattern and formats → Create), #/batches/<id> shows one: its rows with their status, each row's film,
// render all / selected / re-render stale rows, cancel the group, the named outputs. Live through the hub's events.
import { h, api, toast, onHubEvent, confirmBox } from './app.js';
import { icon, ic } from './icons.js';
import { statusView, countsLine, renderable, staleCount, busyCount, valuesLine, batchOfGroup, decodeCsvBytes, rowThumbUrl } from './batch-view.js';

const CSS = `
.bt-steps { display: flex; flex-direction: column; gap: 16px; }
.bt-step h2 { font-size: 15px; margin: 0 0 10px; display: flex; gap: 8px; align-items: center; }
.bt-step h2 .n { display: inline-flex; width: 22px; height: 22px; border-radius: 11px; background: var(--accent-a); color: var(--accent); font-size: 12px; align-items: center; justify-content: center; }
.bt-tabs { display: flex; gap: 6px; margin-bottom: 10px; }
.bt-tabs button.on { border-color: var(--accent); color: var(--accent); }
.bt-src textarea { width: 100%; box-sizing: border-box; min-height: 140px; font-family: var(--mono); font-size: 12.5px; }
.bt-src input[type=text] { width: 100%; box-sizing: border-box; }
.bt-map { border-collapse: collapse; }
.bt-map td { padding: 4px 10px 4px 0; font-size: 13px; }
.bt-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px; }
.bt-cell { background: var(--s1); border: 1px solid var(--line); border-radius: var(--r2); overflow: hidden; display: flex; flex-direction: column; }
.bt-cell.bad { border-color: var(--chg); }
.bt-cell .bt-pic { height: 130px; background: #0b0c10; display: flex; align-items: center; justify-content: center; }
.bt-cell .bt-pic img { max-width: 100%; max-height: 100%; }
.bt-cell .bt-txt { padding: 8px 10px; font-size: 12px; display: flex; flex-direction: column; gap: 3px; }
.bt-cell .bt-prob { color: var(--chg); }
.bt-f { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; color: var(--t2); }
.bt-f input, .bt-f select { color: var(--t1); }
.bt-names { font-family: var(--mono); font-size: 12px; color: var(--t2); }
.bt-row { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; }
.bt-table { width: 100%; border-collapse: collapse; }
.bt-table th { text-align: left; font-size: 12px; color: var(--t3); font-weight: 600; padding: 6px 8px; border-bottom: 1px solid var(--line); }
.bt-table td { padding: 6px 8px; border-bottom: 1px solid var(--line); font-size: 13px; vertical-align: middle; }
.bt-table tr.bad td { background: var(--chg-a); }
.bt-thumb { width: 72px; height: 54px; object-fit: contain; background: #0b0c10; border-radius: 6px; display: block; }
.bt-out { font-family: var(--mono); font-size: 11.5px; color: var(--t2); overflow-wrap: anywhere; }
.bt-list li { display: flex; gap: 10px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.bt-list ul { list-style: none; margin: 0; padding: 0; }
`;
function addCss() { if (!document.getElementById('batch-css')) document.head.append(h('style', { id: 'batch-css' }, CSS)); }
const pill = row => { const s = statusView(row); return h('span', { class: 'pill ' + s.cls, title: s.title }, s.text); };

export async function batchesPage(page, a = null, b = null) {
  addCss();
  if (a === 'new') return newBatch(page, b);
  if (a) return batchView(page, a);
  return batchList(page);
}

// ---------- #/batches
async function batchList(page) {
  page.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Batches'), h('p', { class: 'sub' }, 'One template + the rows of a CSV or a Google Sheet = one film per row, rendered one at a time.')),
    h('span', { class: 'spacer' }), h('a', { class: 'btn', href: '#/templates' }, ic('layout', 'Templates'))));
  const box = h('div', { class: 'bt-list' }); page.append(box);
  let l; try { l = await api('/api/batches'); } catch (e) { box.append(h('div', { class: 'empty' }, e.message)); return; }
  box.append(l.batches.length ? h('ul', {}, l.batches.map(x => h('li', {}, h('a', { href: '#/batches/' + encodeURIComponent(x.id) }, h('b', {}, x.name)),
    h('span', { class: 'dim' }, `${x.template} · ${x.rows} rows${x.invalid ? ` (${x.invalid} invalid)` : ''}${x.formats.length ? ' · ' + x.formats.join(', ') : ''}`), h('span', { class: 'spacer' }),
    h('a', { class: 'btn', href: '#/batches/' + encodeURIComponent(x.id) }, ic('chevr', 'Open')))))
    : h('div', { class: 'empty' }, 'No batches yet. On the Templates page, pick a template and press "Batch from CSV".'));
}

// ---------- #/batches/new/<template>
async function newBatch(page, tplArg) {
  let templates = [], brands = [];
  try { [templates, brands] = await Promise.all([api('/api/templates').then(r => r.templates.filter(t => t.ok)), api('/api/brands').then(r => r.brands).catch(() => [])]); }
  catch (e) { page.append(h('div', { class: 'empty' }, 'Could not read the templates: ' + e.message)); return; }
  let t = templates.find(x => x.id === tplArg) || null, mode = 'paste', preview = null, chosen = {}, alive = true, gen = 0;
  page.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'New batch'), h('p', { class: 'sub' }, 'Fill one template from the rows of a CSV: every valid row becomes its own film. Nothing renders until you ask.')),
    h('span', { class: 'spacer' }), h('a', { class: 'btn', href: '#/batches' }, ic('back', 'Batches'))));
  const steps = h('div', { class: 'bt-steps' }); page.append(steps);
  const step = (n, title, ...kids) => h('div', { class: 'panel bt-step' }, h('h2', {}, h('span', { class: 'n' }, String(n)), title), ...kids);

  // 1 template
  const tplSel = h('select', { onchange: () => { t = templates.find(x => x.id === tplSel.value) || null; history.replaceState(null, '', '#/batches/new/' + encodeURIComponent(tplSel.value)); preview = null; chosen = {}; drawFormats(); drawFields(); drawResult(); } },
    h('option', { value: '' }, 'Pick a template…'), templates.map(x => h('option', { value: x.id, selected: t && x.id === t.id }, `${x.name} (${x.id})`)));
  const fieldsNote = h('div', { class: 'dim', style: { fontSize: '12.5px', marginTop: '6px' } });
  const drawFields = () => fieldsNote.replaceChildren(t ? `Columns it reads: ${t.fields.map(f => `${f.label || f.id}${f.required ? ' (required)' : ''}${f.maxChars ? ` ≤ ${f.maxChars}` : ''}`).join(' · ')}` : '');
  // 2 source
  const csvText = h('textarea', { placeholder: 'Paste the CSV here: the first line names the columns (comma, semicolon or tab).' });
  const fileIn = h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv' });
  const fileNote = h('div', { class: 'dim', style: { fontSize: '12.5px', marginTop: '6px' } }, 'The file is read here in the window and sent as text (picture and video names in it must be full paths or links).');
  const urlIn = h('input', { type: 'text', placeholder: 'https://docs.google.com/spreadsheets/d/e/…/pub?output=csv' });
  const urlNote = h('div', { class: 'dim', style: { fontSize: '12.5px', marginTop: '6px' } }, 'In Google Sheets: File → Share → Publish to web, pick the sheet and "Comma-separated values (.csv)". Any https link ending in .csv works too.');
  let fileText = null;
  fileIn.onchange = async () => { const f = fileIn.files?.[0]; if (!f) return; if (f.size > 2 * 1024 * 1024) { toast('The CSV is larger than 2 MB', true); return; } const d = decodeCsvBytes(await f.arrayBuffer()); fileText = d.text; if (d.encoding === 'windows-1252') toast('The file is not UTF-8: read as Windows-1252. Check accented letters in the rows.'); chosen = {}; read(); };
  const srcBody = h('div', { class: 'bt-src' });
  const tabs = h('div', { class: 'bt-tabs' });
  const drawSrc = () => {
    tabs.replaceChildren(...[['paste', 'Paste CSV'], ['file', 'Choose a file'], ['url', 'Google Sheet / link']].map(([k, l]) => h('button', { class: mode === k ? 'on' : '', onclick: () => { mode = k; drawSrc(); } }, l)));
    srcBody.replaceChildren(...(mode === 'paste' ? [csvText] : mode === 'file' ? [fileIn, fileNote] : [urlIn, urlNote]));
  };
  drawSrc();
  const readBtn = h('button', { class: 'primary', onclick: () => { chosen = {}; read(); } }, ic('scan', 'Read the rows'));
  // 3-5 result
  const result = h('div', { class: 'bt-steps' }), mapBox = h('div', { class: 'bt-steps' }), step5Dyn = h('div');
  let step5 = null;
  const nameIn = h('input', { type: 'text', placeholder: 'Batch name (also its folder name)' });
  const patIn = h('input', { type: 'text', value: '{template}_{row}', style: { minWidth: '280px' }, oninput: () => { clearTimeout(patIn._t); patIn._t = setTimeout(() => read(true), 450); } });
  const fmtBox = h('div', { class: 'bt-row' });
  let fmtChecks = [];
  const drawFormats = () => {
    fmtChecks = (t?.formats || []).map((f, i) => ({ f, box: h('input', { type: 'checkbox', checked: i === 0, onchange: () => read(true) }) }));
    fmtBox.replaceChildren(...(fmtChecks.length ? fmtChecks.map(x => h('label', { class: 'row', style: { gap: '5px', alignItems: 'center' } }, x.box, `${x.f.label || x.f.id} ${x.f.w}×${x.f.h}`)) : [h('span', { class: 'dim' }, 'The template\'s own size')]));
  };
  drawFormats(); drawFields();
  const brandSel = h('select', {}, h('option', { value: '' }, 'No brand'), brands.map(b => h('option', { value: b.name, selected: b.name === 'demo' }, `${b.brand?.name || b.name} (${b.name})`)));
  const brandBox = h('label', { class: 'bt-f' }, 'Brand', brandSel);

  steps.append(step(1, 'Template', tplSel, fieldsNote), step(2, 'Rows', tabs, srcBody, h('div', { class: 'bt-row', style: { marginTop: '10px' } }, readBtn)), result);

  function body(extra = {}) {
    const src = mode === 'url' ? { csvUrl: urlIn.value.trim() } : { csv: mode === 'file' ? fileText || '' : csvText.value };
    const formats = fmtChecks.filter(x => x.box.checked).map(x => x.f.id);
    return { template: t?.id, ...src, mapping: chosen, namePattern: patIn.value.trim() || undefined, formats: fmtChecks.length ? formats : undefined, name: nameIn.value.trim() || undefined, ...extra };
  }
  async function read(quiet = false) {
    if (!t) return quiet ? null : toast('Pick a template first', true);
    const b = body();
    if (!b.csv && !b.csvUrl) return quiet ? null : toast(mode === 'url' ? 'Paste the sheet\'s link' : 'Give the CSV first', true);
    if (fmtChecks.length && !b.formats.length) return toast('Tick at least one format', true);
    const my = ++gen; readBtn.disabled = true;
    try {
      const p = await api('/api/batch/preview-csv', { method: 'POST', body: b });
      if (!alive || my !== gen) return;
      preview = p; chosen = { ...p.mapping };   // from now on every field's column is sent as chosen (the automatic match first)
      drawResult();
    } catch (e) { if (my === gen) toast(e.message, true); }
    finally { if (my === gen) readBtn.disabled = false; }
  }
  function drawResult() {
    if (!preview || !t) { result.replaceChildren(); step5 = null; return; }
    const p = preview;
    const mapRows = t.fields.map(f => {
      const sel = h('select', { onchange: () => { chosen[f.id] = sel.value || null; read(true); } }, h('option', { value: '' }, '(template default)'), p.columns.map(c => h('option', { value: c, selected: (chosen[f.id] ?? p.mapping[f.id]) === c }, c)));
      return h('tr', {}, h('td', {}, h('b', {}, f.label || f.id), f.required ? h('span', { class: 'red' }, ' *') : null), h('td', { class: 'dim' }, f.type + (f.maxChars ? ` ≤ ${f.maxChars}` : '')), h('td', {}, sel));
    });
    const fmt = p.formats[0]?.id || '';
    const shots = t.kind === 'hyperframes';
    const cells = p.rows.map((r, i) => {
      const pic = h('div', { class: 'bt-pic' });
      if (shots && i < 12 && !r.problems.length) { const img = h('img', { alt: `row ${r.n}`, loading: 'lazy', onerror: () => { img.replaceWith(h('span', { class: 'dim' }, 'no frame')); } }); img.src = `/api/templates/${encodeURIComponent(t.id)}/thumb?${new URLSearchParams({ ...(fmt ? { f: fmt } : {}), v: r.v || '' })}`; pic.append(img); }
      else pic.append(h('span', { class: 'dim', style: { fontSize: '12px' } }, r.problems.length ? 'invalid' : shots ? 'frame after creating' : 'canvas template'));
      return h('div', { class: 'bt-cell' + (r.problems.length ? ' bad' : '') }, pic, h('div', { class: 'bt-txt' },
        h('b', {}, `Row ${r.n}`), h('span', {}, valuesLine(r.values, t.fields, 70) || '(defaults)'),
        h('span', { class: 'bt-names' }, Object.values(r.names || {}).map(n => n + '.mp4').join(', ')),
        ...r.problems.map(x => h('span', { class: 'bt-prob' }, icon('warn'), ' ', x))));
    });
    const go = h('button', { class: 'primary', disabled: !p.counts.valid || p.problems.length > 0, onclick: create }, ic('check', `Create ${p.counts.valid} film${p.counts.valid === 1 ? '' : 's'}`));
    async function create() {
      go.disabled = true;
      try {
        const r = await api('/api/batches', { method: 'POST', body: body({ brand: t.brandSlot ? (brandSel.value || null) : null }) });
        toast(`Batch made: ${r.rows.filter(x => x.film).length} films`); location.hash = '#/batches/' + encodeURIComponent(r.id);
      } catch (e) { toast(e.message, true); go.disabled = false; }
    }
    // step 5 stays the same elements while the pattern is typed (a redraw would take the focus out of the box)
    if (!step5) step5 = h('div', { class: 'panel bt-step' }, h('h2', {}, h('span', { class: 'n' }, '5'), 'Names and formats'),
      h('div', { class: 'bt-row' }, h('label', { class: 'bt-f' }, 'Batch name', nameIn), h('label', { class: 'bt-f' }, 'Output names: {field or column}, {template}, {row}, {format}, {date}', patIn), brandBox),
      h('div', { style: { marginTop: '10px' } }, fmtBox), step5Dyn);
    brandBox.hidden = !t.brandSlot;
    step5Dyn.replaceChildren(...p.problems.map(x => h('div', { class: 'red', style: { fontSize: '12.5px', marginTop: '6px' } }, x)),
      h('div', { class: 'bt-row', style: { marginTop: '12px' } }, go, h('span', { class: 'dim' }, 'Makes the films (live preview, notes) in your films folder. Renders start only when you press Render on the batch page.')));
    mapBox.replaceChildren(
      h('div', { class: 'panel bt-step' }, h('h2', {}, h('span', { class: 'n' }, '3'), 'Columns → fields'), h('table', { class: 'bt-map' }, mapRows),
        p.unused.length ? h('div', { class: 'dim', style: { fontSize: '12.5px', marginTop: '6px' } }, 'Not used: ' + p.unused.join(', ')) : null,
        ...p.mappingProblems.map(x => h('div', { class: 'red', style: { fontSize: '12.5px' } }, x)), ...p.warnings.map(x => h('div', { class: 'accent', style: { fontSize: '12.5px' } }, 'CSV: ' + x))),
      h('div', { class: 'panel bt-step' }, h('h2', {}, h('span', { class: 'n' }, '4'), `Preview · ${p.counts.rows} rows, ${p.counts.valid} valid`, p.counts.invalid ? h('span', { class: 'pill revision' }, `${p.counts.invalid} invalid (skipped)`) : null), h('div', { class: 'bt-grid' }, cells)));
    if (!result.contains(mapBox)) result.replaceChildren(mapBox, step5);
  }
  return () => { alive = false; };
}

// ---------- #/batches/<id>
async function batchView(page, id) {
  let st = null, alive = true, timer = null, working = false;   // working: a render / re-render / cancel request is on its way
  const sel = new Set();
  const head = h('div', { class: 'page-head' }), info = h('div', {}), table = h('div', { class: 'panel', style: { padding: '4px 6px' } });
  page.append(head, info, table);
  async function load() {
    try { st = await api('/api/batch/' + encodeURIComponent(id)); } catch (e) { head.replaceChildren(h('div', { class: 'empty' }, e.message)); return; }
    if (alive) draw();
  }
  const soon = () => { clearTimeout(timer); timer = setTimeout(load, 400); };
  const act = async (url, body, okText) => {
    if (working) return;
    working = true; if (st) draw();   // a second click while the first is on its way would queue the rows twice
    try { const r = await api(url, { method: 'POST', body: body || {} }); toast(okText(r)); } catch (e) { toast(e.message, true); }
    finally { working = false; }
    load();
  };
  function draw() {
    const stale = staleCount(st.rows), busy = busyCount(st.rows);
    for (const x of [...sel]) if (!st.rows.some(r => r.id === x && renderable(r))) sel.delete(x);
    head.replaceChildren(h('div', {}, h('h1', {}, st.name), h('p', { class: 'sub' }, `Template ${st.template} · ${countsLine(st.counts, st.rows.length)} · ${st.formats.length ? st.formats.map(f => `${f.label || f.id} ${f.w}×${f.h}`).join(', ') : 'the template\'s own size'}`)),
      h('span', { class: 'spacer' }),
      h('button', { class: 'primary', disabled: working, title: 'Queue every valid row; the queue renders one at a time', onclick: () => act(`/api/batch/${encodeURIComponent(st.id)}/render`, { rows: 'all' }, r => `Queued ${r.queued.length} rows (${r.jobs} renders)`) }, ic('play', 'Render all')),
      h('button', { disabled: working || !sel.size, onclick: () => act(`/api/batch/${encodeURIComponent(st.id)}/render`, { rows: [...sel] }, r => `Queued ${r.queued.length} rows`) }, ic('play', `Render selected${sel.size ? ` (${sel.size})` : ''}`)),
      h('button', { disabled: working || !stale, title: 'Make the stale row films again from the template and re-render only them', onclick: () => act(`/api/batch/${encodeURIComponent(st.id)}/rerender`, {}, r => r.stale?.length ? `Re-queued ${r.queued.length} of ${r.stale.length} stale rows` : 'No row is stale') }, ic('refresh', `Re-render stale${stale ? ` (${stale})` : ''}`)),
      h('button', { class: 'danger', disabled: working || !busy, onclick: async () => { if (await confirmBox('Stop the batch?', h('p', {}, 'Every queued and running render of this batch stops.'), 'Stop')) act(`/api/batch/${encodeURIComponent(st.id)}/cancel`, {}, r => `Cancelled ${r.cancelled} renders`); } }, ic('stop', 'Cancel batch')));
    info.replaceChildren(h('div', { class: 'panel', style: { fontSize: '12.5px' } },
      h('div', {}, 'Template copy of this batch (fix it once for every row): ', h('span', { class: 'mono' }, st.templateDir), st.templateProblems?.length ? h('span', { class: 'red' }, ' — ' + st.templateProblems.join('; ')) : null),
      h('div', {}, 'Named outputs: ', h('span', { class: 'mono' }, st.outputs), ' ', h('button', { class: 'ghost sm', onclick: () => api(`/api/batch/${encodeURIComponent(st.id)}/open`, { method: 'POST', body: { what: 'outputs' } }).catch(e => toast(e.message, true)) }, ic('reveal', 'Show'))),
      h('div', {}, 'Names: ', h('span', { class: 'mono' }, st.namePattern + '.mp4'), ' · ', h('a', { href: '#/renders' }, 'Renders page'))));
    const all = h('input', { type: 'checkbox', title: 'Select every row that can render', checked: sel.size > 0 && st.rows.filter(renderable).every(r => sel.has(r.id)), onchange: () => { if (all.checked) st.rows.filter(renderable).forEach(r => sel.add(r.id)); else sel.clear(); draw(); } });
    table.replaceChildren(h('table', { class: 'bt-table' },
      h('tr', {}, h('th', {}, all), h('th', {}, '#'), h('th', {}, 'Frame'), h('th', {}, 'Values'), h('th', {}, 'Status'), h('th', {}, 'Outputs'), h('th', {}, '')),
      st.rows.map(r => {
        const box = h('input', { type: 'checkbox', disabled: !renderable(r), checked: sel.has(r.id), onchange: () => { if (box.checked) sel.add(r.id); else sel.delete(r.id); draw(); } });
        const thumb = rowThumbUrl(r, st), none = () => h('span', { class: 'dim' }, '—');
        const pic = thumb ? h('img', { class: 'bt-thumb', alt: '', loading: 'lazy', src: thumb, onerror: e => e.target.replaceWith(none()) }) : none();
        return h('tr', { class: r.status === 'invalid' ? 'bad' : '' }, h('td', {}, box), h('td', { class: 'dim' }, r.id), h('td', {}, pic),
          h('td', {}, valuesLine(r.values) || h('span', { class: 'dim' }, '(defaults)'), ...(r.problems || []).map(x => h('div', { class: 'red', style: { fontSize: '12px' } }, x))),
          h('td', {}, pill(r), r.error && (r.status === 'pending' || r.status === 'stale') ? h('div', { class: 'red', style: { fontSize: '12px' } }, r.error) : null, r.status === 'rendering' && r.progress != null ? h('div', { class: 'progress', style: { marginTop: '4px' } }, h('i', { style: { width: Math.round(r.progress * 100) + '%' } })) : null),
          h('td', {}, (r.renders || []).length ? r.renders.map(x => h('div', { class: 'bt-out', title: x.file }, `${x.format} v${x.v}: ${x.named ? x.named.split(/[\\/]/).pop() : x.file.split(/[\\/]/).pop()}${x.current ? '' : ' (older)'}`)) : h('span', { class: 'dim' }, Object.values(r.names || {}).map(n => n + '.mp4').join(', '))),
          h('td', { class: 'num' }, r.film ? h('a', { class: 'btn', href: `#/review/${r.film.id}/~live`, title: 'The row\'s film: live preview and notes' }, ic('play', 'Open')) : null));
      })));
  }
  // an edit of the template copy or a row film sends no batch event: read the rows again after a scan and when the
  // window comes back to the front (the template was fixed in an editor), so "stale" shows without a reload
  const back = () => { if (document.visibilityState === 'visible') soon(); };
  window.addEventListener('focus', back); document.addEventListener('visibilitychange', back);
  const offs = [onHubEvent('batch', ev => { if (ev?.id === id) soon(); }), onHubEvent('job', ev => { if (batchOfGroup(ev?.job?.group) === id) soon(); }),
    onHubEvent('scan', ev => { if (ev?.phase === 'done') soon(); }),
    () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); }];
  await load();
  return () => { alive = false; clearTimeout(timer); offs.forEach(f => f()); };
}
