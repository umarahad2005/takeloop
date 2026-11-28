// Formats (G1) in the review: one film in several frame shapes (.takeloop/project.json "formats": [{ id, w, h, label? }],
// the first is the default). docs/PROJECT-CONTRACT.md "Formats". The live player plays one format at a time: switching
// opens the live page again with ?format=<id> (the hub puts window.__format into the page) at the format's size, and
// the notes list shows the notes of that format (a note without "format" belongs to the default one), or all of them.
// Plain browser module: the hub's server/formats.js is not imported here (the UI never imports server/).
import { h } from '../app.js';

const KEY = projectId => 'vh-fmt-' + projectId, ALL_KEY = projectId => 'vh-fmt-all-' + projectId;
const ls = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { } },
};
export const savedFormat = projectId => ls.get(KEY(projectId));
export const saveFormat = (projectId, id) => ls.set(KEY(projectId), id || null);
export const savedAllNotes = projectId => ls.get(ALL_KEY(projectId)) === '1';

// the stored id of a format: null for the default one (formats[0]) or when the film has no formats
export const storedId = (formats, id) => (!id || !formats?.length || formats[0].id === id) ? null : String(id);
export const sameFormat = (formats, a, b) => storedId(formats, a) === storedId(formats, b);
// the notes the list shows: all of them without formats or with "all formats" on; else those of the current format
export const notesOfFormat = (notes, formats, current, all = false) => (!formats || formats.length < 2 || all) ? notes : notes.filter(n => sameFormat(formats, n.format, current));

const gcd = (a, b) => b ? gcd(b, a % b) : a;
export const aspectOf = f => { const d = gcd(f.w, f.h) || 1, r = `${f.w / d}:${f.h / d}`; return /^\d{1,2}:\d{1,2}$/.test(r) ? r : `${f.w}×${f.h}`; };
export const formatLabel = f => `${f.label || aspectOf(f)} · ${f.id}`;

// the toolbar control: which format plays, and whether the notes list shows every format.
// formats: [{id, w, h, label?}] (2 or more); current: id; onFormat(id); onAllNotes(bool)
export function createFormatSwitcher({ projectId, formats, current, onFormat, onAllNotes }) {
  let all = savedAllNotes(projectId);
  const sel = h('select', { class: 'fmt-sel', title: 'Format: which frame shape of this film plays (the page reads window.__format)', onchange: () => { saveFormat(projectId, sel.value); onFormat(sel.value); } },
    formats.map((f, i) => h('option', { value: f.id, selected: f.id === current }, `${formatLabel(f)} (${f.w}×${f.h})${i ? '' : ' · default'}`)));
  const allBtn = h('button', { class: 'ghost fmt-all', title: 'Notes list: only the notes written on this format, or the notes of every format', onclick: () => { all = !all; ls.set(ALL_KEY(projectId), all ? '1' : null); paint(); onAllNotes(all); } });
  const paint = () => { allBtn.textContent = all ? 'Notes: all formats' : 'Notes: this format'; allBtn.classList.toggle('on', all); };
  paint();
  return { el: h('span', { class: 'fmt' }, sel, allBtn), allNotes: () => all };
}
