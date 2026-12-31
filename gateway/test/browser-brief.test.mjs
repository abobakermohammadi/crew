import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { brief, NOTE, TOOL_NOTE } from '../browser/brief.mjs';

test('each tool is told in its own way, once', () => {
  const claude = brief('/x/bin/claude', ['-p', 'hi', '--resume', 'a']);
  assert.deepEqual(claude.args.slice(-2), ['--append-system-prompt', NOTE]);
  assert.deepEqual(brief('claude', claude.args).args, claude.args);

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-'));
  const codex = brief('/usr/local/bin/node', ['/x/codex.js', 'exec', 'resume', 'id', 'words'], { HOME: home }).args;
  assert.deepEqual(codex.slice(0, 3), ['/x/codex.js', '-c', `developer_instructions=${JSON.stringify(TOOL_NOTE)}`]);
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'developer_instructions = "mine"\n');
  assert.deepEqual(brief('codex', ['app-server'], { HOME: home }).args, ['app-server']);
  fs.rmSync(home, { recursive: true, force: true });

  const wrapped = brief('/usr/bin/env', ['OPENCODE_CONFIG_CONTENT={"mcp":{"a":1}}', '/x/opencode', 'run', 'hi']);
  const config = JSON.parse(wrapped.args[0].split('=').slice(1).join('='));
  assert.equal(config.mcp.a, 1);
  assert.equal(config.instructions.length, 1);
  assert.equal(JSON.parse(brief('opencode', ['run', 'hi']).env.OPENCODE_CONFIG_CONTENT).instructions.length, 1);
});

test('anything else is left alone', () => {
  assert.deepEqual(brief('/bin/sh', ['-c', 'echo']).args, ['-c', 'echo']);
});

test('Codex gets the browser as tools, its key only through the environment', async () => {
  const env = { HOME: os.tmpdir(), CREW_BROWSER_PORT: '1', CREW_BROWSER_ACCESS: 'the-key' };
  const { args } = brief('codex', ['app-server'], env);
  assert.equal(args.at(-1), 'app-server');
  assert.ok(args.some((a) => a.startsWith('mcp_servers.crew_browser.command=')));
  assert.ok(!args.join(' ').includes('the-key'));
  const { answer } = await import('../browser/tools.mjs');
  assert.deepEqual((await answer({ method: 'tools/list' })).tools.map((x) => x.name), ['open', 'snapshot', 'fill', 'click']);
  assert.equal((await answer({ method: 'tools/call', params: { name: 'open', arguments: { url: 'https://example.com' } } })).isError, true);
  assert.equal(await answer({ method: 'something/else' }), undefined);
});
