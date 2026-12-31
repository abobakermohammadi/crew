import { selfSigned } from '../selfcert.mjs';
// A fake Phone Deck, a fake `orca` on PATH and a fake brain, all in a temp folder.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { start } from '../server.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(25);
  }
}

const FAKE_ORCA = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const dir = process.env.FAKE_DIR;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'orca.log'), JSON.stringify(args) + '\\n');
const data = JSON.parse(fs.readFileSync(path.join(dir, 'orca.json'), 'utf8'));
if (data.broken) process.exit(1);
const out = (result) => console.log(JSON.stringify({ ok: true, result }));
if (args[1] === 'list') out({ agents: data.agents });
else if (args[1] === 'read') out({ entries: data.entries });
else if (args[0] === 'worktree') out({ worktrees: data.worktrees || [] });
else if (args[1] === 'send') {
  const replay = args.some((a) => a.startsWith('--retry-request='));
  if (data.sendUnknown && !(replay && data.replayWorks)) {
    console.log(JSON.stringify({ ok: false, error: { code: 'runtime_timeout', message: 'timed out', data: { orchestrationRequestId: 'orca-request-0001' } } }));
    process.exit(1);
  }
  out({ status: 'accepted' });
}
`;

const FAKE_BRAIN = `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), readline = require('readline');
const dir = process.env.FAKE_DIR;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  let mode = {};
  try { mode = JSON.parse(fs.readFileSync(path.join(dir, 'brain.json'), 'utf8')); } catch {}
  const file = m.path && { path: m.path, mode: fs.statSync(m.path).mode & 0o777, size: fs.statSync(m.path).size };
  fs.appendFileSync(path.join(dir, 'brain.log'), JSON.stringify({ ...m, file, pid: process.pid }) + '\\n');
  const what = mode[m.op];
  if (what === 'crash') process.exit(1);
  if (what === 'hang') return;
  if (what === 'junk') return console.log('not json at all');
  if (what === 'fail') return console.log(JSON.stringify({ id: m.id, ok: false, error: 'no' }));
  console.log(JSON.stringify({ id: m.id, ok: true, ...what }));
});
`;

// ps and lsof answer from procs.json, so this Mac's real processes never reach a test.
const FAKE_PS = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
let procs = [];
try { procs = JSON.parse(fs.readFileSync(path.join(process.env.FAKE_DIR, 'procs.json'), 'utf8')); } catch {}
const args = process.argv.slice(2);
if (args[1] === 'pid=,lstart=') for (const p of procs.filter((x) => x.lstart && args[args.length - 1].split(',').includes(String(x.pid)))) console.log(p.pid + ' ' + p.lstart);
else if (args[0] === '-axo') for (const p of procs) console.log(p.pid + ' ' + p.ppid + ' ' + p.comm);
else console.log((procs.find((p) => String(p.pid) === args[args.length - 1]) || {}).command || '');
`;
const FAKE_LSOF = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
let procs = [];
try { procs = JSON.parse(fs.readFileSync(path.join(process.env.FAKE_DIR, 'procs.json'), 'utf8')); } catch {}
const args = process.argv.slice(2);
const p = procs.find((x) => String(x.pid) === args[args.indexOf('-p') + 1]) || {};
if (args.includes('cwd')) console.log('n' + (p.cwd || ''));
else for (const f of p.files || []) console.log('n' + f);
`;

const session = (o) => ({
  tool: 'Claude Code', machine: 'Test Mac', id: 's1', file: '/Users/secretname/.claude/projects/x/s1.jsonl',
  cwd: '/Users/secretname/code/sundial', title: 'Fix the login page', doing: 'Looking at it', project: 'sundial',
  at: Date.now() - 1000, state: 'working', question: null, run: null, ...o,
});

export async function world({ brain = true, orca = true, timings, brainOpts, rate, sendTimeout, extra, own, env: moreEnv } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-test-'));
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  const deckDir = path.join(dir, 'deck');
  const voiceDir = path.join(dir, 'voice');
  for (const d of [home, bin, deckDir, voiceDir]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(deckDir, 'token'), 'deck-secret-token\n');
  const made = selfSigned();
  fs.writeFileSync(path.join(deckDir, 'key.pem'), made.key);
  fs.writeFileSync(path.join(deckDir, 'cert.pem'), made.cert);

  const deck = {
    data: {
      machine: 'Test Mac',
      machines: [{ name: 'Test Mac', connected: true }, { name: 'Windows PC', connected: true }],
      sessions: [
        session({}),
        session({ id: 's2', tool: 'Codex', title: 'Ship the billing page', project: 'shop', state: 'idle', at: Date.now() - 60_000 }),
        session({ id: 's3', tool: 'Antigravity', title: 'Old task', state: 'idle', file: '/Users/secretname/x.db' }),
        session({ id: 's4', machine: 'Windows PC', title: 'Remote one', state: 'idle' }),
      ],
      away: false,
    },
    calls: [],
    streams: new Set(),
    approvals: [],
    reply: {}, // route -> response or function
    emit(m) {
      for (const r of this.streams) r.write(`data: ${JSON.stringify(m)}\n\n`);
    },
  };
  const server = https.createServer({ key: fs.readFileSync(path.join(deckDir, 'key.pem')), cert: fs.readFileSync(path.join(deckDir, 'cert.pem')) }, async (req, res) => {
    if (req.headers['x-deck-token'] !== 'deck-secret-token') return res.writeHead(401).end('{}');
    const url = new URL(req.url, 'https://x');
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'hello', approvals: deck.approvals, away: deck.data.away })}\n\n`);
      deck.streams.add(res);
      return res.on('close', () => deck.streams.delete(res));
    }
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : null;
    if (url.pathname !== '/api/agents') deck.calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), body });
    const defaults = {
      '/api/agents': () => deck.data,
      '/api/agent/send': { ok: true, run: 'run1', sessionId: 's1' },
      '/api/agent/stop': { ok: true },
      '/api/agent/answer': { ok: true },
      '/api/agent/away': () => ({ away: (deck.data.away = body.on) }),
      '/api/agent/chat': {
        messages: [
          { id: 'u1', role: 'user', text: 'hello' },
          { id: 't1', role: 'tool', text: 'Ran: ls', tool: { summary: 'Ran: ls', status: 'ok' } },
          { id: 'a1', role: 'assistant', text: 'Done. ' + 'x'.repeat(5000) },
        ],
      },
    };
    let out = deck.reply[url.pathname] ?? defaults[url.pathname];
    if (typeof out === 'function') out = await out(body);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  const orcaData = {
    agents: [
      { orcaSessionId: 'orca-chat-1', kind: 'chat', agent: 'claude', state: 'blocked', workspace: 'main', repo: 'crew', title: 'Build the watch app', lastAssistantMessage: 'Which colour?', updatedAt: Date.now() - 5000 },
      { orcaSessionId: 'orca-term-1', kind: 'terminal', agent: 'codex', state: 'something-new', workspace: 'main', repo: 'crew', title: 'Terminal agent', lastAssistantMessage: '', updatedAt: Date.now() - 5000 },
      { orcaSessionId: 'orca-old', kind: 'chat', agent: 'codex', state: 'done', workspace: 'w', repo: 'old', title: 'Ancient', lastAssistantMessage: '', updatedAt: Date.now() - 48 * 3600_000 },
    ],
    entries: [
      { kind: 'message', role: 'system', text: 'ignore me' },
      { kind: 'message', role: 'user', text: 'go' },
      { kind: 'tool', name: 'read_file', state: 'completed' },
      { kind: 'message', role: 'assistant', text: 'The plan is ready.' },
    ],
  };
  const writeOrca = () => fs.writeFileSync(path.join(dir, 'orca.json'), JSON.stringify(orcaData));
  writeOrca();
  if (orca) fs.writeFileSync(path.join(bin, 'orca'), FAKE_ORCA, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'ps'), FAKE_PS, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'lsof'), FAKE_LSOF, { mode: 0o755 });
  const brainPath = path.join(bin, 'fake-brain');
  if (brain) fs.writeFileSync(brainPath, FAKE_BRAIN, { mode: 0o755 });
  const setBrain = (mode) => fs.writeFileSync(path.join(dir, 'brain.json'), JSON.stringify(mode));
  setBrain({});

  const env = {
    HOME: home,
    CREW_METERS: 'off',
    PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    FAKE_DIR: dir,
    CREW_CONFIG_DIR: path.join(dir, 'config'),
    CREW_PORT: '0',
    // own: the gateway reads the agents itself; otherwise the fake deck stands in for it.
    ...(own ? {} : { CREW_DECK_URL: `https://localhost:${server.address().port}`, CREW_DECK_DIR: deckDir }),
    CREW_BRAIN: brainPath,
    ...moreEnv,
  };
  let app = await start(env, {
    host: '127.0.0.1',
    tmpDir: voiceDir,
    rate,
    sendTimeout,
    handoffTimeout: 1500,
    timings: { activeMs: 100, idleMs: 200, orcaActiveMs: 250, orcaIdleMs: 500, lineageGapMs: 0, retryMs: 50, teamsMs: 150, wakeMs: 50, ...timings },
    brain: { llmTimeout: 700, transcribeTimeout: 2000, pingTimeout: 700, backoff: 20, ...brainOpts },
    teams: { procMs: 100 },
    attribute: { delays: [0, 300, 900] },
    modules: { projects: null, chief: null }, // never the real ones
    ...extra,
  });

  function call(method, route, { body, token = app.config.token, headers = {} } = {}) {
    const raw = Buffer.isBuffer(body) || typeof body === 'string' ? body : body === undefined ? null : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = https.request(
        { host: '127.0.0.1', port: app.port, method, path: route, ca: app.config.tls.cert, servername: 'localhost', agent: false,
          headers: { ...(token === null ? {} : { 'X-Crew-Token': token }), ...(raw ? { 'Content-Length': Buffer.byteLength(raw) } : {}), ...headers } },
        (res) => {
          let text = '';
          res.on('data', (d) => (text += d));
          res.on('end', () => resolve({ status: res.statusCode, text, body: JSON.parse(text) }));
        },
      );
      req.on('error', reject);
      req.end(raw ?? undefined);
    });
  }

  const log = (name) => {
    try {
      return fs.readFileSync(path.join(dir, name), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  const state = async () => (await call('GET', '/v1/state')).body;
  return {
    get app() {
      return app;
    },
    use: (next) => (app = next),
    dir, home, env, deck,
    warm: () => call('POST', '/v1/voice/warm'), orcaData, writeOrca, setBrain, voiceDir, call, state,
    orcaLog: () => log('orca.log'),
    brainLog: () => log('brain.log'),
    agent: async (title) => until(async () => (await state()).agents.find((a) => a.title === title)),
    async close() {
      await app.close();
      server.closeAllConnections();
      server.close();
      fs.rmSync(dir, { recursive: true, force: true }); // only what this run created
    },
  };
}
