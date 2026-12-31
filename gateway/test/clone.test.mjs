import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fillWorktree } from '../projects/clone.mjs';
import { createRoomGit } from '../../rooms/git.mjs';

function repo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-clone-')));
  const main = path.join(root, 'main');
  fs.mkdirSync(path.join(main, 'src'), { recursive: true });
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]).toString();
  const write = (file, text) => (fs.mkdirSync(path.dirname(path.join(main, file)), { recursive: true }), fs.writeFileSync(path.join(main, file), text));
  git(main, 'init', '-q', '-b', 'main');
  write('.gitignore', 'node_modules/\n.env\n.venv/\n');
  write('src/a.txt', 'one\n');
  write('src/b.txt', 'two\n');
  write('run.sh', '#!/bin/sh\n');
  fs.chmodSync(path.join(main, 'run.sh'), 0o755);
  fs.symlinkSync('src/a.txt', path.join(main, 'link'));
  git(main, 'add', '-A');
  git(main, 'commit', '-qm', 'first');
  write('node_modules/pkg/index.js', 'module');
  fs.symlinkSync(path.join(main, 'src'), path.join(main, 'node_modules', 'self'));
  write('.env', 'SECRET=1');
  write('.venv/x', 'venv');
  write('src/b.txt', 'changed here, not committed\n');
  write('untracked.txt', 'mine');
  return { root, main, git, close: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

test('a clean copy at the commit, with node_modules, without secrets, and never a way back to the original', async () => {
  const t = repo();
  try {
    const dir = path.join(t.root, 'copy');
    t.git(t.main, 'worktree', 'add', '-q', '--no-checkout', '-b', 'crew/x', dir, 'main');
    const done = await fillWorktree({ main: t.main, dir });
    assert.equal(t.git(dir, 'status', '--porcelain'), '');
    assert.equal(read(dir, 'src', 'b.txt'), 'two\n', 'uncommitted work does not travel');
    for (const absent of ['.env', '.venv', 'untracked.txt']) assert.ok(!fs.existsSync(path.join(dir, absent)), absent);
    assert.ok(fs.statSync(path.join(dir, 'run.sh')).mode & 0o100);
    assert.equal(fs.readlinkSync(path.join(dir, 'link')), 'src/a.txt');
    fs.appendFileSync(path.join(dir, 'src', 'a.txt'), 'more');
    assert.equal(read(t.main, 'src', 'a.txt'), 'one\n');
    if (process.platform === 'darwin') {
      assert.ok(done.cloned >= 3);
      assert.equal(fs.readlinkSync(path.join(dir, 'node_modules', 'self')), path.join(dir, 'src'));
      fs.appendFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'more');
      assert.equal(read(t.main, 'node_modules', 'pkg', 'index.js'), 'module');
    }
  } finally {
    t.close();
  }
});

test('without cloning it is an ordinary checkout; .env only with the owner’s yes; rooms too', async () => {
  const t = repo();
  try {
    const plain = path.join(t.root, 'plain');
    t.git(t.main, 'worktree', 'add', '-q', '--no-checkout', '-b', 'crew/p', plain, 'main');
    const done = await fillWorktree({ main: t.main, dir: plain, platform: 'linux' });
    assert.deepEqual([done.cloned, done.folders], [0, []]);
    assert.equal(t.git(plain, 'status', '--porcelain'), '');
    if (process.platform === 'darwin') {
      const yes = path.join(t.root, 'yes');
      t.git(t.main, 'worktree', 'add', '-q', '--no-checkout', '-b', 'crew/y', yes, 'main');
      await fillWorktree({ main: t.main, dir: yes, secrets: true });
      assert.equal(read(yes, '.env'), 'SECRET=1');
    }
    const wt = await createRoomGit({}).addWorktree(t.main, path.join(t.root, 'room'), 'crew/room-a-t1', t.git(t.main, 'rev-parse', 'HEAD').trim());
    assert.equal(t.git(wt.dir, 'status', '--porcelain'), '');
    assert.equal(read(wt.dir, 'src', 'a.txt'), 'one\n');
  } finally {
    t.close();
  }
});
