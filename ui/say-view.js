// Plain helpers for what the user tells the agent without notes: the "Message to <agent>" box and the quick actions
// ("Looks good ✓", "Render this", "Continue") in the notes panel, the agent drawer and the Review tab's waiting line.
// No DOM, so node tests can load them. The hub side is POST /api/project/:id/say (server/channel.js say()).

// one label everywhere: "Send to <agent name>" (Settings → Agent name), with the unsent note count when there are notes
export const sendLabel = (name, unsent = 0) => `Send to ${name || 'Claude'}${unsent > 0 ? ` (${unsent})` : ''}`;
export const messagePlaceholder = name => `Message to ${name || 'Claude'}`;
// the send button works with notes, with a message, or with both (one delivery)
export const canSend = (unsent, text) => unsent > 0 || !!String(text || '').trim();

export const QUICK = [
  { action: 'approve', label: 'Looks good ✓', icon: null, title: name => `Tell ${name} this version is good as it is: it marks the film approved and asks whether to render or export` },
  { action: 'render', label: 'Render this', icon: 'renders', title: name => `Ask ${name} to render the film now (only the fixed parts when it can, else the whole film)` },
  { action: 'continue', label: 'Continue', icon: 'play', title: name => `Tell ${name} to go ahead with what it proposed` },
];

// Enter sends, Shift+Enter is a new line (and an IME composition is never cut short)
export const enterSends = e => e.key === 'Enter' && !e.shiftKey && !e.isComposing && !e.ctrlKey && !e.altKey && !e.metaKey;

// the film's file shown on the Review tab (#/review/<id>/<file>), for "Looks good" / "Render this" from the drawer
export function viewedFile(hash, filmId) {
  const m = /^#\/review\/([^/?]+)\/([^?]+)/.exec(hash || '');
  if (!m) return null;
  let id, file; try { id = decodeURIComponent(m[1]); file = decodeURIComponent(m[2]); } catch { return null; }
  return filmId && id !== filmId ? null : file || null;
}

// what the user is told after sending (res is the hub's answer: { count, items, waiting })
export function sentText(res, action, name, withText = false) {
  const who = res?.waiting?.agent || name || 'Claude', n = res?.count || 0;
  const notes = n ? `${n} note${n === 1 ? '' : 's'}` : '';
  const what = action === 'approve' ? '“Looks good”' : action === 'render' ? 'the render request' : action === 'continue' ? '“Continue”'
    : notes && withText ? `${notes} and your message` : notes || 'your message';
  if (!res?.items?.length && !n) return 'Nothing new to send.';
  return res?.waiting ? `Sent to ${who}: ${what}.` : `Kept for ${name || who}: ${what}. It gets it the next time it checks TakeLoop.`;
}
// under the box while nobody waits: the message is kept for the agent's next tl_wait
export const keptHint = name => `${name || 'Claude'} is not waiting right now: what you send is kept for its next check.`;
