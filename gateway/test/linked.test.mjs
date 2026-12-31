import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLogins } from '../projects/logins.mjs';
import { discover, orcaRoot } from '../projects/linked.mjs';

// Fake Orca homes, built the way Orca builds them: marked, with sessions linked to the Mac's.
function setup() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-linked-')));
  const dir = path.join(home, 'crew');
  fs.mkdirSync(path.join(home, '.codex', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'model = "x"\n');
  const add = (id, { marker = true } = {}) => {
    const folder = path.join(orcaRoot(home), id, 'home');
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (marker) fs.writeFileSync(path.join(folder, '.orca-managed-home'), id);
    fs.writeFileSync(path.join(folder, 'auth.json'), 'SECRET');
    fs.writeFileSync(path.join(folder, 'config.toml'), 'theirs');
    fs.symlinkSync(path.join(home, '.codex', 'sessions'), path.join(folder, 'sessions'));
    return folder;
  };
  const snapshot = (folder) => fs.readdirSync(folder).sort().map((n) => {
    const p = path.join(folder, n);
    const s = fs.lstatSync(p);
    return `${n}:${s.isSymbolicLink() ? fs.readlinkSync(p) : fs.readFileSync(p, 'utf8')}`;
  });
  return { home, dir, add, snapshot, close: () => fs.rmSync(home, { recursive: true, force: true }) };
}
const list = {
  systemDefault: { email: 'mac@example.com' },
  accounts: [{ id: 'account-one', email: 'one@example.com' }, { id: 'account-same', email: 'mac@example.com' }],
};

test('only marked folders inside Orca; the Mac first; the same account once; never touched', async () => {
  const t = setup();
  try {
    assert.deepEqual(discover(t.home), [], 'nothing changes without Orca');
    const one = t.add('account-one');
    t.add('account-same');
    t.add('account-unmarked', { marker: false });
    const outside = path.join(t.home, 'elsewhere');
    fs.mkdirSync(path.join(outside, 'home'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'home', '.orca-managed-home'), 'x');
    fs.symlinkSync(outside, path.join(orcaRoot(t.home), 'account-outside'));
    assert.deepEqual(discover(t.home).map((a) => [a.source, a.orcaId]), [['mac', undefined], ['orca', 'account-one'], ['orca', 'account-same']]);

    let running = list;
    const make = () => createLogins({ home: t.home, dir: t.dir, env: { CREW_METERS: 'off' }, resolveCli: () => null, orcaList: async () => running });
    const logins = make();
    await logins.sync();
    const seen = logins.status().accounts;
    assert.deepEqual(seen.map((a) => [a.source, a.label]), [['mac', 'mac…@example.com'], ['orca', 'one…@example.com']]);
    running = null;
    assert.deepEqual(make().status().accounts.map((a) => a.label), seen.map((a) => a.label), 'also with Orca closed');
    assert.ok(!fs.readFileSync(path.join(t.dir, 'logins.json'), 'utf8').includes('one@example.com'), 'no whole address is kept');

    // Used as CODEX_HOME and never touched: no copies, no sign-out, no removal.
    const before = t.snapshot(one);
    const id = seen[1].id;
    assert.equal(await logins.launch(id, (env) => env.CODEX_HOME), one);
    assert.deepEqual(t.snapshot(one), before);
    await assert.rejects(logins.remove(id, true), /Managed by Orca/);
    await assert.rejects(logins.add({ tool: 'codex', id }), /Managed by Orca|not installed/);
    logins.rename(id, { name: 'Work' });
    logins.setDefault({ tool: 'codex', account: id });
    assert.equal(logins.pick('codex'), id);
    assert.equal(logins.status().accounts[1].label, 'Work');
    logins.setDefault({ tool: 'codex', account: 'auto' });
    logins.hide(id, true);
    assert.deepEqual([logins.status().accounts.length, logins.status().hidden.map((a) => a.label)], [1, ['Work']]);
    logins.hide(id, false);

    // A chat on the shared history goes on with any of them, without anything being written.
    const session = '11111111-2222-3333-4444-555555555555';
    const day = path.join(t.home, '.codex', 'sessions', '2026');
    fs.mkdirSync(day, { recursive: true });
    fs.writeFileSync(path.join(day, `rollout-${session}.jsonl`), '{}\n');
    assert.equal(logins.follow('codex', session), undefined, 'the normal login until the owner chooses');
    logins.setDefault({ tool: 'codex', account: id, chat: session });
    const use = logins.follow('codex', session);
    assert.equal(await logins.launch(use.account, (env) => env.CODEX_HOME, use), one);
    assert.deepEqual(t.snapshot(one), before);
    assert.equal(fs.readdirSync(day).length, 1);

    // A folder that is no longer Orca's own is not used.
    fs.rmSync(path.join(one, '.orca-managed-home'));
    assert.ok(!logins.status().accounts.some((a) => a.id === id));
  } finally {
    t.close();
  }
});

test('a home with the newer marker of Orca counts too, any other name does not', async () => {
  const { orcaHome } = await import('../projects/linked.mjs');
  const root = fs.realpathSync(fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'orca-marker-')));
  for (const [name, marker] of [['aaaaaaaa', '.orca-managed-home-linked'], ['bbbbbbbb', '.orca-managed-home'], ['cccccccc', '.orca-managed']]) {
    fs.mkdirSync(path.join(root, name, 'home'), { recursive: true });
    fs.writeFileSync(path.join(root, name, 'home', marker), '');
  }
  assert.deepEqual(['aaaaaaaa', 'bbbbbbbb', 'cccccccc'].map((n) => !!orcaHome(root, n)), [true, true, false]);
  fs.rmSync(root, { recursive: true, force: true });
});
