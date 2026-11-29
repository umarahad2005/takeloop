// tl_voice: voice-overs and captions (server/voice, server/captions.js). Registered from tools.js, which hands over its
// hub helpers (call, resolve, z, takeStop) so this file needs no import of tools.js.
// speak / align / check run as a job on the hub (POST starts it, GET ?wait= follows it): this tool reports each step,
// and between polls a Stop pressed in TakeLoop cancels the job and answers STOPPED.
export const POLL_SEC = 3;
const TC = s => { const m = Math.floor(s / 60), r = s - m * 60; return `${m}:${r.toFixed(2).padStart(5, '0')}`; };

const captionsLine = c => c ? `Captions: ${c.lines} lines from ${c.source}${c.edited ? ' (edited captions kept; when they follow an earlier script, tl_voice({action:"captions", set:{reset:true}}) goes back to the new words)' : ''}. The page draws them in the live preview and the render (engine-hooks/captions.js).` : '';
export function voiceText(action, r) {
  if (action === 'speak') return [
    `Voice-over "${r.name}": ${r.file}`,
    `${r.providerLabel}${r.online ? ` (${r.note})` : ''} · voice ${r.voice} · language ${r.lang} · rate ${r.rate}${r.rateClamped ? ' (clamped to 0..+5 %; pass allowAnyRate:true only when the user asked for another speed)' : ''}`,
    r.pronounced?.length ? `Pronunciation list applied: ${r.pronounced.map(x => `${x.word} → ${x.spelling}${x.count > 1 ? ` (${x.count}×)` : ''}`).join(', ')}` : 'No pronunciation entries applied (brand.json "pronounce").',
    'Recorded as a synthetic voice in the film\'s .takeloop/sources.json (CREDITS.md lists it).',
    r.stale?.words ? 'The captions still follow the previous voice-over\'s word timings until tl_voice check (or align) hears this one.' : '',
    r.stale?.editedCaptions ? 'Edited captions (voice/captions.json) were made for an earlier script: after the check, tl_voice({action:"captions", set:{reset:true}}) goes back to the new words.' : '',
    `NEXT: tl_voice({action:"check"}) (it makes the word timings and hears the voice back), then play the voice in the film (its sound: ${r.file.replace(/\\/g, '/').split('/').slice(-2).join('/')}), then tl_live.`,
  ].filter(Boolean).join('\n');
  if (action === 'align') return [
    `Word timings: ${r.words} words → ${r.file} (language ${r.language || '?'}, model ${r.model}${r.ms ? `, ${Math.round(r.ms / 100) / 10} s` : ''})`,
    captionsLine(r.captions),
    r.heard ? `Heard: ${r.heard}` : '',
  ].filter(Boolean).join('\n');
  if (action === 'check') {
    const head = `Mispronunciation check of "${r.take || r.audio}": ${r.matched}/${r.words} script words heard as written (score ${Math.round((r.score || 0) * 100)} %), ${r.flags.length} flagged.`;
    const lines = r.flags.slice(0, 30).map(f => `- ${TC(+f.t || 0)} ${f.type}: «${f.word || '—'}»${f.heard ? ` heard «${f.heard}»` : ''}${f.p != null ? ` (p ${f.p})` : ''}${f.suggest ? ` → ${f.suggest}` : ''}`);
    return [head, r.aligned ? `(word timings made first: ${r.aligned.words} words, ${r.aligned.language || '?'}, ${r.aligned.model})` : '', r.aligned ? captionsLine(r.aligned.captions) : '', ...lines,
      r.flags.length ? 'Listen at those times. A flag can be a speech-to-text slip, not the voice: fix only what really sounds wrong (brand.json "pronounce", then speak and check again). tl_check shows this result too.' : 'Nothing flagged. tl_check reports it as the pronunciation item.'].filter(Boolean).join('\n');
  }
  return JSON.stringify(r);
}
export function captionsText(c) {
  if (!c.ok) return c.reason || 'No captions.';
  return [`Captions (${c.lines.length} lines, ${c.lang || 'language unknown'}, ${c.dir}; from ${c.source}${c.edited ? ', edited' : ''}):`,
    ...c.lines.map((l, i) => `${i + 1}. ${TC(l.start)}–${TC(l.end)}  ${l.text}`),
    'Change: tl_voice({action:"captions", set:{lines:[{i, text?, start?, end?}]}}) (i = the number above), set:{reset:true} = back to the word timings. The user can edit them on the timeline\'s Captions row.'].join('\n');
}

export function voiceTools({ call, resolve, z, takeStop = async () => false, STOP_TEXT = 'STOPPED', waitSec = () => 100 }) {
  async function follow(p, action, args) {
    let j = await call('POST', `/api/project/${p.id}/voice/${action}`, args, 60e3);
    const end = Date.now() + Math.max(20, waitSec()) * 1000, seen = new Set(), steps = [];
    const note = () => { for (const s of j.steps || []) { const k = s.name + s.at; if (!seen.has(k)) { seen.add(k); steps.push(`· ${s.name}${s.provider ? ` (${s.provider}${s.voice ? ', ' + s.voice : ''})` : ''}${s.model ? ` (model ${s.model}, language ${s.lang})` : ''}`); } } };
    note();
    const stop = async () => { if (!(await takeStop(call, p.id))) return false; await call('POST', `/api/project/${p.id}/voice/cancel`, {}).catch(() => { }); return true; };
    while (['queued', 'running'].includes(j.state)) {
      if (await stop()) return STOP_TEXT;
      if (Date.now() > end) return [...steps, `Still running (${j.step || j.state}). Call tl_voice({action:"${action}", project}) again with the same arguments: it joins the running job.`].join('\n');
      // short polls: a Stop pressed in TakeLoop cancels the job within a few seconds
      j = await call('GET', `/api/project/${p.id}/voice/job?wait=${POLL_SEC}`, null, 30e3);
      note();
    }
    // a Stop pressed during the last poll: answered here (not by the next, unrelated tl_* call). A job that finished in
    // that moment has already saved its files; the job itself refuses to save once it is cancelled.
    if (await stop()) return STOP_TEXT;
    if (j.state === 'failed') throw new Error(`tl_voice ${action} failed: ${j.error}`);
    if (j.state === 'cancelled') return 'The voice job was cancelled.';
    return [...steps, voiceText(action, j.result)].join('\n');
  }
  return {
    tl_voice: {
      description: 'Voice-over and captions for a film (docs/PROJECT-CONTRACT.md "Voice-over and captions"). Workflow: write the script → action "speak" → "check" (makes the word timings with local faster-whisper, hears the voice back and flags mispronounced words with their time) → "captions" (the lines the page draws; the user can edit them on the timeline) → tl_live. action "providers": what this computer has (edge-tts is an online, unofficial Microsoft service; Piper and Kokoro are local; ElevenLabs needs the user\'s key in Settings → Voice). action "voices" {provider?, lang?}: voice names (Urdu: ur-PK-UzmaNeural, ur-PK-AsadNeural). action "speak" {project, text | scriptFile, voice?, provider?, rate?, name?, lang?}: the brand\'s pronounce list is applied first; rate default +0 %, kept within 0..+5 % unless allowAnyRate; no denoise; writes <film>/voice/<name>.mp3|wav and records it as a synthetic source. action "align" {project, audio?, language?, model?, offset?}: <film>/voice/words.json [{w,start,end,p}] (offset = film second where the voice starts). action "check" {project, audio?, script?, realign?, lowP?}: the mispronunciation report (also a tl_check item; script = the text of an audio file not made with speak). action "captions" {project, set?}: list the caption lines; set {lines:[{i,text?,start?,end?}]} edits them, set {reset:true} goes back to the word timings. Captions are drawn by the page itself (window.__captions + engine-hooks/captions.js, right-to-left for Urdu/Arabic), never burned in with ffmpeg.',
      schema: {
        action: z.enum(['providers', 'voices', 'speak', 'align', 'check', 'captions']),
        project: z.string().optional().describe('Film folder, name or id (default: the working folder)'),
        text: z.string().optional().describe('speak: the script (at most 5000 characters)'),
        scriptFile: z.string().optional().describe('speak: a .txt or .md script file (absolute, or relative to the film folder)'),
        voice: z.string().optional().describe('speak: a voice name from action "voices" (default: Settings → Voice for the language, else the provider\'s first)'),
        provider: z.enum(['edge-tts', 'piper', 'kokoro', 'elevenlabs']).optional().describe('speak/voices: default Settings → Voice, else edge-tts when installed, else a local one'),
        lang: z.string().optional().describe('voices/speak: language code, e.g. "ur", "en"'),
        rate: z.union([z.number(), z.string()]).optional().describe('speak: percent faster, e.g. 3 or "+3%" (default 0; clamped to 0..5)'),
        allowAnyRate: z.boolean().optional().describe('speak: true only when the user asked for a speed outside 0..+5 %'),
        name: z.string().optional().describe('speak: the take name = file name (default "voiceover")'),
        audio: z.string().optional().describe('align/check: an audio file in the film folder (default: the current take)'),
        language: z.string().optional().describe('align/check: the spoken language (default: the take\'s, Settings, project.json lang); never leave Urdu to detection'),
        model: z.string().optional().describe('align/check: faster-whisper model (default Settings → Voice, else the dictation model)'),
        offset: z.number().optional().describe('align: the film second where the voice-over starts (default 0)'),
        script: z.string().optional().describe('check: the text the audio should say (needed for audio not made with speak; at most 5000 characters)'),
        realign: z.boolean().optional().describe('check: make the word timings again even when voice/words.json is from this audio'),
        lowP: z.number().optional().describe('check: flag words heard with a probability under this (default 0.4)'),
        set: z.object({ lines: z.array(z.object({ i: z.number().optional(), text: z.string().optional(), start: z.number().optional(), end: z.number().optional(), remove: z.boolean().optional() })).optional(), reset: z.boolean().optional() }).optional().describe('captions: edits by line number (1-based i from the list), or reset'),
      },
      run: async a => {
        if (a.action === 'providers') {
          const s = await call('GET', '/api/voice/status?refresh=1', null, 120e3);
          return ['Voice providers on this computer:', ...s.providers.map(p => `- ${p.id}: ${p.ok ? 'available' : 'not available'}${p.version ? ' ' + p.version : ''} · ${p.online ? 'online' : 'local'} · ${p.note}${p.ok ? '' : ' · ' + p.why}`),
            `Default: ${s.default || 'none'}${s.settings.provider !== 'auto' ? ` (Settings → Voice: ${s.settings.provider})` : ''}. Word timings: ${s.wordTimings?.ok ? s.wordTimings.label : 'not available (' + (s.wordTimings?.why || 'needs faster-whisper') + ')'}.`].join('\n');
        }
        if (a.action === 'voices') {
          const v = await call('GET', `/api/voice/voices?${new URLSearchParams({ ...(a.provider ? { provider: a.provider } : {}), ...(a.lang ? { lang: a.lang } : {}) })}`);
          return [`${v.label}${v.online ? ` (${v.note})` : ''}${v.lang ? ` · ${v.lang}` : ''}:`, ...v.voices.map(x => `- ${x.id} · ${x.label}${x.gender ? ` · ${x.gender}` : ''}`), v.default ? `Default: ${v.default}` : 'No voice for this language.'].join('\n');
        }
        const p = await resolve(a.project);
        if (a.action === 'captions') {
          if (!a.set) return captionsText(await call('GET', `/api/project/${p.id}/captions`));
          if (a.set.reset) return captionsText(await call('PUT', `/api/project/${p.id}/captions`, { reset: true }));
          const c = await call('GET', `/api/project/${p.id}/captions`);
          if (!c.ok) return captionsText(c);
          const lines = c.lines.map(l => ({ text: l.text, start: l.start, end: l.end }));
          const drop = new Set();
          for (const e of a.set.lines || []) {
            const i = Number.isInteger(e.i) ? e.i - 1 : -1;
            if (i < 0 || i >= lines.length) { if (e.text && Number.isFinite(e.start) && Number.isFinite(e.end)) lines.push({ text: e.text, start: e.start, end: e.end }); else throw new Error(`Line ${e.i} does not exist (1-${lines.length}); a new line needs text, start and end.`); continue; }
            if (e.remove) { drop.add(i); continue; }
            if (typeof e.text === 'string') lines[i].text = e.text;
            if (Number.isFinite(e.start)) lines[i].start = e.start;
            if (Number.isFinite(e.end)) lines[i].end = e.end;
          }
          return captionsText(await call('PUT', `/api/project/${p.id}/captions`, { lines: lines.filter((_, i) => !drop.has(i)) }));
        }
        const args = {};
        for (const k of ['text', 'scriptFile', 'voice', 'provider', 'lang', 'rate', 'allowAnyRate', 'name', 'audio', 'language', 'model', 'offset', 'script', 'realign', 'lowP']) if (a[k] !== undefined) args[k] = a[k];
        return follow(p, a.action, args);
      },
    },
  };
}
