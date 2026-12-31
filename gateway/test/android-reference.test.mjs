import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fillReference, named, privateIn } from '../android-reference.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crew-ref-'));
const app = (files) => {
  const dir = tmp();
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
};
const steps = 'Copy from `reference/Phone/A.swift`.';

test('only the named files go along', () => {
  const kit = tmp();
  assert.deepEqual(fillReference(kit, { apple: app({ 'Phone/A.swift': 'struct A {}', 'Phone/B.swift': 'struct B {}' }), steps, words: [] }), ['Phone/A.swift']);
  assert.deepEqual(fs.readdirSync(path.join(kit, 'reference', 'Phone')), ['A.swift']);
  assert.deepEqual(named(`${steps} ${steps}`), ['Phone/A.swift']);
});

test('a private name, address, mail, key or token is refused and nothing is written', () => {
  // Put together here, so this file holds none of them itself.
  const bad = ['// by Zelda Example-Owner', 'let host = "192.168' + '.1.20"', 'let mac = "box.tail1234.ts' + '.net"', 'let p = "/Users' + '/zelda/x"',
    'let mail = "zelda@' + 'owner.io"', 'let key = "sk-' + 'a'.repeat(40) + '"', 'let token = "' + 'b'.repeat(32) + '"', 'crew://pair?d=' + 'c'.repeat(60)];
  for (const line of bad) {
    const kit = tmp();
    fs.mkdirSync(path.join(kit, 'reference'));
    assert.throws(() => fillReference(kit, { apple: app({ 'Phone/A.swift': line }), steps, words: ['example-owner'] }), /Refused/, line);
    assert.equal(fs.existsSync(path.join(kit, 'reference')), false);
  }
  assert.equal(privateIn('let mail = "sam@example.com"', ['zelda']), null);
});
