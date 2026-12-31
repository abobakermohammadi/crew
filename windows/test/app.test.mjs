import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { serveApp, routeFor, assets, webRoot } from '../app.mjs';
import { ownerPair } from '../protect.mjs';
import { markdown } from '../../web/markdown.mjs';
import { polling } from '../../web/poll.mjs';
import { world } from '../../gateway/test/helpers.mjs';

async function fixture(t, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-app-test-'));
  const app = await serveApp({ dir, ...options });
  t.after(() => {
    app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const url = new URL(app.address());
  function request(path, headers = {}, method = 'GET', body) {
    return new Promise((resolve, reject) => {
      http
        .request({ host: url.hostname, port: url.port, path, headers, method }, (res) => {
          let text = '';
          res.on('data', (part) => (text += part));
          res.on('end', () => resolve({ status: res.statusCode, text, headers: res.headers }));
        })
        .on('error', reject)
        .end(body);
    });
  }
  const initial = await request(url.pathname);
  assert.equal(initial.status, 303);
  assert.equal(initial.headers.location, '/');
  const session = initial.headers['set-cookie'][0];
  assert.match(session, /HttpOnly; SameSite=Strict/);
  const cookie = session.split(';')[0];
  return { request, url, cookie, headers: { cookie, origin: url.origin, 'content-type': 'application/json' } };
}

test('loopback only, one use, exact host, origin, cookie and method', async (t) => {
  const calls = [];
  const client = {
    close() {},
    async request(method, path) {
      calls.push([method, path]);
      return {
        status: 200,
        type: 'application/json',
        data: Buffer.from('{"accounts":[],"pending":[{"code":"private"}]}'),
      };
    },
  };
  const { request, url, cookie, headers } = await fixture(t, { client });
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal((await request(url.pathname)).status, 403);
  for (const h of [
    {},
    { cookie: 'anything' },
    { cookie, host: 'localhost:' + url.port },
    { cookie, origin: 'null' },
    { cookie, origin: 'https://example.com' },
    { cookie, 'sec-fetch-site': 'same-site' },
  ]) {
    assert.equal((await request('/v1/state', h)).status, 403);
  }
  const page = await request('/', { cookie });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'none'; script-src 'self'/);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal((await request('/v1/send', { cookie }, 'POST', '{}')).status, 403);
  for (const p of [
    '/v1/state/../logins',
    '//v1/state',
    '/v1/%73tate',
    '/v1/state%3F',
    '/v1/rooms/aaaaaa1234/../rules',
    '/v1/machine/report',
    '/v1/file?path=..%2Fa',
    '/app.dat',
    '/../config.json',
    '/%2e%2e/app.dat',
  ]) {
    assert.equal((await request(p, headers)).status, 403, p);
  }
  assert.equal((await request('/v1/logins/adopt', headers, 'POST', '{}')).status, 403);
  assert.deepEqual(calls, []);
  assert.equal((await request('/v1/logins', headers)).text, '{"accounts":[]}');
  assert.equal((await request('/v1/send', headers, 'POST', '{}')).status, 200);
  assert.deepEqual(calls, [
    ['GET', '/v1/logins'],
    ['POST', '/v1/send'],
  ]);
});
test('only fixed routes and query keys, including opaque rooms', () => {
  assert.equal(
    routeFor('GET', '/v1/files?project=A&path=src%2Fmain.js'),
    '/v1/files?project=A&path=src%2Fmain.js',
  );
  assert.equal(routeFor('POST', '/v1/rooms/123abc4567/say'), '/v1/rooms/123abc4567/say');
  for (const url of [
    '/v1/files?path=%2e%2e%5Ctest',
    '/v1/file?path=%2Fetc',
    '/v1/files?path=a&path=b',
    '/v1/state?url=evil',
    '/v1/constructor',
    '/v1/rooms/rules',
    '/v1/chat#x',
  ])
    assert.equal(routeFor('GET', url), undefined);
});
test('owner pairing parser rejects machine credentials without echoing input', () => {
  const data = { v: 1, token: 'X'.repeat(40), fp: 'a'.repeat(64), urls: ['https://127.0.0.1:1'] };
  const line = 'crew://pair?d=' + Buffer.from(JSON.stringify(data)).toString('base64url');
  assert.equal(ownerPair(line).fp, data.fp);
  for (const input of [line.replace('crew:', 'crew-machine:'), 'crew://pair?d=private'])
    assert.throws(() => ownerPair(input), { message: 'Paste the private crew:// line from your Mac.' });
});
test('real pinned HTTPS with disposable gateway and fake deck, bad pin fails closed', async (t) => {
  const w = await world({ orca: false, brain: false });
  t.after(() => w.close());
  const config = { urls: ['https://127.0.0.1:' + w.app.port], fp: w.app.config.fp, token: w.app.config.token };
  const good = await fixture(t, { config });
  const state = await good.request('/v1/state', good.headers);
  assert.equal(state.status, 200);
  assert.ok(Array.isArray(JSON.parse(state.text).agents));
  assert.equal(state.text.includes(config.token), false);
  const bad = await fixture(t, { config: { ...config, fp: '0'.repeat(64) } });
  assert.equal((await bad.request('/v1/state', bad.headers)).status, 502);
});
test('Markdown headings, lists, tables and fences never create agent-supplied elements', () => {
  const tags = [],
    strings = [];
  globalThis.document = {
    createElement(localName) {
      tags.push(localName);
      return {
        localName,
        append(...args) {
          strings.push(...args.filter((x) => typeof x === 'string'));
        },
      };
    },
  };
  try {
    markdown(
      '# Hello\n**bold**\n- one\n- two\n| A | B |\n| --- | --- |\n| x | y |\n```\n<img onerror=alert(1)>\n```\n<script>alert(1)</script>',
    );
    for (const tag of ['strong', 'h3', 'li', 'table', 'th', 'td', 'pre']) assert.ok(tags.includes(tag));
    assert.ok(strings.includes('<script>alert(1)</script>'));
    assert.ok(!tags.includes('script') && !tags.includes('img'));
  } finally {
    delete globalThis.document;
  }
});
test('poll generations serialize, stop while hidden and refresh on resume', async () => {
  let active = 0,
    peak = 0,
    calls = 0;
  const poll = polling(
    async (signal, first) => {
      assert.ok(first);
      calls++;
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => signal.addEventListener('abort', resolve));
      await sleep(2);
      active--;
    },
    assert.fail,
    1,
  );
  poll(true);
  await sleep(10);
  poll(true);
  await sleep(10);
  poll(false);
  await sleep(15);
  assert.deepEqual([active, peak, calls], [0, 1, 2]);
  poll(true);
  await sleep(10);
  poll(false);
  await sleep(10);
  assert.equal(calls, 3);
});
test('installed page has no external dependencies and fits the size budget', () => {
  assert.ok(assets.reduce((n, file) => n + fs.statSync(path.join(webRoot, file)).size, 0) < 480000);
  assert.deepEqual(
    fs
      .readdirSync(webRoot)
      // The Telegram mini app is served by the gateway, not by this window.
      .filter((x) => !x.startsWith('.') && !x.startsWith('mini') && x !== 'protocol.mjs' && x !== 'protocol.mjs')
      .sort(),
    [...assets].sort(),
  );
});

test('the two clicks pass only for Crew on this PC alone', () => {
  assert.equal(routeFor('GET', '/v1/android', true), '/v1/android');
  for (const p of ['/v1/android', '/v1/share']) assert.equal(routeFor('POST', p, true), p);
  assert.equal(routeFor('GET', '/v1/android'), undefined);
  assert.equal(routeFor('GET', '/v1/tool-updates', true), '/v1/tool-updates');
  assert.equal(routeFor('POST', '/v1/tool-updates', true), '/v1/tool-updates');
  assert.equal(routeFor('GET', '/v1/tool-updates'), undefined);
  assert.equal(routeFor('POST', '/v1/tool-updates'), undefined);
  for (const p of ['/v1/android', '/v1/share']) assert.equal(routeFor('POST', p), undefined);
  assert.equal(routeFor('GET', '/v1/share', true), undefined);
});
