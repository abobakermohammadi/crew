import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findConnectors } from '../mcp-found.mjs';
import { createStore } from '../../plugins/store.mjs';

test('names and plain addresses only, from every agent', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'found-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const put = (file, text) => (fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true }), fs.writeFileSync(path.join(home, file), text));
  put('.codex/config.toml', '[mcp_servers.docs]\nurl = "https://docs.test/mcp?key=SECRET"\nbearer_token = "SECRET"\n[mcp_servers.docs.env]\nA="SECRET"\n');
  put('.config/opencode/opencode.json', '{ // mine\n "mcp": { "shop": { "type": "remote", "url": "https://u:SECRET@shop.test/mcp", "headers": { "x": "SECRET" } } } }');
  put('.gemini/config/mcp_config.json', JSON.stringify({ mcpServers: { local: { command: 'x', args: ['SECRET'] }, 'crew-plugins': { command: 'y' } } }));
  const list = await findConnectors({ home, env: {} }, { run: async () => 'Checking…\n\nnotion: https://mcp.notion.test/mcp (HTTP) - ✓ Connected\ntool: npx -y thing --key SECRET - ✗ Failed to connect\n' });
  assert.deepEqual(list.map((c) => [c.from, c.name, c.url]), [
    ['Claude', 'notion', 'https://mcp.notion.test/mcp'], ['Claude', 'tool', null], ['Codex', 'docs', 'https://docs.test/mcp'],
    ['OpenCode', 'shop', 'https://shop.test/mcp'], ['Antigravity', 'local', null],
  ]);
  assert.ok(!JSON.stringify(list).includes('SECRET'));
});

test('a proposal remembers its chat and opens nothing', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore({ dir, open: () => assert.fail('opened') });
  store.propose({ name: 'Acme', address: 'https://acme.example/mcp', why: 'The owner asked.' }, { chat: 'claude-abc' });
  const s = store.view().find((s) => s.name === 'Acme');
  assert.equal(s.chat, 'claude-abc');
  assert.ok(s.proposed && !s.linked);
});

test('claude.ai and MCP duplicates merge with canonical catalog name', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'found-dedupe-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const put = (file, text) => (fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true }), fs.writeFileSync(path.join(home, file), text));
  put('.codex/config.toml', '[mcp_servers."Elevenlabs MCP"]\nurl = "https://api.elevenlabs.io/v1/mcp"\n');
  const list = await findConnectors({ home, env: {} }, {
    run: async () => [
      'claude.ai ElevenLabs: https://api.elevenlabs.io/v1/mcp (HTTP) - ✓ Connected',
      'Elevenlabs MCP: https://api.elevenlabs.io/v1/mcp (HTTP) - ✓ Connected',
      'claude.ai Notion: https://mcp.notion.com/mcp - ✓ Connected',
    ].join('\n'),
  });
  assert.equal(list.length, 2);
  assert.equal(list[0].name, 'ElevenLabs');
  assert.equal(list[0].from, 'Claude');
  assert.deepEqual(list[0].sources, ['Claude', 'Codex']);
  assert.equal(list[1].name, 'Notion');
  assert.equal(list[1].oneClick, true);
});

test('Claude connectors come first and match Google Calendar with guide', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'found-order-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const put = (file, text) => (fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true }), fs.writeFileSync(path.join(home, file), text));
  put('.codex/config.toml', '[mcp_servers.render]\nurl = "https://mcp.render.com/mcp"\n');
  const list = await findConnectors({ home, env: {} }, {
    run: async () => 'claude.ai Google Calendar: https://calendarmcp.googleapis.com/mcp/v1 (HTTP) - ✓ Connected\n',
  });
  assert.equal(list[0].from, 'Claude');
  assert.equal(list[0].name, 'Google Calendar');
  assert.equal(list[0].guide?.kind, 'googleOAuth');
  assert.equal(list[1].from, 'Codex');
  assert.equal(list[1].name, 'Render');
});

test('a lookalike name cannot inherit catalog trust or merge with the real URL', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'found-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const list = await findConnectors({ home, env: {} }, { run: async () =>
    'claude.ai Notion: https://other.test/abcdefghijklmnopqrstuvwxyz - ✓ Connected\n' +
    'Notion: https://mcp.notion.com/mcp - ✓ Connected' });
  assert.equal(list.length, 2);
  assert.equal(list[0].url, 'https://other.test');
  assert.equal(list[0].oneClick, undefined);
  assert.equal(list[1].oneClick, true);
});
