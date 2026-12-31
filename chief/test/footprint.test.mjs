import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

const measure = (mode) => {
  const runs = [0, 1, 2].map(() => JSON.parse(execFileSync(process.execPath, ['--expose-gc', path.join(import.meta.dirname, 'footprint.mjs'), mode], { encoding: 'utf8' })));
  const middle = (key) => runs.map((r) => r[key]).sort((a, b) => a - b)[1];
  return { rss: middle('rss'), heap: middle('heap') };
};

test('Chief adds under 25 MB to an idle process', (t) => {
  const base = measure('base'), idle = measure('idle'), used = measure('used');
  const add = (m) => `${(m.rss - base.rss).toFixed(1)} MB RSS, ${(m.heap - base.heap).toFixed(1)} MB heap`;
  t.diagnostic(`idle +${add(idle)}; after a chat with the index +${add(used)}`);
  assert.ok(idle.rss - base.rss < 25);
  assert.ok(used.rss - base.rss < 40);
});
