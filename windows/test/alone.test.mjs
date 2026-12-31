// Crew on a PC by itself, with a fake agent and example folders only. Runs on Windows and on the Mac.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { keepServer, localPairing, serverEnv } from '../alone.mjs';
import { roomFor, wantsMac } from '../install.mjs';
import { createClient } from '../net.mjs';
import { windowsResolver } from '../../gateway/projects/cli.mjs';
import { createLauncher } from '../../gateway/projects/launch.mjs';
import * as running from '../../gateway/projects/running.mjs';

const servers = [];
const temp = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'alone-')));
  t.after(async () => {
    for (const server of servers.splice(0)) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  return dir;
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('the first question: Enter is this PC; too little space is said plainly', async (t) => {
  assert.equal(await wantsMac(async () => '', () => {}), false);
  assert.equal(await wantsMac(async () => ' 2', () => {}), true);
  const from = path.join(import.meta.dirname, '..');
  assert.throws(() => roomFor(from, temp(t), true, () => 10 * 1024 ** 2), /needs about \d+ MB free on this PC and there is 10 MB/);
  roomFor(from, temp(t), true, () => 10 * 1024 ** 3);
});

test('a fake agent from npm’s shim is started, answers and is stopped', async (t) => {
  const home = temp(t);
  const npm = path.join(home, 'AppData', 'Roaming', 'npm');
  const script = path.join(npm, 'node_modules', 'fake', 'cli.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, `const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const args = process.argv.slice(2), dir = ${JSON.stringify(home)};
fs.appendFileSync(path.join(dir, 'calls'), JSON.stringify(args) + '\\n');
process.stdout.write('{"type":"thinking"}\\n');
if (args.join(' ').includes('take your time')) {
  const helper = cp.spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'helper.pid'), String(helper.pid));
  setInterval(() => {}, 1000);
}
`);
  fs.writeFileSync(path.join(npm, 'claude.cmd'), '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\fake\\cli.js" %*\r\n');
  const env = { ...process.env, PATH: '', Path: '', APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') };
  const resolveCli = windowsResolver({ env, home });
  assert.deepEqual(resolveCli('claude'), { cmd: process.execPath, pre: [script] });
  assert.equal(resolveCli('codex'), null);
  const launcher = createLauncher({ env, home, resolveCli, earlyMs: 300, startMs: 20_000 });
  const session = '11111111-2222-3333-4444-555555555555';
  const started = await launcher.plain({ dir: home, harness: 'claude', prompt: 'say hello' });
  assert.match(started.sessionId, /^[0-9a-f-]{36}$/);
  await launcher.resume({ harness: 'claude', sessionId: session, cwd: home, text: 'and again', choice: [] });
  for (let i = 0; i < 100 && launcher.busy(session); i++) await sleep(100);
  await launcher.resume({ harness: 'claude', sessionId: session, cwd: home, text: 'take your time', choice: [] });
  assert.ok(launcher.busy(session));
  assert.ok(fs.readFileSync(path.join(home, 'calls'), 'utf8').includes('say hello'));
  while (!fs.existsSync(path.join(home, 'helper.pid'))) await sleep(50);
  const helper = Number(fs.readFileSync(path.join(home, 'helper.pid')));
  assert.equal(await running.stop(session), true);
  for (let i = 0; i < 100 && launcher.busy(session); i++) await sleep(100);
  assert.ok(!launcher.busy(session));
  if (process.platform === 'win32') {
    for (let i = 0; i < 100 && alive(helper); i++) await sleep(100);
    assert.ok(!alive(helper), 'what it had started is gone too');
  } else process.kill(helper);
});

test('the server runs here for this PC only, answers, and comes back if it ends', async (t) => {
  const dir = temp(t);
  const env = serverEnv(dir, { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'r'), LOCALAPPDATA: path.join(dir, 'l'), CREW_METERS: 'off', CREW_PORT: '0' });
  const ports = [];
  let child;
  const { spawn } = await import('node:child_process');
  const server = keepServer({ file: path.join(import.meta.dirname, '../../gateway/server.mjs'), env, waits: [100], ready: (p) => ports.push(p), start: (...a) => (child = spawn(...a)) });
  servers.push(server);
  const started = async (n) => {
    for (let i = 0; i < 400 && ports.length < n; i++) await sleep(100);
    assert.ok(ports.length >= n, 'the server started');
    const client = createClient(localPairing(dir, ports[n - 1]), { owner: true });
    const reply = await client.request('GET', '/v1/state', undefined, 20_000);
    client.close();
    assert.equal(reply.status, 200);
  };
  await started(1);
  child.kill('SIGKILL');
  await started(2);
  assert.equal(await server.stop(), true);
});

test('what gets installed is enough to start the server', async (t) => {
  const { copyFiles, copyServer } = await import('../install.mjs');
  const app = temp(t);
  const from = path.join(import.meta.dirname, '..');
  copyFiles(from, app);
  copyServer(from, app);
  const env = serverEnv(app, { ...process.env, HOME: app, USERPROFILE: app, CREW_METERS: 'off', CREW_PORT: '0' });
  const said = [];
  let ready;
  const up = new Promise((r) => (ready = r));
  const server = keepServer({ file: path.join(app, 'server', 'gateway', 'server.mjs'), env, waits: [60_000], log: (m) => said.push(m), ready });
  servers.push(server);
  const port = await Promise.race([up, sleep(30_000, null, { ref: false })]);
  assert.ok(port, said.join());
  assert.equal(await server.stop(), true);
});
