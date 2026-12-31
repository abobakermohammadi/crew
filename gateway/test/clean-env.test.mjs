import test from 'node:test';
import assert from 'node:assert/strict';
import { world } from './helpers.mjs';

test('settings of the Claude Code session that started the server do not reach the tools', async () => {
  const env = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', CLAUDE_EFFORT: 'max', ANTHROPIC_BASE_URL: 'http://x', PWD: '/x', KEEP: 'me' };
  const { start } = await import('../server.mjs');
  // It stops for want of a configuration, after the clean-up.
  await start({ ...env, HOME: '/nonexistent', CREW_CONFIG_DIR: '/nonexistent/x' }, {}).then((s) => s.close?.(), () => {});
  const own = { ...env, HOME: '/nonexistent', CREW_CONFIG_DIR: '/nonexistent/x' };
  await start(own, {}).then((s) => s.close?.(), () => {});
  assert.deepEqual([own.CLAUDECODE, own.CLAUDE_CODE_SESSION_ID, own.CLAUDE_EFFORT, own.ANTHROPIC_BASE_URL, own.PWD, own.KEEP], [undefined, undefined, undefined, undefined, undefined, 'me']);
  assert.ok(world);
});
