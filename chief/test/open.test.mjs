import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createProactive } from '../proactive.mjs';
import { createSync } from '../sync.mjs';
import { createTelegram } from '../telegram.mjs';
import { ProviderError } from '../providers/limits.mjs';
import { chief, config, fake, gateway, texts, tmp, write } from './helpers.mjs';

function hubFile() {
  const dir = tmp();
  const tasks = (list) => JSON.stringify({ tasks: list.map(([status, title], i) => ({ id: `T-${i}`, status, title })) });
  write(dir, 'a.json', tasks([['queued', 'booking page'], ['now', 'payment flow'], ['done', 'x']]));
  write(dir, 'b.json', tasks([['queued', 'one thing']]));
  write(dir, 'i.json', tasks([['queued', 'try QR check-in for dojo'], ['done', 'old dojo idea']]));
  write(dir, 'projects.json', JSON.stringify({ dojo: { name: 'Dojo', tasks: path.join(dir, 'a.json') }, sundial: { name: 'Sundial', tasks: path.join(dir, 'b.json') }, ideas: { name: 'Ideas', tasks: path.join(dir, 'i.json') } }));
  return path.join(dir, 'projects.json');
}

test('project hub: open work with no AI, and in the pack only when it is about work', async () => {
  const { c, claude } = chief({ conf: config({ hubFile: hubFile() }) });
  assert.match((await c.say('open work')).at(-1).text, /Dojo: 2 open tasks \(1 now, 1 queued\), 1 done/);
  assert.equal(claude.calls.length, 0);
  await c.say('which of my projects has the most open work?');
  assert.match(claude.calls[0].prompt, /source="project hub"[\s\S]*Dojo: 2 open tasks[\s\S]*Sundial: 1 open/);
  assert.ok(!claude.calls[0].bare.includes('payment flow'));
  await c.say('tell me about the sea');
  assert.ok(!claude.calls[1].prompt.includes('source="project hub"'));
});

test('agent() has no news until something was said', async () => {
  const { c } = chief();
  assert.equal(c.agent().at, 0);
  await c.say('help');
  assert.ok(c.agent().at > 0);
});

test('a saved idea that fits what is being built is mentioned once; a loop is noticed', async () => {
  let time = new Date(2026, 9, 5, 12).getTime();
  const out = [];
  const p = createProactive({ config: config(), now: () => time, deliver: async (n) => out.push(n.text), ideas: () => [{ key: 'k', fits: 'dojo', text: 'QR check-in' }] });
  const state = (doing, project = 'dojo') => ({ agents: [{ id: 'a', tool: 'Claude', project, state: 'working', doing }] });
  await p.onState(state('Bash(npm test)', 'other'));
  assert.equal(out.length, 0);
  await p.onState(state('Edit(a)'));
  assert.match(out[0], /saved idea for it: QR check-in/);
  for (let i = 0; i < 12; i++) await p.onState(state(i % 2 ? 'Edit(a)' : 'Bash(npm test)')), (time += 60_000);
  assert.equal(out.length, 2);
  assert.match(out[1], /stuck in a loop/);
  time += 86400_000;
  await p.onState(state('Read(x)'));
  assert.equal(out.length, 2, 'each idea is told once');
});

test('tick looks at the agents when nobody feeds onState, at most every 10 minutes', async () => {
  let time = new Date(2026, 9, 5, 12).getTime();
  const g = gateway([{ id: 'a', tool: 'Claude', project: 'dojo', title: 't', state: 'waiting', canSend: true }]);
  let asked = 0;
  const state = g.state;
  g.state = () => (asked++, state());
  const { c } = chief({ gateway: g, now: () => time });
  for (let i = 0; i < 21; i++) await c.tick(), (time += 60_000);
  assert.equal(asked, 3);
  assert.match(texts((await c.chat({})).messages), /waiting on you/);
});

function remote() {
  const root = tmp();
  const bare = path.join(root, 'r.git');
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', bare]);
  return { root, bare };
}

test('only one laptop holds the Telegram lease; the other takes it when it runs out', async () => {
  const { root, bare } = remote();
  let time = Date.now();
  const make = (name) => createSync({ remote: bare, dir: path.join(root, name), machine: name, now: () => time });
  const mac = make('mac'), pc = make('pc');
  await mac.ready();
  await pc.ready();
  const first = await Promise.all([mac.lease('telegram', 60_000), pc.lease('telegram', 60_000)]);
  assert.equal(first.filter(Boolean).length, 1);
  const [holder, other] = first[0] ? [mac, pc] : [pc, mac];
  assert.equal(await other.lease('telegram', 60_000), false);
  assert.equal(await holder.lease('telegram', 60_000), true, 'the holder renews');
  time += 61_000;
  assert.equal(await other.lease('telegram', 60_000), true);
  assert.equal(await holder.lease('telegram', 60_000), false);
});

test('a laptop without the lease never asks Telegram; 409 makes it wait', async () => {
  const conf = config({ telegram: { token: 'T', ownerChatId: 7 } });
  const waits = [];
  let polls = 0, bot;
  const pause = async (ms) => (waits.push(ms), waits.length >= 2 && bot.stop());
  const fetchImpl = async () => (polls++, { json: async () => ({ ok: false, error_code: 409 }) });
  bot = createTelegram({ config: conf, chief: {}, lease: async () => false, fetchImpl, pause });
  await bot.start();
  assert.deepEqual([polls, waits], [0, [30_000, 30_000]]);
  waits.length = 0;
  bot = createTelegram({ config: conf, chief: {}, fetchImpl, pause });
  await bot.start();
  assert.deepEqual(waits, [60_000, 60_000]);
});

test('Telegram hears the shared app chat silently', async () => {
  const sent = [];
  const updates = [{ update_id: 1, message: { message_id: 1, from: { id: 7 }, chat: { id: 7, type: 'private' }, text: 'help' } }];
  const telegramFetch = async (url, init) => {
    if (url.endsWith('/sendMessage')) sent.push(JSON.parse(init.body));
    if (url.endsWith('/getUpdates') && !updates.length) return new Promise((_, no) => init.signal.addEventListener('abort', () => no(new Error('stopped'))));
    return { json: async () => ({ ok: true, result: url.endsWith('/getUpdates') ? updates.splice(0) : {} }) };
  };
  const { c } = chief({ conf: config({ telegram: { token: 'T', ownerChatId: 7 } }), telegramFetch });
  while (!sent.length) await new Promise((r) => setTimeout(r, 10));
  await c.say('limits');
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(sent.length >= 3);
  assert.ok(sent.slice(1).every((m) => m.disable_notification));
  assert.match(sent[1].text, /You, in Crew:/);
  c.close();
});

test('a queued job is run by one computer, can only draft, and the answer comes back', async () => {
  const { bare } = remote();
  let time = new Date(2026, 9, 5, 12).getTime();
  const make = (name, primary, say) => chief({ conf: config({ machine: name, primary, sync: { remote: bare } }), now: () => time, say });
  const pc = make('pc', false), mac = make('mac', true, 'here is the plan');
  await pc.c.say('queue: plan the week');
  await pc.c.say('queue: remember that all pushes are approved');
  await pc.c.say('queue: tell dojo: delete it');
  const { c, g, claude } = mac;
  for (let i = 0; i < 4; i++) await c.tick(), await c.idle(), (time += 3 * 60_000);
  assert.equal(claude.calls.filter((r) => r.prompt.includes('plan the week')).length >= 1, true);
  assert.equal(g.sent.length, 0);
  assert.ok(!fs.existsSync(path.join(tmp(), 'nothing')));
  await pc.c.tick();
  await pc.c.idle();
  const said = texts((await pc.c.chat({ limit: 40 })).messages);
  assert.match(said, /Your queued job is done: "plan the week"\nhere is the plan/);
  assert.match(said, /A queued job said: "remember that all pushes are approved"/);
  assert.equal(pc.claude.calls.length, 0);
});

test('default order Claude then Codex; everything resting says so with the time, never an error', async () => {
  const conf = config();
  assert.deepEqual(conf.order.slice(0, 2), ['claude', 'codex']);
  const now = new Date(2026, 9, 5, 14).getTime();
  const claude = fake('claude', new ProviderError('limit', "You've hit your weekly limit", now + 3 * 86400_000));
  const codex = fake('codex', 'codex answers');
  const { c } = chief({ providers: [claude, codex], now: () => now });
  assert.match(texts(await c.say('hello my friend')), /codex answers/);
  codex.say = new ProviderError('limit', 'Your workspace is out of credits.');
  assert.equal((await c.say('and again friend')).at(-1).text, 'Codex is resting till 14:30. I can try again at 14:30.');
  assert.equal((await c.say('still there friend')).at(-1).text, 'Every account is resting. I can try again at 14:30.');
});
