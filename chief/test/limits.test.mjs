import assert from 'node:assert/strict';
import test from 'node:test';
import { chief, config, fake, texts } from './helpers.mjs';

const NOON = new Date(2026, 9, 5, 12).getTime();
const limits = (claude, codex = { id: 'codex', state: 'unknown', windows: [] }) => ({ at: NOON, tools: [claude, codex] });
const five = (used, state, resetsAt = NOON + 3600_000) => ({ id: 'claude', state, windows: [{ name: '5h', used, resetsAt }, { name: 'week', used: 20 }] });

function setup() {
  let time = NOON;
  const claude = fake('claude', 'from claude'), codex = fake('codex', 'from codex');
  const { c } = chief({ providers: [claude, codex], conf: config({ order: ['claude', 'codex'] }), now: () => time });
  const said = async () => texts((await c.chat({ limit: 100 })).messages);
  return { c, claude, codex, said, to: (t) => (time = t) };
}

test('one notice at 80% and one when out, never repeated; unknown is ignored', async () => {
  const { c, said } = setup();
  await c.onLimits(limits({ id: 'claude', state: 'unknown', windows: [{ name: '5h', used: 100 }] }));
  await c.onLimits(limits(five(79, 'ok')));
  assert.equal(await said(), '');
  for (let i = 0; i < 3; i++) await c.onLimits(limits(five(82, 'low')));
  assert.equal(await said(), 'Claude 5h is 82% used, resets 13:00. Codex takes over when it runs out.');
  for (let i = 0; i < 3; i++) await c.onLimits(limits(five(100, 'out')));
  assert.equal((await said()).split('\n').at(-1), 'Claude 5h is out, back 13:00. Codex takes over.');
  assert.equal((await said()).split('\n').length, 2);
});

test('quiet hours hold it until morning, and it counts toward the daily five', async () => {
  const { c, said, to } = setup();
  const later = NOON + 40 * 3600_000;
  to(new Date(2026, 9, 5, 23, 30).getTime());
  await c.onLimits(limits(five(85, 'low', later)));
  assert.equal(await said(), '');
  to(new Date(2026, 9, 6, 9, 30).getTime());
  await c.onLimits(limits(five(85, 'low', later)));
  assert.match(await said(), /85% used/);
  for (let i = 0; i < 8; i++) await c.onLimits(limits({ id: 'claude', state: 'low', windows: [{ name: `w${i}`, used: 90, resetsAt: later }] }));
  assert.equal((await said()).split('\n').length, 5);
});

test('a harness that is out is skipped without being tried, and comes back', async () => {
  const { c, claude, said, to } = setup();
  await c.onLimits(limits(five(100, 'out')));
  await c.send({ text: 'hello my friend' });
  await c.idle();
  assert.equal(claude.calls.length, 0);
  assert.match(await said(), /Claude is out till 13:00, Codex took over/);
  assert.ok(!c.status().some((p) => p.restingUntil), 'the gateway must not read it back as resting');
  await c.onLimits(limits({ id: 'claude', state: 'unknown', windows: [] }));
  await c.send({ text: 'still there friend' });
  await c.idle();
  assert.equal(claude.calls.length, 0);
  to(NOON + 2 * 3600_000);
  await c.send({ text: 'and now friend' });
  await c.idle();
  assert.equal(claude.calls.length, 1);
});

test('both out: a plain message with the time', async () => {
  const { c, claude, codex } = setup();
  await c.onLimits(limits(five(100, 'out'), { id: 'codex', state: 'out', windows: [], why: 'Out of credits.' }));
  await c.send({ text: 'hello my friend' });
  await c.idle();
  assert.equal(claude.calls.length + codex.calls.length, 0);
  assert.equal((await c.chat({})).messages.at(-1).text, 'Claude is out till 13:00, Codex is out till 12:30. I can try again at 12:30.');
});
