import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sleep, world } from './helpers.mjs';

const server = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs');

test('nobody connected: no processes started, no brain, no file watching', async () => {
  const w = await world({ timings: { activeWindow: 200, activeMs: 100, idleMs: 100, orcaActiveMs: 100, orcaIdleMs: 100, teamsMs: 100 } });
  try {
    await w.agent('Fix the login page');
    await sleep(600);
    const before = w.orcaLog().length;
    const scans = w.app.scanStats().scans;
    await sleep(600);
    assert.equal(w.orcaLog().length, before, 'orca is not run');
    assert.equal(w.app.scanStats().scans, scans, 'nothing scans for sub-agents');
    assert.deepEqual(w.brainLog(), []);
    assert.ok(!process.getActiveResourcesInfo().includes('FSEventWrap'), 'no watcher left');
  } finally {
    await w.close();
  }
});

test('memory: under 40 MB at rest and 60 MB with a client', async () => {
  const w = await world({ orca: false });
  const env = { ...w.env, CREW_CONFIG_DIR: path.join(w.dir, 'own') };
  const child = spawn(process.execPath, ['--max-semi-space-size=1', server], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const port = await new Promise((r) => child.stdout.once('data', (d) => r(Number(/port (\d+)/.exec(d)[1]))));
    // macOS counts Node's shared code pages in the resident size, which jumps by 7 MB with whatever else runs;
    // the physical footprint (what Activity Monitor calls Memory) is the process's own and is steady (~22 MB).
    const rss = () => (process.platform === 'darwin'
      ? Number(/Physical footprint:\s+([\d.]+)M/.exec(execFileSync('/usr/bin/vmmap', ['--summary', String(child.pid)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString())[1])
      : Number(execFileSync('/bin/ps', ['-o', 'rss=', '-p', String(child.pid)]).toString()) / 1024);
    await sleep(1500);
    assert.ok(rss() < 40, `${rss().toFixed(0)} MB at rest`);
    const token = fs.readFileSync(path.join(env.CREW_CONFIG_DIR, 'token'), 'utf8').trim();
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve, reject) => https.get({ host: '127.0.0.1', port, path: i % 2 ? '/v1/feed' : '/v1/state', rejectUnauthorized: false, headers: { 'X-Crew-Token': token } }, (res) => res.resume().on('end', resolve)).on('error', reject));
    }
    assert.ok(rss() < 60, `${rss().toFixed(0)} MB with a client`);
  } finally {
    child.kill();
    await w.close();
  }
});
