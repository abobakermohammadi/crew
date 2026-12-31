import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http2 from 'node:http2';
import path from 'node:path';
import crypto from 'node:crypto';
import { start } from '../server.mjs';
import { sleep, until, world } from './helpers.mjs';

const SAID = 'I have finished wiring the payment form to the new endpoint.';
const sends = (w) => w.deck.calls.filter((c) => c.path === '/api/agent/send');
const orcaSends = (w) => w.orcaLog().filter((a) => a[1] === 'send');
const post = (w, agent, requestId, text = 'go on') => w.call('POST', '/v1/send', { body: { agent, requestId, text } });

test('done is not waiting; an open question is', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    Object.assign(w.deck.data.sessions[0], { state: 'waiting' });
    await until(async () => (await w.agent('Fix the login page')).state === 'done');
    assert.equal((await w.call('GET', '/v1/brief')).body.text, 'All quiet, 1 done.');
    w.deck.reply['/api/agent/chat'] = { messages: [], pending: { kind: 'tool', name: 'AskUserQuestion' } };
    Object.assign(w.deck.data.sessions[0], { state: 'idle', at: Date.now() - 120_000 });
    await until(async () => (await w.agent('Fix the login page')).state === 'waiting');
    assert.equal((await w.call('GET', '/v1/brief')).body.text, '1 needs you.');
  } finally {
    await w.close();
  }
});

test('a certain Orca chat match is sent through Orca only; a guess is not', async () => {
  const w = await world({ brain: false });
  try {
    w.deck.data.sessions[0].state = 'idle';
    const [, shop] = w.deck.data.sessions;
    shop.doing = SAID;
    const twin = { orcaSessionId: 'orca-shop', kind: 'chat', agent: 'codex', state: 'done', repo: 'shop', title: 'Ship the billing page', lastAssistantMessage: SAID, updatedAt: Date.now() };
    const guess = { orcaSessionId: 'orca-guess', kind: 'chat', agent: 'claude', state: 'done', repo: 'sundial', title: 'Fix the login page everywhere', lastAssistantMessage: '', updatedAt: w.deck.data.sessions[0].at };
    w.deck.data.sessions[0].title = guess.title;
    w.orcaData.agents.push(twin, guess);
    w.writeOrca();
    await w.agent('Build the watch app');
    const agent = await until(async () => {
      const list = (await w.state()).agents;
      return list.filter((a) => a.title === twin.title).length === 1 && list.filter((a) => a.title === guess.title).length === 1 && list.find((a) => a.title === twin.title);
    });
    assert.equal((await post(w, agent.id, 'req-linked-1')).status, 200);
    assert.equal(orcaSends(w)[0][2], 'orca-shop');
    assert.equal(sends(w).length, 0);

    // Orca stops answering: the error comes back, and nothing goes the other way.
    w.orcaData.broken = true;
    w.writeOrca();
    await sleep(500);
    assert.equal((await post(w, agent.id, 'req-linked-2')).status, 504);
    assert.equal(sends(w).length, 0);

    w.orcaData.broken = false;
    w.writeOrca();
    const other = await w.agent(guess.title);
    assert.equal((await post(w, other.id, 'req-guess-01')).status, 200);
    assert.equal(sends(w).length, 1);
  } finally {
    await w.close();
  }
});

test('unknown outcomes say so and are never sent again', async () => {
  const w = await world({ brain: false, sendTimeout: 6000 });
  try {
    w.deck.data.sessions[0].state = 'idle';
    const deck = await w.agent('Fix the login page');
    w.deck.reply['/api/agent/send'] = async () => (await sleep(6500), { ok: true });
    for (let i = 0; i < 2; i++) {
      const r = await post(w, deck.id, 'req-unknown-1');
      assert.deepEqual([r.status, r.body.error], [504, 'Not sure it arrived. Check the chat.']);
    }
    assert.equal(sends(w).length, 1);

    const orca = await w.agent('Build the watch app');
    w.orcaData.sendUnknown = true;
    w.writeOrca();
    for (let i = 0; i < 2; i++) assert.equal((await post(w, orca.id, 'req-unknown-2')).status, 504);
    assert.equal(orcaSends(w).length, 2); // the send and one replay
    assert.ok(orcaSends(w)[1].includes('--retry-request=orca-request-0001'));
    w.orcaData.replayWorks = true; // the replay finds it was accepted
    w.writeOrca();
    assert.equal((await post(w, orca.id, 'req-unknown-3')).status, 200);
  } finally {
    await w.close();
  }
});

test('the brain runs only when someone is about to talk, and quits when idle', async () => {
  const w = await world({ orca: false, extra: { brain: { idleMs: 600, llmTimeout: 700, pingTimeout: 700, backoff: 20 } } });
  try {
    await w.agent('Fix the login page');
    await w.call('GET', '/v1/brief');
    assert.deepEqual(w.brainLog(), [], 'neither start nor a brief spawns it');
    await w.warm();
    const first = await until(() => w.brainLog().find((m) => m.op === 'ping'));
    await sleep(1200);
    assert.throws(() => process.kill(first.pid, 0), 'it quit');
    await w.warm();
    await until(() => w.brainLog().some((m) => m.pid !== first.pid));
  } finally {
    await w.close();
  }
});

test('live activity: updates the card without the command', async () => {
  const w = await world({ brain: false, orca: false });
  const got = [];
  const apns = http2.createServer();
  apns.on('stream', (stream, headers) => {
    let raw = '';
    stream.on('data', (d) => (raw += d));
    stream.on('end', () => {
      got.push({ headers, body: JSON.parse(raw) });
      stream.respond({ ':status': 200 });
      stream.end();
    });
  });
  try {
    await new Promise((r) => apns.listen(0, '127.0.0.1', r));
    const dir = w.env.CREW_CONFIG_DIR;
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    fs.writeFileSync(path.join(dir, 'apns.p8'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'apns.json'), JSON.stringify({ keyFile: 'apns.p8', keyId: 'K', teamId: 'T', bundleId: 'com.x.crew', host: `http://127.0.0.1:${apns.address().port}` }));
    await w.agent('Fix the login page');
    await w.call('POST', '/v1/device', { body: { pushToken: 'ef'.repeat(32), kind: 'activity', environment: 'development' } });
    await until(() => got.length === 1);
    assert.equal(got[0].headers['apns-push-type'], 'liveactivity');
    assert.equal(got[0].headers['apns-topic'], 'com.x.crew.push-type.liveactivity');
    assert.equal(got[0].body.aps.event, 'update');
    assert.deepEqual(Object.keys(got[0].body.aps['content-state']).sort(), ['at', 'waiting', 'working']);

    w.deck.emit({ type: 'approval', approval: { id: 'la1', at: Date.now(), toolName: 'Bash', sessionId: 's2', project: 'shop', title: 'Run a command', detail: 'rm -rf SECRETCMD', note: 'SECRETNOTE' } });
    await until(() => got.length === 2);
    const state = got[1].body.aps['content-state'];
    assert.equal(state.waiting, 1);
    assert.deepEqual(state.pending, { id: 'la1', kind: 'codex', tool: 'Codex', project: 'shop', title: 'Run a command', detail: '', canAllow: false });
    assert.ok(!JSON.stringify(got).includes('SECRET'));
  } finally {
    apns.close();
    await w.close();
  }
});

test('a slow first poll is waited for, not reported as down', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    await w.app.close();
    w.deck.reply['/api/agents'] = async () => (await sleep(500), w.deck.data);
    const app = await start(w.env, { host: '127.0.0.1', modules: { projects: null, chief: null } });
    w.use(app);
    // The first answer comes at once, still looking; it is not reported as down while it looks.
    const early = await w.state();
    assert.equal(early.looking, true);
    assert.ok(!early.machines.some((m) => /not answering/.test(m.note || '')));
    let state = early;
    for (let i = 0; i < 100 && state.agents.length < 4; i++) {
      await sleep(20);
      state = await w.state();
    }
    assert.equal(state.machines[0].connected, true);
    assert.equal(state.agents.length, 4);
  } finally {
    await w.close();
  }
});
