# TakeLoop: how it works

Solid boxes are built (upstream VideoHub, the Phase 1 rebrand, Phase 3 HyperFrames). Dashed boxes are planned (v0.1 / v0.2 in [PLAN.md](PLAN.md)). <!-- rebrand:keep -->

## 1. The review loop (one film, start to finish)

```mermaid
sequenceDiagram
    autonumber
    actor U as You
    participant A as Coding agent<br/>(Claude Code / Codex / OpenCode)
    participant T as TakeLoop hub<br/>127.0.0.1:7810
    participant F as Film folder
    participant Q as Render queue

    U->>A: "Make a 20 s reel about …" (typed in the agent's window)
    A->>T: tl_workspace
    T-->>A: films folder, outputs folder
    A->>F: build film from a template<br/>(HyperFrames index.html or canvas renderOut)
    opt you asked for a plan first
        A->>T: tl_plan (scene cards)
        U->>T: approve or comment a scene
    end
    A->>T: tl_check (planned: lint, safe zones, loudness)
    A->>T: tl_live
    T->>U: live preview plays straight from the code (no render)
    A->>T: tl_wait (blocks, no tokens spent)
    U->>T: click or draw on a frame, write a note, Send to agent
    T-->>A: notes + frame pictures + narration at that moment
    A->>F: fix the code
    F-->>T: file changed → preview reloads by itself
    A->>T: tl_note_update (fixed, one-line reply)
    A->>T: tl_wait again
    Note over U,T: repeat until you are happy
    U->>A: "render it"
    A->>T: tl_render full
    T->>Q: one render at a time, CPU/RAM protected
    Q->>F: 2-second chunks → join → sound → film_v1.mp4
    U->>T: later notes on v1
    A->>T: tl_render partial (note ids)
    Q->>F: only the touched chunks → film_v2.mp4
```

## 2. Architecture

```mermaid
flowchart LR
    subgraph AG["Coding agent"]
        CC["Claude Code / Codex / OpenCode"]
        SK["skill/takeloop<br/>SKILL.md"]
    end

    subgraph MCP["MCP server · server/mcp.js"]
        TOOLS["tl_* tools · server/tools.js<br/>tl_live · tl_wait · tl_notes · tl_render · tl_plan · tl_ask …"]
        CLI["same tools from a shell<br/>server/cli.js"]
    end

    subgraph HUB["TakeLoop hub · server/hub.js · 127.0.0.1:7810 only"]
        SCAN["scan.js<br/>finds films, film type"]
        LIVE["live.js<br/>serves /live/&lt;id&gt;/, watches code"]
        HF["hyperframes.js<br/>runtime locator + /__tl/ scripts"]
        CH["channel.js<br/>plan · questions · inbox for tl_wait"]
        NOTES["notes.js + hfshot.js<br/>note pictures"]
        JOBS["jobs.js + guard.js<br/>queue, chunks, partial re-render, CPU/RAM"]
        AUD["hfaudio.js · sound.js<br/>build the mix"]
        ACT["activity.js<br/>reads agent session files (no tokens)"]
        CLEAN["janitor.js · finish.js<br/>Recycle Bin only"]
    end

    subgraph UI["Window · ui/ (browser or Electron)"]
        PAGES["Films · Review · Plan · Files · Now · Renders · Cleanup · Settings"]
        PLAYER["Live player<br/>renderOut / renderOutAsync"]
    end

    subgraph FILM["Film folder"]
        PAGE["index.html<br/>HyperFrames comp or canvas renderOut(t)"]
        RJS["render.js<br/>chunked, ONLY= support"]
        META[".takeloop/<br/>notes · versions · plan · inbox"]
        AUDIO["audio/mix.wav"]
        OUT["film_vN.mp4"]
    end

    subgraph EXT["On this computer"]
        HFR["HyperFrames runtime<br/>(npx cache, Apache-2.0)"]
        CHR["Chrome / Edge<br/>puppeteer-core"]
        FF["ffmpeg + GPU encoders"]
    end

    subgraph PLAN["Planned"]
        CHK["tl_check · safe zones"]:::planned
        EXP["tl_export · export pack"]:::planned
        BR["brand kits · templates · batch"]:::planned
        VO["voice: edge-tts · Piper · whisper"]:::planned
        SND["sounds: Openverse CC0 · local SFX folders · Earshot"]:::planned
    end

    CC -- stdio --> TOOLS
    SK -. teaches the loop .-> CC
    TOOLS -- HTTP --> HUB
    CLI -- HTTP --> HUB
    PAGES <-- "HTTP + live events (SSE)" --> HUB
    PLAYER --> LIVE
    LIVE --> HF --> HFR
    SCAN --> FILM
    LIVE --> PAGE
    CH --> META
    NOTES --> META
    NOTES --> CHR
    JOBS --> RJS
    RJS --> CHR
    RJS --> FF
    AUD --> AUDIO
    JOBS --> OUT
    ACT -. reads .-> CC
    PLAN -.-> HUB

    classDef planned stroke-dasharray: 5 5
```

## 3. How a HyperFrames frame gets drawn (Phase 3)

```mermaid
flowchart TB
    A["Film index.html<br/>root data-composition-id"] --> B["live.js serves it<br/>and injects 2 scripts"]
    B --> C["/__tl/hf-runtime.js<br/>the HyperFrames runtime found on this PC"]
    B --> D["/__tl/hf-bridge.js<br/>engine-hooks/hf-bridge.js"]
    D --> E["window.renderOutAsync(t)<br/>canonical seek: same t → same pixels"]
    E --> F["Live player<br/>exact frame when paused or stepping"]
    E --> G["hfshot.js<br/>note pictures"]
    E --> H["templates/hyperframes-film/render.js<br/>screenshot per frame → 2 s chunks"]
    H --> I["ffmpeg joins chunks"]
    J["hfaudio.js<br/>&lt;audio&gt;/&lt;video&gt; clips → audio/mix.wav"] --> I
    I --> K["film_vN.mp4"]
```
