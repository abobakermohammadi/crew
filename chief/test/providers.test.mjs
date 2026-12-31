import assert from 'node:assert/strict';
import test from 'node:test';
import { createProviders } from '../providers/index.mjs';
import { classify, resetTime, ProviderError } from '../providers/limits.mjs';
import { createClaude } from '../providers/claude.mjs';
import { createCodex } from '../providers/codex.mjs';
import { createAgy } from '../providers/agy.mjs';
import { createApi } from '../providers/api.mjs';
import { createLedger } from '../providers/ledger.mjs';
import { chief, config, fake, fakeSpawn, texts } from './helpers.mjs';

const NOW = new Date(2026, 9, 5, 14, 0).getTime();
const req = { system: 'S', prompt: 'P' };

test('reset times are read from the ways accounts say them', () => {
  const at = (s) => new Date(resetTime(s, NOW));
  assert.equal(at("You've hit your session limit · resets 6pm (Europe/Berlin)").getHours(), 18);
  assert.equal(at("You've hit your weekly limit · resets Oct 9, 5pm").getDate(), 9);
  assert.equal(resetTime(`Claude AI usage limit reached|${NOW / 1000 + 3600}`, NOW), NOW + 3600_000);
  assert.equal(resetTime("You've hit your usage limit. Try again in 3 days 2 hours 5 minutes.", NOW), NOW + (74 * 60 + 5) * 60_000);
  assert.equal(resetTime('You will regain access on 2026-10-07 at 00:00 UTC.', NOW), Date.parse('2026-10-07T00:00:00Z'));
  assert.equal(resetTime('something else broke', NOW), null);
});

test('errors are sorted by kind', () => {
  assert.equal(classify('Claude usage limit reached').kind, 'limit');
  assert.equal(classify('Not logged in · Please run /login').kind, 'auth');
  assert.equal(classify('Overloaded', { status: 529 }).kind, 'busy');
  assert.equal(classify('x', { status: 429, retryAfter: '30', now: NOW }).until, NOW + 30_000);
});

test('claude: safe flags, no API key in its environment, prompt on stdin, answer parsed', async () => {
  const s = fakeSpawn([
    { type: 'stream_event', event: { delta: { type: 'text_delta', text: 'he' } } },
    { type: 'result', subtype: 'success', is_error: false, result: 'hey. usage limit reached', usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 7 } },
  ]);
  const conf = config();
  conf.env = { HOME: '/h', PATH: '/p', USER: 'u', ANTHROPIC_API_KEY: 'sk-nope', OPENAI_API_KEY: 'sk-nope' };
  const out = await createClaude({ config: conf, spawnImpl: s.spawnImpl }).ask({ system: 'S', prompt: 'the question', effort: 'max', model: 'sonnet' });
  // An answer that merely talks about limits is an answer, not a limit.
  assert.equal(out.text, 'hey. usage limit reached');
  assert.equal(out.usage.cacheRead, 7);
  const { args, options, input } = s.calls[0];
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
  assert.equal(args[args.indexOf('--effort') + 1], 'max');
  for (const flag of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence']) assert.ok(args.includes(flag));
  assert.ok(!args.some((a) => /dangerously|bypass/.test(a)));
  assert.ok(!args.includes('the question'));
  assert.ok(input.includes('the question'));
  assert.equal(options.shell, false);
  assert.ok(!('ANTHROPIC_API_KEY' in options.env) && !('OPENAI_API_KEY' in options.env));
});

test('claude: a rejected rate limit event gives the reset time', async () => {
  const s = fakeSpawn([
    { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: NOW / 1000 + 600, rateLimitType: 'five_hour' } },
    { type: 'result', subtype: 'success', is_error: true, result: "You've hit your session limit" },
  ], { code: 1 });
  await assert.rejects(createClaude({ config: config(), spawnImpl: s.spawnImpl, now: () => NOW }).ask(req), (e) => e.kind === 'limit' && e.until === NOW + 600_000);
});

test('codex: read-only, tools off, user config ignored; answer and limit parsed', async () => {
  const ok = fakeSpawn([{ type: 'item.completed', item: { type: 'agent_message', text: 'yo' } }, { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 3 } }]);
  const out = await createCodex({ config: config(), spawnImpl: ok.spawnImpl }).ask(req);
  assert.deepEqual([out.text, out.usage.input, out.usage.cacheRead], ['yo', 60, 40]);
  const { args, input } = ok.calls[0];
  for (const flag of ['--ignore-user-config', '--ephemeral', 'read-only', 'shell_tool']) assert.ok(args.includes(flag), flag);
  assert.ok(!args.some((a) => /dangerously|bypass|full-access/.test(a)));
  assert.equal(args.at(-1), '-');
  assert.ok(input.includes('P'));

  const said = "You've hit your usage limit. Try again in 2 hours.";
  const bad = fakeSpawn([{ type: 'error', message: said }, { type: 'turn.failed', error: { message: said } }], { code: 1 });
  await assert.rejects(createCodex({ config: config(), spawnImpl: bad.spawnImpl, now: () => NOW }).ask(req), (e) => e.kind === 'limit' && e.until === NOW + 7200_000);
});

test('codex: the out-of-credits answer seen on the real CLI counts as a limit', async () => {
  const said = 'Your workspace is out of credits. Add credits to continue. ';
  const s = fakeSpawn([{ type: 'thread.started' }, { type: 'turn.started' }, { type: 'error', message: said }, { type: 'turn.failed', error: { message: said } }], { code: 1 });
  await assert.rejects(createCodex({ config: config(), spawnImpl: s.spawnImpl }).ask(req), (e) => e.kind === 'limit');
});

test('claude: a nearly full window is a warning, not a failure', async () => {
  const s = fakeSpawn([
    { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1, rateLimitType: 'five_hour', unifiedWindows: { seven_day: { utilization: 0.93, resetsAt: NOW / 1000 } } } },
    { type: 'result', subtype: 'success', is_error: false, result: 'ok' },
  ]);
  const out = await createClaude({ config: config(), spawnImpl: s.spawnImpl }).ask(req);
  assert.deepEqual([out.warning.type, out.warning.until], ['seven_day', NOW]);
});

test('antigravity: deny rules, stdin prompt, result parsed, errors thrown', async () => {
  const ok = fakeSpawn([{ event: 'init' }, { event: 'result', result: { status: 'SUCCESS', response: 'hi', usage: { input_tokens: 4, output_tokens: 1, thinking_tokens: 2 } } }]);
  const out = await createAgy({ config: config(), spawnImpl: ok.spawnImpl }).ask(req);
  assert.deepEqual([out.text, out.usage.output], ['hi', 3]);
  const { args, input } = ok.calls[0];
  assert.ok(JSON.parse(args[args.indexOf('--settings') + 1]).permissions.deny.includes('command(*)'));
  assert.ok(!args.some((a) => /dangerously/.test(a)));
  assert.equal(JSON.parse(input).event, 'user');
  const bad = fakeSpawn([{ event: 'result', result: { status: 'ERROR', response: '', error: 'RESOURCE_EXHAUSTED: quota exceeded' } }]);
  await assert.rejects(createAgy({ config: config(), spawnImpl: bad.spawnImpl }).ask(req), (e) => e.kind === 'limit');
});

test('Claude limit with no API: Codex takes over, the conversation goes on, and Claude returns after its reset', async () => {
  let time = NOW;
  const claude = fake('claude', 'from claude');
  const codex = fake('codex', 'from codex');
  const { c } = chief({ providers: [claude, codex], now: () => time });
  await c.say('my favorite fruit is banana, chat with me');
  claude.say = new ProviderError('limit', 'limit', NOW + 3600_000);
  const after = await c.say('and what did I just say?');
  assert.ok(texts(after).includes('from codex'));
  assert.match(texts(after), /Claude is resting till 15:00, Codex took over/);
  assert.ok(codex.calls[0].prompt.includes('banana'), 'the earlier turn travels with us');
  await c.say('one more');
  assert.equal(claude.calls.length, 2, 'a resting account is not tried');
  time = NOW + 2 * 3600_000;
  claude.say = 'from claude';
  assert.match(texts(await c.say('back?')), /Claude is back/);
});

test('every account resting gives one plain sentence with a time', async () => {
  const { c } = chief({ providers: [fake('claude', new ProviderError('limit', 'x')), fake('codex', new ProviderError('limit', 'y'))] });
  await c.say('hello there friend');
  assert.match((await c.last()).text, /Claude is resting till .*Codex is resting till .*try again at/);
});

const sse = (events) => ({ ok: true, body: (async function* () {
  for (const e of events) yield new TextEncoder().encode(`data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`);
})() });

test('API: off without key and cap; used only when in the order; cap is a hard stop', async () => {
  const none = config();
  assert.equal(createApi({ config: none, ledger: createLedger(none) }).enabled(), false);
  assert.equal(config({ api: { key: 'k' } }).monthlyCapUsd, 0);
  assert.equal(config({ api: { key: 'k', url: 'http://evil.example/v1' }, monthlyCapUsd: 5 }).api, null);
  assert.deepEqual(none.order, ['claude', 'codex', 'antigravity']);
  assert.deepEqual(config({ order: ['agy', 'claude'] }).order, ['antigravity', 'claude']);

  const conf = config({ api: { key: 'test-key' }, monthlyCapUsd: 0.05, order: ['api', 'codex'] });
  const ledger = createLedger(conf);
  let fetched = 0;
  const api = createApi({ config: conf, ledger, fetchImpl: async () => {
    fetched++;
    return sse([
      { type: 'message_start', message: { model: 'claude-haiku-5-5', usage: { input_tokens: 1000, output_tokens: 1 } } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: 'api says hi' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 500 } },
      { type: 'message_stop' },
    ]);
  } });
  assert.equal((await api.ask(req)).text, 'api says hi');
  assert.ok(ledger.monthUsd() > 0.0003 && ledger.monthUsd() < 0.0004, `${ledger.monthUsd()}`);
  ledger.spent(0.0495);
  await assert.rejects(api.ask(req), (e) => e.kind === 'cap');
  assert.equal(fetched, 1, 'nothing is sent once the cap would be passed');

  const notes = [];
  const providers = createProviders({ config: conf, providers: [api, fake('codex', 'codex here')] });
  const out = await providers.ask(req, { note: (n) => notes.push(n) });
  assert.equal(out.provider, 'codex');
  assert.match(notes[0], /cap of \$0.05 .* reached, Codex took over/);
});

test('API: OpenAI-style endpoints work too', async () => {
  const conf = config({ api: { style: 'openai', key: 'k', url: 'https://cheap.example/v1/chat/completions', model: 'small-one' }, monthlyCapUsd: 5 });
  let sent;
  const api = createApi({ config: conf, ledger: createLedger(conf), fetchImpl: async (url, init) => {
    sent = { url, init };
    return sse([{ model: 'small-one', choices: [{ delta: { content: 'ok' } }] }, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 1 } }, '[DONE]']);
  } });
  assert.equal((await api.ask(req)).text, 'ok');
  assert.equal(sent.init.headers.authorization, 'Bearer k');
});

test('a soft harness never gets pictures or outside text', async () => {
  const soft = fake('antigravity', 'x', { strict: false });
  const providers = createProviders({ config: config({ order: ['antigravity'] }), providers: [soft] });
  await assert.rejects(providers.ask({ system: 'S', prompt: 'P', outside: true }), /not used for outside/);
  await providers.ask({ system: 'S', prompt: 'with <data>vault</data>', bare: 'bare only' });
  assert.equal(soft.calls[0].prompt, 'bare only');
});

test('daily budget: said at 80%, and background work stops at 100%', async () => {
  const { c, claude } = chief({ conf: config({ dailyTokens: 130 }) });
  assert.match(texts(await c.say('tell me a story about boats')), /85% of today's token budget/);
  await c.say('another one please');
  const before = claude.calls.length;
  await c.say('review today');
  assert.equal(claude.calls.length, before);
  await c.say('a direct question still works');
  assert.equal(claude.calls.length, before + 1);
});
