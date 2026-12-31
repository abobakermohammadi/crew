// Telegram Mini App sign-in (initData HMAC check, short paired-phone-only session),
// Tailscale Serve check, CSP headers, and safe static serving for web/mini*.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';

export const SESSION_COOKIE = 'crew_tg';
export const SESSION_HEADER = 'x-crew-tg-session';
const DEFAULT_MAX_AGE_SEC = 300; // 5 minutes per docs/TELEGRAM.md
const FUTURE_SKEW_SEC = 60;
const DEFAULT_TTL_MS = 30 * 60_000; // 30 minutes short session
const MAX_INIT_DATA_LEN = 8192;
const TOKEN_QUERY_KEYS = ['token', 'initdata', 'init_data', 'session', 'bottoken', 'bot_token', 'x-crew-token', 'x-crew-tg-session'];

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();

/** True if any token/initData/session secret was placed in the URL query string. */
export function hasTokenInQuery(searchParams) {
  for (const key of searchParams.keys()) {
    if (TOKEN_QUERY_KEYS.includes(key.toLowerCase())) return true;
  }
  return false;
}

/**
 * Verify Telegram WebApp initData per https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 * Throws Failure(401, ...) on forged, old, future, malformed, or foreign initData. Never logs or returns the bot token.
 */
export function verifyInitData(initData, botToken, { ownerId, maxAgeSec = DEFAULT_MAX_AGE_SEC, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  if (typeof botToken !== 'string' || !botToken.trim()) {
    throw new Failure(503, 'Telegram is not connected on this computer.');
  }
  const expectedOwner = ownerId == null ? '' : String(ownerId).trim();
  if (!/^-?\d+$/.test(expectedOwner)) {
    throw new Failure(503, 'No Telegram owner is paired with this computer.');
  }
  if (typeof initData !== 'string' || !initData.trim() || initData.length > MAX_INIT_DATA_LEN) {
    throw new Failure(401, 'Open this from your Telegram bot to sign in.');
  }

  let params;
  try {
    params = new URLSearchParams(initData);
  } catch {
    throw new Failure(401, 'That Telegram sign-in could not be read.');
  }

  const seen = new Set();
  const pairs = [];
  let hash = '';
  for (const [k, v] of params.entries()) {
    if (seen.has(k)) throw new Failure(401, 'That Telegram sign-in is not valid.');
    seen.add(k);
    if (k === 'hash') hash = v;
    else pairs.push([k, v]);
  }
  if (!/^[a-f0-9]{64}$/i.test(hash)) {
    throw new Failure(401, 'That Telegram sign-in is missing its signature.');
  }

  pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expectedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest();
  const givenHash = Buffer.from(hash, 'hex');
  if (givenHash.length !== expectedHash.length || !crypto.timingSafeEqual(givenHash, expectedHash)) {
    throw new Failure(401, 'That Telegram sign-in could not be verified.');
  }

  const authDateRaw = params.get('auth_date') || '';
  if (!/^\d+$/.test(authDateRaw)) {
    throw new Failure(401, 'That Telegram sign-in has no valid time.');
  }
  const authDate = Number(authDateRaw);
  if (!Number.isSafeInteger(authDate) || authDate <= 0) {
    throw new Failure(401, 'That Telegram sign-in has no valid time.');
  }
  if (nowSec - authDate > maxAgeSec) {
    throw new Failure(401, 'That Telegram sign-in is too old. Close and open the mini app again.');
  }
  if (authDate - nowSec > FUTURE_SKEW_SEC) {
    throw new Failure(401, 'That Telegram sign-in time is in the future.');
  }

  let user;
  try {
    user = JSON.parse(params.get('user') || '');
  } catch {
    throw new Failure(401, 'That Telegram sign-in has no user.');
  }
  if (!user || typeof user !== 'object' || !Number.isSafeInteger(user.id)) {
    throw new Failure(401, 'That Telegram sign-in has no valid user.');
  }
  if (String(user.id) !== expectedOwner) {
    throw new Failure(403, 'This Telegram account is not paired with this computer.');
  }

  return {
    ok: true,
    user: {
      id: user.id,
      ...(typeof user.first_name === 'string' ? { first_name: user.first_name.slice(0, 80) } : {}),
      ...(typeof user.username === 'string' ? { username: user.username.slice(0, 64) } : {}),
    },
    authDate,
    hash: hash.toLowerCase(),
  };
}

/** Explicit allowlist: a Telegram session may do what a paired phone may do, and NOTHING more. */
const PAIRED_EXACT = new Set([
  'GET /v1/state',
  'GET /v1/chat',
  'GET /v1/chat/commands',
  'GET /v1/chat/files',
  'GET /v1/chat/space',
  'GET /v1/chat/ways',
  'GET /v1/chat/turns',
  'GET /v1/chat/turn',
  'GET /v1/chat/commit',
  'GET /v1/chat/undo',
  'GET /v1/chat/limit',
  'POST /v1/chat/app',
  'POST /v1/chat/mark',
  'POST /v1/chat/commit',
  'POST /v1/chat/undo',
  'POST /v1/chat/limit',
  'POST /v1/chat/fork',
  'GET /v1/brief',
  'GET /v1/limits',
  'GET /v1/stats',
  'GET /v1/todos',
  'GET /v1/changes',
  'GET /v1/tasks',
  'GET /v1/artifacts',
  'GET /v1/artifact',
  'GET /v1/health',
  'POST /v1/health/close',
  'GET /v1/feed',
  'POST /v1/feed/save',
  'GET /v1/feed/image',
  'POST /v1/hands',
  'POST /v1/voice',
  'POST /v1/voice/warm',
  'POST /v1/start-files',
  'POST /v1/picture-notes',
  'POST /v1/send',
  'GET /v1/queue/file',
  'POST /v1/queue',
  'GET /v1/search',
  'POST /v1/answer',
  'POST /v1/stop',
  'POST /v1/away',
  'POST /v1/handoff',
  'POST /v1/session/config',
  'GET /v1/projects',
  'GET /v1/projects/options',
  'POST /v1/projects/start',
  'POST /v1/projects/move',
  'POST /v1/projects/cleanup',
  'GET /v1/files',
  'GET /v1/file',
  'GET /v1/jobs',
  'GET /v1/harnesses',
  'GET /v1/accounts',
  'GET /v1/logins',
  'POST /v1/logins',
  'GET /v1/plugins',
  'GET /v1/plugins/found',
  'POST /v1/plugins',
  'GET /v1/chief/memory',
  'POST /v1/chief/memory',
  'GET /v1/chief/journal',
  'POST /v1/chief/action',
  'POST /v1/chief/media',
  'GET /v1/rooms',
  'POST /v1/rooms',
  'GET /v1/rooms/rules',
  'POST /v1/rooms/rules',
  'GET /v1/rooms/places',
  'GET /v1/welcome',
  'POST /v1/welcome',
]);
const PAIRED_ROOM = /^(?:GET \/v1\/rooms\/[a-f0-9]{10}(?:\/file)?|POST \/v1\/rooms\/[a-f0-9]{10}\/(?:say|idea|control|card|check))$/;

/** True only for routes available to a paired phone. Never ownApp, never /agent, never /v1/machine, never plan/go/struggles/devices/browser/setup/pc. */
export function isPairedPhoneRoute(method, pathname) {
  const key = `${String(method || '').toUpperCase()} ${pathname || ''}`;
  return PAIRED_EXACT.has(key) || PAIRED_ROOM.test(key);
}

/** True when a request appears forwarded through Tailscale Serve or another reverse proxy. */
export function isProxiedRequest(req) {
  const h = req?.headers || {};
  return Boolean(
    h['tailscale-user-login'] ||
    h['tailscale-user-name'] ||
    h['tailscale-funnel-request'] ||
    h['x-forwarded-for'] ||
    h['x-forwarded-host'] ||
    h['x-forwarded-proto'] ||
    h.forwarded
  );
}

function readCookie(header, name) {
  if (typeof header !== 'string' || !header) return '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return part.slice(idx + 1).trim();
  }
  return '';
}

export function createTelegramSessions({
  ttlMs = DEFAULT_TTL_MS,
  maxSessions = 16,
  cookieName = SESSION_COOKIE,
  headerName = SESSION_HEADER,
  now = () => Date.now(),
} = {}) {
  const sessions = new Map(); // sha256 hex -> { userId, createdAt, expiresAt }

  function prune(at = now()) {
    for (const [k, v] of sessions) {
      if (at >= v.expiresAt) sessions.delete(k);
    }
  }

  function rawFrom(req) {
    const h = req?.headers?.[headerName];
    if (typeof h === 'string' && h.trim()) return h.trim();
    return readCookie(req?.headers?.cookie, cookieName);
  }

  return {
    cookieName,
    headerName,
    exchange(initData, botToken, { ownerId, maxAgeSec = DEFAULT_MAX_AGE_SEC, nowSec } = {}) {
      const checked = verifyInitData(initData, botToken, {
        ownerId,
        maxAgeSec,
        nowSec: nowSec ?? Math.floor(now() / 1000),
      });
      const at = now();
      prune(at);
      while (sessions.size >= maxSessions) {
        const oldest = sessions.keys().next().value;
        sessions.delete(oldest);
      }
      const token = crypto.randomBytes(32).toString('base64url');
      const key = sha256(token).toString('hex');
      const expiresAt = at + ttlMs;
      sessions.set(key, { userId: checked.user.id, createdAt: at, expiresAt });
      return { token, expiresAt, user: checked.user, cookie: this.cookieHeader(token) };
    },
    verify(req) {
      const raw = rawFrom(req);
      if (!raw || raw.length > 256) return null;
      const key = sha256(raw).toString('hex');
      const rec = sessions.get(key);
      if (!rec) return null;
      if (now() >= rec.expiresAt) {
        sessions.delete(key);
        return null;
      }
      return { userId: rec.userId, createdAt: rec.createdAt, expiresAt: rec.expiresAt };
    },
    revoke(req) {
      const raw = rawFrom(req);
      if (!raw) return false;
      return sessions.delete(sha256(raw).toString('hex'));
    },
    revokeAll() {
      sessions.clear();
    },
    cookieHeader(token) {
      const maxAge = Math.max(0, Math.floor(ttlMs / 1000));
      return `${cookieName}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
    },
    clearCookieHeader() {
      return `${cookieName}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
    },
    size() {
      prune();
      return sessions.size;
    },
  };
}

function defaultRunTailscale() {
  return new Promise((resolve, reject) => {
    execFile('tailscale', ['serve', 'status', '--json'], { timeout: 5000 }, (err, stdout) => {
      if (err) return reject(err);
      resolve(stdout);
    });
  });
}

function targetsPort(proxy, port) {
  if (typeof proxy !== 'string') return false;
  try {
    const u = new URL(proxy);
    const localHost = /^(127\.0\.0\.1|localhost|\[::1\])$/i.test(u.hostname);
    return localHost && Number(u.port) === Number(port);
  } catch {
    return false;
  }
}

/**
 * Checks whether Tailscale Serve is forwarding a *.ts.net HTTPS address to Crew's local port.
 * Refuses Funnel (public internet exposure).
 */
export async function checkTailscaleServe({ port, run = defaultRunTailscale } = {}) {
  const command = `tailscale serve --bg --https=443 https+insecure://127.0.0.1:${port}`;
  let raw;
  try {
    raw = await run();
  } catch {
    return {
      ok: false,
      funnel: false,
      url: null,
      host: null,
      command,
      error: 'Tailscale is not running on this computer. Install and sign in to Tailscale, then run the command.',
    };
  }
  let status;
  try {
    status = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return {
      ok: false,
      funnel: false,
      url: null,
      host: null,
      command,
      error: 'Could not read Tailscale Serve status.',
    };
  }
  if (!status || typeof status !== 'object') {
    return {
      ok: false,
      funnel: false,
      url: null,
      host: null,
      command,
      error: 'Tailscale Serve is not set up yet.',
    };
  }

  const allowFunnel = status.AllowFunnel || {};
  const web = status.Web || {};
  for (const [hostPort, conf] of Object.entries(web)) {
    const host = hostPort.replace(/:\d+$/, '');
    if (!/\.ts\.net$/i.test(host)) continue;
    const handlers = conf?.Handlers || {};
    const match = Object.entries(handlers).find(([, h]) => targetsPort(h?.Proxy, port));
    if (!match) continue;
    if (allowFunnel[hostPort] === true || allowFunnel[`${host}:443`] === true || allowFunnel[host] === true) {
      return {
        ok: false,
        funnel: true,
        url: null,
        host,
        command: `tailscale funnel --https=443 off && ${command}`,
        error: 'Tailscale Funnel is public. Turn it off and use Tailscale Serve only.',
      };
    }
    const route = match[0] === '/' ? '' : match[0].replace(/\/+$/, '');
    return {
      ok: true,
      funnel: false,
      url: `https://${host}${route}/mini`,
      host,
      command,
      error: null,
    };
  }

  return {
    ok: false,
    funnel: false,
    url: null,
    host: null,
    command,
    error: 'Tailscale Serve is not pointing to Crew yet. Run the command to enable the mini app.',
  };
}

export const MINI_CSP = [
  "default-src 'self'",
  "script-src 'self' https://telegram.org",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self'",
  'frame-ancestors https://web.telegram.org https://*.telegram.org',
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

export function miniAppHeaders(contentType, isHtml = false) {
  return {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...(isHtml ? { 'Content-Security-Policy': MINI_CSP } : {}),
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

const STATIC_ALLOW = /^(?:mini\.html|mini\.css|mini(?:-[a-z0-9]+)*\.mjs|ui\.mjs|asks\.mjs|markdown\.mjs|plugins\.mjs|demo\.mjs|stage\.mjs|fetched\.mjs|welcome\.mjs|hello\.json|Body\.png|EyeL\.png|EyeR\.png)$/;

/** Resolve a /mini or /mini-static/<name> asset from webDir with a strict basename allowlist. */
export function resolveMiniStatic(pathname, webDir) {
  let file = '';
  if (pathname === '/mini' || pathname === '/mini/') file = 'mini.html';
  else if (pathname.startsWith('/mini/')) file = pathname.slice('/mini/'.length);
  else return null;
  if (!STATIC_ALLOW.test(file)) return null;
  const full = path.join(webDir, file);
  const resolved = path.resolve(full);
  const base = path.resolve(webDir) + path.sep;
  if (!resolved.startsWith(base)) return null;
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
  const ext = path.extname(file);
  return {
    file: resolved,
    type: MIME[ext] || 'application/octet-stream',
    isHtml: ext === '.html',
  };
}
