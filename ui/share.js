// Film details additions (Phase 10): "Share for review…" (E2: a static review bundle, server/share.js), "Import
// comments…" (a reviewer's review-comments.json → notes labelled as external reviewer text) and the "Time and cost" card
// (E3: agent time, render minutes, disk, assets, sounds, review rounds; CSV export). Imported text is shown as plain text.
import { h, api, toast, confirmBox, GB } from './app.js';
import { icon, ic } from './icons.js';
import { noteSplit } from './values.js';

const mins = s => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);

export async function openShareDialog(p) {
  const finals = (p.outputs || []).filter(o => ['final', 'web'].includes(o.role) && /\.mp4$/i.test(o.rel));
  const ver = h('select', { 'aria-label': 'Version to share' }, h('option', { value: '' }, 'The newest version'), ...finals.map(o => { const m = /_v(\d+)\.mp4$/i.exec(o.rel); return m ? h('option', { value: m[1] }, `v${m[1]} · ${o.rel}`) : null; }));
  const zip = h('input', { type: 'checkbox' });
  const ok = await confirmBox('Share for review', h('div', {},
    h('p', { class: 'sub' }, 'Writes a folder with the video, a player page and the existing notes as markers, next to this film\'s exports. Reviewers open index.html without TakeLoop (from the folder, a zip or any static web host), add time-stamped comments with their name and send back review-comments.json. Nothing in TakeLoop becomes reachable from outside.'),
    h('div', { class: 'row', style: { gap: '10px', margin: '8px 0' } }, ver, h('label', { class: 'check-row' }, zip, h('span', {}, 'Also make a .zip')))), 'Write the bundle');
  if (!ok) return;
  const t = toast('Writing the review bundle…', false, 60000);
  try {
    const r = await api(`/api/project/${p.id}/share`, { method: 'POST', body: { version: ver.value ? +ver.value : null, zip: zip.checked } });
    t.remove();
    toast(h('span', {}, `Review bundle written: ${r.dir}${r.zip ? ' (and a .zip)' : ''} `, h('button', { class: 'ghost sm', onclick: () => api(`/api/project/${p.id}/share/reveal`, { method: 'POST' }).catch(e => toast(e.message, true)) }, 'Show folder')), false, 15000);
  } catch (e) { t.remove(); toast('Could not write the bundle: ' + e.message, true); }
}

export function importComments(p, after) {
  const inp = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } });
  inp.addEventListener('change', async () => {
    const f = inp.files?.[0]; inp.remove(); if (!f) return;
    if (f.size > 512 * 1024) return toast('That file is too big for a review-comments.json (at most 512 KB).', true);
    try {
      const r = await api(`/api/project/${p.id}/share/import`, { method: 'POST', body: { text: await f.text() } });
      toast(`${r.created} comment${r.created === 1 ? '' : 's'} imported as notes${r.skipped ? `, ${r.skipped} already imported before` : ''}. Send them to the agent from the Review tab.`, false, 9000);
      after?.();
    } catch (e) { toast('Could not import: ' + e.message, true, 12000); }
  });
  document.body.append(inp); inp.click();
}

// the "Time and cost" card on Film details
export function timeCostCard(p) {
  const body = h('div', { class: 'kv' }, h('div', { class: 'k' }, '…'), h('div', {}, 'counting'));
  const card = h('div', { class: 'panel', 'data-card': 'time-cost' }, h('div', { class: 'fd-card-title' }, icon('clock'), 'Time and cost',
    h('span', { class: 'spacer' }), h('a', { class: 'ghost sm', href: `/api/project/${p.id}/stats.csv`, download: '', title: 'This film\'s numbers as a CSV file' }, ic('down', 'CSV'))), body);
  api(`/api/project/${p.id}/stats`).then(s => {
    const row = (k, v, title) => [h('div', { class: 'k', title: title || '' }, k), h('div', {}, v)];
    body.replaceChildren(
      ...row('Agent time', `${mins(s.agent.sec)} · ${s.agent.turns} turn${s.agent.turns === 1 ? '' : 's'}${s.agent.runningSec ? ` (+${mins(s.agent.runningSec)} running now)` : ''}${s.agent.waitSec ? ` · ${mins(s.agent.waitSec)} waiting for your review not counted` : ''}`, 'Turns of agent sessions working on this film, as TakeLoop saw them (Now page / Show agent activity), without the time they waited for your review in TakeLoop (tl_wait)'),
      ...row('Render time', `${mins(s.render.sec)} · ${s.render.count} render${s.render.count === 1 ? '' : 's'}`),
      ...row('Disk', `${GB(s.disk.film)} film folder · ${GB(s.disk.videos)} videos`),
      ...row('Assets / sounds', `${s.assets} asset${s.assets === 1 ? '' : 's'} · ${s.sounds} sound${s.sounds === 1 ? '' : 's'}`),
      ...row('Review', `${s.rounds} round${s.rounds === 1 ? '' : 's'} · ${s.notes.total} note${s.notes.total === 1 ? '' : 's'} (${noteSplit(s.notes)}${s.notes.external ? `; ${s.notes.external} from reviewers` : ''}) · ${s.versions} version${s.versions === 1 ? '' : 's'}`));
  }).catch(e => body.replaceChildren(h('div', { class: 'k' }, 'Not available'), h('div', {}, e.message)));
  return card;
}
