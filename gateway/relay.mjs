// Computer-side policy and encrypted WebSocket client for Crew's Telegram relay (docs/TELEGRAM.md).
// Never persists or logs bot tokens, Telegram ids, initData, message texts, or IP addresses.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DAY_MS,
  MAX_FRAMES_PER_DAY,
  MAX_FRAME_BYTES,
  MAX_REQUEST_BYTES,
  VERSION,
  createSession,
  exchangePublic,
  exportIdentity,
  formatPlaceFragment,
  isAllowedRelayUrl,
  isEncryptedFrame,
  isHelloMessage,
  newExchangeKey,
  newIdentityKey,
  publicFingerprint,
  randomNonce,
  relayWsUrl,
  sha256Hex,
  signChallenge,
  signHandshake,
  verifyDeviceProof,
} from '../relay/protocol.mjs';
import { isPairedPhoneRoute, verifyInitData } from './telegram-session.mjs';
import { annotateApprovals } from './relay-safety.mjs';

export const RELAY_NOTICE =
  "The app inside Telegram runs through Crew's relay. It passes on locked data and cannot read it. It can see your IP address and when you are online.";

const MAX_PENDING = 2;
const MAX_PAIRED = 8;
const PENDING_TTL_MS = 5 * 60_000;
const VALID_KEY = /^[0-9a-f]{130}$/;
const BLOCKED = /^\/v1\/(?:accounts|logins|plugins|chief|session|telegram|devices|setup|machine|browser|pc|security)(?:\/|$)/;
const cleanLabel = (raw) => String(raw || '').replace(/[\p{C}<>]/gu, '').trim().slice(0, 40) || 'Phone';

/** The model and effort of a chat may be changed from the phone, and nothing else of its settings. */
export function choosesModel(method, pathname, body) {
  if (method !== 'POST' || pathname !== '/v1/session/config' || !body || typeof body !== 'object' || Array.isArray(body)) return false;
  if (!Object.entries(body).every(([k, v]) => k === 'confirmHandoff' ? v === true :
      ['agent', 'harness', 'model', 'effort'].includes(k) && typeof v === 'string' && v.length <= 200)) return false;
  if (!body.agent || !body.model) return false;
  if (body.agent === 'chief') return !body.confirmHandoff;
  return !Object.hasOwn(body, 'harness') ? !body.confirmHandoff : body.confirmHandoff === true;
}

/** Any field, at any depth, that would let an agent work without asking. */
export function givesFreedom(value, depth = 0) {
  if (!value || typeof value !== 'object') return false;
  if (depth > 12) return true;
  return Object.entries(value).some(([key, v]) =>
    (/^(?:mode|permission_?mode|permissions?)$/i.test(key) && v != null && !['ask', 'plan', 'default'].includes(v)) ||
    (/^(?:confirm_?full|bypass|allow_?all|dangerously.*|always|remember)$/i.test(key) && v !== false && v != null) ||
    givesFreedom(v, depth + 1));
}

/**
 * Policy gate enforcing paired-phone-only routes, initData verification, 6-digit + commitment pairing,
 * daily request limits, computer-side risky/harmless approval decisions, and text-change voiding.
 */
export function createRelayGate({ credentials, dispatch, getApproval, projectDirs = () => [], now = Date.now }) {
  if (typeof credentials !== 'function' || typeof dispatch !== 'function') throw new TypeError('Missing dependencies');
  const pending = new Map();
  const paired = new Set();
  const usage = new Map();
  const shownByPhone = new Map(); // phoneKey -> Map(approvalId -> fingerprint)

  const prune = () => {
    for (const [key, entry] of pending) if (entry.until <= now()) pending.delete(key);
  };
  const dirs = () => (typeof projectDirs === 'function' ? projectDirs() : projectDirs) || [];

  return Object.freeze({
    begin({ phoneKey, initData, code, commitment }) {
      prune();
      if (!VALID_KEY.test(phoneKey || '') || !/^\d{6}$/.test(code || '') || !/^[0-9a-f]{64}$/.test(commitment || '')) {
        throw new Error('Invalid pairing');
      }
      const { token, ownerId } = credentials() || {};
      verifyInitData(initData, token, { ownerId, nowSec: Math.floor(now() / 1000) });
      if (!pending.has(phoneKey) && pending.size >= MAX_PENDING) throw new Error('Too many pending phones');
      pending.set(phoneKey, { code, commitment, until: now() + PENDING_TTL_MS });
      return { waiting: true };
    },
    pending() {
      prune();
      return [...pending].map(([key, value]) => ({ key, code: value.code, commitment: value.commitment }));
    },
    confirm(phoneKey, code, commitment) {
      prune();
      const entry = pending.get(phoneKey);
      if (!entry || entry.code !== code || entry.commitment !== commitment) throw new Error('Pairing expired or changed');
      pending.delete(phoneKey);
      paired.add(phoneKey);
    },
    disconnectAll() {
      pending.clear();
      paired.clear();
      shownByPhone.clear();
    },
    allowPaired(phoneKey) {
      if (!VALID_KEY.test(phoneKey || '')) throw new Error('Invalid phone key');
      paired.add(phoneKey);
    },
    revokePaired(phoneKey) {
      pending.delete(phoneKey);
      paired.delete(phoneKey);
      shownByPhone.delete(phoneKey);
    },
    async request(phoneKey, request, { shownApprovals } = {}) {
      if (!paired.has(phoneKey)) throw new Error('Phone not paired');
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('Invalid request');
      const { method, path: reqPath, body } = request;
      if (!['GET', 'POST'].includes(method) || typeof reqPath !== 'string' || reqPath.length > 2048 || !reqPath.startsWith('/v1/') || reqPath.includes('#')) {
        throw new Error('Invalid request');
      }
      const parsed = new URL(reqPath, 'https://local.invalid');
      if (parsed.origin !== 'https://local.invalid' || parsed.pathname !== reqPath.split('?')[0] || (BLOCKED.test(parsed.pathname) && !choosesModel(method, parsed.pathname, body)) || !isPairedPhoneRoute(method, parsed.pathname)) {
        throw new Error('Do this on your computer');
      }
      let encoded;
      try {
        encoded = JSON.stringify(request);
      } catch {
        throw new Error('Invalid request');
      }
      if (typeof encoded !== 'string' || new TextEncoder().encode(encoded).length > MAX_REQUEST_BYTES) {
        throw new Error('Request too large');
      }

      if (method === 'POST' && parsed.pathname === '/v1/answer') {
        const behavior = body?.behavior;
        // The approval can change between reading it and dispatching the answer.
        // Until those operations are atomic, every allow must happen on the computer.
        if (behavior !== 'deny') throw new Error('Allow this on your computer');
      }

      // A phone never gives an agent more freedom than "Ask me": a chat that asks nothing would go around the rule above.
      // Rooms spend for hours: starting one and changing the rules of all stays on the computer. Watching and writing in one is fine.
      if (method === 'POST' && /^\/v1\/rooms(?:\/rules)?$/.test(parsed.pathname)) throw new Error('Do this on your computer');
      if (method === 'POST' && parsed.pathname === '/v1/projects/start' && body?.folder !== undefined) throw new Error('Choose the folder on your computer');
      if (method === 'POST' && givesFreedom(body)) throw new Error('Choose this on your computer');
      const sent = method === 'POST' && parsed.pathname === '/v1/projects/start' && body?.mode !== 'plan' ? { ...body, mode: 'ask' } : body;

      const day = Math.floor(now() / DAY_MS);
      const used = usage.get(phoneKey);
      if (used?.day === day && used.count >= MAX_FRAMES_PER_DAY) throw new Error('Daily limit reached');
      usage.set(phoneKey, { day, count: used?.day === day ? used.count + 1 : 1 });

      const result = await dispatch({ method, path: reqPath, body: sent });
      if (method === 'GET' && parsed.pathname === '/v1/state') {
        const annotated = annotateApprovals(result, { projectDirs: dirs() });
        const targetMap = shownApprovals || new Map();
        for (const [id, fp] of annotated.shown) targetMap.set(id, fp);
        if (!shownApprovals) shownByPhone.set(phoneKey, targetMap);
        return annotated.body;
      }
      return result;
    },
  });
}

async function loadOrCreateIdentity(saved) {
  if (saved?.identityPrivateJwk && saved?.identityPublicHex) {
    try {
      const privateKey = await globalThis.crypto.subtle.importKey('jwk', saved.identityPrivateJwk, 'Ed25519', true, ['sign']);
      const publicKey = saved.identityPublicHex;
      const place = await publicFingerprint(publicKey);
      return { privateKey, publicKey, place, jwk: saved.identityPrivateJwk };
    } catch {}
  }
  const pair = await newIdentityKey();
  const publicKey = await exportIdentity(pair.publicKey);
  const jwk = await globalThis.crypto.subtle.exportKey('jwk', pair.privateKey);
  const place = await publicFingerprint(publicKey);
  return { privateKey: pair.privateKey, publicKey, place, jwk };
}

/**
 * Outbound relay client on the computer. Manages Ed25519 identity, paired phone keys,
 * 6-digit pairing confirmations, encrypted sessions, and reconnects.
 */
export function createRelayClient({
  dir,
  credentials,
  dispatch,
  getApproval,
  projectDirs = () => [],
  relayUrl: defaultRelayUrl = '',
  enabled: defaultEnabled = true,
  allowLoopback = false,
  wsImpl = globalThis.WebSocket,
  onChange = () => {},
  now = Date.now,
  pingMs = 25_000,
}) {
  const file = dir ? path.join(dir, 'telegram-relay.json') : null;
  let saved = null;
  if (file) {
    try {
      saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {}
  }

  let enabled = typeof saved?.enabled === 'boolean' ? saved.enabled : Boolean(defaultEnabled);
  let managedAddress = saved?.managedAddress === true || typeof saved?.relayUrl !== 'string';
  let relayUrl = !managedAddress && typeof saved?.relayUrl === 'string'
    ? (isAllowedRelayUrl(saved.relayUrl, { allowLoopback }) || '')
    : (isAllowedRelayUrl(defaultRelayUrl, { allowLoopback }) || '');
  let pairedPhones = Array.isArray(saved?.phones)
    ? saved.phones.filter((p) => p && typeof p.id === 'string' && VALID_KEY.test(p.deviceKey || ''))
    : [];

  let identity = null; // { privateKey, publicKey, place, jwk }
  let socket = null;
  let ready = false;
  let stopped = true;
  let reconnectTimer = null;
  let pingTimer = null;
  let backoffMs = 1000;
  let connectPromise = null;

  const conns = new Map(); // conn -> { session, state: 'handshake'|'waiting'|'paired', deviceKey, phoneId, label, pendingId, shownApprovals }
  const pendingPairs = new Map(); // pendingId -> { id, conn, deviceKey, code, commitment, label, at, until }

  const gate = createRelayGate({ credentials, dispatch, getApproval, projectDirs, now });
  for (const p of pairedPhones) gate.allowPaired(p.deviceKey);

  const persist = () => {
    if (!file || !identity) return;
    const data = {
      v: VERSION,
      enabled,
      relayUrl,
      managedAddress,
      identityPublicHex: identity.publicKey,
      identityPrivateJwk: identity.jwk,
      phones: pairedPhones,
    };
    const next = `${file}.new`;
    fs.writeFileSync(next, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(next, file);
  };

  const prunePending = () => {
    const t = now();
    for (const [id, entry] of pendingPairs) {
      if (entry.until <= t) pendingPairs.delete(id);
    }
  };

  const sendRaw = (obj) => {
    if (!socket || socket.readyState !== 1) return false;
    const text = JSON.stringify(obj);
    if (new TextEncoder().encode(text).byteLength > MAX_FRAME_BYTES) return false;
    socket.send(text);
    return true;
  };

  const sendSealed = async (conn, entry, payload) => {
    if (!entry?.session) return false;
    const frame = await entry.session.seal(payload);
    return sendRaw({ ...frame, conn });
  };

  const notify = () => {
    try { onChange(status()); } catch {}
  };

  const menuUrl = () => {
    if (!enabled || !relayUrl || !identity) return null;
    const base = isAllowedRelayUrl(relayUrl, { allowLoopback });
    if (!base) return null;
    return `${base}/mini${formatPlaceFragment({ place: identity.place, fingerprint: identity.place })}`;
  };

  const status = () => {
    prunePending();
    return {
      enabled,
      relayUrl,
      active: Boolean(enabled && relayUrl && credentials()),
      connected: Boolean(ready && socket && socket.readyState === 1),
      ...(identity ? { place: identity.place, fingerprint: identity.place } : {}),
      menuUrl: menuUrl(),
      notice: RELAY_NOTICE,
      pending: [...pendingPairs.values()].map((p) => ({
        id: p.id,
        code: p.code,
        label: p.label,
        at: p.at,
      })),
      phones: pairedPhones.map((p) => ({
        id: p.id,
        label: p.label,
        addedAt: p.addedAt,
        lastSeenAt: p.lastSeenAt,
      })),
    };
  };

  async function ensureIdentity() {
    if (!identity) {
      identity = await loadOrCreateIdentity(saved);
      persist();
    }
    return identity;
  }

  async function handleHello(conn, msg) {
    const id = await ensureIdentity();
    const exchange = await newExchangeKey();
    const computerKey = await exchangePublic(exchange.publicKey);
    const computerNonce = randomNonce();
    const fields = {
      identity: id.publicKey,
      computerKey,
      computerNonce,
      phoneKey: msg.phoneKey,
      phoneNonce: msg.phoneNonce,
    };
    const signature = await signHandshake(id.privateKey, fields);
    const session = await createSession({
      role: 'computer',
      privateKey: exchange.privateKey,
      computerIdentity: id.publicKey,
      computerKey,
      phoneKey: msg.phoneKey,
      computerNonce,
      phoneNonce: msg.phoneNonce,
    });
    // Drop any stale pending pairing previously attached to this slot.
    const prev = conns.get(conn);
    if (prev?.pendingId) pendingPairs.delete(prev.pendingId);
    conns.set(conn, {
      session,
      state: 'handshake',
      deviceKey: '',
      phoneId: '',
      label: 'Phone',
      pendingId: '',
      shownApprovals: new Map(),
    });
    sendRaw({
      v: VERSION,
      type: 'welcome',
      conn,
      computerIdentity: id.publicKey,
      computerKey,
      computerNonce,
      signature,
    });
  }

  async function handleDecrypted(conn, entry, msg) {
    if (!msg || typeof msg !== 'object') return;
    const creds = credentials();
    if (!creds?.token || creds?.ownerId == null) {
      await sendSealed(conn, entry, { type: 'pair_state', state: 'denied', error: 'Telegram is not connected on this computer.' });
      return;
    }

    if (msg.type === 'pair') {
      try {
        verifyInitData(msg.initData, creds.token, { ownerId: creds.ownerId, nowSec: Math.floor(now() / 1000) });
      } catch (e) {
        await sendSealed(conn, entry, { type: 'pair_state', state: 'denied', error: e.message || 'Sign-in rejected.' });
        return;
      }
      if (msg.commitment !== entry.session.commitment) {
        await sendSealed(conn, entry, { type: 'pair_state', state: 'denied', error: 'Security check failed.' });
        return;
      }
      const deviceKey = String(msg.deviceKey || '');
      const deviceSig = String(msg.deviceSig || '');
      if (!VALID_KEY.test(deviceKey) || !(await verifyDeviceProof(deviceKey, 'pair', entry.session.commitment, deviceSig))) {
        await sendSealed(conn, entry, { type: 'pair_state', state: 'denied', error: 'Phone key check failed.' });
        return;
      }
      prunePending();
      if (pendingPairs.size >= MAX_PENDING && !pendingPairs.has(entry.pendingId)) {
        await sendSealed(conn, entry, { type: 'pair_state', state: 'denied', error: 'Too many phones waiting.' });
        return;
      }
      if (entry.pendingId) pendingPairs.delete(entry.pendingId);
      const pendingId = crypto.randomBytes(8).toString('hex');
      const label = cleanLabel(msg.label);
      entry.state = 'waiting';
      entry.deviceKey = deviceKey;
      entry.label = label;
      entry.pendingId = pendingId;
      pendingPairs.set(pendingId, {
        id: pendingId,
        conn,
        deviceKey,
        code: entry.session.code,
        commitment: entry.session.commitment,
        label,
        at: now(),
        until: now() + PENDING_TTL_MS,
      });
      // Wait for explicit Yes on the computer (never silently pair).
      await sendSealed(conn, entry, { type: 'pair_state', state: 'waiting' });
      notify();
      return;
    }

    if (msg.type === 'resume') {
      try {
        verifyInitData(msg.initData, creds.token, { ownerId: creds.ownerId, nowSec: Math.floor(now() / 1000) });
      } catch (e) {
        await sendSealed(conn, entry, { type: 'pair_state', state: 'denied', error: e.message || 'Sign-in rejected.' });
        return;
      }
      const deviceKey = String(msg.deviceKey || '');
      const deviceSig = String(msg.deviceSig || '');
      const phone = pairedPhones.find((p) => p.deviceKey === deviceKey);
      if (!phone || !(await verifyDeviceProof(deviceKey, 'resume', entry.session.commitment, deviceSig))) {
        // Changed or unknown phone key: NEVER accept silently. Ask for pairing again.
        await sendSealed(conn, entry, { type: 'pair_state', state: 'needs_pair' });
        return;
      }
      phone.lastSeenAt = now();
      persist();
      entry.state = 'paired';
      entry.deviceKey = deviceKey;
      entry.phoneId = phone.id;
      entry.label = phone.label;
      await sendSealed(conn, entry, { type: 'pair_state', state: 'paired', phoneId: phone.id });
      notify();
      return;
    }

    if (msg.type === 'req') {
      const reqId = String(msg.id || '').slice(0, 64);
      if (entry.state !== 'paired' || !entry.deviceKey) {
        await sendSealed(conn, entry, { type: 'res', id: reqId, status: 403, body: { error: 'Confirm this phone on your computer first.' } });
        return;
      }
      const phone = pairedPhones.find((p) => p.deviceKey === entry.deviceKey);
      if (!phone) {
        entry.state = 'handshake';
        await sendSealed(conn, entry, { type: 'pair_state', state: 'revoked' });
        return;
      }
      try {
        const result = await gate.request(
          entry.deviceKey,
          { method: msg.method, path: msg.path, body: msg.body },
          { shownApprovals: entry.shownApprovals },
        );
        phone.lastSeenAt = now();
        await sendSealed(conn, entry, { type: 'res', id: reqId, status: 200, body: result });
      } catch (e) {
        const statusCode = /Daily limit/i.test(e.message) ? 429 : /too large/i.test(e.message) ? 413 : 403;
        await sendSealed(conn, entry, { type: 'res', id: reqId, status: statusCode, body: { error: e.message || 'Refused.' } });
      }
    }
  }

  async function onMessage(rawData) {
    const raw = typeof rawData === 'string' ? rawData : new TextDecoder().decode(rawData);
    if (raw === 'pong') return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || msg.v !== VERSION) return;

    if (msg.type === 'challenge' && typeof msg.challenge === 'string' && identity) {
      const signature = await signChallenge(identity.privateKey, identity.publicKey, msg.challenge);
      sendRaw({ v: VERSION, type: 'auth', identity: identity.publicKey, signature });
      return;
    }
    if (msg.type === 'ready') {
      ready = true;
      backoffMs = 1000;
      clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        if (socket?.readyState === 1) socket.send('ping');
      }, pingMs);
      pingTimer.unref?.();
      notify();
      return;
    }

    const conn = typeof msg.conn === 'string' && (msg.conn === '1' || msg.conn === '2') ? msg.conn : null;
    if (!conn) return;

    if (isHelloMessage(msg)) {
      await handleHello(conn, msg).catch(() => {});
      return;
    }

    if (isEncryptedFrame(msg)) {
      const entry = conns.get(conn);
      if (!entry?.session) return;
      let inner;
      try {
        inner = await entry.session.open({ v: msg.v, counter: msg.counter, ciphertext: msg.ciphertext });
      } catch {
        // Replay, tampering, wrong key, or out-of-order frame: drop this session immediately.
        if (entry.pendingId) pendingPairs.delete(entry.pendingId);
        conns.delete(conn);
        sendRaw({ v: VERSION, type: 'error', conn, error: 'Session closed. Open the mini app again.' });
        return;
      }
      await handleDecrypted(conn, entry, inner).catch(() => {});
    }
  }

  function clearSocket() {
    clearInterval(pingTimer);
    pingTimer = null;
    ready = false;
    conns.clear();
    if (socket) {
      try { socket.close(); } catch {}
      socket = null;
    }
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    if (stopped || !enabled || !relayUrl || !credentials()) return;
    const wait = backoffMs;
    backoffMs = Math.min(backoffMs * 2, 30_000);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect().catch(() => {});
    }, wait);
    reconnectTimer.unref?.();
  }

  async function connect() {
    if (stopped || !enabled || !relayUrl || !credentials() || typeof wsImpl !== 'function') return false;
    if (connectPromise) return connectPromise;
    connectPromise = (async () => {
      const id = await ensureIdentity();
      clearSocket();
      const wsUrl = relayWsUrl(relayUrl, id.place, 'computer', { allowLoopback });
      const ws = new wsImpl(wsUrl);
      socket = ws;
      ws.addEventListener('message', (ev) => {
        onMessage(ev.data).catch(() => {});
      });
      ws.addEventListener('close', () => {
        if (socket === ws) {
          clearSocket();
          notify();
          scheduleReconnect();
        }
      });
      ws.addEventListener('error', () => {
        if (socket === ws) {
          clearSocket();
          notify();
        }
      });
      return true;
    })();
    try {
      return await connectPromise;
    } finally {
      connectPromise = null;
    }
  }

  async function confirm(pendingId) {
    prunePending();
    const p = pendingPairs.get(pendingId);
    if (!p) throw new Error('That request expired. Open the mini app again.');
    const entry = conns.get(p.conn);
    if (!entry || entry.pendingId !== pendingId || entry.session.commitment !== p.commitment) {
      pendingPairs.delete(pendingId);
      throw new Error('That phone reconnected. Check the new 6 digits.');
    }
    pendingPairs.delete(pendingId);
    let phone = pairedPhones.find((x) => x.deviceKey === p.deviceKey);
    if (!phone) {
      if (pairedPhones.length >= MAX_PAIRED) pairedPhones.shift();
      phone = {
        id: (await sha256Hex(p.deviceKey)).slice(0, 12),
        label: p.label,
        deviceKey: p.deviceKey,
        addedAt: now(),
        lastSeenAt: now(),
      };
      pairedPhones.push(phone);
    } else {
      phone.lastSeenAt = now();
      phone.label = p.label;
    }
    gate.allowPaired(p.deviceKey);
    entry.state = 'paired';
    entry.phoneId = phone.id;
    entry.pendingId = '';
    persist();
    await sendSealed(p.conn, entry, { type: 'pair_state', state: 'paired', phoneId: phone.id }).catch(() => {});
    notify();
    return status();
  }

  async function deny(pendingId) {
    const p = pendingPairs.get(pendingId);
    if (!p) throw new Error('That request expired.');
    pendingPairs.delete(pendingId);
    const entry = conns.get(p.conn);
    if (entry && entry.pendingId === pendingId) {
      entry.state = 'handshake';
      entry.pendingId = '';
      await sendSealed(p.conn, entry, { type: 'pair_state', state: 'denied', error: 'Declined on your computer.' }).catch(() => {});
    }
    notify();
    return status();
  }

  async function disconnectPhone(phoneId) {
    const target = pairedPhones.find((p) => p.id === phoneId);
    if (!target) return status();
    pairedPhones = pairedPhones.filter((p) => p.id !== phoneId);
    gate.revokePaired(target.deviceKey);
    for (const [conn, entry] of conns) {
      if (entry.deviceKey === target.deviceKey) {
        entry.state = 'handshake';
        entry.phoneId = '';
        await sendSealed(conn, entry, { type: 'pair_state', state: 'revoked' }).catch(() => {});
      }
    }
    persist();
    notify();
    return status();
  }

  async function disconnectAll() {
    pendingPairs.clear();
    pairedPhones = [];
    gate.disconnectAll();
    for (const [conn, entry] of conns) {
      entry.state = 'handshake';
      entry.phoneId = '';
      entry.pendingId = '';
      entry.shownApprovals.clear();
      await sendSealed(conn, entry, { type: 'pair_state', state: 'revoked' }).catch(() => {});
    }
    persist();
    notify();
    return status();
  }

  async function setConfig({ enabled: nextEnabled, relayUrl: nextUrl } = {}) {
    if (typeof nextEnabled === 'boolean') enabled = nextEnabled;
    if (typeof nextUrl === 'string') {
      const trimmed = nextUrl.trim();
      if (trimmed !== relayUrl) managedAddress = false;
      if (!trimmed) {
        relayUrl = '';
      } else {
        const clean = isAllowedRelayUrl(trimmed, { allowLoopback });
        if (!clean) throw new Error('Enter a valid https:// relay address, or leave it empty.');
        relayUrl = clean;
      }
    }
    await ensureIdentity();
    persist();
    if (enabled && relayUrl && credentials() && !stopped) {
      await connect();
    } else {
      clearSocket();
      clearTimeout(reconnectTimer);
    }
    notify();
    return status();
  }

  return Object.freeze({
    status,
    menuUrl,
    place: () => identity?.place || null,
    fingerprint: () => identity?.place || null,
    gate,
    async start() {
      stopped = false;
      await ensureIdentity();
      if (enabled && relayUrl && credentials()) {
        await connect();
      }
      notify();
      return status();
    },
    stop() {
      stopped = true;
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      clearSocket();
      notify();
    },
    confirm,
    deny,
    disconnectPhone,
    disconnectAll,
    setConfig,
    async forget() {
      stopped = true;
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      await disconnectAll();
      identity = null;
      relayUrl = '';
      enabled = false;
      if (file) fs.rmSync(file, { force: true });
      notify();
    },
  });
}
