// The Templates page (#/templates, #/templates/<name>): the template gallery (server/templates.js). Cards with a live
// thumbnail (one frame shot from the template's page by the hub's note-picture browser, GET /api/templates/<id>/thumb),
// "New film" with a form made from the template's fields (+ brand and formats) that creates <films>/<slug> and opens its
// live preview, the films made from templates with their fields to edit (vars.json: the open preview reloads), and
// "Save a film as a template". "Batch from CSV" on a card starts a batch (ui/batch.js), and the batches are listed.
import { h, api, toast } from './app.js';
import { icon, ic } from './icons.js';
import { swatches } from './brands.js';

const CSS = `
.tp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 14px; }
.tp-card { background: var(--s1); border: 1px solid var(--line); border-radius: var(--r3); overflow: hidden; display: flex; flex-direction: column; }
.tp-card.on { border-color: var(--accent); }
.tp-thumb { height: 230px; background: #0b0c10; display: flex; align-items: center; justify-content: center; position: relative; }
.tp-thumb img { max-width: 100%; max-height: 100%; display: block; }
.tp-thumb .dim { position: absolute; font-size: 12px; }
.tp-body { padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; flex: 1; }
.tp-body .tp-name { font-weight: 650; font-size: 14.5px; }
.tp-chips { display: flex; gap: 5px; flex-wrap: wrap; }
.tp-form { margin-top: 18px; }
.tp-fields { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px 16px; }
.tp-f { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; color: var(--t2); }
.tp-f input[type=text], .tp-f input:not([type]), .tp-f input[type=number], .tp-f input[type=date], .tp-f select, .tp-f textarea { width: 100%; box-sizing: border-box; color: var(--t1); }
.tp-f input[type=date] { background: var(--s1); border: 1px solid var(--line2); border-radius: var(--r2); padding: 6px 10px; color-scheme: dark; }
.tp-f .tp-count { align-self: flex-end; font-size: 11px; color: var(--t3); }
.tp-f .tp-count.over { color: var(--chg); }
.tp-row { display: flex; gap: 14px; flex-wrap: wrap; align-items: center; margin-top: 12px; }
.tp-films li { display: flex; gap: 8px; align-items: center; padding: 6px 0; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.tp-films ul { list-style: none; margin: 0; padding: 0; }
.tp-sec { margin-top: 26px; }
.tp-sec > h2 { font-size: 15px; margin: 0 0 10px; }
.br-sw { display: flex; gap: 4px; flex-wrap: wrap; }
.br-sw i { width: 18px; height: 18px; border-radius: 5px; box-shadow: inset 0 0 0 1px rgba(255,255,255,.15); display: inline-block; }
`;
function addCss() { if (!document.getElementById('templates-css')) document.head.append(h('style', { id: 'templates-css' }, CSS)); }

// one input per field type; returns { el, get() } (get: the value, or undefined to keep the default)
function fieldInput(f, value, onchange = () => { }) {
  const label = f.label || f.id;
  let inp, count = null;
  const upd = () => { if (count) { const n = [...inp.value].length; count.textContent = `${n} / ${f.maxChars}`; count.classList.toggle('over', n > f.maxChars); } onchange(); };
  switch (f.type) {
    case 'number': inp = h('input', { type: 'number', value: value ?? '', oninput: upd }); break;
    case 'date': inp = h('input', { type: 'date', value: value ?? '', oninput: upd }); break;
    case 'color': inp = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(value || '') ? value : '#000000', oninput: upd }); break;
    case 'text': inp = f.maxChars > 60 ? h('textarea', { rows: 3, value: value ?? '', oninput: upd }) : h('input', { type: 'text', value: value ?? '', oninput: upd }); break;
    default: inp = h('input', { type: 'text', value: value ?? '', placeholder: `a ${f.type} file: a full path on this PC (copied into the film) or a path inside the film`, oninput: upd });
  }
  if (f.type === 'text' && f.maxChars) count = h('span', { class: 'tp-count' });
  const el = h('label', { class: 'tp-f' }, label + (['image', 'video', 'audio'].includes(f.type) ? ` (${f.type})` : ''), inp, count);
  upd();
  return { el, get: () => f.type === 'number' ? (inp.value === '' ? undefined : +inp.value) : inp.value };
}

export async function templatesPage(page, nameArg = null) {
  addCss();
  let data = null, brands = [], sel = nameArg, alive = true;
  const sub = h('p', { class: 'sub' }, 'Start a film from a template: fill in the fields, pick a brand and formats.');
  page.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Templates'), sub)));
  const grid = h('div', { class: 'tp-grid', role: 'list' }), form = h('div', { class: 'tp-form' });
  const films = h('div', { class: 'tp-sec tp-films' }), saveAs = h('div', { class: 'tp-sec' }), batches = h('div', { class: 'tp-sec tp-films' });
  page.append(grid, form, batches, films, saveAs);

  async function load() {
    try { [data, brands] = await Promise.all([api('/api/templates'), api('/api/brands').then(r => r.brands).catch(() => [])]); }
    catch (e) { grid.replaceChildren(h('div', { class: 'empty' }, 'Could not read the templates: ' + e.message)); return; }
    if (!alive) return;
    sub.replaceChildren('Built-in starters and your own templates (', h('span', { class: 'mono' }, data.dir), '). "New film" makes a film folder from one and opens its live preview.');
    drawGrid(); if (sel) drawForm(); loadBatches(); loadFilms(); drawSaveAs();
  }
  function drawGrid() {
    grid.replaceChildren(...data.templates.map(t => {
      const thumb = h('div', { class: 'tp-thumb' });
      if (t.kind === 'hyperframes' && t.ok) {
        const note = h('span', { class: 'dim' }, 'drawing the preview…');
        const img = h('img', { alt: t.name + ' preview', loading: 'lazy', onload: () => note.remove(), onerror: () => { note.textContent = 'no preview (is the HyperFrames runtime on this PC?)'; img.remove(); } });
        img.src = `/api/templates/${encodeURIComponent(t.id)}/thumb${t.formats[0] ? '?f=' + encodeURIComponent(t.formats[0].id) : ''}`;
        thumb.append(note, img);
      } else thumb.append(h('span', { class: 'dim' }, t.ok ? 'canvas template' : 'template.json has problems'));
      return h('div', { class: 'tp-card' + (t.id === sel ? ' on' : ''), role: 'listitem' }, thumb,
        h('div', { class: 'tp-body' },
          h('div', { class: 'row', style: { gap: '6px', alignItems: 'center' } }, h('span', { class: 'tp-name' }, t.name), h('span', { class: 'spacer' }), h('span', { class: 'badge' }, t.source)),
          t.description ? h('div', { class: 'dim', style: { fontSize: '12.5px' } }, t.description) : null,
          h('div', { class: 'tp-chips' }, h('span', { class: 'badge' }, t.kind), t.dur ? h('span', { class: 'badge' }, t.dur + ' s') : null, ...t.formats.map(f => h('span', { class: 'badge' }, f.label || f.id)), t.brandSlot ? h('span', { class: 'badge' }, icon('palette'), 'brand') : null),
          !t.ok ? h('div', { class: 'br-err', style: { color: 'var(--chg)', fontSize: '12px' } }, t.errors.join('; ')) : null,
          h('div', { class: 'spacer' }),
          h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
            h('button', { class: 'primary', disabled: !t.ok, onclick: () => { sel = t.id; history.replaceState(null, '', '#/templates/' + encodeURIComponent(t.id)); drawGrid(); drawForm(); form.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, ic('plus', 'New film')),
            t.ok ? h('a', { class: 'btn', href: '#/batches/new/' + encodeURIComponent(t.id), title: 'One film per row of a CSV or a published Google Sheet' }, ic('layers', 'Batch from CSV')) : null)));
    }));
    if (!data.templates.length) grid.append(h('div', { class: 'empty' }, 'No templates found.'));
  }

  // ---------- "New film from template"
  function drawForm() {
    const t = data.templates.find(x => x.id === sel);
    if (!t) { form.replaceChildren(); return; }
    const inputs = t.fields.map(f => ({ f, ...fieldInput(f, f.default) }));
    const title = h('input', { type: 'text', placeholder: 'the film title (also its folder name)', value: '' });
    const brandSel = h('select', { disabled: !t.brandSlot }, h('option', { value: '' }, 'No brand'), brands.map(b => h('option', { value: b.name, selected: b.name === 'demo' && t.brandSlot }, `${b.brand?.name || b.name} (${b.name})`)));
    const sw = h('span');
    const drawSw = () => { const b = brands.find(x => x.name === brandSel.value); sw.replaceChildren(b ? swatches(b.brand?.colors) : ''); };
    brandSel.onchange = drawSw; drawSw();
    const fmts = t.formats.map((f, i) => ({ f, box: h('input', { type: 'checkbox', checked: i < 2 }) }));
    const go = h('button', { class: 'primary', onclick: create }, ic('play', 'Create film and open its preview'));
    form.replaceChildren(h('div', { class: 'panel' },
      h('h2', { style: { marginTop: 0 } }, 'New film from “' + t.name + '”'),
      h('div', { class: 'tp-fields' }, h('label', { class: 'tp-f' }, 'Film title', title), ...inputs.map(x => x.el)),
      h('div', { class: 'tp-row' },
        h('label', { class: 'tp-f', style: { minWidth: '240px' } }, 'Brand', h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, brandSel, sw)),
        fmts.length ? h('div', { class: 'tp-f' }, 'Formats (the first ticked is the default)', h('div', { class: 'row', style: { gap: '12px' } }, fmts.map(x => h('label', { class: 'row', style: { gap: '5px', alignItems: 'center', color: 'var(--t1)' } }, x.box, `${x.f.label || x.f.id} ${x.f.w}×${x.f.h}`)))) : null),
      h('div', { class: 'tp-row' }, go, h('button', { class: 'ghost', onclick: () => { sel = null; history.replaceState(null, '', '#/templates'); drawGrid(); form.replaceChildren(); } }, 'Cancel'),
        h('span', { class: 'dim' }, 'A new folder in your films folder; nothing existing is overwritten.'))));
    async function create() {
      const vars = {}; for (const x of inputs) { const v = x.get(); if (v !== undefined && v !== '') vars[x.f.id] = v; }
      const formats = fmts.filter(x => x.box.checked).map(x => x.f);
      if (fmts.length && !formats.length) return toast('Tick at least one format', true);
      go.disabled = true;
      try {
        const r = await api(`/api/templates/${encodeURIComponent(t.id)}/create`, { method: 'POST', body: { vars, brand: t.brandSlot ? (brandSel.value || null) : null, formats: fmts.length ? formats : undefined, title: title.value.trim() || undefined } });
        toast('Film made: ' + r.path);
        location.hash = `#/review/${r.id}/~live`;
      } catch (e) { toast(e.message, true); go.disabled = false; }
    }
  }

  // ---------- batches (a template + CSV rows, ui/batch.js)
  async function loadBatches() {
    let l = []; try { l = (await api('/api/batches')).batches; } catch { }
    if (!alive) return;
    batches.replaceChildren(h('h2', {}, 'Batches'), l.length ? h('ul', {}, l.map(b => h('li', {}, h('b', {}, b.name), h('span', { class: 'dim' }, `${b.template} · ${b.rows} rows${b.invalid ? ` (${b.invalid} invalid)` : ''}`), h('span', { class: 'spacer' }),
      h('a', { class: 'btn', href: '#/batches/' + encodeURIComponent(b.id) }, ic('layers', 'Open batch'))))) : h('div', { class: 'dim' }, 'None yet. "Batch from CSV" on a template makes one film per row of a CSV or a published Google Sheet.'));
  }

  // ---------- films made from templates: edit their fields
  async function loadFilms() {
    let list = []; try { list = await api('/api/templates/films'); } catch { }
    if (!alive) return;
    films.replaceChildren(h('h2', {}, 'Films made from templates'),
      list.length ? h('ul', {}, list.map(f => {
        const box = h('div', { style: { flexBasis: '100%' }, hidden: true });
        return h('li', {}, h('b', {}, f.title), h('span', { class: 'dim' }, `${f.template}${f.brand ? ' · brand ' + f.brand : ''}${f.formats?.length ? ' · ' + f.formats.map(x => x.id).join(', ') : ''}`), h('span', { class: 'spacer' }),
          h('button', { onclick: () => editFields(f, box) }, ic('pen', 'Edit fields')), h('a', { class: 'btn', href: `#/review/${f.id}/~live` }, ic('play', 'Preview')), box);
      })) : h('div', { class: 'dim' }, 'None yet.'));
  }
  async function editFields(f, box) {
    if (!box.hidden) { box.hidden = true; return; }
    let cur; try { cur = await api(`/api/project/${f.id}/vars`); } catch (e) { return toast(e.message, true); }
    const inputs = cur.fields.map(fl => ({ f: fl, ...fieldInput(fl, cur.vars[fl.id]) }));
    const save = h('button', { class: 'primary', onclick: async () => {
      const vars = {}; for (const x of inputs) { const v = x.get(); if (v !== undefined) vars[x.f.id] = v; }
      save.disabled = true;
      try { await api(`/api/project/${f.id}/vars`, { method: 'PUT', body: { vars } }); toast('Saved: the film’s open preview reloads'); }
      catch (e) { toast(e.message, true); }
      save.disabled = false;
    } }, ic('check', 'Save fields'));
    box.replaceChildren(h('div', { class: 'panel', style: { margin: '8px 0' } }, h('div', { class: 'tp-fields' }, inputs.map(x => x.el)), h('div', { class: 'tp-row' }, save, h('span', { class: 'dim' }, 'Writes the film’s vars.json.'))));
    box.hidden = false;
  }

  // ---------- save a film as a template
  async function drawSaveAs() {
    let projects = []; try { projects = (await api('/api/projects')).projects || []; } catch { }
    if (!alive) return;
    const pick = h('select', {}, projects.filter(p => !p.group && p.rootType !== 'media').map(p => h('option', { value: p.id }, p.title || p.name)));
    const name = h('input', { type: 'text', placeholder: 'template folder name, e.g. my-promo' });
    const btn = h('button', { onclick: async () => {
      btn.disabled = true;
      try { const r = await api('/api/templates/save-as', { method: 'POST', body: { project: pick.value, name: name.value.trim().toLowerCase() } }); toast('Template saved: ' + r.path); sel = null; await load(); }
      catch (e) { toast(e.message, true); }
      btn.disabled = false;
    } }, ic('upload', 'Save as template'));
    saveAs.replaceChildren(h('h2', {}, 'Save a film as a template'),
      h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap' } }, pick, name, btn),
      h('div', { class: 'dim', style: { fontSize: '12.5px', marginTop: '6px' } }, 'Copies the film’s code and inputs (never renders or TakeLoop’s own data) into your templates folder and writes a template.json from its vars.json. Check its fields afterwards.'));
  }
  await load();
  return () => { alive = false; };
}
