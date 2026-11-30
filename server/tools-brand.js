// tl_brand: the brand kits in <workspace>/brands (server/brands.js). Registered from tools.js, which hands over its hub
// helpers (call, z) so this file needs no import of tools.js.
export function brandTools({ call, z }) {
  return {
    tl_brand: {
      description: 'Brand kits in the TakeLoop workspace (<workspace>/brands/<name>/brand.json): colours, Google Fonts, logo files (absolute paths), caption style, safe margins, pronunciation list, music on/off, sound preset, forbiddenTags and requiresPlate. Without name: the list. With name: that brand in full. A film uses one with tl_project({set:{brand:"<name>"}}); its page then gets window.__brand (logo URLs included) and CSS variables --brand-<colour>, --brand-font-display, --brand-font-body (docs/PROJECT-CONTRACT.md "Brand kits"). Read the brand before designing a branded film; never invent brand colours or fonts.',
      schema: { name: z.string().optional().describe('Brand folder name, e.g. "demo". Leave out for the list.') },
      run: async a => {
        if (a.name) { const b = await call('GET', '/api/brands/' + encodeURIComponent(String(a.name).trim().toLowerCase())); return brandText(b); }
        const l = await call('GET', '/api/brands');
        if (!l.brands.length) return `No brand kits in ${l.dir}. Make one in TakeLoop > Brands > New brand (a copy of the demo brand).`;
        return [`Brand kits in ${l.dir}:`, ...l.brands.map(b => `- ${b.name}${b.brand?.name ? ` (${b.brand.name})` : ''}${b.ok ? '' : ' — has problems, see tl_brand({name})'} · colours ${Object.entries(b.brand?.colors || {}).slice(0, 4).map(([k, v]) => `${k} ${v}`).join(', ')}${b.logoPath ? ` · logo ${b.logoPath}` : ''}`),
          'Details: tl_brand({name}). Use one in a film: tl_project({set:{brand:"<name>"}}) or tl_template({action:"create", brand}).'].join('\n');
      },
    },
  };
}

// as text, for tl_brand
export function brandText(b) {
  const br = b.brand || {}, col = br.colors || {}, fam = v => v && typeof v === 'object' ? `${v.family}${v.weights ? ' ' + v.weights.join('/') : ''}` : v;
  return [
    `Brand "${b.name}"${br.name ? ` (${br.name})` : ''} · ${b.folder}`,
    b.ok ? '' : 'PROBLEMS: ' + b.errors.map(e => (e.path ? e.path + ': ' : '') + e.message).join('; '),
    `Colours: ${Object.entries(col).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}`,
    `Fonts (Google Fonts): ${Object.entries(br.fonts || {}).map(([k, v]) => `${k} ${fam(v)}`).join(', ') || '—'}`,
    `Logo: ${b.logoPath || '—'}${b.darkLogoPath && b.darkLogoPath !== b.logoPath ? ` · on dark: ${b.darkLogoPath}` : ''}`,
    br.captionStyle ? `Captions: ${JSON.stringify(br.captionStyle)}` : '',
    br.safeMargins ? `Safe margins (fractions of the frame): ${JSON.stringify(br.safeMargins)}` : '',
    br.pronounce && Object.keys(br.pronounce).length ? `Pronounce: ${Object.entries(br.pronounce).map(([k, v]) => `${k} → ${v}`).join(', ')}` : '',
    `Music: ${br.music === false ? 'off (voice only)' : 'allowed'}${br.sound?.preset ? ` · sound preset ${br.sound.preset}` : ''}`,
    br.forbiddenTags?.length ? `Forbidden tags (never in asset names or alt text): ${br.forbiddenTags.join(', ')}` : '',
    br.requiresPlate?.length ? `Must sit inside a plate (an element with data-tl-plate; data-plate or class "plate" also count): ${br.requiresPlate.join(', ')}` : '',
    b.warnings.length ? 'Notes: ' + b.warnings.map(w => `${w.path}: ${w.message}`).join('; ') : '',
  ].filter(Boolean).join('\n');
}

