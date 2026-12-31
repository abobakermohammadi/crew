import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import test from 'node:test';
import {
  MINI_CSP,
  checkTailscaleServe,
  createTelegramSessions,
  hasTokenInQuery,
  isPairedPhoneRoute,
  resolveMiniStatic,
  verifyInitData,
} from '../telegram-session.mjs';
import { world } from './helpers.mjs';

const BOT_TOKEN = '999999:FAKE_test-bot-token_do-not-use';
const OWNER_ID = 42424242;
const OTHER_ID = 98765432;

function signInitData(fields, botToken = BOT_TOKEN) {
  const entries = Object.entries(fields).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)]);
  const sorted = [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const check = sorted.map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secret).update(check).digest('hex');
  const params = new URLSearchParams(entries);
  params.set('hash', hash);
  return params.toString();
}

async function fakeTelegramBot(expectedToken = BOT_TOKEN) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const m = /^\/bot([^/]+)\/(.+)$/.exec(req.url || '');
    if (!m || m[1] !== expectedToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }));
    }
    calls.push(m[2]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (m[2] === 'getMe') {
      return res.end(JSON.stringify({ ok: true, result: { id: 999999, is_bot: true, username: 'crew_test_bot' } }));
    }
    res.end(JSON.stringify({ ok: true, result: {} }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    calls,
    close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))),
  };
}

function rawRequest(port, method, urlPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = https.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: urlPath,
        rejectUnauthorized: false,
        headers: {
          ...(payload != null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let out = '';
        res.on('data', (c) => (out += c));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(out);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text: out, json });
        });
      },
    );
    req.on('error', reject);
    if (payload != null) req.write(payload);
    req.end();
  });
}

test('verifyInitData accepts valid fresh owner initData', () => {
  const nowSec = 1_700_000_000;
  const initData = signInitData({
    auth_date: nowSec - 30,
    query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
    user: { id: OWNER_ID, first_name: 'Owner', username: 'owner' },
  });
  const got = verifyInitData(initData, BOT_TOKEN, { ownerId: OWNER_ID, nowSec });
  assert.equal(got.ok, true);
  assert.equal(got.user.id, OWNER_ID);
  assert.equal(got.user.first_name, 'Owner');
});

test('verifyInitData refuses forged, old, future, foreign, duplicate, and missing initData', () => {
  const nowSec = 1_700_000_000;
  const valid = signInitData({ auth_date: nowSec - 10, user: { id: OWNER_ID, first_name: 'Owner' } });

  // Forged: tampered user
  const tampered = valid.replace('Owner', 'Mallory');
  assert.throws(() => verifyInitData(tampered, BOT_TOKEN, { ownerId: OWNER_ID, nowSec }), (e) => e.status === 401);

  // Forged: signed with wrong bot token
  const wrongBot = signInitData({ auth_date: nowSec - 10, user: { id: OWNER_ID } }, '111111:WRONG_token_1234567890');
  assert.throws(() => verifyInitData(wrongBot, BOT_TOKEN, { ownerId: OWNER_ID, nowSec }), (e) => e.status === 401);

  // Forged: missing / bad hash
  assert.throws(() => verifyInitData('auth_date=1700000000&user=%7B%22id%22%3A42424242%7D', BOT_TOKEN, { ownerId: OWNER_ID, nowSec }), (e) => e.status === 401);
  assert.throws(() => verifyInitData(valid.replace(/hash=[a-f0-9]+/, 'hash=abcd'), BOT_TOKEN, { ownerId: OWNER_ID, nowSec }), (e) => e.status === 401);

  // Old: older than 5 minutes
  const old = signInitData({ auth_date: nowSec - 301, user: { id: OWNER_ID } });
  assert.throws(() => verifyInitData(old, BOT_TOKEN, { ownerId: OWNER_ID, nowSec }), (e) => e.status === 401 && /old/i.test(e.message));

  // Future: more than 60s ahead
  const future = signInitData({ auth_date: nowSec + 120, user: { id: OWNER_ID } });
  assert.throws(() => verifyInitData(future, BOT_TOKEN, { ownerId: OWNER_ID, nowSec }), (e) => e.status === 401 && /future/i.test(e.message));

  // Foreign: valid HMAC, different user id
  const foreign = signInitData({ auth_date: nowSec - 10, user: { id: OTHER_ID, first_name: 'Stranger' } });
  assert.throws(() => verifyInitData(foreign, BOT_TOKEN, { ownerId: OWNER_ID, nowSec }), (e) => e.status === 403 && /not paired/i.test(e.message));

  // Duplicate key smuggling
  assert.throws(() => verifyInitData(`${valid}&auth_date=${nowSec}`, BOT_TOKEN, { ownerId: OWNER_ID, nowSec }), (e) => e.status === 401);

  // Missing ownerId / missing botToken
  assert.throws(() => verifyInitData(valid, BOT_TOKEN, { ownerId: null, nowSec }), (e) => e.status === 503);
  assert.throws(() => verifyInitData(valid, '', { ownerId: OWNER_ID, nowSec }), (e) => e.status === 503);
});

test('session expiry, revocation, and paired-phone route allowlist', () => {
  let clock = 1_700_000_000_000;
  const sessions = createTelegramSessions({ ttlMs: 1000, now: () => clock });
  const initData = signInitData({ auth_date: Math.floor(clock / 1000), user: { id: OWNER_ID } });
  const s = sessions.exchange(initData, BOT_TOKEN, { ownerId: OWNER_ID });
  assert.equal(sessions.size(), 1);
  assert.ok(s.cookie.includes('HttpOnly'));
  assert.ok(s.cookie.includes('Secure'));
  assert.ok(s.cookie.includes('SameSite=Strict'));

  const reqHeader = { headers: { 'x-crew-tg-session': s.token } };
  const reqCookie = { headers: { cookie: `other=1; crew_tg=${s.token}` } };
  assert.equal(sessions.verify(reqHeader)?.userId, OWNER_ID);
  assert.equal(sessions.verify(reqCookie)?.userId, OWNER_ID);

  // Token in query is detected and refused
  assert.equal(hasTokenInQuery(new URLSearchParams('token=abc')), true);
  assert.equal(hasTokenInQuery(new URLSearchParams('initData=xyz')), true);
  assert.equal(hasTokenInQuery(new URLSearchParams('demo=1')), false);

  // Revoke works
  assert.equal(sessions.revoke(reqHeader), true);
  assert.equal(sessions.verify(reqHeader), null);

  // Expiry works
  const s2 = sessions.exchange(initData, BOT_TOKEN, { ownerId: OWNER_ID });
  clock += 1001;
  assert.equal(sessions.verify({ headers: { 'x-crew-tg-session': s2.token } }), null);

  // Paired-phone allowlist
  assert.equal(isPairedPhoneRoute('GET', '/v1/state'), true);
  assert.equal(isPairedPhoneRoute('POST', '/v1/answer'), true);
  assert.equal(isPairedPhoneRoute('POST', '/v1/rooms/0123456789/say'), true);
  assert.equal(isPairedPhoneRoute('GET', '/v1/struggles'), false);
  assert.equal(isPairedPhoneRoute('POST', '/v1/struggles'), false);
  assert.equal(isPairedPhoneRoute('POST', '/v1/rooms/0123456789/plan'), false);
  assert.equal(isPairedPhoneRoute('POST', '/v1/rooms/0123456789/go'), false);
  assert.equal(isPairedPhoneRoute('GET', '/v1/devices'), false);
  for (const [method, route] of [
    ['GET', '/v1/accounts'], ['GET', '/v1/logins'], ['POST', '/v1/logins'],
    ['GET', '/v1/plugins'], ['GET', '/v1/plugins/found'], ['POST', '/v1/plugins'],
    ['GET', '/v1/chief/memory'], ['POST', '/v1/chief/memory'], ['GET', '/v1/chief/journal'],
    ['POST', '/v1/chief/action'], ['POST', '/v1/chief/media'],
  ]) assert.equal(isPairedPhoneRoute(method, route), false, `${method} ${route}`);
  assert.equal(isPairedPhoneRoute('POST', '/v1/browser'), false);
  assert.equal(isPairedPhoneRoute('GET', '/v1/logins/adopt'), false);
  assert.equal(isPairedPhoneRoute('POST', '/v1/share'), false);
  assert.equal(isPairedPhoneRoute('POST', '/agent/approval'), false);
  assert.equal(isPairedPhoneRoute('POST', '/v1/machine/report'), false);
  assert.equal(isPairedPhoneRoute('GET', '/v1/screen/list'), false);
});

test('checkTailscaleServe validates Serve, rejects Funnel, and gives command when missing', async () => {
  const ok = await checkTailscaleServe({
    port: 8443,
    run: async () =>
      JSON.stringify({
        Web: { 'my-mac.tailnet-abc.ts.net:443': { Handlers: { '/': { Proxy: 'https+insecure://127.0.0.1:8443' } } } },
        AllowFunnel: { 'my-mac.tailnet-abc.ts.net:443': false },
      }),
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.funnel, false);
  assert.equal(ok.url, 'https://my-mac.tailnet-abc.ts.net/mini');

  const funnel = await checkTailscaleServe({
    port: 8443,
    run: async () =>
      JSON.stringify({
        Web: { 'my-mac.tailnet-abc.ts.net:443': { Handlers: { '/': { Proxy: 'https+insecure://127.0.0.1:8443' } } } },
        AllowFunnel: { 'my-mac.tailnet-abc.ts.net:443': true },
      }),
  });
  assert.equal(funnel.ok, false);
  assert.equal(funnel.funnel, true);
  assert.match(funnel.error, /Funnel/i);

  const wrongPort = await checkTailscaleServe({
    port: 8443,
    run: async () =>
      JSON.stringify({
        Web: { 'my-mac.tailnet-abc.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
      }),
  });
  assert.equal(wrongPort.ok, false);
  assert.match(wrongPort.command, /8443/);

  const missing = await checkTailscaleServe({
    port: 8443,
    run: async () => {
      throw new Error('ENOENT');
    },
  });
  assert.equal(missing.ok, false);
  assert.match(missing.command, /tailscale serve --bg --https=443/);
});

test('gateway integration: initData exchange, paired-phone ceiling, no token in URL, CSP, fake Telegram server', async (t) => {
  const bot = await fakeTelegramBot();
  t.after(() => bot.close());
  const me = await (await fetch(`${bot.url}/bot${BOT_TOKEN}/getMe`)).json();
  assert.equal(me.ok, true);
  assert.deepEqual(bot.calls, ['getMe']);

  let appPort = 0;
  const w = await world({
    extra: {
      telegram: {
        token: BOT_TOKEN,
        ownerId: OWNER_ID,
        runTailscale: async () =>
          JSON.stringify({
            Web: { 'demo.tailnet.ts.net:443': { Handlers: { '/': { Proxy: 'https+insecure://127.0.0.1:' + appPort } } } },
          }),
      },
    },
  });
  appPort = w.app.port;
  t.after(() => w.close());

  // Forged / old / foreign refused by HTTP endpoint
  const nowSec = Math.floor(Date.now() / 1000);
  const badRes = await rawRequest(appPort, 'POST', '/v1/telegram/session', { body: { initData: 'user=%7B%22id%22%3A42424242%7D&auth_date=' + nowSec + '&hash=' + '0'.repeat(64) } });
  assert.equal(badRes.status, 401);

  const oldRes = await rawRequest(appPort, 'POST', '/v1/telegram/session', { body: { initData: signInitData({ auth_date: nowSec - 600, user: { id: OWNER_ID } }) } });
  assert.equal(oldRes.status, 401);

  const foreignRes = await rawRequest(appPort, 'POST', '/v1/telegram/session', { body: { initData: signInitData({ auth_date: nowSec, user: { id: OTHER_ID } }) } });
  assert.equal(foreignRes.status, 403);

  // Token in query string refused everywhere (401 on /v1/state header-only auth, 400 on /mini and /v1/telegram/*)
  assert.equal((await rawRequest(appPort, 'GET', '/v1/state?token=secret')).status, 401);
  assert.equal((await rawRequest(appPort, 'GET', '/v1/state?token=' + w.app.config.token)).status, 401);
  assert.equal((await rawRequest(appPort, 'GET', '/mini?initData=secret')).status, 400);
  assert.equal((await rawRequest(appPort, 'GET', '/v1/telegram/tailscale?token=secret')).status, 400);

  // Valid exchange succeeds and returns short session + strict cookie
  const okRes = await rawRequest(appPort, 'POST', '/v1/telegram/session', {
    body: { initData: signInitData({ auth_date: nowSec, user: { id: OWNER_ID, first_name: 'Owner' } }) },
  });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.json.ok, true);
  assert.ok(okRes.json.session);
  assert.ok(!okRes.text.includes(BOT_TOKEN));
  assert.ok(String(okRes.headers['set-cookie'] || '').includes('HttpOnly'));

  const tgAuth = { 'x-crew-tg-session': okRes.json.session };
  // Allowed paired-phone routes work
  assert.equal((await rawRequest(appPort, 'GET', '/v1/state', { headers: tgAuth })).status, 200);
  assert.equal((await rawRequest(appPort, 'GET', '/v1/telegram/tailscale', { headers: tgAuth })).json.ok, true);

  // Forbidden ownApp / agent / machine / screen routes are ALL refused even over 127.0.0.1!
  for (const [method, p] of [
    ['GET', '/v1/telegram'],
    ['POST', '/v1/telegram'],
    ['GET', '/v1/struggles'],
    ['POST', '/v1/struggles'],
    ['POST', '/v1/rooms/0123456789/plan'],
    ['POST', '/v1/rooms/0123456789/go'],
    ['GET', '/v1/devices'],
    ['POST', '/v1/browser'],
    ['GET', '/v1/logins/adopt'],
    ['POST', '/v1/share'],
    ['POST', '/agent/approval'],
    ['POST', '/v1/machine/report'],
    ['GET', '/v1/screen/list'],
  ]) {
    const r = await rawRequest(appPort, method, p, { headers: tgAuth, body: method === 'POST' ? { do: 'clear' } : undefined });
    assert.equal(r.status, 403, `Expected 403 for ${method} ${p}, got ${r.status}`);
  }

  // Proxied request with real token still cannot impersonate ownApp
  const proxied = await rawRequest(appPort, 'GET', '/v1/struggles', {
    headers: { 'x-crew-token': w.app.config.token, 'tailscale-user-login': 'owner@example.ts.net' },
  });
  assert.equal(proxied.status, 403);

  // Path traversal refused (URL normalization routes to auth=401; static allowlist rejects directly)
  assert.equal((await rawRequest(appPort, 'GET', '/mini/../gateway/server.mjs')).status, 401);
  assert.equal((await rawRequest(appPort, 'GET', '/mini/%2e%2e/gateway/server.mjs')).status, 401);
  assert.equal(resolveMiniStatic('/mini/../gateway/server.mjs', 'web'), null);
  assert.equal((await rawRequest(appPort, 'GET', '/mini/app.mjs')).status, 404);

  // Logout revokes session
  const out = await rawRequest(appPort, 'POST', '/v1/telegram/logout', { headers: tgAuth });
  assert.equal(out.status, 200);
  assert.equal((await rawRequest(appPort, 'GET', '/v1/state', { headers: tgAuth })).status, 401);

  assert.ok(MINI_CSP.includes("script-src 'self'"));
  assert.ok(!MINI_CSP.includes('unsafe-inline'));
  assert.ok(!MINI_CSP.includes('unsafe-eval'));
});
