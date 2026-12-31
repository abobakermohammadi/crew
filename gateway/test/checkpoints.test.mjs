import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCheckpoints } from '../checkpoints.mjs';

test('a turn is undone and redone; the owner index, HEAD, branches, stashes and later edits stay', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-undo-')));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]).toString();
  const write = (f, t) => fs.writeFileSync(path.join(repo, f), t);
  const read = (f) => fs.readFileSync(path.join(repo, f), 'utf8');
  try {
    git('init', '-q', '-b', 'main');
    write('a', 'a0'); write('b', 'b0'); write('gone', 'g0'); write('.gitignore', 'secret\n');
    git('add', '-A'); git('commit', '-qm', 'one');
    write('a', 'stashed'); git('stash', '-q');
    write('a', 'a1 owner'); write('b', 'b staged'); git('add', 'b'); write('secret', 's0');
    const mine = () => [git('rev-parse', 'HEAD'), git('diff', '--cached'), git('stash', 'list'), git('branch')];
    const before = mine();
    const points = createCheckpoints({ dir: root, everyMs: 20 });
    let over = false;
    await points.before({ agent: 'x', cwd: repo, text: 'change  things', done: async () => over });
    write('a', 'a2 agent'); write('new', 'n'); fs.rmSync(path.join(repo, 'gone')); write('b', 'b agent'); write('secret', 's agent');
    over = true;
    await new Promise((r) => setTimeout(r, 600));
    write('b', 'b owner later');

    const seen = await points.look({ agent: 'x', text: 'change things' });
    assert.deepEqual(seen.files.map((f) => [f.path, f.action]).sort(), [['a', 'restore'], ['gone', 'bring back'], ['new', 'remove']]);
    assert.deepEqual(seen.kept, ['b']);
    const done = await points.undo({ agent: 'x', turn: seen.turn });
    assert.deepEqual([read('a'), read('b'), read('gone'), fs.existsSync(path.join(repo, 'new')), read('secret')], ['a1 owner', 'b owner later', 'g0', false, 's agent']);
    assert.deepEqual(mine(), before);
    await points.undo({ agent: 'x', turn: done.undo });
    assert.deepEqual([read('a'), read('new'), fs.existsSync(path.join(repo, 'gone'))], ['a2 agent', 'n', false]);
    assert.deepEqual(mine(), before);
    await assert.rejects(points.undo({ agent: 'other', turn: seen.turn }), { status: 404 });
    assert.equal(await points.before({ agent: 'x', cwd: root, text: 't', done: async () => true }), null, 'no git, no entry');
    points.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a turn that starts slowly is not over yet; huge new files and an old lock do no harm', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-points-'));
  const root = path.join(dir, 'p');
  const run = (...a) => execFileSync('git', a, { cwd: root, stdio: 'pipe' });
  const wait = async (ok) => { for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 25)); };
  fs.mkdirSync(root);
  try {
    run('init', '-q');
    fs.writeFileSync(path.join(root, 'a.txt'), 'one');
    run('add', '.');
    run('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x');
    const points = createCheckpoints({ dir, everyMs: 40 });
    let looks = 0;
    // Idle for the first looks, then busy, then really done.
    const id = await points.before({ agent: 'a', cwd: root, text: 'slow', done: async () => { looks += 1; if (looks === 4) fs.writeFileSync(path.join(root, 'a.txt'), 'two'); return looks < 3 || looks > 5; } });
    assert.ok(id);
    let look;
    await wait(async () => (look = await points.look({ agent: 'a', text: 'slow' })).available);
    assert.deepEqual(look.files.map((f) => f.path), ['a.txt']);
    fs.closeSync(fs.openSync(path.join(root, 'film.mov'), 'w'));
    fs.truncateSync(path.join(root, 'film.mov'), 300 * 1024 * 1024);
    assert.equal(await points.before({ agent: 'a', cwd: root, text: 'film', done: async () => true }), null);
    fs.rmSync(path.join(root, 'film.mov'));
    const mine = fs.readdirSync(path.join(root, '.git')).find((f) => f.startsWith('crew-index-'));
    const lock = path.join(root, '.git', `${mine}.lock`);
    fs.writeFileSync(lock, '');
    fs.utimesSync(lock, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
    assert.ok(await points.before({ agent: 'a', cwd: root, text: 'after a crash', done: async () => true }));
    points.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
