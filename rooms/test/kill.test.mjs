import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fakeRunner, oneRound, sh, until, world } from './helpers.mjs';

test('the gateway is really killed mid-build: the same round carries on', async (t) => {
  const w = world(t);
  const child = fork(path.join(import.meta.dirname, 'crash-child.mjs'), [w.tmp, w.repo], { stdio: 'ignore' });
  await new Promise((resolve, reject) => (child.once('message', resolve), child.once('exit', () => reject(new Error('the child ended')))));
  // w1 is finished and written down; w2 is half way.
  child.removeAllListeners('exit');
  const gone = new Promise((r) => child.once('exit', r));
  child.kill('SIGKILL');
  await gone;

  const runner = fakeRunner(oneRound());
  const rooms = w.engine(runner);
  const { id } = (await rooms.list()).rooms[0];
  await rooms.tick();
  await until(async () => (await rooms.read(id)).room.state === 'asking');
  assert.deepEqual(runner.of('work').map((c) => c.member.id), ['w2']);
  const r = await rooms.read(id);
  assert.equal(r.room.round, 1);
  assert.ok(r.tasks.every((x) => x.state === 'done'));
  assert.deepEqual(sh(w.repo, 'ls-tree', '--name-only', `crew/room-${id}`).split('\n'), ['app.txt', 'half.txt', 'w1.txt', 'w2.txt']);
});
