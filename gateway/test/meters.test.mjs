import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sleep, until } from './helpers.mjs';
import { createLimits } from '../limits.mjs';
import { claudeEvent, claudeUsage, createMeters, probes } from '../meters.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crew-met-'));
const tool = (dir, name, js) => fs.writeFileSync(path.join(dir, name), `#!/usr/bin/env node\nconst fs = require('node:fs');\nfs.appendFileSync(__dirname + '/${name}.calls', JSON.stringify(process.argv.slice(2)) + '\\n');\n${js}\n`, { mode: 0o755 });
const byId = (l) => Object.fromEntries(l.tools.map((t) => [t.id, t]));
const at = (w) => w.windows.map((x) => [x.name, x.used]);
const calls = (dir, name) => fs.readFileSync(path.join(dir, `${name}.calls`), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('claude /usage text: windows, names, and reset times in their own time zone', () => {
  const now = Date.parse('2026-12-30T05:00:00Z');
  const windows = claudeUsage('You are using your subscription\n\nCurrent session: 29% used · 4h 4m of 5h · resets Dec 30 at 12:10pm (Europe/Istanbul)\n'
    + 'Current week (all models): 60% used · day 3 of 7 · resets Jan 4 at 8am (Europe/Istanbul)\nCurrent week (Fable): 0% used\n\n  99%  Review sessions active', now);
  assert.deepEqual(windows, [
    { name: '5h', used: 29, resetsAt: Date.parse('2026-12-30T09:10:00Z') },
    { name: 'week', used: 60, resetsAt: Date.parse('2027-01-04T05:00:00Z') },
    { name: 'week fable', used: 0 },
  ]);
  assert.deepEqual(claudeUsage('You are using an API key.', now), []);
});

test('claude rate limit events: a fraction used, a refusal, and nothing when no number is given', () => {
  assert.deepEqual(claudeEvent({ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.91, resetsAt: 100 }), [{ name: '5h', used: 91, resetsAt: 100_000 }]);
  assert.deepEqual(claudeEvent({ status: 'rejected', rateLimitType: 'seven_day', resetsAt: 100 }), [{ name: 'week', used: 100, resetsAt: 100_000 }]);
  assert.deepEqual(claudeEvent({ status: 'allowed', rateLimitType: 'five_hour', resetsAt: 100 }), []);
  assert.deepEqual(claudeEvent({ status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: 100 }, seven_day: { utilization: 0.5, resets_at: 200 } } }),
    [{ name: '5h', used: 20, resetsAt: 100_000 }, { name: 'week', used: 50, resetsAt: 200_000 }]);
});

test('the official commands: codex app-server, claude /usage, agy usage; none can bill', async () => {
  const bin = tmp(), home = tmp(), dir = tmp();
  const soon = Math.round(Date.now() / 1000) + 3600;
  tool(bin, 'codex', `require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l);
    if (m.method === 'initialize') console.log(JSON.stringify({ id: m.id, result: {} }));
    if (m.method === 'account/rateLimits/read') console.log(JSON.stringify({ id: m.id, result: { accountId: 'secret-account', ordinaryUsageAllowed: true, rateLimits: { limitId: 'codex', planType: 'team', primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: ${soon} }, secondary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: ${soon + 9} }, rateLimitReachedType: null } } })); });`);
  tool(bin, 'claude', `console.log(JSON.stringify({ type: 'result', num_turns: 0, local_command: 'usage', result: 'Current session: 29% used' }));`);
  tool(bin, 'agy', `console.log(JSON.stringify({ status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: 0.75, reset_time: '2099-01-01T00:00:00Z' }, { window: '5h', remaining_fraction: 1 }] },
    { name: 'Claude and GPT models', buckets: [{ window: '5h', remaining_fraction: 0 }] }] } } }));`);
  const env = { HOME: home, PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, CLAUDECODE: '1', CLAUDE_CODE_SIMPLE: '1' };
  const resolveCli = (name) => ({ cmd: path.join(bin, name), pre: [] });
  const meters = createMeters({ env, home, dir, resolveCli });
  assert.deepEqual(await meters.codex.read(), { windows: [{ name: '5h', used: 7, resetsAt: soon * 1000 }, { name: 'week', used: 3, resetsAt: (soon + 9) * 1000 }], refused: null });
  assert.deepEqual(await meters.claude.read(), { windows: [{ name: '5h', used: 29 }], refused: null });
  assert.deepEqual((await meters.antigravity.read()).windows, [
    { name: '5h', used: 0 }, { name: '5h other', used: 100 }, { name: 'week', used: 25, resetsAt: Date.parse('2099-01-01T00:00:00Z') }]);
  const [args] = calls(bin, 'claude');
  assert.deepEqual(args.slice(0, 2), ['-p', '/usage']);
  assert.ok(args.includes('--no-session-persistence') && args[args.indexOf('--model') + 1] === 'crew-no-such-model', 'a version that took it as a prompt could not run it');
  assert.equal(probes.size, 0, 'nothing is left running');

  // A CLI that sent it to a model is never asked again.
  tool(bin, 'claude', `console.log(JSON.stringify({ type: 'result', is_error: true, num_turns: 1, result: 'model not found' }));`);
  fs.rmSync(path.join(bin, 'claude.calls'), { force: true });
  assert.equal(await meters.claude.read(), null);
  assert.equal(await meters.claude.read(), null);
  assert.equal(calls(bin, 'claude').length, 1);
  for (const d of [bin, home, dir]) fs.rmSync(d, { recursive: true, force: true });
});

test('limits: asked only when watched, remembered on disk until the window resets, newest wins', async () => {
  const home = tmp(), dir = tmp();
  let t = Date.now();
  const start = t;
  let asked = 0;
  let answer = { windows: [{ name: '5h', used: 10, resetsAt: start + 3600_000 }, { name: 'week', used: 20, resetsAt: start + 90_000_000 }] };
  const meters = { codex: { every: 300_000, read: async () => (asked++, answer) } };
  const make = () => createLimits({ home, dir, ttl: 0, now: () => t, meters });
  let limits = make();
  assert.equal(asked, 0, 'nobody is watching');
  const codex = async (l, ok) => until(async () => { const c = byId(l.get()).codex; return ok(c) && c; });
  let c = await codex(limits, (x) => x.windows.length === 2);
  assert.deepEqual([c.state, c.asOf], ['ok', start]);
  t += 60_000;
  await sleep(20);
  limits.get();
  await sleep(20);
  assert.equal(asked, 1, 'at most every five minutes');
  const file = path.join(dir, 'limits.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /[^a-z0-9 ."{}\[\]:,_-]/i);

  // A new gateway, and the command now fails: the last good reading stays, with its time.
  answer = null;
  t += 600_000;
  limits = make();
  c = await codex(limits, (x) => x.windows.length === 2);
  assert.equal(c.asOf, start);

  // A newer reading from the CLI's own files replaces that window only.
  const file2 = path.join(home, '.codex', 'sessions', '2026', 'r.jsonl');
  fs.mkdirSync(path.dirname(file2), { recursive: true });
  fs.writeFileSync(file2, `${JSON.stringify({ timestamp: new Date(t - 1000).toISOString(), payload: { type: 'token_count', rate_limits: { limit_id: 'codex', primary: { used_percent: 85, window_minutes: 300, resets_at: Math.round((start + 3600_000) / 1000) } } } })}\n`);
  c = await codex(limits, (x) => x.windows[0]?.used === 85);
  assert.deepEqual([c.state, at(c)], ['low', [['5h', 85], ['week', 20]]]);

  // The five hour window resets: it goes, the week stays.
  t = start + 3700_000;
  c = await codex(limits, (x) => x.windows.length === 1);
  assert.deepEqual([at(c), c.asOf], [[['week', 20]], start]);
  for (const d of [home, dir]) fs.rmSync(d, { recursive: true, force: true });
});

test('limits: rate limit events from runs Crew started', async () => {
  const home = tmp(), dir = tmp();
  const runs = path.join(dir, 'projects', 'runs');
  fs.mkdirSync(runs, { recursive: true });
  const soon = Math.round(Date.now() / 1000) + 3600;
  const event = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.88, resetsAt: soon }, session_id: 's' };
  fs.writeFileSync(path.join(runs, 'a.json'), JSON.stringify({ harness: 'claude' }));
  fs.writeFileSync(path.join(runs, 'a.jsonl'), `${JSON.stringify(event)}\n${JSON.stringify({ type: 'assistant', text: 'x'.repeat(3_000_000) })}\n`);
  const limits = createLimits({ home, dir, ttl: 1, meters: {} });
  const c = await until(async () => { const x = byId(limits.get()).claude; return x.windows.length && x; });
  assert.deepEqual([at(c), c.state], [[['5h', 88]], 'low']);
  fs.appendFileSync(path.join(runs, 'a.jsonl'), 'x\n');
  await until(async () => (limits.get(), fs.statSync(path.join(runs, 'a.jsonl')).size < 1000));
  for (const d of [home, dir]) fs.rmSync(d, { recursive: true, force: true });
});
