import assert from 'node:assert/strict';
import test from 'node:test';
import { createProactive } from '../proactive.mjs';
import { chief, config, gateway, texts } from './helpers.mjs';

const at = (h, m = 0, d = 5) => new Date(2026, 9, d, h, m).getTime();
const agent = (state, extra = {}) => ({ id: 'a1', tool: 'Claude', project: 'dojo', title: 'fix', state, ...extra });

function setup() {
  let time = at(12);
  const out = [];
  const p = createProactive({ config: config(), now: () => time, deliver: async (n) => out.push(n.text) });
  return { p, out, to: (t) => (time = t) };
}

test('waiting over 15 minutes is said once', async () => {
  const { p, out, to } = setup();
  const state = { agents: [agent('waiting')] };
  await p.onState(state);
  assert.equal(out.length, 0);
  to(at(12, 16));
  await p.onState(state);
  await p.onState(state);
  assert.equal(out.length, 1);
  assert.match(out[0], /waiting on you for 16 min/);
});

test('quiet hours hold everything except approvals he asked to be woken for, and reminders', async () => {
  const { p, out, to } = setup();
  to(at(23, 10));
  await p.onState({ agents: [agent('failed')] });
  await p.onState({ agents: [agent('waiting')] });
  to(at(23, 30));
  await p.onState({ agents: [agent('waiting')] });
  assert.equal(out.length, 0);
  p.wakeFor('dojo');
  await p.onState({ agents: [agent('waiting')] });
  assert.equal(out.length, 1);
  p.remind(at(23, 40), 'sleep');
  to(at(23, 41));
  await p.tick();
  assert.equal(out.length, 2);
  to(at(9, 5, 6));
  await p.onState({ agents: [agent('failed', { project: 'sundial' })] });
  assert.equal(out.length, 3, 'morning again');
});

test('at most 5 a day, and "less of this" works', async () => {
  const { p, out, to } = setup();
  for (let i = 0; i < 9; i++) await p.note({ key: `k${i}`, kind: 'done', about: `p${i}`, text: `n${i}` });
  assert.equal(out.length, 5);
  to(at(12, 0, 6));
  await p.note({ key: 'x', kind: 'done', about: 'dojo', text: 'one' });
  p.less();
  assert.equal(await p.note({ key: 'y', kind: 'done', about: 'dojo', text: 'two' }), false);
  assert.equal(await p.note({ key: 'z', kind: 'failed', about: 'dojo', text: 'three' }), true);
});

test('"while you were gone" comes with the next message after a break, with no AI for it', async () => {
  let time = at(9);
  const g = gateway([agent('working')]);
  const { c, claude } = chief({ gateway: g, now: () => time });
  await c.say('help');
  await c.onState(await g.state());
  time = at(10);
  g.agents[0] = agent('done');
  await c.onState(await g.state());
  time = at(14);
  const messages = await c.say('help');
  assert.match(texts(messages), /While you were gone:\nDone: dojo \(Claude\): fix\./);
  assert.equal(claude.calls.length, 0);
});

test('tick runs the review once a night and nothing else', async () => {
  let time = at(14);
  let reads = 0;
  const { c, claude, g } = chief({ now: () => time, say: '{"items":[]}' });
  g.ownerMessages = async () => (++reads, []);
  await c.say('chatting about boats today');
  for (let i = 0; i < 5; i++) await c.tick();
  assert.equal(claude.calls.length, 1);
  time = at(23, 5);
  await c.tick();
  await c.tick();
  await c.idle();
  assert.equal(claude.calls.length, 1);
  assert.equal(reads, 1);
});
