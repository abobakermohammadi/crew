import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { REST_AWAKE_MS } from '../awake.mjs';
import { fakeRunner, gate, oneRound, start, stateOf, until, world } from './helpers.mjs';

const proposal = () => ({ say: 'Ready', nodes: [{ id: 'ui', kind: 'screen', title: 'Home', owner: 'w1' }] });

function fakeCaffeinate() {
  const spawns = [];
  const spawnImpl = (cmd, args) => {
    const c = Object.assign(new EventEmitter(), {
      cmd, args, killed: false, unref() {},
      kill(sig) { this.killed = sig || true; this.emit('exit', 0, sig); },
    });
    spawns.push(c);
    return c;
  };
  return { spawns, keepAwake: { spawnImpl, platform: 'darwin', binary: '/bin/sh' } };
}

test('keep awake: caffeinate -s starts after Go, survives short rest, ends after 30 min rest or done, and GET says what holds it', async (t) => {
  const w = world(t);
  const { spawns, keepAwake } = fakeCaffeinate();
  const workGate = gate();
  let holdWork = true;
  const runner = fakeRunner({
    outline: proposal,
    ...oneRound({ work: async (a, good) => (holdWork && (await workGate.wait(a.signal)), good(a)) }),
  });
  let health = { diskFree: 50 * 1024 ** 3, battery: 80, charging: true };
  const rooms = w.engine(runner, { planning: true, keepAwake, health: { get: async () => health }, restMs: 10 * 60_000 });
  const id = await start(rooms);
  await until(async () => (await stateOf(rooms, id)) === 'ready');

  // Before Go: caffeinate not running
  assert.equal(spawns.length, 0);
  let r = await rooms.read(id);
  assert.deepEqual(r.room.keepAwake, { active: false, by: null, why: 'Before Go' });

  // After Go and running: caffeinate -s -w <pid> starts and GET reports it
  await rooms.go(id, { rev: r.rev });
  await until(() => runner.of('work').length === 1);
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].cmd, '/bin/sh');
  assert.deepEqual(spawns[0].args, ['-s', '-w', String(process.pid)]);
  assert.equal(spawns[0].killed, false);
  r = await rooms.read(id);
  assert.equal(r.room.keepAwake.active, true);
  assert.equal(r.room.keepAwake.by, 'caffeinate -s');
  assert.match(r.room.keepAwake.why, /Running after Go/);
  assert.equal((await rooms.list()).rooms[0].keepAwake.by, 'caffeinate -s');

  // Rest <= 30 min: still held
  await rooms.control(id, { do: 'pause' });
  assert.equal(spawns[0].killed, 'SIGTERM');
  health = { diskFree: 1024 ** 3, battery: 80, charging: true }; // low disk -> restMs = 10 min (< 30 min)
  await rooms.control(id, { do: 'resume' });
  await until(async () => (await stateOf(rooms, id)) === 'resting');
  assert.equal(spawns.length, 2);
  assert.equal(spawns[1].killed, false);
  assert.equal((await rooms.read(id)).room.keepAwake.active, true);
  assert.match((await rooms.read(id)).room.keepAwake.why, /Resting under 30/);

  // Resting longer than 30 min ends caffeinate
  w.clock += REST_AWAKE_MS + 1000;
  await rooms.tick();
  assert.equal(spawns[1].killed, 'SIGTERM');
  assert.equal((await rooms.read(id)).room.keepAwake.active, false);
  assert.match((await rooms.read(id)).room.keepAwake.why, /longer than 30/);

  // Resume on AC power -> caffeinate starts again; when done -> ends
  health = { diskFree: 50 * 1024 ** 3, battery: 80, charging: true };
  w.clock += 20 * 60_000;
  holdWork = false;
  workGate.open();
  await rooms.tick();
  await until(() => spawns.length === 3);
  await rooms.control(id, { do: 'done' });
  await until(async () => (await stateOf(rooms, id)) === 'done');
  assert.equal(spawns[2].killed, 'SIGTERM');
  assert.equal((await rooms.read(id)).room.keepAwake.active, false);
  assert.equal((await rooms.read(id)).room.keepAwake.why, 'Room is done');
});

test('battery below 30% puts a running room to rest until plugged in or charged', async (t) => {
  const w = world(t);
  const { spawns, keepAwake } = fakeCaffeinate();
  let health = { diskFree: 50 * 1024 ** 3, battery: 80, charging: false };
  const runner = fakeRunner({ outline: proposal, ...oneRound(), customer: () => ({ say: 'ok' }) });
  const rooms = w.engine(runner, { planning: true, keepAwake, health: { get: async () => health }, restMs: 40 * 60_000 });
  const id = await start(rooms);
  await until(async () => (await stateOf(rooms, id)) === 'ready');
  health = { diskFree: 50 * 1024 ** 3, battery: 25, charging: false };
  await rooms.go(id, { rev: (await rooms.read(id)).rev });
  await until(async () => (await stateOf(rooms, id)) === 'resting');
  const r = await rooms.read(id);
  assert.match(r.room.restingWhy, /Battery is below 30%/);
  assert.equal(runner.of('work').length, 0);
  // Rest is 40 min (> 30 min), so caffeinate is not held
  assert.ok(spawns.every((s) => s.killed !== false));

  // Plugging in (charging: true) lets it resume on tick even at 25%
  health = { diskFree: 50 * 1024 ** 3, battery: 25, charging: true };
  w.clock += 45 * 60_000;
  await rooms.tick();
  await until(() => runner.of('work').length >= 1);
  assert.equal(spawns.at(-1).killed, false);
});

test('real caffeinate -s spawns and stops cleanly on macOS', { skip: process.platform !== 'darwin' || !fs.existsSync('/usr/bin/caffeinate') }, async (t) => {
  const w = world(t);
  const runner = fakeRunner({ outline: proposal, work: () => new Promise(() => {}) });
  const rooms = w.engine(runner, { planning: true });
  const id = await start(rooms);
  await until(async () => (await stateOf(rooms, id)) === 'ready');
  await rooms.go(id, { rev: (await rooms.read(id)).rev });
  await until(() => runner.of('work').length === 1);
  const r = await rooms.read(id);
  assert.equal(r.room.keepAwake.active, true);
  assert.equal(r.room.keepAwake.by, 'caffeinate -s');
  await rooms.close();
});
