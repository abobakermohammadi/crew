import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http2 from 'node:http2';
import path from 'node:path';
import crypto from 'node:crypto';
import { sleep, until, world } from './helpers.mjs';

const lines = (file, records) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
};
const PROMPT = { type: 'user', message: { content: 'SECRETPROMPT do the private thing' } };
const using = (id, name = 'Bash', input = { command: 'SECRETCOMMAND' }) => ({ type: 'assistant', message: { model: 'claude-test-1', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } });
const finishedTurn = { type: 'assistant', message: { model: 'claude-test-1', stop_reason: 'end_turn', content: [{ type: 'text', text: 'SECRETREPLY' }] } };
const apiError = { type: 'assistant', isApiErrorMessage: true, message: { stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'SECRETERROR' }] } };

const project = (w) => path.join(w.home, '.claude', 'projects', '-work');
function subagent(w, session, id, records, meta = {}, sub = 'subagents') {
  const base = path.join(project(w), session, sub, `agent-${id}`);
  lines(`${base}.jsonl`, [PROMPT, ...records]);
  fs.writeFileSync(`${base}.meta.json`, JSON.stringify({ description: `Task ${id}`, spawnDepth: 1, toolUseId: `tu-${id}`, ...meta }));
  return `${base}.jsonl`;
}
const byTitle = async (w) => Object.fromEntries((await w.state()).agents.map((a) => [a.title, a]));

async function apnsServer(w) {
  const got = [];
  const apns = http2.createServer();
  apns.on('stream', (stream) => {
    let raw = '';
    stream.on('data', (d) => (raw += d));
    stream.on('end', () => {
      got.push(JSON.parse(raw));
      stream.respond({ ':status': 200 });
      stream.end();
    });
  });
  await new Promise((r) => apns.listen(0, '127.0.0.1', r));
  const dir = w.env.CREW_CONFIG_DIR;
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(path.join(dir, 'apns.p8'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'apns.json'), JSON.stringify({ keyFile: 'apns.p8', keyId: 'K', teamId: 'T', bundleId: 'com.x.crew', host: `http://127.0.0.1:${apns.address().port}` }));
  await w.call('POST', '/v1/device', { body: { pushToken: 'ab'.repeat(32), kind: 'phone', environment: 'sandbox' } });
  return { got, close: () => apns.close() };
}

test('claude teams: nesting, counts, read-only workers, chat, nothing private', async () => {
  const w = await world({ orca: false });
  try {
    subagent(w, 's1', 'mid', [using('tu-child', 'Agent', { prompt: 'SECRETPROMPT' })]);
    subagent(w, 's1', 'child', [using('t1', 'Edit', { file_path: '/Users/secretname/code/pay.js', new_string: 'SECRETCODE' })], { spawnDepth: 2 });
    subagent(w, 's1', 'done1', [finishedTurn], { finished: true });
    subagent(w, 's1', 'done2', [finishedTurn]);
    subagent(w, 's1', 'broke', [apiError], { finished: true });
    subagent(w, 's1', 'flow', [using('t2')], {}, 'subagents/workflows/wf_1');
    const quiet = subagent(w, 's1', 'quiet', [using('t3')]);
    const old = new Date(Date.now() - 3600_000);
    fs.utimesSync(quiet, old, old);

    const lead = await until(async () => (await w.agent('Fix the login page')).team && w.agent('Fix the login page'));
    const all = await byTitle(w);
    assert.deepEqual(lead.team, { total: 7, working: 3, waiting: 0, done: 2, failed: 1 });
    assert.equal(all['Task mid'].parentId, lead.id);
    assert.equal(all['Task child'].parentId, all['Task mid'].id);
    assert.deepEqual(all['Task mid'].team, { total: 1, working: 1, waiting: 0, done: 0, failed: 0 });
    assert.equal(all['Task child'].doing, 'Edit pay.js');
    assert.equal(all['Task child'].model, 'claude-test-1');
    assert.equal(all['Task flow'].parentId, lead.id);
    assert.equal(all['Task broke'].state, 'failed');
    assert.ok(!all['Task done1'] && !all['Task done2'] && !all['Task quiet']);
    for (const a of [all['Task mid'], all['Task child']]) assert.deepEqual([a.canSend, a.canStop], [false, false]);

    const text = (await w.call('GET', '/v1/state')).text;
    assert.ok(!/SECRET|secretname|\.jsonl/.test(text), 'no prompts, commands, replies or paths');

    const r = await w.call('POST', '/v1/send', { body: { agent: all['Task mid'].id, text: 'hi', requestId: 'req-worker-1' } });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /lead/);
    const chat = (await w.call('GET', `/v1/chat?agent=${all['Task child'].id}`)).body;
    assert.deepEqual(chat.messages.map((m) => [m.role, m.name, m.status]), [['you', undefined, undefined], ['tool', 'Update', 'running']]);

    // Brain gets leads with their team, and only reachable agents to route to.
    w.setBrain({ brief: { text: 'One team.' }, transcribe: { text: 'tell task child to stop' }, route: { kind: 'send', agentId: all['Task child'].id, text: 'stop' } });
    await w.warm();
    await w.call('GET', '/v1/brief');
    const brief = w.brainLog().filter((m) => m.op === 'brief').pop();
    assert.equal(brief.agents.length, 4);
    assert.equal(brief.agents.find((a) => a.name === 'Fix the login page').team.total, 7);
    const voice = await w.call('POST', `/v1/voice?agent=${all['Task child'].id}`, { body: Buffer.from('x'), headers: { 'Content-Type': 'audio/mp4' } });
    assert.equal(voice.body.kind, 'unknown', 'a worker is never a target');
    const route = w.brainLog().filter((m) => m.op === 'route').pop();
    assert.equal(route.selected, lead.id);
    assert.equal(route.agents.find((a) => a.name === 'Task child').id, lead.id);
    const reachable = new Set((await w.state()).agents.filter((a) => a.canSend).map((a) => a.id));
    assert.ok(route.agents.every((a) => reachable.has(a.id)));
  } finally {
    await w.close();
  }
});

test('a lead Phone Deck left out is read from disk; with no lead at all the worker stands alone', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    lines(path.join(project(w), 'hidden.jsonl'), [{ type: 'ai-title', aiTitle: 'Hidden lead', cwd: '/Users/x/code/api' }]);
    subagent(w, 'hidden', 'h1', [using('t')]);
    subagent(w, 'gone', 'orphan', [using('t')]);
    const all = await until(async () => {
      const a = await byTitle(w);
      return a['Hidden lead'] && a['Task orphan'] && a;
    });
    assert.equal(all['Task h1'].parentId, all['Hidden lead'].id);
    assert.deepEqual([all['Hidden lead'].project, all['Hidden lead'].canSend, all['Hidden lead'].state], ['api', true, 'working']);
    assert.equal(all['Task orphan'].parentId, undefined);
    assert.equal(all['Task orphan'].canSend, false);
  } finally {
    await w.close();
  }
});

test('codex threads and orca panes link to their starters', async () => {
  const w = await world({ brain: false });
  try {
    const rollout = (id, payload, events) => lines(path.join(w.home, '.codex', 'sessions', '2026', '01', '01', `rollout-x-${id}.jsonl`), [
      { type: 'session_meta', payload: { id, cwd: '/Users/x/code/shop', ...payload } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'SECRETPROMPT' }] } },
      ...events.map((type) => ({ type: 'event_msg', payload: { type } })),
    ]);
    const spawn = (nickname) => ({ source: { subagent: { thread_spawn: { parent_thread_id: 's2', depth: 1, agent_nickname: nickname, agent_role: 'explorer' } } } });
    rollout('s2', { source: 'vscode' }, ['task_started']);
    rollout('c-listed', spawn('Atlas'), ['task_started']);
    rollout('c-new', spawn('Boole'), ['task_started']);
    rollout('c-done', spawn('Curie'), ['task_started', 'task_complete']);
    w.deck.data.sessions.push({ tool: 'Codex', machine: 'Test Mac', id: 'c-listed', title: 'SECRETPROMPT again', doing: 'SECRETREPLY', project: 'shop', cwd: '/x', file: '/x', at: Date.now(), state: 'idle' });
    w.orcaData.agents[1].paneKey = 'p2';
    w.orcaData.worktrees = [{ worktreeId: 'w1', parentWorktreeId: null, agents: [
      { paneKey: 'p1', orcaSessionId: 'orca-chat-1', parentPaneKey: null },
      { paneKey: 'p2', orcaSessionId: 'orca-term-1', parentPaneKey: 'p1' },
    ] }];
    w.writeOrca();

    const all = await until(async () => {
      const a = await byTitle(w);
      return a['Boole · explorer'] && a['Build the watch app']?.team && a;
    });
    const shop = all['Ship the billing page'];
    assert.equal(all['Atlas · explorer'].parentId, shop.id);
    assert.equal(all['Boole · explorer'].parentId, shop.id);
    assert.deepEqual(shop.team, { total: 3, working: 2, waiting: 0, done: 1, failed: 0 });
    assert.equal((await w.state()).agents.filter((a) => a.title === 'Atlas · explorer').length, 1);
    assert.equal(all['Build the watch app'].team.total, 1);
    assert.ok(!(await w.call('GET', '/v1/state')).text.includes('SECRET'));
  } finally {
    await w.close();
  }
});

test('processes: linked only through a certain ancestor; command lines stay private', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    fs.mkdirSync(path.join(w.home, '.claude', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(w.home, '.claude', 'sessions', '100.json'), JSON.stringify({ pid: 100, sessionId: 's1', status: 'busy' }));
    const procs = [
      { pid: 100, ppid: 1, comm: '/apps/claude' },
      { pid: 101, ppid: 100, comm: '/bin/zsh' },
      { pid: 102, ppid: 101, comm: '/bin/agy', cwd: '/Users/x/code/api', command: 'agy -p SECRETPROMPT --model gemini-test-1' },
      { pid: 200, ppid: 1, comm: '/bin/agy', cwd: '/Users/x/code/solo', command: 'agy -p SECRETPROMPT' },
      { pid: 300, ppid: 1, comm: '/bin/codex', files: ['/a/rollout-1-11111111-1111-1111-1111-111111111111.jsonl', '/a/rollout-2-22222222-2222-2222-2222-222222222222.jsonl'] },
      { pid: 301, ppid: 300, comm: '/bin/agy', cwd: '/Users/x/code/ambiguous' },
    ];
    fs.writeFileSync(path.join(w.dir, 'procs.json'), JSON.stringify(procs));
    const all = await until(async () => {
      const a = await byTitle(w);
      return a['agy · api'] && a;
    });
    const lead = all['Fix the login page'];
    assert.equal(all['agy · api'].parentId, lead.id);
    assert.equal(all['agy · api'].model, 'gemini-test-1');
    assert.equal(all['agy · solo'].parentId, undefined);
    assert.equal(all['agy · ambiguous'].parentId, undefined);
    assert.ok(!(await w.call('GET', '/v1/state')).text.includes('SECRET'));

    fs.writeFileSync(path.join(w.dir, 'procs.json'), JSON.stringify(procs.filter((p) => p.pid !== 102)));
    await until(async () => (await byTitle(w))['Fix the login page'].team?.done === 1);
  } finally {
    await w.close();
  }
});

test('200 agents stay small and fast', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    const now = Date.now();
    w.deck.data.sessions = Array.from({ length: 60 }, (_, i) => ({ tool: 'Claude Code', machine: 'Test Mac', id: `L${i}`, file: '/x', cwd: '/x', title: `Lead number ${i} `.padEnd(100, 'x'), doing: 'd'.repeat(300), project: `project-${i % 8}`, at: now, state: 'working' }));
    for (let i = 0; i < 180; i++) subagent(w, `L${i % 20}`, `w${i}`, [using('t', 'Read', { file_path: `/x/${'f'.repeat(80)}.js` })], { description: `Worker ${i} `.padEnd(80, 'y') });
    const state = await until(async () => {
      const r = await w.call('GET', '/v1/state');
      return r.body.agents.length > 60 && r;
    });
    assert.equal(state.body.agents.filter((a) => !a.parentId).length, 60);
    assert.equal(state.body.agents.filter((a) => a.parentId).length, 150);
    assert.equal(state.body.agents.reduce((n, a) => n + (a.team?.total || 0), 0), 180);
    assert.ok(Buffer.byteLength(state.text) < 100 * 1024, `${Buffer.byteLength(state.text)} bytes`);
    await until(async () => (await w.state()) && w.app.scanStats().scans > 1);
    assert.ok(w.app.scanStats().fileCpuMs < 500, `${w.app.scanStats().fileCpuMs} ms of CPU`);
  } finally {
    await w.close();
  }
});

test('busy workers do not keep waking the watch; approvals get through at once', async () => {
  const w = await world({ brain: false, orca: false, timings: { wakeMs: 3000 } });
  try {
    const file = subagent(w, 's1', 'busy', [using('a', 'Read', { file_path: '/x/one.js' })]);
    const first = await until(async () => {
      const s = await w.state();
      return s.agents.some((a) => a.title === 'Task busy') && s;
    });
    const poll = w.call('GET', `/v1/state?since=${first.rev}&wait=1`);
    await sleep(200);
    fs.appendFileSync(file, JSON.stringify(using('b', 'Read', { file_path: '/x/two.js' })) + '\n');
    assert.equal((await poll).body.rev, first.rev, 'a worker step or timestamp alone changes nothing');

    // A real change waits its turn, but not an approval.
    w.deck.data.sessions[1].doing = 'something new';
    await sleep(400);
    const started = Date.now();
    const waiting = w.call('GET', `/v1/state?since=${first.rev}&wait=10`);
    await sleep(100);
    w.deck.emit({ type: 'approval', approval: { id: 'now', at: Date.now(), toolName: 'Bash', sessionId: 's2', project: 'shop', title: 'Run a command', detail: 'x' } });
    assert.equal((await waiting).body.approvals.length, 1);
    assert.ok(Date.now() - started < 1500);
  } finally {
    await w.close();
  }
});

test('no buzz storm: one grouped notice per lead for worker failures, none for finished workers', async () => {
  const w = await world({ brain: false, orca: false });
  const apns = await apnsServer(w);
  try {
    const files = Array.from({ length: 40 }, (_, i) => subagent(w, 's1', `n${i}`, [using('t')]));
    await until(async () => (await w.agent('Fix the login page')).team?.working === 40);
    for (const f of files.slice(0, 20)) fs.appendFileSync(f, JSON.stringify(finishedTurn) + '\n');
    for (const f of files.slice(20, 30)) fs.appendFileSync(f, JSON.stringify(apiError) + '\n');
    await until(() => apns.got.length === 1);
    for (const f of files.slice(30)) fs.appendFileSync(f, JSON.stringify(apiError) + '\n');
    await until(async () => (await w.agent('Fix the login page')).team.failed === 20);
    await sleep(500);
    assert.equal(apns.got.length, 1);
    assert.match(apns.got[0].aps.alert.body, /^\d+ workers? failed$/);
    assert.ok(!/Task n/.test(JSON.stringify(apns.got)));
  } finally {
    apns.close();
    await w.close();
  }
});
