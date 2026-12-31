import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createSetup } from '../setup.mjs';

test('what is there and signed in; an installer only on request, its end said plainly', async () => {
  const there = new Set(['codex']);
  const started = [];
  let child;
  const setup = createSetup({
    env: {}, home: '/home/x', platform: 'win32', free: () => 1e9,
    resolveCli: () => (id) => (there.has(id) ? { cmd: id, pre: [] } : null),
    run: async () => ({ ok: true, stdout: '' }),
    start: (cmd, args) => {
      started.push(args.at(-1));
      child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: 1 });
      return child;
    },
  });
  const first = await setup.status();
  assert.deepEqual(first.tools.map((t) => [t.id, t.installed, t.signedIn]), [['claude', false, undefined], ['codex', true, true], ['agy', false, undefined]]);
  assert.equal(started.length, 0);
  assert.equal((await setup.change({ do: 'install', tool: 'claude' })).job.state, 'installing');
  assert.match(started[0], /irm https:\/\/claude\.ai\/install\.ps1 \| iex/);
  await assert.rejects(setup.change({ do: 'install', tool: 'agy' }), /still being installed/);
  child.stdout.emit('data', 'Could not resolve /home/x/thing\n');
  child.emit('close', 1);
  const after = await setup.status();
  assert.equal(after.job.state, 'failed');
  assert.match(after.job.line, /~\/thing.*try again/);
  await assert.rejects(setup.change({ do: 'install', tool: 'rm' }), /Which tool/);
});

test('the welcome page gets an error if the sign-in tool cannot launch', async () => {
  const setup = createSetup({ env: {}, home: '.', resolveCli: () => () => ({ cmd: 'fake' }),
    start: () => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('error', Error('missing')));
      return child;
    } });
  await assert.rejects(setup.change({ do: 'open', tool: 'agy' }), /Try again/);
});
