import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { allowed, shown, thisMachine } from '../plugin-hooks.mjs';

const req = (address, headers = {}) => ({ headers, socket: { remoteAddress: address } });
const mac = req('127.0.0.1'), phone = req('10.0.0.5');

test('a paired device may look, connect, remove and switch on; the rest stays on the Mac', () => {
  for (const action of [undefined, 'connect', 'cancel', 'disconnect', 'dismiss', 'agent', 'everywhere', 'add']) {
    assert.doesNotThrow(() => allowed(phone, action));
  }
  for (const action of ['always', 'forget', 'antigravity', 'project', 'chat', 'room', 'undefined', '__proto__']) {
    assert.throws(() => allowed(phone, action), { status: 403 });
    assert.doesNotThrow(() => allowed(mac, action));
  }
});

test('a web page never gets in, and the phone is not told about the Mac settings file', () => {
  for (const r of [mac, phone]) assert.throws(() => allowed(req(r.socket.remoteAddress, { origin: 'https://x.example' })), { status: 403 });
  const view = { plugins: [], agyFile: '/x', agyChange: '{}' };
  assert.deepEqual(shown(phone, view), { plugins: [] });
  assert.equal(shown(mac, view), view);
});

test('an agent on this Mac cannot pass as the phone by using the network address', () => {
  assert.equal(thisMachine(mac), true);
  assert.equal(thisMachine(phone), false);
  const own = Object.values(os.networkInterfaces()).flat().find((n) => n && !n.internal);
  if (own) assert.equal(thisMachine(req(own.address)), true);
});
