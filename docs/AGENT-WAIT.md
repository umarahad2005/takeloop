# How long an agent's tool call may block (`tl_wait`)

`tl_wait` holds one MCP tool call open until the user does something in TakeLoop (sends notes, answers a question,
approves the plan or a scene, sends a message, or presses one of the quick answers). Every client stops a tool call after its own limit, so `tl_wait` returns
"Nothing from the user yet; call tl_wait again." safely before that limit, and the agent simply calls it again.

Measured on 2026-11-21 on Windows 11 with a throwaway stdio MCP server whose one tool slept N seconds (and, when the
request carried a progress token, sent an MCP progress notification every 15 s). Nothing in the user's own agent
configuration was changed: Claude Code got `--mcp-config <file> --strict-mcp-config`, Codex got `-c` overrides with
`--ignore-user-config --ephemeral`.

| Client | Default limit | Setting | Measured |
|---|---|---|---|
| Claude Code 2.1.318 (`claude -p --model haiku`) | None hit: 650 s returned normally | `MCP_TOOL_TIMEOUT` (ms, environment) | 70 s, 200 s, 650 s: all returned. `MCP_TOOL_TIMEOUT=60000` with a 130 s call: stopped at 60.0 s ("timed out after 60s") and the server got a cancellation. Claude Code sends a progress token, but progress notifications did **not** extend the limit. |
| Codex CLI 0.167.0-alpha (bundled with the Codex desktop app, `%LOCALAPPDATA%\OpenAI\Codex\bin\…\codex.exe`; not on PATH) | 300 s ("timed out awaiting tools/call after 300s") | `tool_timeout_sec` per server in `config.toml` (`[mcp_servers.<name>]`) | 70 s with progress and 130 s without progress: returned. 650 s with progress: stopped at 300.0 s. `tool_timeout_sec = 30` with a 70 s call: stopped at 30.0 s. Codex sends a progress token; progress did **not** extend the limit. Codex's documentation states a 60 s default for `tool_timeout_sec`, so older versions may stop sooner. |
| OpenCode | 12 hours (`execution`) — **documentation only, not measured** (OpenCode is not installed here) | `mcp.timeout.execution` (ms) in `opencode.json`, per server `timeout.execution` | — |

Notes from the runs:
- Codex passes MCP servers a filtered environment: variables such as `TAKELOOP_PORT` reach the server only through
  the entry's `env` table.
- `codex exec` reads extra input from stdin when stdin is not closed; give it `< /dev/null` in scripts.

## What the user can send while the agent waits
The notes panel footer, the agent drawer and the Review tab's waiting line ("<agent> is waiting for you: leave notes on
frames, or tell it "Looks good" / "Render this" / send a message.") all go through the film's inbox
(`POST /api/project/:id/say`, `server/channel.js`), with the same once-only cursor as notes, answers and plan approvals.
Several items written together (notes plus a message) wake the wait once and come back in one return.

| Inbox item | Sent by | `tl_wait` says | The agent should |
|---|---|---|---|
| `{type:'notes', ids, text?}` | **Send to <agent>** (the message box text goes along) | the notes, then `MESSAGE from the user (sent with these notes): "…"` | fix the notes; read the message with them |
| `{type:'message', text}` | **Send to <agent>** / Enter with zero notes | `MESSAGE from the user: "…"` | act on it |
| `{type:'approve', file, version}` | **Looks good ✓** | `APPROVED: the user approved v3 (render/xyz.mp4) as it is` | `tl_project({set:{status:"approved"}})`, confirm in one sentence, ask about render/export if not asked |
| `{type:'render-request', file, version, mode}` | **Render this** | `RENDER REQUESTED: the user asks you to render "<film>" now (full / only the fixed parts)` | `tl_render` (partial when notes on a rendered version were fixed, else full), then `tl_wait` again |
| `{type:'continue'}` | **Continue** | `CONTINUE: the user says go ahead …` | carry on |

"Looks good" only delivers; the project status is set by the agent (`tl_project`), as "approved" also makes render
chunks eligible for cleanup. "Render this" never starts a render itself (the Review tab's Render dialog does that).
When nobody waits, everything stays in the inbox for the next `tl_wait`, and the UI says so ("Kept for <agent>").
"Copy as message" includes the typed message, also with no notes.

## What TakeLoop does with this
- `tl_wait` knows its client from the MCP handshake and waits, by default:
  Claude Code 540 s (or 90 % of `MCP_TOOL_TIMEOUT` when that is set); Codex 90 % of our entry's `tool_timeout_sec`,
  else 50 s (under the documented 60 s); OpenCode 540 s; unknown clients 45 s; the command line (`cli.js`) 100 s, under
  an agent shell's usual 2-minute command limit. `seconds` overrides it (at most 540).
- Setup gives TakeLoop's Codex entry `tool_timeout_sec = 600`, so `tl_wait` and `tl_job` (which waits up to 9
  minutes for a render) fit inside one call. Only TakeLoop's own `[mcp_servers.takeloop]` table is touched.
- Inside one call, the tool long-polls the hub in pieces of at most 100 s (Node's `fetch` gives up on a response
  without headers after 300 s). The hub keeps a short grace between two pieces so the UI does not blink, forgets a wait
  whose client went away, and does not shut down for idleness while a wait is open.
- `tl_wait` sends a progress notification every 20 s when the client asked for progress (it shows that the agent is
  waiting); it does not rely on progress to stay alive.

## Stop from TakeLoop (`STOPPED`)

The user can press **Stop** in TakeLoop (agent drawer, the film's top bar, the Now page). TakeLoop cannot interrupt an
agent; the request waits up to 10 minutes for the agent's next contact and is delivered once (`server/stop.js`):
- an open `tl_wait` on that film returns at once with
  `STOPPED by the user in TakeLoop: stop working on this, do not call more tl_* tools, end your turn with one sentence.`;
- any other `tl_*` call on that film returns the same text instead of acting (`tl_job` still reports a render's state);
- with the Claude Code hook (setup `--auto-open yes`), the session's next tool call of any kind is blocked: the hook
  answers PreToolUse with `continue: false` (Claude Code ends the turn, the user sees "Stopped from TakeLoop") and a
  `permissionDecision: "deny"` whose reason carries the same STOPPED text.

How the agent must react: stop the task immediately — no more tool calls (no `tl_*`, no edits, no renders, no retry
of the blocked call) — and end the turn with one sentence that it stopped. The user starts the next task from the chat.
A render already running in the queue is not stopped by this; the drawer shows that render's own Stop.
