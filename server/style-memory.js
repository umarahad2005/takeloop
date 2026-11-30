// C4 style memory: what the user keeps asking for, learnt from their own closed review notes. Local only: no model, no
// network. Every note the user approves (closes) is kept with the agent's fix reply in <workspace>/style-memory.json
// (film id and title, brand, note id, kind, text, reply, at). A small rules-based summariser counts repeated themes (text
// size, motion amount, colour and contrast, pacing, audio level, captions, logo, layout) and their direction ("bigger"
// ×9, "less" ×5) and writes one STYLE.md for all films and one per brand:
//   <workspace>/style/STYLE.md            every closed note
//   <workspace>/style/<brand>/STYLE.md    the notes on that brand's films
// tl_workspace hands the agent the short STYLE.md text before a film. Settings → Style memory lists the lines (edit,
// delete, rebuild) and switches the memory off (config.styleMemory = false: nothing is recorded; the files stay until
// deleted there).
// Privacy: only text the user wrote in TakeLoop. Notes imported from a review bundle (external reviewers, server/share.js)
// are never kept, nor notes without text.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const MAX_LINES = 2000;
// TakeLoop's own reply on a note a new version settled (server/jobs.js): not a fix the agent described, so style memory
// never quotes it as one
export const settleReply = file => `counted as fixed in ${file} (the note was written before this render)`;
export const isSettleReply = s => /^counted as fixed in \S/.test(String(s || '').trim());   // also a stored line cut short
export const STYLE_CHARS = 1800;   // the part of STYLE.md tl_workspace returns
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

// themes: a note belongs to a theme when one `any` pattern matches (and, with `need`, one of those too); `dirs` name the
// direction the user wanted. Patterns work on lower-case text.
export const THEMES = [
  { id: 'text-size', label: 'Text size', any: [/\b(text|title|titles|font|fonts|caption|captions|headline|label|labels|subtitle|subtitles|letters?|words?|copy)\b/], need: [/\b(bigger|larger|smaller|tiny|small|big|large|size|readable|legible|read)\b/],
    dirs: [['bigger', /\b(bigger|larger|too small|tiny|hard to read|unreadable|not readable|can'?t read|increase|enlarge)\b/], ['smaller', /\b(smaller|too big|too large|huge|reduce|shrink)\b/]] },
  { id: 'motion', label: 'Motion amount', any: [/\b(motion|animation|animations|animate|animated|moving|movement|moves?|shak\w*|bounc\w*|zoom\w*|spin\w*|transitions?|jitter\w*|wobbl\w*)\b/],
    dirs: [['less', /\b(less|too much|calmer|calm|subtle|reduce|tone down|distracting|busy|overdone|too many)\b/], ['more', /\b(more|static|boring|stiff|flat|livelier|lively|dynamic|energy)\b/]] },
  { id: 'colour', label: 'Colour and contrast', any: [/\b(colou?rs?|contrast|bright\w*|dark\w*|saturat\w*|palette|hue|background|washed)\b/],
    dirs: [['more contrast', /\b(more contrast|low contrast|hard to see|washed|stand out|pop|darker background|not visible)\b/], ['softer', /\b(too bright|too saturated|garish|tone down|softer|muted|less saturated)\b/]] },
  { id: 'pacing', label: 'Pacing', any: [/\b(pace|pacing|faster|slower|speed|quick|quicker|rushed|drags?|dragging|linger|hold|holds|longer|shorter|too fast|too slow|timing)\b/],
    dirs: [['slower, longer holds', /\b(slower|too fast|rushed|longer|hold|holds|linger|more time|too quick)\b/], ['faster, tighter', /\b(faster|too slow|drags?|dragging|tighter|shorter|quicker|speed up)\b/]] },
  { id: 'audio', label: 'Audio level', any: [/\b(audio|sound|sounds|music|volume|loud|louder|quiet|quieter|voice|voiceover|vo|sfx|whoosh|mix|bass)\b/],
    dirs: [['quieter', /\b(quieter|too loud|lower|softer|reduce|turn down|less loud)\b/], ['louder', /\b(louder|too quiet|can'?t hear|inaudible|raise|turn up|boost)\b/]] },
  { id: 'captions', label: 'Captions', any: [/\b(captions?|subtitles?|subs)\b/], dirs: [['bigger', /\b(bigger|larger|too small)\b/], ['fewer words per line', /\b(shorter|fewer|too long|too many words|one line)\b/]] },
  { id: 'logo', label: 'Logo and branding', any: [/\b(logo|logos|brand|branding|watermark)\b/], dirs: [['bigger', /\b(bigger|larger|too small)\b/], ['smaller', /\b(smaller|too big|too large)\b/]] },
  { id: 'layout', label: 'Layout and spacing', any: [/\b(margins?|padding|spacing|align\w*|cent(er|re)\w*|safe ?zones?|cropped|cut off|overlap\w*|position\w*|crowded)\b/], dirs: [['more space', /\b(more space|crowded|tight|margins?|padding|cut off|cropped)\b/]] },
];

const oneLine = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// the themes of one text → [{ id, dir }]
export function themesOf(text) {
  const t = ' ' + String(text || '').toLowerCase() + ' ', out = [];
  for (const th of THEMES) {
    if (!th.any.some(r => r.test(t))) continue;
    if (th.need && !th.need.some(r => r.test(t))) continue;
    const d = th.dirs.find(([, r]) => r.test(t));
    out.push({ id: th.id, dir: d ? d[0] : null });
  }
  return out;
}
// lines → [{ id, label, count, dirs: [[dir, n]...], examples: [text...] }] sorted by count, and the lines no theme took
export function summarise(lines) {
  const by = new Map(), loose = [];
  for (const l of lines) {
    const ts = themesOf(l.text);
    if (!ts.length) { loose.push(l); continue; }
    for (const { id, dir } of ts) {
      const th = THEMES.find(x => x.id === id);
      const e = by.get(id) || { id, label: th.label, count: 0, dirs: new Map(), examples: [], fix: null };
      e.count++; if (dir) e.dirs.set(dir, (e.dirs.get(dir) || 0) + 1);
      if (l.reply && !isSettleReply(l.reply)) e.fix = oneLine(l.reply, 80);   // the newest fix the agent made for this theme
      if (e.examples.length < 3 && !e.examples.includes(oneLine(l.text, 80))) e.examples.push(oneLine(l.text, 80));
      by.set(id, e);
    }
  }
  const themes = [...by.values()].map(e => ({ ...e, dirs: [...e.dirs.entries()].sort((a, b) => b[1] - a[1]) })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return { themes, loose };
}
export function styleMd(lines, { brand = null, now = new Date() } = {}) {
  const { themes, loose } = summarise(lines);
  const rep = themes.filter(t => t.count >= 2), once = themes.filter(t => t.count < 2);
  const q = s => `"${String(s).replace(/"/g, "'")}"`;
  const line = t => `- **${t.label}**: ${t.dirs.length ? t.dirs.map(([d, n]) => `${d} ×${n}`).join(', ') : 'mentioned'} (${t.count} note${t.count === 1 ? '' : 's'}) — e.g. ${t.examples.map(q).join('; ')}${t.fix ? `; last fix: ${q(t.fix)}` : ''}`;
  const out = [`# Style memory${brand ? ` — brand ${brand}` : ''}`, '',
    `Learnt from ${lines.length} closed review note${lines.length === 1 ? '' : 's'} the user wrote in TakeLoop${brand ? ` on films of the brand "${brand}"` : ''} (updated ${now.toISOString().slice(0, 10)}).`,
    'These are the user\'s repeated preferences: apply them before the first preview instead of waiting for the same note again.', ''];
  if (!lines.length) out.push('No closed notes yet.', '');
  if (rep.length) out.push('## Repeated themes', '', ...rep.map(line), '');
  if (once.length) out.push('## Seen once', '', ...once.map(line), '');
  if (loose.length) out.push('## Other recent notes', '', ...loose.slice(-6).reverse().map(l => `- ${q(oneLine(l.text, 100))}${l.filmTitle ? ` (${oneLine(l.filmTitle, 40)})` : ''}`), '');
  return out.join('\n');
}

export function createStyleMemory({ file, styleDir, enabled = () => true, now = () => new Date() }) {
  const F = () => (typeof file === 'function' ? file() : file), S = () => (typeof styleDir === 'function' ? styleDir() : styleDir);
  const read = () => { try { const j = JSON.parse(fs.readFileSync(F(), 'utf8')); return j && Array.isArray(j.lines) ? j : { version: 1, lines: [] }; } catch { return { version: 1, lines: [] }; } };
  function write(j) { fs.mkdirSync(path.dirname(F()), { recursive: true }); const t = F() + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(j, null, 1)); fs.renameSync(t, F()); }
  const styleFile = brand => (brand && NAME_RE.test(brand) ? path.join(S(), brand, 'STYLE.md') : path.join(S(), 'STYLE.md'));
  function rebuild() {
    const { lines } = read(), written = [];
    // written to a temporary file and renamed, so a reader (tl_workspace) never sees half a STYLE.md
    const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.' + process.pid + '.tmp'; fs.writeFileSync(t, text, 'utf8'); fs.renameSync(t, f); written.push(f); };
    put(styleFile(null), styleMd(lines, { now: now() }));
    const brands = [...new Set(lines.map(l => l.brand).filter(b => b && NAME_RE.test(b)))];
    for (const b of brands) put(styleFile(b), styleMd(lines.filter(l => l.brand === b), { brand: b, now: now() }));
    // a brand whose lines were all deleted: its STYLE.md says so instead of keeping old themes
    try { for (const d of fs.readdirSync(S(), { withFileTypes: true })) if (d.isDirectory() && NAME_RE.test(d.name) && !brands.includes(d.name) && fs.existsSync(styleFile(d.name))) put(styleFile(d.name), styleMd([], { brand: d.name, now: now() })); } catch { }
    return { files: written, lines: lines.length };
  }
  // closed notes of a film → kept (one line per film and note; a note approved again replaces its line)
  function record(p, notes, brand = null) {
    if (!enabled()) return 0;
    const j = read(); let n = 0;
    for (const note of notes || []) {
      if (!note || note.external || !String(note.text || '').trim()) continue;
      const key = `${p.id}:${note.id}`;
      const line = { id: crypto.createHash('sha1').update(key).digest('hex').slice(0, 12), film: p.id, filmTitle: oneLine(p.title || p.name, 80), brand: brand && NAME_RE.test(brand) ? brand : null,
        note: note.id, kind: oneLine(note.kind, 20) || null, text: oneLine(note.text, 600), reply: note.reply && !isSettleReply(note.reply) ? oneLine(note.reply, 400) : null, at: now().toISOString() };
      const i = j.lines.findIndex(l => l.id === line.id);
      if (i >= 0) j.lines[i] = { ...j.lines[i], ...line, edited: j.lines[i].edited || undefined, text: j.lines[i].edited ? j.lines[i].text : line.text };
      else j.lines.push(line);
      n++;
    }
    if (!n) return 0;
    if (j.lines.length > MAX_LINES) j.lines = j.lines.slice(-MAX_LINES);
    write(j); rebuild();
    return n;
  }
  function update(id, text) {
    const j = read(), l = j.lines.find(x => x.id === id);
    if (!l) throw Object.assign(new Error('No such style memory line'), { code: 404 });
    const t = oneLine(text, 600); if (!t) throw Object.assign(new Error('The line needs some text (delete it instead)'), { code: 400 });
    l.text = t; l.edited = true; write(j); rebuild(); return l;
  }
  function remove(id) {
    const j = read(), before = j.lines.length; j.lines = j.lines.filter(x => x.id !== id);
    if (j.lines.length === before) throw Object.assign(new Error('No such style memory line'), { code: 404 });
    write(j); rebuild(); return { ok: true };
  }
  // the STYLE.md text an agent reads (short): the brand's when it has one, else the general one
  function styleText(brand = null, max = STYLE_CHARS) {
    const f = brand && fs.existsSync(styleFile(brand)) ? styleFile(brand) : styleFile(null);
    let text = ''; try { text = fs.readFileSync(f, 'utf8'); } catch { return { file: null, text: '' }; }
    return { file: f, text: text.length > max ? text.slice(0, max).replace(/\n[^\n]*$/, '') + '\n…' : text, full: text.length };
  }
  const list = () => read().lines.slice().reverse().map(l => (l.reply && isSettleReply(l.reply) ? { ...l, reply: null } : l));
  return { record, update, remove, rebuild, list, styleText, styleFile, read };
}
