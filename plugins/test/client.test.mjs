import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { address, publicIP } from '../http.mjs';
import { signIn, refresh, NeedsKey, Cancelled, TimedOut } from '../oauth.mjs';
import { keychain } from '../keychain.mjs';
import { mcp, listTools } from '../client.mjs';
import { catalog } from '../catalog.mjs';

const resource = 'https://mcp.example.org/mcp', issuer = 'https://accounts.example.org';
const response = (value, status = 200, headers = {}) => ({ status, headers,
  body: Readable.from([typeof value === 'string' ? value : JSON.stringify(value)]) });
test('PKCE, state, issuer, exact resource, DCR and rotating refresh', async () => {
  let redirect, challenge;
  const send = async (url, opts) => {
    if (url === resource) return response({}, 401);
    if (url.includes('oauth-protected-resource')) return response({ resource, authorization_servers: [issuer] });
    if (url.includes('oauth-authorization-server')) return response({ issuer, code_challenge_methods_supported: ['S256'],
      registration_endpoint: issuer + '/register', authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token' });
    if (url.endsWith('/register')) {
      redirect = JSON.parse(opts.body).redirect_uris[0];
      assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/crew\//);
      return response({ client_id: 'crew' }, 201);
    }
    assert.equal(url, issuer + '/token');
    const q = new URLSearchParams(opts.body);
    assert.equal(q.get('resource'), resource);
    if (q.has('code')) {
      assert.equal(q.get('code'), 'yes');
      assert.equal(createHash('sha256').update(q.get('code_verifier')).digest('base64url'), challenge);
      return response({ token_type: 'Bearer', access_token: 'first', refresh_token: 'rotate', expires_in: 100 });
    }
    assert.equal(q.get('refresh_token'), 'rotate');
    return response({ token_type: 'Bearer', access_token: 'second', refresh_token: 'rotated' });
  };
  const open = async url => {
    const q = new URL(url).searchParams;
    challenge = q.get('code_challenge');
    assert.equal(q.get('code_challenge_method'), 'S256');
    const callback = redirect + '?code=yes&state=';
    assert.equal((await fetch(callback + 'wrong')).status, 400);
    assert.equal((await fetch(callback + q.get('state') + '&iss=wrong')).status, 400);
    const ok = await fetch(callback + q.get('state'));
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /Connected\. You can close this\./);
  };
  const data = await signIn(resource, { send, open });
  assert.equal(data.access, 'first');
  assert.equal((await refresh(data, send)).refresh, 'rotated');
  await assert.rejects(signIn(resource, { send: async () => response({},404) }), NeedsKey);
  const ctl = new AbortController();
  await assert.rejects(signIn(resource, { send, open: async () => { ctl.abort(); }, signal: ctl.signal }), Cancelled);
  await assert.rejects(signIn(resource, { send, open: async url => {
    const q = new URL(url).searchParams;
    await fetch(redirect + '?error=access_denied&state=' + q.get('state'));
  } }), Cancelled);
  await assert.rejects(signIn(resource, { send: async () => { const err = new Error('timeout'); err.name = 'TimeoutError'; throw err; } }), TimedOut);
});

test('catalog marks oneClick on every entry and uses official URLs', () => {
  assert.equal(catalog.length, 23);
  for (const item of catalog) assert.equal(typeof item.oneClick, 'boolean');
  assert.equal(catalog.find(c => c.id === 'canva')?.url, 'https://mcp.canva.com/mcp');
  assert.equal(catalog.find(c => c.id === 'postiz')?.url, 'https://mcp.postiz.com/mcp-oauth-dynamic');
  assert.equal(catalog.find(c => c.id === 'calendar')?.url, 'https://calendarmcp.googleapis.com/mcp/v1');
  for (const id of ['postiz', 'canva', 'higgsfield', 'stripe', 'sentry', 'atlassian', 'intercom', 'webflow']) {
    const item = catalog.find(c => c.id === id);
    assert.ok(item && item.oneClick === true);
  }
  for (const id of ['github', 'drive', 'gmail', 'calendar', 'render', 'slack', 'elevenlabs']) {
    assert.equal(catalog.find(c => c.id === id)?.oneClick, false);
  }
});

test('icon table matches between Apple ServiceMarks and web plugins', async () => {
  const { MARKS, markKey } = await import('../../web/plugins.mjs');
  const swift = fs.readFileSync(new URL('../../apple/Shared/ServiceMarks.swift', import.meta.url), 'utf8');
  const swiftMap = {};
  for (const m of swift.matchAll(/"([a-z0-9]+)":\s*Style\(hex:\s*0x([0-9A-Fa-f]{6}),\s*darkTile:\s*(true|false),\s*path:\s*(nil|"([^"]*)")\)/g)) {
    swiftMap[m[1]] = { hex: '#' + m[2].toUpperCase(), dark: m[3] === 'true', path: m[5] ?? null };
  }
  assert.equal(Object.keys(swiftMap).length, catalog.length);
  assert.deepEqual(MARKS, swiftMap);
  for (const item of catalog) assert.ok(MARKS[markKey(item.name)], 'missing icon for ' + item.id);
});

test('only public addresses and no secrets in helper arguments', async () => {
  for (const host of ['127.0.0.1','172.16.0.1','169.254.169.254','10.0.0.1','::1','192.168.1.2']) assert.equal(publicIP(host), false);
  for (const url of ['http://a.com','https://user@a.com','https://localhost','https://[::1]','https://a.com/?token=x']) assert.throws(() => address(url,true));
  let payload;
  const fake = keychain('helper', (file, argv, opts, done) => {
    assert.deepEqual(argv, ['put','foo']);
    return { stdin: new Writable({ write(buf, enc, cb) { payload = String(buf); cb(); done(null,''); } }) };
  });
  await fake.put('foo', { access: 'fake' });
  assert.equal(JSON.parse(payload).access, 'fake');
});

for (const mode of ['json','stream','legacy']) test('MCP ' + mode, async () => {
  let n = 0;
  const reply = (id, result) => ({ jsonrpc:'2.0', id, result });
  const init = { protocolVersion:'2025-06-18' }, page = {tools:[{name:'list'}]};
  const event = j => 'data: ' + JSON.stringify(j) + '\r\n\r\n';
  const send = async (url,opts) => {
    assert.equal(opts.headers.authorization, 'Bearer fake');
    if (mode === 'legacy') {
      if (!n++) return response({},405);
      if (n === 2) return response('event: endpoint\ndata: /messages\n\n' + event(reply(1,init)) + event(reply(2,page)));
      assert.equal(url, 'https://mcp.example.org/messages');
      return response('',202);
    }
    const m = JSON.parse(opts.body);
    if (m.id !== 1) assert.equal(opts.headers['mcp-session-id'],'s');
    if (!m.id) return response('',202);
    const value = reply(m.id, m.id === 1 ? init : page);
    return mode === 'json' ? response(value,200,{'mcp-session-id':'s'}) :
      response(': ok\n\n' + event(value),200,{'mcp-session-id':'s','content-type':'text/event-stream'});
  };
  assert.deepEqual(await mcp(resource,'fake',listTools,send),page.tools);
});
