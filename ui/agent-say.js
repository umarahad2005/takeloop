// What the user tells the agent without notes: the "Message to <agent>" box and the quick actions ("Looks good ✓",
// "Render this", "Continue"). Used by the notes panel (ui/review/notes.js), the agent drawer (ui/drawer.js) and the
// Review tab's waiting line (ui/review.js). Each one goes into the film's inbox (POST /api/project/:id/say), so an
// agent waiting in tl_wait gets it at once and a later tl_wait gets it otherwise.
// Plain DOM and fetch, no imports from app.js: the drawer is built while app.js is still loading.
import { icon } from './icons.js';
import { agentName } from './agent.js';
import { QUICK, messagePlaceholder, enterSends, sentText } from './say-view.js';

const make = (tag, cls, attrs = {}, ...kids) => {
  const e = document.createElement(tag); if (cls) e.className = cls;
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v);
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
};

export async function say(projectId, body) {
  const r = await fetch(`/api/project/${encodeURIComponent(projectId)}/say`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

// The three quick actions. `text()` / `clear()` let a message box next to them go along (and be emptied after).
// `done(message, isError)` reports the result (a toast, or the box's status line).
export function quickActions({ projectId, file = () => null, format = () => null, text = () => '', clear = () => { }, done = () => { }, cls = '' } = {}) {
  const row = make('div', 'say-quick' + (cls ? ' ' + cls : ''), { role: 'group', 'aria-label': 'Quick answers' });
  for (const q of QUICK) {
    const b = make('button', 'sm' + (q.action === 'approve' ? ' ok' : ''), { type: 'button', title: q.title(agentName()), 'data-say': q.action }, q.icon ? icon(q.icon, { cls: 'il' }) : null, q.label);
    b.addEventListener('click', async () => {
      if (b.disabled) return;
      const t = String(text() || '').trim();
      for (const x of row.querySelectorAll('button')) x.disabled = true;
      try {
        const res = await say(typeof projectId === 'function' ? projectId() : projectId, { action: q.action, file: file(), format: format() || undefined, text: t || undefined });
        if (t) clear();
        done(sentText(res, q.action, agentName()), false, res);
      } catch (e) { done('Could not send: ' + e.message, true); }
      finally { for (const x of row.querySelectorAll('button')) x.disabled = false; }
    });
    row.append(b);
  }
  return row;
}

// The message box: Enter sends, Shift+Enter is a new line. `onEnter` is the owner's send (the notes panel sends the
// notes along); `onInput` lets the owner enable its send button. The text survives the owner's redraws (`value`).
export function messageBox({ value = '', onEnter = () => { }, onInput = () => { }, rows = 1 } = {}) {
  const ta = make('textarea', 'inp say-msg', { rows: String(rows), placeholder: messagePlaceholder(agentName()), 'aria-label': messagePlaceholder(agentName()), maxlength: '4000' });
  ta.value = value;
  const fit = () => { ta.style.height = 'auto'; ta.style.height = Math.min(120, ta.scrollHeight + 2) + 'px'; };
  ta.addEventListener('input', () => { fit(); onInput(ta.value); });
  ta.addEventListener('keydown', e => {
    // review.js ignores keys typed in a textarea and the drawer stops them itself: no stopPropagation (Alt+← stays blocked)
    if (enterSends(e)) { e.preventDefault(); onEnter(); }
    else if (e.key === 'Escape') { e.preventDefault(); ta.blur(); }
  });
  const refresh = () => { ta.placeholder = messagePlaceholder(agentName()); ta.setAttribute('aria-label', ta.placeholder); };
  return { el: ta, text: () => ta.value, clear: () => { ta.value = ''; fit(); onInput(''); }, focus: () => ta.focus(), refresh };
}
