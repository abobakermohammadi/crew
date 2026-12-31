import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { catalog } from '../catalog.mjs';
import { createStore, parseGoogleClient, validateGuideKey } from '../store.mjs';
import { until } from '../../gateway/test/helpers.mjs';

const res = (value, status = 200, headers = {}) => ({
  status,
  headers,
  body: Readable.from([typeof value === 'string' ? value : JSON.stringify(value)]),
});

const rpcReply = (id, result) => res({ jsonrpc: '2.0', id, result });

function makeVault() {
  const secrets = new Map();
  return {
    secrets,
    get: async (id) => {
      if (!secrets.has(id)) throw new Error('missing');
      return secrets.get(id);
    },
    put: async (id, data) => { secrets.set(id, data); },
    remove: async (id) => { secrets.delete(id); },
  };
}

test('all guides stay within 3 steps with buttons and expected metadata', () => {
  for (const id of ['github', 'slack', 'gmail', 'drive', 'calendar', 'render']) {
    const item = catalog.find((c) => c.id === id);
    assert.ok(item?.guide, 'missing guide for ' + id);
    assert.ok(item.guide.steps.length >= 1 && item.guide.steps.length <= 3, 'too many steps for ' + id);
    for (const step of item.guide.steps) {
      assert.ok(step.url?.startsWith('https://'), 'step missing https url for ' + id);
      assert.ok(step.button, 'step missing button label for ' + id);
    }
  }
  const slack = catalog.find((c) => c.id === 'slack');
  const manifestStep = slack.guide.steps[0];
  const manifest = JSON.parse(manifestStep.copy);
  assert.equal(manifest.display_information.name, 'Crew Slack');
  assert.ok(manifest.oauth_config.scopes.user.includes('search:read.public'));
  assert.match(manifestStep.url, /^https:\/\/api\.slack\.com\/apps/);

  for (const id of ['gmail', 'drive', 'calendar']) {
    const g = catalog.find((c) => c.id === id);
    assert.match(g.guide.time, /minute/i);
    assert.match(g.guide.steps[0].url, /clientType=desktop/);
  }
});

test('Postiz and Canva complete one-click DCR against fake servers', async (t) => {
  for (const id of ['postiz', 'canva']) {
    const item = catalog.find((c) => c.id === id);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `crew-${id}-`));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const vault = makeVault();
    let redirect;
    const issuer = id === 'postiz' ? 'https://mcp.postiz.com/mcp-oauth-dynamic' : 'https://mcp.canva.com';
    const send = async (url, opts) => {
      if (url === item.url && !opts?.body) return res({}, 401);
      if (url.includes('oauth-protected-resource')) {
        return res({ resource: item.url, authorization_servers: [issuer] });
      }
      if (url.includes('oauth-authorization-server')) {
        return res({
          issuer,
          code_challenge_methods_supported: ['S256'],
          registration_endpoint: issuer + '/register',
          authorization_endpoint: issuer + '/authorize',
          token_endpoint: issuer + '/token',
        });
      }
      if (url === issuer + '/register') {
        redirect = JSON.parse(opts.body).redirect_uris[0];
        return res({ client_id: 'crew-dcr' }, 201);
      }
      if (url === issuer + '/token') {
        return res({ token_type: 'Bearer', access_token: 'tok-' + id });
      }
      if (url === item.url && opts?.body) {
        const { method, id: rpcId } = JSON.parse(opts.body);
        if (method === 'initialize') return rpcReply(rpcId, { protocolVersion: '2025-06-18' });
        if (method === 'tools/list') return rpcReply(rpcId, { tools: [{ name: 'ok', inputSchema: { type: 'object' } }] });
        return res('', 202);
      }
      throw new Error('unexpected ' + url);
    };
    const open = async (authUrl) => {
      const state = new URL(authUrl).searchParams.get('state');
      await fetch(redirect + '?code=ok&state=' + state);
    };
    const store = createStore({ dir, vault, send, open });
    t.after(() => store.close());
    await store.change({ action: 'connect', id });
    await until(() => store.view().find((x) => x.id === id)?.linked);
    assert.equal(vault.secrets.get(id)?.access, 'tok-' + id);
  }
});

test('GitHub, Slack, and Render key guides check immediately and report exact errors', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-keys-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const vault = makeVault();
  const responses = new Map();
  const send = async (url, opts) => {
    const auth = opts?.headers?.authorization;
    const key = url + '|' + auth;
    if (responses.has(key)) return responses.get(key)(opts);
    return res({}, 401);
  };
  const store = createStore({ dir, vault, send });
  t.after(() => store.close());
  const view = (id) => store.view().find((x) => x.id === id);

  // Slack: reject xoxb- and xapp- before network
  await store.change({ action: 'connect', id: 'slack', key: 'xoxb-12345' });
  assert.match(view('slack').error, /bot token.*xoxp-/i);
  await store.change({ action: 'connect', id: 'slack', key: 'xapp-12345' });
  assert.match(view('slack').error, /app token.*xoxp-/i);

  // Slack: rejected xoxp- (401) and denied (403)
  await store.change({ action: 'connect', id: 'slack', key: 'xoxp-bad-token' });
  assert.equal(view('slack').linked, undefined);
  assert.match(view('slack').error, /401/);

  responses.set('https://mcp.slack.com/mcp|Bearer xoxp-forbidden', () => res({}, 403));
  await store.change({ action: 'connect', id: 'slack', key: 'xoxp-forbidden' });
  assert.match(view('slack').error, /403/);

  // Slack: valid xoxp- connects immediately on POST
  responses.set('https://mcp.slack.com/mcp|Bearer xoxp-good-token', (opts) => {
    const { method, id } = JSON.parse(opts.body);
    if (method === 'initialize') return rpcReply(id, { protocolVersion: '2025-06-18' });
    if (method === 'tools/list') return rpcReply(id, { tools: [{ name: 'search', inputSchema: { type: 'object' } }] });
    return res('', 202);
  });
  await store.change({ action: 'connect', id: 'slack', key: 'xoxp-good-token' });
  assert.equal(view('slack').linked, true);
  assert.equal(view('slack').error, undefined);

  // GitHub: reject SSH key, 500 error, then accept valid PAT
  await store.change({ action: 'connect', id: 'github', key: 'ssh-ed25519 AAAA' });
  assert.match(view('github').error, /SSH key/i);
  responses.set('https://api.githubcopilot.com/mcp/|Bearer ghp_serverdown', () => res({}, 502));
  await store.change({ action: 'connect', id: 'github', key: 'ghp_serverdown' });
  assert.match(view('github').error, /502/);
  responses.set('https://api.githubcopilot.com/mcp/|Bearer ghp_validpat', (opts) => {
    const { method, id } = JSON.parse(opts.body);
    if (method === 'initialize') return rpcReply(id, { protocolVersion: '2025-06-18' });
    if (method === 'tools/list') return rpcReply(id, { tools: [] });
    return res('', 202);
  });
  await store.change({ action: 'connect', id: 'github', key: 'ghp_validpat' });
  assert.equal(view('github').linked, true);

  // Render: reject invalid key, 401, never uses codex client id, then accept valid API key
  await store.change({ action: 'connect', id: 'render' });
  assert.equal(view('render').needsKey, true);
  await store.change({ action: 'connect', id: 'render', key: 'short' });
  assert.match(view('render').error, /Render API key/i);
  await store.change({ action: 'connect', id: 'render', key: 'rnd_rejected_key_123' });
  assert.match(view('render').error, /401/);
  responses.set('https://mcp.render.com/mcp|Bearer rnd_good_key_123', (opts) => {
    const { method, id } = JSON.parse(opts.body);
    if (method === 'initialize') return rpcReply(id, { protocolVersion: '2025-06-18' });
    if (method === 'tools/list') return rpcReply(id, { tools: [] });
    return res('', 202);
  });
  await store.change({ action: 'connect', id: 'render', key: 'rnd_good_key_123' });
  assert.equal(view('render').linked, true);
  assert.equal(validateGuideKey(catalog.find((c) => c.id === 'slack'), 'xoxp-ok').kind, 'token');
});

test('Google guides (Gmail, Drive, Calendar) validate inputs, handle OAuth errors, and reuse Desktop client', async (t) => {
  assert.match(parseGoogleClient('AIzaSyFakeApiKey123').error, /API key/i);
  assert.match(parseGoogleClient('{"web":{"client_id":"a","client_secret":"b"}}').error, /Desktop app/i);
  assert.match(parseGoogleClient('{bad json').error, /JSON/i);
  assert.deepEqual(parseGoogleClient('123.apps.googleusercontent.com\nGOCSPX-secret123'), {
    kind: 'oauth',
    clientId: '123.apps.googleusercontent.com',
    clientSecret: 'GOCSPX-secret123',
  });
  assert.deepEqual(parseGoogleClient('123.apps.googleusercontent.comGOCSPX-secret123'), {
    kind: 'oauth',
    clientId: '123.apps.googleusercontent.com',
    clientSecret: 'GOCSPX-secret123',
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-google-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const vault = makeVault();
  let mode = 'ok';
  let lastAuthUrl, lastTokenBody;
  const seenHosts = [];

  const send = async (url, opts) => {
    seenHosts.push(url);
    if (url.endsWith('/mcp/v1') && !opts?.body) return res({}, 405);
    if (url.includes('oauth-protected-resource')) {
      const base = new URL(url).origin;
      return res({
        resource: base + '/mcp/v1',
        authorization_servers: ['https://accounts.google.com/'],
        scopes_supported: ['https://www.googleapis.com/auth/gmail.readonly'],
      });
    }
    if (url === 'https://accounts.google.com/.well-known/oauth-authorization-server') {
      return res({}, 404);
    }
    if (url === 'https://accounts.google.com/.well-known/openid-configuration') {
      return res({
        issuer: 'https://accounts.google.com',
        authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
        token_endpoint: 'https://oauth2.googleapis.com/token',
        code_challenge_methods_supported: ['S256'],
        authorization_response_iss_parameter_supported: true,
      });
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      lastTokenBody = new URLSearchParams(opts.body);
      if (mode === 'invalid_client') return res({ error: 'invalid_client' }, 401);
      if (mode === 'redirect_mismatch') return res({ error: 'redirect_uri_mismatch' }, 400);
      return res({ token_type: 'Bearer', access_token: 'ya29.fake-access', refresh_token: '1//fake-refresh', expires_in: 3600 });
    }
    if (url.endsWith('/mcp/v1') && opts?.body) {
      if (mode === 'mcp_403') return res({}, 403);
      const { method, id } = JSON.parse(opts.body);
      if (method === 'initialize') return rpcReply(id, { protocolVersion: '2025-06-18' });
      if (method === 'tools/list') return rpcReply(id, { tools: [{ name: 'list', inputSchema: { type: 'object' } }] });
      return res('', 202);
    }
    throw new Error('unexpected url: ' + url);
  };

  const open = async (authUrl) => {
    lastAuthUrl = new URL(authUrl);
    const redirect = lastAuthUrl.searchParams.get('redirect_uri');
    const state = lastAuthUrl.searchParams.get('state');
    if (mode === 'deny') {
      await fetch(redirect + '?error=access_denied&state=' + state + '&iss=' + encodeURIComponent('https://accounts.google.com'));
      return;
    }
    await fetch(redirect + '?code=g-code&state=' + state + '&iss=' + encodeURIComponent('https://accounts.google.com'));
  };

  const store = createStore({ dir, vault, send, open });
  t.after(() => store.close());
  const view = (id) => store.view().find((x) => x.id === id);
  const desktopJson = JSON.stringify({ installed: { client_id: 'cid.apps.googleusercontent.com', client_secret: 'csec-123456' } });

  // Validation error returns synchronously
  await store.change({ action: 'connect', id: 'gmail', key: 'AIzaBadKey' });
  assert.match(view('gmail').error, /API key/i);

  // OAuth token endpoint error (invalid_client)
  mode = 'invalid_client';
  await store.change({ action: 'connect', id: 'gmail', key: desktopJson });
  await until(() => !view('gmail').waiting && view('gmail').error);
  assert.match(view('gmail').error, /Client ID or Client Secret was rejected/i);

  // OAuth user cancel
  mode = 'deny';
  await store.change({ action: 'connect', id: 'gmail', key: desktopJson });
  await until(() => !view('gmail').waiting && view('gmail').cancelled);

  // MCP 403 error
  mode = 'mcp_403';
  await store.change({ action: 'connect', id: 'gmail', key: desktopJson });
  await until(() => !view('gmail').waiting && view('gmail').error);
  assert.match(view('gmail').error, /403/);

  // Happy path for Gmail: verifies no resource= sent to Google, access_type=offline sent, secret stored in vault
  mode = 'ok';
  await store.change({ action: 'connect', id: 'gmail', key: desktopJson });
  await until(() => view('gmail').linked);
  assert.equal(lastAuthUrl.searchParams.has('resource'), false);
  assert.equal(lastAuthUrl.searchParams.get('access_type'), 'offline');
  assert.equal(lastTokenBody.has('resource'), false);
  assert.equal(lastTokenBody.get('client_secret'), 'csec-123456');
  assert.equal(vault.secrets.get('gmail').secret, 'csec-123456');

  // Drive & Calendar reuse the saved Google OAuth client in one click + browser sign-in
  await store.change({ action: 'connect', id: 'drive' });
  await until(() => view('drive').linked);
  await store.change({ action: 'connect', id: 'calendar' });
  await until(() => view('calendar').linked);

  // No third-party proxy domains used
  assert.ok(seenHosts.every((u) => /googleapis\.com|google\.com/.test(u)));
});
