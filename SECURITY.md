# Security policy

## TakeLoop is local-only
TakeLoop's server listens on `127.0.0.1` (default port 7810) and is meant to be used only from the same computer. Its
render queue runs commands in your film folders and it serves files from your watched folders, so:

- **Never expose the port.** No port forwarding, tunnels (ngrok, Cloudflare Tunnel, Tailscale Funnel …), reverse
  proxies or `0.0.0.0` bindings, and no running it on a shared or multi-user machine where others can reach loopback.
- The server rejects requests with a foreign `Host`, cross-site requests and writes with a foreign `Origin`; keep these
  checks when you change the server.
- TakeLoop sends no telemetry. It contacts no service on its own; optional integrations that do are labelled in the UI.

To share a film for review, export the video or a static review bundle; do not make TakeLoop itself reachable.

## Reporting a vulnerability
Please report security problems privately, not in a public issue: use GitHub's "Report a vulnerability" (private
security advisory) on this repository. Include the TakeLoop version or commit, your OS, what an attacker can do and the
steps to reproduce. We aim to answer within a week.

For a Windows antivirus, SmartScreen or Smart App Control warning about a TakeLoop file, see
[docs/WINDOWS-SECURITY.md](docs/WINDOWS-SECURITY.md) first.

## Supported versions
Only the latest release and the `main` branch receive security fixes.
