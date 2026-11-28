// Brand kits (server/brands.js): the validator, the demo brand copied once, new brands, saving, and tl_check's brand
// rules (server/brand-check.js). Workspace operations run in a child process with their own data and workspace folders.
import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateBrand } from './brands.js';
import { brandCheckItems, hasTag, renderScriptItem } from './brand-check.js';

const DEMO_DIR = path.join(import.meta.dirname, '..', 'brands', 'demo');
const DEMO = JSON.parse(fs.readFileSync(path.join(DEMO_DIR, 'brand.json'), 'utf8'));
const MOD = pathToFileURL(path.join(import.meta.dirname, 'brands.js')).href;

function run(code) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-brands-'));
  const env = { ...process.env, TAKELOOP_DATA_DIR: path.join(tmp, 'data'), TAKELOOP_BASE_DIR: path.join(tmp, 'base'), TAKELOOP_NO_WINDOW: '1' };
  const script = `const b = await import(${JSON.stringify(MOD)}); const fs = await import('node:fs'); const path = await import('node:path'); const out = await (async () => { ${code} })(); console.log(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  try { assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split('\n').pop()); }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

test('the demo brand is valid, with its logo files, and names no real company', () => {
  const v = validateBrand(DEMO, DEMO_DIR);
  assert.deepEqual(v.errors, []); assert.equal(v.ok, true);
  for (const f of [DEMO.logo.file, DEMO.logo.darkFile]) assert.match(fs.readFileSync(path.join(DEMO_DIR, f), 'utf8'), /^<svg /);
  assert.equal(DEMO.name, 'Demo Brand');
});

test('the validator names every problem with its path', () => {
  const v = validateBrand({ colors: { primary: 'blue-ish', text: '#fff' }, fonts: { display: 'Bad<Font>', body: { family: 'Inter', weights: [450] } }, logo: { file: '../x.svg' },
    captionStyle: { position: 'left', size: 2, color: 'nope' }, safeMargins: { top: 0.9, middle: 0.1 }, music: 'yes', forbiddenTags: 'x', extra: 1 }, DEMO_DIR);
  const paths = v.errors.map(e => e.path);
  for (const p of ['name', 'colors.background', 'colors.primary', 'fonts.display', 'fonts.body.weights', 'logo.file', 'captionStyle.position', 'captionStyle.size', 'captionStyle.color', 'safeMargins.top', 'safeMargins.middle', 'music', 'forbiddenTags']) assert.ok(paths.includes(p), 'missing error for ' + p);
  assert.equal(v.ok, false);
  assert.ok(v.warnings.some(w => w.path === 'extra'), 'an unknown key is a warning, kept');
  assert.equal(validateBrand(null).ok, false);
  const missingLogo = validateBrand({ ...DEMO, logo: { file: 'gone.svg' } }, DEMO_DIR);
  assert.ok(missingLogo.errors.some(e => e.path === 'logo.file' && /not found/.test(e.message)));
});

test('the demo brand is copied into the workspace once, never over a folder, never brought back once deleted', () => {
  const out = run(`
    const first = b.ensureBrands(), list1 = b.listBrands().brands.map(x => x.name);
    fs.writeFileSync(path.join(first.dir, 'demo', 'brand.json'), JSON.stringify({ name: 'Changed', colors: { primary: '#000', background: '#000', text: '#fff' } }));
    const again = b.ensureBrands(), kept = JSON.parse(fs.readFileSync(path.join(first.dir, 'demo', 'brand.json'), 'utf8')).name;
    fs.rmSync(path.join(first.dir, 'demo'), { recursive: true });
    const after = b.listBrands().brands.map(x => x.name);
    return { seeded: first.seeded, list1, again: again.seeded, kept, after };`);
  assert.equal(out.seeded, true); assert.deepEqual(out.list1, ['demo']);
  assert.equal(out.again, false); assert.equal(out.kept, 'Changed'); assert.deepEqual(out.after, []);
});

test('new brands copy the demo; names are folder names; saving refuses an invalid brand.json', () => {
  const out = run(`
    const made = b.createBrand('acme-like');
    const codes = [];
    for (const f of [() => b.createBrand('acme-like'), () => b.createBrand('../x'), () => b.saveBrand('acme-like', { name: 'x' }), () => b.getBrand('nope')]) { try { f(); codes.push(null); } catch (e) { codes.push(e.code); } }
    const ok = b.saveBrand('acme-like', { ...made.brand, colors: { ...made.brand.colors, primary: '#ff0000' } });
    return { name: made.name, title: made.brand.name, logo: !!made.logoPath && fs.existsSync(made.logoPath), codes, primary: ok.brand.colors.primary, ok: ok.ok };`);
  assert.equal(out.name, 'acme-like'); assert.equal(out.title, 'Acme Like'); assert.equal(out.logo, true);
  assert.deepEqual(out.codes, [409, 400, 400, 404]);
  assert.equal(out.primary, '#ff0000'); assert.equal(out.ok, true);
});

test('tl_check brand rules: forbidden tags in file names and alt text, pictures that must sit in a plate (heuristic)', () => {
  assert.ok(hasTag('assets/Product_Shot-2.png', 'product-shot')); assert.ok(!hasTag('productshot.png', 'product-shot')); assert.ok(hasTag('A Watermark here', 'watermark'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-brandcheck-'));
  try {
    const film = path.join(root, 'films', 'f'); fs.mkdirSync(path.join(film, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(root, 'brands', 'demo'), { recursive: true }); fs.copyFileSync(path.join(DEMO_DIR, 'brand.json'), path.join(root, 'brands', 'demo', 'brand.json'));
    assert.deepEqual(brandCheckItems({ path: film }, {}), [], 'no brand: no items');
    fs.writeFileSync(path.join(film, 'index.html'), '<div class="plate"><img src="assets/product-shot.png"></div><img alt="logo" src="a.png">');
    let items = brandCheckItems({ path: film }, { brand: 'demo' });
    assert.deepEqual(items.map(i => [i.id, i.status]), [['brand-forbidden', 'pass'], ['brand-plate', 'pass']]);
    fs.writeFileSync(path.join(film, 'assets', 'stock-watermark.jpg'), '');
    fs.writeFileSync(path.join(film, 'index.html'), '<div><img src="assets/product-shot.png" alt="our product"></div><img alt="competitor logo" src="b.png"><div data-plate><div><img src="x.png" data-tags="product-shot"></div></div>');
    items = brandCheckItems({ path: film }, { brand: 'demo' });
    const forb = items.find(i => i.id === 'brand-forbidden'), plate = items.find(i => i.id === 'brand-plate');
    assert.equal(forb.status, 'warn'); assert.match(forb.detail, /stock-watermark\.jpg/); assert.match(forb.detail, /competitor logo/);
    assert.equal(plate.status, 'warn'); assert.match(plate.detail, /1 picture /); assert.match(plate.detail, /assets\/product-shot\.png/);
    const missing = brandCheckItems({ path: film }, { brand: 'other' });
    assert.equal(missing[0].status, 'warn'); assert.match(missing[0].detail, /no brands\/other\/brand\.json/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('tl_check warns when a branded or template film has its own render script from before brand kits', () => {
  const film = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-brandrender-'));
  try {
    assert.equal(renderScriptItem({ path: film }, { brand: 'demo' }), null, 'no render script: TakeLoop renders it with its template');
    fs.writeFileSync(path.join(film, 'render.js'), 'const CH = 60; // chunks');
    assert.equal(renderScriptItem({ path: film }, {}), null, 'no brand, no template: nothing to say');
    assert.equal(renderScriptItem({ path: film }, { brand: 'demo' }).status, 'warn');
    fs.copyFileSync(new URL('../templates/hyperframes-film/render.js', import.meta.url), path.join(film, 'render.js'));
    assert.equal(renderScriptItem({ path: film }, { template: 'promo-offer' }), null, 'the current template script reads them');
  } finally { fs.rmSync(film, { recursive: true, force: true }); }
});
