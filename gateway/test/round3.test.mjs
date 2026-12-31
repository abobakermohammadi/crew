import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { headline, usefulTitle } from '../text.mjs';
import { sleep, until, world } from './helpers.mjs';

test('a chosen model sends through the CLI, and never by both routes', async () => {
  const sent = [];
  let chosen = true;
  const projects = {
    createProjects: () => ({
      routes: () => ({}),
      send: async (m) => {
        if (!chosen) return false;
        sent.push(m);
        if (m.text === 'lost') throw Object.assign(new (await import('../errors.mjs')).Failure(504, 'x', { ambiguous: true }));
        return true;
      },
    }),
  };
  const w = await world({ brain: false, orca: false, extra: { modules: { projects, chief: null } } });
  try {
    w.deck.data.sessions[0].state = 'idle';
    await until(async () => (await w.agent('Fix the login page')).state !== 'working');
    const a = await w.agent('Fix the login page');
    const post = (text, requestId) => w.call('POST', '/v1/send', { body: { agent: a.id, text, requestId } });
    const deck = () => w.deck.calls.filter((c) => c.path === '/api/agent/send').length;
    assert.equal((await post('-go', 'req-model-01')).status, 200);
    assert.equal((await post('-go', 'req-model-01')).status, 200);
    assert.deepEqual([sent.length, sent[0].sessionId, sent[0].text, deck()], [1, 's1', '\u200B-go', 0]);
    assert.equal((await post('lost', 'req-model-02')).body.error, 'Not sure it arrived. Check the chat.');
    assert.equal((await post('lost', 'req-model-02')).status, 504);
    assert.deepEqual([sent.length, deck()], [2, 0]);
    assert.equal((await w.agent('Fix the login page')).canStop, false, 'such a run cannot be stopped from here');
    chosen = false;
    assert.equal((await post('plain', 'req-model-03')).status, 200);
    assert.deepEqual([sent.length, deck()], [2, 1]);
  } finally {
    await w.close();
  }
});

test('warm loads the speech model and says when it has; a recording reports the raw words and engine', async () => {
  const w = await world({ orca: false });
  try {
    await w.agent('Fix the login page');
    w.setBrain({ transcribe: { text: 'Run tests.', raw: 'run test', engine: 'whisper' } });
    assert.deepEqual((await w.warm()).body, { ok: true, warm: false });
    await until(async () => (await w.warm()).body.warm);
    const heard = w.brainLog().filter((m) => m.op === 'transcribe');
    assert.equal(heard.length, 1);
    assert.match(heard[0].path, /silence\.wav$/);
    await sleep(100);
    const draft = (await w.call('POST', '/v1/voice', { body: Buffer.from('x'), headers: { 'Content-Type': 'audio/mp4' } })).body;
    assert.deepEqual([draft.transcript, draft.raw, draft.engine], ['Run tests.', 'run test', 'whisper']);
  } finally {
    await w.close();
  }
});

test('Chief is not loaded until a phone asks for something', async () => {
  let made = 0;
  const chief = { createChief: () => (made++, { agent: () => ({ id: 'chief', title: 'Chief', tool: 'Chief', project: 'Chief', state: 'idle', at: 1, canSend: true, canStop: false, pinned: true, doing: '' }), tick: async () => {}, close() {} }) };
  const w = await world({ brain: false, orca: false, extra: { modules: { chief, projects: null } } });
  try {
    await sleep(400);
    assert.equal(made, 0);
    const first = await w.call('GET', '/v1/state');
    assert.equal(first.body.agents?.[0].id, 'chief', first.text.slice(0, 300));
    await w.state();
    assert.equal(made, 1);
  } finally {
    await w.close();
  }
});

test('chief media: one id is processed once; speech goes through the brain; states reach Chief; the locker only when set up', async () => {
  const got = { files: [], states: 0, deps: null, lockers: [] };
  const chief = {
    createChief: (deps) => {
      got.deps = deps;
      return {
        agent: () => ({ id: 'chief', title: 'Chief', tool: 'Chief', project: 'Chief', state: 'idle', at: 1, canSend: true, canStop: false, pinned: true, doing: '' }),
        media: async (m) => (got.files.push({ ...m, heard: await deps.transcribe(m.file) }), { ok: true, n: got.files.length }),
        idle: async () => {}, onState: async () => got.states++, tick: async () => {}, close() {},
      };
    },
  };
  const createLocker = (o) => (got.lockers.push(o), { put() {} });
  const modules = { chief, projects: null, createLocker };
  const w = await world({ orca: false, extra: { modules } });
  try {
    w.setBrain({ transcribe: { text: 'words in the video' } });
    await w.agent('Fix the login page');
    const send = (id) => w.call('POST', `/v1/chief/media?requestId=${id}`, { body: Buffer.from('clip'), headers: { 'Content-Type': 'video/mp4' } });
    const [a, b] = await Promise.all([send('media-req-0001'), send('media-req-0001')]);
    const c = await send('media-req-0001');
    assert.deepEqual([a.body, b.body, c.body], Array(3).fill({ ok: true, n: 1 }));
    assert.deepEqual([got.files.length, got.files[0].heard], [1, 'words in the video']);
    assert.equal((await w.call('POST', '/v1/chief/media', { body: Buffer.from('x'), headers: { 'Content-Type': 'video/mp4' } })).status, 400);
    assert.ok(got.states > 0);
    assert.equal(got.deps.locker, undefined);
    assert.equal(got.lockers.length, 0);
  } finally {
    await w.close();
  }
  const set = await world({ brain: false, orca: false, extra: { modules } });
  try {
    fs.writeFileSync(path.join(set.env.CREW_CONFIG_DIR, 'chief.json'), JSON.stringify({ locker: { chat: -100, token: 'fake' } }));
    fs.writeFileSync(path.join(set.env.CREW_CONFIG_DIR, 'locker.key'), 'fake', { mode: 0o600 });
    await set.agent('Fix the login page');
    assert.equal(got.lockers.at(-1).chat, -100);
    assert.equal(typeof got.deps.locker.put, 'function');
  } finally {
    await set.close();
  }
});

test('titles and doing are plain sentences; a cut path is replaced; agy borrows its lead\'s project', async () => {
  assert.equal(headline('**The new brain** is in. It also `runs` [tests](https://x.y/z).'), 'The new brain is in.');
  assert.equal(headline('## Done. - 🎉 Fixed the *login* bug in my_file_name.js today'), '🎉 Fixed the login bug in my_file_name.js today');
  assert.equal(headline('> * 🚀 **Shipped it** to the phone'), '🚀 Shipped it to the phone');
  assert.equal(usefulTitle('Another agent finished ~/Work/Act…', 'Wired the **watch** face. More after.'), 'Wired the watch face.');
  assert.equal(usefulTitle('Another agent finished ~/Work/Act…', ''), 'Another agent finished');
  assert.equal(usefulTitle('Fix src/auth.ts redirect', 'x'), 'Fix src/auth.ts redirect');

  const w = await world({ brain: false, orca: false });
  try {
    fs.mkdirSync(path.join(w.home, '.claude', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(w.home, '.claude', 'sessions', '100.json'), JSON.stringify({ sessionId: 's1' }));
    fs.writeFileSync(path.join(w.dir, 'procs.json'), JSON.stringify([
      { pid: 100, ppid: 1, comm: 'claude' }, { pid: 101, ppid: 100, comm: 'agy', cwd: w.home }, { pid: 200, ppid: 1, comm: 'agy' },
    ]));
    w.deck.data.sessions[0].doing = '**Now** writing the `tests`. Then more.';
    const agents = await until(async () => {
      const list = (await w.state()).agents.filter((a) => a.tool === 'agy');
      return list.length === 2 && (await w.state()).agents;
    });
    assert.equal(agents.find((a) => a.title === 'Fix the login page').doing, 'Now writing the tests.');
    assert.deepEqual(agents.filter((a) => a.tool === 'agy').map((a) => [a.title, a.project]).sort(), [['agy', 'other'], ['agy', 'sundial']]);
  } finally {
    await w.close();
  }
});
