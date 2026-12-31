import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { refusals } from '../pack.mjs';

test('a package with a secret or the maker’s name in it is refused', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  put('fine.mjs', "const example = 'crew://pair?d=example'; // -----BEGIN CERTIFICATE-----");
  assert.deepEqual(refusals(dir, ['Jordan Example']), []);
  put('line.md', 'crew://pair?d=' + 'a'.repeat(60));
  put('token', 'x');
  put('who.md', 'made by jordan example');
  put('net.md', 'https://100.101.102.103:3300');
  put('c.txt', '-----BEGIN CERTIFICATE-----\n' + 'A'.repeat(64));
  assert.equal(refusals(dir, ['Jordan Example']).length, 5);
});
