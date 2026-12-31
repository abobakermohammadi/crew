import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPhoneChats } from '../phonechats.mjs';
import { sleep, until, world } from './helpers.mjs';

// A claude that speaks just enough stream-json: it logs what it is given, answers, and asks once when told to.
const FAKE = `#!/usr/bin/env node
const fs = require('fs'), readline = require('readline');
const log = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, ...o }) + '\\n');
const out = (o) => console.log(JSON.stringify(o));
log({ argv: process.argv.slice(2) });
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  log({ in: m });
  if (m.type === 'control_request' && m.request.subtype === 'remote_control') {
    out({ type: 'control_response', response: { subtype: process.env.FAKE_REFUSE ? 'error' : 'success', request_id: m.request_id } });
  } else if (m.type === 'user') {
    out({ type: 'assistant', message: {} });
    if (m.message.content === 'ask') out({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } });
    else if (m.message.content !== 'long') out({ type: 'result' });
  } else if (m.type === 'control_response') out({ type: 'result' });
});
process.stdin.on('end', () => (log({ end: true }), process.exit(0)));
`;
const ID = (n) => `00000000-0000-4000-8000-00000000000${n}`;

function setup(more = {}, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-phone-'));
  const cli = path.join(dir, 'claude');
  fs.writeFileSync(cli, FAKE, { mode: 0o755 });
  const log = path.join(dir, 'log');
  const make = () => createPhoneChats({ home: dir, dir, command: cli, tight: () => false, env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, FAKE_LOG: log, ...env }, ...more });
  const read = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, make, read, close: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const said = (t) => t.read().filter((l) => l.in?.type === 'user').map((l) => l.in.message.content);
const starts = (t) => t.read().filter((l) => l.argv);

test('one process per chat, remote control before anything, two at most, back after a restart', async () => {
  let flags = { choice: [] };
  const t = setup({ flags: async () => flags });
  const chats = t.make();
  try {
    assert.equal(await chats.send({ sessionId: ID(1), cwd: t.dir, text: 'one' }), true);
    await until(() => !chats.busy(ID(1)));
    await chats.send({ sessionId: ID(1), cwd: t.dir, text: 'two' });
    await until(() => said(t).length === 2);
    assert.equal(starts(t).length, 1, 'the same process writes');
    assert.deepEqual(starts(t)[0].argv.slice(-2), ['--resume', ID(1)]);
    assert.equal(t.read().find((l) => l.in).in.request.subtype, 'remote_control');
    assert.ok(!starts(t)[0].argv.includes('--permission-mode'));

    // Full access only because the owner chose it for this chat; a changed choice starts it again.
    await until(() => !chats.busy(ID(1)));
    flags = { mode: 'full', choice: [] };
    await chats.send({ sessionId: ID(1), cwd: t.dir, text: 'three' });
    await until(() => said(t).length === 3);
    assert.ok(starts(t)[1].argv.join(' ').includes('--permission-mode bypassPermissions'));
    flags = { choice: [] };

    await chats.send({ sessionId: ID(2), cwd: t.dir, text: 'long' });
    await until(() => !chats.busy(ID(1)));
    await chats.send({ sessionId: ID(3), cwd: t.dir, text: 'long' });
    assert.deepEqual([1, 2, 3].map((n) => chats.alive(ID(n))), [false, true, true], 'the idle one made room');
    assert.equal(await chats.send({ sessionId: ID(4), cwd: t.dir, text: 'x' }), false, 'both busy: the usual way');

    chats.closeAll();
    await until(() => t.read().filter((l) => l.end).length >= 3);
    const before = starts(t).length;
    const after = t.make();
    await after.revive();
    assert.equal(starts(t).length, before + 2);
    assert.ok(after.alive(ID(3)));
    assert.equal((await after.set(ID(3), false, t.dir)).reachable, false);
    assert.equal(after.choice(ID(3)), false);
    after.closeAll();
  } finally {
    chats.closeAll();
    await sleep(200);
    t.close();
  }
});

test('refused remote control or tight memory runs as before; idle ones end', async () => {
  const no = setup({}, { FAKE_REFUSE: '1' });
  const full = setup({ tight: () => true });
  const idle = setup({ idleMs: 300 });
  const chats = no.make();
  const none = full.make();
  const sleeper = idle.make();
  try {
    assert.equal(await chats.send({ sessionId: ID(1), cwd: no.dir, text: 'one' }), false);
    assert.equal(await chats.send({ sessionId: ID(2), cwd: no.dir, text: 'two' }), false);
    assert.equal(starts(no).length, 1, 'not tried again at once');
    assert.deepEqual(said(no), []);
    assert.equal(await none.send({ sessionId: ID(1), cwd: full.dir, text: 'one' }), false);
    assert.deepEqual(starts(full), []);
    await sleeper.send({ sessionId: ID(1), cwd: idle.dir, text: 'one' });
    await until(() => !sleeper.alive(ID(1)));
  } finally {
    chats.closeAll();
    sleeper.closeAll();
    await sleep(200);
    no.close();
    full.close();
    idle.close();
  }
});

test('a permission question goes to the owner', async () => {
  let asked;
  const t = setup({ approve: async (b) => ((asked = b), { behavior: 'allow' }) });
  const chats = t.make();
  try {
    await chats.send({ sessionId: ID(1), cwd: t.dir, text: 'ask' });
    const reply = await until(() => t.read().find((l) => l.in?.type === 'control_response'));
    assert.deepEqual([asked.tool_name, reply.in.response.response], ['Bash', { behavior: 'allow', updatedInput: { command: 'ls' } }]);
  } finally {
    chats.closeAll();
    await sleep(200);
    t.close();
  }
});

test('through the gateway: the switch, the field and a message into the living chat', async () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-phone-bin-'));
  fs.writeFileSync(path.join(bin, 'claude'), FAKE, { mode: 0o755 });
  const log = path.join(bin, 'log');
  const env = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, FAKE_LOG: log };
  const w = await world({ brain: false, orca: false, extra: { phone: { command: path.join(bin, 'claude'), tight: () => false, env } } });
  try {
    const cwd = path.join(w.dir, 'app');
    fs.mkdirSync(cwd);
    Object.assign(w.deck.data.sessions[0], { id: ID(1), cwd, state: 'idle' });
    const agent = await w.agent('Fix the login page');
    assert.equal(agent.claudeApp, 'off');
    assert.equal((await w.state()).agents.find((a) => a.title === 'Ship the billing page').claudeApp, undefined, 'not for Codex');
    assert.equal((await w.call('POST', '/v1/chat/app', { body: { agent: agent.id, on: true }, token: 'wrong' })).status, 401);
    assert.deepEqual((await w.call('POST', '/v1/chat/app', { body: { agent: agent.id, on: true } })).body, { ok: true, on: true, reachable: true });
    await until(async () => (await w.state()).agents.find((a) => a.id === agent.id).claudeApp === 'on');
    assert.equal((await w.call('POST', '/v1/send', { body: { agent: agent.id, text: 'hello there', requestId: 'request-0001' } })).status, 200);
    await until(() => fs.readFileSync(log, 'utf8').includes('hello there'));
    assert.equal(w.deck.calls.filter((c) => c.path === '/api/agent/send').length, 0, 'no second writer');
    await w.call('POST', '/v1/chat/app', { body: { agent: agent.id, on: false } });
    await until(async () => (await w.state()).agents.find((a) => a.id === agent.id).claudeApp === 'off');
  } finally {
    await w.close();
    await sleep(200);
    fs.rmSync(bin, { recursive: true, force: true });
  }
});
