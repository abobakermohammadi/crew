// From the unpacked package: runtime\node.exe test\first-start.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { copyFiles, copyServer, copyRuntime } from '../install.mjs';
import { pipeName, stopRunning } from '../instance.mjs';

const began = Date.now();
const step = name => console.log(Date.now() - began, 'ms', name);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-first-'));
const dir = path.join(home, 'Local', 'Crew');
const from = path.resolve(import.meta.dirname, '..');
const root = process.env.SystemRoot || '';
const env = {
  HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'Roaming'), LOCALAPPDATA: path.dirname(dir),
  SystemRoot: root, WINDIR: root, TEMP: home, TMP: home, PATH: root ? path.join(root, 'System32') : '',
  CREW_HELPER_DIR: dir, CREW_PORT: '0', CREW_METERS: 'off',
};
let helper;
const children = new Set();
const running = new Set();
const alive = pid => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
};
function force() {
  helper?.kill('SIGKILL');
  for (const pid of running) if (alive(pid)) try { process.kill(pid, 'SIGKILL'); } catch {}
}
const watchdog = setTimeout(() => { step('timeout'); force(); process.exit(1); }, 56000);
try {
  step('copy installation');
  fs.mkdirSync(env.APPDATA);
  copyFiles(from, dir);
  copyServer(from, dir);
  const node = copyRuntime(from, dir) || process.execPath;
  fs.writeFileSync(path.join(dir, 'alone.json'), '{}');
  step('launch installed helper');
  helper = spawn(node, ['--max-old-space-size=64', path.join(dir, 'helper.mjs'), '--open', '--test-window'],
    { cwd: dir, env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const exit = new Promise(resolve => helper.once('exit', resolve));
  const link = await new Promise((resolve, reject) => {
    helper.once('error', reject);
    helper.once('exit', () => reject(Error('helper exited before opening')));
    helper.on('message', ({ url, pid, exited }) => {
      if (pid) { children.add(pid); running.add(pid); }
      if (exited) running.delete(exited);
      if (url) resolve(new URL(url));
    });
  });
  step('window requested');
  const start = Date.now();
  const redirect = await fetch(link, { redirect: 'manual' });
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get('location'), '/');
  const cookie = redirect.headers.get('set-cookie').split(';')[0];
  step('one-use redirect');
  const get = route => fetch(link.origin + route, { headers: { cookie }, signal: AbortSignal.timeout(5000) });
  const page = await (await get('/')).text();
  step('page received');
  assert.ok(Date.now() - start < 1000, 'first page exceeded one second');
  assert.ok(page.includes('Starting Crew…') && page.includes('<title>Crew</title>') && !page.includes('/open/'));
  assert.equal((await fetch(link, { redirect: 'manual' })).status, 403);
  for (const file of ['start', 'app', 'welcome']) assert.equal((await get('/' + file + '.mjs')).status, 200);
  step('welcome modules available');
  for (;;) {
    const response = await get('/ready');
    if (response.status === 204) break;
    assert.equal(response.status, 202);
    assert.ok(Date.now() - began < 43000, 'gateway timeout');
    await sleep(150);
  }
  step('gateway ready');
  const prefs = await (await get('/preferences')).json();
  assert.ok(prefs.alone && !prefs.welcomed);
  step('welcome selected');
  assert.ok(children.size);
  const log = fs.readFileSync(path.join(dir, 'crew.log'), 'utf8');
  assert.ok(Buffer.byteLength(log) <= 200000 && !log.includes(link.pathname) && !log.includes(home));
  const stopping = Date.now();
  step('stop over pipe');
  assert.ok(await stopRunning(pipeName(dir)));
  assert.equal(await exit, 0);
  while ([...children].some(alive) && Date.now() - stopping < 7900) await sleep(50);
  assert.ok(![...children].some(alive) && !alive(helper.pid));
  await assert.rejects(get('/'), e => e.cause?.code === 'ECONNREFUSED');
  assert.ok(Date.now() - stopping < 8000);
  step('helper, children and listener gone');
} catch (error) {
  step('failed: ' + (error.code || error.name));
  const file = path.join(dir, 'crew.log');
  if (fs.existsSync(file)) console.log(fs.readFileSync(file, 'utf8').trim().split('\n').slice(-8).join('\n'));
  process.exitCode = 1;
  if (helper?.pid && alive(helper.pid)) await stopRunning(pipeName(dir));
  force();
} finally {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 4 });
  clearTimeout(watchdog);
  step('temporary files removed');
}
