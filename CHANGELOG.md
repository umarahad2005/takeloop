# Changelog

## 0.1.0 (first public release)

- Live preview: a canvas film or HyperFrames composition plays straight from its code, no render.
- Review: notes on frames and frame ranges, drawings, voice dictation; "Send to agent" hands them to Claude Code,
  Codex or OpenCode through the `takeloop` MCP server (`tl_live`, `tl_wait`, `tl_notes`, `tl_note_update`, …).
- Protected render queue: one render at a time, CPU/RAM protection, 2-second chunks, partial re-renders of only the
  chunks a fix touched, versions with "Watch only the changes" and the Check fixes tour.
- Plans, questions and approvals in the agent drawer; brand kits, templates, batches and formats.
- Voice-over and captions (`tl_voice`), sound library with licence records (`tl_sound`), asset library, review bundles.
- Installer, updater and uninstaller for Windows (tested), Linux and macOS (new, not yet tested on real machines);
  optional desktop window.
