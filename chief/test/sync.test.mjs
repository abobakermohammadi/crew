// Temporary local repos only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createSync } from '../sync.mjs';
import { chief, config, texts, tmp, write } from './helpers.mjs';

function setup() {
  const root = tmp();
  const remote = path.join(root, 'remote.git');
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', remote]);
  let time = Date.now();
  const now = () => time;
  const mac = createSync({ remote, dir: path.join(root, 'mac'), machine: 'mac', primary: true, now });
  const pc = createSync({ remote, dir: path.join(root, 'pc'), machine: 'pc', now });
  return { root, mac, pc, later: (ms) => (time += ms) };
}

test('two machines claim one job: exactly one wins', async () => {
  const { mac, pc, later } = setup();
  const job = await mac.addJob('write the report');
  await pc.pull();
  assert.equal(await pc.claim(job.id), false, 'the PC waits while the Mac is fresh');
  later(6 * 60_000);
  const won = await Promise.all([mac.claim(job.id), pc.claim(job.id)]);
  assert.equal(won.filter(Boolean).length, 1);
  await mac.pull();
  await pc.pull();
  assert.deepEqual(mac.jobs()[0].lease, pc.jobs()[0].lease);
  later(16 * 60_000);
  const loser = won[0] ? pc : mac;
  assert.equal(await loser.claim(job.id), true, 'a lease that ran out can be taken');
  assert.equal(await loser.done(job.id), true);
  assert.equal(await (won[0] ? mac : pc).claim(job.id), false);
});

test('memory, secrets and strangers never get committed', async () => {
  const { mac, root } = setup();
  await mac.ready();
  write(path.join(root, 'mac'), 'chief/memory/mem_1.md', 'likes boats');
  await assert.rejects(mac.save(), /does not belong/);
  fs.rmSync(path.join(root, 'mac', 'chief/memory/mem_1.md'));
  write(path.join(root, 'mac'), 'chief/jobs/job_2.json', 'key sk-ant-api03-abcdefghijklmnopqrstuvwx');
  await assert.rejects(mac.save(), /secret/);
  fs.rmSync(path.join(root, 'mac', 'chief/jobs/job_2.json'));
  write(path.join(root, 'mac'), 'chief/conversation.jsonl', 'raw chat');
  await assert.rejects(mac.save(), /does not belong/);
});

test('the vault scanner can veto a commit', async () => {
  const { root } = setup();
  write(root, 'scan.py', 'import sys; sys.exit(1)');
  const s = createSync({ remote: path.join(root, 'remote.git'), dir: path.join(root, 'x'), machine: 'mac', scanner: path.join(root, 'scan.py') });
  await s.ready();
  write(path.join(root, 'x'), 'chief/jobs/job_1.json', 'fine text');
  await assert.rejects(s.save(), /secret scan/);
});

test('two Chiefs never share what they learned', async () => {
  const { root } = setup();
  const make = (name) => chief({ conf: config({ machine: name, sync: { remote: path.join(root, 'remote.git') } }) }).c;
  const mac = make('mac'), pc = make('pc');
  await mac.say('remember the gym opens at six');
  await pc.say('help');
  await pc.say('forget about gym opens');
  const said = texts((await pc.chat({ limit: 20 })).messages);
  assert.match(said, /nothing like that saved/);
  assert.equal(mac.memory.list().items.length, 1);
  assert.equal(pc.memory.list().items.length, 0);
  assert.equal(fs.existsSync(path.join(root, 'remote.git', 'refs', 'heads', 'main')), false);
  assert.ok(!/Could not/.test(said), said);
});

test('a folder Chief did not make is left alone', async () => {
  const root = tmp();
  write(root, 'vault/notes.md', 'mine');
  await assert.rejects(createSync({ remote: root, dir: path.join(root, 'vault'), machine: 'mac' }).pull(), /left alone/);
});
