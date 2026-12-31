// Owner requests are bound to an action, time and one-use nonce. No identity or
// request content is recorded; only random nonces are retained briefly.
import { unhex } from './protocol.mjs';

const encoder = new TextEncoder();
const WINDOW_MS = 60_000;
const ACTIONS = new Set(['health', 'turn-off', 'turn-on']);

export function ownerRequestBytes(action, time, nonce) {
  return encoder.encode(JSON.stringify(['crew-relay-owner', 1, action, time, nonce]));
}

export async function authenticateOwner({ ownerKey, request, storage, now = Date.now() }) {
  const { action, time, nonce, signature } = request || {};
  if (!/^[0-9a-f]{64}$/.test(ownerKey || '') || !ACTIONS.has(action) ||
      !Number.isSafeInteger(time) || Math.abs(now - time) > WINDOW_MS ||
      !/^[0-9a-f]{64}$/.test(nonce || '') || !/^[0-9a-f]{128}$/.test(signature || '')) return false;
  try {
    const key = await crypto.subtle.importKey('raw', unhex(ownerKey, 32), 'Ed25519', false, ['verify']);
    if (!await crypto.subtle.verify('Ed25519', key, unhex(signature, 64), ownerRequestBytes(action, time, nonce))) return false;
    // A transaction is mandatory: two identical requests cannot both succeed.
    if (typeof storage?.transaction !== 'function') return false;
    return await storage.transaction(async (store) => {
      const keyName = `owner-nonce:${nonce}`;
      if (await store.get(keyName)) return false;
      await store.put(keyName, time + WINDOW_MS);
      return true;
    });
  } catch {
    return false;
  }
}

// Called by an alarm, never on the unauthenticated request path.
export async function pruneOwnerNonces(storage, now = Date.now()) {
  const records = await storage.list({ prefix: 'owner-nonce:' });
  const expired = [...records].filter(([, until]) => typeof until === 'number' && until < now).map(([key]) => key);
  if (expired.length) await storage.delete(expired);
}
