// Templates (server/templates.js): the built-in gallery, a new film from a template, editing its fields, and saving a
// film as a template. Workspace operations run in a child process with their own data and workspace folders.
import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateTemplate, GALLERY_DIR } from './templates.js';
import { readRootAttrs } from './hyperframes.js';
import { parseFormats } from './formats.js';

const MOD = pathToFileURL(path.join(import.meta.dirname, 'templates.js')).href;
function run(code) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-templates-'));
  const env = { ...process.env, TAKELOOP_DATA_DIR: path.join(tmp, 'data'), TAKELOOP_BASE_DIR: path.join(tmp, 'base'), TAKELOOP_NO_WINDOW: '1' };
  const script = `const t = await import(${JSON.stringify(MOD)}); const fs = await import('node:fs'); const path = await import('node:path'); const TMP = ${JSON.stringify(tmp)};
    const out = await (async () => { ${code} })(); console.log(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  try { assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split('\n').pop()); }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

test('the built-in templates: valid template.json, HyperFrames roots, defaults equal to the page\'s declared variables, GSAP from its CDN only', () => {
  const names = fs.readdirSync(GALLERY_DIR).sort();
  assert.deepEqual(names, ['countdown', 'promo-offer', 'testimonial']);
  for (const n of names) {
    const dir = path.join(GALLERY_DIR, n), tj = JSON.parse(fs.readFileSync(path.join(dir, 'template.json'), 'utf8'));
    assert.deepEqual(validateTemplate(tj), [], n);
    assert.equal(tj.kind, 'hyperframes'); assert.equal(tj.brandSlot, true);
    assert.equal(parseFormats(tj).length, 3, n + ': reel, square, wide');
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), root = readRootAttrs(html);
    assert.ok(root && root.duration === 8, n + ': an 8 s root composition');
    const decl = JSON.parse(/data-composition-variables='([\s\S]*?)'/.exec(html)[1]);
    assert.deepEqual(Object.fromEntries(decl.map(d => [d.id, d.default])), Object.fromEntries(tj.fields.map(f => [f.id, f.default])), n + ': page defaults = template.json defaults');
    const all = [html, ...fs.readdirSync(path.join(dir, 'compositions')).map(f => fs.readFileSync(path.join(dir, 'compositions', f), 'utf8'))].join('\n');
    assert.match(html, /https:\/\/cdn\.jsdelivr\.net\/npm\/gsap@3\.\d+\.\d+\/dist\/gsap\.min\.js/, n + ': GSAP pinned on its CDN');
    assert.ok(!fs.readdirSync(dir, { recursive: true }).some(f => /gsap/i.test(f)), n + ': GSAP never copied');
    assert.ok(!/Date\.now\(|new Date\(|Math\.random\(|requestAnimationFrame\(/.test(all), n + ': a pure function of time');
    assert.ok(/window\.__vars/.test(all) && /window\.__brand/.test(all) && /window\.__format/.test(all), n + ': reads vars, brand and format');
    assert.ok(!/<(img|video|audio)[^>]*\ssrc=["']https?:/i.test(all), n + ': no third-party media');
  }
});

test('validateTemplate names the problems', () => {
  const e = validateTemplate({ kind: 'flash', fields: [{ id: '1x', type: 'blob' }, { id: 'a', type: 'text', maxChars: 0 }, { id: 'a', type: 'date', default: 'tomorrow' }], formats: [{ id: 'web', w: 1, h: 1 }], brandSlot: 'yes', preview: 3 });
  for (const m of ['name', 'kind', 'fields[0].id', 'fields[0].type', 'fields[1].maxChars', 'fields[2].id "a" is repeated', 'fields[2].default', 'formats[0]', 'brandSlot', 'preview']) assert.ok(e.some(x => x.includes(m)), 'missing: ' + m);
});

test('a new film from a template: its own folder (-2 when taken), vars.json, project.json, media copied in, bad values refused', () => {
  const out = run(`
    const photo = path.join(TMP, 'Portrait Photo.JPG'); fs.writeFileSync(photo, 'jpg');
    const a = t.createFilm('testimonial', { vars: { name: 'Sam Lee', photo }, title: 'Customer Story', formats: [{ id: 'reel', w: 1080, h: 1920 }, { id: 'square', w: 1080, h: 1080 }] });
    const b = t.createFilm('testimonial', { title: 'Customer Story', brand: null });
    const errs = [];
    for (const f of [() => t.createFilm('promo-offer', { vars: { title: 'x'.repeat(40) } }), () => t.createFilm('promo-offer', { vars: { nope: 1 } }), () => t.createFilm('countdown', { vars: { date: '12/12/2026' } }),
      () => t.createFilm('promo-offer', { brand: 'nope' }), () => t.createFilm('../x'), () => t.createFilm('promo-offer', { formats: [{ id: 'web', w: 10, h: 10 }] })]) { try { f(); errs.push('no error'); } catch (e) { errs.push(e.code + ' ' + e.message.slice(0, 60)); } }
    const films = fs.readdirSync(path.dirname(a.path)).sort();
    const meta = JSON.parse(fs.readFileSync(path.join(a.path, '.takeloop', 'project.json'), 'utf8'));
    const vars = JSON.parse(fs.readFileSync(path.join(a.path, 'vars.json'), 'utf8'));
    const p = { path: a.path };
    const edited = t.saveFilmVars(p, { quote: 'Short and sweet.' });
    let editErr = null; try { t.saveFilmVars(p, { quote: 'x'.repeat(200) }); } catch (e) { editErr = e.code; }
    return { a: path.basename(a.path), b: path.basename(b.path), bBrand: b.brand, films, meta, vars, copied: fs.existsSync(path.join(a.path, vars.photo)), hasTemplateJson: fs.existsSync(path.join(a.path, 'template.json')),
      errs, edited: edited.vars, editErr, fields: t.filmFields(p).fields.map(f => f.id) };`);
  assert.equal(out.a, 'customer-story'); assert.equal(out.b, 'customer-story-2'); assert.equal(out.bBrand, null);
  assert.deepEqual(out.films, ['customer-story', 'customer-story-2'], 'refused films leave no folder behind');
  assert.equal(out.meta.template, 'testimonial'); assert.equal(out.meta.brand, 'demo'); assert.equal(out.meta.title, 'Customer Story');
  assert.deepEqual(out.meta.formats.map(f => f.id), ['reel', 'square']);
  assert.equal(out.vars.name, 'Sam Lee'); assert.equal(out.vars.photo, 'assets/portrait-photo.jpg'); assert.equal(out.copied, true);
  assert.equal(out.vars.role, 'Head of Marketing, Example Co.', 'missing fields keep the default');
  assert.equal(out.hasTemplateJson, false);
  assert.match(out.errs[0], /^400 .*title: at most 32 characters/); assert.match(out.errs[1], /^400 .*nope: not a field/); assert.match(out.errs[2], /^400 .*date: a date as YYYY-MM-DD/);
  assert.match(out.errs[3], /^404 No brand "nope"/); assert.match(out.errs[4], /^400 /); assert.match(out.errs[5], /^400 /);
  assert.equal(out.edited.quote, 'Short and sweet.'); assert.equal(out.edited.name, 'Sam Lee'); assert.equal(out.editErr, 400);
  assert.deepEqual(out.fields, ['quote', 'name', 'role', 'photo']);
});

test('save as template: code and inputs only, template.json from the film, never over an existing template', () => {
  const out = run(`
    const f = t.createFilm('promo-offer', { vars: { title: 'Big Deal' }, title: 'Deal' });
    for (const [rel, body] of [['render/chunks/c_000.mp4', 'x'], ['.takeloop/notes.json', '[]'], ['deal_v1.mp4', 'x'], ['assets/clip.mp4', 'x'], ['node_modules/m/index.js', 'x'], ['qa/shot.png', 'x']]) { fs.mkdirSync(path.dirname(path.join(f.path, rel)), { recursive: true }); fs.writeFileSync(path.join(f.path, rel), body); }
    const r = t.saveAsTemplate({ path: f.path, filmType: 'hyperframes', title: 'Deal' }, 'my-deal');
    let again = null; try { t.saveAsTemplate({ path: f.path, filmType: 'hyperframes' }, 'my-deal'); } catch (e) { again = e.code; }
    const files = fs.readdirSync(r.path, { recursive: true }).map(x => x.replace(/\\\\/g, '/')).sort();
    const listed = t.listTemplates().templates.find(x => x.id === 'my-deal');
    return { files, tj: r.template, again, listed: listed && { source: listed.source, ok: listed.ok } };`);
  assert.ok(out.files.includes('index.html') && out.files.includes('compositions/scenes.html') && out.files.includes('assets/clip.mp4') && out.files.includes('template.json'));
  for (const no of ['render', '.takeloop', 'deal_v1.mp4', 'node_modules', 'qa', 'vars.json']) assert.ok(!out.files.some(f => f === no || f.startsWith(no + '/')), 'copied ' + no);
  assert.equal(out.tj.kind, 'hyperframes'); assert.equal(out.tj.fields.find(f => f.id === 'title').default, 'Big Deal'); assert.equal(out.tj.fields.find(f => f.id === 'title').maxChars, 32);
  assert.equal(out.again, 409);
  assert.deepEqual(out.listed, { source: 'workspace', ok: true });
});
