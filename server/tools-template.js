// tl_template: the template gallery (server/templates.js). Registered from tools.js, which hands over its hub helpers
// (call, resolve, z) so this file needs no import of tools.js.
export function templateTools({ call, resolve, z, sessionFilms = async () => ({}) }) {
  return {
    tl_template: {
      description: 'Film templates (built-in starters in TakeLoop\'s templates/gallery, the user\'s own in <workspace>/templates). action "list": every template with its fields and formats. action "create": a new film from template `name` in the films folder (a new folder, never over an existing one) with `vars` (the field values; image/video/audio fields take a file path, copied into the film\'s assets/), `brand` (a brand kit name; default: demo when the template has a brand slot; null = none), `formats` and `title`; it writes vars.json and .takeloop/project.json {brand, formats, template} and opens the film\'s live preview for the user. Change a field later by editing the film\'s vars.json (the preview reloads). action "save_as": turn the film folder `film` into the template `name` in <workspace>/templates (code and inputs only, never renders or .takeloop). The page reads window.__vars and window.__brand (docs/PROJECT-CONTRACT.md "Templates").',
      schema: {
        action: z.enum(['list', 'create', 'save_as']),
        name: z.string().optional().describe('create: the template id (from list). save_as: the new template\'s folder name (lower case, digits, "-")'),
        film: z.string().optional().describe('save_as: the film folder, name or id (default: the working folder)'),
        vars: z.record(z.string(), z.union([z.string(), z.number()])).optional().describe('create: field values by field id; missing fields keep the template default'),
        brand: z.string().nullable().optional().describe('create: brand kit name (tl_brand lists them); null = no brand'),
        formats: z.array(z.object({ id: z.string(), w: z.number(), h: z.number(), label: z.string().optional() })).optional().describe('create: the film\'s formats, e.g. [{id:"reel",w:1080,h:1920},{id:"square",w:1080,h:1080}] (default: the template\'s)'),
        title: z.string().optional().describe('create: the film title (also its folder name); save_as: the template\'s display name'),
        description: z.string().optional().describe('save_as: one sentence about the template'),
        open: z.boolean().optional().describe('create: false = do not open the film in TakeLoop'),
        folder: z.string().optional().describe('create: your session\'s working folder (absolute); the film goes in its project\'s videos/ folder (tl_workspace). Default: the folder this agent runs in.'),
      },
      run: async a => {
        if (a.action === 'list') return listText(await call('GET', '/api/templates'));
        if (!a.name) throw new Error(`Give name: ${a.action === 'create' ? 'the template to start from (action "list" shows them)' : 'the new template\'s folder name'}.`);
        if (a.action === 'save_as') {
          const p = await resolve(a.film);
          const r = await call('POST', '/api/templates/save-as', { project: p.id, name: a.name, title: a.title, description: a.description });
          return [`Template "${r.id}" saved from "${p.title}": ${r.path}`, `template.json: kind ${r.template.kind}, ${r.template.fields.length} field${r.template.fields.length === 1 ? '' : 's'} (${r.template.fields.map(f => f.id).join(', ') || 'none'})${r.template.formats ? `, formats ${r.template.formats.map(f => f.id).join(', ')}` : ''}.`,
            'Check template.json (labels, types, maxChars, defaults) and make the page read window.__vars for each field; it shows on TakeLoop\'s Templates page.'].join('\n');
        }
        const s = await sessionFilms(a.folder);
        const body = { vars: a.vars || {}, title: a.title, formats: a.formats, ...(s.dir ? { into: s.dir } : {}) };
        if (a.brand !== undefined) body.brand = a.brand;
        const r = await call('POST', `/api/templates/${encodeURIComponent(a.name)}/create`, body);
        let how = 'none';
        if (a.open !== false) how = (await call('POST', '/api/show', { hash: `#/review/${r.id}/~live` }).catch(() => ({}))).how || 'none';
        return [
          `New film "${r.title}" from template "${r.template}": ${r.path}`,
          `Brand: ${r.brand || 'none'} · formats: ${r.formats ? r.formats.map(f => `${f.id} ${f.w}x${f.h}`).join(', ') : 'the template\'s own size'}`,
          `vars.json: ${JSON.stringify(r.vars)}`,
          how === 'window' ? 'The open TakeLoop window shows its live preview.' : how === 'opened' ? 'A TakeLoop window opened on its live preview.' : '',
          'It plays live without a render. Tell the user to watch it and leave notes; change a field by editing vars.json, the layout in index.html / compositions/. Call tl_wait for the notes; render only when the user asks.',
        ].filter(Boolean).join('\n');
      },
    },
  };
}

// ---------- text for tl_template
export function listText(l) {
  if (!l.templates.length) return 'No templates.';
  return [`Templates (built-in: ${l.gallery}; yours: ${l.dir}):`, ...l.templates.map(t => [
    `- ${t.id} (${t.source}${t.ok ? '' : ', PROBLEMS: ' + t.errors.join('; ')}) · ${t.kind}${t.dur ? ` · ${t.dur} s` : ''}${t.formats.length ? ` · formats ${t.formats.map(f => `${f.id} ${f.w}x${f.h}`).join(', ')}` : t.size ? ` · ${t.size.w}x${t.size.h}` : ''}${t.brandSlot ? ' · uses a brand' : ''}`,
    t.description ? `  ${t.description}` : '',
    `  fields: ${t.fields.map(f => `${f.id} (${f.type}${f.maxChars ? `, max ${f.maxChars}` : ''}${f.default != null && f.default !== '' ? `, default ${JSON.stringify(f.default)}` : ''})`).join(', ') || 'none'}`,
  ].filter(Boolean).join('\n'))].join('\n');
}

