import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config.mjs';

test('local pairing needs no network and offers only loopback with the configured port and pin', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-local-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir, PATH: process.env.PATH, CREW_CONFIG_DIR: dir, CREW_PORT: '7788' };
  const { token, fp } = loadConfig(env);
  const offline = path.join(dir, 'offline.cjs');
  fs.writeFileSync(offline, "require('node:os').networkInterfaces = () => ({});");
  const script = fileURLToPath(new URL('../pair.mjs', import.meta.url));
  const pair = (...args) => execFileSync(process.execPath, ['--require', offline, script, ...args], { env, stdio: 'pipe' }).toString();
  const link = pair('--local').trim().split('\n')[0];
  const data = JSON.parse(Buffer.from(new URL(link).searchParams.get('d'), 'base64url'));
  assert.deepEqual(data.urls, ['https://127.0.0.1:7788']);
  assert.equal(data.fp, fp);
  assert.equal(data.token, token);
  for (const args of [[], ['--machine']]) assert.throws(() => pair(...args), /no Wi-Fi/);
});
