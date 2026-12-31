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
  assert.equal(got.length, 0);
  await go('/v1/projects/start', { prompt: 'x' }); // the owner's own default may be "full": not from a phone
  await go('/v1/projects/start', { prompt: 'x', mode: 'plan' });
  assert.deepEqual(got.map((r) => r.body.mode), ['ask', 'plan']);
  await assert.rejects(go('/v1/answer', { behavior: 'allow' }), /on your computer/);
});
