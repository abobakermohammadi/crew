import test from 'node:test';
import assert from 'node:assert/strict';
import { silent } from '../chat.mjs';

test('a free model that went silent is named, a running command and other models are not', () => {
  const now = 10 * 60_000;
  const free = 'opencode/deepseek-v4.1-flash-free';
  assert.match(silent(free, { role: 'tool', status: 'ok', at: now - 3.5 * 60_000 }, now), /^Silent for 3 min/);
  assert.match(silent(free, { role: 'you', at: now - 2 * 60_000 }, now), /free limit/);
  assert.equal(silent(free, { role: 'tool', status: 'running', at: 1 }, now), null);
  assert.equal(silent(free, { role: 'tool', status: 'ok', at: now - 60_000 }, now), null);
  assert.equal(silent('opus', { role: 'you', at: 1 }, now), null);
  assert.equal(silent(free, undefined, now), null);
});
