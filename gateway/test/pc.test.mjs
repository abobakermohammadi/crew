// Invented folders only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createPc } from '../pc.mjs';

test('only the named caches are cleaned, on a confirm, never through a link', async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const local = path.join(tmp, 'Local');
  const put = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
  const cached = put(path.join(local, 'npm-cache/a/b.tgz'), 'x'.repeat(100));
  const precious = put(path.join(tmp, 'documents/keep.txt'), 'mine');
  fs.symlinkSync(path.join(tmp, 'documents'), path.join(local, 'npm-cache/link'), 'junction');
  const fresh = put(path.join(local, 'Temp/new.tmp'), 'n');
  const old = put(path.join(local, 'Temp/old.tmp'), 'oo');
  fs.utimesSync(old, new Date(0), new Date(0));
  const opened = [];
  let restarts = 0;
  const pc = createPc({ env: { LOCALAPPDATA: local }, home: tmp, config: { dir: tmp, token: 't'.repeat(43), fp: 'ab'.repeat(32), port: 3300 }, folderOf: async (id) => (id === 'p' ? tmp : null), restart: () => restarts++, start: (cmd, args, o) => (opened.push([args, o.cwd, cmd]), { once(event, cb) { if (event === 'spawn') cb(); } }) });
  const { items } = pc.preview();
  assert.deepEqual(items.map((i) => [i.id, i.bytes]), [['npm', 100], ['temp', 2]]);
  assert.throws(() => pc.clean({ ids: ['npm'] }), /confirm/);
  assert.throws(() => pc.clean({ ids: ['documents'], confirm: true }), /listed/);
  assert.equal(pc.clean({ ids: ['npm', 'temp'], confirm: true }).freed, 102);
  assert.ok(!fs.existsSync(cached) && !fs.existsSync(old) && fs.existsSync(fresh) && fs.existsSync(precious));
  await pc.terminal('p');
  assert.equal(opened[0][1], tmp);
  assert.ok(path.win32.isAbsolute(opened[0][2]));
  assert.match(opened[0][2], /powershell.exe$/i);
  assert.ok(!opened[0][0].join(' ').includes(tmp));
  await assert.rejects(pc.terminal('x'), /not on this PC/);
  assert.deepEqual(pc.network(), { on: false });
  pc.setNetwork(true);
  const on = pc.network();
  assert.equal(restarts, 1);
  assert.ok(on.problem || (on.link.startsWith('crew://pair?d=') && on.squares.length > 20));
  pc.setNetwork(false);
  assert.deepEqual(pc.network(), { on: false });
});

test('a chat in a plain folder, no git needed; Orca’s account when there is no normal sign-in', async (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plain-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const started = [];
  const pc = createPc({
    env: { PATH: '' }, home, config: { dir: home }, folderOf: async () => null,
    launcher: { plain: async (o) => (started.push(o), { sessionId: 's-1' }) },
    accounts: { list: async () => ({ accounts: [{ id: 'a-1', tool: 'codex', signedIn: true, state: 'ok' }] }), withAccount: (id, start) => start({ CODEX_HOME: id }) },
  });
  assert.deepEqual(await pc.chat({ harness: 'codex', task: 'say hello' }), { ok: true, sessionId: 's-1' });
  assert.equal(started[0].dir, path.join(home, 'Documents', 'Crew'));
  assert.deepEqual(started[0].account, { CODEX_HOME: 'a-1' });
  await pc.chat({ harness: 'claude', task: 'x', folder: home });
  assert.equal(started[1].account, undefined);
  await assert.rejects(pc.chat({ harness: 'claude', task: 'x', folder: 'somewhere' }), /not on this PC/);
  await assert.rejects(pc.chat({ harness: 'claude', task: 'x', mode: 'full' }), /bypass/);
});

test('terminal launch failure reaches the button', async () => {
  const pc = createPc({ env: {}, config: { dir: '.' }, folderOf: async () => '.',
    start: () => ({ once(event, cb) { if (event === 'error') cb(); } }) });
  await assert.rejects(pc.terminal('p'), /Could not open the terminal/);
});
