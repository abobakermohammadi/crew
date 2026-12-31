import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyPlaceholders, buildPublicCopy, scanCopy, scanFile } from './public.mjs';

function makeTemp(prefix = 'crew-pubtest-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function withFile(dir, rel, content, mode = 0o644) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, { mode });
  return full;
}

test('refuses planted secrets, private addresses, homes, emails, pairing links, certs, and binaries', () => {
  const dir = makeTemp();
  try {
    const cases = [
      ['mail.txt', 'contact alice@example.com for info\n', 'mail address'],
      ['lan.txt', 'host = 192.168.1.42\n', 'private IPv4 address'],
      ['ten.txt', 'host = 10.0.4.9\n', 'private IPv4 address'],
      ['ts-ip.txt', 'peer = 100.80.12.34\n', 'private IPv4 address'],
      ['ts-dns.txt', 'url = https://my-mac.tail1234.ts.net\n', 'Tailscale host'],
      ['mac-home.txt', 'path = /Users/someperson/work\n', 'macOS home folder'],
      ['linux-home.txt', 'path = /home/someperson/work\n', 'Linux home folder'],
      ['win-home.txt', 'path = C:\\Users\\someperson\\work\n', 'Windows home folder'],
      ['gh-tok.txt', `token = ghp_${'A'.repeat(24)}\n`, 'API key or token'],
      ['sk-tok.txt', `key = sk-${'b'.repeat(24)}\n`, 'API key or token'],
      ['slack-tok.txt', `tok = xoxb-${'1234567890-abcdef'}\n`, 'API key or token'],
      ['aws-tok.txt', 'id = AKIA1234567890ABCDEF\n', 'API key or token'],
      ['pair.txt', `crew://pair?d=${'Z'.repeat(32)}\n`, 'pairing link'],
      ['pair-win.txt', `crew-windows://pair?d=${'Z'.repeat(32)}\n`, 'pairing link'],
      ['pem.txt', `-----BEGIN PRIVATE KEY-----\n${'M'.repeat(40)}\n-----END PRIVATE KEY-----\n`, 'private key or certificate'],
      ['cert.pem', 'placeholder\n', 'forbidden file name'],
      ['.env.local', 'FOO=bar\n', 'forbidden file name'],
      ['token', 'abc\n', 'forbidden file name'],
      ['hello.txt', 'hi\n', 'forbidden file name'],
      ['secret.bin', Buffer.from([0x00, 0x01, 0x02, 0x03]), 'disallowed binary file'],
      ['shot.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]), 'disallowed binary file'],
      ['team.xcconfig', `DEVELOPMENT_TEAM = ${['AB12', 'CD34EF'].join('')}\n`, 'Apple team id'],
      ['bundle.swift', `let id = "com.${['abo', 'baker', 'builds'].join('')}.crew.extra"\n`, 'owner bundle id'],
    ];

    for (const [name, content, expectedReason] of cases) {
      const full = withFile(dir, name, content);
      const found = scanFile(full, name, { denyWords: [] });
      assert.ok(
        found.some((f) => f.reason === expectedReason),
        `${name}: expected "${expectedReason}", got ${JSON.stringify(found)}`
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses names loaded from an external deny-list file and blocks deny-list inside repo', () => {
  const dir = makeTemp();
  const repo = makeTemp('crew-repo-');
  const out = makeTemp('crew-out-');
  try {
    const denyFile = withFile(dir, 'deny.txt', '# projects\nSecretProjectOne\nOtherPerson\n');
    withFile(repo, 'README.md', 'Clean intro.\n');
    withFile(repo, 'gateway/note.mjs', '// mentions SecretProjectOne\n');

    const res = buildPublicCopy(out, { repoRoot: repo, denyListFile: denyFile, includeLocalIdentity: false });
    assert.ok(res.findings.some((f) => f.file === 'gateway/note.mjs' && f.reason === 'denied name or project'));

    const insideDeny = withFile(repo, 'deny-inside.txt', 'foo\n');
    assert.throws(() => buildPublicCopy(makeTemp('crew-out2-'), { repoRoot: repo, denyListFile: insideDeny }), /outside the repository/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('replaces owner bundle ids and team id with placeholders and allows public prompt URLs', () => {
  const ownerPrefix = `com.${['abo', 'baker', 'builds'].join('')}.crew`;
  const gh = ['abo', 'baker', 'mohammadi'].join('');
  const host = ['abo', 'baker', 'builds', '.com'].join('');

  const replaced = applyPlaceholders(
    `${ownerPrefix}.desktop\n${ownerPrefix}.screen\n${ownerPrefix}.pcscreen\nDEVELOPMENT_TEAM = YOURTEAMID\n`
  );
  assert.equal(replaced, 'com.yourname.crew.desktop\ncom.yourname.crew.screen\ncom.yourname.crew.pcscreen\nDEVELOPMENT_TEAM = YOURTEAMID\n');

  const dir = makeTemp();
  try {
    const file = withFile(
      dir,
      'INSTALL.md',
      `Clone https://github.com/${gh}/crew\nMetadata: https://${host}/crew/client.json\nSite: https://${host}/crew\n`
    );
    const findings = scanFile(file, 'INSTALL.md', { denyWords: [gh, `${['abo', 'baker', 'builds'].join('')}`] });
    assert.deepEqual(findings, []);

    const leaked = withFile(dir, 'leak.txt', `Someone wrote ${gh} outside the URL.\n`);
    const leakFindings = scanFile(leaked, 'leak.txt', { denyWords: [gh] });
    assert.ok(leakFindings.some((f) => f.reason === 'denied name or project'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('excludes git history, docs except allowed ones, bar, brain, and screenshots', () => {
  const repo = makeTemp('crew-repo-');
  const out = makeTemp('crew-out-');
  try {
    withFile(repo, '.git/config', '[core]\n');
    withFile(repo, 'README.md', '# Crew\n');
    withFile(repo, 'docs/NIGHT.md', 'secret\n');
    withFile(repo, 'docs/BOARD.md', 'secret\n');
    withFile(repo, 'docs/MORNING.md', 'secret\n');
    withFile(repo, 'docs/FOO-TASK.md', 'secret\n');
    withFile(repo, 'docs/drafts/room-plan-after-1440.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
    withFile(repo, 'bar/secret.swift', 'bar\n');
    withFile(repo, 'brain/secret.swift', 'brain\n');
    withFile(repo, 'desktop/Screenshots/owner.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
    withFile(repo, 'gateway/server.mjs', 'export const ok = true;\n');

    const res = buildPublicCopy(out, { repoRoot: repo, includeLocalIdentity: false });
    assert.deepEqual(res.findings, []);
    assert.equal(fs.existsSync(path.join(out, '.git')), false);
    assert.equal(fs.existsSync(path.join(out, 'docs/NIGHT.md')), false);
    assert.equal(fs.existsSync(path.join(out, 'docs/BOARD.md')), false);
    assert.equal(fs.existsSync(path.join(out, 'docs/MORNING.md')), false);
    assert.equal(fs.existsSync(path.join(out, 'docs/FOO-TASK.md')), false);
    assert.equal(fs.existsSync(path.join(out, 'bar')), false);
    assert.equal(fs.existsSync(path.join(out, 'brain')), false);
    assert.equal(fs.existsSync(path.join(out, 'desktop/Screenshots')), false);
    assert.equal(fs.existsSync(path.join(out, 'docs/drafts/room-plan-after-1440.png')), true);
    assert.equal(fs.existsSync(path.join(out, 'gateway/server.mjs')), true);
    assert.deepEqual(scanCopy(out), []);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('includes contribution templates, CI workflow, and community README while blocking unlisted .github files', () => {
  const repo = makeTemp('crew-repo-');
  const out = makeTemp('crew-out-');
  try {
    withFile(repo, 'CONTRIBUTING.md', '# Contributing\n');
    withFile(repo, '.github/PULL_REQUEST_TEMPLATE.md', '## What changed\n');
    withFile(repo, '.github/ISSUE_TEMPLATE/something-annoying.md', '---\nname: Something annoying\n---\n');
    withFile(repo, '.github/workflows/test.yml', 'on:\n  pull_request:\npermissions:\n  contents: read\n');
    withFile(repo, '.github/workflows/unlisted.yml', 'on:\n  pull_request_target:\n');
    withFile(repo, 'community/android/README.md', '# Community Android\n');

    const res = buildPublicCopy(out, { repoRoot: repo, includeLocalIdentity: false });
    assert.deepEqual(res.findings, []);
    assert.equal(fs.existsSync(path.join(out, 'CONTRIBUTING.md')), true);
    assert.equal(fs.existsSync(path.join(out, '.github/PULL_REQUEST_TEMPLATE.md')), true);
    assert.equal(fs.existsSync(path.join(out, '.github/ISSUE_TEMPLATE/something-annoying.md')), true);
    assert.equal(fs.existsSync(path.join(out, '.github/workflows/test.yml')), true);
    assert.equal(fs.existsSync(path.join(out, '.github/workflows/unlisted.yml')), false);
    assert.equal(fs.existsSync(path.join(out, 'community/android/README.md')), true);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('the real CI workflow is pull_request only, read-only, secret-free, and SHA-pinned', () => {
  const yml = fs.readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8');
  assert.match(yml, /^\s*pull_request:/m);
  assert.ok(!yml.includes('pull_request_target'));
  assert.match(yml, /permissions:\s*\n\s*contents:\s*read/);
  assert.ok(!/\bsecrets\./.test(yml));
  const uses = [...yml.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
  assert.ok(uses.length >= 2);
  for (const ref of uses) {
    assert.match(ref, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/, `action not pinned to commit SHA: ${ref}`);
  }
});
