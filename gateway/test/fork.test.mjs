import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudePoint, codexPoint, forkSession, noteFork, readForks } from '../projects/fork.mjs';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crew-fork-'));
const write = (file, records) => fs.writeFileSync(file, records.map((r) => JSON.stringify(r) + '\n').join(''));
const you = (uuid, text) => ({ type: 'user', uuid, message: { content: text } });
const says = (uuid, content) => ({ type: 'assistant', uuid, message: { content } });
const at = (s) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const codex = (s, type, payload) => ({ timestamp: at(s), type, payload });
const turn = (s, id, ask, answer) => [codex(s, 'event_msg', { type: 'task_started', turn_id: id }), codex(s + 1, 'response_item', { type: 'message', role: 'user', content: [{ text: ask }] }),
  codex(s + 2, 'response_item', { type: 'message', role: 'assistant', content: [{ text: answer }] }), codex(s + 3, 'event_msg', { type: 'task_complete' })];

test('the point to fork at, from any row', async () => {
  const dir = temp();
  try {
    const file = path.join(dir, 'c.jsonl');
    write(file, [you('u1', 'one'), says('a1', [{ type: 'text', text: 'first' }]), says('a2', [{ type: 'tool_use', id: 'tool1', name: 'Bash' }]),
      you('u2', 'two'), says('a3', [{ type: 'text', text: 'second' }])]);
    assert.equal(await claudePoint(file, 'a1:0'), 'a1');
    assert.equal(await claudePoint(file, 'tool1'), 'a1', 'never in the middle of a step');
    assert.equal(await claudePoint(file, 'u2'), 'a1');
    assert.equal(await claudePoint(file, 'a3:0'), 'a3');
    await assert.rejects(claudePoint(file, 'u1'), /nothing to keep/);
    await assert.rejects(claudePoint(file, 'gone'), { status: 404 });

    const rollout = path.join(dir, 'r.jsonl');
    write(rollout, [...turn(0, 't1', 'ask', 'yes'), ...turn(10, 't2', 'more', 'sure'), codex(20, 'event_msg', { type: 'task_started', turn_id: 't3' })]);
    assert.equal((await codexPoint(rollout)).lastTurnId, 't2', 'the running turn is left out');
    const mine = `m${Date.parse(at(11))}:4`;
    assert.equal((await codexPoint(rollout, mine)).lastTurnId, 't1', 'before your own message');
    assert.equal((await codexPoint(rollout, `m${Date.parse(at(12))}:4`)).lastTurnId, 't2');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the tools are asked in their own way, and no model', async () => {
  const dir = temp();
  try {
    const claude = path.join(dir, 'claude');
    fs.writeFileSync(claude, `#!/bin/sh\necho "$@" > '${dir}/args'\necho '{"type":"result","is_error":false,"session_id":"new-claude"}'\n`, { mode: 0o755 });
    const file = path.join(dir, 'c.jsonl');
    write(file, [you('u1', 'one'), says('a1', [{ type: 'text', text: 'first' }])]);
    const env = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` };
    assert.deepEqual(await forkSession({ harness: 'claude', cli: { cmd: claude, pre: [] }, sessionId: 'old', cwd: dir, env, file, messageId: 'a1:0' }), { sessionId: 'new-claude' });
    assert.equal(fs.readFileSync(path.join(dir, 'args'), 'utf8').trim(), '-p /context --output-format json --resume old --fork-session --resume-session-at a1');

    const server = path.join(dir, 'codex');
    fs.writeFileSync(server, `#!/usr/bin/env node\nrequire('readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id === 1) console.log(JSON.stringify({ id: 1, result: {} }));\nif (m.id === 2) { require('fs').writeFileSync('${dir}/asked', JSON.stringify(m)); console.log(JSON.stringify({ id: 2, result: { thread: { id: 'new-codex' } } })); } });\n`, { mode: 0o755 });
    const rollout = path.join(dir, 'r.jsonl');
    write(rollout, turn(0, 't1', 'ask', 'yes'));
    const made = await forkSession({ harness: 'codex', cli: { cmd: server, pre: [] }, sessionId: 'old', env, file: rollout });
    assert.equal(made.sessionId, 'new-codex');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'asked'), 'utf8')).params, { threadId: 'old', excludeTurns: true, lastTurnId: 't1' });

    noteFork(dir, 'new-codex', { from: 'agent-1' });
    assert.equal(readForks(dir)['new-codex'].from, 'agent-1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
