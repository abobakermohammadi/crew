import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDevices } from '../devices.mjs';
import { world } from './helpers.mjs';

const req = (header, address = '10.0.0.5') => ({ headers: header ? { 'x-crew-device': header } : {}, socket: { remoteAddress: address } });

test('a device is named by its header or its push registration, and nothing else is told', () => {
  let at = 1000;
  const devices = createDevices(() => at);
  devices.seen(req());
  assert.deepEqual(devices.list().devices, [{ kind: 'device', first: 1000, last: 1000 }]);
  at = 2000;
  devices.registered(req(), 'phone');
  devices.seen(req());
  assert.deepEqual(devices.list().devices.map((d) => d.kind), ['iphone']);
  devices.seen(req('watch/202612311024', '10.0.0.6'));
  devices.seen(req('toaster/1', '10.0.0.7'));
  devices.seen(req('windows/202701010000', '10.0.0.8'));
  assert.ok(devices.list().devices.some((d) => d.kind === 'windows'));
  const list = devices.list().devices;
  assert.ok(list.some((d) => d.kind === 'watch' && d.build === '202612311024'));
  assert.ok(!JSON.stringify(list).includes('10.0.0'));
});

test('the list needs the token, no web page, and this Mac is not on it', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    assert.equal((await w.call('GET', '/v1/devices', { token: 'wrong' })).status, 401);
    assert.equal((await w.call('GET', '/v1/devices', { headers: { Origin: 'https://example.com' } })).status, 403);
    const ok = await w.call('GET', '/v1/devices', { headers: { 'x-crew-device': 'iphone/1' } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.devices, []);
  } finally {
    await w.close();
  }
});

test('a paired phone shows up once it has talked, a wrong token never does', async () => {
  let here = false;
  const w = await world({ brain: false, orca: false, extra: { onThisMac: () => here } });
  try {
    await w.call('GET', '/v1/state', { token: 'wrong', headers: { 'x-crew-device': 'watch/2' } });
    await w.call('GET', '/v1/state', { headers: { 'x-crew-device': 'iphone/1' } });
    here = true;
    const { body } = await w.call('GET', '/v1/devices');
    assert.deepEqual(body.devices.map((d) => d.kind), ['iphone']);
  } finally {
    await w.close();
  }
});

test('an Android phone is named by its header', () => {
  const devices = createDevices(() => 1000);
  devices.seen(req('android/7'));
  assert.deepEqual(devices.list().devices, [{ kind: 'android', build: '7', first: 1000, last: 1000 }]);
});
