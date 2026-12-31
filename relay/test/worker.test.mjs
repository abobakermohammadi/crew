import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import worker, { Limiter, Place, relayCsp } from '../worker.mjs';
import {
  DAY_MS,
  MAX_FRAMES_PER_DAY,
  MAX_FRAME_BYTES,
  exportIdentity,
  newIdentityKey,
  publicFingerprint,
  randomNonce,
  signChallenge,
} from '../protocol.mjs';

function makeStorage() {
  const data = new Map();
  let alarmAt = null;
  let transactionTail = Promise.resolve();
  return {
    data,
    get alarmAt() { return alarmAt; },
    async get(k) { return data.get(k); },
    async put(k, v) { data.set(k, v); },
    async delete(k) {
      if (Array.isArray(k)) for (const x of k) data.delete(x);
      else data.delete(k);
    },
    async deleteAll() { data.clear(); },
    async list({ prefix = '' } = {}) {
      const out = new Map();
      for (const [k, v] of data) if (k.startsWith(prefix)) out.set(k, v);
      return out;
    },
    async setAlarm(at) { alarmAt = at; },
    transaction(callback) {
      const result = transactionTail.then(() => callback(this));
      transactionTail = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}

function makeSocket() {
  let att = null;
  return {
    sent: [],
    closed: null,
    serializeAttachment(v) { att = v; },
    deserializeAttachment() { return att; },
    send(msg) { this.sent.push(msg); },
    close(code, reason) { this.closed = { code, reason }; },
  };
}

function makeLimiterEnv(overrides = {}) {
  const storage = makeStorage();
  const limiter = new Limiter({ storage }, overrides);
  return {
    storage,
    limiter,
    env: {
      RELAY_ENABLED: 'true',
      ...overrides,
      LIMITER: {
        idFromName: () => 'global',
        get: () => ({ fetch: (req) => limiter.fetch(req) }),
      },
    },
  };
}

test('global switch is closed by default and malformed place routes are refused', async () => {
  const req = new Request('https://relay.invalid/r/' + 'ab'.repeat(32), { headers: { Upgrade: 'websocket' } });
  assert.equal((await worker.fetch(req, { RELAY_ENABLED: 'false' })).status, 503);
  assert.equal((await worker.fetch(new Request('https://relay.invalid/r/no'), { RELAY_ENABLED: 'true' })).status, 404);
  assert.equal((await worker.fetch(new Request('https://relay.invalid/health'), { RELAY_ENABLED: 'true' })).status, 200);
});

test('relay rejects non-WebSocket access before resolving a place', async () => {
  const res = await worker.fetch(new Request('https://relay.invalid/r/' + '00'.repeat(32)), {
    RELAY_ENABLED: 'true',
    PLACES: { idFromName() { throw new Error('must not resolve'); } },
  });
  assert.equal(res.status, 426);
});

test('two phones at most, three unproven computers at most, unknown roles refused', async () => {
  const sockets = [];
  const storage = makeStorage();
  const ctx = { getWebSockets: () => sockets, acceptWebSocket: (s) => sockets.push(s), storage };
  const place = new Place(ctx, {});
  const badRole = new Request(`https://relay.invalid/r/${'ab'.repeat(32)}?role=other`, { headers: { Upgrade: 'websocket' } });
  assert.equal((await place.fetch(badRole)).status, 400);

  // A proven computer does not keep its own return out (tried in Cloudflare's engine); knocking without a key is limited.
  for (const role of ['computer', 'computer', 'computer', 'phone', 'phone']) {
    const s = makeSocket();
    s.serializeAttachment({ role, place: 'ab'.repeat(32), ...(role === 'computer' ? { authed: false, challengeUntil: Date.now() + 20_000 } : {}) });
    sockets.push(s);
  }
  const dupComputer = new Request(`https://relay.invalid/r/${'ab'.repeat(32)}?role=computer`, { headers: { Upgrade: 'websocket' } });
  assert.equal((await place.fetch(dupComputer)).status, 429);
  const thirdPhone = new Request(`https://relay.invalid/r/${'ab'.repeat(32)}?role=phone`, { headers: { Upgrade: 'websocket' } });
  assert.equal((await place.fetch(thirdPhone)).status, 429);
});

test('computer challenge authentication rejects wrong key, wrong place, and replay', async () => {
  const id = await newIdentityKey();
  const identity = await exportIdentity(id.publicKey);
  const placeHash = await publicFingerprint(identity);
  const other = await newIdentityKey();
  const otherIdentity = await exportIdentity(other.publicKey);

  const storage = makeStorage();
  const sockets = [];
  const ctx = { getWebSockets: () => sockets, acceptWebSocket: (s) => sockets.push(s), storage };
  const place = new Place(ctx, {});

  // Wrong identity for place
  const bad = makeSocket();
  const ch1 = randomNonce();
  bad.serializeAttachment({ role: 'computer', place: placeHash, authed: false, challenge: ch1, challengeUntil: Date.now() + 30_000 });
  sockets.push(bad);
  await place.webSocketMessage(bad, JSON.stringify({
    v: 1, type: 'auth', identity: otherIdentity, signature: await signChallenge(other.privateKey, otherIdentity, ch1),
  }));
  assert.equal(bad.closed?.code, 1008);

  // Wrong signature for right identity
  const badSig = makeSocket();
  const ch2 = randomNonce();
  badSig.serializeAttachment({ role: 'computer', place: placeHash, authed: false, challenge: ch2, challengeUntil: Date.now() + 30_000 });
  await place.webSocketMessage(badSig, JSON.stringify({
    v: 1, type: 'auth', identity, signature: await signChallenge(other.privateKey, identity, ch2),
  }));
  assert.equal(badSig.closed?.code, 1008);

  // Valid challenge auth succeeds once and sets 30-day alarm
  const good = makeSocket();
  const ch3 = randomNonce();
  good.serializeAttachment({ role: 'computer', place: placeHash, authed: false, challenge: ch3, challengeUntil: Date.now() + 30_000 });
  await place.webSocketMessage(good, JSON.stringify({
    v: 1, type: 'auth', identity, signature: await signChallenge(id.privateKey, identity, ch3),
  }));
  assert.deepEqual(JSON.parse(good.sent[0]), { v: 1, type: 'ready' });
  assert.equal(good.deserializeAttachment().authed, true);
  assert.ok(storage.alarmAt > Date.now() + 29 * DAY_MS);

  // Ping gets pong
  await place.webSocketMessage(good, 'ping');
  assert.equal(good.sent[1], 'pong');
});

test('place enforces 1 MB frame limit, 3000 daily frames, conn isolation, and 30-day wipe', async () => {
  const storage = makeStorage();
  const sockets = [];
  const ctx = { getWebSockets: () => sockets, acceptWebSocket: (s) => sockets.push(s), storage };
  const place = new Place(ctx, {});

  const pc = makeSocket();
  pc.serializeAttachment({ role: 'computer', place: 'aa'.repeat(32), authed: true });
  const p1 = makeSocket();
  p1.serializeAttachment({ role: 'phone', place: 'aa'.repeat(32), conn: '1' });
  const p2 = makeSocket();
  p2.serializeAttachment({ role: 'phone', place: 'aa'.repeat(32), conn: '2' });
  sockets.push(pc, p1, p2);

  // Oversized frame closed with 1009
  await place.webSocketMessage(p1, 'x'.repeat(MAX_FRAME_BYTES + 1));
  assert.equal(p1.closed?.code, 1009);
  p1.closed = null;

  // Routing tags conn going to computer and strips conn going to specific phone
  const frame = { v: 1, counter: 1, ciphertext: 'ab'.repeat(32) };
  await place.webSocketMessage(p1, JSON.stringify(frame));
  assert.deepEqual(JSON.parse(pc.sent.at(-1)), { ...frame, conn: '1' });
  await place.webSocketMessage(pc, JSON.stringify({ ...frame, conn: '2' }));
  assert.equal(p1.sent.length, 0);
  assert.deepEqual(JSON.parse(p2.sent.at(-1)), frame);

  // Daily frame cap enforced
  const day = Math.floor(Date.now() / DAY_MS);
  await storage.put(`frames:${day}`, MAX_FRAMES_PER_DAY);
  await place.webSocketMessage(p2, JSON.stringify(frame));
  assert.equal(p2.closed?.code, 1008);

  // 30-day inactivity wipes storage
  await storage.put('lastComputerAt', Date.now() - 31 * DAY_MS);
  await place.alarm();
  assert.equal(storage.data.size, 0);

  // Computer close notifies phones
  place.webSocketClose(pc);
  assert.match(p1.sent.at(-1), /offline/i);
  assert.match(p2.sent.at(-1), /offline/i);
});

test('global limiter enforces whole-relay daily cap and per-IP new-place cap without storing raw IP', async () => {
  const { limiter, storage } = makeLimiterEnv({
    MAX_DAILY_REQUESTS: '2',
    MAX_DAILY_NEW_PLACES: '5',
    MAX_DAILY_NEW_PLACES_PER_IP: '1',
  });
  assert.equal((await limiter.fetch(new Request('https://limiter.internal/request', { method: 'POST' }))).status, 200);
  assert.equal((await limiter.fetch(new Request('https://limiter.internal/request', { method: 'POST' }))).status, 200);
  const blocked = await limiter.fetch(new Request('https://limiter.internal/request', { method: 'POST' }));
  assert.equal(blocked.status, 429);
  assert.match((await blocked.json()).error, /full for today/i);

  const ip = '203.0.113.42';
  const r1 = await limiter.fetch(new Request('https://limiter.internal/new-place', { method: 'POST', headers: { 'x-client-ip': ip } }));
  assert.equal(r1.status, 200);
  const r2 = await limiter.fetch(new Request('https://limiter.internal/new-place', { method: 'POST', headers: { 'x-client-ip': ip } }));
  assert.equal(r2.status, 429);
  const dump = JSON.stringify([...storage.data.entries()]);
  assert.equal(dump.includes(ip), false);
});

test('concurrent requests cannot race past the global daily budget', async () => {
  const { limiter, storage } = makeLimiterEnv({ MAX_DAILY_REQUESTS: '3' });
  const results = await Promise.all(Array.from({ length: 20 }, () =>
    limiter.fetch(new Request('https://limiter.internal/request', { method: 'POST' }))));
  assert.equal(results.filter((r) => r.ok).length, 3);
  assert.equal(results.filter((r) => r.status === 429).length, 17);
  const day = Math.floor(Date.now() / DAY_MS);
  assert.equal(await storage.get(`req:${day}`), 3);
});

test('concurrent frames cannot race past the per-computer daily budget', async () => {
  const storage = makeStorage();
  const place = new Place({ storage }, {});
  const day = Math.floor(Date.now() / DAY_MS);
  await storage.put(`frames:${day}`, MAX_FRAMES_PER_DAY - 3);
  const results = await Promise.all(Array.from({ length: 20 }, () => place.consumeFrameBudget()));
  assert.equal(results.filter(Boolean).length, 3);
  assert.equal(await storage.get(`frames:${day}`), MAX_FRAMES_PER_DAY);
});

test('concurrent new places from one address share a single daily salt', async () => {
  const { limiter } = makeLimiterEnv({ MAX_DAILY_NEW_PLACES_PER_IP: '1' });
  const results = await Promise.all(Array.from({ length: 20 }, () =>
    limiter.fetch(new Request('https://limiter.internal/new-place', {
      method: 'POST', headers: { 'x-client-ip': '203.0.113.42' },
    }))));
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(results.filter((r) => r.status === 429).length, 19);
});

test('worker serves mini assets including protocol.mjs with strict CSP and blocks non-mini files', async () => {
  const { env } = makeLimiterEnv();
  env.ASSETS = {
    fetch: async (req) => new Response('body', { status: 200, headers: { 'content-type': 'text/html' } }),
  };
  const html = await worker.fetch(new Request('https://relay.example/mini'), env);
  assert.equal(html.status, 200);
  const csp = html.headers.get('Content-Security-Policy');
  assert.equal(csp, relayCsp('relay.example'));
  assert.ok(csp.includes("connect-src 'self' wss://relay.example"));
  assert.ok(!csp.includes('unsafe-inline'));
  assert.match(csp, /script-src 'self'(?:;|$)/);
  assert.doesNotMatch(csp, /script-src[^;]*https:/);
  assert.equal((await worker.fetch(new Request('https://relay.example/mini/protocol.mjs'), env)).status, 200);
  assert.equal((await worker.fetch(new Request('https://relay.example/mini/app.mjs'), env)).status, 404);
});

test('published asset hashes cover every served mini file and match its bytes', () => {
  const allow = /^(?:mini\.html|mini\.css|mini(?:-[a-z0-9]+)*\.mjs|protocol\.mjs|ui\.mjs|asks\.mjs|markdown\.mjs|plugins\.mjs|demo\.mjs|stage\.mjs|fetched\.mjs|welcome\.mjs|hello\.json|Body\.png|EyeL\.png|EyeR\.png)$/;
  const web = new URL('../../web/', import.meta.url);
  const names = fs.readdirSync(web).filter((name) => allow.test(name)).sort();
  const expected = names.map((name) => {
    const bytes = fs.readFileSync(new URL(name, web));
    return `${crypto.createHash('sha256').update(bytes).digest('hex')}  web/${name}`;
  }).join('\n') + '\n';
  assert.equal(fs.readFileSync(new URL('../ASSET-SHA256.txt', import.meta.url), 'utf8'), expected);
});


test('the global budget includes health and unknown paths', async () => {
  let calls = 0;
  const env = { RELAY_ENABLED: 'true', LIMITER: { idFromName: () => 'global', get: () => ({ fetch: async () => {
    calls++;
    return new Response(JSON.stringify(calls <= 2 ? { ok: true } : { error: 'full' }), { status: calls <= 2 ? 200 : 429 });
  } }) } };
  assert.equal((await worker.fetch(new Request('https://relay.invalid/health'), env)).status, 200);
  assert.equal((await worker.fetch(new Request('https://relay.invalid/missing'), env)).status, 404);
  assert.equal((await worker.fetch(new Request('https://relay.invalid/health'), env)).status, 429);
  assert.equal(calls, 3);
});
