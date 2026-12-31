import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCodexTurns } from '../codexturns.mjs';
import { until } from './helpers.mjs';

// An app server that speaks just enough: it logs what it is asked and ends the turn when told to.
const FAKE = `#!/usr/bin/env node
const fs = require('fs');
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  fs.appendFileSync(process.env.FAKE_LOG, line + '\\n');
  if (m.method === 'initialize') fs.writeFileSync(process.env.FAKE_LOG + '.home', process.env.CODEX_HOME || '');
  const reply = (result) => console.log(JSON.stringify({ id: m.id, result }));
  if (m.method === 'initialize') reply({});
  else if (m.method === 'thread/resume') process.env.FAKE_NO ? console.log(JSON.stringify({ id: m.id, error: { message: 'no such thread' } })) : reply({});
  else if (m.method === 'turn/start' && process.env.FAKE_FAST) {
    const turn = { id: 'turn-1' };
    console.log(JSON.stringify({ id: m.id, result: { turn } }) + '\\n' + JSON.stringify({ method: 'turn/completed', params: { turn } }));
  }
  else if (m.method === 'turn/start') reply({ turn: { id: 'turn-1' } });
  else if (m.method === 'turn/steer') { reply({}); if (m.params.input[0].text === 'done') console.log(JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'turn-1' } } })); }
  else if (m.method === 'turn/interrupt') reply({});
});
`;

function setup(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-turns-'));
  const cli = path.join(dir, 'codex');
  fs.writeFileSync(cli, FAKE, { mode: 0o755 });
  const log = path.join(dir, 'log');
  const turns = createCodexTurns({ home: dir, command: cli, env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, FAKE_LOG: log, ...env } });
  const asked = () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((m) => m.method && m.method !== 'initialized');
  return { dir, turns, asked, close: () => (turns.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}

test('start, steer into the running turn, stop; full access only when chosen', async () => {
  const t = setup();
  try {
    assert.equal(await t.turns.send({ sessionId: 's1', cwd: t.dir, text: 'go' }), true);
    assert.ok(t.turns.busy('s1'));
    await assert.rejects(t.turns.send({ sessionId: 's1', cwd: t.dir, text: 'again' }), /still answering/);
    assert.equal(await t.turns.steer('s1', 'also this'), true);
    assert.equal(await t.turns.steer('s1', 'done'), true);
    await until(() => !t.turns.busy('s1'));
    assert.equal(await t.turns.steer('s1', 'late'), false);
    const [, resume, start, steer] = t.asked();
    assert.deepEqual([resume.params.sandbox, resume.params.approvalPolicy, start.params.input[0].text], ['workspace-write', 'never', 'go']);
    assert.deepEqual([steer.method, steer.params.expectedTurnId], ['turn/steer', 'turn-1']);

    await t.turns.send({ sessionId: 's2', cwd: t.dir, text: 'go', mode: 'full' });
    assert.equal(t.asked().filter((m) => m.method === 'thread/resume')[1].params.sandbox, 'danger-full-access');
    assert.equal(t.turns.stop('s2'), true);
    await until(() => t.asked().some((m) => m.method === 'turn/interrupt'));
  } finally {
    t.close();
  }
});

test('a chat it cannot open is left to the usual way, with nothing said', async () => {
  const t = setup({ FAKE_NO: '1' });
  try {
    assert.equal(await t.turns.send({ sessionId: 's1', cwd: t.dir, text: 'go' }), false);
    assert.ok(!t.turns.busy('s1'));
    assert.ok(!t.asked().some((m) => m.method === 'turn/start'));
  } finally {
    t.close();
  }
});

test('a turn runs on the account it is given', async () => {
  const t = setup();
  try {
    assert.equal(await t.turns.send({ sessionId: 's9', cwd: t.dir, text: 'hi', account: { CODEX_HOME: '/one/account' } }), true);
    assert.equal(fs.readFileSync(path.join(t.dir, 'log.home'), 'utf8'), '/one/account');
    assert.equal(await t.turns.steer('s9', 'more'), true);
  } finally {
    t.close();
  }
});

test('an immediately completed turn leaves no two-hour timer retaining the child', async t => {
  const server = setup({ FAKE_FAST: '1' });
  t.after(server.close);
  const timers = t.mock.method(globalThis, 'setTimeout');
  assert.equal(await server.turns.send({ sessionId: 'fast', cwd: server.dir, text: 'hi' }), true);
  assert.equal(server.turns.busy('fast'), false);
  assert.equal(timers.mock.calls.some(c => c.arguments[1] === 7200000), false);
});
