// Pure helpers of the Captions row editor (ui/review/captions.js); no DOM (captions-core.test.js runs them in Node).
export const r2 = n => Math.round(n * 100) / 100;
export const r3 = n => Math.round(n * 1000) / 1000;
// a time from the editor: the line's own time while the field still shows it (to the hundredth the field steps by), so a
// text-only edit never moves a line (0.125 stays 0.125); a new time is kept to the millisecond, as the hub stores it
export const timeFrom = (v, old) => !Number.isFinite(+v) ? old : Number.isFinite(old) && (Math.abs(+v - old) < 5e-4 || r2(+v) === r2(old)) ? old : r3(+v);
// lines with one line replaced (text, start, end), kept in time order; pure (captions-core.test.js)
export function editedLines(lines, i, patch) {
  const out = (lines || []).map(l => ({ text: l.text, start: l.start, end: l.end }));
  if (i < 0 || i >= out.length) return out;
  if (patch.remove) { out.splice(i, 1); return out; }
  const text = typeof patch.text === 'string' ? patch.text.replace(/\s+/g, ' ').trim() : out[i].text;
  const start = patch.start == null ? out[i].start : timeFrom(patch.start, out[i].start), end = patch.end == null ? out[i].end : timeFrom(patch.end, out[i].end);
  out[i] = { text, start, end };
  return out.sort((a, b) => a.start - b.start);
}
export function lineProblem(text, start, end) {
  if (!String(text || '').trim()) return 'The text is empty (use Remove to drop the line).';
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'Start and end are seconds, e.g. 1.25.';
  if (start < 0 || end <= start) return 'The end must come after the start.';
  if (end - start > 30) return 'A caption line lasts at most 30 seconds.';
  return null;
}

