// Stop must mean gone, also where taskkill is refused.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { keepServer } from '../alone.mjs';
import { endTree } from '../lib/projects/cli.mjs';

const refuses = (exe, args, options, done) => done(new Error('Access is denied.'));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** A program that starts one of its own and says its number. */
async function family(t) {
  const child = spawn(process.execPath, ['-e', "const c=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(c.pid);setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
  const helper = Number(await new Promise((r) => child.stdout.once('data', r)));
  t.after(() => {
    for (const pid of [helper, child.pid]) if (alive(pid)) process.kill(pid, 'SIGKILL');
  });
  return { child, helper };
}

test('taskkill refused: the known child first, then the program, and gone is checked', async (t) => {
  const { child, helper } = await family(t);
  const list = async () => [[helper, child.pid], [child.pid, process.pid]];
  assert.equal(await endTree(child, { run: refuses, list }), true);
  assert.ok(!alive(helper));
  for (let i = 0; i < 50 && alive(child.pid); i++) await sleep(20);
  assert.ok(!alive(child.pid));
});

test('taskkill refused and nothing works: it is not called stopped', async (t) => {
  const stuck = { pid: 4242, kill: () => {} };
  const kill = () => true;
  assert.equal(await endTree(stuck, { run: refuses, list: async () => [], kill, wait: 200 }), false);
  // The list of processes is not to be had either: nobody can say it is gone.
  const gone = { pid: 4243, kill: () => {} };
  assert.equal(await endTree(gone, { run: refuses, list: async () => null, kill: () => { throw Object.assign(new Error(), { code: 'ESRCH' }); } }), false);
});

test('stopping the server waits until it is gone, so its files can be replaced', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-'));
  const file = path.join(dir, 'server.mjs');
  fs.writeFileSync(file, 'console.log("Crew gateway on port 1"); setInterval(() => {}, 1000);');
  let child, up;
  const ready = new Promise((r) => (up = r));
  const server = keepServer({ file, env: process.env, ready: up, start: (...a) => (child = spawn(...a)) });
  await ready;
  assert.equal(await server.stop(), true);
  assert.ok(child.exitCode !== null || child.signalCode !== null);
  fs.rmSync(dir, { recursive: true });
});

test('a stalled tree command cannot hold setup while the gateway is starting', async (t) => {
  let child;
  const server = keepServer({
    file: import.meta.filename, env: {}, wait: 50,
    start: () => (child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'])),
    end: () => new Promise(() => {}),
  });
  t.after(() => child.kill());
  const began = Date.now();
  assert.equal(await server.stop(), true);
  assert.ok(Date.now() - began < 1000);
  assert.ok(child.exitCode !== null || child.signalCode !== null);
});
