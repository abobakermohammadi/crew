import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { world, until, sleep } from './helpers.mjs';
import { clientFrame, phone } from './screen-client.mjs';
import { OP } from '../ws.mjs';
import { createHelper } from '../../windows/helper.mjs';
import { fakePC, picture } from '../../windows/test/fake-pc.mjs';
import { exchange, identity, shortCode } from '../../windows/screen-seal.mjs';
import { describe, removeViewer } from '../screen-viewers.mjs';

const route = '/v1/screen/windows';
async function rig(t, control = true) {
  const w = await world({ brain: false, orca: false });
  const { config, port } = w.app;
  const viewer = identity();
  const screen = { key: identity().key, viewers: [{ pub: viewer.pub, control }] };
  const pc = fakePC();
  const logs = [];
  const helper = createHelper({ home: w.home, env: {}, log: (l) => logs.push(l), nativeScreen: pc.native,
    timing: { wait: 1, screenMs: 50 }, listProcesses: async () => '', config: { name: 'Desk PC', screen,
      urls: ['https://127.0.0.1:' + port], token: config.machineToken, fp: config.fp } });
  t.after(async () => { helper.stop(); await w.close(); });
  await helper.start();
  const ticket = () => w.call('POST', route + '/ticket', { body: { machine: 'Desk PC', mode: 'control', maxSide: 9999 } });
  const open = (key, headers) => new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, path: route, ca: config.tls.cert, servername: 'localhost', agent: false,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), 'X-Crew-Token': config.token, 'X-Crew-Ticket': key, ...headers } });
    req.on('upgrade', (_, socket, head) => resolve(phone(socket, head)));
    req.on('response', (r) => { r.resume(); resolve(r.statusCode); });
    req.on('error', reject);
    req.end();
  });
  async function connect() {
    const { body } = await ticket();
    const c = await open(body.ticket);
    const start = await until(() => c.text[0]);
    assert.equal(start.mode, control ? 'control' : 'view');
    const e = exchange(viewer, start.mode);
    c.send(e.hello);
    const reply = await until(() => c.text[1]);
    assert.equal(reply.pub, identity(screen.key).pub);
    const session = e.agree(reply);
    assert.ok(session.verify(reply.sig));
    assert.ok(pc.launches === pc.closed);
    c.send({ t: 'e3', sig: session.sig });
    c.read = async () => {
      const b = await until(() => c.binary.shift());
      const plain = session.output.open(b, 8);
      if (b[1] === 4) return JSON.parse(plain);
      assert.deepEqual(plain.subarray(1, 8), b.subarray(1, 8));
      return plain;
    };
    c.input = (m) => {
      const json = Buffer.from(JSON.stringify(m));
      const padded = Buffer.alloc(256);
      padded.writeUInt32BE(json.length);
      json.copy(padded, 4);
      const packet = clientFrame(OP.binary, session.input.seal(Buffer.from([3]), padded));
      c.raw(packet);
      return packet;
    };
    return c;
  }
  return { w, viewer, pc, logs, ticket, open, connect, helper, screen };
}

test('paired Windows screen over pinned TLS: one viewer, JPEG patches, ACK, monitor switch, release on disconnect', async (t) => {
  const { w, pc, logs, connect, ticket } = await rig(t);
  const status = await w.call('GET', route + '/status');
  assert.deepEqual(status.body.machines, [{ machine: 'Desk PC', connected: true, view: true, control: true, busy: false }]);
  const c = await connect();
  assert.equal((await ticket()).status, 409);
  const ready = await c.read();
  assert.equal(ready.control, true);
  assert.equal(ready.displays.length, 2);
  assert.equal(pc.maxSide, 1920);
  const frame = await c.read();
  assert.deepEqual(frame.subarray(8), picture(true).subarray(8));
  c.input({ t: 'paste', text: 'TOO_EARLY' });
  c.send({ t: 'ack', seq: 1 });
  c.input({ t: 'click', x: 0.5, y: 0.5, b: 'left' });
  const patch = await c.read();
  assert.deepEqual(patch.subarray(8), picture(false).subarray(8));
  c.input({ t: 'paste', text: 'PRIVATE_FAKE_INPUT' });
  await until(() => pc.inputs === 2);
  c.input({ t: 'display', id: 1 });
  assert.equal((await c.read()).id, 1);
  c.send({ t: 'ack', seq: 2 });
  assert.equal((await c.read())[1], 1);
  c.socket.destroy();
  await until(() => pc.closed);
  assert.doesNotMatch(logs.join(' '), /PRIVATE_FAKE_INPUT|\/9j\//);
});

test('browser, machine credential, spent ticket, plaintext and unenrolled viewer cannot start capture', async (t) => {
  const { w, pc, ticket, open } = await rig(t);
  assert.equal((await w.call('GET', route + '/status', { token: w.app.config.machineToken })).status, 401);
  const { body } = await ticket();
  assert.equal(await open(body.ticket, { Origin: 'https://example.com' }), 403);
  const c = await open(body.ticket);
  assert.equal(await open(body.ticket), 403);
  await until(() => c.text[0]);
  c.send(exchange(identity(), 'control').hello);
  await until(() => c.closed);
  const next = await open((await ticket()).body.ticket);
  await until(() => next.text[0]);
  next.send({ t: 'key', key: 'return' });
  await until(() => next.closed);
  assert.equal(pc.launches, 0);
});

test('apps register public keys with the owner token; only the PC machine token may list them', async (t) => {
  const { w, viewer } = await rig(t);
  const add = (body, extra) => w.call('POST', route + '/viewer', { body, ...extra });
  const list = (extra) => w.call('GET', route + '/viewers', extra);
  const added = await add({ pub: viewer.pub, name: 'My <iPhone>' });
  assert.equal(added.body.code, shortCode(viewer.pub));
  await add({ pub: viewer.pub, name: 'My <iPhone>' });
  assert.equal((await add({ pub: Buffer.alloc(65, 4).toString('base64') })).status, 400);
  assert.equal((await add({ pub: viewer.pub }, { token: w.app.config.machineToken })).status, 401);
  assert.equal((await list()).status, 401);
  const machine = { token: null, headers: { 'X-Crew-Machine-Token': w.app.config.machineToken } };
  assert.deepEqual((await list(machine)).body.viewers, [{ pub: viewer.pub, name: 'My iPhone' }]);
});

test('a removal on the Mac reaches the PC, shows as waiting until then, and cannot be undone by the app', async (t) => {
  const { w, viewer, connect, helper, screen } = await rig(t);
  const { dir } = w.app.config;
  const add = () => w.call('POST', route + '/viewer', { body: { pub: viewer.pub, name: 'iPhone' } });
  const rows = () => JSON.parse(fs.readFileSync(path.join(dir, 'screen-viewers.json'), 'utf8'));
  await add();
  await until(() => rows()[0].on.includes('Desk PC'));
  const c = await connect();
  await c.read();
  assert.equal(removeViewer(dir, shortCode(viewer.pub)), 1);
  assert.match(describe(rows()[0]), /removed, waiting for Desk PC/);
  await until(() => c.closed);
  await until(() => !rows()[0].on.length);
  assert.match(describe(rows()[0]), /removed$/);
  assert.deepEqual(screen.viewers, [{ pub: viewer.pub, control: true }]); // the record it started from
  assert.equal((await add()).body.removed, true);
  const machine = { token: null, headers: { 'X-Crew-Machine-Token': w.app.config.machineToken } };
  assert.deepEqual((await w.call('GET', route + '/viewers', machine)).body.viewers, []);
  assert.equal((await w.call('POST', route + '/viewers', { body: { name: 'x', trusted: [] } })).status, 401);
  helper.stop();
});

test('view never injects, replay closes, lock and secure desktop clear the session with fixed messages', async (t) => {
  const { pc, connect } = await rig(t, false);
  const c = await connect();
  assert.equal((await c.read()).control, false);
  await c.read();
  const frame = c.input({ t: 'key', key: 'return' });
  c.raw(frame);
  await until(() => pc.closed);
  assert.equal(pc.inputs, 0);
  await until(() => c.closed);
  for (const code of ['locked', 'admin', 'stopped']) {
    const next = await connect();
    await next.read();
    await next.read();
    pc.state(code);
    const error = await next.read();
    assert.equal(error.code, code);
    assert.match(error.message, /locked|admin prompt|Stop/);
    await until(() => next.closed);
  }
});

test('helper exit closes the viewer', async (t) => {
  const { helper, connect } = await rig(t);
  const c = await connect();
  await c.read();
  helper.stop();
  await until(() => c.closed);
});
