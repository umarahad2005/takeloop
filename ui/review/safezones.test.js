import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseAspect, sameAspect, validateZones, platformsFor, zonesFor, defaultPick, pickForShape, overlapArea, toFractions, textHits, prefKey, zoneThresholds, OUTSIDE } from './safezones.js';

const data = JSON.parse(fs.readFileSync(new URL('../safezones/zones.json', import.meta.url), 'utf8'));

test('zones.json: valid, the contract platforms, every rectangle inside the frame, marked approximate', () => {
  assert.deepEqual(validateZones(data), []);
  for (const id of ['ig-reels', 'ig-stories', 'ig-feed-4x5', 'tiktok', 'yt-shorts', 'fb-reels', 'yt-16x9']) assert.ok(data.platforms.some(p => p.id === id), id);
  assert.match(data.note, /approximate/i);
  for (const p of data.platforms) { assert.match(p.note || '', /approximate/i, p.id); assert.ok(p.unsafe.length, p.id); }
});

test('validateZones reports broken data instead of throwing', () => {
  assert.equal(validateZones(null).length, 1);
  const bad = { version: 1, platforms: [{ id: 'a', label: 'A', aspect: '9:16', unsafe: [{ label: 'x', x: 0.5, y: 0, w: 0.6, h: 0.1 }] }, { id: 'a', label: 'B', aspect: 'wide', unsafe: [] }] };
  const out = validateZones(bad);
  assert.ok(out.some(s => /unsafe\[0\]/.test(s)) && out.some(s => /aspect/.test(s)));
});

test('aspect parsing and the film-shape filter (3 % tolerance)', () => {
  assert.equal(parseAspect('9:16'), 9 / 16); assert.equal(parseAspect('16x9'), 16 / 9); assert.equal(parseAspect('4/5'), 0.8);
  assert.equal(parseAspect('x'), null); assert.equal(parseAspect('0:9'), null);
  assert.ok(sameAspect(1080 / 1920, 9 / 16)); assert.ok(sameAspect(1080 / 1916, 9 / 16)); assert.ok(!sameAspect(1, 9 / 16));
  const v = platformsFor(data, 1080, 1920);
  assert.deepEqual(v.match.map(p => p.id).sort(), ['fb-reels', 'ig-reels', 'ig-stories', 'tiktok', 'yt-shorts']);
  assert.deepEqual(platformsFor(data, 1920, 1080).match.map(p => p.id), ['yt-16x9']);
  assert.deepEqual(platformsFor(data, 1080, 1350).match.map(p => p.id), ['ig-feed-4x5']);
  assert.deepEqual(platformsFor(data, 1080, 1080).match.map(p => p.id), ['ig-feed-1x1']);
  assert.equal(platformsFor(data, 1000, 700).match.length, 0);
  assert.equal(platformsFor(data, 0, 0).other.length, data.platforms.length);
});

test('zonesFor: one platform, "all" of the film shape, nothing', () => {
  const one = zonesFor(data, 'tiktok', 1080, 1920);
  assert.equal(one.length, data.platforms.find(p => p.id === 'tiktok').unsafe.length);
  assert.ok(one.every(z => z.platform === 'TikTok'));
  const all = zonesFor(data, 'all', 1080, 1920);
  assert.equal(new Set(all.map(z => z.platform)).size, 5);
  assert.deepEqual(zonesFor(data, 'all', 1000, 700), []);
  assert.deepEqual(zonesFor(data, null, 1080, 1920), []);
  assert.deepEqual(zonesFor(data, 'nope', 1080, 1920), []);
});

test('defaultPick keeps a remembered choice, else the first platform of the film shape', () => {
  assert.equal(defaultPick(data, 1080, 1920, null), 'ig-reels');
  assert.equal(defaultPick(data, 1080, 1920, 'tiktok'), 'tiktok');
  assert.equal(defaultPick(data, 1080, 1920, 'all'), 'all');
  assert.equal(defaultPick(data, 1000, 700, 'all'), null);
  assert.equal(defaultPick(data, 1920, 1080, 'gone'), 'yt-16x9');
  assert.equal(defaultPick(data, 1920, 1080, 'tiktok'), 'tiktok');   // another shape, picked on purpose
  assert.equal(prefKey('abc'), 'vh-sz-abc');
});

test('pickForShape: a pick is kept per frame shape, never stretched onto a format of another shape', () => {
  const saved = { on: true, picks: { '1920x1080': 'yt-16x9' } };
  assert.equal(pickForShape(data, 1920, 1080, saved), 'yt-16x9');
  assert.equal(pickForShape(data, 1080, 1920, saved), platformsFor(data, 1080, 1920).match[0].id);   // the first 9:16 platform
  assert.equal(pickForShape(data, 1080, 1080, saved), 'ig-feed-1x1');
  assert.equal(pickForShape(data, 1080, 1920, { picks: { '1080x1920': 'tiktok', '1920x1080': 'yt-16x9' } }), 'tiktok');
  // a choice saved before shapes were kept (one film shape): still used
  assert.equal(pickForShape(data, 1080, 1920, { on: true, pick: 'tiktok' }), 'tiktok');
  assert.equal(pickForShape(data, 1080, 1920, {}), 'ig-reels');
});

test('geometry: overlap and composition px → fractions', () => {
  assert.equal(overlapArea({ x: 0, y: 0, w: 0.5, h: 0.5 }, { x: 0.25, y: 0.25, w: 1, h: 1 }), 0.0625);
  assert.equal(overlapArea({ x: 0, y: 0, w: 0.2, h: 0.2 }, { x: 0.2, y: 0, w: 0.2, h: 0.2 }), 0);   // touching edges
  assert.deepEqual(toFractions({ left: 108, top: 1536, width: 540, height: 192 }, { left: 0, top: 0, width: 1080, height: 1920 }), { x: 0.1, y: 0.8, w: 0.5, h: 0.1 });
  assert.deepEqual(toFractions({ left: 110, top: 20, width: 100, height: 50 }, { left: 10, top: 20, width: 1000, height: 500 }), { x: 0.1, y: 0, w: 0.1, h: 0.1 });
});

test('textHits: a line in the caption band warns, a line in the middle or barely touching does not', () => {
  const zones = zonesFor(data, 'ig-reels', 1080, 1920);
  const line = (y, h = 0.04) => ({ x: 0.2, y, w: 0.5, h });
  const texts = [
    { text: 'middle', box: line(0.45), rects: [line(0.45)] },
    { text: 'bottom', box: line(0.85), rects: [line(0.85)] },
    { text: 'edge', box: line(0.751), rects: [line(0.751)] },   // 0.751..0.791: 1 % of its height under 0.79
    { text: 'two lines', box: { x: 0.2, y: 0.6, w: 0.5, h: 0.3 }, rects: [line(0.6), line(0.86)] },
  ];
  const hits = textHits(texts, zones);
  assert.deepEqual(hits.map(h => h.text), ['bottom', 'two lines']);
  assert.deepEqual(hits[0].zones, ['account + caption + audio']);
  const all = textHits([texts[1]], zonesFor(data, 'all', 1080, 1920));
  assert.ok(all[0].zones.length >= 4 && all[0].zones.every(z => z.includes(': ')));   // "all": the platform is named
  assert.deepEqual(textHits([{ text: 'empty', box: { x: 0, y: 0.9, w: 0, h: 0 } }], zones), []);
});

test('one rule with tl_check: the badge counts from zones.json warnAt; text partly outside the frame is badged too', () => {
  assert.deepEqual(zoneThresholds(data), { warnAt: 0.1, failAt: 0.5 });
  assert.deepEqual(zoneThresholds({}), { warnAt: 0.1, failAt: 0.5 });
  assert.deepEqual(zoneThresholds({ warnAt: 0.6, failAt: 0.5 }), { warnAt: 0.1, failAt: 0.5 });
  assert.ok(validateZones({ ...data, warnAt: 2 }).some(s => /warnAt/.test(s)));
  assert.ok(validateZones({ ...data, warnAt: 0.6, failAt: 0.5 }).some(s => /failAt/.test(s)));
  const zones = zonesFor(data, 'ig-reels', 1080, 1920);
  const r = (y, h) => ({ x: 0.2, y, w: 0.5, h });
  // 0.78..0.80: 50 % under the band from 0.79 → badged; 0.785..0.795 … 7 % (0.7535..0.7935: 3.5/40 ≈ 9 %) → not at 0.1
  assert.equal(textHits([{ text: 'nine', box: r(0.7535, 0.04), rects: [r(0.7535, 0.04)] }], zones, zoneThresholds(data).warnAt).length, 0);
  assert.equal(textHits([{ text: 'nine', box: r(0.7535, 0.04), rects: [r(0.7535, 0.04)] }], zones, 0.05).length, 1);
  const off = { x: 0.9, y: 0.3, w: 0.2, h: 0.04 };
  assert.deepEqual(textHits([{ text: 'off', box: off, rects: [off] }], zones).map(h => h.zones), [[OUTSIDE]]);
});
