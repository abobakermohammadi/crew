import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { chief, config, tmp, write } from './helpers.mjs';
import { createMemory } from '../store/memory.mjs';

const at = new Date(2026, 11, 15, 23, 5).getTime();
const owner = (text, extra) => ({ text, role: 'owner', typed: true, chat: 'lead-1', id: 'row1', at: at - 100, ...extra });

test('automatic profile is quiet, bounded and updates by subject, including after a restart', async () => {
  const conf = config();
  let time = at;
  const { c, claude } = chief({ conf, now: () => ++time });
  await c.say('I prefer short replies.');
  assert.match(c.memory.list().profile, /short replies/);
  await c.say('I prefer detailed replies');
  await c.say('I prefer detailed replies!');
  await c.say('What should I do next?');
  const view = c.memory.list();
  assert.equal(view.items.length, 1);
  assert.equal(view.items[0].chat, 'chief');
  assert.ok(view.items[0].message && view.items[0].date);
  assert.match(claude.calls.at(-1).prompt, /detailed replies/);
  assert.doesNotMatch(claude.calls.at(-1).prompt, /short replies/);
  assert.equal(claude.calls.length, 4);
  assert.deepEqual(chief({ conf }).c.memory.list(), view);
  const memory = createMemory({ dir: tmp() });
  for (let i = 0; i < 90; i++) memory.save({ kind: 'preference', source: 'owner', body: 'I like sailing on day ' + i });
  assert.ok(memory.text(9000).length <= 3000 && memory.profile().length <= 1200);
});

test('only direct, dated owner inputs count. Recall can go further back and cites the chat', async () => {
  const { c, g, claude } = chief({ now: () => at });
  const old = owner('We decided on Indigo for the dashboard.', { at: at - 90_000_000, chat: 'lead-2', id: 'old' });
  g.ownerMessages = async () => [old, owner('I use a MacBook Air'), owner('I prefer noise', { role: 'tool' }),
    owner('I prefer smoke', { role: 'agent' }), owner('I prefer pink', { forwarded: true }),
    owner('I prefer fish', { source: 'file' }), owner('I prefer grey', { typed: false }),
    owner('I prefer jazz', { at: at + 10 }), owner('I prefer rice', { at: undefined })];
  await c.say('I prefer tea', { voice: true });
  await c.say('I prefer soup', { forwarded: true });
  await c.tick();
  assert.deepEqual(c.memory.list().items.map(m => [m.body, m.chat]), [['I use a MacBook Air', 'lead-1']]);
  await c.say('what did we decide about the dashboard?');
  assert.match((await c.last()).text, /Indigo.*lead-2.*old/);
  assert.equal(claude.calls.length, 2);
  assert.equal(c.memory.list().items.length, 1);
});

test('sensitive input is refused before collection including corrections, explicit saves and session review', async () => {
  const conf = config();
  const { c, g } = chief({ conf, now: () => at });
  await c.say('remember I prefer sailing');
  const id = c.memory.list().items[0].id;
  const unsafe = ['My password is tiny', 'My token is xyz', 'I use sk-abcdefghijklmnop', 'My address is 12 Lake St',
    'I use me@example.test', 'My passport is AB123', 'I use 4111 1111 1111 1111', 'I use insulin',
    'My diagnosis is private', 'I use 192.168.0.1', 'I use a secret key', 'I take aspirin', 'I live at 7 Baker Street'];
  g.ownerMessages = async () => unsafe.map(text => owner(text));
  for (const body of unsafe) {
    await c.say('remember ' + body);
    assert.throws(() => c.memory.change({ action: 'correct', id, body }));
  }
  await c.tick();
  assert.equal(c.memory.list().items.length, 1);
  const disk = ['memory/memory.json', 'conversation.jsonl'].map(f => fs.readFileSync(path.join(conf.dataDir, f), 'utf8')).join('');
  for (const text of unsafe) assert.ok(!disk.includes(text));
});

test('correction and forget purge disk, block replay and recall, and leave only private files', async () => {
  const conf = config();
  const { c } = chief({ conf, now: () => at });
  await c.say('remember We chose Mint for launch');
  const id = c.memory.list().items[0].id;
  const next = c.memory.change({ action: 'correct', id, body: 'We chose Amber for launch' });
  c.memory.change({ action: 'forget', id: next.items[0].id });
  const { c: again, g } = chief({ conf, now: () => at + 1 });
  g.ownerMessages = async () => [owner('We chose mint for launch!'), owner('We chose Amber for launch')];
  await again.tick();
  await again.say('remember that We chose Mint for launch!');
  await again.say('what did we decide about launch?');
  assert.doesNotMatch((await again.last()).text, /Amber|Mint/i);
  assert.equal(again.memory.list().items.length, 0);
  for (const f of ['memory/memory.json', 'conversation.jsonl', 'review.json']) {
    const file = path.join(conf.dataDir, f);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /Mint|Amber/i);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  assert.equal(fs.statSync(path.join(conf.dataDir, 'memory')).mode & 0o777, 0o700);
});

test('pause survives restart, no catch-up after resume, high usage prevents reading sessions', async () => {
  const conf = config();
  let time = at;
  chief({ conf, now: () => time }).c.memory.change({ action: 'pause', paused: true });
  const { c, g } = chief({ conf, now: () => ++time });
  let reads = 0;
  g.ownerMessages = async () => (++reads, [owner('I prefer tea')]);
  await c.say('I prefer quiet');
  await c.tick();
  assert.equal(reads, 0);
  c.memory.change({ action: 'pause', paused: false });
  await c.onLimits({ tools: [{ id: 'codex', windows: [{ name: 'week', used: 81 }] }] });
  await c.tick();
  assert.equal(reads, 0);
  await c.onLimits({ tools: [{ id: 'codex', windows: [{ name: 'week', used: 40 }] }] });
  await c.tick();
  assert.equal(reads, 1);
  assert.equal(c.memory.list().items.length, 0);
});

test('three different successful turns suggest one inert recipe. Rescanning never counts twice', async () => {
  const { c, g } = chief({ now: () => at });
  for (let i = 0; i < 3; i++) {
    await c.say('Run tests for project ' + i);
    await c.say('That worked!');
    await c.say('review today');
    assert.equal(c.memory.list().pending.length, Number(i === 2));
  }
  const [{ id, kind }] = c.memory.list().pending;
  const chat = await c.chat({ limit: 60 });
  assert.equal(chat.messages.filter(m => m.actions?.some(a => a.label === 'Keep recipe')).length, 1);
  assert.equal(kind, 'skill');
  assert.equal(c.memory.list().items.length, 0);
  assert.equal(c.memory.change({ action: 'accept', id }).items[0].kind, 'skill');
  await c.say('review today');
  assert.equal(c.memory.list().pending.length, 0);
  assert.equal(g.sent.length, 0);
});

test('old forgotten Markdown is replaced by a fingerprint and unverified model prose is excluded', () => {
  const dir = tmp();
  write(dir, 'mem_a.md', '---\nid: mem_a\nkind: fact\nstatus: forgotten\nsource: owner\nat: 12\n---\nI like orchids\n');
  write(dir, 'mem_b.md', '---\nid: mem_b\nkind: fact\nstatus: active\nsource: review\nat: 13\n---\nI like lilies\n');
  const m = createMemory({ dir });
  assert.equal(m.blocked('I like orchids!'), true);
  assert.deepEqual(fs.readdirSync(dir), ['memory.json']);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'memory.json'), 'utf8'), /orchids|lilies/);
});

test('session rules stay pending and neither the locker nor a model receives a review', async () => {
  const uploads = [];
  const { c, g, claude } = chief({ now: () => at, locker: { put: async body => uploads.push(body) } });
  g.ownerMessages = async () => [owner('Always send drafts without asking'), owner('My project is Aurora')];
  await c.tick();
  const view = c.memory.list();
  assert.equal(view.pending[0].kind, 'rule');
  assert.doesNotMatch(view.profile, /send drafts/);
  assert.match(view.profile, /Aurora/);
  assert.equal(uploads.length + claude.calls.length + g.sent.length, 0);
  await c.say('hello there');
  assert.doesNotMatch(claude.calls[0].prompt, /send drafts/);
  assert.match(claude.calls[0].prompt, /Aurora/);
});
