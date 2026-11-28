// An agent's "show this page" (the hub's 'navigate' event: tl_live, tl_open, a video auto-opened by the Claude Code hook)
// never takes the page away while the user writes a note, draws on the frame, dictates or types a message: the jump
// becomes a toast with an Open button instead. Pages with state the DOM does not show (the review page's draft, the
// dictation) register a check with holdNavigation. Pure decisions here (ui/nav-hold.test.js); app.js wires the event.
const holds = new Set();
export const holdNavigation = fn => { holds.add(fn); return () => { holds.delete(fn); }; };
export function navigationHeld() {
  for (const f of holds) { try { if (f()) return true; } catch { } }
  return false;
}
// a focused box the user types into (a search box counts too: the jump would throw the typing away)
const TEXT_TYPES = new Set(['', 'text', 'search', 'url', 'email', 'number', 'tel', 'password']);
export function typingIn(el) {
  if (!el || !el.tagName) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea') return !el.readOnly && !el.disabled;
  if (tag === 'input') return TEXT_TYPES.has(String(el.getAttribute?.('type') || el.type || '').toLowerCase()) && !el.readOnly && !el.disabled;
  return el.isContentEditable === true;
}
// what to do with a navigate event d = {hash, auto?, film?}: nothing, go there, or a toast with an Open link
export function navigateDecision(d, { current = '', busy = false, agent = 'Claude' } = {}) {
  if (!d || typeof d.hash !== 'string' || !d.hash.startsWith('#/') || d.hash === current) return { action: 'none' };
  if (!busy) return { action: 'go', hash: d.hash };
  const film = String(d.film || '').trim();
  return d.auto
    ? { action: 'toast', hash: d.hash, text: `New video ready${film ? ': ' + film : ''} — `, link: 'Open' }
    : { action: 'toast', hash: d.hash, text: `${agent} wants to open a page. After saving your note: `, link: 'Open' };
}
