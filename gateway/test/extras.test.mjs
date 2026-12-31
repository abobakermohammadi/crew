import { test } from 'node:test';
import assert from 'node:assert/strict';
import { until, world } from './helpers.mjs';

// Stand-ins with the shape the real parts export; the parts have their own tests.
const made = { sent: [], configs: [], deps: null };
const chief = {
  createChief(deps) {
    made.deps = deps;
    const rows = [];
    return {
      agent: () => ({ id: 'chief', kind: 'other', tool: 'Chief', title: 'Chief', doing: '', project: 'Chief', machine: 'Mac', state: 'idle', at: 1, canSend: true, canStop: false, pinned: true }),
      send: async (m) => (made.sent.push(m), rows.push({ id: 'o1', role: 'you', text: m.text }), { ok: true }),
      chat: async () => ({ agent: 'chief', rev: String(rows.length), messages: rows }),
      stop: () => ({ ok: true }),
      journal: () => [{ id: 'j', at: 1, text: 'Looked', status: 'ok' }],
      actions: { run: async (id) => { if (id !== 'b1') throw Object.assign(new Error('That button is not there any more.'), { status: 404 }); return { ok: true }; } },
      listHarnesses: async () => [{ id: 'antigravity', name: 'antigravity', ready: true, models: [] }],
      config: (c) => made.configs.push(c),
      onState: async () => {},
      tick: async () => {},
      close() {},
    };
  },
};
const projects = {
  createProjects(deps) {
    return {
      routes: () => ({ 'GET /v1/projects': async () => ({ machines: [], projects: (await deps.sessions()).map((s) => s.tool) }) }),
      setSessionConfig: async () => { throw Object.assign(new Error('Change it where it runs.'), { status: 409 }); },
    };
  },
};

test('Chief is pinned and uses the normal chat and send; its routes are phone-only', async () => {
  const w = await world({ brain: false, orca: false, extra: { modules: { chief, projects } } });
  try {
    await w.agent('Fix the login page');
    const state = await w.state();
    assert.equal(state.agents[0].id, 'chief');
    assert.match((await w.call('GET', '/v1/brief')).body.text, /^1 working\.$/, 'Chief is not counted');
    assert.equal((await w.call('POST', '/v1/send', { body: { agent: 'chief', text: 'hello', requestId: 'req-chief-01' } })).status, 200);
    assert.deepEqual(made.sent[0], { text: 'hello', requestId: 'req-chief-01' });
    assert.equal((await w.call('GET', '/v1/chat?agent=chief')).body.messages[0].text, 'hello');
    assert.equal((await w.call('GET', '/v1/chief/journal')).body.lines[0].text, 'Looked');
    assert.equal((await w.call('POST', '/v1/chief/action', { body: { id: 'b1' } })).status, 200);
    assert.equal((await w.call('POST', '/v1/chief/action', { body: { id: 'zz' } })).status, 404);
    assert.equal((await w.call('POST', '/v1/session/config', { body: { agent: 'chief', harness: 'antigravity', scope: 'chat' } })).status, 200);
    assert.equal(made.configs[0].harness, 'antigravity');
    assert.equal((await w.call('POST', '/v1/session/config', { body: { agent: 'other', model: 'x' } })).status, 409);
    assert.ok((await w.call('GET', '/v1/projects')).body.projects.includes('Codex'));
    assert.equal((await w.call('GET', '/v1/chief/journal', { token: w.app.config.agentToken })).status, 401);
    assert.equal(typeof made.deps.transcribe, 'function');
  } finally {
    await w.close();
  }
});

test('Chief alone serves the picker with the apps\' harness ids', async () => {
  const w = await world({ brain: false, orca: false, extra: { modules: { chief, projects: null } } });
  try {
    assert.equal((await w.call('GET', '/v1/harnesses')).body.harnesses[0].id, 'antigravity');
  } finally {
    await w.close();
  }
});

test('without the parts, their routes are simply not there', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    await w.agent('Fix the login page');
    for (const route of ['/v1/projects', '/v1/harnesses', '/v1/chief/journal']) assert.equal((await w.call('GET', route)).status, 404);
    await until(async () => (await w.state()).agents.every((a) => a.id !== 'chief'));
  } finally {
    await w.close();
  }
});

test('the real Chief, with a stand-in model: off switch, honest flags, no antigravity by itself', async () => {
  const asked = [];
  const real = await import('../../chief/chief.mjs');
  const { loadChiefConfig } = await import('../../chief/config.mjs');
  let settings;
  const module = { createChief: (deps) => ((settings = deps.config), real.createChief(deps)), loadChiefConfig };
  const fake = (name) => ({ name, label: name, async ask(request) { asked.push(name); request.onText?.('hi'); return { text: 'Hello from the fake model.', model: 'fake-1', usage: { input: 1, output: 1 } }; } });
  const w = await world({ brain: false, orca: false, extra: { modules: { chief: module, projects: null, chiefDeps: { providers: [fake('claude'), fake('codex')], exec: async () => ({ ok: false, out: '' }), find: () => null } } } });
  try {
    await w.agent('Fix the login page');
    assert.equal((await w.state()).agents[0].id, 'chief');
    assert.deepEqual(settings.order, ['claude', 'codex']);
    assert.equal((await w.call('POST', '/v1/send', { body: { agent: 'chief', text: 'say hello to me', requestId: 'req-real-chief-1' } })).status, 200);
    await until(async () => (await w.call('GET', '/v1/chat?agent=chief')).body.messages.some((m) => m.text === 'Hello from the fake model.'));
    assert.deepEqual(asked, ['claude']);
    const harnesses = (await w.call('GET', '/v1/harnesses')).body.harnesses;
    assert.equal(harnesses.find((h) => h.id === 'codex').why, 'Resting: out of credits.');
    assert.equal(harnesses.find((h) => h.id === 'codex').ready, false);
  } finally {
    await w.close();
  }
  const off = await world({ brain: false, orca: false, extra: { modules: { chief: module, projects: null } }, env: { CREW_CHIEF: 'off' } });
  try {
    await off.agent('Fix the login page');
    assert.ok((await off.state()).agents.every((a) => a.id !== 'chief'));
  } finally {
    await off.close();
  }
});
