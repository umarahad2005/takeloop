import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { projectRoot, sessionFilmsDir, withSessionRoot, inSessionRoot, sessionRootOf, sessionInto, ensureSessionFilms } from './session-dir.js';

const R = path.parse(process.cwd()).root;              // C:\ or /
const P = (...s) => path.join(R, ...s);
const has = set => f => set.has(path.resolve(f));

test('session-dir: the project folder is the nearest repo above the session folder, else the folder itself', () => {
  const exists = has(new Set([P('work', 'app', '.git')]));
  assert.equal(projectRoot(P('work', 'app', 'src', 'ui'), { exists }), P('work', 'app'));
  assert.equal(projectRoot(P('work', 'app'), { exists }), P('work', 'app'));
  assert.equal(projectRoot(P('loose', 'notes'), { exists }), P('loose', 'notes'));
});

test('session-dir: films go in <project>/videos; refused folders and the workspace keep the workspace', () => {
  const exists = has(new Set([P('work', 'app', '.git'), P('home', 'me', '.git')]));
  const refuse = d => (path.resolve(d) === P('home', 'me') ? 'the home folder' : path.resolve(d) === R ? 'a drive root' : null);
  const ws = P('home', 'me', 'Documents', 'TakeLoop');
  assert.deepEqual(sessionFilmsDir(P('work', 'app', 'src'), { exists, refuse, workspace: ws }), { dir: P('work', 'app', 'videos'), root: P('work', 'app') });
  assert.equal(sessionFilmsDir(P('home', 'me'), { exists, refuse, workspace: ws }).dir, null);
  // a dotfiles repo in the home folder: the session folder itself is used instead
  assert.deepEqual(sessionFilmsDir(P('home', 'me', 'proj'), { exists, refuse, workspace: ws }), { dir: P('home', 'me', 'proj', 'videos'), root: P('home', 'me', 'proj') });
  assert.equal(sessionFilmsDir(P('home', 'me', 'Documents', 'TakeLoop', 'films', 'x'), { exists, refuse, workspace: ws }).dir, null);
  assert.equal(sessionFilmsDir(R, { exists, refuse }).dir, null);
  assert.equal(sessionFilmsDir('relative/path', { exists, refuse }).dir, null);
  assert.equal(sessionFilmsDir(P('work', 'app'), { exists, refuse, location: 'workspace' }).dir, null);
  assert.equal(sessionFilmsDir(P('work', 'app'), { exists, refuse, folder: 'films' }).dir, P('work', 'app', 'films'));
});

test('session-dir: the session folder becomes a session container root that covers older project roots inside it', () => {
  const dir = P('work', 'app', 'videos');
  const roots = [{ path: P('ws', 'films'), type: 'container', enabled: true }, { path: path.join(dir, 'old-film'), type: 'project', enabled: true }];
  const { roots: next, changed } = withSessionRoot(roots, dir);
  assert.equal(changed, true);
  assert.deepEqual(next, [roots[0], { path: dir, type: 'container', enabled: true, session: true }]);
  assert.equal(withSessionRoot(next, dir).changed, false);
  assert.equal(inSessionRoot(path.join(dir, 'f', 'f_v1.mp4'), next), true);
  assert.equal(inSessionRoot(P('ws', 'films', 'f', 'f_v1.mp4'), next), false);
  assert.equal(sessionRootOf(path.join(dir, 'f'), next), dir);
  assert.equal(sessionInto(dir, next), dir);
  assert.equal(sessionInto(null, next), null);
  assert.throws(() => sessionInto(P('ws', 'films'), next), /session films folder/);
  assert.throws(() => sessionInto(P('anywhere'), next), e => e.code === 400);
});

test('session-dir: ensureSessionFilms makes the folder, saves the root once and rescans', async () => {
  let cfg = { roots: [{ path: P('ws', 'films'), type: 'container', enabled: true }] }, saved = 0, scans = 0;
  const made = [];
  const deps = { config: () => cfg, saveConfig: p => { saved++; cfg = { ...cfg, ...p }; }, refuse: () => null, workspace: P('ws'),
    rescan: async () => { scans++; }, mkdir: d => made.push(d), exists: has(new Set([P('work', 'app', '.git')])) };
  const r = await ensureSessionFilms(P('work', 'app', 'src'), deps);
  assert.deepEqual(r, { session: true, dir: P('work', 'app', 'videos'), root: P('work', 'app'), added: true });
  assert.deepEqual(made, [P('work', 'app', 'videos')]);
  assert.equal((await ensureSessionFilms(P('work', 'app'), deps)).added, false);
  assert.equal(saved, 1); assert.equal(scans, 1);
  cfg.filmsLocation = 'workspace';
  assert.equal((await ensureSessionFilms(P('work', 'app'), deps)).session, false);
});
