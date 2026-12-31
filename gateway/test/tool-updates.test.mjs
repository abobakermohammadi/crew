import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compareToolVersions, createToolUpdates, parseToolVersion } from '../tool-updates.mjs';
import { exec } from '../projects/cli.mjs';

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-fake-tool-'));
  const bin = path.join(dir, 'node_modules', '@openai', 'codex', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', '@openai', 'codex', 'package.json'), JSON.stringify({ name: '@openai/codex', version: '0.177.4' }));
  const cmd = path.join(bin, 'codex');
  fs.writeFileSync(cmd, '#!/usr/bin/env node\nconst fs=require("node:fs"),path=require("node:path");const p=path.resolve(__dirname,"../package.json");const a=process.argv[2];if(a==="--version")process.stdout.write("Codex "+JSON.parse(fs.readFileSync(p)).version);else if(a==="update"){const v=JSON.parse(fs.readFileSync(p));v.version="0.178.0";fs.writeFileSync(p,JSON.stringify(v));process.stdout.write("updated")}else process.exit(19);\n');
  fs.chmodSync(cmd, 0o700);
  return { dir, cli: { cmd, pre: [] }, close: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('tool version comparison rejects malformed output and orders semver', () => {
  assert.equal(parseToolVersion('Codex 0.177.4'), '0.177.4');
  assert.equal(parseToolVersion('not-a-version'), null);
  assert.equal(compareToolVersions('0.178.0', '0.177.4'), 1);
  assert.equal(compareToolVersions('nonsense', '0.1.0'), null);
});

test('registry nonsense and offline responses never become an update', async (t) => {
  const f = fixture(); t.after(f.close);
  let versionOut = '0.177.4';
  const resolveCli = (id) => id === 'codex' ? f.cli : null;
  const run = async (_cli, args) => ({ ok: true, stdout: args[0] === '--version' ? versionOut : '' });
  const nonsense = createToolUpdates({ resolveCli, run, fetchImpl: async () => ({ ok: true, json: async () => ({ name: '@openai/codex', version: 'latest!!' }) }) });
  assert.equal((await nonsense.check()).updates.length, 0);
  const offline = createToolUpdates({ resolveCli, run, fetchImpl: async () => { throw Error('offline'); } });
  assert.equal((await offline.check()).tools[0].status, 'Newest version not known');
});

test('update waits for busy chats, verifies the version, and rejects a second click', async (t) => {
  const f = fixture(); t.after(f.close);
  let busy = 1, updates = 0, version = '0.177.4', release;
  const running = new Promise((r) => { release = r; });
  const service = createToolUpdates({ resolveCli: (id) => id === 'codex' ? f.cli : null,
    isBusy: async () => busy, pollMs: 1, timeoutMs: 1000,
    run: async (_cli, args) => {
      if (args[0] === 'update') { updates++; await running; version = '0.178.0'; }
      return { ok: true, stdout: version };
    }, fetchImpl: async () => { throw Error('offline'); } });
  assert.match((await service.apply('codex')).message, /working in 1 chat/);
  const first = service.apply('codex', { wait: true });
  await tick();
  assert.equal((await service.apply('codex', { wait: true })).status, 'busy');
  busy = 0; release();
  assert.equal((await first).message, 'Codex is now 0.178.0.');
  assert.equal(updates, 1);
});

test('failed tool update reports a safe manual command; unknown tools cannot run', async (t) => {
  const f = fixture(); t.after(f.close);
  const service = createToolUpdates({ resolveCli: () => f.cli, run: async (_cli, args) => ({ ok: args[0] === '--version', stdout: '0.177.4' }) });
  const failed = await service.apply('codex');
  assert.match(failed.message, /command by hand/);
  assert.equal(failed.command, 'codex update');
  assert.equal((await service.apply('anything')).ok, false);
});

test('a successful command that leaves the old version is not reported as an update', async (t) => {
  const f = fixture(); t.after(f.close);
  const service = createToolUpdates({ resolveCli: (id) => id === 'codex' ? f.cli : null,
    run: async (_cli, args) => ({ ok: true, stdout: '0.177.4' }) });
  const result = await service.apply('codex');
  assert.equal(result.ok, false);
  assert.match(result.message, /could not confirm/);
  assert.equal(result.command, 'codex update');
});

test('a waiting update can be cancelled without running the tool command', async (t) => {
  const f = fixture(); t.after(f.close);
  let calls = 0;
  const service = createToolUpdates({ resolveCli: (id) => id === 'codex' ? f.cli : null,
    isBusy: async () => 1, pollMs: 1, timeoutMs: 1000,
    run: async (_cli, args) => { calls++; return { ok: true, stdout: args[0] === '--version' ? '0.177.4' : '' }; } });
  const pending = service.apply('codex', { wait: true });
  await tick();
  assert.equal(service.cancel('codex'), true);
  assert.equal((await pending).status, 'cancelled');
  assert.equal(calls, 0);
});

test('only the fake installed tool program receives the fixed update argv', async (t) => {
  const f = fixture(); t.after(f.close);
  const service = createToolUpdates({ resolveCli: (id) => id === 'codex' ? f.cli : null, run: exec,
    env: { PATH: process.env.PATH }, fetchImpl: async () => { throw Error('offline'); } });
  const result = await service.apply('codex');
  assert.equal(result.message, 'Codex is now 0.178.0.');
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir, 'node_modules', '@openai', 'codex', 'package.json'))).version, '0.178.0');
});

test('Later hides the same tool version but keeps it in Settings', async (t) => {
  const f = fixture(); t.after(f.close);
  const service = createToolUpdates({ resolveCli: (id) => id === 'codex' ? f.cli : null,
    run: async (_cli, args) => ({ ok: true, stdout: args[0] === '--version' ? '0.177.4' : '' }),
    fetchImpl: async () => ({ ok: true, json: async () => ({ name: '@openai/codex', version: '0.178.0' }) }) });
  assert.equal((await service.check()).updates.length, 1);
  assert.equal(service.later('codex'), true);
  assert.equal((await service.status()).updates.length, 0);
  assert.equal((await service.status()).tools[0].available, true);
});
