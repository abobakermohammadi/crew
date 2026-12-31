// Single-process end-to-end test: fake Telegram Bot API + real relay Place/Limiter DOs
// over local WebSockets + real computer relay client + real mini app relay transport.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Limiter, Place } from '../../relay/worker.mjs';
import { createRelayClient } from '../relay.mjs';
import { createTelegramSetup } from '../telegram.mjs';
import { createRelayTransport } from '../../web/mini-api.mjs';
import {
  VERSION,
  exchangePublic,
  newExchangeKey,
  parsePlaceFragment,
  randomNonce,
} from '../../relay/protocol.mjs';

const BOT_TOKEN = '123456789:' + 'B'.repeat(35);
const OWNER_ID = 777001;
const STRANGER_ID = 999002;

function signInitData(userId, atSec = Math.floor(Date.now() / 1000), token = BOT_TOKEN) {
  const p = new URLSearchParams({ auth_date: String(atSec), user: JSON.stringify({ id: userId, first_name: 'Owner' }) });
  const check = [...p].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  p.set('hash', crypto.createHmac('sha256', key).update(check).digest('hex'));
  return p.toString();
}

// In-process sockets exercise the actual Place frame handler without opening a port.
function makeDoStorage() {
  const map = new Map();
  return {
    async get(k) { return map.get(k); },
    async put(k, v) { map.set(k, v); },
    async delete(k) { for (const x of Array.isArray(k) ? k : [k]) map.delete(x); },
    async deleteAll() { map.clear(); },
    async setAlarm() {},
  };
}

function startFakeRelay() {
  const seenByRelay = [];
  const places = new Map();
  class FakeSocket extends EventTarget {
    constructor(address) {
      super();
      this.readyState = 0;
      const url = new URL(address);
      const match = /^\/r\/([0-9a-f]{64})$/.exec(url.pathname);
      const role = url.searchParams.get('role');
      if (!match || !['computer', 'phone'].includes(role)) throw new Error('Invalid connection');
      const placeId = match[1];
      if (!places.has(placeId)) {
        const sockets = [];
        const ctx = { getWebSockets: () => sockets, storage: makeDoStorage() };
        places.set(placeId, { place: new Place(ctx, {}), sockets });
      }
      const { place, sockets } = places.get(placeId);
      const phones = sockets.filter(s => s.deserializeAttachment()?.role === 'phone');
      let att;
      const client = this;
      const server = {
        serializeAttachment(v) { att = v; },
        deserializeAttachment() { return att; },
        send(data) { setTimeout(() => { if (client.readyState === 1) client.dispatchEvent(new MessageEvent('message', { data })); }, 0); },
        close() { client.close(); },
      };
      this.send = data => {
        if (this.readyState !== 1) throw new Error('Socket closed');
        seenByRelay.push(data);
        this.queue = (this.queue || Promise.resolve()).then(() => place.webSocketMessage(server, data));
      };
      this.close = () => {
        if (this.readyState === 3) return;
        this.readyState = 3;
        const i = sockets.indexOf(server);
        if (i >= 0) sockets.splice(i, 1);
        place.webSocketClose(server);
        setTimeout(() => this.dispatchEvent(new Event('close')), 0);
      };
      if ((role === 'computer' && sockets.some(s => s.deserializeAttachment()?.role === 'computer')) || phones.length >= 2 && role === 'phone') {
        setTimeout(() => this.close(), 0);
        return;
      }
      if (role === 'computer') {
        const challenge = randomNonce();
        att = { role, place: placeId, authed: false, challenge, challengeUntil: Date.now() + 30000 };
        sockets.push(server);
        setTimeout(() => {
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
          server.send(JSON.stringify({ v: VERSION, type: 'challenge', challenge }));
        }, 0);
      } else {
        const used = new Set(phones.map(s => s.deserializeAttachment().conn));
        att = { role, place: placeId, conn: used.has('1') ? '2' : '1' };
        sockets.push(server);
        setTimeout(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); }, 0);
      }
    }
  }
  return { url: 'http://127.0.0.1:12345', seenByRelay, WebSocket: FakeSocket, close() {} };
}

function makeMemoryStore() {
  let value = null;
  return { get: () => value, set: (v) => { value = v; } };
}

async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for condition');
}

test('end-to-end: fake Telegram + relay + gateway + mini app full lifecycle and attacker checks', async (t) => {
  const relayServer = await startFakeRelay();
  t.after(() => relayServer.close());

  const tgCalls = [];
  let menuButtonUrl = '';
  const waitingUpdates = [];
  const fakeFetch = async (url, init) => {
    const method = url.split('/').at(-1);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    tgCalls.push({ method, body });
    if (method === 'setChatMenuButton' && body.menu_button?.web_app?.url) {
      menuButtonUrl = body.menu_button.web_app.url;
    }
    if (method === 'getUpdates') {
      if (!body.timeout) return { json: async () => ({ ok: true, result: [] }) };
      return new Promise((resolve, reject) => {
        const deliver = (updates) => resolve({ json: async () => ({ ok: true, result: updates }) });
        waitingUpdates.push(deliver);
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    }
    const result =
      method === 'getMe' ? { id: 123456, username: 'alfred_e2e_bot' } :
      method === 'getWebhookInfo' ? { url: '' } :
      method === 'getMyDescription' ? { description: '' } :
      method === 'getUserProfilePhotos' ? { total_count: 0 } : {};
    return { json: async () => ({ ok: true, result }) };
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-relay-e2e-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const picture = path.join(dir, 'alfred.jpg');
  fs.writeFileSync(picture, 'fake');
  let storedToken = null;
  const vault = { put: async (v) => { storedToken = v; }, get: async () => storedToken, remove: async () => { storedToken = null; } };

  let liveApprovals = [
    { id: 'safe-1', truncated: false, detail: 'swift test', tool: 'Bash', cwd: '/project' },
    { id: 'risky-1', truncated: false, detail: 'git push origin main' },
  ];
  const dispatched = [];
  let relayClient;
  const setup = createTelegramSetup({
    dir,
    vault,
    picture,
    use: async () => {},
    fetchImpl: fakeFetch,
    pause: async () => {},
    relay: (relayClient = createRelayClient({
      dir,
      credentials: () => setup.secret(),
      relayUrl: relayServer.url,
      wsImpl: relayServer.WebSocket,
      enabled: true,
      allowLoopback: true,
      projectDirs: ['/project'],
      getApproval: (id) => liveApprovals.find((a) => a.id === id) || null,
      dispatch: async (req) => {
        dispatched.push(req);
        if (req.method === 'GET' && req.path === '/v1/state') return { ok: true, approvals: liveApprovals };
        return { ok: true, handled: req.path };
      },
    })),
  });
  t.after(() => { setup.close(); relayClient.stop(); });

  // 1. Link bot and confirm owner on computer
  const startView = await setup.change({ do: 'token', token: BOT_TOKEN, look: false });
  const startCode = new URL(startView.link).searchParams.get('start');
  await waitFor(() => waitingUpdates.length > 0);
  waitingUpdates.shift()([{
    update_id: 1,
    message: { text: `/start ${startCode}`, from: { id: OWNER_ID, first_name: 'Ada' }, chat: { id: OWNER_ID, type: 'private' } },
  }]);
  await waitFor(() => setup.view().step === 'confirm');
  await setup.change({ do: 'yes', enabled: true });
  await waitFor(() => relayClient.status().connected);
  await waitFor(() => menuButtonUrl.length > 0);

  const frag = parsePlaceFragment(new URL(menuButtonUrl).hash);
  assert.ok(frag && frag.place === relayClient.place());

  // 2. Attacker with stranger initData is denied inside the lock
  const stranger = createRelayTransport({
    relayUrl: relayServer.url,
      wsImpl: relayServer.WebSocket,
    place: frag.place,
    fingerprint: frag.fingerprint,
    getInitData: () => signInitData(STRANGER_ID),
    deviceStore: makeMemoryStore(),
    allowLoopback: true,
  });
  await assert.rejects(stranger.connect(), /not paired/i);
  stranger.close();

  // 3. Attacker with pinned wrong fingerprint rejects dishonest relay identity swap immediately
  const wrongPin = createRelayTransport({
    relayUrl: relayServer.url,
      wsImpl: relayServer.WebSocket,
    place: frag.place,
    fingerprint: 'ff'.repeat(32),
    getInitData: () => signInitData(OWNER_ID),
    deviceStore: makeMemoryStore(),
    allowLoopback: true,
  });
  await assert.rejects(wrongPin.connect(), /does not match/i);
  wrongPin.close();

  // 4. Legitimate phone connects, sees same 6 digits as computer, waits for Yes
  const phoneStore = makeMemoryStore();
  let phoneState = null;
  const phone = createRelayTransport({
    relayUrl: relayServer.url,
      wsImpl: relayServer.WebSocket,
    place: frag.place,
    fingerprint: frag.fingerprint,
    getInitData: () => signInitData(OWNER_ID),
    deviceStore: phoneStore,
    label: 'Ada phone',
    allowLoopback: true,
    onState: (s) => { phoneState = s; },
  });
  const connectPromise = phone.connect();
  await waitFor(() => relayClient.status().pending.length === 1 && phoneState?.state === 'waiting');
  const pending = relayClient.status().pending[0];
  assert.equal(phoneState.code, pending.code);
  assert.match(pending.code, /^\d{6}$/);
  await assert.rejects(phone.request('GET', '/v1/state'));

  // 5. Confirm on computer -> phone gets paired and can read state
  await setup.change({ do: 'pair_yes', id: pending.id });
  await connectPromise;
  const state = await phone.request('GET', '/v1/state');
  const safe = state.approvals.find((a) => a.id === 'safe-1');
  const risky = state.approvals.find((a) => a.id === 'risky-1');
  assert.equal(safe.risky, true);
  assert.equal(risky.risky, true);

  // 6. Owner-only route refused, risky allow refused, changed text refused, harmless allow works
  await assert.rejects(phone.request('GET', '/v1/telegram'));
  await assert.rejects(phone.request('GET', '/v1/logins'));
  await assert.rejects(phone.request('POST', '/v1/answer', { approval: 'risky-1', behavior: 'allow', approvalHash: risky.approvalHash }), /computer/i);
  assert.equal((await phone.request('POST', '/v1/answer', { approval: 'risky-1', behavior: 'deny' })).ok, true);

  liveApprovals = [
    { id: 'safe-1', truncated: false, detail: 'swift test --filter SharingTests', tool: 'Bash', cwd: '/project' },
    { id: 'risky-1', truncated: false, detail: 'git push origin main' },
  ];
  await assert.rejects(phone.request('POST', '/v1/answer', { approval: 'safe-1', behavior: 'allow', approvalHash: safe.approvalHash }), /computer/i);

  const refreshed = await phone.request('GET', '/v1/state');
  const safeNow = refreshed.approvals.find((a) => a.id === 'safe-1');
  await assert.rejects(phone.request('POST', '/v1/answer', { approval: 'safe-1', behavior: 'allow', approvalHash: safeNow.approvalHash }), /computer/i);

  // 7. Reconnect with same device key resumes without re-pairing!
  phone.close();
  const phone2 = createRelayTransport({
    relayUrl: relayServer.url,
      wsImpl: relayServer.WebSocket,
    place: frag.place,
    fingerprint: frag.fingerprint,
    getInitData: () => signInitData(OWNER_ID),
    deviceStore: phoneStore,
    allowLoopback: true,
  });
  await phone2.connect();
  assert.equal(relayClient.status().pending.length, 0);
  assert.equal((await phone2.request('GET', '/v1/state')).ok, true);

  // 8. Changed phone key asks again, NEVER silently accepted!
  let changedState = null;
  const changedKeyPhone = createRelayTransport({
    relayUrl: relayServer.url,
      wsImpl: relayServer.WebSocket,
    place: frag.place,
    fingerprint: frag.fingerprint,
    getInitData: () => signInitData(OWNER_ID),
    deviceStore: makeMemoryStore(),
    label: 'New phone',
    allowLoopback: true,
    onState: (s) => { changedState = s; },
  });
  const changedPromise = changedKeyPhone.connect();
  await waitFor(() => relayClient.status().pending.length === 1 && changedState?.state === 'waiting');
  await setup.change({ do: 'pair_no', id: relayClient.status().pending[0].id });
  await assert.rejects(changedPromise);
  changedKeyPhone.close();

  // 9. Relay never saw bot token, owner id, initData, or plaintext commands!
  const relayLog = relayServer.seenByRelay.join('\n');
  assert.equal(relayLog.includes(BOT_TOKEN), false);
  assert.equal(relayLog.includes(String(OWNER_ID)), false);
  assert.equal(relayLog.includes('git push origin main'), false);
  assert.equal(relayLog.includes('initData'), false);
  assert.equal(relayLog.includes('auth_date'), false);

  // 10. Disconnect all phones revokes immediately!
  await setup.change({ do: 'disconnect_all' });
  await waitFor(() => phone2.state === 'revoked');
  await assert.rejects(phone2.request('GET', '/v1/state'));
  phone2.close();
  assert.equal(setup.view().miniApp.phones.length, 0);

  // 11. Sanity: forged hello from random key cannot break computer
  const rogue = await newExchangeKey();
  const ws = new relayServer.WebSocket(`ws://127.0.0.1:12345/r/${frag.place}?role=phone`);
  await new Promise((resolve) => ws.addEventListener('open', resolve));
  ws.send(JSON.stringify({ v: VERSION, type: 'hello', phoneKey: await exchangePublic(rogue.publicKey), phoneNonce: randomNonce() }));
  const welcome = await new Promise((resolve) => ws.addEventListener('message', (e) => resolve(JSON.parse(e.data)), { once: true }));
  assert.equal(welcome.type, 'welcome');
  ws.close();
});
