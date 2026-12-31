import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http2 from 'node:http2';
import path from 'node:path';
import crypto from 'node:crypto';
import { until, world } from './helpers.mjs';

const audio = Buffer.from('not really aac');
const voice = (w, agent, body = audio) => w.call('POST', `/v1/voice${agent ? `?agent=${agent}` : ''}`, { body, headers: { 'Content-Type': 'audio/mp4' } });
const PLAIN = /^\d+ working, \d+ needs? you\.$/;

describe('brain', () => {
  let w, login;
  before(async () => {
    w = await world();
    login = await w.agent('Fix the login page');
    await w.agent('Build the watch app');
  });
  after(() => w.close());

  test('voice drafts, never sends, and removes the recording', async () => {
    w.setBrain({ transcribe: { text: 'add a test' }, route: { kind: 'send', agentId: login.id, text: 'Add a test.' } });
    const r = await voice(w);
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.kind, r.body.agentId, r.body.text, r.body.transcript], ['send', login.id, 'Add a test.', 'add a test']);
    const t = w.brainLog().find((m) => m.op === 'transcribe');
    assert.equal(t.file.mode, 0o600);
    assert.equal(t.file.size, audio.length);
    assert.ok(t.hints.includes('sundial'));
    assert.ok(!fs.existsSync(t.path));
    assert.deepEqual(fs.readdirSync(w.voiceDir), []);
    assert.equal(w.deck.calls.filter((c) => c.path === '/api/agent/send').length, 0);
  });

  test('when the brain answers, its doubt stands; unknown ids are dropped', async () => {
    for (const route of [{ kind: 'send', agentId: 'made-up', text: 'Do it.' }, { kind: 'unknown', text: 'x' }, 'fail']) {
      w.setBrain({ transcribe: { text: 'run the tests' }, route });
      const r = await voice(w, login.id);
      assert.deepEqual(r.body, { transcript: 'run the tests', kind: 'unknown', text: 'run the tests', say: 'Who is that for?' });
    }
    const asked = w.brainLog().filter((m) => m.op === 'route').pop();
    assert.equal(asked.selected, login.id);
    assert.ok(asked.agents.some((a) => a.kind === 'codex'));
  });

  test('a silent brain falls back to the open agent, except for yes/no talk', async () => {
    for (const route of ['hang', 'crash']) {
      w.setBrain({ transcribe: { text: 'run the tests' }, route });
      const r = await voice(w, login.id);
      assert.deepEqual([r.body.kind, r.body.agentId], ['send', login.id], route);
      await new Promise((res) => setTimeout(res, 200));
    }
    for (const text of ['allow it', 'yes approve', 'Yes.', 'deny that', 'go ahead']) {
      w.setBrain({ transcribe: { text }, route: 'hang' });
      const r = await voice(w, login.id);
      assert.deepEqual([r.body.kind, r.body.agentId], ['unknown', undefined], text);
    }
  });

  test('a slow answer does not restart the brain; a dead ping does', async () => {
    const pid = async () => (await w.warm(), await w.call('GET', '/v1/brief'), w.brainLog().filter((m) => m.op === 'brief').at(-1).pid);
    const pause = (ms) => new Promise((res) => setTimeout(res, ms));
    w.setBrain({ brief: 'hang' });
    const first = await pid();
    await pause(1000);
    assert.equal(await pid(), first);
    w.setBrain({ brief: 'hang', ping: 'hang' });
    await w.call('GET', '/v1/brief'); // already running: no new ping of our own
    await pause(1200);
    w.setBrain({});
    assert.notEqual(await pid(), first);
  });

  test('recording is removed when transcription fails, and big uploads are refused', async () => {
    w.setBrain({ transcribe: 'fail' });
    assert.equal((await voice(w)).status, 502);
    w.setBrain({ transcribe: 'crash' });
    assert.equal((await voice(w)).status, 503);
    assert.deepEqual(fs.readdirSync(w.voiceDir), []);
    assert.equal((await voice(w, null, Buffer.alloc(6 * 1024 * 1024 + 1))).status, 413);
    assert.equal((await w.call('POST', '/v1/voice', { body: audio })).status, 415);
  });

  test('crash, hang and junk fall back to plain answers', async () => {
    for (const mode of ['crash', 'hang', 'junk', 'fail', { text: 'word '.repeat(80) }, { text: 5 }]) {
      w.setBrain({ brief: mode });
      await w.warm();
      const r = await w.call('GET', '/v1/brief');
      assert.equal(r.status, 200);
      assert.match(r.body.text, PLAIN, JSON.stringify(mode).slice(0, 40));
      await new Promise((res) => setTimeout(res, 120));
    }
    w.setBrain({ brief: { text: 'Six busy, two need you.' } });
    await until(async () => (await w.warm(), await w.call('GET', '/v1/brief')).body.text === 'Six busy, two need you.');
  });

  test('handoff, with the LLM and without', async () => {
    const orca = await w.agent('Build the watch app');
    w.setBrain({ handoff: { text: 'Please review the plan.' } });
    await until(async () => (await w.warm(), await w.call('POST', '/v1/handoff', { body: { from: orca.id, to: login.id } })).body.text === 'Please review the plan.');
    w.setBrain({ handoff: 'hang' });
    const r = await w.call('POST', '/v1/handoff', { body: { from: orca.id, to: login.id, note: 'Check it' } });
    assert.equal(r.body.agentId, login.id);
    assert.equal(r.body.text, 'Check it\n\nFrom crew Build the watch app:\nThe plan is ready.');
    assert.equal(w.deck.calls.filter((c) => c.path === '/api/agent/send').length, 0);
    assert.equal((await w.call('POST', '/v1/handoff', { body: { from: orca.id, to: 'nobody' } })).status, 404);
  });
});

test('with no brain at all: brief works, voice says why it cannot', async () => {
  const w = await world({ brain: false });
  try {
    await w.agent('Build the watch app');
    assert.match((await w.call('GET', '/v1/brief')).body.text, PLAIN);
    const r = await voice(w);
    assert.equal(r.status, 503);
    assert.match(r.body.error, /brain/);
    assert.deepEqual(fs.readdirSync(w.voiceDir), []);
  } finally {
    await w.close();
  }
});

test('push: titles only, dropped on 410', async () => {
  const w = await world({ brain: false, orca: false });
  const got = [];
  let status = 200;
  const apns = http2.createServer();
  apns.on('stream', (stream, headers) => {
    let raw = '';
    stream.on('data', (d) => (raw += d));
    stream.on('end', () => {
      got.push({ headers, body: JSON.parse(raw) });
      stream.respond({ ':status': status });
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
    await w.call('POST', '/v1/device', { body: { pushToken: 'cd'.repeat(32), kind: 'watch', environment: 'sandbox' } });

    w.deck.emit({ type: 'approval', approval: { id: 'p1', at: Date.now(), toolName: 'Bash', sessionId: 's2', project: 'shop', title: 'Run a command', detail: 'rm -rf SECRETCMD', note: 'SECRETNOTE' } });
    await until(() => got.length === 1);
    assert.equal(got[0].headers['apns-topic'], 'com.x.crew.watch');
    assert.equal(got[0].body.aps.category, 'APPROVAL');
    assert.equal(got[0].body.approval, 'p1');
    assert.ok(!/SECRET|Ship the billing/.test(JSON.stringify(got[0].body)));

    status = 410;
    w.deck.data.sessions[0].state = 'waiting'; // the working agent finished
    await until(() => got.length === 2);
    assert.match(got[1].body.aps.alert.body, /finished/);
    await until(() => fs.readFileSync(path.join(dir, 'devices.json'), 'utf8') === '[]');
  } finally {
    apns.close();
    await w.close();
  }
});
