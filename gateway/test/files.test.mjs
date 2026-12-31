// Project files and chat times, with a throwaway project.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createFollower } from '../transcripts.mjs';
import { openCodeRows } from '../opencode.mjs';
import { createBrowse } from '../projects/browse.mjs';
import { createGit } from '../projects/git.mjs';
import { scenario } from '../projects/test/helpers.mjs';

const ID = '0123456789abcdef';
function project(t, step) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-files-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'app');
  const put = (file, data = 'x\n') => {
    fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    fs.writeFileSync(path.join(home, file), data);
  };
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, env, stdio: 'ignore' });
  put('app/.gitignore', 'build/\n*.log\n');
  put('app/src/main.js', 'one\n');
  put('app/readme.md', '# hi\n');
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'a');
  put('app/src/main.js', 'two\n');
  put('outside/passwd', 'root\n');
  const browse = createBrowse({ folderOf: async (id) => (id === ID ? root : null), git: createGit({ env }), home, step });
  const list = (rel = '', hidden = false) => browse.list({ project: ID, path: rel, hidden });
  const read = (rel) => browse.read({ project: ID, path: rel });
  return { home, root, put, list, read, browse };
}
const status = (n) => (e) => e.status === n;

test('lists folders first, leaves hidden and ignored out, and marks what changed', async (t) => {
  const w = project(t);
  w.put('app/build/out.js');
  w.put('app/debug.log');
  w.put('app/.env', 'A=1');
  const top = await w.list();
  assert.deepEqual(top.entries.map((e) => [e.name, e.kind, !!e.changed]), [['src', 'folder', true], ['readme.md', 'file', false]]);
  assert.deepEqual((await w.list('src')).entries.map((e) => [e.path, e.changed]), [['src/main.js', true]]);
  assert.deepEqual((await w.list('build')).entries, []);
  assert.deepEqual((await w.list('', true)).entries.map((e) => e.name), ['build', 'src', '.env', '.gitignore', 'debug.log', 'readme.md']);
  const text = await w.read('readme.md');
  assert.deepEqual([text.type, text.data.toString()], ['text/plain; charset=utf-8', '# hi\n']);
  for (let i = 0; i < 505; i++) w.put(`app/many/f${i}`);
  const many = await w.list('many');
  assert.deepEqual([many.entries.length, many.truncated], [500, true]);
});

test('secrets are listed but never sent, by name or by what is inside', async (t) => {
  const w = project(t);
  const key = `-----BEGIN ${'PRIVATE'} KEY-----`;
  for (const name of ['.env', '.env.example', 'a.pem', 'AuthKey.p8', 'id_ed25519', 'credentials.json', 'token', 'my-secrets.yaml', '.npmrc', 'secrets/note.txt']) w.put(`app/${name}`);
  w.put('app/notes.txt', `${key}\nabc\n`);
  w.put('app/config.json', '{"client_secret": "abcdefghijkl"}');
  assert.ok((await w.list('', true)).entries.some((e) => e.name === 'a.pem'));
  for (const name of ['.env', '.env.example', 'a.pem', 'AuthKey.p8', 'id_ed25519', 'credentials.json', 'token', 'my-secrets.yaml', '.npmrc', 'secrets/note.txt', 'notes.txt', 'config.json']) {
    await assert.rejects(w.read(name), (e) => e.status === 403 && e.message === 'This file can hold secrets. Open it on your Mac.', name);
  }
  w.put('app/tokens.ts', 'export const space = 4;\n');
  await w.read('tokens.ts');
});

test('no way out: dots, .git, links, hard links, pipes, big and unknown files', async (t) => {
  const w = project(t);
  for (const bad of ['..', '../outside/passwd', 'src/../../outside/passwd', '/etc/passwd', 'src//main.js', '.git/config', '.GIT/config', 'a\0b']) {
    await assert.rejects(w.read(bad), status(400), bad);
  }
  await assert.rejects(w.browse.read({ project: 'ffffffffffffffff', path: 'readme.md' }), status(404));
  fs.symlinkSync(path.join(w.home, 'outside'), path.join(w.root, 'out'));
  fs.symlinkSync(path.join(w.home, 'outside/passwd'), path.join(w.root, 'pw'));
  fs.symlinkSync(path.join(w.root, 'src'), path.join(w.root, 'alias'));
  fs.linkSync(path.join(w.home, 'outside/passwd'), path.join(w.root, 'hard'));
  execFileSync('mkfifo', [path.join(w.root, 'pipe')]);
  for (const bad of ['out/passwd', 'pw', 'alias/main.js', 'pipe', 'src']) await assert.rejects(w.read(bad), status(404), bad);
  await assert.rejects(w.list('out'), status(404));
  await assert.rejects(w.read('hard'), status(403));
  assert.deepEqual((await w.list()).entries.map((e) => e.name), ['src', 'hard', 'readme.md']);
  w.put('app/big.txt', Buffer.alloc((2 << 20) + 1, 97));
  await assert.rejects(w.read('big.txt'), (e) => e.status === 413 && e.size === (2 << 20) + 1);
  w.put('app/blob.bin', Buffer.from([0, 1, 2]));
  await assert.rejects(w.read('blob.bin'), status(415));
  w.put('app/pic.png', Buffer.from('89504e470d0a1a0a00', 'hex'));
  assert.equal((await w.read('pic.png')).type, 'image/png');
});

test('a folder or file swapped for a link between the check and the read gives nothing away', async (t) => {
  let swap = () => {};
  const w = project(t, (name) => swap(name));
  w.put('outside/main.js', 'OUTSIDE\n');
  const toLink = (at, to) => {
    fs.renameSync(at, `${at}.was`);
    fs.symlinkSync(to, at);
  };
  const back = (at) => {
    fs.rmSync(at);
    fs.renameSync(`${at}.was`, at);
  };
  const src = path.join(w.root, 'src');
  swap = (name) => name === 'opening' && toLink(src, path.join(w.home, 'outside'));
  await assert.rejects(w.read('src/main.js'), status(404));
  back(src);
  const file = path.join(src, 'main.js');
  swap = (name) => name === 'opening' && toLink(file, path.join(w.home, 'outside/passwd'));
  await assert.rejects(w.read('src/main.js'), status(404));
  back(file);
  swap = (name) => name === 'listing' && toLink(src, path.join(w.home, 'outside'));
  await assert.rejects(w.list('src'), (e) => e.status === 404 || e.status === 409);
});

scenario('the gateway serves only projects it lists', async (w, c) => {
  const routes = c.projects.routes({});
  const q = (o) => new URLSearchParams(o);
  const id = await c.projectId();
  const found = await routes['GET /v1/files'](null, q({ project: id }));
  assert.deepEqual(found.entries.map((e) => e.name), ['app.js']);
  assert.equal((await routes['GET /v1/file'](null, q({ project: id, path: 'app.js' }))).data.toString(), 'one\n');
  await assert.rejects(routes['GET /v1/files'](null, q({ project: 'ffffffffffffffff' })), status(404));
});

test('a chat row has the time its source wrote, and none when it wrote none', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-at-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, records) => {
    fs.writeFileSync(path.join(dir, name), records.map((r) => JSON.stringify(r)).join('\n') + '\n');
    return path.join(dir, name);
  };
  const iso = '2026-12-30T10:00:00.000Z';
  const claude = createFollower()(write('c.jsonl', [
    { type: 'user', uuid: 'u1', timestamp: iso, message: { content: 'hi' } },
    { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'yo' }] } },
  ])).state.rows;
  assert.deepEqual(claude.map((r) => r.at), [Date.parse(iso), undefined]);
  const codex = createFollower()(write('x.jsonl', [
    { type: 'response_item', timestamp: iso, payload: { type: 'message', role: 'user', content: [{ text: 'hi' }] } },
    { type: 'response_item', timestamp: iso, payload: { type: 'function_call', call_id: 'k', name: 'exec', arguments: '{}' } },
  ])).state.rows;
  assert.deepEqual(codex.map((r) => r.at), [Date.parse(iso), Date.parse(iso)]);
  const open = openCodeRows(write('o.jsonl', [{ type: 'you', part: { text: 'a' } }, { type: 'text', timestamp: 1798621200000, part: { id: 'p', text: 'b' } }]));
  assert.deepEqual(open.map((r) => r.at), [undefined, 1798621200000]);
});
