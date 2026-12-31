import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('owner setup prints only the matching existing public key, without creating files', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-owner-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = () => spawnSync(process.execPath, ['relay/setup-owner.mjs'], { env: { ...process.env, CREW_CONFIG_DIR: dir }, encoding: 'utf8' });
  let result = run();
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.deepEqual(fs.readdirSync(dir), []);
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const publicHex = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex');
  const file = path.join(dir, 'telegram-relay.json');
  fs.writeFileSync(file, JSON.stringify({ identityPrivateJwk: privateKey.export({ format: 'jwk' }), identityPublicHex: publicHex }));
  result = run();
  assert.equal(result.status, 0);
  assert.equal(result.stdout, publicHex + '\n');
  assert.equal(result.stderr, '');
  fs.writeFileSync(file, JSON.stringify({ identityPrivateJwk: privateKey.export({ format: 'jwk' }), identityPublicHex: '00'.repeat(32) }));
  result = run();
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
});
