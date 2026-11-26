## TakeLoop films: review in TakeLoop before rendering
- When the user asks for TakeLoop, or you work on a film whose folder has a `.takeloop` folder, an older `.videohub` folder or a `takeloop-project.json`, follow the `takeloop` skill and the project contract in `{{TAKELOOP_DIR}}/docs/PROJECT-CONTRACT.md` (a new TakeLoop film starts from `{{TAKELOOP_DIR}}/templates/new-film`).
- Do not use TakeLoop for other video requests (HyperFrames, Remotion, editing footage, captions, other video skills) unless the user asks for TakeLoop.
- A new film gets its own folder in the workspace's films folder (`tl_workspace` names it), not in whatever folder this chat happens to run in.
- Build without stopping for a plan approval; use `tl_plan` (scene cards on TakeLoop's Plan tab) only when the user asks to approve a plan first. Ask visual choices with `tl_ask` (clickable options, pictures allowed) instead of in the chat.
- As soon as a new film (or a big change) plays, call `tl_live({project: "<film folder>"})` (MCP server `takeloop`; without it: `node "{{TAKELOOP_DIR}}/server/cli.js" tl_live "{\"project\":\"<film folder>\"}"`). It opens the film in TakeLoop's live preview straight from its code, with no render.
- Then tell the user in one sentence, in their own language, to watch it in TakeLoop, leave notes on the frames and press "Send to agent", and call `tl_wait` instead of ending your turn. It returns their notes, answers and approvals; act on them and call `tl_wait` again ("nothing yet" means: call it again).
- Fix notes by editing the code only (the open preview reloads itself) and mark each with `tl_note_update`. Do not render to check a fix.
- Render only when the user asks for a render, one render at a time, through `tl_render` (never run several renders in parallel).
