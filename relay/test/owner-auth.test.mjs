import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticateOwner, ownerRequestBytes, pruneOwnerNonces } from '../owner-auth.mjs';
import { exportIdentity, newIdentityKey, randomNonce, hex } from '../protocol.mjs';

function storage() {
  const data = new Map();
  let tail = Promise.resolve();
  const store = {
    async get(k) { return data.get(k); },
    async put(k, v) { data.set(k, v); },
    async list({ prefix }) { return new Map([...data].filter(([k]) => k.startsWith(prefix))); },
    async delete(keys) { for (const k of keys) data.delete(k); },
    transaction(fn) { const result = tail.then(() => fn(store)); tail = result.catch(() => {}); return result; },
  };
  return store;
}

test('owner signatures bind the action and reject absent, wrong, stale and replayed requests', async () => {
  const owner = await newIdentityKey();
  const other = await newIdentityKey();
  const ownerKey = await exportIdentity(owner.publicKey);
  const now = 1_000_000;
  const store = storage();
  const request = { action: 'health', time: now, nonce: randomNonce() };
  request.signature = hex(await crypto.subtle.sign('Ed25519', owner.privateKey, ownerRequestBytes(request.action, request.time, request.nonce)));
  const check = (overrides = {}) => authenticateOwner({ ownerKey, request, storage: store, now, ...overrides });
  assert.equal(await check({ ownerKey: '' }), false);
  assert.equal(await check({ ownerKey: await exportIdentity(other.publicKey) }), false);
  assert.equal(await check({ request: { ...request, action: 'turn-off' } }), false);
  assert.equal(await check({ now: now + 60_001 }), false);
  const concurrent = await Promise.all([check(), check()]);
  assert.equal(concurrent.filter(Boolean).length, 1);
  assert.equal(await check(), false);
  await pruneOwnerNonces(store, now + 60_001);
  assert.equal((await store.list({ prefix: 'owner-nonce:' })).size, 0);
});
