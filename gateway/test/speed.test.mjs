// Speed on a slow PC: a fake home with 400 transcripts (3.2 GB apparent, sparse, real ends), slow helper
// commands (5 s each) on PATH, and the real server with its own agent list. Every number is measured first
// and checked last; the numbers go to SPEED_OUT when it is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { start } from '../server.mjs';

const FILES = 400;
const SIZE = 8 * 1024 * 1024; // 400 x 8 MB = 3.2 GB apparent; sparse, so no disk is used
const SLOW_MS = 5000;
const TAIL_LINES = 6;

const line = (o) => `${JSON.stringify(o)}\n`;

// The head and the end of a transcript are real; the middle is a hole in the sparse file.
function writeTranscript(file, i, now) {
  const cwd = `/Users/someone/code/project-${i % 40}`;
  const head = line({ type: 'user', cwd, timestamp: new Date(now - i * 3600_000).toISOString(), message: { role: 'user', content: `Task number ${i}` } });
  const tail = [];
  for (let k = 0; k < TAIL_LINES; k++) {
    const assistant = k % 2 === 1;
    tail.push(line({ type: assistant ? 'assistant' : 'user', cwd, message: { role: assistant ? 'assistant' : 'user', content: assistant ? [{ type: 'text', text: `Step ${k} of ${i}` }] : `More ${k}`, stop_reason: 'end_turn' } }));
  }
  const fd = fs.openSync(file, 'w');
  try {
    fs.ftruncateSync(fd, SIZE);
    fs.writeSync(fd, head, 0);
    const end = Buffer.from(tail.join(''));
    fs.writeSync(fd, end, 0, end.length, SIZE - end.length);
  } finally {
    fs.closeSync(fd);
  }
  const when = (now - i * 3600_000) / 1000;
  fs.utimesSync(file, when, when);
}

// A command that answers only after SLOW_MS, the way a PowerShell or CLI call does on a busy PC.
const slowBin = (out) => `#!/usr/bin/env node\nsetTimeout(() => { process.stdout.write(${JSON.stringify(out)}); }, ${SLOW_MS});\n`;
const MCP_LIST = [
  'Checking MCP server health…',
  'plugin:marketing:amplitude: https://mcp.amplitude.com/mcp (HTTP) - ✓ Connected',
  'plugin:marketing:amplitude: https://mcp.amplitude.com/mcp (HTTP) - ✓ Connected',
  'plugin:marketing:amplitude-eu: https://mcp.eu.amplitude.com/mcp (HTTP) - ✓ Connected',
  '',
].join('\n');

export function makeSlowWorld() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-speed-'));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  const projects = path.join(home, '.claude', 'projects');
  for (const d of [bin, path.join(root, 'voice'), projects]) fs.mkdirSync(d, { recursive: true });
  const now = Date.now();
  for (let i = 0; i < FILES; i++) {
    const dir = path.join(projects, `-Users-someone-code-project-${i % 40}`);
    fs.mkdirSync(dir, { recursive: true });
    writeTranscript(path.join(dir, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}.jsonl`), i, now);
  }
  // Antigravity's list comes from sqlite3, which is slow here (every scan asks it when the file is there).
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini', 'antigravity', 'conversation_summaries.db'), '');
  fs.writeFileSync(path.join(bin, 'claude'), slowBin(MCP_LIST), { mode: 0o755 });
  for (const name of ['ps', 'git', 'codex', 'sqlite3', 'orca', 'lsof']) fs.writeFileSync(path.join(bin, name), slowBin(''), { mode: 0o755 });
  const env = {
    HOME: home,
    PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    CREW_CONFIG_DIR: path.join(root, 'config'),
    CREW_PORT: '0',
    CREW_METERS: 'off',
    CREW_UPDATE_AUTO: 'off',
  };
  return { root, home, env };
}

export function request(app, method, route) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const req = https.request({ host: '127.0.0.1', port: app.port, method, path: route, ca: app.config.tls.cert, servername: 'localhost', agent: false,
      headers: { 'X-Crew-Token': app.config.token } }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null, ms: performance.now() - t0 }));
    });
    req.on('error', reject);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The plugin list: waits up to 20 s for the background look, so the names can be checked.
async function pluginNames(app) {
  const end = Date.now() + 20_000;
  for (;;) {
    const r = await request(app, 'GET', '/v1/plugins/found');
    const list = r.body?.found || [];
    if (list.length || Date.now() > end) return list.map((c) => c.name);
    await sleep(200);
  }
}

test('slow PC: state answers at once, the first picture comes in 3 s, plugin names are short and once', async () => {
  const w = makeSlowWorld();
  const numbers = {};
  const checks = [];
  const loop = monitorEventLoopDelay({ resolution: 5 });
  loop.enable();
  const t0 = performance.now();
  const app = await start(w.env, { host: '127.0.0.1', tmpDir: path.join(w.root, 'voice') });
  numbers.serverReadyMs = Math.round(performance.now() - t0);
  try {
    const first = await request(app, 'GET', '/v1/state');
    numbers.stateFirstMs = Math.round(first.ms);
    checks.push([first.ms <= 2000, `GET /v1/state took ${Math.round(first.ms)} ms (limit 2000)`]);

    // Four at once: none waits for another's slow work.
    const burst = await Promise.all([1, 2, 3, 4].map(() => request(app, 'GET', '/v1/state')));
    numbers.stateBurstMaxMs = Math.round(Math.max(...burst.map((b) => b.ms)));
    checks.push([numbers.stateBurstMaxMs <= 2000, `burst max ${numbers.stateBurstMaxMs} ms (limit 2000)`]);

    // The first picture: agents on screen, counted from the server being ready.
    let shown = false;
    const until = Date.now() + 20_000;
    while (Date.now() < until && !shown) {
      const s = await request(app, 'GET', '/v1/state');
      if (s.body.agents.length) {
        shown = true;
        numbers.firstPictureMs = Math.round(performance.now() - t0 - numbers.serverReadyMs);
        numbers.agentsShown = s.body.agents.length;
        numbers.newestFirst = s.body.agents[0]?.title;
      } else await sleep(100);
    }
    checks.push([shown && numbers.firstPictureMs <= 3000, `first picture ${numbers.firstPictureMs} ms after ready (limit 3000)`]);

    const found = await request(app, 'GET', '/v1/plugins/found');
    numbers.pluginsFoundMs = Math.round(found.ms);
    checks.push([found.ms <= 2000, `plugins/found took ${Math.round(found.ms)} ms (limit 2000)`]);
    // Newest chats first: the 25 newest files are read; the fixture's files are one hour apart, newest first.
    const snap = (await request(app, 'GET', '/v1/state')).body;
    const claudeAt = snap.agents.filter((a) => a.tool === 'Claude Code').map((a) => a.at);
    numbers.claudeChatsShown = claudeAt.length;
    checks.push([claudeAt.length > 0 && Math.min(...claudeAt) >= Date.now() - 26 * 3600_000, 'only the newest chats are shown first']);

    // The harness list (each tool asked: slow here) answers at once.
    const harness = await request(app, 'GET', '/v1/harnesses');
    numbers.harnessesMs = Math.round(harness.ms);
    checks.push([harness.status === 200 && harness.ms <= 2000, `harnesses took ${Math.round(harness.ms)} ms (limit 2000)`]);

    numbers.pluginNames = await pluginNames(app);
    const amplitude = numbers.pluginNames.filter((n) => n === 'Amplitude').length;
    checks.push([amplitude === 1, `Amplitude once, got ${JSON.stringify(numbers.pluginNames)}`]);
    checks.push([!numbers.pluginNames.some((n) => /^plugin:/.test(n)), 'no raw plugin:x:y names']);
  } finally {
    numbers.eventLoopMaxMs = Math.round(loop.max / 1e6);
    loop.disable();
    await app.close();
    console.log(JSON.stringify(numbers));
    if (process.env.SPEED_OUT) fs.writeFileSync(process.env.SPEED_OUT, JSON.stringify(numbers, null, 2));
    // The fake home and its sparse files; a last background save may still be landing, so retry briefly.
    fs.rmSync(w.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  checks.push([numbers.eventLoopMaxMs <= 50, `event loop blocked ${numbers.eventLoopMaxMs} ms (limit 50)`]);
  assert.deepEqual(checks.filter(([ok]) => !ok).map(([, msg]) => msg), [], 'speed limits missed');
});
