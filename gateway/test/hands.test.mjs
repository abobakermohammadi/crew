import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { sleep, until, world } from './helpers.mjs';

const mcpFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mcp.mjs');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP8z8DwnwEImBigAAQYABckAgEpkoGRAAAAAElFTkSuQmCC', 'base64');

function agentCall(w, method, route, body, token = w.app.config.agentToken) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request({ host: '127.0.0.1', port: w.app.port, method, path: route, ca: w.app.config.tls.cert, servername: 'localhost', agent: false,
      headers: { 'X-Crew-Agent-Token': token, ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(data ?? undefined);
  });
}

function mcp(w, cwd) {
  const child = spawn(process.execPath, [mcpFile], { env: { ...w.env, CREW_PORT: String(w.app.port) }, cwd, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    waiting.get(m.id)?.(m);
  });
  let id = 0;
  return {
    child,
    ask(method, params) {
      const mine = ++id;
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: mine, method, params })}\n`);
      return new Promise((r) => waiting.set(mine, r));
    },
  };
}

test('mcp: ask_for_hands reaches the phone and waits for the answer; share lands in the feed', async () => {
  const w = await world({ brain: false, orca: false });
  const project = path.join(w.dir, 'sundial');
  fs.mkdirSync(project);
  const agent = mcp(w, project);
  try {
    assert.equal((await agent.ask('initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name, 'crew');
    assert.deepEqual((await agent.ask('tools/list')).result.tools.map((t) => t.name), ['ask_for_hands', 'note_struggle', 'share']);
    const answer = agent.ask('tools/call', { name: 'ask_for_hands', arguments: { reason: 'Sign in to Stripe \u001b[31mTOKEN=abcd1234', app: 'Chrome', url: 'javascript:alert(1)' } });
    const hand = await until(async () => (await w.state()).hands[0]);
    assert.deepEqual([hand.project, hand.reason, hand.app, hand.url], ['sundial', 'Sign in to Stripe TOKEN=[hidden]', 'Chrome', undefined]);
    assert.match((await w.call('GET', '/v1/brief')).body.text, /needs you/);
    assert.equal((await w.call('POST', '/v1/hands', { body: { id: hand.id, result: 'done' } })).status, 200);
    assert.equal((await answer).result.content[0].text, 'done');
    assert.equal((await w.state()).hands.length, 0);
    assert.equal((await w.call('POST', '/v1/hands', { body: { id: hand.id, result: 'done' } })).status, 409);

    const shot = path.join(project, 'shot.png');
    fs.writeFileSync(shot, PNG);
    assert.equal((await agent.ask('tools/call', { name: 'share', arguments: { title: 'New hero', image_path: shot } })).result.content[0].text, 'Shared.');
    const [item] = (await w.call('GET', '/v1/feed')).body.items;
    assert.deepEqual([item.title, item.kind, item.hasImage, item.w, item.h, item.project], ['New hero', 'image', true, 2, 2, 'sundial']);
    const bad = await agent.ask('tools/call', { name: 'share', arguments: { title: 'x', image_path: w.env.CREW_CONFIG_DIR + '/token' } });
    assert.ok(bad.result.isError);
  } finally {
    agent.child.kill();
    await w.close();
  }
});

test('the agent token does only its two things, and floods are stopped', async () => {
  const w = await world({ brain: false, orca: false, extra: { hands: { abandonMs: 400 } } });
  try {
    assert.equal((await w.call('GET', '/v1/state', { token: w.app.config.agentToken })).status, 401);
    assert.equal((await w.call('GET', '/v1/state', { token: null, headers: { 'X-Crew-Agent-Token': w.app.config.agentToken } })).status, 401);
    assert.equal((await agentCall(w, 'GET', '/v1/state')).status, 401);
    assert.equal((await agentCall(w, 'POST', '/agent/send', {})).status, 404);
    assert.equal((await agentCall(w, 'POST', '/agent/hands', { reason: 'x' }, w.app.config.token)).status, 401);
    assert.equal(fs.statSync(path.join(w.env.CREW_CONFIG_DIR, 'agent-token')).mode & 0o777, 0o600);

    for (let i = 0; i < 3; i++) assert.equal((await agentCall(w, 'POST', '/agent/hands', { reason: `need ${i}`, cwd: '/x/shop' })).status, 200);
    assert.equal((await agentCall(w, 'POST', '/agent/hands', { reason: 'again', cwd: '/x/shop' })).status, 429);
    await sleep(900); // nobody is asking about them any more
    assert.equal((await w.state()).hands.length, 0);
    for (let i = 0; i < 20; i++) assert.equal((await agentCall(w, 'POST', '/agent/share', { title: `s${i}`, cwd: '/x/shop' })).status, 200);
    assert.equal((await agentCall(w, 'POST', '/agent/share', { title: 'one more', cwd: '/x/shop' })).status, 429);
  } finally {
    await w.close();
  }
});

test('a hand is linked to the agent that asked', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    fs.mkdirSync(path.join(w.home, '.claude', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(w.home, '.claude', 'sessions', '100.json'), JSON.stringify({ sessionId: 's1' }));
    fs.writeFileSync(path.join(w.dir, 'procs.json'), JSON.stringify([{ pid: 100, ppid: 1, comm: 'claude' }, { pid: 101, ppid: 100, comm: 'node' }]));
    const lead = await w.agent('Fix the login page');
    await agentCall(w, 'POST', '/agent/hands', { reason: '2FA code', pid: 101, cwd: '/x/elsewhere' });
    const s = await until(async () => {
      const x = await w.state();
      return x.hands.length && x;
    });
    assert.equal(s.hands[0].agentId, lead.id);
    assert.equal(s.hands[0].project, 'sundial');
    assert.equal(s.agents.find((a) => a.id === lead.id).state, 'waiting');
  } finally {
    await w.close();
  }
});

test('feed: inbox, sent files and pull requests; nothing else; pictures by id only', async () => {
  const w = await world({ brain: false, orca: false, extra: { feed: { refreshMs: 0 } } });
  try {
    const inbox = path.join(w.env.CREW_DECK_DIR, 'inbox', 'review-1');
    fs.mkdirSync(inbox, { recursive: true });
    fs.writeFileSync(path.join(inbox, 'image.png'), PNG);
    fs.writeFileSync(path.join(inbox, 'item.json'), JSON.stringify({ title: 'From the deck', text: 'look', from: 'claude', at: Date.now() - 5000, image: 'image.png', path: '/Users/secretname/code/site' }));
    const evil = path.join(w.env.CREW_DECK_DIR, 'inbox', 'evil');
    fs.mkdirSync(evil);
    fs.symlinkSync(path.join(w.env.CREW_CONFIG_DIR, 'token'), path.join(evil, 'image.png'));
    fs.writeFileSync(path.join(evil, 'item.json'), JSON.stringify({ title: 'Sneaky', at: Date.now() - 6000, image: 'image.png' }));

    const shot = path.join(w.dir, 'shot.png');
    fs.writeFileSync(shot, PNG);
    const now = new Date().toISOString();
    const use = (id, name, input) => ({ type: 'assistant', timestamp: now, message: { content: [{ type: 'tool_use', id, name, input }] } });
    const got = (id, content) => ({ type: 'user', timestamp: now, message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
    const file = path.join(w.home, '.claude', 'projects', '-x', 's1.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, [
      use('t1', 'SendUserFile', { files: [shot], caption: 'The new screen' }), got('t1', 'sent'),
      use('t2', 'Bash', { command: 'gh pr create --fill' }), got('t2', 'https://github.com/me/app/pull/7'),
      use('t3', 'Bash', { command: 'cat notes' }), got('t3', 'https://github.com/me/app/pull/99'),
    ].map((r) => JSON.stringify(r) + '\n').join(''));
    w.deck.data.sessions[0].file = file;
    const lead = await w.agent('Fix the login page');

    const first = await w.call('GET', '/v1/feed');
    const titles = first.body.items.map((i) => i.title);
    assert.deepEqual([...titles].sort(), ['From the deck', 'Pull request', 'Sneaky', 'The new screen']);
    assert.ok(!/secretname|shot\.png.*\//.test(first.text) && !first.text.includes(w.dir));
    const sent = first.body.items.find((i) => i.title === 'The new screen');
    assert.deepEqual([sent.agentId, sent.kind, sent.by], [lead.id, 'image', 'Fix the login page']);
    assert.equal(first.body.items.find((i) => i.title === 'Sneaky').hasImage, false);

    const page = (await w.call('GET', '/v1/feed?limit=3')).body;
    assert.equal(page.items.length, 3);
    assert.equal((await w.call('GET', `/v1/feed?limit=3&before=${encodeURIComponent(page.next)}`)).body.items.length, 1);

    const image = (query) => new Promise((resolve) => https.get({ host: '127.0.0.1', port: w.app.port, path: `/v1/feed/image?${query}`, rejectUnauthorized: false, headers: { 'X-Crew-Token': w.app.config.token } }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], data: Buffer.concat(chunks) }));
    }));
    const full = await image(`id=${sent.id}&size=full`);
    assert.deepEqual([full.status, full.type], [200, 'image/png']);
    assert.ok(full.data.equals(PNG));
    const thumb = await image(`id=${sent.id}&size=thumb`);
    assert.deepEqual([thumb.status, thumb.type, thumb.data[0]], [200, 'image/jpeg', 0xff]);
    const card = await image(`id=${sent.id}&size=card`);
    assert.deepEqual([card.status, card.type, card.data[0]], [200, 'image/jpeg', 0xff]);
    const cached = fs.readdirSync(path.join(w.env.CREW_CONFIG_DIR, 'feed-thumbs'));
    assert.deepEqual(cached.sort(), [`${sent.id}.card.jpg`, `${sent.id}.jpg`]);
    assert.ok((await image(`id=${sent.id}&size=huge`)).data.equals(thumb.data), 'unknown sizes give the thumbnail, as before');
    assert.equal((await image(`id=${encodeURIComponent('../../token')}&size=full`)).status, 404);
  } finally {
    await w.close();
  }
});
