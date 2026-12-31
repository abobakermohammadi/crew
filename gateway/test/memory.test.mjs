import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createOwnerMessages } from '../owner-messages.mjs';
import { until, world } from './helpers.mjs';

test('local sessions exclude tool results, generated, queued, sidechain, forwarded, and undated rows', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-memory-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, '.claude/projects/fake/log.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const at = Date.now(), timestamp = new Date(at).toISOString();
  const row = (content, extra) => ({ type: 'user', timestamp, message: { role: 'user', content }, ...extra });
  const event = { type: 'event_msg', timestamp, payload: { type: 'user_message', message: 'I prefer blue' } };
  const records = [row('I prefer red'), event, row('I prefer grey', { isMeta: true }), row('I prefer sea', { agentId: 'worker' }),
    row('I prefer work', { isSidechain: true }), row('I prefer tea', { timestamp: null }), row('I prefer mint', { forwarded: true }),
    row('I prefer rice', { type: 'assistant' }), row('I prefer cake', { timestamp: new Date(at - 90000).toISOString() }),
    row([{ type: 'tool_result', content: 'I prefer soup' }, { type: 'text', text: 'I prefer gold' }]),
    { timestamp, type: 'attachment', attachment: { type: 'queued_command', prompt: 'I prefer grey' } }, row('I prefer cheese')];
  fs.writeFileSync(file, records.map(r => JSON.stringify(r)).join('\n'));
  const link = path.join(path.dirname(file), 'link.jsonl');
  fs.symlinkSync(file, link);
  const state = { current: async () => {}, sessions: () => [file, link].map(file => ({ agentId: 'a1', file, tool: 'Claude Code', at })) };
  createOwnerMessages({ home, dir: home, state }).exclude('I prefer cheese');
  const messages = await createOwnerMessages({ home, dir: home, state }).read(at - 1000);
  assert.deepEqual(messages.map(m => m.text).sort(), ['I prefer blue', 'I prefer red']);
  assert.ok(messages.every(m => m.role === 'owner' && m.typed && m.chat === 'a1' && m.at === at));
  assert.doesNotMatch(fs.readFileSync(path.join(home, 'non-owner.sha256'), 'utf8'), /cheese/);
});

test('owner alone can list, correct, forget and pause Alfred memory', async t => {
  const real = await import('../../chief/chief.mjs');
  const { loadChiefConfig } = await import('../../chief/config.mjs');
  const w = await world({ brain: false, orca: false, extra: { modules: { projects: null,
    chief: { ...real, loadChiefConfig }, chiefDeps: { providers: [], telegram: false } } } });
  t.after(() => w.close());
  const route = '/v1/chief/memory';
  const post = body => w.call('POST', route, { body });
  for (const method of ['GET', 'POST']) {
    for (const token of [null, w.app.config.agentToken, w.app.config.machineToken]) {
      const r = await w.call(method, route, { token, headers: { 'X-Crew-Agent-Token': w.app.config.agentToken,
        'X-Crew-Machine-Token': w.app.config.machineToken }, body: method === 'POST' ? { action: 'pause', paused: true } : undefined });
      assert.equal(r.status, 401);
    }
  }
  assert.equal((await w.call('GET', route)).body.paused, false);
  const file = path.join(w.home, '.claude/projects/fake/log.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'We chose violet for checkout' } }));
  w.deck.data.sessions[0].file = file;
  w.deck.data.sessions[0].title = 'Checkout notes';
  const lead = await w.agent('Checkout notes');
  await w.call('POST', '/v1/send', { body: { agent: 'chief', text: 'what did we decide about checkout?', requestId: 'memory-recall-1' } });
  await until(async () => (await w.call('GET', '/v1/chat?agent=chief')).body.messages.some(m => m.text.includes('violet') && m.text.includes(lead.id)));
  await w.call('POST', '/v1/send', { body: { agent: 'chief', text: 'remember I prefer sailing', requestId: 'memory-test-1' } });
  await until(async () => (await w.call('GET', route)).body.items.length === 1);
  const { id } = (await w.call('GET', route)).body.items[0];
  assert.equal((await post({ action: 'correct', id, body: 'my password is unsafe' })).status, 400);
  const updated = await post({ action: 'correct', id, body: 'I prefer rowing' });
  assert.match(updated.body.profile, /rowing/);
  assert.equal((await post({ action: 'forget', id })).status, 404);
  assert.equal((await post({ action: 'forget', id: updated.body.items[0].id })).body.items.length, 0);
  assert.equal((await post({ action: 'pause', paused: 'no' })).status, 400);
  assert.equal((await post({ action: 'pause', paused: true })).body.paused, true);
});
