import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config.mjs';
import { pairingLink } from '../pair.mjs';
import { tidier } from '../text.mjs';
import { sleep, until, world } from './helpers.mjs';

describe('gateway', () => {
  let w;
  before(async () => (w = await world()));
  after(() => w.close());

  test('auth: header only', async () => {
    assert.equal((await w.call('GET', '/v1/state', { token: null })).status, 401);
    assert.equal((await w.call('GET', '/v1/state', { token: 'nope' })).status, 401);
    assert.equal((await w.call('GET', `/v1/state?t=${w.app.config.token}&token=${w.app.config.token}`, { token: null })).status, 401);
    assert.equal((await w.call('GET', '/v1/state')).status, 200);
    assert.equal((await w.call('GET', '/api/agents')).status, 404);
    assert.equal((await w.call('POST', '/v1/send', { body: 'not json' })).status, 400);
  });

  test('config is private and stable', () => {
    const dir = w.env.CREW_CONFIG_DIR;
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    for (const f of ['token', 'key.pem', 'cert.pem']) assert.equal(fs.statSync(path.join(dir, f)).mode & 0o777, 0o600, f);
    const again = loadConfig(w.env);
    assert.equal(again.token, w.app.config.token);
    assert.equal(again.fp, w.app.config.fp);
    assert.match(again.fp, /^[0-9a-f]{64}$/);
    assert.equal(Buffer.from(again.token, 'base64url').length, 32);
    const link = pairingLink({ token: 't', fp: again.fp, port: 3300, name: 'Mac', addresses: { lan: ['192.168.1.2'], tailscale: ['100.70.0.1'] } });
    const d = JSON.parse(Buffer.from(link.split('d=')[1], 'base64url'));
    assert.deepEqual(d.urls, ['https://192.168.1.2:3300', 'https://100.70.0.1:3300']);
    assert.equal(d.v, 1);
  });

  test('state: shapes, orca merge, canSend, order, no paths or ids', async () => {
    await w.agent('Build the watch app');
    const { status, body, text } = await w.call('GET', '/v1/state');
    assert.equal(status, 200);
    const by = Object.fromEntries(body.agents.map((a) => [a.title, a]));
    assert.equal(by['Fix the login page'].canSend, true);
    assert.equal(by['Ship the billing page'].canSend, true);
    assert.equal(by['Old task'].canSend, false);
    assert.equal(by['Remote one'].canSend, false);
    assert.equal(by['Build the watch app'].canSend, true);
    assert.equal(by['Build the watch app'].state, 'waiting');
    assert.equal(by['Terminal agent'].canSend, false);
    assert.equal(by['Terminal agent'].state, 'idle');
    assert.ok(!by.Ancient);
    assert.equal(body.agents[0].title, 'Build the watch app');
    for (const a of body.agents) assert.match(a.id, /^[\w-]{22}$/);
    for (const secret of ['secretname', '.jsonl', 'cwd', 'orca-chat-1', '"s1"', 'deck-secret-token', w.app.config.token]) assert.ok(!text.includes(secret), secret);
  });

  test('long poll waits, then wakes on change', async () => {
    const first = await w.state();
    const started = Date.now();
    const same = await w.call('GET', `/v1/state?since=${first.rev}&wait=1`);
    assert.ok(Date.now() - started >= 900);
    assert.equal(same.body.rev, first.rev);
    const waiting = w.call('GET', `/v1/state?since=${first.rev}&wait=20`);
    await sleep(100);
    w.deck.data.sessions[0].doing = 'Now writing tests';
    const t = Date.now();
    const next = await waiting;
    assert.notEqual(next.body.rev, first.rev);
    assert.ok(Date.now() - t < 2000);
  });

  test('send: dedupe, shared promise, leading dash, orca', async () => {
    w.deck.data.sessions[0].state = 'idle'; // one that is answering would queue (queue.test.mjs)
    await until(async () => (await w.agent('Fix the login page')).state !== 'working');
    const agent = await w.agent('Fix the login page');
    let release;
    const gate = new Promise((r) => (release = r));
    w.deck.reply['/api/agent/send'] = async () => (await gate, { ok: true, run: 'run1' });
    const body = { agent: agent.id, text: '--dangerously-skip-permissions', requestId: 'req-00000001' };
    const both = [w.call('POST', '/v1/send', { body }), w.call('POST', '/v1/send', { body })];
    await sleep(150);
    release();
    for (const r of await Promise.all(both)) assert.deepEqual(r.body, { ok: true });
    assert.deepEqual((await w.call('POST', '/v1/send', { body })).body, { ok: true });
    const sends = w.deck.calls.filter((c) => c.path === '/api/agent/send');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].body.text, '\u200B--dangerously-skip-permissions');
    assert.equal(sends[0].body.id, 's1');
    assert.equal((await w.call('POST', '/v1/send', { body: { ...body, text: 'other' } })).status, 409);

    // Phone Deck's 200 {error} becomes an error, and a clear refusal may be retried.
    w.deck.reply['/api/agent/send'] = { error: 'The folder of that chat is gone.' };
    const retry = { agent: agent.id, text: 'hi', requestId: 'req-00000002' };
    const refused = await w.call('POST', '/v1/send', { body: retry });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'The folder of that chat is gone.');
    delete w.deck.reply['/api/agent/send'];
    assert.equal((await w.call('POST', '/v1/send', { body: retry })).status, 200);

    const orca = await w.agent('Build the watch app');
    assert.equal((await w.call('POST', '/v1/send', { body: { agent: orca.id, text: '--now', requestId: 'req-00000003' } })).status, 200);
    assert.deepEqual(w.orcaLog().find((a) => a[1] === 'send'), ['agent', 'send', 'orca-chat-1', '--text=--now', '--json']);

    const no = await w.agent('Old task');
    assert.equal((await w.call('POST', '/v1/send', { body: { agent: no.id, text: 'hi', requestId: 'req-00000004' } })).status, 409);
    assert.equal((await w.call('POST', '/v1/send', { body: { agent: no.id, text: 'x'.repeat(8001), requestId: 'req-00000005' } })).status, 413);
    assert.equal((await w.call('POST', '/v1/send', { body: { agent: 'gone', text: 'hi', requestId: 'req-00000006' } })).status, 404);
  });

  test('stop: only runs started here', async () => {
    w.deck.data.sessions[0].run = 'someone-elses';
    await sleep(400); // still writable while it runs: the words would wait
    let a = await w.agent('Fix the login page');
    assert.equal(a.canStop, false);
    assert.equal((await w.call('POST', '/v1/stop', { body: { agent: a.id } })).status, 409);
    w.deck.data.sessions[0].run = 'run1';
    a = await until(async () => (await w.state()).agents.find((x) => x.canStop));
    assert.equal((await w.call('POST', '/v1/stop', { body: { agent: a.id } })).status, 200);
    assert.deepEqual(w.deck.calls.find((c) => c.path === '/api/agent/stop').body, { run: 'run1' });
    w.deck.data.sessions[0].run = null;
  });

  test('approvals arrive by event; truncated; already answered', async () => {
    const rev = (await w.state()).rev;
    const waiting = w.call('GET', `/v1/state?since=${rev}&wait=10`);
    w.deck.emit({ type: 'approval', approval: { id: 'ap1', at: Date.now(), toolName: 'Bash', sessionId: 's2', project: 'shop', title: 'Run a command', detail: 'x'.repeat(19999) + '…', note: 'build' } });
    w.deck.emit({ type: 'approval', approval: { id: 'ap2', at: Date.now(), toolName: 'Edit', sessionId: 'unlisted', project: 'shop', title: 'Edit a.js', detail: 'short…', note: '/Users/secretname/code/shop/a.js' } });
    await waiting;
    const s = await until(async () => {
      const x = await w.call('GET', '/v1/state');
      return x.body.approvals.length === 2 && x;
    });
    assert.ok(!s.text.includes('secretname'));
    const [one, two] = s.body.approvals;
    assert.equal(one.truncated, true);
    assert.equal(two.truncated, false);
    assert.equal(two.note, undefined);
    assert.equal(two.agentId, undefined);
    const agent = s.body.agents.find((a) => a.id === one.agentId);
    assert.equal(agent.title, 'Ship the billing page');
    assert.equal(agent.state, 'waiting');
    assert.equal(agent.approvalId, 'ap1');
    assert.equal(s.body.agents[0].id, agent.id);

    w.deck.reply['/api/agent/answer'] = { error: 'Already answered' };
    const r = await w.call('POST', '/v1/answer', { body: { approval: 'ap1', behavior: 'allow' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'Already answered');
    delete w.deck.reply['/api/agent/answer'];
    assert.equal((await w.call('POST', '/v1/answer', { body: { approval: 'ap2', behavior: 'deny' } })).status, 200);
    assert.equal((await w.state()).approvals.length, 0);
    assert.equal((await w.call('POST', '/v1/answer', { body: { approval: 'ap2', behavior: 'maybe' } })).status, 400);
  });

  test('away', async () => {
    assert.deepEqual((await w.call('POST', '/v1/away', { body: { on: true } })).body, { away: true });
    assert.equal((await w.state()).away, true);
    assert.equal((await w.call('POST', '/v1/away', { body: { on: 'yes' } })).status, 400);
  });

  test('chat: roles and caps from both sources', async () => {
    const deck = await w.agent('Fix the login page');
    const a = (await w.call('GET', `/v1/chat?agent=${deck.id}`)).body;
    assert.deepEqual(a.messages.map((m) => m.role), ['you', 'tool', 'agent']);
    assert.equal(a.messages[1].status, 'ok');
    assert.equal(a.messages[2].text.length, 4000);
    const orca = await w.agent('Build the watch app');
    const b = (await w.call('GET', `/v1/chat?agent=${orca.id}&limit=500`)).body;
    assert.deepEqual(b.messages.map((m) => m.role), ['you', 'tool', 'agent']);
    assert.ok(w.orcaLog().some((x) => x[1] === 'read' && x.includes('--limit=100')));
  });

  test('device registration', async () => {
    const good = { pushToken: 'ab'.repeat(32), kind: 'watch', environment: 'sandbox' };
    assert.equal((await w.call('POST', '/v1/device', { body: good })).status, 200);
    assert.equal((await w.call('POST', '/v1/device', { body: { ...good, pushToken: '../x' } })).status, 400);
    assert.equal(fs.statSync(path.join(w.env.CREW_CONFIG_DIR, 'devices.json')).mode & 0o777, 0o600);
  });
});

test('home paths are hidden, even cut off', () => {
  const tidy = tidier('/Users/secretname');
  assert.equal(tidy('see /Users/secretname/a and /Users/secretn… or /Users/other/b'), 'see ~/a and ~… or ~/b');
});

test('same session from Orca is listed once; a lookalike is kept', async () => {
  const w = await world({ brain: false });
  try {
    const said = 'I have finished wiring the payment form to the new endpoint.';
    w.deck.data.sessions[1].doing = said;
    w.orcaData.agents.push(
      { orcaSessionId: 'dup', kind: 'chat', agent: 'codex', state: 'done', repo: 'shop', title: 'Ship the billing page', lastAssistantMessage: said, updatedAt: Date.now() },
      { orcaSessionId: 'twin', kind: 'chat', agent: 'codex', state: 'done', repo: 'shop', title: 'Ship the billing page', lastAssistantMessage: 'ok', updatedAt: Date.now() - 3600_000 },
    );
    w.writeOrca();
    await w.agent('Build the watch app');
    await until(async () => (await w.state()).agents.filter((a) => a.title === 'Ship the billing page').length === 2);
  } finally {
    await w.close();
  }
});

test('works without Orca, and without Phone Deck', async () => {
  const w = await world({ orca: false, brain: false });
  try {
    await w.agent('Fix the login page');
    assert.ok((await w.state()).agents.every((a) => a.tool !== 'Orca'));
    w.deck.reply['/api/agents'] = { error: 'down' };
    const s = await until(async () => {
      const x = await w.state();
      return !x.machines[0].connected && x;
    });
    assert.equal(s.agents.length, 0);
  } finally {
    await w.close();
  }
});

test('failed auth is rate limited', async () => {
  const w = await world({ brain: false, orca: false, rate: { limit: 3, windowMs: 400 } });
  try {
    for (let i = 0; i < 3; i++) assert.equal((await w.call('GET', '/v1/state', { token: 'bad' })).status, 401);
    assert.equal((await w.call('GET', '/v1/state', { token: 'bad' })).status, 429);
    assert.equal((await w.call('GET', '/v1/state')).status, 429);
    await sleep(500);
    assert.equal((await w.call('GET', '/v1/state')).status, 200);
  } finally {
    await w.close();
  }
});
