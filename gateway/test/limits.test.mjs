import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sleep, until, world } from './helpers.mjs';

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const soon = (h) => Math.round((Date.now() + h * 3600_000) / 1000);
const codex = (home, rl, at = Date.now()) => write(path.join(home, '.codex', 'sessions', '2026', '01', '01', `rollout-${at}.jsonl`),
  JSON.stringify({ type: 'event_msg', timestamp: new Date(at).toISOString(), payload: { type: 'token_count', rate_limits: rl } }) + '\n');
const byId = (l) => Object.fromEntries(l.tools.map((t) => [t.id, t]));

test('limits: unknown at once, then only what a tool really reported', async () => {
  const told = [];
  const chief = { createChief: () => ({ agent: () => ({ id: 'chief', title: 'Chief', tool: 'Chief', project: 'Chief', state: 'idle', at: 1, canSend: true, canStop: false, pinned: true, doing: '' }), status: () => [], onLimits: (l) => told.push(l), onState: async () => {}, tick: async () => {}, close() {} }) };
  const w = await world({ brain: false, orca: false, extra: { modules: { chief, projects: null }, limits: { ttl: 200 } } });
  try {
    await w.agent('Fix the login page');
    const read = async () => (await w.call('GET', '/v1/limits')).body;
    const first = await read();
    assert.deepEqual(first.tools.map((t) => [t.id, t.state, t.windows.length]), [['claude', 'unknown', 0], ['codex', 'unknown', 0], ['antigravity', 'unknown', 0]]);

    // An old cache and a window that has closed say nothing.
    const usage = (at) => write(path.join(w.home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'x@y.z' }, cachedUsageUtilization: { fetchedAtMs: at, utilization: {
      five_hour: { utilization: 85, resets_at: new Date(Date.now() + 3600_000).toISOString() },
      seven_day: { utilization: 20, resets_at: new Date(Date.now() - 1000).toISOString() },
    } } }));
    usage(Date.now() - 30 * 3600_000);
    codex(w.home, { limit_id: 'codex', primary: { used_percent: 40, window_minutes: 300, resets_at: soon(2) }, secondary: { used_percent: 10, window_minutes: 10080, resets_at: soon(100) } });
    let l = byId(await until(async () => {
      const x = await read();
      return byId(x).codex.state === 'ok' && byId(x).claude.why && x;
    }));
    assert.deepEqual([l.claude.state, l.claude.windows.length], ['unknown', 0]);
    assert.match(l.claude.why, /30 h ago/);
    assert.deepEqual(l.codex.windows.map((x) => [x.name, x.used]), [['5h', 40], ['week', 10]]);
    assert.ok(l.codex.windows[0].resetsAt > Date.now());

    usage(Date.now() - 60_000);
    l = byId(await until(async () => {
      const x = await read();
      return byId(x).claude.state === 'low' && x;
    }));
    assert.deepEqual(l.claude.windows.map((x) => [x.name, x.used]), [['5h', 85]]);
    assert.ok(!JSON.stringify(l).includes('x@y.z'));

    // Refusals: Claude's rejected request, Codex out of credits, agy's log.
    write(path.join(w.home, '.claude', 'projects', '-x', 'a.jsonl'), JSON.stringify({ type: 'assistant', apiErrorStatus: 429, quotaLimits: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: soon(50) } }) + '\n');
    codex(w.home, { limit_id: 'premium', primary: null, secondary: null, rate_limit_reached_type: 'workspace_owner_credits_depleted' }, Date.now() + 1000);
    const d = new Date();
    const two = (n) => String(n).padStart(2, '0');
    write(path.join(w.home, '.gemini', 'antigravity-cli', 'log', 'cli-20260101.log'),
      `E${two(d.getMonth() + 1)}${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.000 1 x.go:1] Individual quota reached. Resets in 99999h1m1s.\n`);
    fs.renameSync(path.join(w.home, '.gemini', 'antigravity-cli', 'log', 'cli-20260101.log'), path.join(w.home, '.gemini', 'antigravity-cli', 'log', `cli-${d.getFullYear()}0101.log`));
    await sleep(250);
    l = byId(await until(async () => {
      const x = await read();
      const m = byId(x);
      return m.claude.state === 'out' && m.codex.state === 'out of credits' && m.antigravity.state === 'out' && x;
    }));
    assert.equal(l.codex.why, 'Out of credits.');
    assert.equal(l.claude.windows.find((x) => x.name === 'week').used, 100);
    assert.ok(told.length > 0);
    assert.equal((await w.call('GET', '/v1/limits', { token: w.app.config.agentToken })).status, 401);
  } finally {
    await w.close();
  }
});

test('limits: out of credits for codex, claude and antigravity even with free windows; reset limits stay out', async () => {
  const { createLimits } = await import('../limits.mjs');
  const home = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'crew-lim-cred-'));
  let t = Date.now();
  try {
    codex(home, { limit_id: 'codex', primary: { used_percent: 10, window_minutes: 300, resets_at: soon(2) } }, t - 2000);
    write(path.join(home, '.codex', 'sessions', '2026', '01', '01', 'err.jsonl'),
      JSON.stringify({ type: 'event_msg', timestamp: new Date(t - 1000).toISOString(), payload: { type: 'error', message: 'Your workspace is out of credits.' } }) + '\n');
    write(path.join(home, '.claude.json'), JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: t - 5000, utilization: { five_hour: { utilization: 5, resets_at: new Date(t + 3600_000).toISOString() } } } }));
    write(path.join(home, '.claude', 'projects', '-x', 'err.jsonl'),
      JSON.stringify({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(t - 1000).toISOString(), message: { content: [{ type: 'text', text: 'Credit balance is too low' }] } }) + '\n');
    const d = new Date(t - 1000);
    const two = (n) => String(n).padStart(2, '0');
    write(path.join(home, '.gemini', 'antigravity-cli', 'log', `cli-${d.getFullYear()}0101.log`),
      `E${two(d.getMonth() + 1)}${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.000 1 x.go:1] Your workspace is out of credits.\n`);
    const limits = createLimits({ home, ttl: 0, now: () => t, meters: {} });
    const l = byId(await until(async () => {
      const x = limits.get();
      return x.tools.every((tool) => tool.state === 'out of credits') && x;
    }));
    assert.equal(l.codex.windows[0].used, 10);
    assert.equal(l.claude.windows[0].used, 5);
    assert.equal(l.antigravity.state, 'out of credits');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('limits: Orca fills only the gaps, and never with something stale or closed', async () => {
  const { createLimits } = await import('../limits.mjs');
  const home = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'crew-lim-'));
  const t = Date.now();
  codex(home, { limit_id: 'codex', primary: { used_percent: 40, window_minutes: 300, resets_at: soon(2) } });
  const win = (usedPercent, windowMinutes, resetsAt = t + 3600_000) => ({ usedPercent, windowMinutes, resetsAt });
  const limits = createLimits({ home, ttl: 50, orca: async () => ({
    claude: { updatedAt: t - 8 * 3600_000, session: win(9, 300), weekly: win(54, 10080) },
    codex: { updatedAt: t, session: win(99, 300), weekly: null },
    antigravity: { updatedAt: t, session: win(3, 300, t - 1), weekly: win(7, 10080) },
  }) });
  const l = byId(await until(async () => { const x = limits.get(); return byId(x).claude.state !== 'unknown' && x; }));
  assert.deepEqual(l.claude.windows.map((w) => [w.name, w.used]), [['week', 54]]);
  assert.deepEqual(l.codex.windows.map((w) => [w.name, w.used]), [['5h', 40]]);
  assert.deepEqual(l.antigravity.windows.map((w) => [w.name, w.used]), [['week', 7]]);
  fs.rmSync(home, { recursive: true, force: true });
});
