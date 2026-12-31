import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  MANIFEST_NAME,
  SIGNATURE_NAME,
  UPDATE_REPO,
  WINDOWS_ZIP_NAME,
  assertAllowedUrl,
  createUpdater,
  verifyManifest,
} from '../update.mjs';
import { applyWindowsUpdate, copyCodeSnapshot, restoreCodeSnapshot } from '../../windows/update-runner.mjs';
import { claim, pipeName, stopRunning } from '../../windows/instance.mjs';
import { exportPublicKeyB64, prepareRelease, signManifestBytes } from '../../tools/release.mjs';

function makeTemp(prefix = 'crew-upd-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { publicKey, privateKey, publicKeyB64: exportPublicKeyB64(publicKey) };
}

function signedBundle(kp, { version = '0.2.0', repo = UPDATE_REPO, changes = ['Faster chat list', 'Quieter notifications', 'Fixes Windows sleep'], zipBytes = Buffer.from('fake-zip-v2'), zipShaOverride = null, zipSizeOverride = null, sigOverride = null } = {}) {
  const actualSha = crypto.createHash('sha256').update(zipBytes).digest('hex');
  const manifest = {
    version,
    repo,
    tag: `v${version}`,
    changes,
    files: [{
      name: WINDOWS_ZIP_NAME,
      size: zipSizeOverride ?? zipBytes.length,
      sha256: zipShaOverride ?? actualSha,
    }],
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  const sigB64 = sigOverride ?? signManifestBytes(manifestBytes, kp.privateKey);
  return { manifest, manifestBytes, sigB64, zipBytes };
}

async function startFakeServer(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, headers: { ...req.headers } });
    handler(req, res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    port,
    seen,
    close: () => new Promise((r) => server.close(r)),
  };
}

function releaseJson(base, bundle, { draft = false, prerelease = false, manifestUrl, sigUrl, zipUrl } = {}) {
  const prefix = `${base}/${UPDATE_REPO}/releases/download/${bundle.manifest.tag}`;
  return JSON.stringify({
    tag_name: bundle.manifest.tag,
    draft,
    prerelease,
    assets: [
      { name: MANIFEST_NAME, browser_download_url: manifestUrl ?? `${prefix}/${MANIFEST_NAME}` },
      { name: SIGNATURE_NAME, browser_download_url: sigUrl ?? `${prefix}/${SIGNATURE_NAME}` },
      { name: WINDOWS_ZIP_NAME, browser_download_url: zipUrl ?? `${prefix}/${WINDOWS_ZIP_NAME}` },
    ],
  });
}

test('valid signed release is detected, sends no private headers, caches daily, and hides on Later', async (t) => {
  const cfg = makeTemp();
  const kp = makeKeyPair();
  const bundle = signedBundle(kp);
  let clock = 1_000_000;

  const fake = await startFakeServer((req, res) => {
    if (req.url === '/repos/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(releaseJson(fake.base, bundle));
    }
    if (req.url.endsWith(`/${MANIFEST_NAME}`)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(bundle.manifestBytes);
    }
    if (req.url.endsWith(`/${SIGNATURE_NAME}`)) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end(bundle.sigB64);
    }
    res.writeHead(404).end();
  });
  t.after(async () => {
    await fake.close();
    fs.rmSync(cfg, { recursive: true, force: true });
  });

  const updater = createUpdater({
    configDir: cfg,
    currentVersion: '0.1.0',
    platform: 'win32',
    publicKey: kp.publicKeyB64,
    apiUrl: `${fake.base}/repos/latest`,
    allowedHosts: new Set(['127.0.0.1']),
    allowHttp: true,
    now: () => clock,
  });

  const st = await updater.check({ force: true });
  assert.equal(st.showLine, true);
  assert.equal(st.line, 'New version: Faster chat list, Quieter notifications, Fixes Windows sleep. Update / Later');
  assert.equal(st.available.version, '0.2.0');

  // Privacy: no sign-in, no cookies, no query params.
  for (const req of fake.seen) {
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.url.includes('?'), false);
    assert.equal(req.headers['user-agent'], 'Crew');
  }

  // Within 24h: auto check skips network; force check hits network again.
  const countAfterFirst = fake.seen.length;
  clock += 60_000;
  await updater.check({ force: false });
  assert.equal(fake.seen.length, countAfterFirst);

  await updater.check({ force: true });
  assert.ok(fake.seen.length > countAfterFirst);

  // Later hides the quiet line for this version.
  const dismissed = updater.later();
  assert.equal(dismissed.showLine, false);
  assert.equal(dismissed.available.dismissed, true);
});

test('ignores draft and prerelease releases', async (t) => {
  const cfg = makeTemp();
  const kp = makeKeyPair();
  const bundle = signedBundle(kp);
  let mode = 'draft';
  const fake = await startFakeServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(releaseJson(fake.base, bundle, { draft: mode === 'draft', prerelease: mode === 'prerelease' }));
  });
  t.after(async () => {
    await fake.close();
    fs.rmSync(cfg, { recursive: true, force: true });
  });

  const updater = createUpdater({
    configDir: cfg,
    currentVersion: '0.1.0',
    platform: 'win32',
    publicKey: kp.publicKeyB64,
    apiUrl: `${fake.base}/latest`,
    allowedHosts: new Set(['127.0.0.1']),
    allowHttp: true,
  });

  const d1 = await updater.check({ force: true });
  assert.equal(d1.showLine, false);
  assert.equal(d1.available, null);

  mode = 'prerelease';
  const d2 = await updater.check({ force: true });
  assert.equal(d2.showLine, false);
  assert.equal(d2.available, null);
});

test('refuses wrong signature, unconfigured key, and tampered manifest', () => {
  const kp1 = makeKeyPair();
  const kp2 = makeKeyPair();
  const b1 = signedBundle(kp1, { version: '0.2.0' });

  // Unconfigured key.
  assert.throws(() => verifyManifest(b1.manifestBytes, b1.sigB64, { publicKey: '', currentVersion: '0.1.0' }), /signing key/);
  // Signed by wrong key.
  assert.throws(() => verifyManifest(b1.manifestBytes, b1.sigB64, { publicKey: kp2.publicKeyB64, currentVersion: '0.1.0' }), /signature does not match/);
  // Tampered manifest bytes.
  const tampered = Buffer.from(b1.manifestBytes.toString('utf8').replace('0.2.0', '0.9.0'));
  assert.throws(() => verifyManifest(tampered, b1.sigB64, { publicKey: kp1.publicKeyB64, currentVersion: '0.1.0' }), /signature does not match/);
  // Wrong repo.
  const wrongRepo = signedBundle(kp1, { version: '0.2.0', repo: 'other/crew' });
  assert.throws(() => verifyManifest(wrongRepo.manifestBytes, wrongRepo.sigB64, { publicKey: kp1.publicKeyB64, currentVersion: '0.1.0' }), /not for/);
});

test('refuses downgrade and equal version', () => {
  const kp = makeKeyPair();
  const older = signedBundle(kp, { version: '0.1.0' });
  assert.throws(() => verifyManifest(older.manifestBytes, older.sigB64, { publicKey: kp.publicKeyB64, currentVersion: '0.2.0' }), /not newer/);
  const equal = signedBundle(kp, { version: '0.2.0' });
  assert.throws(() => verifyManifest(equal.manifestBytes, equal.sigB64, { publicKey: kp.publicKeyB64, currentVersion: '0.2.0' }), /not newer/);
});

test('refuses other address and redirect to a host outside GitHub', async (t) => {
  const cfg = makeTemp();
  const kp = makeKeyPair();
  const bundle = signedBundle(kp);

  assert.throws(() => assertAllowedUrl('https://evil.example/crew/releases/latest'), /unexpected address/);
  assert.throws(() => assertAllowedUrl('http://github.com/abobakermohammadi/crew/releases/latest'), /unsafe address/);
  assert.throws(() => assertAllowedUrl('https://user:pass@github.com/abobakermohammadi/crew'), /login details/);

  const fake = await startFakeServer((req, res) => {
    if (req.url === '/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(releaseJson(fake.base, bundle));
    }
    if (req.url.endsWith(`/${MANIFEST_NAME}`)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(bundle.manifestBytes);
    }
    if (req.url.endsWith(`/${SIGNATURE_NAME}`)) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end(bundle.sigB64);
    }
    if (req.url.endsWith(`/${WINDOWS_ZIP_NAME}`)) {
      res.writeHead(302, { Location: 'https://evil.example/Crew-Windows-full.zip' });
      return res.end();
    }
    res.writeHead(404).end();
  });
  t.after(async () => {
    await fake.close();
    fs.rmSync(cfg, { recursive: true, force: true });
  });

  let installed = false;
  const updater = createUpdater({
    configDir: cfg,
    currentVersion: '0.1.0',
    platform: 'win32',
    publicKey: kp.publicKeyB64,
    apiUrl: `${fake.base}/latest`,
    allowedHosts: new Set(['127.0.0.1']),
    allowHttp: true,
    applyWindows: async () => { installed = true; return { ok: true }; },
  });

  await updater.check({ force: true });
  await assert.rejects(() => updater.apply(), /unexpected address \(evil\.example\)/);
  assert.equal(installed, false);
});

test('refuses wrong sha256 sum and wrong size during download; installs nothing', async (t) => {
  const cfg = makeTemp();
  const kp = makeKeyPair();
  const badSha = signedBundle(kp, { zipBytes: Buffer.from('real-bytes'), zipShaOverride: '0'.repeat(64) });
  let servedBytes = badSha.zipBytes;
  let currentBundle = badSha;

  const fake = await startFakeServer((req, res) => {
    if (req.url === '/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(releaseJson(fake.base, currentBundle));
    }
    if (req.url.endsWith(`/${MANIFEST_NAME}`)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(currentBundle.manifestBytes);
    }
    if (req.url.endsWith(`/${SIGNATURE_NAME}`)) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end(currentBundle.sigB64);
    }
    if (req.url.endsWith(`/${WINDOWS_ZIP_NAME}`)) {
      res.writeHead(200, { 'Content-Type': 'application/zip' });
      return res.end(servedBytes);
    }
    res.writeHead(404).end();
  });
  t.after(async () => {
    await fake.close();
    fs.rmSync(cfg, { recursive: true, force: true });
  });

  let installed = false;
  const updater = createUpdater({
    configDir: cfg,
    currentVersion: '0.1.0',
    platform: 'win32',
    publicKey: kp.publicKeyB64,
    apiUrl: `${fake.base}/latest`,
    allowedHosts: new Set(['127.0.0.1']),
    allowHttp: true,
    applyWindows: async () => { installed = true; return { ok: true }; },
  });

  await updater.check({ force: true });
  await assert.rejects(() => updater.apply(), /checksum does not match/);
  assert.equal(installed, false);

  // Oversized file.
  currentBundle = signedBundle(kp, { version: '0.3.0', zipBytes: Buffer.from('small') });
  servedBytes = Buffer.from('much-larger-payload');
  await updater.check({ force: true });
  await assert.rejects(() => updater.apply(), /larger than the signed manifest/);
  assert.equal(installed, false);
});

test('allows redirect to another allowed host, refuses busy agent and CREW_RUN, and returns Mac prompt', async (t) => {
  const cfg = makeTemp();
  const kp = makeKeyPair();
  const bundle = signedBundle(kp, { version: '0.2.0', zipBytes: Buffer.from('good-zip-payload') });

  const assetServer = await startFakeServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/zip' });
    res.end(bundle.zipBytes);
  });
  const apiServer = await startFakeServer((req, res) => {
    if (req.url === '/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(releaseJson(apiServer.base, bundle));
    }
    if (req.url.endsWith(`/${MANIFEST_NAME}`)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(bundle.manifestBytes);
    }
    if (req.url.endsWith(`/${SIGNATURE_NAME}`)) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end(bundle.sigB64);
    }
    if (req.url.endsWith(`/${WINDOWS_ZIP_NAME}`)) {
      res.writeHead(302, { Location: `${assetServer.base}/dl/${WINDOWS_ZIP_NAME}` });
      return res.end();
    }
    res.writeHead(404).end();
  });
  t.after(async () => {
    await apiServer.close();
    await assetServer.close();
    fs.rmSync(cfg, { recursive: true, force: true });
  });

  // Note: both use 127.0.0.1 which is explicitly injected for the local fake server test only.
  let busy = true;
  let appliedZip = '';
  const winUpdater = createUpdater({
    configDir: cfg,
    currentVersion: '0.1.0',
    platform: 'win32',
    publicKey: kp.publicKeyB64,
    apiUrl: `${apiServer.base}/latest`,
    allowedHosts: new Set(['127.0.0.1']),
    allowHttp: true,
    isBusy: async () => ({ busy, running: busy ? 2 : 0 }),
    applyWindows: async ({ zipPath }) => {
      appliedZip = zipPath;
      return { ok: true, rolledBack: false, message: 'Updated.' };
    },
  });

  await winUpdater.check({ force: true });
  const busyRes = await winUpdater.apply({ wait: false });
  assert.equal(busyRes.ok, false);
  assert.equal(busyRes.status, 'busy');
  assert.equal(busyRes.running, 2);
  assert.equal(appliedZip, '');

  // Wait until idle succeeds once busy clears.
  setTimeout(() => { busy = false; }, 40);
  const okRes = await winUpdater.apply({ wait: true, waitMs: 2000, pollMs: 15 });
  assert.equal(okRes.ok, true);
  assert.ok(fs.existsSync(appliedZip));

  // CREW_RUN refuses apply.
  const agentUpdater = createUpdater({
    configDir: cfg,
    env: { CREW_RUN: '1' },
    currentVersion: '0.1.0',
    platform: 'win32',
    publicKey: kp.publicKeyB64,
    apiUrl: `${apiServer.base}/latest`,
    allowedHosts: new Set(['127.0.0.1']),
    allowHttp: true,
  });
  await assert.rejects(() => agentUpdater.apply(), /own click/);

  // Mac returns prompt for the agent (no silent building).
  const macUpdater = createUpdater({
    configDir: cfg,
    currentVersion: '0.1.0',
    platform: 'darwin',
    publicKey: kp.publicKeyB64,
    apiUrl: `${apiServer.base}/latest`,
    allowedHosts: new Set(['127.0.0.1']),
    allowHttp: true,
  });
  const macRes = await macUpdater.apply();
  assert.equal(macRes.ok, true);
  assert.equal(macRes.mode, 'prompt');
  assert.match(macRes.prompt, /desktop\/build\.sh/);
  assert.match(macRes.prompt, /desktop\/swap\.sh/);
  assert.match(macRes.prompt, /v0\.2\.0/);
});

test('Windows update stops via instance.mjs, preserves user data, and rolls back when broken new version does not start', async (t) => {
  const root = makeTemp('crew-win-upd-');
  const installDir = path.join(root, 'install');
  const stagingDir = path.join(root, 'staging');
  const backupDir = path.join(root, 'backup');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.mkdirSync(path.join(installDir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(installDir, 'server', 'gateway'), { recursive: true });
  fs.writeFileSync(path.join(installDir, 'helper.mjs'), '// helper v1\n');
  fs.writeFileSync(path.join(installDir, 'server', 'gateway', 'server.mjs'), '// server v1\n');
  fs.writeFileSync(path.join(installDir, 'data', 'chats.json'), '{"chats":["keep-me"]}');
  fs.writeFileSync(path.join(installDir, 'config.json'), '{"account":"keep-me"}');
  fs.writeFileSync(path.join(installDir, 'app.dat'), 'sealed-account');
  fs.writeFileSync(path.join(installDir, 'view.json'), '{"zoom":110}');

  fs.mkdirSync(stagingDir, { recursive: true });
  const zipPath = path.join(stagingDir, WINDOWS_ZIP_NAME);
  fs.writeFileSync(zipPath, 'fake-zip');
  const expected = {
    size: fs.statSync(zipPath).size,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex'),
  };

  // Use a real local pipe from windows/instance.mjs to prove stopRunning is wired cleanly.
  const pipe = pipeName(installDir, 'linux');
  let pipeStopped = false;
  const server = await claim(pipe, (srv, sock) => {
    pipeStopped = true;
    sock.end();
    srv.close();
  });
  assert.ok(server);

  const starts = [];
  let runningVersion = 'v1';
  const result = await applyWindowsUpdate({
    zipPath,
    expected,
    stagingDir,
    installDir,
    backupDir,
    timeoutMs: 120,
    pollMs: 20,
    stop: (dir) => stopRunning(pipeName(dir, 'linux'), 2000),
    extract: (_zip, outDir) => {
      fs.mkdirSync(path.join(outDir, 'server', 'gateway'), { recursive: true });
      fs.writeFileSync(path.join(outDir, 'helper.mjs'), '// helper v2 broken\n');
      fs.writeFileSync(path.join(outDir, 'server', 'gateway', 'server.mjs'), '// server v2 broken\n');
    },
    installStep: (from, to) => {
      fs.copyFileSync(path.join(from, 'helper.mjs'), path.join(to, 'helper.mjs'));
      fs.copyFileSync(path.join(from, 'server', 'gateway', 'server.mjs'), path.join(to, 'server', 'gateway', 'server.mjs'));
    },
    start: async (dir) => {
      const helperText = fs.readFileSync(path.join(dir, 'helper.mjs'), 'utf8');
      runningVersion = helperText.includes('v2') ? 'v2' : 'v1';
      starts.push(runningVersion);
    },
    healthCheck: () => runningVersion === 'v1', // v2 never becomes healthy; v1 comes right back!
    backup: copyCodeSnapshot,
    restore: restoreCodeSnapshot,
  });

  assert.equal(pipeStopped, true);
  assert.equal(result.ok, false);
  assert.equal(result.rolledBack, true);
  assert.equal(result.recovered, true);
  assert.deepEqual(starts, ['v2', 'v1']);
  assert.equal(fs.readFileSync(path.join(installDir, 'helper.mjs'), 'utf8'), '// helper v1\n');
  assert.equal(fs.readFileSync(path.join(installDir, 'server', 'gateway', 'server.mjs'), 'utf8'), '// server v1\n');
  assert.match(result.message, /version before it is back/i);

  // User data is never touched.
  assert.equal(fs.readFileSync(path.join(installDir, 'data', 'chats.json'), 'utf8'), '{"chats":["keep-me"]}');
  assert.equal(fs.readFileSync(path.join(installDir, 'config.json'), 'utf8'), '{"account":"keep-me"}');
  assert.equal(fs.readFileSync(path.join(installDir, 'app.dat'), 'utf8'), 'sealed-account');
  assert.equal(fs.readFileSync(path.join(installDir, 'view.json'), 'utf8'), '{"zoom":110}');
});

test('tools/release.mjs prepares clean copy, package, signed manifest, notes, and commands without publishing', () => {
  const outDir = makeTemp('crew-rel-out-');
  const kp = makeKeyPair();
  try {
    const res = prepareRelease({
      version: '0.2.0',
      outDir,
      changes: ['One change', 'Two change', 'Three change'],
      includeLocalIdentity: false,
      buildPublic: (dest) => {
        fs.mkdirSync(dest, { recursive: true });
        return { outDir: dest, copied: 5, findings: [], denyCount: 0 };
      },
      packWin: (destZip) => {
        fs.mkdirSync(path.dirname(destZip), { recursive: true });
        fs.writeFileSync(destZip, 'fake-windows-package');
      },
      keyStore: {
        ensure: () => ({ privateKey: kp.privateKey, publicKeyB64: kp.publicKeyB64, created: true }),
      },
    });

    const manifestBytes = fs.readFileSync(path.join(res.releaseDir, 'crew-manifest.json'));
    const sigText = fs.readFileSync(path.join(res.releaseDir, 'crew-manifest.sig'), 'utf8');
    const verified = verifyManifest(manifestBytes, sigText, { publicKey: kp.publicKeyB64, currentVersion: '0.1.0' });
    assert.equal(verified.version, '0.2.0');
    assert.deepEqual(verified.changes, ['One change', 'Two change', 'Three change']);
    assert.ok(fs.existsSync(path.join(res.releaseDir, 'RELEASE_NOTES.md')));
    assert.match(res.commands, /gh release create v0\.2\.0/);
    assert.match(res.commands, /Nothing was published/);
    assert.ok(!res.commands.includes('PRIVATE KEY'));
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test('Windows rejects altered cached package details before downloading', async t => {
  const configDir = makeTemp();
  t.after(() => fs.rmSync(configDir, { recursive: true, force: true }));
  const kp = makeKeyPair();
  const { manifest, manifestBytes, sigB64 } = signedBundle(kp);
  const available = { ...manifest, manifestRaw: manifestBytes.toString('base64'), sigRaw: sigB64,
    windowsZip: { ...manifest.files[0], size: 1, url: 'invalid' } };
  fs.writeFileSync(path.join(configDir, 'update-state.json'), JSON.stringify({ available }));
  const updater = createUpdater({ configDir, env: {}, platform: 'win32', currentVersion: '0.1.0', publicKey: kp.publicKeyB64 });
  await assert.rejects(updater.apply(), /verified Windows package/);
});

test('GitHub’s list is used up: the fixed address answers, still signed, and the newest version is no fault', async (t) => {
  const cfg = makeTemp(), kp = makeKeyPair(), bundle = signedBundle(kp);
  let status = 403;
  const fake = await startFakeServer((req, res) => {
    if (req.url === '/api') return res.writeHead(status).end('{}');
    if (req.url === `/fixed/latest/${MANIFEST_NAME}`) return res.writeHead(200).end(bundle.manifestBytes);
    if (req.url === `/fixed/latest/${SIGNATURE_NAME}`) return res.writeHead(200).end(bundle.sigB64);
    res.writeHead(404).end();
  });
  t.after(async () => (await fake.close(), fs.rmSync(cfg, { recursive: true, force: true })));
  const make = (currentVersion, publicKey = kp.publicKeyB64) => createUpdater({
    currentVersion, publicKey, platform: 'win32', apiUrl: `${fake.base}/api`, latestUrl: `${fake.base}/fixed/latest/`,
    downloadPrefix: '/files/', allowedHosts: new Set(['127.0.0.1']), allowHttp: true,
  });
  const found = await make('0.1.0').check({ force: true });
  assert.equal(found.available.version, '0.2.0');
  const same = await make('0.2.0').check({ force: true });
  assert.deepEqual([same.status, same.available, same.error, same.message], ['up_to_date', null, '', 'You have the latest version.']);
  await assert.rejects(make('0.1.0', makeKeyPair().publicKeyB64).check({ force: true }), /signature/);
  status = 500; // another fault stays a fault
  await assert.rejects(make('0.1.0').check({ force: true }), /error 500/);
});
