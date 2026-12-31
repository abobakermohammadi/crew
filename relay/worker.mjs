import {
  DAY_MS,
  MAX_FRAMES_PER_DAY,
  MAX_FRAME_BYTES,
  VERSION,
  hex,
  isAuthMessage,
  isEncryptedFrame,
  isHelloMessage,
  isWelcomeMessage,
  publicFingerprint,
  randomNonce,
  unhex,
} from './protocol.mjs';

const PLACE_PATH = /^\/r\/([0-9a-f]{64})$/;
const THIRTY_DAYS = 30 * DAY_MS;
const DEFAULT_MAX_DAILY_REQUESTS = 50_000;
const HARD_MAX_DAILY_REQUESTS = 90_000;
const DEFAULT_MAX_NEW_PLACES = 500;
const DEFAULT_MAX_NEW_PLACES_PER_IP = 10;
const CHALLENGE_TTL_MS = 30_000;
const MINI_ASSET_ALLOW = /^(?:mini\.html|mini\.css|mini(?:-[a-z0-9]+)*\.mjs|protocol\.mjs|ui\.mjs|asks\.mjs|markdown\.mjs|plugins\.mjs|demo\.mjs|stage\.mjs|fetched\.mjs|welcome\.mjs|hello\.json|Body\.png|EyeL\.png|EyeR\.png)$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function safeInt(raw, fallback, max) {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

async function atomic(storage, callback) {
  // Durable Object requests can interleave at each awaited storage operation.
  // Keep the cap check and increment in one SQLite transaction so simultaneous
  // requests cannot race past a daily budget.
  if (typeof storage.transaction === 'function') return storage.transaction(callback);
  return callback(storage);
}

async function verifyEd25519Challenge(identity, challenge, signature) {
  try {
    const key = await globalThis.crypto.subtle.importKey('raw', unhex(identity, 32), 'Ed25519', false, ['verify']);
    const msg = encoder.encode(JSON.stringify(['crew-relay-challenge', VERSION, identity, challenge]));
    return await globalThis.crypto.subtle.verify('Ed25519', key, unhex(signature, 64), msg);
  } catch {
    return false;
  }
}

async function hashDailyIp(saltHex, ip) {
  const key = await globalThis.crypto.subtle.importKey('raw', unhex(saltHex, 32), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await globalThis.crypto.subtle.sign('HMAC', key, encoder.encode(String(ip || 'unknown'))));
}

const DurableObjectBase = globalThis.DurableObject || class {};

/**
 * Global daily limiter so total relay traffic stays well under Cloudflare's free tier.
 * Stores only UTC day counts, a daily-rotated random salt, and salted IP hashes (never raw IPs or places).
 */
export class Limiter extends DurableObjectBase {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async dailySalt(day) {
    const key = `salt:${day}`;
    const salt = await atomic(this.ctx.storage, async (store) => {
      let current = await store.get(key);
      if (!current) {
        current = randomNonce();
        await store.put(key, current);
      }
      return current;
    });
    await this.ctx.storage.delete(`salt:${day - 2}`);
    return salt;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const now = Date.now();
    const day = Math.floor(now / DAY_MS);
    const maxReq = safeInt(this.env?.MAX_DAILY_REQUESTS, DEFAULT_MAX_DAILY_REQUESTS, HARD_MAX_DAILY_REQUESTS);
    const maxNew = safeInt(this.env?.MAX_DAILY_NEW_PLACES, DEFAULT_MAX_NEW_PLACES, 10_000);
    const maxPerIp = safeInt(this.env?.MAX_DAILY_NEW_PLACES_PER_IP, DEFAULT_MAX_NEW_PLACES_PER_IP, 100);

    if (url.pathname === '/request') {
      const key = `req:${day}`;
      const accepted = await atomic(this.ctx.storage, async (store) => {
        const count = (await store.get(key)) || 0;
        if (count >= maxReq) return false;
        await store.put(key, count + 1);
        return true;
      });
      if (!accepted) {
        return json({ ok: false, error: "Crew's Telegram app is full for today. The chat still works." }, 429);
      }
      await this.ctx.storage.delete(`req:${day - 2}`);
      return json({ ok: true });
    }

    if (url.pathname === '/new-place') {
      const ip = request.headers.get('x-client-ip') || 'unknown';
      const newKey = `new:${day}`;
      const salt = await this.dailySalt(day);
      const ipHash = await hashDailyIp(salt, ip);
      const ipKey = `ip:${day}:${ipHash}`;
      const accepted = await atomic(this.ctx.storage, async (store) => {
        const total = (await store.get(newKey)) || 0;
        if (total >= maxNew) return 'total';
        const perIp = (await store.get(ipKey)) || 0;
        if (perIp >= maxPerIp) return 'ip';
        await store.put(newKey, total + 1);
        await store.put(ipKey, perIp + 1);
        return 'ok';
      });
      if (accepted === 'total') {
        return json({ ok: false, error: "Crew's Telegram app is full for today. The chat still works." }, 429);
      }
      if (accepted === 'ip') {
        return json({ ok: false, error: 'Too many new computers from this address today. Try again tomorrow.' }, 429);
      }
      // Prune stale previous-day counters so storage stays tiny.
      const prevDayPrefix = `ip:${day - 2}:`;
      if (this.ctx.storage.list) {
        const old = await this.ctx.storage.list({ prefix: prevDayPrefix });
        if (old?.size) await this.ctx.storage.delete([...old.keys()]);
      }
      await this.ctx.storage.delete(`new:${day - 2}`);
      return json({ ok: true });
    }

    return json({ error: 'Not found' }, 404);
  }
}

/**
 * One SQLite Durable Object per computer (keyed by SHA-256 of its Ed25519 public key).
 * Never sees bot tokens, Telegram ids, initData, or decrypted content.
 * Forgets everything after 30 days without the computer returning.
 */
export class Place extends DurableObjectBase {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    if (this.ctx.setWebSocketAutoResponse && typeof globalThis.WebSocketRequestResponsePair === 'function') {
      this.ctx.setWebSocketAutoResponse(new globalThis.WebSocketRequestResponsePair('ping', 'pong'));
    }
  }

  async expireIfStale(now = Date.now()) {
    const last = await this.ctx.storage.get('lastComputerAt');
    if (typeof last === 'number' && now - last > THIRTY_DAYS) {
      await this.ctx.storage.deleteAll();
      return true;
    }
    return false;
  }

  async alarm() {
    await this.expireIfStale(Date.now());
  }

  async checkNewPlace(ip) {
    if (!this.env?.LIMITER) return { ok: true };
    const stub = this.env.LIMITER.get(this.env.LIMITER.idFromName('global'));
    const res = await stub.fetch(new Request('https://limiter.internal/new-place', {
      method: 'POST',
      headers: { 'x-client-ip': String(ip || 'unknown') },
    }));
    if (res.ok) return { ok: true };
    const data = await res.json().catch(() => null);
    return { ok: false, error: data?.error || "Crew's Telegram app is full for today. The chat still works." };
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'WebSocket required' }, 426);
    const url = new URL(request.url);
    const role = url.searchParams.get('role');
    const match = PLACE_PATH.exec(url.pathname);
    const place = match ? match[1] : (request.headers.get('x-place') || '');
    if ((role !== 'computer' && role !== 'phone') || !/^[0-9a-f]{64}$/.test(place)) {
      return json({ error: 'Invalid connection' }, 400);
    }

    const now = Date.now();
    await this.expireIfStale(now);

    const sockets = this.ctx.getWebSockets();
    const computers = sockets.filter((s) => s.deserializeAttachment()?.role === 'computer');
    const phones = sockets.filter((s) => s.deserializeAttachment()?.role === 'phone');
    // A computer that slept comes back while its old connection still looks open. So a new one may knock, and takes the
    // place only after it has proved its key. Knockers who do not prove it in time make room again.
    if (role === 'computer') {
      const knocking = computers.filter((s) => !s.deserializeAttachment()?.authed);
      for (const s of knocking) if (now >= (s.deserializeAttachment()?.challengeUntil || 0)) { try { s.close(1008, 'unauthorized'); } catch {} }
      if (knocking.filter((s) => now < (s.deserializeAttachment()?.challengeUntil || 0)).length >= 3) return json({ error: 'Connection limit reached' }, 429);
    }
    if (role === 'phone' && phones.length >= 2) return json({ error: 'Connection limit reached' }, 429);

    if (role === 'computer') {
      const initialized = await this.ctx.storage.get('lastComputerAt');
      if (typeof initialized !== 'number') {
        const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-client-ip') || 'unknown';
        const allowed = await this.checkNewPlace(ip);
        if (!allowed.ok) return json({ error: allowed.error }, 429);
      }
    }

    const pair = new globalThis.WebSocketPair();
    const [client, server] = Object.values(pair);

    if (role === 'computer') {
      const challenge = randomNonce();
      server.serializeAttachment({
        role: 'computer',
        place,
        authed: false,
        challenge,
        challengeUntil: now + CHALLENGE_TTL_MS,
      });
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ v: VERSION, type: 'challenge', challenge }));
    } else {
      const used = new Set(phones.map((s) => s.deserializeAttachment()?.conn));
      const conn = used.has('1') ? '2' : '1';
      server.serializeAttachment({ role: 'phone', place, conn });
      this.ctx.acceptWebSocket(server);
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async consumeFrameBudget(now = Date.now()) {
    const day = Math.floor(now / DAY_MS);
    const countKey = `frames:${day}`;
    const accepted = await atomic(this.ctx.storage, async (store) => {
      const count = (await store.get(countKey)) || 0;
      if (count >= MAX_FRAMES_PER_DAY) return false;
      await store.put(countKey, count + 1);
      return true;
    });
    await this.ctx.storage.delete(`frames:${day - 2}`);
    return accepted;
  }

  async webSocketMessage(sender, data) {
    let raw;
    if (typeof data === 'string') {
      raw = data;
    } else {
      try {
        raw = decoder.decode(data);
      } catch {
        sender.close(1003, 'invalid frame');
        return;
      }
    }
    if (encoder.encode(raw).byteLength > MAX_FRAME_BYTES) {
      sender.close(1009, 'frame too large');
      return;
    }
    if (raw === 'ping') {
      sender.send('pong');
      return;
    }
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      sender.close(1003, 'invalid frame');
      return;
    }
    if (!msg || typeof msg !== 'object' || msg.v !== VERSION) {
      sender.close(1003, 'invalid frame');
      return;
    }

    const att = sender.deserializeAttachment() || {};
    const now = Date.now();

    // Computer must prove ownership of its Ed25519 key against a fresh single-use challenge.
    if (att.role === 'computer' && !att.authed) {
      if (!isAuthMessage(msg) || !att.challenge || now >= att.challengeUntil) {
        sender.close(1008, 'unauthorized');
        return;
      }
      // Single-use: invalidate challenge before awaiting verification.
      sender.serializeAttachment({ ...att, challenge: null, challengeUntil: 0 });
      const derived = await publicFingerprint(msg.identity).catch(() => '');
      if (derived !== att.place) {
        sender.close(1008, 'unauthorized');
        return;
      }
      const ok = await verifyEd25519Challenge(msg.identity, att.challenge, msg.signature);
      if (!ok) {
        sender.close(1008, 'unauthorized');
        return;
      }
      for (const s of this.ctx.getWebSockets()) {
        const a = s.deserializeAttachment();
        if (s === sender || a?.role !== 'computer' || !a.authed) continue;
        s.serializeAttachment({ ...a, authed: false, replaced: true, challengeUntil: 0 });
        try { s.close(1012, 'replaced'); } catch {}
      }
      sender.serializeAttachment({ role: 'computer', place: att.place, authed: true });
      await this.ctx.storage.put('lastComputerAt', now);
      if (this.ctx.storage.setAlarm) await this.ctx.storage.setAlarm(now + THIRTY_DAYS);
      sender.send(JSON.stringify({ v: VERSION, type: 'ready' }));
      return;
    }

    if (!(await this.consumeFrameBudget(now))) {
      sender.close(1008, 'daily limit');
      return;
    }

    const sockets = this.ctx.getWebSockets();

    if (att.role === 'phone') {
      if (!isHelloMessage(msg) && !isEncryptedFrame(msg)) {
        sender.close(1003, 'invalid frame');
        return;
      }
      const computer = sockets.find((s) => {
        const a = s.deserializeAttachment();
        return a?.role === 'computer' && a.authed === true;
      });
      if (!computer) {
        sender.send(JSON.stringify({ v: VERSION, type: 'error', error: 'Computer is offline.' }));
        return;
      }
      const forwarded = isHelloMessage(msg)
        ? { v: VERSION, type: 'hello', conn: att.conn, phoneKey: msg.phoneKey, phoneNonce: msg.phoneNonce }
        : { v: VERSION, conn: att.conn, counter: msg.counter, ciphertext: msg.ciphertext };
      computer.send(JSON.stringify(forwarded));
      return;
    }

    if (att.role === 'computer' && att.authed) {
      const conn = typeof msg.conn === 'string' && (msg.conn === '1' || msg.conn === '2') ? msg.conn : null;
      if (!conn) {
        sender.close(1003, 'invalid frame');
        return;
      }
      const target = sockets.find((s) => {
        const a = s.deserializeAttachment();
        return a?.role === 'phone' && a.conn === conn;
      });
      if (!target) return;
      if (isWelcomeMessage(msg)) {
        target.send(JSON.stringify({
          v: VERSION,
          type: 'welcome',
          computerIdentity: msg.computerIdentity,
          computerKey: msg.computerKey,
          computerNonce: msg.computerNonce,
          signature: msg.signature,
        }));
        return;
      }
      if (isEncryptedFrame(msg)) {
        target.send(JSON.stringify({ v: VERSION, counter: msg.counter, ciphertext: msg.ciphertext }));
        return;
      }
      if (msg.type === 'error' && typeof msg.error === 'string') {
        target.send(JSON.stringify({ v: VERSION, type: 'error', error: msg.error.slice(0, 120) }));
        return;
      }
      sender.close(1003, 'invalid frame');
    }
  }

  webSocketClose(sender) {
    const att = sender.deserializeAttachment?.() || {};
    if (att.role === 'computer' && att.authed) { // an old, replaced one takes nobody with it
      for (const s of this.ctx.getWebSockets()) {
        if (s !== sender && s.deserializeAttachment?.()?.role === 'phone') {
          try { s.send(JSON.stringify({ v: VERSION, type: 'error', error: 'Computer is offline.' })); } catch {}
          try { s.close(1012, 'computer offline'); } catch {}
        }
      }
    }
    try { sender.close(); } catch {}
  }

  webSocketError(sender) {
    try { sender.close(1011, 'unavailable'); } catch {}
  }
}

export function relayCsp(host) {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    `connect-src 'self' wss://${host}`,
    "font-src 'self'",
    'frame-ancestors https://web.telegram.org https://*.telegram.org',
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}

function resolveMiniAssetPath(pathname) {
  if (pathname === '/mini' || pathname === '/mini/') return 'mini.html';
  if (pathname.startsWith('/mini/')) {
    const name = pathname.slice('/mini/'.length);
    return MINI_ASSET_ALLOW.test(name) ? name : null;
  }
  const bare = pathname.slice(1);
  return MINI_ASSET_ALLOW.test(bare) ? bare : null;
}

async function checkGlobalBudget(env) {
  if (!env?.LIMITER) return { ok: true };
  const stub = env.LIMITER.get(env.LIMITER.idFromName('global'));
  const res = await stub.fetch(new Request('https://limiter.internal/request', { method: 'POST' }));
  if (res.ok) return { ok: true };
  const data = await res.json().catch(() => null);
  return { ok: false, error: data?.error || "Crew's Telegram app is full for today. The chat still works." };
}

export default {
  async fetch(request, env) {
    if (env.RELAY_ENABLED !== 'true') return json({ error: 'Relay is off' }, 503);
    const budget = await checkGlobalBudget(env);
    if (!budget.ok) return json({ error: budget.error }, 429);
    const url = new URL(request.url);
    if (url.pathname === '/health') return json({ ok: true });

    const assetName = resolveMiniAssetPath(url.pathname);
    if (assetName && env.ASSETS) {
      const assetUrl = new URL(`/${assetName}`, url.origin);
      const asset = await env.ASSETS.fetch(new Request(assetUrl, { method: request.method }));
      if (!asset.ok) return json({ error: 'Not found' }, 404);
      const headers = new Headers(asset.headers);
      headers.set('Cache-Control', 'no-store');
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Referrer-Policy', 'no-referrer');
      if (assetName === 'mini.html') headers.set('Content-Security-Policy', relayCsp(url.host));
      return new Response(asset.body, { status: asset.status, headers });
    }

    const match = PLACE_PATH.exec(url.pathname);
    if (!match) return json({ error: 'Not found' }, 404);
    if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'WebSocket required' }, 426);
    const id = env.PLACES.idFromName(match[1]);
    return env.PLACES.get(id).fetch(request);
  },
};
