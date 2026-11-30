// Stored values (note statuses, note kinds, project statuses …) and their legacy aliases.
// TakeLoop writes the English values. Files written by older (Turkish) versions use the Turkish words; they are mapped
// to the English ones when a file is read (server/legacy.js) and the tl_* tools accept them as input aliases.
// A plain module: the UI (labels) and the server (normalising) both import it.

export const NOTE_STATUSES = ['open', 'claude', 'fixed', 'approved', 'reopened'];
export const NOTE_KINDS = ['visual', 'timing', 'sound', 'text', 'general'];
export const PROJECT_STATUSES = ['in-progress', 'review', 'revision', 'approved', 'published', 'archived', 'done'];

// old Turkish value → English value
const LEGACY_NOTE_STATUS = { 'açık': 'open', 'düzeltildi': 'fixed', 'onaylandı': 'approved', 'hâlâ var': 'reopened', 'hala var': 'reopened' };
const LEGACY_NOTE_KIND = { 'görsel': 'visual', zamanlama: 'timing', ses: 'sound', metin: 'text', genel: 'general' };
const LEGACY_PROJECT_STATUS = { 'yapım': 'in-progress', inceleme: 'review', revizyon: 'revision', 'onaylandı': 'approved', 'yayınlandı': 'published', 'arşiv': 'archived', 'tamamlandı': 'done' };
const LEGACY_BY = { 'kullanıcı': 'user' };

// the old words, accepted as input aliases (tl_* tools, API bodies)
export const NOTE_STATUS_ALIASES = Object.keys(LEGACY_NOTE_STATUS);
export const PROJECT_STATUS_ALIASES = Object.keys(LEGACY_PROJECT_STATUS);

const pick = (map, list) => (v) => {
  if (typeof v !== 'string') return v;
  if (list.includes(v)) return v;
  const k = v.trim().toLowerCase();
  return list.includes(k) ? k : (map[k] ?? map[v] ?? v);
};
export const noteStatus = pick(LEGACY_NOTE_STATUS, NOTE_STATUSES);
export const noteKind = pick(LEGACY_NOTE_KIND, NOTE_KINDS);
export const projectStatus = pick(LEGACY_PROJECT_STATUS, PROJECT_STATUSES);
export const byWho = (v) => (typeof v === 'string' && LEGACY_BY[v.toLowerCase()]) || v;

// notes still waiting for Claude / the user
export const isOpenNote = (n) => n && (n.status === 'open' || n.status === 'reopened');

// one stored note → current values (in place; returns it)
export function normalizeNote(n) {
  if (!n || typeof n !== 'object') return n;
  if (n.status !== undefined) n.status = noteStatus(n.status);
  if (n.kind !== undefined) n.kind = noteKind(n.kind);
  if (Array.isArray(n.history)) for (const h of n.history) if (h && typeof h === 'object') { if (h.status !== undefined) h.status = noteStatus(h.status); if (h.by !== undefined) h.by = byWho(h.by); }
  return n;
}
export const normalizeNotes = (arr) => (Array.isArray(arr) ? arr.map(normalizeNote) : arr);
export function normalizeMeta(m) {
  if (m && typeof m === 'object' && m.status !== undefined) m.status = projectStatus(m.status);
  return m;
}

// labels the UI shows
export const NOTE_STATUS_LABEL = { open: 'open', claude: 'with agent', fixed: 'fixed', approved: 'approved', reopened: 'still there' };
export const NOTE_KIND_LABEL = { visual: 'visual', timing: 'timing', sound: 'sound', text: 'text', general: 'general' };
export const PROJECT_STATUS_LABEL = { 'in-progress': 'in progress', review: 'in review', revision: 'revision', approved: 'approved', published: 'published', archived: 'archived', done: 'done' };
// the notes by where they stand: open, with the agent, fixed (not approved yet), closed; the parts always add up to
// the total (an older hub without the fixed / with-agent counts: the rest counted as open)
export function noteSplit(n) {
  const agent = n.withAgent || 0, fixed = n.fixed || 0, open = n.withAgent == null && n.fixed == null ? n.total - n.closed : n.open;
  return [`${open} open`, agent ? `${agent} with the agent` : null, fixed ? `${fixed} fixed` : null, `${n.closed} closed`].filter(Boolean).join(', ');
}
