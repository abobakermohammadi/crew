import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import zlib from 'node:zlib';
import { createPictures } from '../pictures.mjs';
import { identify } from '../images.mjs';
import { createWays } from '../ways.mjs';
import { world } from './helpers.mjs';

const at = () => new Date().toISOString();
const add = (file, ...records) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, records.map((r) => JSON.stringify(r) + '\n').join(''));
};
function png(w, h) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8 + body.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), 4 + body.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 0, 0, 0, 0], 8); // grey
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.alloc((w + 1) * h))), chunk('IEND', Buffer.alloc(0))]);
}
const image = (data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: data.toString('base64') } });
const use = (id, name, input) => ({ type: 'assistant', uuid: `a-${id}`, timestamp: at(), message: { id: `a-${id}`, content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' } });
const result = (id, content) => ({ type: 'user', uuid: `r-${id}`, timestamp: at(), message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
const ID = '11111111-2222-3333-4444-555555555555';

const bytes = (w, route) => new Promise((resolve, reject) => {
  https.get({ host: '127.0.0.1', port: w.app.port, path: route, ca: w.app.config.tls.cert, servername: 'localhost', agent: false, headers: { 'X-Crew-Token': w.app.config.token } }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], data: Buffer.concat(parts) }));
  }).on('error', reject);
});

async function claudeWorld() {
  const w = await world({ brain: false, orca: false });
  const cwd = path.join(w.dir, 'app');
  fs.mkdirSync(cwd);
  const file = path.join(w.home, '.claude', 'projects', '-work-app', `${ID}.jsonl`);
  add(file, { type: 'user', uuid: 'u1', timestamp: at(), cwd, message: { content: 'look at it' } });
  Object.assign(w.deck.data.sessions[0], { id: ID, file, cwd, state: 'idle' });
  const agent = await w.agent('Fix the login page');
  return { w, file, cwd, id: agent.id };
}
const messages = async (w, id) => (await w.call('GET', `/v1/chat?agent=${id}`)).body.messages;

test('pictures of a step: embedded and from files, small on demand, refused like any picture', async () => {
  const { w, file, cwd, id } = await claudeWorld();
  try {
    const big = png(600, 300);
    const tiny = png(20, 10);
    fs.writeFileSync(path.join(cwd, 'made.png'), tiny);
    fs.writeFileSync(path.join(cwd, 'fake.png'), 'not a picture');
    fs.writeFileSync(path.join(w.dir, 'outside.png'), tiny);
    add(file,
      use('t1', 'mcp__browser__computer', { action: 'screenshot' }), result('t1', [image(big), image(Buffer.from('nothing'))]),
      use('t2', 'Read', { file_path: path.join(cwd, 'shot.png') }), result('t2', [image(tiny)]),
      use('t3', 'SendUserFile', { files: ['made.png', 'fake.png', '../outside.png'] }), result('t3', 'sent'),
      use('t4', 'Bash', { command: 'ls' }), result('t4', 'x'));
    const rows = (await messages(w, id)).filter((m) => m.role === 'tool');
    const [shot, read, sent, bash] = rows;
    assert.equal(shot.images.length, 1, 'junk bytes are not a picture');
    assert.deepEqual({ ...shot.images[0], id: 0 }, { id: 0, name: 'picture.png', w: 600, h: 300 });
    assert.equal(read.images[0].name, 'shot.png');
    assert.equal(read.output, undefined);
    assert.deepEqual(sent.images.map((i) => i.name), ['made.png']);
    assert.equal(bash.images, undefined);
    assert.ok(!JSON.stringify(rows).includes(big.toString('base64').slice(0, 40)));

    const full = await bytes(w, `/v1/artifact?id=${shot.images[0].id}`);
    assert.equal(full.type, 'image/png');
    assert.ok(full.data.equals(big));
    const small = await bytes(w, `/v1/artifact?id=${shot.images[0].id}&size=small`);
    if (process.platform === 'darwin') {
      assert.equal(small.type, 'image/jpeg');
      assert.deepEqual([identify(small.data).w, identify(small.data).h], [240, 120]);
      const cache = path.join(w.env.CREW_CONFIG_DIR, 'pictures-small');
      assert.equal(fs.readdirSync(cache).length, 1);
    }
    assert.ok((await bytes(w, `/v1/artifact?id=${read.images[0].id}&size=small`)).data.equals(tiny), 'small enough stays as it is');
    assert.ok((await bytes(w, `/v1/artifact?id=${sent.images[0].id}`)).data.equals(tiny));
    fs.rmSync(path.join(cwd, 'made.png'));
    fs.symlinkSync(path.join(w.dir, 'outside.png'), path.join(cwd, 'made.png'));
    assert.equal((await bytes(w, `/v1/artifact?id=${sent.images[0].id}`)).status, 404);
    assert.equal((await bytes(w, '/v1/artifact?id=p-nothing')).status, 404);
  } finally {
    await w.close();
  }
});

test('codex output pictures, at most 8, and the small cache stays small', { skip: process.platform !== 'darwin' }, async () => {
  const w = await world({ brain: false, orca: false });
  try {
    const file = path.join(w.home, '.codex', 'sessions', '2026', 'rollout.jsonl');
    const data = png(400, 400).toString('base64');
    add(file, { type: 'session_meta', payload: { id: ID, cwd: w.home } },
      { type: 'response_item', timestamp: at(), payload: { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: 'x' } },
      { type: 'response_item', timestamp: at(), payload: { type: 'custom_tool_call_output', call_id: 'c1', output: Array.from({ length: 10 }, () => ({ type: 'input_image', image_url: `data:image/png;base64,${data}` })) } });
    Object.assign(w.deck.data.sessions[1], { id: ID, file, state: 'idle' });
    const { id } = await w.agent('Ship the billing page');
    const row = (await messages(w, id)).find((m) => m.role === 'tool');
    assert.equal(row.images.length, 8);
    assert.equal(new Set(row.images.map((i) => i.id)).size, 8);
    assert.ok((await bytes(w, `/v1/artifact?id=${row.images[7].id}`)).data.length > 0);

    const dir = path.join(w.dir, 'cache');
    const p = createPictures({ dir, env: w.env, work: {}, maxCache: 1 });
    await p.small(png(300, 200));
    await p.small(png(320, 200));
    assert.equal(fs.readdirSync(path.join(dir, 'pictures-small')).length, 1, 'the newest only');
  } finally {
    await w.close();
  }
});

test('ways: only what the tool offers, as a list of arguments; marks are Crew own', async () => {
  const { w, file, id } = await claudeWorld();
  try {
    const before = fs.readFileSync(file);
    const out = (await w.call('GET', `/v1/chat/ways?agent=${id}`)).body;
    assert.deepEqual(Object.keys(out), ['terminal', 'app', 'cloud', 'remote', 'running']);
    assert.equal(out.cloud, null);
    assert.equal((await w.call('GET', `/v1/chat/ways?agent=${id}`, { token: 'wrong' })).status, 401);
    assert.equal((await w.call('GET', '/v1/chat/ways?agent=nobody')).status, 404);

    const state = (await w.state()).rev;
    assert.deepEqual((await w.call('POST', '/v1/chat/mark', { body: { agent: id, name: '  My\nlogin fix ' } })).body, { ok: true, name: 'My login fix', archived: false });
    await w.call('POST', '/v1/chat/mark', { body: { agent: id, archived: true } });
    let agent = (await w.state()).agents.find((a) => a.id === id);
    assert.deepEqual([agent.title, agent.archived], ['My login fix', true]);
    assert.notEqual((await w.state()).rev, state);
    await w.call('POST', '/v1/chat/mark', { body: { agent: id, name: null, archived: false } });
    agent = (await w.state()).agents.find((a) => a.id === id);
    assert.deepEqual([agent.title, agent.archived], ['Fix the login page', undefined]);
    assert.equal((await w.call('POST', '/v1/chat/mark', { body: { agent: id } })).status, 400);
    assert.equal((await w.call('POST', '/v1/chat/mark', { body: { agent: 'nobody', archived: true } })).status, 404);
    assert.ok(fs.readFileSync(file).equals(before), 'the tool\'s file is untouched');
  } finally {
    await w.close();
  }
});

test('ways per tool, with accounts and missing tools', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    const bin = path.join(w.dir, 'tools');
    const apps = path.join(w.dir, 'Applications');
    const dir = path.join(w.dir, 'conf');
    for (const d of [bin, path.join(apps, 'Claude.app'), path.join(apps, 'ChatGPT.app'), path.join(w.home, '.gemini', 'antigravity-cli', 'conversations')]) fs.mkdirSync(d, { recursive: true });
    for (const n of ['claude', 'codex', 'opencode', 'agy']) fs.writeFileSync(path.join(bin, n), '', { mode: 0o755 });
    fs.writeFileSync(path.join(w.home, '.gemini', 'antigravity-cli', 'conversations', `${ID}.db`), '');
    const ways = createWays({ home: w.home, dir, env: {}, apps, bins: [bin] }).ways;
    const info = (tool, more) => ({ source: 'deck', local: true, tool, sessionId: ID, cwd: w.home, ...more });
    const idle = { state: 'idle' };
    const claude = ways(info('Claude Code'), idle);
    assert.deepEqual(claude.terminal, { command: path.join(bin, 'claude'), args: ['--resume', ID], cwd: w.home });
    assert.deepEqual(claude.app.args, ['--desktop', '--resume', ID]);
    assert.deepEqual(claude.remote.args, ['--resume', ID, '--remote-control']);
    assert.equal(claude.running, false);
    const codex = ways(info('Codex'), { state: 'working' });
    assert.deepEqual([codex.terminal.args, codex.app, codex.remote, codex.running], [['resume', ID], { url: `codex://threads/${ID}` }, null, true]);
    const mine = path.join(dir, 'logins', 'codex-a-0123456789abcdef');
    const account = ways(info('Codex', { file: path.join(mine, 'sessions', 'r.jsonl') }), idle);
    assert.deepEqual([account.terminal.env, account.app], [{ CODEX_HOME: mine }, null]);
    assert.deepEqual(ways({ source: 'opencode', local: true, sessionId: 'ses_abc123', cwd: w.home }, idle).terminal.args, ['--session', 'ses_abc123']);
    assert.deepEqual(ways(info('Antigravity'), idle).remote.args, ['--conversation', ID, '--remote-control']);
    const none = { terminal: null, app: null, cloud: null, remote: null, running: false };
    assert.deepEqual(ways(info('Claude Code', { sessionId: '--help' }), idle), none);
    assert.deepEqual(ways(info('Claude Code', { local: false }), idle), none);
    assert.deepEqual(ways({ source: 'orca', local: true, sessionId: ID, cwd: w.home }, idle), none);
    assert.deepEqual(createWays({ home: w.home, dir, env: {}, apps, bins: [] }).ways(info('Claude Code'), idle), none);
  } finally {
    await w.close();
  }
});
