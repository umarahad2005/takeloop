// The Stop button seen from the agent's tools (server/stop.js): a tl_* call on a film with a pending stop answers
// STOPPED instead of acting, and takes the stop (it is delivered once). tl_job only reads a render's state and still
// answers. An open tl_wait returns STOPPED as soon as the user presses Stop (the hub interrupts its long-poll).
import { STOP_TEXT } from './stop.js';
export { STOP_TEXT };

export const STOP_EXEMPT = new Set(['tl_job']);
// the agent session, when the agent tells its MCP servers (otherwise the film decides)
const sessionOf = env => env.CLAUDE_CODE_SESSION_ID || env.CLAUDE_SESSION_ID || '';

// true when a stop was pending for this film (or session) and is now delivered to this call. q: the film (id, folder or
// name), or { q?, batch? } from a tool's own stopWho (tl_batch names its batch: a stop on any row film reaches it)
export async function takeStop(call, q, { env = process.env, via = 'tool' } = {}) {
  const session = sessionOf(env), who = q && typeof q === 'object' ? q : { q };
  try {
    const r = await call('POST', '/api/agent/stop/take', { via, q: who.q || process.cwd(), ...(who.batch ? { batch: String(who.batch) } : {}), ...(session ? { session } : {}) }, 5000);
    return !!r?.pending;
  } catch { return false; }   // an older hub without the route, or no hub: never block the tool
}

export function guardTools(tools, call, opts = {}) {
  for (const [name, t] of Object.entries(tools)) {
    if (STOP_EXEMPT.has(name) || t.stopGuarded) continue;
    const run = t.run;
    const whoOf = t.stopWho || (a => a?.project);   // what the call acts on, for the stop it may be holding
    t.run = async (a = {}, extra) => (await takeStop(call, whoOf(a || {}), opts)) ? STOP_TEXT : run(a, extra);
    t.stopGuarded = true;
  }
  return tools;
}
