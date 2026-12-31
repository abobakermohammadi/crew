// File and folder names for "@": inside the project only, ignored and secret things left out, newest first.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createMentions, MOST } from '../mention.mjs';

const ID = '0123456789abcdef';

function world(t, { git = true } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-mention-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'app');
  fs.mkdirSync(root);
  const put = (rel, data = 'x\n') => {
    const file = path.join(rel.startsWith('/') ? rel : path.join(root, rel));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    return file;
  };
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  const run = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, env, stdio: 'ignore' });
  const at = (file, seconds) => fs.utimesSync(file, seconds, seconds);
  const mentions = createMentions({ home, env });
  const names = async (folder = root, list = mentions) => (await list.list({ folder })).names;
  return { home, root, put, run, at, env, mentions, names };
}

test('names tracked and untracked files and folders, newest first, leaving out what git ignores', async (t) => {
  const w = world(t);
  w.put('.gitignore', 'build/\n*.log\n');
  const readme = w.put('readme.md', '# hi\n');
  const guide = w.put('docs/guide.md', 'guide\n');
  const main = w.put('src/main.js', 'one\n');
  w.run('init', '-q');
  w.run('add', '-A');
  w.run('commit', '-qm', 'a');
  const fresh = w.put('src/fresh.js', 'new\n'); // untracked, not ignored
  w.put('build/out.js');
  w.put('debug.log');
  w.put('.env', 'A=1');
  w.put('.hidden/note.txt');
  w.put('secrets/note.txt');
  w.put('token');
  w.put('credentials.json', '{}');
  w.put('node_modules/pkg/index.js');
  w.put('src/credentials.json', '{}');
  w.at(readme, 1_700_000_100);
  w.at(guide, 1_700_000_200);
  w.at(main, 1_700_000_300);
  w.at(fresh, 1_700_000_400);
  const got = await w.names();
  assert.deepEqual(got, [
    { path: 'src', kind: 'folder' },
    { path: 'src/fresh.js', kind: 'file' },
    { path: 'src/main.js', kind: 'file' },
    { path: 'docs', kind: 'folder' },
    { path: 'docs/guide.md', kind: 'file' },
    { path: 'readme.md', kind: 'file' },
  ]);
  // A project with only the ignored file in a folder never names that folder.
  assert.ok(!got.some((e) => /build|debug\.log|\.env|hidden|secrets|token|credentials|node_modules/.test(e.path)), JSON.stringify(got));
  // Reading times again: the order stays recent-first.
  const again = await w.names();
  assert.deepEqual(again, got);
  // The folder itself is never named.
  assert.ok(!got.some((e) => e.path === 'app' || e.path.startsWith('/')));
});

test('no link leads outside, and a folder that holds home or is home is never listed', async (t) => {
  const w = world(t);
  const outside = path.join(w.home, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'passwd'), 'root\n');
  w.put('.gitignore', 'ignored/\n');
  w.put('real.txt');
  w.run('init', '-q');
  w.run('add', '-A');
  w.run('commit', '-qm', 'a');
  // Links on disk and in the index, to a folder and to a file, inside and out.
  fs.symlinkSync(outside, path.join(w.root, 'out'));
  fs.symlinkSync(path.join(outside, 'passwd'), path.join(w.root, 'pw'));
  fs.symlinkSync(path.join(w.root, 'real.txt'), path.join(w.root, 'alias.txt'));
  w.run('add', 'out', 'pw', 'alias.txt');
  const got = (await w.names()).map((e) => e.path);
  assert.deepEqual(got, ['real.txt']);
  assert.deepEqual(await w.names(w.home), []);
  assert.deepEqual(await w.names(path.dirname(w.home)), []);
  assert.deepEqual(await w.names(path.join(w.root, 'missing')), []);
  assert.deepEqual(await w.names('relative/path'), []);
  assert.deepEqual(await w.names('/'), []);
  // A link swapped in after the name was listed is never sent either.
  const w2 = world(t);
  w2.put('notes/a.txt');
  const mentions = createMentions({ home: w2.home, env: w2.env });
  w2.run('init', '-q');
  w2.run('add', '-A');
  w2.run('commit', '-qm', 'a');
  fs.rmSync(path.join(w2.root, 'notes'), { recursive: true });
  fs.symlinkSync(outside, path.join(w2.root, 'notes'));
  assert.deepEqual(await w2.names(w2.root, mentions), []);
});

test('a folder git does not know is walked, without links, hidden names, secrets or node_modules', async (t) => {
  const w = world(t, { git: false });
  const outside = path.join(w.home, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'key.txt'), 'k\n');
  const a = w.put('notes/a.txt');
  const b = w.put('b.txt');
  w.put('node_modules/pkg/index.js');
  w.put('.hidden');
  w.put('secrets/x.txt');
  w.put('token');
  fs.symlinkSync(outside, path.join(w.root, 'out'));
  fs.symlinkSync(path.join(outside, 'key.txt'), path.join(w.root, 'link.txt'));
  w.at(a, 1_700_000_200);
  w.at(b, 1_700_000_100);
  const got = await w.names();
  assert.deepEqual(got.map((e) => e.path), ['notes', 'notes/a.txt', 'b.txt']);
  assert.deepEqual(got.map((e) => e.kind), ['folder', 'file', 'file']);
});

test('never more than 5000 names, and it says when there are more', async (t) => {
  const w = world(t, { git: false });
  const dir = path.join(w.root, 'many');
  fs.mkdirSync(dir);
  for (let i = 0; i < MOST + 5; i++) fs.writeFileSync(path.join(dir, `f${String(i).padStart(4, '0')}.txt`), '');
  const out = await w.mentions.list({ folder: w.root });
  assert.equal(out.names.length, MOST);
  assert.equal(out.truncated, true);
  assert.equal(new Set(out.names.map((e) => e.path)).size, MOST);
  assert.ok(out.names.every((e) => e.kind === 'file' || e.kind === 'folder'));
});

test('a file name with spaces, dashes and non-Latin letters stays as it is on disk', async (t) => {
  const w = world(t, { git: false });
  for (const rel of ['Übersicht/naïve file.txt', 'a-b_c.d.ts', '日本語/メモ.md']) w.put(rel);
  const got = (await w.names()).map((e) => e.path);
  assert.deepEqual(got.sort(), ['Übersicht', 'Übersicht/naïve file.txt', 'a-b_c.d.ts', '日本語', '日本語/メモ.md'].sort());
});
