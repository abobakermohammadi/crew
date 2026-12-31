import test from 'node:test';
import assert from 'node:assert/strict';
import { toApproval } from '../agents.mjs';
import { modeFlags, defaultMode } from '../projects/modes.mjs';

const tidy = (s) => s;

test('a plan is marked as one, other requests are not', () => {
  assert.equal(toApproval({ id: '1', toolName: 'ExitPlanMode', title: 'Approve the plan', detail: '# Plan' }, { tidy }).plan, true);
  assert.equal(toApproval({ id: '2', toolName: 'Bash', title: 'Run a command', detail: 'ls' }, { tidy }).plan, undefined);
});

test('plan first is a Claude mode and never the default', () => {
  assert.deepEqual(modeFlags('claude', 'plan'), ['--permission-mode', 'plan']);
  assert.notEqual(defaultMode('claude'), 'plan');
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMachine } from '../projects/machine.mjs';
import { createOwnDeck, describe } from '../own.mjs';

test('Ask and Plan survive the first follow-up on a Crew session', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-modes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const machine = createMachine({ dir, home: dir, env: {}, resolveCli: () => null });
  machine.runs.create({ sessionId: 'one', harness: 'codex', mode: 'ask' });
  machine.runs.create({ sessionId: 'two', harness: 'claude', mode: 'plan' });
  assert.deepEqual([machine.modeFor('one'), machine.modeFor('two')], ['ask', 'plan']);
});

test('a cut or invisible command cannot be approved even by an older client', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-ask-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const deck = createOwnDeck({ home: dir, dir, env: {} });
  t.after(() => deck.close());
  let approval;
  deck.events(e => { if (e.approval) approval = e.approval; });
  for (const command of ['echo ' + 'x'.repeat(20000), 'echo \u202eabc', '']) {
    const result = deck.request({ deck_run: 'test', tool_name: 'Bash', tool_input: { command } });
    await assert.rejects(deck.answer({ id: approval.id, behavior: 'allow' }), /cannot be allowed/);
    await deck.answer({ id: approval.id, behavior: 'deny' });
    assert.equal((await result).behavior, 'deny');
  }
});

test('Persian joiners and emoji do not make a request unanswerable', () => {
  const show = (command) => toApproval({ toolName: 'Bash', ...describe('Bash', { command }) }, { tidy });
  assert.equal(show('echo "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \ud83d\udc68\u200d\ud83d\udc69"').truncated, false);
  assert.equal(show('echo \u200bhidden').truncated, true);
});

test('the full web prompt and requested plan permissions reach the owner', () => {
  const prompt = 'x'.repeat(301) + ' final step';
  const web = toApproval({ toolName: 'WebFetch', ...describe('WebFetch', { url: 'https://example.invalid', prompt }) }, { tidy });
  assert.ok(web.detail.includes(prompt) || web.truncated);
  const plan = describe('ExitPlanMode', { plan: 'fix', allowedPrompts: [{ tool: 'Bash', prompt: 'run tests' }] });
  assert.match(plan.detail, /run tests/);
});

test('file approval distinguishes same-named targets and a replacement of every match', () => {
  const show = (file, replace_all) => toApproval({ toolName: 'Edit', ...describe('Edit',
    { file_path: '/project/' + file, old_string: 'red', new_string: 'blue', replace_all }, '/project') }, { tidy });
  const first = show('source/config', false);
  assert.match(first.detail, /source\/config/);
  assert.ok(!first.detail.includes('/project/'));
  assert.notEqual(first.detail, show('test/config', false).detail);
  assert.notEqual(first.detail, show('source/config', true).detail);
  const write = toApproval({ toolName: 'Write', ...describe('Write', { file_path: '/project/test/config', content: 'hello' }, '/project') }, { tidy });
  assert.match(write.detail, /test\/config/);
  const outside = describe('Write', { file_path: '/private/other/config', content: 'hello' }, '/project');
  assert.ok(!outside.truncated && outside.detail.startsWith('Outside the project: "/private/other/config"'));
  assert.equal(describe('Write', { content: 'hello' }, '/project').truncated, true);
});

test('a chat stays on the model it was started with until another is picked', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-model-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const machine = createMachine({ dir, home: dir, env: {}, resolveCli: () => null });
  machine.runs.create({ sessionId: 'one', harness: 'codex', model: 'small', effort: 'low' });
  machine.runs.create({ sessionId: 'two', harness: 'codex' });
  assert.deepEqual(machine.chosenFor('one'), { model: 'small', effort: 'low' });
  assert.deepEqual(machine.chosenFor('two'), {});
  assert.deepEqual(machine.chosenFor('somebody else'), {});
});
