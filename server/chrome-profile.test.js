import './test-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { launchChrome, makeProfile, dropProfile, liveProfiles, PROFILE_PREFIX } from './chrome-profile.js';

// a fake puppeteer: launch() records its userDataDir, writes a lockfile there like Chrome does, and fails while `fail` > 0
function fakePuppeteer({ fail = 0, withProcess = true } = {}) {
  const calls = [];
  return {
    calls,
    async launch(opts) {
      calls.push(opts);
      fs.writeFileSync(path.join(opts.userDataDir, 'lockfile'), '');
      if (fail-- > 0) throw new Error(`The browser is already running for ${opts.userDataDir}. Use a different \`userDataDir\``);
      const proc = withProcess ? Object.assign(new EventEmitter(), { exitCode: null, killed: false }) : null;
      return { proc, process: () => proc, close: async () => { if (proc) { proc.exitCode = 0; proc.emit('exit', 0); } } };
    },
  };
}
const tmpRoot = () => { const d = path.resolve('.test-tmp', 'chrome-' + randomUUID()); fs.mkdirSync(d, { recursive: true }); return d; };
const settle = () => new Promise(r => setTimeout(r, 50));

test('each launch gets its own profile folder in the temp folder, removed once the browser exits', async () => {
  const tmp = tmpRoot(), pp = fakePuppeteer();
  const [a, b] = [await launchChrome(pp, { headless: true }, { tmp }), await launchChrome(pp, { headless: true }, { tmp })];
  const [da, db] = pp.calls.map(c => c.userDataDir);
  assert.notEqual(da, db);
  for (const d of [da, db]) { assert.ok(path.basename(d).startsWith(`${PROFILE_PREFIX}${process.pid}-`), d); assert.equal(path.dirname(d), tmp); assert.ok(fs.existsSync(d)); }
  assert.equal(pp.calls[0].headless, true, 'the caller\'s options go through');
  await a.close(); await settle();
  assert.equal(fs.existsSync(da), false, 'closed: folder gone'); assert.equal(fs.existsSync(db), true, 'the other browser keeps its own');
  b.proc.emit('exit', null); await settle();   // a crash or a kill removes it too
  assert.equal(fs.existsSync(db), false);
  assert.deepEqual(liveProfiles().filter(d => d.startsWith(tmp)), []);
});

test('a failed start ("already running" from its own lockfile) is tried once more with a fresh folder; both folders go', async () => {
  const tmp = tmpRoot(), logs = [], pp = fakePuppeteer({ fail: 1 });
  const br = await launchChrome(pp, {}, { tmp, log: s => logs.push(s) });
  assert.equal(pp.calls.length, 2); assert.notEqual(pp.calls[0].userDataDir, pp.calls[1].userDataDir);
  assert.equal(fs.existsSync(pp.calls[0].userDataDir), false, 'the failed try left nothing');
  assert.match(logs[0], /did not start .*already running.*fresh profile/);
  await br.close(); await settle();
  assert.deepEqual(fs.readdirSync(tmp), []);
  // two failures: the error comes out, nothing is left behind
  const pp2 = fakePuppeteer({ fail: 2 });
  await assert.rejects(launchChrome(pp2, {}, { tmp }), /already running/);
  assert.equal(pp2.calls.length, 2); assert.deepEqual(fs.readdirSync(tmp), []);
});

test('without a browser process to watch, close() removes the folder; dropping twice is harmless', async () => {
  const tmp = tmpRoot(), pp = fakePuppeteer({ withProcess: false });
  const br = await launchChrome(pp, {}, { tmp }); const d = pp.calls[0].userDataDir;
  assert.ok(fs.existsSync(d)); await br.close(); assert.equal(fs.existsSync(d), false);
  const e = makeProfile({ tmp }); await dropProfile(e); await dropProfile(e); assert.equal(fs.existsSync(e), false);
});

test('a folder Chrome still holds stays tracked and is tried once more later (not forgotten)', async () => {
  const tmp = tmpRoot(), d = makeProfile({ tmp }), rm = fs.promises.rm; let fails = 1, tries = 0;
  fs.promises.rm = async (...a) => { tries++; if (fails-- > 0) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return rm(...a); };
  try {
    await dropProfile(d, { retryMs: 20 });
    assert.ok(fs.existsSync(d)); assert.ok(liveProfiles().includes(d), 'still tracked: the exit hook removes it');
    for (let i = 0; i < 50 && fs.existsSync(d); i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(fs.existsSync(d), false, 'the delayed retry removed it'); assert.equal(liveProfiles().includes(d), false); assert.equal(tries, 2);
  } finally { fs.promises.rm = rm; }
});

test('the film templates give every browser its own profile folder too, and each example equals its template', () => {
  const root = path.resolve(import.meta.dirname, '..');
  for (const [tpl, ex] of [['templates/new-film/render.js', 'examples/hello-film/render.js'], ['templates/hyperframes-film/render.js', 'examples/hello-hyperframes/render.js']]) {
    const s = fs.readFileSync(path.join(root, tpl), 'utf8');
    assert.equal(s, fs.readFileSync(path.join(root, ex), 'utf8'), ex);
    assert.match(s, /fs\.mkdtempSync\(path\.join\(os\.tmpdir\(\), `tl-chrome-\$\{process\.pid\}-`\)\)/, tpl);
    assert.match(s, /userDataDir: dir/, tpl);
    assert.match(s, /proc\.once\('exit', \(\) => dropProfile\(dir\)\)/, tpl);
    assert.match(s, /catch \(e\) \{ dropProfile\(dir\); throw e; \}/, tpl);
    assert.match(s, /if \(n >= 2\) throw e;/, tpl + ': one relaunch');
    assert.doesNotMatch(s.replace(/^\s*\/\/.*$/gm, ''), /puppeteer\.launch\(\{(?![^}]*userDataDir)/, tpl + ': no launch without its own folder');
  }
  for (const f of ['server/hfshot.js', 'server/check.js']) {
    const s = fs.readFileSync(path.join(root, f), 'utf8');
    assert.match(s, /launchChrome\(puppeteer,/, f); assert.doesNotMatch(s, /puppeteer\.launch\(/, f);
  }
});
