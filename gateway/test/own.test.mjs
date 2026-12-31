import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOwnDeck } from '../own.mjs';
import { createScan, createTree } from '../own-scan.mjs';
import { sleep, until, world } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const at = () => new Date().toISOString();
const add = (file, ...records) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, records.map((r) => JSON.stringify(r) + '\n').join(''));
};
const you = (text, cwd) => ({ type: 'user', uuid: `u-${text}`, timestamp: at(), cwd, message: { content: text } });
const says = (content, stop = 'end_turn') => ({ type: 'assistant', uuid: `a-${Math.random()}`, timestamp: at(), message: { model: 'claude-test-1', content, stop_reason: stop } });
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crew-own-'));
// Runs the permission hook as Claude Code would.
const runHook = (env, event) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(here, '..', 'hook.mjs')], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(event));
  child.on('close', (code) => resolve({ code, out }));
});

test('the list, and only changes are looked at', async () => {
  const home = temp();
  try {
    add(path.join(home, '.claude', 'projects', '-work-app', 'c1.jsonl'), you('fix the login', '/work/app'), says([{ type: 'text', text: 'Fixed it.' }]));
    add(path.join(home, '.claude', 'projects', '-work-app', 'c1', 'subagents', 'w.jsonl'), you('helper', '/work/app'));
    add(path.join(home, '.codex', 'sessions', '2026', '12', '30', 'r.jsonl'), { type: 'session_meta', payload: { id: 'x1', cwd: '/work/shop' } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'bill people' }] } },
      { type: 'event_msg', payload: { type: 'task_started' } });
    const list = await createScan({ home, env: process.env })();
    assert.deepEqual(list.map((s) => [s.tool, s.id, s.title, s.doing, s.state, s.project]).sort(), [
      ['Claude Code', 'c1', 'fix the login', 'Fixed it.', 'waiting', 'app'],
      ['Codex', 'x1', 'bill people', '', 'working', 'shop'],
    ]);

    const tree = createTree(path.join(home, '.claude', 'projects'));
    const old = path.join(home, '.claude', 'projects', '-old', 'o.jsonl');
    add(old, you('long ago', '/x'));
    fs.utimesSync(old, new Date(0), new Date(0));
    assert.equal((await tree()).length, 1);
    const { listed, looked } = tree.counts;
    await tree();
    assert.equal(tree.counts.listed, listed, 'no folder listed again');
    assert.equal(tree.counts.looked - looked, 1, 'only the recent file');
    add(path.join(home, '.claude', 'projects', '-work-app', 'c2.jsonl'), you('new one', '/work/app'));
    assert.equal((await tree()).length, 2);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('send, stop, ask and answer, chat and away', async () => {
  const home = temp();
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
case "$2" in slow) exec sleep 30;; esac
echo '{"type":"system","subtype":"init","session_id":"s9"}'
echo "{\\"type\\":\\"assistant\\",\\"message\\":{\\"content\\":[{\\"type\\":\\"text\\",\\"text\\":\\"run $CREW_RUN\\"}]}}"
echo '{"type":"result","result":"ok","session_id":"s9"}'
`, { mode: 0o755 });
  const deck = createOwnDeck({ home, env: { PATH: '/usr/bin:/bin' }, dir: home }, { machine: 'Test Mac', bins: [bin], freshMs: 0 });
  const events = [];
  const stop = deck.events((e) => events.push(e));
  try {
    assert.equal(events[0].type, 'hello');
    const sent = await deck.send({ machine: 'Test Mac', tool: 'Claude Code', id: 's9', cwd: home, text: 'go' });
    await until(() => events.some((e) => e.type === 'run-end'));
    const items = events.filter((e) => e.type === 'run').map((e) => e.item);
    assert.deepEqual(items.map((i) => i.kind), ['you', 'text', 'done']);
    assert.equal(items[1].text, `run ${sent.run}`);
    const slow = await deck.send({ machine: 'Test Mac', tool: 'Claude Code', id: 's8', cwd: home, text: 'slow' });
    await assert.rejects(deck.send({ tool: 'Claude Code', id: 's8', text: 'again' }), /still answering/);
    await deck.stop({ run: slow.run });
    await until(() => events.filter((e) => e.type === 'run-end').length === 2);
    await assert.rejects(deck.send({ tool: 'Antigravity', id: 'a', text: 'x' }), { status: 409 });

    assert.deepEqual(await deck.request({ tool_name: 'Bash' }), { behavior: null }, 'at the Mac the normal prompt shows');
    assert.deepEqual(await deck.away({ on: true }), { away: true });
    const asked = deck.request({ tool_name: 'AskUserQuestion', tool_input: { questions: [] }, session_id: 's9', cwd: '/work/app' });
    const { approval } = events.find((e) => e.type === 'approval');
    assert.deepEqual([approval.title, approval.project, approval.sessionId], ['It has a question', 'app', 's9']);
    await deck.answer({ id: approval.id, behavior: 'allow', answers: { a: 'b' } });
    assert.deepEqual(await asked, { behavior: 'allow', updatedInput: { questions: [], answers: { a: 'b' } } });
    await assert.rejects(deck.answer({ id: approval.id, behavior: 'deny' }), { status: 409 });
    await deck.away({ on: false });
    assert.equal((await deck.agents()).away, false);

    const file = path.join(home, '.claude', 'projects', '-x', 's1.jsonl');
    add(file, you('hello', '/x'), says([{ type: 'tool_use', id: 't1', name: 'ExitPlanMode', input: {} }], 'tool_use'));
    fs.utimesSync(file, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    const chat = await deck.chat({ file, limit: 10 });
    assert.deepEqual(chat.messages.map((m) => m.role), ['user', 'tool']);
    assert.equal(chat.pending.name, 'ExitPlanMode');
    await assert.rejects(deck.chat({ file: '/etc/hosts' }), { status: 409 });

  } finally {
    stop();
    deck.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the hook steps aside: at the Mac, and when the gateway is down', async () => {
  const dir = temp();
  try {
    const env = { PATH: process.env.PATH, CREW_CONFIG_DIR: dir, CREW_PORT: '1' };
    assert.deepEqual(await runHook(env, { tool_name: 'Bash' }), { code: 0, out: '' });
    fs.writeFileSync(path.join(dir, 'away'), '1');
    fs.writeFileSync(path.join(dir, 'agent-token'), 'x'.repeat(40));
    fs.writeFileSync(path.join(dir, 'cert.pem'), '');
    const started = Date.now();
    assert.deepEqual(await runHook(env, { tool_name: 'Bash' }), { code: 0, out: '' });
    assert.ok(Date.now() - started < 2000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the gateway on its own: list, the hook asks, the owner answers; memory in budget', async () => {
  const w = await world({ brain: false, orca: false, own: true });
  let child;
  try {
    add(path.join(w.home, '.claude', 'projects', '-work-app', 'c1.jsonl'), you('own list', '/work/app'), says([{ type: 'text', text: 'hi' }]));
    const agent = await w.agent('own list');
    assert.equal(agent.state, 'done');
    await w.call('POST', '/v1/away', { body: { on: true } });
    const hook = runHook({ ...w.env, CREW_PORT: String(w.app.port) }, { tool_name: 'Bash', tool_input: { command: 'ls' }, session_id: 'c1', cwd: '/work/app' });
    const approval = await until(async () => (await w.state()).approvals[0]);
    assert.equal(approval.agentId, agent.id);
    assert.equal((await w.call('POST', '/v1/answer', { body: { approval: approval.id, behavior: 'allow' } })).status, 200);
    assert.equal(JSON.parse((await hook).out).hookSpecificOutput.decision.behavior, 'allow');
    assert.equal(w.deck.calls.length, 0, 'Phone Deck was never asked');

    const env = { ...w.env, CREW_CONFIG_DIR: path.join(w.dir, 'own-config') };
    child = spawn(process.execPath, ['--max-semi-space-size=1', path.join(here, '..', 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((r) => child.stdout.once('data', r));
    await sleep(1500);
    const rss = Number(execFileSync('/bin/ps', ['-o', 'rss=', '-p', String(child.pid)]).toString()) / 1024;
    assert.ok(rss < 80, `${rss.toFixed(0)} MB at rest`);
  } finally {
    child?.kill();
    await w.close();
  }
});
