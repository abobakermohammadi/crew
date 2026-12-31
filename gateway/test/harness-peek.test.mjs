import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHarnesses } from '../projects/harnesses.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('peek never waits: looking while the first look runs, then the last complete list', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-peek-'));
  try {
    // No tool is found here, so the look is quick; what matters is that the first answer does not wait for it.
    const harnesses = createHarnesses({ env: {}, home, resolveCli: () => null, orca: { running: () => new Promise((r) => setTimeout(() => r(false), 150)), json: async () => ({}) } });
    const first = harnesses.peek();
    assert.deepEqual(first.list, []);
    assert.equal(first.looking, true);
    await sleep(400);
    const later = harnesses.peek();
    assert.equal(later.looking, false);
    assert.ok(later.list.length > 0, 'the complete answer (not installed) is kept');
    assert.ok(later.list.every((h) => h.ready === false));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
