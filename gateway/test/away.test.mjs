// Tests for gateway/away.mjs using a fake `tailscale` executable and injected interfaces.
// Never invokes a real Tailscale command or touches real network settings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  AWAY_DISCLAIMER,
  createAway,
  isOwnTailscaleAddress,
  isTailscaleAddress,
  ownDnsName,
  parseTailscaleStatus,
} from '../away.mjs';
import { createDevices } from '../devices.mjs';
import { world } from './helpers.mjs';

const FP = 'a'.repeat(64);
const OWN_IP = '100.64.10.20';
const PEER_IP = '100.64.99.88';
const OWN_NETS = { utun9: [{ family: 'IPv4', internal: false, address: OWN_IP }], en0: [{ family: 'IPv4', internal: false, address: '192.168.1.5' }] };
const NO_TS_NETS = { en0: [{ family: 'IPv4', internal: false, address: '192.168.1.5' }] };

function makeFakeTailscale(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-fake-ts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'tailscale');
  const log = path.join(dir, 'calls.log');
  const replyFile = path.join(dir, 'reply.json');
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args.length !== 2 || args[0] !== 'status' || args[1] !== '--json') {
  console.error('unexpected args: ' + args.join(' '));
  process.exit(99);
}
const cfg = JSON.parse(fs.readFileSync(${JSON.stringify(replyFile)}, 'utf8'));
if (cfg.stdout) process.stdout.write(cfg.stdout);
if (cfg.exit) process.exit(cfg.exit);
`;
  fs.writeFileSync(bin, script, { mode: 0o755 });
  return {
    bin,
    set(stdout, exit = 0) {
      fs.writeFileSync(replyFile, JSON.stringify({ stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout), exit }));
    },
    calls() {
      if (!fs.existsSync(log)) return [];
      return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    },
  };
}

const hasForbiddenWords = (text) => /\b(VPN|tailnet|IP)\b/i.test(String(text || ''));

test('address and DNS validators allow only canonical own Tailscale values', () => {
  assert.equal(isTailscaleAddress(OWN_IP), true);
  assert.equal(isTailscaleAddress('::ffff:' + OWN_IP), true);
  assert.equal(isTailscaleAddress('100.127.255.254'), true);
  assert.equal(isTailscaleAddress('100.63.0.1'), false);
  assert.equal(isTailscaleAddress('100.128.0.1'), false);
  assert.equal(isTailscaleAddress('192.168.1.5'), false);
  assert.equal(isTailscaleAddress('127.0.0.1'), false);
  assert.equal(isTailscaleAddress('100.064.1.1'), false);
  assert.equal(isTailscaleAddress('8.8.8.8'), false);
  assert.equal(isTailscaleAddress('not-an-address'), false);

  assert.equal(isOwnTailscaleAddress(OWN_IP, OWN_NETS), true);
  assert.equal(isOwnTailscaleAddress(PEER_IP, OWN_NETS), false);
  assert.equal(isOwnTailscaleAddress(OWN_IP, NO_TS_NETS), false);

  assert.equal(ownDnsName('my-mac.example.ts.net.'), 'my-mac.example.ts.net');
  assert.equal(ownDnsName('my-mac.example.com'), null);
  assert.equal(ownDnsName('bad host.ts.net'), null);
});

test('fake tailscale: all states, read-only invocation, and zero peer leakage', async (t) => {
  const fake = makeFakeTailscale(t);
  const devices = createDevices(() => 1000);
  const opened = [];
  const away = createAway({
    bin: fake.bin,
    port: 3300,
    fp: FP,
    nets: () => OWN_NETS,
    devices,
    platform: 'darwin',
    exists: () => true,
    openApp: (p, plat) => (opened.push([p, plat]), true),
  });

  // signed_out
  fake.set({ BackendState: 'NeedsLogin', AuthURL: 'https://login.example/secret-auth-url', Peer: { p1: { HostName: 'PrivateFriendPhone', TailscaleIPs: [PEER_IP] } } });
  let s = await away.status();
  assert.equal(s.state, 'signed_out');
  assert.equal(s.installed, true);
  assert.equal(s.signedIn, false);
  assert.equal(s.canLearn, false);
  assert.equal(s.awayUrl, null);
  assert.ok(!JSON.stringify(s).includes('PrivateFriendPhone'));
  assert.ok(!JSON.stringify(s).includes(PEER_IP));
  assert.ok(!JSON.stringify(s).includes('secret-auth-url'));
  assert.equal(hasForbiddenWords(s.message), false);
  assert.equal(s.disclaimer, AWAY_DISCLAIMER);

  // off (with non-zero exit code still writing JSON)
  fake.set({ BackendState: 'Stopped', Self: { TailscaleIPs: [OWN_IP] } }, 1);
  s = await away.status();
  assert.equal(s.state, 'off');
  assert.equal(s.installed, true);
  assert.equal(s.signedIn, true);
  assert.equal(s.running, false);
  assert.equal(s.canLearn, false);
  assert.equal(s.works, false);
  assert.equal(hasForbiddenWords(s.message), false);

  // starting
  fake.set({ BackendState: 'Starting' });
  s = await away.status();
  assert.equal(s.state, 'starting');
  assert.equal(s.canLearn, false);
  assert.equal(hasForbiddenWords(s.message), false);

  // running with no address yet -> starting
  fake.set({ BackendState: 'Running', Self: { TailscaleIPs: [] } });
  s = await away.status();
  assert.equal(s.state, 'starting');
  assert.equal(s.canLearn, false);

  // running with peer data present -> only own address exposed, never peer name or address
  fake.set({
    BackendState: 'Running',
    Self: { TailscaleIPs: [PEER_IP, OWN_IP], DNSName: 'my-mac.demo.ts.net.' },
    Peer: { peer1: { HostName: 'SecretOtherDevice', DNSName: 'other.demo.ts.net.', TailscaleIPs: [PEER_IP] } },
    CurrentTailnet: { Name: 'secret-tailnet-name' },
    User: { 1: { LoginName: 'secret-person@example.com' } },
  });
  s = await away.status();
  assert.equal(s.state, 'on');
  assert.equal(s.installed, true);
  assert.equal(s.signedIn, true);
  assert.equal(s.running, true);
  assert.equal(s.address, OWN_IP);
  assert.equal(s.awayUrl, `https://${OWN_IP}:3300`);
  assert.equal(s.dnsName, 'my-mac.demo.ts.net');
  assert.equal(s.canLearn, true);
  assert.equal(s.works, false);
  assert.deepEqual(s.urls, ['https://192.168.1.5:3300', `https://${OWN_IP}:3300`]);
  const dump = JSON.stringify(s);
  assert.ok(!dump.includes('SecretOtherDevice'));
  assert.ok(!dump.includes('other.demo.ts.net'));
  assert.ok(!dump.includes(PEER_IP));
  assert.ok(!dump.includes('secret-tailnet-name'));
  assert.ok(!dump.includes('secret-person@example.com'));
  assert.equal(hasForbiddenWords(s.message), false);

  // phone talks at home -> still not verified away
  devices.seen({ headers: { 'x-crew-device': 'iphone/1' }, socket: { remoteAddress: '192.168.1.9' } });
  s = await away.status();
  assert.equal(s.works, false);
  assert.equal(s.phoneSeen.homeSeen, true);
  assert.equal(s.phoneSeen.anyAway, false);
  assert.equal(hasForbiddenWords(s.message), false);

  // phone talks over Tailscale -> Works away from home
  devices.seen({ headers: { 'x-crew-device': 'iphone/1' }, socket: { remoteAddress: OWN_IP } });
  s = await away.status();
  assert.equal(s.works, true);
  assert.equal(s.message, 'Works away from home');
  assert.equal(s.phoneSeen.anyAway, true);
  assert.ok(!JSON.stringify(devices.list()).includes(OWN_IP));

  // bad JSON -> unknown
  fake.set('not json');
  s = await away.status();
  assert.equal(s.state, 'unknown');
  assert.equal(s.canLearn, false);
  assert.equal(hasForbiddenWords(s.message), false);

  // open() launches app with zero args
  const openRes = away.open();
  assert.equal(openRes.opened, true);
  assert.equal(opened.length, 1);

  // Every single call to fake tailscale was strictly `status --json`.
  const calls = fake.calls();
  assert.ok(calls.length >= 6);
  for (const args of calls) assert.deepEqual(args, ['status', '--json']);
});

test('missing binary and non-own address are refused safely', async () => {
  const missing = createAway({
    bin: '/nonexistent/tailscale-binary-for-test',
    exec: async () => {
      throw Object.assign(new Error('not found'), { code: 'ENOENT' });
    },
    exists: () => false,
    nets: () => NO_TS_NETS,
    fp: FP,
  });
  const m = await missing.status();
  assert.equal(m.state, 'missing');
  assert.equal(m.installed, false);
  assert.equal(m.canLearn, false);
  assert.equal(hasForbiddenWords(m.message), false);
  assert.equal(hasForbiddenWords(m.title), false);
  assert.equal(hasForbiddenWords(m.offer), false);
  assert.equal(hasForbiddenWords(m.disclaimer), false);
  assert.equal(missing.open().opened, false);

  // Address claimed by Tailscale JSON is NOT on this computer's interfaces -> refused!
  const spoofed = parseTailscaleStatus(
    JSON.stringify({ BackendState: 'Running', Self: { TailscaleIPs: [PEER_IP] } }),
    { nets: OWN_NETS, port: 3300, fp: FP },
  );
  assert.equal(spoofed.state, 'on');
  assert.equal(spoofed.canLearn, false);
  assert.equal(spoofed.address, null);
  assert.equal(spoofed.awayUrl, null);
  assert.equal(spoofed.reason, 'not_own_address');

  // Invalid certificate fingerprint -> canLearn is false.
  const noFp = parseTailscaleStatus(
    JSON.stringify({ BackendState: 'Running', Self: { TailscaleIPs: [OWN_IP] } }),
    { nets: OWN_NETS, port: 3300, fp: 'bad' },
  );
  assert.equal(noFp.canLearn, false);
  assert.equal(noFp.reason, 'no_certificate');
});

test('GET /v1/away requires token and rejects web Origin header', async (t) => {
  const fake = makeFakeTailscale(t);
  fake.set({ BackendState: 'Running', Self: { TailscaleIPs: [OWN_IP], DNSName: 'host.demo.ts.net.' } });
  const w = await world({
    brain: false,
    orca: false,
    extra: {
      away: {
        bin: fake.bin,
        nets: () => OWN_NETS,
        exists: () => true,
      },
    },
  });
  try {
    assert.equal((await w.call('GET', '/v1/away', { token: 'wrong' })).status, 401);
    assert.equal((await w.call('GET', '/v1/away', { headers: { Origin: 'https://example.com' } })).status, 403);
    const ok = await w.call('GET', '/v1/away');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.state, 'on');
    assert.equal(ok.body.canLearn, true);
    assert.equal(ok.body.fp, w.app.config.fp);
    assert.equal(ok.body.awayUrl, `https://${OWN_IP}:${w.app.port}`);
    assert.equal(ok.body.disclaimer, AWAY_DISCLAIMER);
  } finally {
    await w.close();
  }
});
