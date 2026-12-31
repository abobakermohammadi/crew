import assert from 'node:assert/strict';
import { test } from 'node:test';
import { body, stateOf, until, world } from './helpers.mjs';

test('only so many rooms run at once, said in words; pausing one makes room', async (t) => {
  const w = world(t);
  const hold = (args) => new Promise((_, no) => args.signal.addEventListener('abort', () => no(Object.assign(new Error('Stopped'), { code: 'stopped' }))));
  const rooms = w.engine({ harnesses: ['claude', 'codex'], run: hold }, { atOnce: 1 });
  const a = (await rooms.create(body({ requestId: 'req-atonce-a', title: 'One' }))).room.id;
  const b = (await rooms.create(body({ requestId: 'req-atonce-b', title: 'Two' }))).room.id;
  await rooms.control(a, { do: 'start' });
  await assert.rejects(async () => rooms.control(b, { do: 'start' }), /"One" is already running\. This Mac can run 1 room at once/);
  await rooms.control(a, { do: 'pause' });
  await rooms.control(b, { do: 'start' });
  await until(async () => ['running', 'asking'].includes(await stateOf(rooms, b)));
});
