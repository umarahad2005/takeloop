// window.__brand / window.__vars for a film's page (server/filmdata.js): what goes into the HTML, where, and how safely.
import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataHtml, fontsHref, brandCss, brandForPage, findBrandDir, brandFile, filmData, filmBrandName, readVars } from './filmdata.js';
import { formatHtml } from './formats.js';

const DEMO = JSON.parse(fs.readFileSync(new URL('../brands/demo/brand.json', import.meta.url), 'utf8'));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tl-filmdata-'));

test('dataHtml puts the data first in <head> (after a format tag) and the brand styles before </head>', () => {
  const page = '<!doctype html><html><head><script src="gsap.js"></script><style>:root{--brand-primary:#000}</style></head><body></body></html>';
  const withFormat = formatHtml(page, { id: 'reel', w: 1080, h: 1920 });
  const out = dataHtml(withFormat, { brand: brandForPage(DEMO, '/live/abc/__brand/'), vars: { title: 'Hi' } });
  const fmt = out.indexOf('data-takeloop="format"'), data = out.indexOf('data-takeloop="data"'), gsap = out.indexOf('gsap.js'), own = out.indexOf('--brand-primary:#000'), css = out.indexOf('data-takeloop="brand"');
  assert.ok(fmt > 0 && data > fmt && gsap > data, 'format, then data, then the page\'s scripts');
  assert.ok(css > own && css < out.indexOf('</head>'), 'brand variables after the page\'s own defaults');
  assert.match(out, /window\.__vars=\{"title":"Hi"\};window\.__hfVariables=window\.__vars;/);
  assert.match(out, /--brand-primary:#3d5afe/);
  assert.match(out, /--brand-font-display:"Space Grotesk"/);
  assert.match(out, /href="https:\/\/fonts\.googleapis\.com\/css2\?family=Space\+Grotesk:wght@500;700&amp;family=Inter:wght@400;600;700&amp;display=block"/);   // 700: the caption font (Inter)
  assert.match(out, /"url":"\/live\/abc\/__brand\/logo\.svg","darkUrl":"\/live\/abc\/__brand\/logo-dark\.svg"/);
  assert.equal(dataHtml(page, {}), page, 'nothing to add: the page is unchanged');
});

test('user text and brand values cannot break out of the script or the style', () => {
  const out = dataHtml('<head></head>', { vars: { title: '</script><script>alert(1)</script>\u2028' }, brand: { name: 'x', colors: { primary: 'red;}</style><script>', text: '#fff', background: '#000' }, fonts: { display: 'Evil"</style>' } } });
  assert.ok(!out.includes('</script><script>alert'), 'a < in vars is escaped');
  assert.ok(out.includes('\\u003c/script>'));
  const style = out.slice(out.indexOf('</script>') + 9);
  assert.ok(!style.includes('red;}'), 'a colour that is not a colour never reaches the style');
  assert.ok(!/Evil/.test(style), 'a bad font name never reaches the style or the font URL');
  assert.equal(fontsHref({ fonts: { display: 'Evil"</style>' } }), null);
});

test('fontsHref merges weights per family and includes the caption font', () => {
  assert.equal(fontsHref({ fonts: { display: { family: 'Inter', weights: [700] }, body: 'Inter' }, captionStyle: { font: 'Roboto Mono' } }),
    'https://fonts.googleapis.com/css2?family=Inter:wght@400;700&family=Roboto+Mono:wght@400;700&display=block');
  assert.equal(fontsHref({}), null);
  assert.equal(brandCss({ colors: { lightText: '#eee' } }), ':root{--brand-light-text:#eee}');
});

test('findBrandDir: the hub folder, TAKELOOP_BRANDS_DIR, else a brands folder above the film; names never become paths', () => {
  const root = tmp();
  try {
    const film = path.join(root, 'films', 'one'); fs.mkdirSync(film, { recursive: true });
    fs.mkdirSync(path.join(root, 'brands', 'demo'), { recursive: true }); fs.writeFileSync(path.join(root, 'brands', 'demo', 'brand.json'), '{}');
    assert.equal(findBrandDir(film, 'demo', null, {}), path.join(root, 'brands', 'demo'));
    const other = tmp(); fs.mkdirSync(path.join(other, 'demo')); fs.writeFileSync(path.join(other, 'demo', 'brand.json'), '{}');
    assert.equal(findBrandDir(film, 'demo', null, { TAKELOOP_BRANDS_DIR: other }), path.join(other, 'demo'));
    assert.equal(findBrandDir(film, '../brands/demo', null, {}), null);
    assert.equal(findBrandDir(film, 'nope', null, {}), null);
    fs.rmSync(other, { recursive: true, force: true });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('brandFile serves only pictures and fonts inside the brand folder', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'logo.svg'), '<svg/>'); fs.writeFileSync(path.join(dir, 'brand.json'), '{}');
    assert.equal(brandFile(dir, 'logo.svg'), path.join(dir, 'logo.svg'));
    assert.equal(brandFile(dir, 'brand.json'), null);
    assert.equal(brandFile(dir, '../logo.svg'), null);
    assert.equal(brandFile(dir, '..%2F..%2Fx.svg'), null);
    assert.equal(brandFile(dir, 'C:/x.svg'), null);
    assert.equal(brandFile(null, 'logo.svg'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('filmData: vars only for a film with vars.json or a template, the brand only when found', () => {
  const root = tmp();
  try {
    const film = path.join(root, 'films', 'f'); fs.mkdirSync(film, { recursive: true });
    assert.deepEqual(filmData(film, {}, { env: {} }), { brand: null, vars: null, captions: null, brandDir: null });
    assert.deepEqual(filmData(film, { template: 'promo-offer' }, { env: {} }).vars, {});
    fs.writeFileSync(path.join(film, 'vars.json'), '{"title":"A"}');
    fs.mkdirSync(path.join(root, 'brands', 'demo'), { recursive: true }); fs.copyFileSync(new URL('../brands/demo/brand.json', import.meta.url), path.join(root, 'brands', 'demo', 'brand.json'));
    const d = filmData(film, { brand: 'Demo' }, { logoBase: '/x/', env: {} });
    assert.equal(d.brand.name, 'Demo Brand'); assert.equal(d.brand.logo.url, '/x/logo.svg'); assert.deepEqual(d.vars, { title: 'A' });
    assert.equal(filmBrandName({ brand: '../x' }), null);
    fs.writeFileSync(path.join(film, 'vars.json'), '[1]'); assert.deepEqual(readVars(film), {});
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the render templates put the same data into the page as the live preview', () => {
  const hf = fs.readFileSync(new URL('../templates/hyperframes-film/render.js', import.meta.url), 'utf8');
  assert.match(hf, /fd\.dataHtml\(page, DATA\)/);
  assert.match(hf, /rel\.startsWith\('\/__brand\/'\)/);
  const canvas = fs.readFileSync(new URL('../templates/new-film/render.js', import.meta.url), 'utf8');
  assert.match(canvas, /window\.__brand = d\.brand; if \(d\.vars\) window\.__vars = d\.vars; if \(d\.captions\) window\.__captions = d\.captions;/);
  assert.match(canvas, /evaluateOnNewDocument\(data\.captionsJs\)/);
});
