import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Failure } from '../errors.mjs';
import { createQueue } from '../queue.mjs';
import { until, world } from './helpers.mjs';

test('kept in order over a restart, sent once, editable until then; a refusal holds the line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-queue-'));
  const sent = [];
  let free = false, fail = null;
  const make = () => createQueue({ dir, everyMs: 20, settleMs: 30, ready: async () => free, deliver: async (i) => {
    if (fail) throw fail;
    sent.push(i.text);
  } });
  try {
    const first = make();
    for (const [id, text] of [['request-1', 'one'], ['request-2', 'two'], ['request-3', 'three']]) first.add({ id, agent: 'a', text });
    first.change({ agent: 'a', id: 'request-2', text: 'two, better' });
    first.change({ agent: 'a', id: 'request-3', remove: true });
    first.close();
    const q = make();
    assert.deepEqual(q.of('a').map((i) => i.text), ['one', 'two, better']);
    fail = new Failure(409, 'This agent cannot be messaged from here.');
    free = true;
    await until(() => q.of('a')[0].failed);
    assert.equal(q.of('a').length, 2);
    assert.deepEqual(sent, []);
    fail = null;
    q.change({ agent: 'a', id: 'request-1', text: 'one' });
    await until(() => sent.length === 2);
    assert.deepEqual(sent, ['one', 'two, better']);
    assert.ok(q.knows('request-1'));
    assert.throws(() => q.change({ agent: 'a', id: 'request-1', remove: true }), /sent already/);
    q.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a message to a chat that is answering is accepted at once and goes out after the answer', async () => {
  const w = await world({ brain: false, orca: false, extra: { queue: { everyMs: 40, settleMs: 50 } } });
  try {
    const agent = await w.agent('Fix the login page'); // working
    assert.deepEqual([agent.canSend, agent.canQueue], [true, true]);
    const send = () => w.call('POST', '/v1/send', { body: { agent: agent.id, text: 'and the logout', requestId: 'request-queued-1' } });
    assert.deepEqual((await send()).body, { ok: true, queued: true });
    assert.deepEqual((await send()).body, { ok: true, queued: true });
    assert.equal((await w.state()).agents.find((a) => a.id === agent.id).queued, 1);
    const chat = (await w.call('GET', `/v1/chat?agent=${agent.id}`)).body;
    assert.deepEqual(chat.queued.map((q) => q.text), ['and the logout']);
    assert.equal((await w.call('POST', '/v1/queue', { body: { agent: agent.id, id: 'request-queued-1', text: 'and logout too' } })).status, 200);
    const sends = () => w.deck.calls.filter((c) => c.path === '/api/agent/send');
    assert.equal(sends().length, 0);
    w.deck.data.sessions[0].state = 'idle';
    w.deck.data.sessions[0].at = Date.now();
    await w.state();
    await until(() => sends().length === 1);
    assert.equal(sends()[0].body.text, 'and logout too');
    await until(async () => !(await w.state()).agents.find((a) => a.id === agent.id).queued);
  } finally {
    await w.close();
  }
});
