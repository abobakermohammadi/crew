import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { tray } from '../tray.mjs';

test('the icon hears how many need you and what finished, and can open the window', async (t) => {
  const said = [];
  const child = Object.assign(new EventEmitter(), { stdin: { writable: true, write: (l) => said.push(JSON.parse(l)), on() {}, end() {} }, stdout: new EventEmitter() });
  const states = [
    { agents: [{ id: 'a', title: 'Offline reading', state: 'working' }], approvals: [] },
    { agents: [{ id: 'a', title: 'Offline reading', state: 'waiting' }], approvals: [{ id: 'x', agentId: 'a', detail: 'SECRET command' }] },
  ];
  let opened = 0;
  const stop = tray({ read: async () => states.shift() ?? Promise.reject(), open: () => opened++, env: { SystemRoot: 'C:\\Windows' }, start: () => child, every: 10 });
  t.after(stop);
  await sleep(80);
  assert.deepEqual(said, [{ count: 0 }, { title: 'Offline reading', text: 'Needs your answer' }, { count: 1 }]);
  assert.ok(!JSON.stringify(said).includes('SECRET'));
  child.stdout.emit('data', 'open\r\n');
  assert.equal(opened, 1);
});
