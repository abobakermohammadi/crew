// Screen sharing with a fake helper: nothing is captured and no input is made.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Failure } from '../errors.mjs';
import { plan, readAllow, writeAllow } from '../screen-allow.mjs';
import { attachScreen, handshake, pack, unpacker } from '../screen.mjs';
import { OP, acceptKey } from '../ws.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = check();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(10);
  }
}
const cleanups = [];
after(() => cleanups.forEach((f) => f()));

import { clientFrame, phone } from './screen-client.mjs';

// The fake "Crew Screen.app": connects to the unix socket and records what it is told.
function fakeHelper() {
  const h = { got: [], closed: false };
  h.launch = ({ socketPath, nonce }) => {
    h.got = [];
    h.closed = false;
    h.socketPath = socketPath;
    h.mode = fs.statSync(socketPath).mode & 0o777;
    const s = net.connect(socketPath, () => s.write(pack(1, Buffer.from(JSON.stringify({ t: 'hello', nonce })))));
    h.sealed = [];
    s.on('data', unpacker(1 << 20, (type, body) => (type === 3 ? h.sealed.push(Buffer.from(body)) : h.got.push(JSON.parse(body))), () => s.destroy()));
    s.on('close', () => (h.closed = true));
    s.on('error', () => {});
    h.socket = s;
  };
  h.say = (m) => h.socket.write(pack(1, Buffer.from(JSON.stringify(m))));
  // A sealed envelope as the helper makes it; the gateway reads only the clear header.
  h.video = (seq, key, size, flags = key ? 1 : 0) => {
    const p = Buffer.alloc(16 + size);
    p[0] = 5;
    p[1] = flags;
    p.writeUInt32BE(seq, 4);
    h.socket.write(pack(2, p));
  };
  h.of = (t) => h.got.filter((m) => m.t === t);
  return h;
}

async function rig({ allow = { view: true, control: true }, allowLocal = true, limits, helper = fakeHelper() } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'));
  if (allow) writeAllow(dir, allow);
  const logs = [];
  const server = http.createServer((req, res) => res.end('the gateway'));
  const authorize = (req) => {
    if (req.headers['x-crew-token'] !== 'tok') throw new Failure(401, 'Pair this device with your Mac first.');
  };
  attachScreen(server, { config: { dir, env: {} }, authorize, launch: helper.launch, allowLocal, limits, log: (l) => logs.push(l) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  cleanups.push(() => {
    server.close();
    server.closeAllConnections();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const request = async (method, url, body, token = 'tok', headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { 'x-crew-token': token, ...headers },
      body: body && JSON.stringify(body),
    });
    const raw = await r.text();
    let json;
    try {
      json = JSON.parse(raw);
    } catch {}
    return { status: r.status, json, raw };
  };
  const ticket = async (mode = 'control') => (await request('POST', '/v1/screen/ticket', { mode })).json.ticket;
  const open = (t, { token = 'tok', headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const req = http.request({
        port,
        host: '127.0.0.1',
        path: '/v1/screen',
        headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key, 'x-crew-token': token, 'x-crew-ticket': t, ...headers },
      });
      req.on('upgrade', (res, socket, head) => {
        assert.equal(res.headers['sec-websocket-accept'], acceptKey(key));
        resolve(phone(socket, head));
      });
      req.on('response', (res) => {
        res.resume();
        resolve({ status: res.statusCode });
      });
      req.on('error', reject);
      req.end();
    });
  const connect = async (mode) => {
    const c = await open(await ticket(mode));
    await until(() => helper.of('start').length);
    return c;
  };
  return { dir, server, helper, logs, request, ticket, open, connect };
}

test('the handshake key matches the RFC example', () => {
  assert.equal(acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
});

test('off by default: no ticket, and a loose or broken allow file counts as off', async () => {
  const r = await rig({ allow: null });
  const no = await r.request('POST', '/v1/screen/ticket', { mode: 'view' });
  assert.equal(no.status, 403);
  assert.match(no.json.error, /screen is off/);
  writeAllow(r.dir, { view: true, control: true });
  fs.chmodSync(path.join(r.dir, 'screen.json'), 0o644);
  assert.deepEqual(readAllow(r.dir), { view: false, control: false });
  fs.rmSync(path.join(r.dir, 'screen.json'));
  fs.writeFileSync(path.join(r.dir, 'real'), '{"view":true}', { mode: 0o600 });
  fs.symlinkSync(path.join(r.dir, 'real'), path.join(r.dir, 'screen.json'));
  assert.equal(readAllow(r.dir).view, false);
  assert.deepEqual((await r.request('GET', '/v1/screen/status')).json.view, false);
});

test('screen-allow needs a real terminal, and view and control are separate', () => {
  assert.deepEqual(plan(['on'], { view: false, control: false }), { view: true, control: false });
  assert.deepEqual(plan(['on', 'control'], { view: false, control: false }), { view: true, control: true });
  assert.deepEqual(plan(['off', 'control'], { view: true, control: true }), { view: true, control: false });
  assert.deepEqual(plan(['off'], { view: true, control: true }), { view: false, control: false });
  assert.equal(plan(['yes'], { view: false, control: false }), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = spawnSync(process.execPath, [new URL('../screen-allow.mjs', import.meta.url).pathname, 'on', 'control'], {
    env: { ...process.env, CREW_CONFIG_DIR: dir },
    input: 'allow control\n',
  });
  assert.equal(run.status, 1);
  assert.equal(fs.existsSync(path.join(dir, 'screen.json')), false);
});

test('token, origin, own-machine and ticket rules', async () => {
  const r = await rig();
  assert.equal((await r.request('POST', '/v1/screen/ticket', {}, 'wrong')).status, 401);
  assert.equal((await r.request('POST', '/v1/screen/ticket', {}, 'tok', { origin: 'https://evil.test' })).status, 403);
  assert.equal((await r.request('GET', '/v1/other')).raw, 'the gateway'); // other routes are untouched

  const t = await r.ticket();
  assert.equal((await r.open(t, { token: 'wrong' })).status, 401);
  assert.equal((await r.open('made-up')).status, 403);
  const c = await r.open(t);
  await until(() => r.helper.of('start').length);
  assert.equal((await r.open(t)).status, 403); // one use
  assert.equal((await r.request('POST', '/v1/screen/ticket', {})).status, 409); // one session
  c.send({ t: 'bye' });
  await until(() => c.closed && r.helper.closed);

  const local = await rig({ allowLocal: false });
  assert.equal((await local.request('POST', '/v1/screen/ticket', {})).status, 403);
});

test('a ticket expires', async () => {
  const r = await rig({ limits: { ticketMs: 30 } });
  const t = await r.ticket();
  await sleep(60);
  assert.equal((await r.open(t)).status, 403);
});

test('a session relays sealed bytes untouched, and nothing typed in the clear', async () => {
  const r = await rig();
  const c = await r.connect('control');
  assert.equal(r.helper.mode, 0o600);
  c.send({ t: 'e1', mode: 'view', nonce: 'aaaa', eph: 'bbbb', extra: 1 });
  c.send({ t: 'e3', sig: 'not base64!' });
  c.send({ t: 'text', text: 'typed in the clear' });
  c.send({ t: 'start', control: true });
  c.send({ t: 'e3', sig: 'cccc' });
  await until(() => r.helper.of('e3').length);
  assert.deepEqual(r.helper.of('e1'), [{ t: 'e1', mode: 'view', nonce: 'aaaa', eph: 'bbbb' }]);
  assert.deepEqual(r.helper.of('e3'), [{ t: 'e3', sig: 'cccc' }]);
  assert.equal(r.helper.of('text').length, 0);
  assert.equal(r.helper.of('start').length, 1);

  c.sealed(3, 'hunter2');
  c.sealed(4, 'beat');
  await until(() => r.helper.sealed.length === 2);
  assert.deepEqual(r.helper.sealed.map((b) => b[0]), [3, 4]);
  assert.equal(r.helper.sealed[0].subarray(1).toString(), 'hunter2');

  r.helper.say({ t: 'e2', mode: 'view' });
  r.helper.say({ t: 'ready' }); // only ever sealed
  r.helper.video(0, false, 20, 4);
  r.helper.video(1, true, 20);
  await until(() => c.binary.length === 2 && c.text.length === 1);
  assert.equal(c.text[0].t, 'e2');

  r.helper.say({ t: 'stopped' });
  await until(() => c.closed);
  assert.equal(c.closeCode, 4000);
  assert.match(c.text.at(-1).message, /stopped on the Mac/);
  assert.equal(r.logs.length, 2);
  assert.match(r.logs[1], /^crew: screen session ended after \d+s$/);
  assert.ok(!r.logs.join().includes('hunter2'));
  assert.equal(fs.existsSync(r.helper.socketPath), false);
});

test('turning control or view off takes effect at once', async () => {
  const r = await rig({ limits: { tickMs: 30 } });
  const c = await r.connect('control');
  writeAllow(r.dir, { view: true, control: false });
  await until(() => r.helper.of('viewonly').length);
  writeAllow(r.dir, { view: false, control: false });
  await until(() => c.closed && r.helper.closed);
});

test('adding an iPhone: only while the Mac offers it, and only the first phone', async () => {
  const r = await rig({ allow: null });
  assert.equal((await r.request('GET', '/v1/screen/enrol')).status, 404);
  const file = path.join(r.dir, 'screen-enrol.json');
  fs.writeFileSync(file, JSON.stringify({ commit: 'abcd', expires: Date.now() - 1 }));
  assert.equal((await r.request('GET', '/v1/screen/enrol')).status, 404);
  fs.writeFileSync(file, JSON.stringify({ commit: 'abcd', expires: Date.now() + 60_000 }));
  assert.equal((await r.request('GET', '/v1/screen/enrol', undefined, 'wrong')).status, 401);
  assert.deepEqual((await r.request('GET', '/v1/screen/enrol')).json, { commit: 'abcd' });
  assert.equal((await r.request('POST', '/v1/screen/enrol', { pub: '../x', nonce: 'bbbb' })).status, 400);
  assert.equal((await r.request('POST', '/v1/screen/enrol', { pub: 'aaaa', nonce: 'bbbb' })).status, 200);
  assert.equal((await r.request('POST', '/v1/screen/enrol', { pub: 'cccc', nonce: 'dddd' })).status, 409);
  const saved = path.join(r.dir, 'screen-enrol-phone.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(saved, 'utf8')), { pub: 'aaaa', nonce: 'bbbb' });
  assert.equal(fs.statSync(saved).mode & 0o777, 0o600);
});

test('a slow link drops video until a keyframe instead of queueing it', async () => {
  const r = await rig({ limits: { inflight: 100 } });
  const c = await r.connect('view');
  r.helper.video(1, true, 200); // fills the window
  r.helper.video(2, false, 50); // dropped
  r.helper.video(3, false, 50); // dropped
  await until(() => r.helper.of('slow').length);
  await sleep(50);
  assert.equal(c.binary.length, 1);
  c.send({ t: 'ack', seq: 1 });
  await until(() => r.helper.of('keyframe').length);
  r.helper.video(4, false, 50); // still nothing to build on
  r.helper.video(5, true, 50);
  await until(() => c.binary.length === 2);
  assert.equal(c.binary[1].readUInt32BE(4), 5);
});

test('idle ends the session even while the phone keeps answering', async () => {
  const r = await rig({ limits: { idleMs: 200, tickMs: 30 } });
  const c = await r.connect();
  const acks = setInterval(() => !c.closed && (c.send({ t: 'ack', seq: 1 }), c.sealed(4, 'beat')), 30);
  await until(() => c.closed && r.helper.closed);
  clearInterval(acks);
  assert.equal(c.text.at(-1).message, 'idle');
});

test('a phone that goes silent or drops ends the helper', async () => {
  const r = await rig({ limits: { deadMs: 150, tickMs: 30 } });
  await r.connect();
  await until(() => r.helper.closed);
  const c = await r.connect();
  c.socket.destroy();
  await until(() => r.helper.closed && r.helper.of('end').length);
});

test('a helper that never shows up, or has the wrong nonce, is refused', async () => {
  const bad = fakeHelper();
  const launch = bad.launch;
  bad.launch = (o) => launch({ ...o, nonce: 'x'.repeat(o.nonce.length) });
  const r = await rig({ helper: bad, limits: { helperMs: 200 } });
  const c = await r.open(await r.ticket());
  await until(() => c.closed);
  assert.equal(c.text.at(-1).message, 'Crew Screen did not start');
  assert.equal(bad.of('start').length, 0);
});

test('closing the server ends a live session', async () => {
  const r = await rig();
  const c = await r.connect();
  await new Promise((resolve) => r.server.close(resolve));
  await until(() => c.closed && r.helper.closed);
});

test('websocket: fragments and ping work; broken frames close with the right code', async () => {
  const r = await rig({ limits: { fromPhone: 1000 } });
  const c = await r.connect();
  const body = JSON.stringify({ t: 'e3', sig: 'abcdef' });
  c.raw(clientFrame(OP.text, body.slice(0, 5), { fin: false }));
  c.raw(clientFrame(OP.ping, 'hi'));
  const rest = clientFrame(OP.continuation, body.slice(5));
  c.raw(rest.subarray(0, 3)); // split in the middle of a header
  await sleep(20);
  c.raw(rest.subarray(3));
  await until(() => r.helper.of('e3').length);
  assert.equal(r.helper.of('e3')[0].sig, 'abcdef');
  assert.equal((await until(() => c.frames.find((f) => f.opcode === OP.pong))).data.toString(), 'hi');
  c.send({ t: 'bye' });
  await until(() => c.closed);

  const cases = [
    [clientFrame(OP.text, 'x', { masked: false }), 1002],
    [clientFrame(OP.text, 'x', { rsv: 0x40 }), 1002],
    [clientFrame(3, 'x'), 1002],
    [clientFrame(OP.ping, 'x'.repeat(126)), 1002],
    [clientFrame(OP.ping, 'x', { fin: false }), 1002],
    [clientFrame(OP.continuation, 'x'), 1002],
    [clientFrame(OP.text, '', { length: 1001 }), 1009],
    [clientFrame(OP.text, '', { length: 2 ** 40 }), 1009],
    [Buffer.concat([clientFrame(OP.text, 'x'.repeat(600), { fin: false }), clientFrame(OP.continuation, 'x'.repeat(600))]), 1009],
    [clientFrame(OP.text, Buffer.from([0xff, 0xfe])), 1007],
    [clientFrame(OP.binary, 'x'), 4000], // not a sealed kind
  ];
  for (const [bytes, code] of cases) {
    const p = await r.connect();
    p.raw(bytes);
    await until(() => p.closed);
    assert.equal(p.closeCode, code);
    await until(() => r.helper.closed);
  }
});

test('too many messages end the session', async () => {
  const r = await rig({ limits: { perSecond: 5 } });
  const c = await r.connect();
  for (let i = 0; i < 20; i++) c.send({ t: 'touch' });
  await until(() => c.closed);
});

test('handshake cleaning', () => {
  assert.equal(handshake({ t: 'e1', mode: 'root', nonce: 'a', eph: 'b' }, ['mode', 'nonce', 'eph']), null);
  assert.equal(handshake({ t: 'e3', sig: 'a'.repeat(201) }, ['sig']), null);
  assert.deepEqual(handshake({ t: 'e3', sig: 'abc=', x: 1 }, ['sig']), { t: 'e3', sig: 'abc=' });
});
