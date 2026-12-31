// Invented folders only: no real account, no Orca, no tool is started.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createLogins } from '../projects/logins.mjs';

function world(t, more = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home'), dir = path.join(tmp, 'crew');
  const orca = path.join(home, 'Library/Application Support/orca/codex-accounts/invented-one/home');
  const put = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));
  put(path.join(orca, '.orca-managed-home'), '');
  put(path.join(orca, 'auth.json'), 'INVENTED-SECRET');
  put(path.join(orca, 'notes/a.txt'), 'hello');
  put(path.join(home, '.codex/sessions/2027/rollout-chat-0001.jsonl'), '{}\n');
  fs.symlinkSync(path.join(home, '.codex/sessions'), path.join(orca, 'sessions'));
  const state = { open: false, used: false };
  const logins = createLogins({ home, dir, env: { CREW_METERS: 'off' }, resolveCli: () => null, orcaOpen: async () => state.open, inUse: async () => state.used, ...more });
  const listed = () => JSON.parse(fs.readFileSync(path.join(dir, 'logins.json'), 'utf8'));
  return { home, dir, orca, logins, state, listed, id: logins.list().find((a) => a.source === 'orca').id };
}
const snapshot = (folder) => fs.readdirSync(folder, { recursive: true }).sort().join();

test('plan names no path or address; move copies, switches once, leaves Orca as it was', async (t) => {
  const w = world(t);
  const plan = await w.logins.adoption.plan();
  assert.equal(plan.accounts[0].files, 2);
  assert.equal(plan.accounts[0].can, true);
  assert.match(plan.note, /do not use this account in Orca/);
  assert.ok(!/orca\/codex|auth\.json|INVENTED|@|\/Users|adopt-/.test(JSON.stringify(plan)));
  const before = snapshot(w.orca);
  await assert.rejects(w.logins.adoption.move({ account: w.id }), /Confirm/);
  assert.deepEqual(await w.logins.adoption.move({ account: w.id, confirm: true }), { ok: true });
  assert.equal(snapshot(w.orca), before);
  const [made] = w.listed().accounts;
  const folder = path.join(w.dir, 'logins', made.dir);
  assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(folder, 'auth.json')).size, 15);
  assert.ok(!fs.existsSync(path.join(folder, 'sessions')), 'a link is not copied');
  const mine = w.logins.list().filter((a) => a.id === w.id);
  assert.equal(mine.length, 1);
  assert.ok(mine[0].adopted && !mine[0].source);
  assert.deepEqual(await w.logins.adoption.move({ account: w.id, confirm: true }), { ok: true, already: true });
  assert.equal(w.listed().accounts.length, 1);
  // Its earlier chat goes on from the folder Orca shared it from.
  let at;
  await w.logins.launch(w.id, (env) => (at = env.CODEX_HOME), { session: 'chat-0001', from: w.id });
  assert.ok(fs.existsSync(path.join(at, 'sessions/2027/rollout-chat-0001.jsonl')));
  // Orca's folder gone for good: the account and the Mac's login are still there.
  fs.rmSync(path.join(w.home, 'Library'), { recursive: true });
  assert.equal(w.logins.list().length, 2);
});

test('refused while Orca is open or a chat runs; a failed copy leaves the old link', async (t) => {
  let fail = false;
  const w = world(t, { copyTree: async (from, to) => { if (fail) { fs.writeFileSync(path.join(to, 'half'), 'x'); throw new Error(`disk ${from}`); } } });
  w.state.open = true;
  assert.equal((await w.logins.adoption.plan()).accounts[0].why, 'Quit Orca first.');
  await assert.rejects(w.logins.adoption.move({ account: w.id, confirm: true }), /Orca is open/);
  w.state.open = false;
  w.state.used = true;
  await assert.rejects(w.logins.adoption.move({ account: w.id, confirm: true }), /running/);
  w.state.used = false;
  // A copy that left files out, then one that broke off.
  await assert.rejects(w.logins.adoption.move({ account: w.id, confirm: true }), /does not match/);
  fail = true;
  await assert.rejects(w.logins.adoption.move({ account: w.id, confirm: true }), (e) => /did not finish/.test(e.message) && !e.message.includes(w.home));
  assert.deepEqual(fs.readdirSync(path.join(w.dir, 'logins')).filter((n) => n.startsWith('codex-')), []);
  assert.equal(w.logins.list().find((a) => a.id === w.id).source, 'orca');
});

test('a same-size rename during the copy cannot switch to a stale file tree', async t => {
  const w = world(t, { copyTree: async (from, to) => {
    fs.writeFileSync(path.join(to, 'auth.json'), 'x'.repeat(15));
    fs.mkdirSync(path.join(to, 'notes'));
    fs.writeFileSync(path.join(to, 'notes/a.txt'), 'hello');
    fs.renameSync(path.join(from, 'notes/a.txt'), path.join(from, 'notes/b.txt'));
  } });
  await assert.rejects(w.logins.adoption.move({ account: w.id, confirm: true }), /does not match/);
  assert.equal(w.logins.list().find(a => a.id === w.id).source, 'orca');
});
