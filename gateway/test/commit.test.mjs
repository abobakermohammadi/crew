import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCheckpoints } from '../checkpoints.mjs';
import { commit, plan } from '../commit.mjs';

test('commit takes only the chosen files and no secret; a turn shows what it changed', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-commit-')));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', ['-C', repo, ...a]).toString();
  const write = (f, t) => fs.writeFileSync(path.join(repo, f), t);
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  try {
    git('init', '-q', '-b', 'main');
    write('a', 'one\n'); write('staged', 's0\n');
    git('add', '-A'); execFileSync('git', ['-C', repo, 'commit', '-qm', 'first'], { env });
    write('staged', 's1\n'); git('add', 'staged');
    const points = createCheckpoints({ dir: root, everyMs: 20 });
    let over = false;
    await points.before({ agent: 'x', cwd: repo, text: 'go', done: async () => over });
    write('a', 'two\n'); write('new', 'n\n'); write('.env', 'X=1'); write('leak', `key sk-ant-api03-${'a'.repeat(90)}\n`);
    over = true;
    let turn;
    for (let i = 0; i < 100 && !turn; i++) {
      await new Promise((r) => setTimeout(r, 100));
      [turn] = await points.turns('x');
    }
    assert.equal(turn.text, 'go');
    const seen = await points.diff('x', turn.id);
    assert.deepEqual(seen.files.find((f) => f.path === 'a').diff, [{ sign: '-', text: 'one' }, { sign: '+', text: 'two' }]);
    assert.ok(seen.files.find((f) => f.path === '.env').why);

    const p = await plan(repo, env);
    assert.deepEqual(p.files.filter((f) => f.why).map((f) => f.path).sort(), ['.env', 'leak']);
    assert.match(p.message, /^Change /);
    await assert.rejects(commit(repo, { message: 'm', files: ['a', 'leak'] }, env), /leak holds/);
    await assert.rejects(commit(repo, { message: 'm', files: ['../x'] }, env), /meanwhile/);
    const done = await commit(repo, { message: 'the work', files: ['a', 'new'] }, env);
    assert.equal(done.files, 2);
    assert.deepEqual(git('show', '--name-only', '--format=%s', 'HEAD').split('\n').filter(Boolean), ['the work', 'a', 'new']);
    assert.match(git('diff', '--cached', '--name-only'), /staged/);
    points.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a key deep inside a new file, also a picture, is still found', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-commit-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const key = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
  const noise = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7919) % 256));
  fs.writeFileSync(path.join(dir, 'a.png'), Buffer.concat([noise, Buffer.from(`\n${key}\n`), noise]));
  fs.writeFileSync(path.join(dir, 'b.png'), noise);
  fs.writeFileSync(path.join(dir, 'c.txt'), `grün\nüber ${key}\n`);
  const { files } = await plan(dir);
  assert.deepEqual(files.map((f) => [f.path, f.why]), [['a.png', 'holds a GitHub token'], ['b.png', undefined], ['c.txt', 'holds a GitHub token']]);
});

function changed(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-commit-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir }).toString();
  const write = text => fs.writeFileSync(path.join(dir, 'a'), text);
  git('init', '-q');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  write('original');
  git('add', 'a');
  git('commit', '-qm', 'initial');
  return { dir, git, write, save: () => commit(dir, { files: ['a'], message: 'test' }) };
}

test('a file an agent staged and then changed again is committed as it is now', async t => {
  const { git, write, save } = changed(t);
  write('only in the index');
  git('add', 'a');
  write('working copy');
  await save();
  assert.equal(git('show', 'HEAD:a'), 'working copy');
});

test('a staged deletion with a new file by the same name cannot skip the checks', async t => {
  const { git, write, save } = changed(t);
  git('rm', '-q', 'a');
  write('sk-' + 'X'.repeat(40));
  await assert.rejects(save(), { status: 409 });
  assert.equal(git('show', 'HEAD:a'), 'original');
});

test('added content that looks like a patch header is checked too', async t => {
  const { write, save } = changed(t);
  write('++ sk-' + 'X'.repeat(40));
  await assert.rejects(save(), { status: 409 });
});

test('selecting a deleted file cannot also commit the directory replacing it', async t => {
  const { dir, save } = changed(t);
  fs.unlinkSync(path.join(dir, 'a'));
  fs.mkdirSync(path.join(dir, 'a'));
  fs.writeFileSync(path.join(dir, 'a', 'other'), 'not chosen');
  await assert.rejects(save(), { status: 409 });
});
