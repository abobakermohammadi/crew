import assert from 'node:assert/strict';
import test from 'node:test';
import { parseOrder } from '../sessions.mjs';
import { parseSwitch } from '../providers/choice.mjs';
import { agyModels, claudeHelpModels, codexModels, createHarnesses } from '../providers/harnesses.mjs';
import { chief, config, fake, gateway, texts } from './helpers.mjs';

test('status, limits, memory and reminders cost no AI call', async () => {
  const { c, claude } = chief();
  for (const text of ["what's running?", 'limits', 'brief', 'help', 'remember I ship on Fridays', 'no, never use emojis', 'forget that', 'undo', 'remind me in 20 min to stretch', 'less of this', 'feed']) await c.say(text);
  assert.equal(claude.calls.length, 0);
  assert.match(texts(await c.say('status')), /dojo \(Claude\): working/);
});

test('a direct order is sent word for word and shown', async () => {
  const { c, g, claude } = chief();
  const messages = await c.say('tell dojo: run the tests again');
  assert.equal(g.sent.length, 1);
  assert.deepEqual([g.sent[0].agent, g.sent[0].text], ['a1', 'run the tests again']);
  assert.match(messages.at(-1).text, /Sent to dojo \(Claude\): "run the tests again"/);
  assert.equal(c.journal().at(-1).text, 'Asked dojo (Claude)');
  assert.equal(claude.calls.length, 0);
});

test('not an order: questions to Chief, unknown names, two matches, voice', async () => {
  assert.equal(parseOrder('tell me to sleep'), null);
  const g = gateway();
  const { c, claude } = chief({ gateway: g });
  await c.say('tell a joke: about cats');
  assert.equal(claude.calls.length, 1);
  g.agents.push({ id: 'a3', tool: 'Codex', project: 'dojo', title: 'other', state: 'done', canSend: true });
  assert.match((await c.say('tell dojo: hi')).at(-1).text, /Which one/);
  await c.say('tell sundial: ship it', { voice: true });
  assert.equal(g.sent.length, 0, 'a transcript only drafts');
  const draft = await c.last();
  await c.actions.run(draft.actions[0].id);
  assert.equal(g.sent[0].text, 'ship it');
  await assert.rejects(c.actions.run(draft.actions[0].id), /not there/);
});

test('the same requestId never sends twice; chat has the gateway shape and long polls', async () => {
  const { c, g } = chief();
  await c.send({ text: 'tell dojo: once', requestId: 'r-12345678' });
  await c.send({ text: 'tell dojo: once', requestId: 'r-12345678' });
  await c.idle();
  assert.equal(g.sent.length, 1);
  const chat = await c.chat({ limit: 30 });
  assert.equal(chat.agent, 'chief');
  assert.ok(chat.messages.every((m) => m.id && ['you', 'agent', 'tool'].includes(m.role) && typeof m.text === 'string'));
  const waiting = c.chat({ since: chat.rev, wait: 5000 });
  await c.send({ text: 'help' });
  assert.notEqual((await waiting).rev, chat.rev);
  assert.equal(c.agent().canSend, true);
});

test('switching harness, model and effort: chat, one message, project', async () => {
  const claude = fake('claude', 'c'), codex = fake('codex', 'x');
  const codexList = JSON.stringify({ models: [{ slug: 'gpt-9-sol', display_name: 'GPT-9 Sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] }] });
  const help = "  --effort <level>  Effort (low, medium, high)\n  --model <model>  alias ('opus', or 'sonnet')\n  --name x";
  const exec = async (command, args) => ({ ok: true, out: command === 'codex' && args[0] === 'debug' ? codexList : command === 'claude' && args[0] === '--help' ? help : '{}' });
  const { c } = chief({ providers: [claude, codex], exec, find: (n) => (n === 'agy' || n === 'orca' ? null : n) });
  await c.say('use codex');
  await c.say('how are things with boats');
  assert.equal(codex.calls.length, 1);
  await c.say('use opus high for this one');
  await c.say('think about boats');
  assert.deepEqual([claude.calls[0].model, claude.calls[0].effort], ['opus', 'high']);
  await c.say('and again about boats');
  assert.equal(codex.calls.length, 2, 'the one-off is gone');
  await c.say('use claude for sundial');
  await c.say('what about sundial pricing');
  assert.equal(claude.calls.length, 2);
  assert.deepEqual(c.projectChoice('sundial'), { harness: 'claude' });
  assert.match((await c.say('/model')).at(-1).text, /claude code: opus, sonnet\ncodex: gpt-9-sol\nantigravity \(Not installed\.\)/);
  assert.equal(parseSwitch('use codex to fix the login bug', await c.listHarnesses()), null);
  assert.equal(parseSwitch('use agy').harness, 'antigravity');
  c.config({ harness: 'codex', model: 'gpt-9-sol', effort: 'high', scope: 'chat' });
  await c.say('boats');
  assert.deepEqual([codex.calls.at(-1).model, codex.calls.at(-1).effort], ['gpt-9-sol', 'high']);
  assert.equal(c.agent().model, 'gpt-9-sol');
});

test('harness lists come from what the CLIs print', async () => {
  assert.deepEqual(agyModels('gemini-x-high\tGemini X (High)\ngemini-x-low\tGemini X (Low)\norch\tOrchestrator\nFetching available models...'), [
    { id: 'gemini-x', name: 'Gemini X', efforts: ['low', 'high'] }, { id: 'orch', name: 'Orchestrator', efforts: [] }]);
  assert.deepEqual(codexModels({ models: [{ slug: 'a', visibility: 'hide' }, { slug: 'b', visibility: 'list', default_reasoning_level: 'low', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'persistent' }] }] }),
    [{ id: 'b', name: 'b', efforts: ['low'], effort: 'low' }]);
  assert.deepEqual(claudeHelpModels("  --effort <level>  x (low, max)\n  --model <model>  (e.g. 'fable' or 'opus')\n  -n, --name").map((m) => m.id), ['fable', 'opus']);
  const h = createHarnesses({ config: config({ api: { key: 'k', model: 'm1' } }), find: () => null, exec: async () => ({ ok: false, out: '' }) });
  const list = await h.list({ resting: { claude: Date.now() + 1000 } });
  assert.deepEqual(list.map((x) => [x.id, x.ready]), [['claude', false], ['codex', false], ['antigravity', false], ['api', false]]);
  assert.ok(list[0].restingUntil);
});

test('a thrown error never leaks its text', async () => {
  const { c } = chief({ providers: [fake('claude', () => { throw new TypeError('boom /Users/x/private'); })] });
  await c.say('hello my friend');
  assert.equal((await c.last()).text, 'Something broke on my side. Try that again.');
});
