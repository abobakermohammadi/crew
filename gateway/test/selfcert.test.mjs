import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { selfSigned } from '../selfcert.mjs';
import { loadConfig } from '../config.mjs';

test('a certificate without openssl: a client that trusts it can talk to it', async () => {
  const made = selfSigned({ ips: ['127.0.0.1', '192.168.1.9'] });
  const x = new crypto.X509Certificate(made.cert);
  assert.ok(x.verify(x.publicKey) && x.checkPrivateKey(crypto.createPrivateKey(made.key)));
  assert.match(x.subjectAltName, /DNS:localhost, IP Address:127\.0\.0\.1, IP Address:192\.168\.1\.9/);
  const server = https.createServer(made, (req, res) => res.end('ok'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const body = await new Promise((resolve, reject) => https.get({ host: '127.0.0.1', port: server.address().port, ca: made.cert, agent: false }, (res) => res.on('data', (d) => resolve(String(d)))).on('error', reject));
  server.close();
  assert.equal(body, 'ok');
  // Where openssl is there, it reads it too.
  let text;
  try {
    text = execFileSync('openssl', ['x509', '-noout', '-text'], { input: made.cert }).toString();
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  if (text) assert.match(text, /TLS Web Server Authentication/);
});

test('a PC gets its pair made once', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-cert-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir, CREW_CONFIG_DIR: dir, CREW_PLATFORM: 'win32', PATH: '' };
  const first = loadConfig(env);
  assert.equal(loadConfig(env).fp, first.fp);
});
