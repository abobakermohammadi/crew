import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { pairingLink } from '../pair.mjs';
import { sleep, until, world } from './helpers.mjs';

function machine(w, method, route, body, token = w.app.config.machineToken) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request({ host: '127.0.0.1', port: w.app.port, method, path: route, rejectUnauthorized: false, agent: false,
      headers: { 'X-Crew-Machine-Token': token, ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(data ?? undefined);
  });
}
const session = (o) => ({ id: 'win-1', tool: 'Claude Code', title: 'Windows job', doing: 'x', project: 'C:\\Users\\bob\\shop', state: 'working', at: Date.now(), canSend: true, ...o });
const NEXT = '/v1/machine/commands?name=Desk%20PC&wait=5';

test('a machine reports, serves a chat and takes a send', async () => {
  const w = await world({ brain: false, orca: false, extra: { remotes: { sendMs: 1500, chatMs: 1500 } } });
  try {
    const r = await machine(w, 'POST', '/v1/machine/report', { name: 'Desk PC', platform: 'windows', sessions: [
      session({ cwd: 'C:\\secret', file: '/etc/passwd' }), session({ id: 'win-2', title: 'Helper', parent: 'win-1' }), session({ id: '-bad' }),
    ] });
    assert.deepEqual(r.body, { ok: true, next: 30 });
    const s = await until(async () => {
      const x = await w.call('GET', '/v1/state');
      return x.body.agents.some((a) => a.title === 'Windows job') && x;
    });
    const job = s.body.agents.find((a) => a.title === 'Windows job');
    assert.deepEqual([job.machine, job.project, job.canSend, job.team.total], ['Desk PC', 'shop', true, 1]);
    assert.equal(s.body.agents.find((a) => a.title === 'Helper').canSend, false);
    assert.ok(!s.body.agents.some((a) => a.title === 'Remote one' && a.machine === 'Desk PC'));
    assert.ok(!/passwd|secret|bob|-bad/.test(s.text));
    assert.ok(s.body.machines.some((m) => m.name === 'Desk PC' && m.connected));

    // Chat: the helper gets the command once and answers it.
    const poll = machine(w, 'GET', NEXT);
    const chat = w.call('GET', `/v1/chat?agent=${job.id}`);
    const [command] = (await poll).body.commands;
    assert.deepEqual([command.type, command.session, command.limit], ['chat', 'win-1', 30]);
    await machine(w, 'POST', '/v1/machine/result', { name: 'Desk PC', id: command.id, ok: true, live: { verb: 'Cooking', startedAt: 5, tokens: 9 }, messages: [
      { id: 'a', role: 'agent', text: '\u001b[31mhi sk-abcdefghijklmnop' }, { id: 'b', role: 'system', text: 'no' }, { id: 'c', role: 'tool', name: 'Bash', text: 'ls', status: 'ok', output: 'x' },
    ] });
    const got = (await chat).body;
    assert.deepEqual(got.messages.map((m) => m.text), ['hi [hidden]', 'ls']);
    assert.equal(got.live.verb, 'Cooking');

    const next = machine(w, 'GET', NEXT);
    const body = { agent: job.id, text: '-go', requestId: 'req-remote-01' };
    const sent = w.call('POST', '/v1/send', { body });
    const [send] = (await next).body.commands;
    assert.deepEqual([send.type, send.text, send.requestId], ['send', '-go', 'req-remote-01']);
    await machine(w, 'POST', '/v1/machine/result', { name: 'Desk PC', id: send.id, ok: true });
    assert.equal((await sent).status, 200);

    // Handed out but never answered: unsure, and never offered again.
    const lost = machine(w, 'GET', NEXT);
    const unsure = w.call('POST', '/v1/send', { body: { ...body, requestId: 'req-remote-02' } });
    assert.equal((await lost).body.commands.length, 1);
    assert.equal((await unsure).body.error, 'Not sure it arrived. Check the chat.');
    // Never handed out: certainly not sent, so the next poll gets nothing.
    const refused = await w.call('POST', '/v1/send', { body: { ...body, requestId: 'req-remote-03' } });
    assert.equal(refused.status, 504);
    assert.notEqual(refused.body.error, 'Not sure it arrived. Check the chat.');
    assert.deepEqual((await machine(w, 'GET', '/v1/machine/commands?name=Desk%20PC&wait=0')).body.commands, []);
  } finally {
    await w.close();
  }
});

test('the machine token opens nothing else, and names cannot impersonate the Mac', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    assert.equal((await w.call('GET', '/v1/state', { token: w.app.config.machineToken })).status, 401);
    assert.equal((await machine(w, 'GET', '/v1/state')).status, 401);
    assert.equal((await machine(w, 'POST', '/v1/machine/report', { name: 'PC' }, w.app.config.token)).status, 401);
    assert.equal((await machine(w, 'POST', '/v1/machine/result', { name: 'PC', id: 'c-nope', ok: true })).status, 404);
    const { computerName } = await import('../config.mjs');
    assert.equal((await machine(w, 'POST', '/v1/machine/report', { name: computerName(), sessions: [] })).status, 409);
    assert.equal((await machine(w, 'POST', '/v1/machine/report', { name: '../x', sessions: [] })).status, 400);
    const link = pairingLink({ token: w.app.config.machineToken, fp: w.app.config.fp, port: 3300, name: 'Mac', addresses: { lan: ['192.168.1.2'], tailscale: [] }, scheme: 'crew-machine' });
    assert.match(link, /^crew-machine:\/\/pair\?d=/);
  } finally {
    await w.close();
  }
});

test('a lead whose turn ended says it is waiting on its workers', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const base = path.join(w.home, '.claude', 'projects', '-x');
    fs.mkdirSync(path.join(base, 's1', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(base, 's1.jsonl'), [
      { type: 'user', uuid: 'u', timestamp: new Date().toISOString(), message: { content: 'go' } },
      { type: 'assistant', uuid: 'a', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Started them.' }] } },
    ].map((r) => JSON.stringify(r) + '\n').join(''));
    for (const id of ['one', 'two']) {
      fs.writeFileSync(path.join(base, 's1', 'subagents', `agent-${id}.jsonl`), JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Bash', input: {} }] } }) + '\n');
    }
    w.deck.data.sessions[0].file = path.join(base, 's1.jsonl');
    w.deck.data.sessions[0].state = 'idle';
    const lead = await until(async () => {
      const a = await w.agent('Fix the login page');
      return a.team?.working === 2 && a;
    });
    await sleep(100);
    const chat = (await w.call('GET', `/v1/chat?agent=${lead.id}`)).body;
    assert.equal(chat.live.verb, 'Waiting on 2 workers');
  } finally {
    await w.close();
  }
});

test('a long command reports its steps as they happen, to the gateway part that asked', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    const { createRemotes } = await import('../remotes.mjs');
    const remotes = createRemotes({ localName: () => 'Mac', tidy: String });
    remotes.report({ name: 'PC', sessions: [] });
    const told = [];
    const done = remotes.run('PC', 'project-scan', {}, 2000, (l) => told.push(l));
    const [c] = (await remotes.commands('PC', 0)).commands;
    assert.equal(c.type, 'project-scan');
    remotes.progress({ name: 'PC', id: c.id, text: 'Looking', status: 'ok' });
    remotes.result({ name: 'PC', id: c.id, ok: true, result: { repos: [] }, lines: [] });
    assert.deepEqual((await done).result, { repos: [] });
    assert.deepEqual(told, [{ text: 'Looking', status: 'ok' }]);
    assert.equal((await machine(w, 'POST', '/v1/machine/progress', { name: 'PC', id: 'c-none', text: 'x' })).status, 404);
  } finally {
    await w.close();
  }
});
