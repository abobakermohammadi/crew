import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSpace } from '../space.mjs';
import { world } from './helpers.mjs';

const usage = (sent, out) => ({ input_tokens: 2, cache_read_input_tokens: sent - 2, cache_creation_input_tokens: 0, output_tokens: out });
const you = (content, more = {}) => ({ type: 'user', message: { role: 'user', content }, ...more });
const says = (content, sent, out = 100, more = {}) => ({ type: 'assistant', message: { model: 'claude-test-1', content, usage: usage(sent, out) }, ...more });
const result = (text) => you([{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text }, { type: 'image', source: { data: 'A'.repeat(100_000) } }] }]);
const add = (file, ...records) => fs.appendFileSync(file, records.map((r) => JSON.stringify(r) + '\n').join(''));
const sum = (parts) => parts.reduce((a, p) => a + p.tokens, 0);
const by = (parts) => Object.fromEntries(parts.map((p) => [p.name, p.tokens]));

function alone(more = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-space-'));
  const file = path.join(dir, 'chat.jsonl');
  fs.writeFileSync(file, '');
  const space = createSpace({ home: dir, dir, env: { CREW_METERS: 'off' }, contextOf: () => null, ...more });
  return { dir, file, space, ask: () => space.space({ tool: 'Claude Code' }, file), close: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('parts add up to the total, through sub-agents, growth and a compaction', async () => {
  const t = alone();
  try {
    add(t.file, you('a'.repeat(4000)), says([{ type: 'text', text: 'b'.repeat(400) }, { type: 'tool_use', id: 't', name: 'Read', input: { file_path: '/x' } }], 21_000),
      result('c'.repeat(8000)), says([{ type: 'text', text: 'done' }], 25_000, 200));
    const first = await t.ask();
    assert.equal(first.total, 25_200);
    assert.equal(sum(first.parts), first.total);
    assert.equal(by(first.parts).Setup, 20_000);
    assert.ok(by(first.parts)['Files and commands'] > by(first.parts)['Your messages']);
    assert.equal(first.estimated, true);

    // A helper's records and a half-written line change nothing.
    add(t.file, says([{ type: 'text', text: 'z'.repeat(9000) }], 900_000, 5, { isSidechain: true }), you('z'.repeat(9000), { isSidechain: true }));
    fs.appendFileSync(t.file, '{"type":"assistant","message"');
    assert.deepEqual((await t.ask()).parts, first.parts);
    fs.appendFileSync(t.file, ':{}}\n');

    add(t.file, { type: 'system', subtype: 'compact_boundary', compactMetadata: { postTokens: 3000 } });
    assert.deepEqual([(await t.ask()).total, (await t.ask()).parts], [3000, []]);
    add(t.file, you('s'.repeat(12_000), { isCompactSummary: true }), you('<system-reminder>hi</system-reminder>', { isMeta: true }), says([{ type: 'text', text: 'on' }], 24_000, 10));
    const after = await t.ask();
    assert.equal(after.total, 24_010);
    assert.equal(sum(after.parts), after.total);
    assert.equal(by(after.parts).Setup, 21_000);
    assert.ok(after.parts.every((p) => p.tokens > 0));
    assert.equal(by(after.parts)['Your messages'], undefined);
  } finally {
    t.close();
  }
});

test('numbers that do not fit give the total alone; lines longer than a chunk are read', async () => {
  const t = alone();
  try {
    add(t.file, you('a'.repeat(3_000_000)), says([{ type: 'text', text: 'ok' }], 5000));
    assert.deepEqual([(await t.ask()).total, (await t.ask()).parts], [5100, []]);
    fs.writeFileSync(t.file, '');
    add(t.file, you('hi'));
    await assert.rejects(t.ask(), { status: 404 });
  } finally {
    t.close();
  }
});

test('the window: asked once, only when free, dropped when the total is larger', { skip: process.platform === 'win32' }, async () => {
  const t = alone();
  const fake = (cost) => {
    const cli = path.join(t.dir, `claude-${cost}`);
    fs.writeFileSync(cli, `#!/bin/sh\necho "$@" >> '${t.dir}/asked'\necho '{"num_turns":0,"total_cost_usd":${cost},"result":"**Tokens:** 40k / 400k (10%)"}'\n`, { mode: 0o755 });
    return cli;
  };
  const ask = (command, dir = t.dir) => createSpace({ home: dir, dir, env: {}, command }).space({ tool: 'Claude Code' }, t.file);
  try {
    add(t.file, you('hi'), says([], 30_000));
    const cli = fake(0);
    assert.equal((await ask(cli)).max, 400_000);
    assert.equal((await ask(cli)).max, 400_000);
    assert.equal(fs.readFileSync(path.join(t.dir, 'asked'), 'utf8'), '-p /context --output-format json --no-session-persistence --model claude-test-1\n');
    add(t.file, says([], 500_000));
    assert.equal((await ask(cli)).max, undefined);
    fs.rmSync(path.join(t.dir, 'windows.json'));
    add(t.file, says([], 30_000));
    assert.equal((await ask(fake(0.5))).max, undefined);
  } finally {
    t.close();
  }
});

test('GET /v1/chat/space, owner only', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    const file = path.join(w.home, '.claude', 'projects', '-x', 's1.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    add(file, you('fix it'), says([{ type: 'text', text: 'ok' }], 9000));
    w.deck.data.sessions[0].file = file;
    const { id } = await w.agent('Fix the login page');
    const out = (await w.call('GET', `/v1/chat/space?agent=${id}`)).body;
    assert.equal(sum(out.parts), 9100);
    assert.equal((await w.call('GET', `/v1/chat/space?agent=${id}`, { token: 'wrong' })).status, 401);
    assert.equal((await w.call('GET', '/v1/chat/space?agent=nobody')).status, 404);
  } finally {
    await w.close();
  }
});

test('a restart goes on where the counting stopped, and starts over for another file', async () => {
  const t = alone();
  const again = () => createSpace({ home: t.dir, dir: t.dir, env: { CREW_METERS: 'off' }, contextOf: () => null }).space({ tool: 'Claude Code' }, t.file);
  try {
    add(t.file, you('a'.repeat(4000)), says([{ type: 'text', text: 'b'.repeat(400) }], 21_000));
    const first = await t.ask();
    const kept = path.join(t.dir, 'counted.json');
    assert.equal(fs.statSync(kept).mode & 0o777, 0o600);
    assert.ok(!fs.readFileSync(kept, 'utf8').includes('aaaa'));
    // What was counted is not read again: made unreadable, it does not matter.
    const size = fs.statSync(t.file).size;
    const fd = fs.openSync(t.file, 'r+');
    fs.writeSync(fd, 'x'.repeat(size - 1), 0);
    fs.closeSync(fd);
    assert.deepEqual((await again()).parts, first.parts);
    add(t.file, you('c'.repeat(800)), says([{ type: 'text', text: 'ok' }], 22_000));
    assert.equal((await again()).total, 22_100);
    fs.rmSync(t.file);
    fs.writeFileSync(t.file + '.new', '');
    add(t.file + '.new', you('hi'), says([{ type: 'text', text: 'ok' }], 9000));
    fs.renameSync(t.file + '.new', t.file);
    assert.equal((await again()).total, 9100);
  } finally {
    t.close();
  }
});
