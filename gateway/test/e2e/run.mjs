#!/usr/bin/env node
// Walks every route the apps use against a real gateway process with a temp config.
//
//   node gateway/test/e2e/run.mjs                 everything faked; nothing of yours is read or touched
//   node gateway/test/e2e/run.mjs --real          the real parts, reading only: a temp config, no sends,
//                                                 answers, stops or switches. Add --warm to load the speech model.
//   node gateway/test/e2e/run.mjs --live-claude   YOU run this one: one throwaway Claude session in a temp
//                                                 folder, through your Phone Deck. It costs a few tokens.
//
// The live mode only ever messages, answers and stops the session it created.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const live = process.argv.includes('--live-claude');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

async function step(name, fn) {
  const started = Date.now();
  try {
    const note = await fn();
    results.push(true);
    console.log(`ok   ${name}${note ? ` (${note})` : ''} ${Date.now() - started} ms`);
  } catch (e) {
    results.push(false);
    console.log(`FAIL ${name}: ${e.message.split('\n')[0]}`);
  }
}

function client(port, token) {
  return (method, route, { body, type = 'application/json', header = 'X-Crew-Token', key = token } = {}) =>
    new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      const req = https.request({
        host: '127.0.0.1', port, method, path: route, rejectUnauthorized: false, agent: false, // temp self-signed cert
        headers: { [header]: key, ...(data ? { 'Content-Type': type, 'Content-Length': data.length } : {}) },
      }, (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let json;
          try {
            json = JSON.parse(raw.toString());
          } catch {}
          resolve({ status: res.statusCode, body: json, raw, type: res.headers['content-type'] });
        });
      });
      req.setTimeout(60_000, () => req.destroy(new Error('no answer')));
      req.on('error', reject);
      req.end(data ?? undefined);
    });
}
const ok = (r, what = '') => (assert.equal(r.status, 200, `${what} HTTP ${r.status} ${r.body?.error || ''}`), r.body);
async function until(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(500);
  }
}

// ---------------------------------------------------------------- faked

async function faked() {
  const { world } = await import('../helpers.mjs');
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP8z8DwnwEImBigAAQYABckAgEpkoGRAAAAAElFTkSuQmCC', 'base64');
  const rows = [];
  // Stand-ins: the real projects engine and Chief have their own tests; here only the wiring is walked.
  const chief = {
    createChief: () => ({
      agent: () => ({ id: 'chief', kind: 'other', tool: 'Chief', title: 'Chief', doing: '', project: 'Chief', machine: 'Mac', state: 'idle', at: 1, canSend: true, canStop: false, pinned: true }),
      send: async (m) => (rows.push({ id: `m${rows.length}`, role: 'you', text: m.text }), { ok: true }),
      chat: async () => ({ agent: 'chief', rev: String(rows.length), messages: rows }),
      media: async () => ({ ok: true }), idle: async () => {}, stop: () => ({ ok: true }), journal: () => [],
      actions: { run: async () => ({ ok: true }) }, config: () => {}, listHarnesses: async () => [], onState: async () => {}, tick: async () => {}, close() {},
    }),
  };
  const projects = {
    createProjects: () => ({
      routes: ({ json }) => ({
        'GET /v1/harnesses': async () => ({ harnesses: [{ id: 'claude', name: 'Claude Code', ready: true, models: [] }] }),
        'GET /v1/projects': async () => ({ machines: [], projects: [{ id: 'p1', name: 'demo', places: [], at: 1 }] }),
        'GET /v1/projects/options': async () => ({ places: [{ place: 'mac', ok: true, agents: ['claude'] }] }),
        'POST /v1/projects/start': async (req) => (await json(req), { job: 'j1' }),
        'POST /v1/projects/move': async (req) => (await json(req), { job: 'j2' }),
        'GET /v1/jobs': async () => ({ id: 'j1', state: 'done', lines: [{ text: 'done', status: 'ok' }] }),
        'POST /v1/session/config': async () => ({ ok: true }),
      }),
      start: async () => ({ job: 'j1' }),
      setSessionConfig: async () => ({ ok: true }),
    }),
  };
  const w = await world({ orca: true, extra: { modules: { chief, projects }, feed: { refreshMs: 0 } } });
  try {
    fs.writeFileSync(path.join(w.dir, 'shot.png'), PNG);
    w.setBrain({ transcribe: { text: 'run the tests' }, route: { kind: 'unknown', text: 'run the tests' } });
    const app = client(w.app.port, w.app.config.token);
    const agentKey = { header: 'X-Crew-Agent-Token', key: w.app.config.agentToken };
    w.deck.data.sessions[0].state = 'idle'; // sent at once, not queued
    await until(async () => (await w.agent('Fix the login page')).state !== 'working', 5000, 'an idle chat');
    const lead = await w.agent('Fix the login page');
    const rid = () => crypto.randomUUID();

    await step('GET /v1/state', async () => `${ok(await app('GET', '/v1/state')).agents.length} agents`);
    await step('GET /v1/state long poll', async () => ok(await app('GET', `/v1/state?since=x&wait=1`)) && undefined);
    await step('GET /v1/chat', async () => `${ok(await app('GET', `/v1/chat?agent=${lead.id}&limit=30`)).messages.length} rows`);
    await step('POST /v1/send', async () => void ok(await app('POST', '/v1/send', { body: { agent: lead.id, text: 'hello', requestId: rid() } })));
    await step('approval: allow and deny', async () => {
      for (const [id, behavior] of [['a1', 'allow'], ['a2', 'deny']]) {
        w.deck.emit({ type: 'approval', approval: { id, at: Date.now(), toolName: 'Bash', sessionId: 's1', project: 'sundial', title: 'Run a command', detail: 'ls' } });
        await until(async () => (await w.state()).approvals.some((a) => a.id === id), 5000, 'the approval');
        ok(await app('POST', '/v1/answer', { body: { approval: id, behavior } }));
      }
    });
    await step('POST /v1/away', async () => {
      assert.equal(ok(await app('POST', '/v1/away', { body: { on: true } })).away, true);
      ok(await app('POST', '/v1/away', { body: { on: false } }));
    });
    await step('POST /v1/stop (only our own runs)', async () => {
      w.deck.data.sessions[0].run = 'run1';
      const a = await until(async () => (await w.state()).agents.find((x) => x.canStop), 8000, 'canStop');
      ok(await app('POST', '/v1/stop', { body: { agent: a.id } }));
      w.deck.data.sessions[0].run = null;
    });
    await step('POST /v1/handoff', async () => void assert.ok(ok(await app('POST', '/v1/handoff', { body: { from: lead.id, to: lead.id } })).text));
    await step('POST /v1/voice/warm', async () => void ok(await app('POST', '/v1/voice/warm', { body: {} })));
    await step('POST /v1/voice', async () => ok(await app('POST', `/v1/voice?agent=${lead.id}`, { body: Buffer.from('audio'), type: 'audio/mp4' })).kind);
    await step('GET /v1/brief', async () => ok(await app('GET', '/v1/brief')).text);
    await step('GET /v1/limits', async () => `${ok(await app('GET', '/v1/limits')).tools.map((t) => t.state).join(', ')}`);
    await step('POST /v1/device', async () => void ok(await app('POST', '/v1/device', { body: { pushToken: 'ab'.repeat(32), kind: 'phone', environment: 'sandbox' } })));
    await step('hands: ask, see, answer', async () => {
      const hand = ok(await app('POST', '/agent/hands', { body: { reason: 'Sign in', cwd: w.dir }, ...agentKey }));
      await until(async () => (await w.state()).hands.length, 5000, 'the hand');
      ok(await app('POST', '/v1/hands', { body: { id: hand.id, result: 'done' } }));
      assert.equal(ok(await app('GET', `/agent/hands?id=${hand.id}&wait=1`, agentKey)).result, 'done');
    });
    await step('feed: list, picture, save', async () => {
      ok(await app('POST', '/agent/share', { body: { title: 'A shot', image_path: path.join(w.dir, 'shot.png'), cwd: w.dir }, ...agentKey }));
      const [item] = ok(await app('GET', '/v1/feed?limit=10')).items;
      for (const size of ['thumb', 'full']) {
        const image = await app('GET', `/v1/feed/image?id=${item.id}&size=${size}`);
        assert.equal(image.status, 200);
        assert.match(image.type, /^image\//);
      }
      ok(await app('POST', '/v1/feed/save', { body: { id: item.id, on: true } }));
      assert.equal(ok(await app('GET', '/v1/feed?saved=1')).items.length, 1);
    });
    await step('GET /v1/harnesses', async () => `${ok(await app('GET', '/v1/harnesses')).harnesses.length}`);
    await step('projects: list, options, start, move, job', async () => {
      assert.equal(ok(await app('GET', '/v1/projects')).projects.length, 1);
      assert.ok(ok(await app('GET', '/v1/projects/options?id=p1')).places.length);
      assert.ok(ok(await app('POST', '/v1/projects/start', { body: { id: 'p1', place: 'mac', harness: 'claude', task: 't', requestId: rid() } })).job);
      assert.ok(ok(await app('POST', '/v1/projects/move', { body: { agent: lead.id, place: 'mac', requestId: rid() } })).job);
      assert.equal(ok(await app('GET', '/v1/jobs?id=j1&since=0&wait=1')).state, 'done');
    });
    await step('POST /v1/session/config', async () => void ok(await app('POST', '/v1/session/config', { body: { agent: lead.id, model: 'x', scope: 'chat' } })));
    await step('chief: send, chat, media, action, journal', async () => {
      ok(await app('POST', '/v1/send', { body: { agent: 'chief', text: 'hi chief', requestId: rid() } }));
      assert.equal(ok(await app('GET', '/v1/chat?agent=chief')).messages[0].text, 'hi chief');
      ok(await app('POST', `/v1/chief/media?requestId=${rid()}`, { body: Buffer.from('video bytes'), type: 'video/mp4' }));
      ok(await app('POST', '/v1/chief/action', { body: { id: 'b1' } }));
      ok(await app('GET', '/v1/chief/journal'));
    });
    await step('GET /v1/screen/status, screen off by default', async () => {
      const r = await app('GET', '/v1/screen/status');
      assert.ok(r.status === 403 || r.body?.view === false, `HTTP ${r.status}`); // own-machine callers are refused
      assert.ok((await app('POST', '/v1/screen/ticket', { body: {} })).status === 403);
    });
    await step('no token, wrong token, agent token: all refused', async () => {
      for (const key of ['', 'wrong', w.app.config.agentToken]) assert.ok([401, 429].includes((await app('GET', '/v1/state', { key })).status));
    });
  } finally {
    await w.close();
  }
}

// ---------------------------------------------------------------- one throwaway Claude session

/** The port the gateway says it listens on. */
const listening = (gateway) => new Promise((resolve, reject) => {
  gateway.stdout.once('data', (d) => resolve(Number(/port (\d+)/.exec(d)?.[1])));
  gateway.once('exit', () => reject(new Error('the gateway did not start')));
});

const run = (cmd, argv, options) =>
  new Promise((resolve, reject) => execFile(cmd, argv, { timeout: 180_000, maxBuffer: 8 << 20, ...options }, (e, out) => (e ? reject(new Error(`${path.basename(cmd)} failed`)) : resolve(out))));

async function liveClaude() {
  const dir = fs.mkdtempSync(path.join(os.homedir(), '.crew-e2e-')); // Phone Deck ignores sessions under /tmp
  const config = path.join(dir, 'config');
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  let gateway;
  try {
    console.log(`Throwaway folder: ${work}\nStarting one Claude session there...`);
    const first = JSON.parse(await run('claude', ['-p', 'Reply with the single word: ready', '--output-format', 'json'], { cwd: work }));
    const session = first.session_id;
    assert.ok(session, 'claude gave no session id');
    gateway = spawn(process.execPath, [path.join(here, '..', '..', 'server.mjs')], { env: { ...process.env, CREW_CONFIG_DIR: config, CREW_PORT: '0', CREW_CHIEF: 'off' }, stdio: ['ignore', 'pipe', 'inherit'] });
    const port = await listening(gateway);
    const app = client(port, fs.readFileSync(path.join(config, 'token'), 'utf8').trim());

    // The one agent this script may touch, found by the id its own session would get.
    let id;
    const state = async () => ok(await app('GET', '/v1/state'));
    const mine = async () => (await state()).agents.find((a) => a.id === id);
    await step('the throwaway session appears', async () => {
      await until(async () => {
        const s = await state();
        id = crypto.createHash('sha256').update(JSON.stringify(['Claude Code', s.machines[0]?.name, session])).digest('base64url').slice(0, 22);
        return s.agents.some((a) => a.id === id);
      }, 60_000, 'it in Phone Deck (is Phone Deck running?)');
    });
    if (!results.at(-1)) return;
    const chat = async () => ok(await app('GET', `/v1/chat?agent=${id}&limit=50`));
    const send = async (text) => ok(await app('POST', '/v1/send', { body: { agent: id, text, requestId: crypto.randomUUID() } }));
    const idle = () => until(async () => (await mine())?.canSend, 180_000, 'it to finish');

    await step('chat shows the first turn', async () => `${(await chat()).messages.length} rows`);
    await step('send, and the answer streams into the chat', async () => {
      await idle();
      await send('Reply with the single word: pong');
      await until(async () => (await chat()).messages.some((m) => m.role === 'agent' && /pong/i.test(m.text)), 180_000, 'pong');
    });
    for (const behavior of ['allow', 'deny']) {
      await step(`approval: ${behavior} (needs the Phone Deck hook)`, async () => {
        await idle();
        await send(`Use the Bash tool to run exactly this: touch crew-e2e-${behavior}.txt`);
        const approval = await until(async () => (await state()).approvals.find((a) => a.agentId === id), 120_000, 'an approval (the command may already be allowed by your settings)');
        assert.match(approval.detail, new RegExp(`crew-e2e-${behavior}`), 'not the command we asked for, so it is left alone');
        ok(await app('POST', '/v1/answer', { body: { approval: approval.id, behavior } }));
        await idle();
        await sleep(2000);
        assert.equal(fs.existsSync(path.join(work, `crew-e2e-${behavior}.txt`)), behavior === 'allow');
      });
    }
    await step('stop a running turn', async () => {
      await idle();
      await send('Count slowly from 1 to 500, one number per line.');
      await until(async () => (await mine())?.canStop, 30_000, 'canStop');
      ok(await app('POST', '/v1/stop', { body: { agent: id } }));
      await idle();
    });
    await step('handoff makes a draft and sends nothing', async () => void assert.ok(ok(await app('POST', '/v1/handoff', { body: { from: id, to: id } })).text));
  } finally {
    gateway?.kill();
    fs.rmSync(dir, { recursive: true, force: true }); // only the folder made above
    console.log('Removed the throwaway folder. Claude keeps the session transcript under ~/.claude/projects.');
  }
}

// ---------------------------------------------------------------- the real parts, read only

async function realReadOnly() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-real-'));
  const gateway = spawn(process.execPath, ['--max-semi-space-size=1', path.join(here, '..', '..', 'server.mjs')], { env: { ...process.env, CREW_CONFIG_DIR: dir, CREW_PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const port = await listening(gateway);
    const app = client(port, fs.readFileSync(path.join(dir, 'token'), 'utf8').trim());
    const rss = () => new Promise((r) => execFile('/bin/ps', ['-o', 'rss=', '-p', String(gateway.pid)], (_, out) => r(Math.round(Number(out) / 1024))));
    await sleep(2000);
    console.log(`at rest: ${await rss()} MB`);
    let agents = [];
    await step('GET /v1/state', async () => {
      agents = ok(await app('GET', '/v1/state')).agents;
      return `${agents.length} agents, ${agents.filter((a) => a.parentId).length} workers, Chief ${agents[0]?.id === 'chief' ? 'pinned' : 'absent'}`;
    });
    for (const tool of ['Claude Code', 'Codex', 'Orca', 'Chief']) {
      const a = agents.find((x) => x.tool === tool);
      if (a) await step(`GET /v1/chat (${tool})`, async () => `${ok(await app('GET', `/v1/chat?agent=${a.id}`)).messages.length} rows`);
    }
    await step('GET /v1/brief', async () => `${ok(await app('GET', '/v1/brief')).text.split(' ').length} words`);
    await step('GET /v1/health (nothing is closed)', async () => {
      const [mac, ...others] = ok(await app('GET', '/v1/health')).machines;
      return `keys ${Object.keys(mac).join(' ')}; heat ${mac.heat ?? 'none'}, cpu ${mac.cpu}, ${mac.apps.length} apps (${mac.apps.filter((a) => a.agent).length} agents), ${mac.stuck.length} stuck, ${others.length} other machines`;
    });
    await step('open chats and context', async () => `${agents.filter((a) => a.openOnMac).length} open on this Mac, ${agents.filter((a) => a.context).length} with context (${agents.filter((a) => a.context?.max).length} with max)`);
    await step('GET /v1/feed', async () => `${ok(await app('GET', '/v1/feed')).items.length} items`);
    await step('GET /v1/limits', async () => {
      const first = ok(await app('GET', '/v1/limits'));
      const read = await until(async () => {
        const l = ok(await app('GET', '/v1/limits'));
        return l.at > first.at && l;
      }, 60_000, 'the first real reading');
      return read.tools.map((t) => `${t.id} ${t.state} ${t.windows.map((w) => `${w.name}=${w.used}%`).join(' ')}${t.why ? ` [${t.why}]` : ''}`).join(' | ');
    });
    await step('GET /v1/harnesses', async () => ok(await app('GET', '/v1/harnesses')).harnesses.map((h) => `${h.id}${h.ready ? '' : ' not ready'}`).join(', '));
    let project;
    await step('GET /v1/projects', async () => {
      const r = ok(await app('GET', '/v1/projects'));
      project = r.projects[0]?.id;
      return `${r.projects.length} projects`;
    });
    if (project) await step('GET /v1/projects/options', async () => ok(await app('GET', `/v1/projects/options?id=${project}`)).places.map((p) => `${p.place} ${p.ok ? 'ok' : 'no'}`).join(', '));
    await step('harness detail', async () => ok(await app('GET', '/v1/harnesses')).harnesses.map((h) => `${h.id}:${h.models.length} models,${(h.modes || []).map((m) => m.id).join('/')}`).join(' | '));
    const local = agents.find((x) => x.tool === 'Claude Code' && !x.parentId);
    if (local) {
      await step('changes, tasks, artifacts (read only)', async () => {
        const c = ok(await app('GET', `/v1/changes?agent=${local.id}`));
        const t = ok(await app('GET', `/v1/tasks?agent=${local.id}`));
        const a = ok(await app('GET', `/v1/artifacts?agent=${local.id}`));
        return `${c.files.length} changed${c.why ? ` (${c.why})` : ''}, ${t.tasks.length} tasks, ${a.artifacts.length} artifacts`;
      });
    }
    await step('GET /v1/chief/journal', async () => `${ok(await app('GET', '/v1/chief/journal')).lines.length} lines`);
    await step('GET /v1/screen/status (refused from this Mac)', async () => void assert.equal((await app('GET', '/v1/screen/status')).status, 403));
    if (process.argv.includes('--warm')) {
      await step('POST /v1/voice/warm until warm', async () => void (await until(async () => ok(await app('POST', '/v1/voice/warm', { body: {} })).warm, 120_000, 'the speech model')));
    }
    console.log(`after: ${await rss()} MB`);
  } finally {
    gateway.kill();
    fs.rmSync(dir, { recursive: true, force: true }); // only the folder made above
  }
}

await (live ? liveClaude() : process.argv.includes('--real') ? realReadOnly() : faked());
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
