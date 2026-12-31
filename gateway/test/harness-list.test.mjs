import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHarnesses } from '../projects/harnesses.mjs';
import { until } from './helpers.mjs';

test('the last list is there at once, also after a restart; a sign-in asks anew', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-list-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = path.join(dir, 'tool');
  const asked = path.join(dir, 'asked');
  const answer = (signedIn) => fs.writeFileSync(cli, `#!/bin/sh\necho x >> '${asked}'\nsleep 0.3\necho '{"loggedIn": ${signedIn}}'\n`, { mode: 0o755 });
  answer(true);
  const file = path.join(dir, 'harnesses.json');
  // Only Claude Code is installed in this world; the others would make the list "not ready".
  const make = () => createHarnesses({ env: { PATH: '/usr/bin:/bin' }, home: dir, file, ttl: 0, resolveCli: (bin) => (bin === 'claude' ? { cmd: cli, pre: [] } : null), orca: { running: async () => false, json: async () => ({}) } });
  const first = await make().all();
  assert.equal(first.find((h) => h.id === 'claude').ready, true);
  // Not every tool was ready, so nothing is kept.
  assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(file, JSON.stringify({ at: Date.now(), list: [first.find((h) => h.id === 'claude')] }));
  const again = make();
  const before = Date.now();
  assert.equal((await again.all()).length, 1);
  assert.ok(Date.now() - before < 150);
  const count = () => fs.readFileSync(asked, 'utf8').length / 2;
  await until(() => count() === 2);
  answer(false);
  again.forget();
  assert.equal(fs.existsSync(file), false);
  assert.equal((await again.all()).find((h) => h.id === 'claude').ready, false);
});
