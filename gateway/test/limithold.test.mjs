import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLimitHold, resetsAt, stoppedAtLimit } from '../limithold.mjs';

const line = (r) => `${JSON.stringify(r)}\n`;
const stopped = (text) => ({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(1_000_000_000).toISOString(), message: { content: [{ type: 'text', text }] } });

test('a stop at a limit is seen; going on happens once, after the reset, also over a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-limit-'));
  const chat = path.join(dir, 'c.jsonl');
  const sent = [];
  const pinned = [];
  let clock = 1_000_000_000;
  const make = () => createLimitHold({
    dir, everyMs: 1e9, now: () => clock,
    find: async () => ({ sessionId: 's', tool: 'claude', file: chat }),
    accounts: async () => ({ accounts: [{ id: 'full', tool: 'claude', label: 'a', state: 'out' }, { id: 'room', tool: 'claude', label: 'b', state: 'ok', windows: [{ used: 40 }] }, { id: 'x', tool: 'codex', state: 'ok' }] }),
    pin: async (...a) => pinned.push(a),
    goOn: async (agent, words, id) => sent.push(id),
  });
  try {
    fs.writeFileSync(chat, line({ type: 'user', message: { content: 'go' } }) + line(stopped("You've hit your session limit · resets in 2 hours 5 minutes")));
    const first = make();
    const seen = await first.look('agent-1');
    assert.deepEqual([seen.limited, seen.resumeAt, seen.account], [true, clock + 125 * 60_000, { id: 'room', label: 'b', left: 60 }]);
    assert.equal(await first.held('agent-1'), true);
    assert.equal(sent.length, 0, 'nothing by itself');
    await first.choose({ agent: 'agent-1', what: 'wait' });
    first.close();
    const again = make();
    await again.tick();
    assert.equal(sent.length, 0);
    clock += 127 * 60_000;
    await again.tick();
    await again.tick();
    await make().tick();
    assert.equal(sent.length, 1);
    assert.equal(await again.held('agent-1'), false, 'the reset has passed');
    await assert.rejects(again.choose({ agent: 'agent-1', what: 'switch', account: 'full' }), /no room/);
    await again.choose({ agent: 'agent-1', what: 'switch', account: 'room' });
    assert.deepEqual(pinned, [['claude', 'room', 's']]);
    fs.appendFileSync(chat, line({ type: 'user', message: { content: 'go on' } }));
    assert.equal(stoppedAtLimit(chat), null);
    assert.equal((await again.look('agent-1')).limited, false);
    fs.writeFileSync(chat, line({ type: 'event_msg', payload: { type: 'error', message: 'Your workspace is out of credits.' } }));
    assert.ok(stoppedAtLimit(chat) && !stoppedAtLimit(chat).resumeAt);
    assert.equal(resetsAt('API Error: limit reached|1767225600', 0), 1767225600000);
    again.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function waiting(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-limit-'));
  const file = path.join(dir, 'chat.jsonl');
  const sent = [];
  let clock = 1_000_000_000;
  const limit = () => fs.appendFileSync(file, line({ ...stopped('Usage limit reached, resets in 1 hour'), timestamp: new Date(clock).toISOString() }));
  limit();
  const hold = createLimitHold({ dir, now: () => clock, everyMs: 1e9,
    find: async () => ({ file }), goOn: async agent => sent.push(agent) });
  t.after(() => { hold.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { hold, sent, limit, advance: ms => { clock += ms; } };
}

test('the queue waits through the grace minute for the scheduled continuation', async t => {
  const { hold, advance, sent } = waiting(t);
  await hold.choose({ agent: 'a', what: 'wait' });
  advance(3600000);
  assert.equal(await hold.held('a'), true);
  advance(60000);
  await hold.tick();
  assert.deepEqual(sent, ['a']);
  assert.equal(await hold.held('a'), false);
});

test('cancelling while the reset check is running prevents delivery', async t => {
  const { hold, advance, sent } = waiting(t);
  await hold.choose({ agent: 'a', what: 'wait' });
  advance(3700000);
  const tick = hold.tick();
  await hold.choose({ agent: 'a', what: 'cancel' });
  await tick;
  assert.deepEqual(sent, []);
});

test('a different limit does not inherit the earlier permission to continue', async t => {
  const { hold, advance, sent, limit } = waiting(t);
  await hold.choose({ agent: 'a', what: 'wait' });
  advance(3700000);
  limit();
  await hold.tick();
  assert.deepEqual(sent, []);
});

test('a timestamp-free limit has one stable reset time across reads', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-limit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'chat.jsonl');
  fs.writeFileSync(file, line({ ...stopped('Usage limit reached, resets in 1 hour'), timestamp: undefined }));
  const first = stoppedAtLimit(file);
  t.mock.method(Date, 'now', () => first.at + 3600000);
  assert.deepEqual(stoppedAtLimit(file), first);
});
