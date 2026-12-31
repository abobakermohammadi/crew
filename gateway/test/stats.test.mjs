import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStats, dayOf, modelName } from '../stats.mjs';
import { unnote, unnoteTitle } from '../text.mjs';
import { cleanUsage, mergeSessions } from '../usage.mjs';
import { until, world } from './helpers.mjs';

const put = (file, records) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r)) + '\n').join(''));
};
const noon = (back) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, 12).getTime();
};
const iso = (back) => new Date(noon(back)).toISOString();
const you = (uuid, back, extra = {}) => ({ type: 'user', uuid, sessionId: 'S1', timestamp: iso(back), message: { content: 'SECRETWORDS' }, ...extra });
const said = (uuid, id, back, output, extra = {}) => ({ type: 'assistant', uuid, sessionId: 'S1', timestamp: iso(back), message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: output, cache_read_input_tokens: 99999 } }, ...extra });

test('stats: every token class, copies once, forks skipped, old days from the cache', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-stats-'));
  const dir = path.join(home, 'crew');
  put(path.join(home, '.claude', 'stats-cache.json'), [{
    version: 5, lastComputedDate: dayOf(noon(3)), hourCounts: { 9: 500 },
    modelUsage: { 'claude-sonnet-5-5': { inputTokens: 100, outputTokens: 100, cacheReadInputTokens: 700, cacheCreationInputTokens: 100 } },
    dailyActivity: [{ date: dayOf(noon(3)), messageCount: 7, sessionCount: 2 }, { date: dayOf(noon(40)), messageCount: 3, sessionCount: 1 }],
    dailyModelTokens: [{ date: dayOf(noon(40)), tokensByModel: { 'claude-sonnet-5-5': 1000 } }],
  }]);
  const usage = (input, output, read, write) => ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write });
  const reply = (uuid, id, back, u, extra = {}) => said(uuid, id, back, 0, { requestId: `q-${id}`, message: { id, model: 'claude-opus-5-5', usage: u }, ...extra });
  const file = path.join(home, '.claude', 'projects', '-x', 'a.jsonl');
  put(file, [you('u1', 2), reply('a1', 'm1', 2, usage(10, 100, 1000, 5)), reply('a2', 'm1', 2, usage(10, 150, 1000, 5)), '{"type":"api-request-blob","data":"' + 'x'.repeat(3 * 1024 * 1024) + '"}', 'broken {']);
  put(path.join(home, '.claude', 'projects', '-x', 'resumed.jsonl'), [you('u1', 2), reply('a1', 'm1', 2, usage(10, 100, 1000, 5)), you('u2', 1)]);
  put(path.join(home, '.claude', 'projects', '-x', 'a', 'subagents', 'agent-1.jsonl'), [reply('s1', 'm9', 1, usage(1, 40, 0, 0), { isSidechain: true })]);

  const count = (at, last, total) => ({ type: 'event_msg', timestamp: at, payload: { type: 'token_count', info: { last_token_usage: last, total_token_usage: total } } });
  const t = (input, cached, output) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output });
  const head = (id, extra = {}) => [{ type: 'session_meta', timestamp: iso(0), payload: { id, ...extra } }, { type: 'turn_context', payload: { model: 'gpt-6.2-sol' } }];
  const turn = [{ type: 'response_item', timestamp: iso(0), payload: { type: 'message', role: 'user', id: 'cm1' } }, count(iso(0), t(500, 400, 20), t(500, 400, 20))];
  const codex = (name, records, folder = 'sessions/2026/01/01') => put(path.join(home, '.codex', folder, `rollout-${name}.jsonl`), records);
  codex('a', [...head('C1'), ...turn, count(iso(0), t(500, 400, 20), t(500, 400, 20))]); // a repeated snapshot
  codex('a-archived', [...head('C1'), ...turn], 'archived_sessions');
  codex('fork', [...head('C2', { forked_from_id: 'C1' }), count(iso(0), t(500, 400, 20), t(500, 400, 20)), count(new Date(noon(0) + 9000).toISOString(), t(30, 0, 3), t(530, 400, 23))]);
  codex('other', [...head('C3'), count(iso(0), t(500, 400, 20), t(500, 400, 20))]); // the same numbers in another session are another turn

  const pc = { [dayOf(noon(1))]: { aaaaaaaaaaa: { m: 2, k: { 'claude|claude-haiku-5-5': [1, 2, 3, 4] } } } };
  const stats = createStats({ home, dir, pauseMs: 0, machines: () => [{ name: 'PC', usage: pc }] });
  assert.equal(stats.read('all').building, true, 'answers before it has counted');
  await stats.settled();
  const all = stats.read('all');
  const by = Object.fromEntries(all.models.map((m) => [m.name, m.tokens]));
  assert.deepEqual(by, { 'Opus 5.5': 10 + 150 + 1000 + 5 + 41, 'Sonnet 5.5': 1000, 'GPT-6.2 Sol': 520 + 33 + 520, 'Haiku 5.5': 10 });
  assert.equal(all.tokens, 1206 + 1000 + 1073 + 10);
  assert.deepEqual(all.breakdown, { input: 11 + 100 + 100 + 30 + 100 + 1, output: 190 + 100 + 43 + 2, cacheRead: 1000 + 700 + 800 + 3, cacheWrite: 5 + 100 + 4 });
  assert.deepEqual(all.machines.map((m) => m.tokens), [all.tokens - 10, 10]);
  assert.equal(all.machines[1].name, 'PC');
  assert.deepEqual(all.missing, ['cloud']);
  // cache 7 + 3, then u1, a1, a2, u2, one Codex message and two on the PC
  assert.equal(all.messages, 17);
  assert.equal(stats.read('90d').tokens, all.tokens);
  assert.equal(stats.read('30d').tokens, all.tokens - 1000);
  assert.equal(all.days.length, 182);

  for (const name of fs.readdirSync(path.join(dir, 'stats'))) {
    const at = path.join(dir, 'stats', name);
    assert.equal(fs.statSync(at).mode & 0o777, 0o600);
    assert.ok(!/SECRETWORDS|"u1"|"S1"|cm1/.test(fs.readFileSync(at, 'utf8')));
  }
  // A new gateway reads the day files at once, only reads what was appended, and remembers the PC while it is off.
  put(file, [you('u3', 0)]);
  const again = createStats({ home, dir, pauseMs: 0 });
  assert.equal(again.read('all').messages, 17);
  await again.settled();
  assert.equal(again.read('all').messages, 18);
  assert.equal(modelName('anthropic/claude-haiku-5-5-20261001'), 'Haiku 5.5');
  fs.rmSync(home, { recursive: true, force: true });
});

test('a session on two computers is counted once', () => {
  const mac = { s: { m: 2, k: { 'claude|x': [1, 10, 0, 0] } } };
  const pc = { s: { m: 3, k: { 'claude|x': [1, 15, 0, 0] } }, t: { m: 1, k: { 'codex|y': [1, 1, 1, 1] } } };
  assert.deepEqual(mergeSessions(mac, pc), { s: { m: 3, k: { 'claude|x': [1, 15, 0, 0] } }, t: pc.t });
  assert.deepEqual(cleanUsage({ '2026-01-01': { 'bad id': { m: 1 }, abcdefgh123: { m: 2, k: { 'claude|ok': [1, 2, 3, 4], 'x|y': [1, 1, 1, 1], 'codex|z': 'no' } } }, junk: 1 }),
    { '2026-01-01': { abcdefgh123: { m: 2, k: { 'claude|ok': [1, 2, 3, 4] } } } });
});

test('what Crew added to a task is not shown as the person\'s words', () => {
  const note = '\n\n(You are in your own git worktree on branch crew/fix-1. Commit here only; do not push, merge or switch branches.)';
  assert.equal(unnote(`Fix the login${note}`), 'Fix the login');
  for (const cut of ['Fix it (You are in your own git worktree on branch crew/fi…', 'Fix it (You are in your own git…', 'Fix it (You are in…', 'Fix it (You are in your own git worktree on branch crew/x. Commit here']) {
    assert.equal(unnoteTitle(cut), 'Fix it', cut);
  }
  assert.equal(unnoteTitle('Check (you are in charge)'), 'Check (you are in charge)');
  assert.equal(unnote('Say (You are in a hurry)'), 'Say (You are in a hurry)');
});

test('todos: the list as Claude or Codex last had it, masked', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    const file = path.join(w.home, '.claude', 'projects', '-x', 's1.jsonl');
    const use = (id, name, input) => ({ type: 'assistant', uuid: id, timestamp: iso(0), message: { content: [{ type: 'tool_use', id, name, input }] } });
    const got = (id, result) => ({ type: 'user', uuid: `r${id}`, timestamp: iso(0), toolUseResult: result, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
    put(file, [use('1', 'TodoWrite', { todos: [{ content: 'Old list', status: 'completed' }] })]);
    w.deck.data.sessions[0].file = file;
    put(file, [{ type: 'user', uuid: 'n', timestamp: iso(0), message: { content: 'do it\n\n(You are in your own git worktree on branch crew/x-1. Commit here only; do not push, merge or switch branches.)' } }]);
    w.deck.data.sessions[0].title = 'do it (You are in your own git worktree on branch crew/x-1…';
    const a = await w.agent('do it');
    assert.equal((await w.call('GET', `/v1/chat?agent=${a.id}`)).body.messages.find((m) => m.role === 'you').text, 'do it');
    const read = async (id) => (await w.call('GET', `/v1/todos?agent=${id}`)).body;
    assert.deepEqual((await read(a.id)).items, [{ id: '1', text: 'Old list', state: 'done' }]);
    put(file, [
      use('2', 'TodoWrite', { todos: [{ content: 'Set TOKEN=abcdef123456', status: 'in_progress' }] }),
      use('3', 'TaskCreate', { subject: 'Write tests' }), got('3', { task: { id: '7' } }),
      use('4', 'TaskUpdate', { taskId: '7', status: 'in_progress' }),
    ]);
    const l = await read(a.id);
    assert.deepEqual(l.items, [{ id: '1', text: 'Set TOKEN=[hidden]', state: 'doing' }, { id: '7', text: 'Write tests', state: 'doing' }]);
    assert.ok(l.at > 0);

    const rollout = path.join(w.home, '.codex', 'sessions', '2026', '01', '01', 'rollout-x-s2.jsonl');
    put(rollout, [{ type: 'session_meta', payload: { id: 's2' } }, { type: 'response_item', timestamp: iso(0), payload: { type: 'function_call', name: 'update_plan', call_id: 'p', arguments: JSON.stringify({ plan: [{ step: 'Look', status: 'completed' }, { step: 'Fix', status: 'pending' }] }) } }]);
    w.deck.data.sessions[1].file = rollout;
    const b = await w.agent('Ship the billing page');
    await until(async () => (await read(b.id)).items.length);
    assert.deepEqual((await read(b.id)).items.map((x) => [x.text, x.state]), [['Look', 'done'], ['Fix', 'todo']]);
    put(rollout, [{ type: 'response_item', timestamp: iso(0), payload: { type: 'custom_tool_call', name: 'exec', call_id: 'q', input: 'await tools.update_plan({plan:[{step:"Ship it",status:"in_progress"}]})' } }]);
    assert.deepEqual((await read(b.id)).items.map((x) => [x.text, x.state]), [['Ship it', 'doing']]);
    const other = (await w.state()).agents.find((x) => x.tool === 'Orca' || x.tool === 'Antigravity');
    assert.deepEqual((await read(other.id)).items, []);
    assert.equal((await w.call('GET', '/v1/stats?range=7d', { token: w.app.config.agentToken })).status, 401);
    assert.equal((await w.call('GET', '/v1/stats?range=junk')).body.range, 'all');
  } finally {
    await w.close();
  }
});
