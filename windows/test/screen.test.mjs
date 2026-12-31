import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { choices, compileScreen, compiler, FILES, forget } from '../install.mjs';
import { claim, pipeName, stopRunning } from '../instance.mjs';
import { loadConfig, saveConfig } from '../config.mjs';
import { parsePairing, validate } from '../config.mjs';
import { pack, unpacker } from '../lib/screen-wire.mjs';
import { inputLine } from '../screen-input.mjs';
import { identity, exchange, shortCode } from '../screen-seal.mjs';
import { nativeScreen, screenHost } from '../screen.mjs';
import { fakePC } from './fake-pc.mjs';

test('setup: nobody may see the PC without a yes at the PC, one device at a time, control apart', async () => {
  const phone = identity(), mac = identity();
  const line = (more) => 'crew-machine://pair?d=' + Buffer.from(JSON.stringify({
    urls: ['https://example.test'], token: 'a'.repeat(40), fp: '3'.repeat(64), ...more,
  })).toString('base64url');
  const ask = (...answers) => async () => { assert.ok(answers.length, 'asked too much'); return answers.shift(); };
  const said = [];
  const say = (s) => said.push(s);
  const prompts = [];
  const seen = (...answers) => { const next = ask(...answers); return (p) => (prompts.push(p), next()); };
  const withBoth = line({ viewers: [{ pub: phone.pub, name: 'iPhone\u001b[2J' }, { pub: 'bad' }, { pub: mac.pub, name: 'Mac' }] });
  const listed = async () => [{ pub: phone.pub, name: 'iPhone' }, { pub: mac.pub, name: 'Mac' }];
  // First install: both are on the line and on the list, and Enter still means no.
  const none = await choices(null, seen(withBoth, '', '', ''), { say, list: listed });
  assert.deepEqual(none.config.screen.viewers, []);
  assert.ok(none.startup && !none.config.invited);
  assert.ok(prompts.some((s) => s.includes(shortCode(phone.pub))) && prompts.some((s) => s.includes(shortCode(mac.pub))));
  assert.match(shortCode(phone.pub), /^[0-9A-F]{4} [0-9A-F]{4} [0-9A-F]{4}$/);
  // Watch and control are separate, device by device. A line alone (Mac asleep) asks too.
  const some = await choices(null, seen(withBoth, 'y', 'w', 'c'), { say, list: async () => { throw Error(); } });
  assert.deepEqual(validate(some.config).screen.viewers.map((v) => [v.pub, v.control]), [[phone.pub, false], [mac.pub, true]]);
  assert.ok(!prompts.some((s) => s.includes('\u001b')));
  // Again: Enter keeps, w takes control away, n removes. The PC keeps its identity.
  const again = await choices(some.config, ask('', '', 'w'), { say, list: listed });
  assert.deepEqual(again.config.screen.viewers.map((v) => v.control), [false, false]);
  assert.deepEqual(again.config.screen.key, some.config.screen.key);
  const less = await choices(again.config, ask('', 'n', ''), { say, list: async () => [{ pub: mac.pub }, { pub: phone.pub }] });
  assert.deepEqual(less.config.screen.viewers.map((v) => v.pub), [mac.pub]);
  // Removed on the Mac: gone here without a question.
  const gone = await choices(some.config, ask(''), { say, list: async () => [] });
  assert.deepEqual(gone.config.screen.viewers, []);
  // An old file with one switch for everyone lets nobody in.
  assert.deepEqual(validate({ ...some.config, screen: { key: {}, viewers: [phone.pub], control: true } }).screen.viewers, []);
  assert.equal(compiler({}), 'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe');
  compileScreen('test', (_, args, opts) => {
    assert.equal(opts.cwd, 'test');
    assert.ok(args.includes('CrewScreen.cs'));
  });
  assert.throws(() => compileScreen('test', () => { throw Error('private'); }), /could not build/);
  assert.ok(['Install Crew.cmd', 'Uninstall Crew.cmd', 'Forget Crew Viewers.cmd', 'instance.mjs'].every((f) => FILES.includes(f)));
  assert.ok(!FILES.some((f) => /config\.json|\.log|\.pid|\.exe/.test(f)));
});

test('ScreenWire input vocabulary, no raw commands or automatic clipboard use', () => {
  const point = { x: 0.5, y: 1, b: 'right' };
  for (const t of ['click', 'down', 'up']) assert.equal(inputLine({ t, ...point, n: 2 }), t + ' 500000 1000000 0 1 2');
  assert.equal(inputLine({ t: 'move', x: 0, y: 0 }), 'move 0 0');
  assert.equal(inputLine({ t: 'scroll', ...point, dx: -0.1, dy: 0.2 }), 'scroll 500000 1000000 0 -120 240');
  assert.equal(inputLine({ t: 'key', key: 'A', mods: ['ctrl', 'alt'] }), 'key 7 65');
  assert.equal(inputLine({ t: 'key', key: '?', mods: ['cmd'] }), 'key 9 191');
  for (const key of ['tab', 'esc', 'win', 'return', 'enter', 'left', 'right', 'up', 'down', 'forwarddelete', 'f12'])
    assert.match(inputLine({ t: 'key', key }), /^key 0 \d+$/);
  for (const m of [{ t: 'key', key: 'forwarddelete', mods: ['ctrl', 'alt'] }, { t: 'move', x: NaN, y: 0 },
    { t: 'down', ...point, x: 1.1 }, { t: 'text', text: 'a'.repeat(8193) }, { t: 'key', key: '__proto__' },
    { t: 'key', key: 'a', mods: ['run'] }, { t: 'scroll', ...point, dx: -2 }, { t: 'exec' }]) assert.equal(inputLine(m), undefined);
  for (const t of ['text', 'paste']) {
    const text = '👋 你好\nمرحبا\t&"';
    const line = inputLine({ t, text });
    assert.match(line, /^text [a-zA-Z0-9+/=]+$/);
    assert.equal(Buffer.from(line.slice(5), 'base64').toString('utf16le'), text);
  }
});

async function session(t, { invalid = false, control = true } = {}) {
  let time = 1000;
  const viewer = identity();
  const config = { screen: { key: identity().key, viewers: [{ pub: viewer.pub, control }] } };
  const pc = fakePC(), socket = new EventEmitter();
  const packets = [];
  socket.write = unpacker(4194304, (type, body) => packets.push(type === 1 ? JSON.parse(body) : body), assert.fail);
  socket.end = socket.destroy = () => { socket.destroyed = true; };
  const host = screenHost({ config, native: pc.native, now: () => time, tick: 5, client: { screen: async () => socket } });
  t.after(() => host.stop());
  const command = { nonce: 'a'.repeat(43), mode: 'control', maxSide: 200 };
  assert.ok((await host.start(command)).ok);
  assert.ok(!(await host.start(command)).ok);
  const send = (m) => socket.emit('data', Buffer.isBuffer(m) ? pack(3, m) : pack(1, Buffer.from(JSON.stringify(m))));
  const e = exchange(viewer, 'control');
  send(e.hello);
  const reply = packets.shift();
  assert.equal(reply.mode, control ? 'control' : 'view');
  const keys = e.agree(reply);
  assert.ok(keys.verify(reply.sig));
  assert.equal(pc.launches, 0);
  send({ t: 'e3', sig: invalid ? reply.sig : keys.sig });
  await delay(0);
  const input = (m) => {
    const json = Buffer.from(JSON.stringify(m));
    const body = Buffer.alloc(4 + json.length);
    body.writeUInt32BE(json.length);
    json.copy(body, 4);
    send(keys.input.seal(Buffer.from([3]), body));
  };
  return { pc, socket, host, keys, send, input, packets, command, config, advance: (ms) => time += ms };
}

test('a bad signature never launches the child and a modified packet ends the session', async (t) => {
  const bad = await session(t, { invalid: true });
  assert.equal(bad.pc.launches, 0);
  assert.ok(bad.socket.destroyed);
  const good = await session(t);
  const b = good.keys.input.seal(Buffer.from([4]), Buffer.alloc(0));
  b[10] ^= 1;
  good.send(b);
  assert.equal(good.pc.closed, 1);
});

test('dropped JPEG forces full refresh, heartbeat cannot keep an idle session open', async (t) => {
  const { send, keys, packets, pc, advance } = await session(t);
  assert.equal(pc.maxSide, 480);
  send({ t: 'drop', seq: 1 });
  assert.equal(packets[2][1], 1);
  assert.equal(packets[2].readUInt32BE(4), 2);
  for (let i = 0; i < 60; ++i) {
    advance(10000);
    send(keys.input.seal(Buffer.from([4]), Buffer.alloc(0)));
  }
  await delay(25);
  assert.equal(pc.closed, 1);
  assert.equal(JSON.parse(keys.output.open(packets.at(-1), 8)).code, 'idle');
});

test('no heartbeat ends capture, Stop blocks fresh sessions and no enrollment means no connection', async (t) => {
  const first = await session(t);
  first.advance(20001);
  await delay(25);
  assert.equal(first.pc.closed, 1);
  const second = await session(t);
  second.pc.state('stopped');
  assert.ok(!(await second.host.start(second.command)).ok);
  assert.ok(!(await screenHost({ config: {}, client: { screen: assert.fail } }).start(second.command)).ok);
});

test('native bridge uses only fixed argv, handles split packets and closes stdin on disconnect', () => {
  const child = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdout = new EventEmitter();
  let received, sent, ended = false;
  child.stdin.write = (line) => sent = line;
  child.stdin.end = () => { ended = true; };
  child.kill = () => {};
  const bridge = nativeScreen({ control: false, maxSide: 960, event: (m) => received = m, fail: assert.fail },
    (exe, args, opts) => {
      assert.match(exe, /CrewScreen\.exe$/);
      assert.deepEqual(args, ['view', '960']);
      assert.deepEqual(opts.stdio, ['pipe', 'pipe', 'ignore']);
      return child;
    });
  const message = pack(1, Buffer.from('{"t":"locked"}'));
  for (const b of message) child.stdout.emit('data', Buffer.of(b));
  assert.equal(received.t, 'locked');
  child.stdout.emit('data', pack(2, Buffer.from([2, 1])));
  assert.equal(received.t, 'picture');
  bridge.write('release');
  assert.equal(sent, 'release\n');
  bridge.close();
  assert.ok(ended);
});

test('input waits for the new picture to be acknowledged, typing for a click in it', async (t) => {
  const { input, send, pc } = await session(t);
  const click = { t: 'click', x: 0.5, y: 0.5, b: 'left' };
  input(click);
  input({ t: 'text', text: 'secret' });
  assert.equal(pc.inputs, 0);
  send({ t: 'ack', seq: 1 });
  input({ t: 'key', key: 'return' });
  input({ t: 'paste', text: 'secret' });
  assert.equal(pc.inputs, 0);
  input(click);
  input({ t: 'text', text: 'a' });
  assert.equal(pc.inputs, 2);
  input({ t: 'display', id: 1 });
  input(click);
  input({ t: 'text', text: 'b' });
  assert.equal(pc.inputs, 2);
  send({ t: 'ack', seq: 2 }); // the picture of the new monitor
  send({ t: 'ack', seq: 3 });
  input({ t: 'key', key: 'return' });
  assert.equal(pc.inputs, 2);
  input(click);
  input({ t: 'key', key: 'return' });
  assert.equal(pc.inputs, 4);
});

test('a removed device or control switched off ends the live session, and nothing new opens', async (t) => {
  const off = await session(t);
  off.config.screen.viewers[0].control = false;
  await delay(25);
  assert.equal(off.pc.closed, 1);
  const gone = await session(t);
  gone.config.screen.viewers = [];
  await delay(25);
  assert.equal(gone.pc.closed, 1);
  assert.equal(gone.host.mode, null);
  assert.ok(!(await gone.host.start(gone.command)).ok);
  const watch = await session(t, { control: false });
  watch.send({ t: 'ack', seq: 1 });
  watch.input({ t: 'click', x: 0, y: 0, b: 'left' });
  assert.equal(watch.pc.inputs, 0);
});

test('one helper per installation, setup only goes on after a confirmed stop, forgetting works offline', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-one-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const name = pipeName(dir);
  assert.match(pipeName('C:\\Users\\x', 'win32'), /^\\\\\.\\pipe\\crew-helper-[0-9a-f]{16}$/);
  assert.equal(await stopRunning(name), true);
  let asked = 0;
  const first = await claim(name, () => asked++); // one that does not stop
  assert.equal(await claim(name, () => {}), null);
  assert.equal(await stopRunning(name, 400), false);
  assert.equal(asked, 1);
  first.close();
  const second = await claim(name, (server, socket) => (socket.destroy(), server.close()));
  assert.equal(await stopRunning(name), true);
  assert.ok(second);
  const config = { urls: ['https://offline.invalid'], token: 'a'.repeat(40), fp: '3'.repeat(64), name: 'PC',
    screen: { key: identity().key, viewers: [{ pub: identity().pub, control: true }] } };
  saveConfig(dir, config);
  let started = 0;
  await forget(dir, { start: () => started++, say: () => {} });
  assert.deepEqual(loadConfig(dir).screen, { key: config.screen.key, viewers: [] });
  assert.equal(started, 1);
  saveConfig(dir, config);
  await forget(dir, { stop: async () => false, start: () => started++, say: () => {} });
  assert.deepEqual(loadConfig(dir).screen.viewers, []);
  assert.equal(started, 1);
});

// The C# never runs here. This only reads that the display is checked before it is used.
test('CrewScreen.cs checks the primary display and the index before using them', () => {
  const cs = fs.readFileSync(new URL('../CrewScreen.cs', import.meta.url), 'utf8');
  const main = cs.slice(cs.indexOf('static void Main'));
  assert.ok(main.indexOf('NoDisplay(); return;') < main.indexOf('new CrewScreen('));
  assert.match(cs, /if \(primary < 0\) \{ End\("display"\); return; \}\s+SelectMonitor\(primary\)/);
  assert.match(cs, /id < 0 \|\| id >= monitors\.Length\) \{ End\("display"\); return; \}\s+bounds = monitors\[id\]/);
  assert.doesNotMatch(cs, /Screen\.PrimaryScreen/);
});
