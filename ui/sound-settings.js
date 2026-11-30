// Settings → Sound (Phase 9): the local sound folders the Sounds page and the automatic sound design search (a
// library.json index in a folder is read when there is one), the "non-commercial project" switch (shows NC/ND licences),
// the default sound preset (a brand's sound.preset comes first) and whether Earshot is on this computer (detected only).
import { h, api, toast } from './app.js';
import { icon } from './icons.js';

export function soundSection(c) {
  const s = { localFolders: [], nonCommercial: false, preset: 'punchy-social', ...(c.sound || {}) };
  // → the saved settings, or null when the save failed (said in a toast)
  const save = async (patch, ok) => {
    try { const saved = await api('/api/config', { method: 'POST', body: { sound: patch } }); Object.assign(s, saved.sound || {}); if (ok) toast(ok); draw(); return s; }
    catch (e) { toast('Could not save: ' + e.message, true); return null; }
  };
  const folders = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } });
  const add = h('input', { type: 'text', placeholder: 'A folder with sound files (absolute path)', style: { width: '360px' }, 'aria-label': 'Local sound folder' });
  const same = (a, b) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();
  const addBtn = h('button', { class: 'ghost sm', onclick: async () => {
    const v = add.value.trim(); if (!v) return toast('Type or paste the folder first.', true);
    // the hub keeps absolute folders only (C:\…, /…, \\server\…): say so instead of dropping it silently
    if (!(/^[A-Za-z]:[\\/]/.test(v) || v.startsWith('/') || v.startsWith('\\\\'))) return toast('Give the full folder path (for example C:\\Sounds or /home/me/sounds), not a relative one.', true);
    if (s.localFolders.some(f => same(f, v))) return toast('That folder is already in the list.', true);
    if (s.localFolders.length >= 20) return toast('At most 20 sound folders: remove one first.', true);
    const saved = await save({ localFolders: [...s.localFolders, v] }, null);
    if (!saved) return;
    if (!saved.localFolders.some(f => same(f, v))) return toast('The folder was not saved: the hub accepts only full folder paths of at most 400 characters.', true);
    toast('Sound folder added'); add.value = ''; refresh(true);
  } }, 'Add folder');
  const nc = h('input', { type: 'checkbox', onchange: e => save({ nonCommercial: e.target.checked }, e.target.checked ? 'Non-commercial project: NC/ND licences are shown' : 'NC/ND licences are hidden again') });
  const preset = h('select', { 'aria-label': 'Default sound preset', onchange: e => save({ preset: e.target.value }, 'Default sound preset: ' + e.target.selectedOptions[0].textContent) });
  const status = h('div', {});
  const again = h('button', { class: 'ghost sm', onclick: () => refresh(true) }, icon('refresh', { cls: 'il' }), 'Check again');
  function draw() {
    folders.replaceChildren(...(s.localFolders.length ? s.localFolders.map(f => h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, h('span', { class: 'mono' }, f),
      h('button', { class: 'ghost sm', title: 'Stop searching this folder (its files stay where they are)', onclick: () => save({ localFolders: s.localFolders.filter(x => x !== f) }, 'Sound folder removed') }, 'Remove'))) : [h('span', { class: 'dim' }, 'No folder yet.')]));
    nc.checked = !!s.nonCommercial;
  }
  async function refresh(force) {
    try {
      const r = await api('/api/sound/sources' + (force ? '?refresh=1' : ''));
      preset.replaceChildren(...r.presets.map(p => h('option', { value: p.id, selected: p.id === s.preset }, `${p.label} · whoosh ${p.levels.whoosh}, pop ${p.levels.pop}, duck ${p.duck.db} dB, ${p.loudness.lufs} LUFS`)));
      status.replaceChildren(...r.sources.map(x => h('div', {}, x.ok ? h('span', { class: 'green' }, icon('check', { cls: 'il' })) : h('span', { class: 'muted' }, '— '), `${x.label}: ${x.note || (x.ok ? 'available' : 'not available')}`)));
    } catch (e) { status.replaceChildren(h('span', { class: 'red' }, e.message)); }
  }
  draw(); setTimeout(() => refresh(false), 0);
  const row = (k, ...x) => [h('div', { class: 'k' }, k), h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap', alignItems: 'center' } }, ...x)];
  return [h('h2', {}, 'Sound'),
    h('p', { class: 'sub' }, 'Where sounds come from (the Sounds page and the agent\'s tl_sound): Openverse online (CC0 by default, no key), the folders below (a library.json index is read when a folder has one), your sound folder and earlier downloads. Earshot is detected only: when it is installed, generate an effect with it and save the file in a local sound folder; TakeLoop only checks that it is there; it never generates sounds with it or installs it.'),
    h('div', { class: 'panel kv' },
      row('Local sound folders', folders), row('', add, addBtn),
      row('Non-commercial project', h('label', { class: 'row', style: { gap: '6px', alignItems: 'center' } }, nc, h('span', { class: 'dim', style: { fontSize: '12px' } }, 'show NC / ND licences (only for films nobody sells or advertises with)'))),
      row('Default preset', preset, h('span', { class: 'dim', style: { fontSize: '12px' } }, 'a brand\'s sound.preset comes first')),
      row('Sources', status, again))];
}
