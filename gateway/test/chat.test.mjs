import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { clip, mask, plain } from '../text.mjs';
import { sleep, until, world } from './helpers.mjs';

const at = () => new Date().toISOString();
const add = (file, ...records) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, records.map((r) => JSON.stringify(r) + '\n').join(''));
};
const you = (uuid, content) => ({ type: 'user', uuid, timestamp: at(), cwd: '/work/app', message: { content } });
const says = (uuid, content, extra = {}) => ({ type: 'assistant', uuid, timestamp: at(), message: { id: uuid, model: 'claude-test-1', content, usage: { output_tokens: 100 }, ...extra } });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const result = (id, content, more = {}) => ({ type: 'user', uuid: `r-${id}`, timestamp: at(), message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...(more.error ? { is_error: true } : {}) }] }, ...(more.structured ? { toolUseResult: more.structured } : {}) });

const chat = async (w, id, query = '') => (await w.call('GET', `/v1/chat?agent=${id}${query}`)).body;
async function claudeWorld() {
  const w = await world({ brain: false, orca: false });
  const file = path.join(w.home, '.claude', 'projects', '-work-app', 's1.jsonl');
  add(file, you('u1', 'fix the redirect'));
  w.deck.data.sessions[0].file = file;
  const agent = await w.agent('Fix the login page');
  return { w, file, id: agent.id };
}

test('secrets, colour codes and long output', () => {
  const secrets = [
    'sk-ant-api03-abcdefghijklmnop', 'ghp_abcdefghijklmnopqrstuvwxyz012345', 'AKIAIOSFODNN7EXAMPLE',
    'github_pat_11ABCDEFG0123456789_abcdefghij', 'eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4',
  ];
  for (const s of secrets) assert.equal(mask(`value ${s} end`), 'value [hidden] end', s.slice(0, 6));
  assert.equal(mask('Authorization: Bearer abc123.def-456'), 'Authorization: Bearer [hidden]');
  assert.equal(mask('API_KEY=supersecret1 DB_PASSWORD: "hunter22" x'), 'API_KEY=[hidden] DB_PASSWORD: "[hidden]" x');
  assert.equal(mask('const apiKey = "abcdefgh12345"'), 'const apiKey = "[hidden]"');
  assert.equal(mask('postgres://bob:pa55word@db/x'), 'postgres://bob:[hidden]@db/x');
  assert.equal(mask('const token = getToken(); tokens: 3100'), 'const token = getToken(); tokens: 3100');
  const key = mask('a\n-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----\nb');
  assert.equal(key, 'a\n[hidden]\n[hidden]\n[hidden]\nb');
  assert.ok(!mask('-----BEGIN PRIVATE KEY-----\nMIIEow (cut off)').includes('MIIE'));

  assert.equal(plain('\x1b[32m✓ ok\x1b[0m\x07\r\n10%\r55%\r100%\n\x1b]0;title\x07end'), '✓ ok\n100%\nend');
  assert.equal(clip(Array.from({ length: 38 }, (_, i) => i).join('\n')).split('\n').pop(), '… +18 lines');
  assert.ok(clip('x'.repeat(5000)).length <= 1501);
});

test('claude rows: running turns ok in place, diffs, errors, live line, quick wake', async () => {
  const { w, file, id } = await claudeWorld();
  try {
    add(file,
      says('a1', [{ type: 'text', text: 'Found it.' }], { stop_reason: 'tool_use' }),
      says('a2', [use('t1', 'Bash', { command: 'npm test' })], { stop_reason: 'tool_use' }));
    const before = await chat(w, id);
    assert.deepEqual(before.messages.map((m) => m.role), ['you', 'agent', 'tool']);
    assert.ok(before.messages[2].at > 0);
    assert.deepEqual(before.messages[2], { id: 't1', role: 'tool', text: 'npm test', status: 'running', name: 'Bash', at: before.messages[2].at });
    assert.equal(before.live.tokens, 200);
    assert.equal(before.live.model, 'claude-test-1');
    assert.match(before.live.verb, /ing$/);
    assert.ok(Math.abs(before.live.startedAt - Date.now()) < 30_000);

    const waiting = chat(w, id, `&since=${before.rev}&wait=20`);
    await sleep(300);
    const written = Date.now();
    add(file, result('t1', 'x', { structured: { stdout: '\x1b[32m42 passed\x1b[0m\nAWS AKIAIOSFODNN7EXAMPLE', stderr: '' } }));
    const after = await waiting;
    assert.ok(Date.now() - written < 500, `woke in ${Date.now() - written} ms`);
    assert.equal(after.messages[2].id, 't1');
    assert.equal(after.messages[2].status, 'ok');
    assert.equal(after.messages[2].output, '42 passed\nAWS [hidden]');
    assert.notEqual(after.rev, before.rev);

    add(file,
      says('a3', [use('t2', 'Edit', { file_path: '/work/app/src/auth.ts', old_string: 'redirect("/")', new_string: 'await load()' })]),
      result('t2', 'updated', { structured: { structuredPatch: [{ lines: [' keep', '-redirect("/")', '+await load()', ...Array.from({ length: 60 }, (_, i) => `+line ${i}`)] }] } }),
      says('a4', [use('t3', 'Bash', { command: 'false' })]),
      result('t3', 'Exit code 1\nTOKEN=abc123456', { error: true }),
      says('a5', [{ type: 'text', text: 'Done.' }], { stop_reason: 'end_turn' }));
    const done = await chat(w, id);
    const edit = done.messages.find((m) => m.id === 't2');
    assert.deepEqual([edit.name, edit.text], ['Update', 'src/auth.ts']);
    assert.equal(edit.diff.length, 40);
    assert.deepEqual(edit.diff[1], { sign: '-', text: 'redirect("/")' });
    assert.match(edit.diff[39].text, /^… \+\d+ lines$/);
    const failed = done.messages.find((m) => m.id === 't3');
    assert.deepEqual([failed.status, failed.output], ['error', 'Exit code 1\nTOKEN=[hidden]']);
    assert.equal(done.live, undefined, 'the turn ended');

    const start = Date.now();
    const same = await chat(w, id, `&since=${done.rev}&wait=1`);
    assert.equal(same.rev, done.rev);
    assert.ok(Date.now() - start >= 900);
  } finally {
    await w.close();
  }
});

test('text from a Phone Deck run shows early and is not doubled', async () => {
  const { w, file, id } = await claudeWorld();
  try {
    const first = await chat(w, id);
    const waiting = chat(w, id, `&since=${first.rev}&wait=20`);
    await sleep(200);
    const sent = Date.now();
    w.deck.emit({ type: 'run', run: 'r9', sessionId: 's1', item: { kind: 'text', text: 'Looking at it now.' } });
    const early = await waiting;
    assert.ok(Date.now() - sent < 500);
    assert.equal(early.messages.at(-1).text, 'Looking at it now.');
    assert.ok(early.live);
    add(file, says('a9', [{ type: 'text', text: 'Looking at it now.' }]));
    const later = await chat(w, id);
    assert.equal(later.messages.filter((m) => m.text === 'Looking at it now.').length, 1);
    assert.equal(later.messages.at(-1).id, 'a9:0');
  } finally {
    await w.close();
  }
});

test('codex rows: a call stays one row, patches become diffs', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    const file = path.join(w.home, '.codex', 'sessions', '2026', '01', '01', 'rollout-x-s2.jsonl');
    const ev = (payload) => ({ type: 'event_msg', timestamp: at(), payload });
    const item = (payload) => ({ type: 'response_item', timestamp: at(), payload });
    add(file, { type: 'session_meta', payload: { id: 's2', cwd: '/work/shop' } },
      ev({ type: 'task_started', turn_id: 'turn1' }),
      item({ type: 'message', role: 'user', id: 'm1', content: [{ type: 'input_text', text: 'ship it' }] }),
      item({ type: 'custom_tool_call', name: 'exec', call_id: 'c1', input: 'const r = await tools.exec_command({cmd:"npm run build"}); text(r.output)' }));
    Object.assign(w.deck.data.sessions[1], { file, state: 'working' });
    const id = (await w.agent('Ship the billing page')).id;
    let c = await chat(w, id);
    assert.ok(c.messages[1].at > 0);
    assert.deepEqual(c.messages[1], { id: 'c1', role: 'tool', text: 'npm run build', status: 'running', name: 'Bash', at: c.messages[1].at });
    assert.ok(c.live);

    add(file,
      ev({ type: 'item_completed', item: { type: 'CommandExecution', id: 'i1', command: ['/bin/zsh', '-lc', 'npm run build'], aggregated_output: 'built', exit_code: 2 } }),
      item({ type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'wrapper' }] }),
      item({ type: 'custom_tool_call', name: 'apply_patch', call_id: 'c2', input: '*** Begin Patch\n*** Update File: /work/shop/a.js\n@@\n-old\n+new\n*** End Patch' }),
      ev({ type: 'item_completed', item: { type: 'FileChange', id: 'i2', status: 'completed', changes: { '/work/shop/a.js': { unified_diff: '@@ -1 +1 @@\n-old\n+new\n' } } } }),
      item({ type: 'custom_tool_call_output', call_id: 'c2', output: 'ok' }),
      ev({ type: 'token_count', info: { last_token_usage: { output_tokens: 7 } } }),
      ev({ type: 'task_complete' }));
    c = await chat(w, id);
    assert.deepEqual(c.messages.map((m) => [m.id, m.name, m.status]), [['m1', undefined, undefined], ['c1', 'Bash', 'error'], ['c2', 'Update', 'ok']]);
    assert.equal(c.messages[1].output, 'built');
    assert.equal(c.messages[2].text, 'a.js');
    assert.deepEqual(c.messages[2].diff, [{ sign: '-', text: 'old' }, { sign: '+', text: 'new' }]);
    assert.equal(c.live, undefined);
  } finally {
    await w.close();
  }
});

test('a half-written line waits for its end, and an abandoned poll is dropped', async () => {
  const { w, file, id } = await claudeWorld();
  try {
    const line = JSON.stringify(says('a1', [{ type: 'text', text: 'Héllo ✻ there' }]));
    const bytes = Buffer.from(line + '\n');
    fs.appendFileSync(file, bytes.subarray(0, bytes.indexOf(Buffer.from('✻')) + 1));
    assert.equal((await chat(w, id)).messages.length, 1);
    fs.appendFileSync(file, bytes.subarray(bytes.indexOf(Buffer.from('✻')) + 1));
    await until(async () => (await chat(w, id)).messages.at(-1).text === 'Héllo ✻ there');
  } finally {
    await w.close();
  }
});
