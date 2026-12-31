import assert from 'node:assert/strict';
import test from 'node:test';
import { createRelayGate } from '../relay.mjs';

test('a phone never starts or turns a chat into one that asks nothing', async () => {
  const got = [], key = '04' + 'a'.repeat(128);
  const gate = createRelayGate({ credentials: () => null, getApproval: () => null, dispatch: async (r) => (got.push(r), {}) });
  gate.allowPaired(key);
  const go = (path, body) => gate.request(key, { method: 'POST', path, body });
  for (const body of [{ mode: 'full' }, { mode: 'edits' }, { mode: ['full'] }, { permissionMode: 'bypassPermissions' }, { confirmFull: true }, { choice: { mode: 'full' } }, { list: [{ allowAll: 1 }] }, { mode: 'FULL' }])
    await assert.rejects(go('/v1/projects/start', { prompt: 'x', ...body }), /on your computer/, JSON.stringify(body));
  await assert.rejects(go('/v1/queue', { text: 'x', confirmFull: true }), /on your computer/);
  await assert.rejects(go('/v1/projects/start', { prompt: 'x', folder: '/tmp/folder' }), /on your computer/);
  assert.equal(got.length, 0);
  await go('/v1/projects/start', { prompt: 'x' }); // the owner's own default may be "full": not from a phone
  await go('/v1/projects/start', { prompt: 'x', mode: 'plan' });
  assert.deepEqual(got.map((r) => r.body.mode), ['ask', 'plan']);
  await assert.rejects(go('/v1/answer', { behavior: 'allow' }), /on your computer/);
});

test('from the phone a chat gets another model, and nothing else of its settings', async () => {
  const got = [], key = '04' + 'b'.repeat(128);
  const gate = createRelayGate({ credentials: () => null, getApproval: () => null, dispatch: async (r) => (got.push(r), { ok: true }) });
  gate.allowPaired(key);
  const go = (body, path = '/v1/session/config', method = 'POST') => gate.request(key, { method, path, body });
  await go({ agent: 'a', model: 'opus', effort: 'high' });
  await go({ agent: 'chief', harness: 'claude', model: 'opus' });
  await go({ agent: 'a', harness: 'codex', model: 'gpt', confirmHandoff: true });
  assert.equal(got.length, 3);
  for (const body of [{ agent: 'a', harness: 'codex', model: 'opus' }, { agent: 'a', model: 'opus', mode: 'full' }, { agent: 'a', model: 'opus', confirmFull: true }, { agent: 'a', model: { x: 1 } }, { agent: 'a' }, [], null, { agent: 'a', model: 'opus', scope: 'all' }])
    await assert.rejects(go(body), /on your computer/);
  await assert.rejects(go({ agent: 'a', model: 'opus' }, '/v1/session/other'), /on your computer/);
  assert.equal(got.length, 3);
});
