// The overview card: how much the tools were used, by day. Claude Code keeps its own totals up to some
// date (stats-cache.json); those are used where they are larger than what the transcripts still show.
// Everything else comes from usage.mjs. "tokens" is input + output + cache read + cache write.
import fs from 'node:fs';
import path from 'node:path';
import { formatModel as modelName } from './names.mjs';
import { CLASSES, cleanUsage, createUsage, dayOf, mergeSessions } from './usage.mjs';

export { modelName };

export { dayOf };

const RESCAN = 60_000;
const WEEKS = 26;
const num = (n) => (Number.isFinite(n) && n > 0 ? n : 0);
const dayBefore = (date) => {
  const [y, m, d] = date.split('-').map(Number);
  return dayOf(new Date(y, m - 1, d - 1, 12).getTime());
};
const sum = (four) => four[0] + four[1] + four[2] + four[3];

/** Per model: how its all-time tokens split into the four classes, to label the cache's per-day totals. */
function mixOf(cache) {
  return Object.fromEntries(Object.entries(cache?.modelUsage || {}).map(([name, u]) => {
    const four = [num(u.inputTokens), num(u.outputTokens), num(u.cacheReadInputTokens), num(u.cacheCreationInputTokens)];
    const all = sum(four);
    return [name, all ? four.map((n) => n / all) : [1, 0, 0, 0]];
  }));
}

export function createStats({ home, dir, env = process.env, pauseMs = 5, now = Date.now, machineName = 'Mac', machines = () => [], accountRoots }) {
  const usage = createUsage({ home, dir, env, pauseMs, now, accountRoots });
  const root = path.join(dir, 'stats');
  let running = null;
  let scannedAt = 0;

  const read = (file, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  };
  function claudeCache() {
    const c = read(path.join(home, '.claude', 'stats-cache.json'), null);
    return c?.version >= 3 && c.version <= 6 && Array.isArray(c.dailyActivity) ? c : null;
  }

  // Other computers' numbers are kept, so they still count while that computer is off.
  const remoteFile = (name) => path.join(root, `machine-${Buffer.from(name).toString('base64url')}.json`);
  function others() {
    for (const m of machines()) {
      if (!m.usage) continue;
      const before = read(remoteFile(m.name), { name: m.name, days: {} });
      const days = { ...before.days, ...cleanUsage(m.usage) };
      if (JSON.stringify(days) === JSON.stringify(before.days)) continue;
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      fs.writeFileSync(remoteFile(m.name), JSON.stringify({ name: m.name, days }), { mode: 0o600 });
    }
    let names = [];
    try {
      names = fs.readdirSync(root).filter((n) => /^machine-[\w-]+\.json$/.test(n));
    } catch {}
    return names.map((n) => read(path.join(root, n), null)).filter((m) => m?.name && m.days);
  }

  function start() {
    if (running || now() - scannedAt < RESCAN) return;
    running = new Promise((resolve) => setTimeout(resolve, 0)).then(usage.scan).then(() => (scannedAt = now())).catch((e) => {
      scannedAt = now();
      console.error(`crew: counting usage failed (${e?.name || 'error'} ${e?.code || ''})`);
    }).finally(() => (running = null));
  }

  /** date -> {messages, sessions, models: {"tool|id": [4]}, extra: {machine: tokens}} */
  function gather(cache) {
    const local = usage.days();
    const remote = others();
    const dates = new Set([...local.keys(), ...remote.flatMap((m) => Object.keys(m.days))]);
    for (const a of cache?.dailyActivity || []) dates.add(a.date);
    for (const t of cache?.dailyModelTokens || []) dates.add(t.date);
    const activity = new Map((cache?.dailyActivity || []).map((a) => [a.date, a]));
    const tokens = new Map((cache?.dailyModelTokens || []).map((t) => [t.date, t.tokensByModel || {}]));
    const mix = mixOf(cache);
    const total = (per) => Object.values(per).reduce((n, s) => n + Object.values(s.k).reduce((m, k) => m + sum(k), 0), 0);

    const days = new Map();
    for (const date of dates) {
      let per = local.get(date)?.per || {};
      const extra = {};
      for (const m of remote) {
        if (!m.days[date]) continue;
        const merged = mergeSessions(per, m.days[date]);
        extra[m.name] = total(merged) - total(per);
        per = merged;
      }
      const day = { messages: 0, sessions: 0, models: {}, extra };
      const claude = { messages: 0, sessions: 0, models: {} };
      for (const s of Object.values(per)) {
        const isClaude = Object.keys(s.k).every((k) => k.startsWith('claude|'));
        const into = isClaude ? claude : day;
        into.messages += s.m;
        into.sessions++;
        for (const [key, n] of Object.entries(s.k)) {
          const to = key.startsWith('claude|') ? claude.models : day.models;
          to[key] = (to[key] || [0, 0, 0, 0]).map((v, i) => v + n[i]);
        }
      }
      // Claude Code's own record of a day wins where it has more: old transcripts are cleaned away.
      const a = activity.get(date);
      const cached = Object.entries(tokens.get(date) || {});
      const cachedTotal = cached.reduce((n, [, v]) => n + num(v), 0);
      if (cachedTotal > Object.values(claude.models).reduce((n, k) => n + sum(k), 0)) {
        claude.models = Object.fromEntries(cached.map(([name, v]) => [`claude|${name}`, (mix[name] || [1, 0, 0, 0]).map((share) => num(v) * share)]));
      }
      for (const [key, n] of Object.entries(claude.models)) day.models[key] = n;
      day.messages += Math.max(claude.messages, num(a?.messageCount));
      day.sessions += Math.max(claude.sessions, num(a?.sessionCount));
      days.set(date, day);
    }
    return { days, remote };
  }

  // ---- the answer ----

  function get(range = 'all') {
    if (!['all', '90d', '30d', '7d'].includes(range)) range = 'all';
    usage.load();
    const cache = claudeCache();
    const { days, remote } = gather(cache);
    const today = dayOf(now());
    let from = '';
    if (range !== 'all') {
      from = today;
      for (let i = 1; i < { '7d': 7, '30d': 30, '90d': 90 }[range]; i++) from = dayBefore(from);
    }
    const chosen = [...days].filter(([date]) => date >= from && date <= today).sort(([a], [b]) => (a < b ? -1 : 1));
    const models = {};
    const extra = {};
    let messages = 0, sessions = 0, activeDays = 0, longest = 0, run = 0, previous = '';
    for (const [date, d] of chosen) {
      messages += d.messages;
      sessions += d.sessions;
      for (const [key, n] of Object.entries(d.models)) models[key] = (models[key] || [0, 0, 0, 0]).map((v, i) => v + n[i]);
      for (const [name, n] of Object.entries(d.extra)) extra[name] = (extra[name] || 0) + n;
      if (!d.messages) continue;
      activeDays++;
      run = previous && dayBefore(date) === previous ? run + 1 : 1;
      previous = date;
      longest = Math.max(longest, run);
    }
    // The streak that is still alive: it ends today, or yesterday if today has not started yet.
    let streak = 0;
    for (let date = days.get(today)?.messages ? today : dayBefore(today); days.get(date)?.messages; date = dayBefore(date)) streak++;

    const hours = new Array(24).fill(0);
    if (range === 'all') for (const [h, n] of Object.entries(cache?.hourCounts || {})) hours[Number(h)] += num(n);
    for (const [date, t] of usage.days()) if (date >= from && (range !== 'all' || date > (cache?.lastComputedDate || ''))) t.hours.forEach((n, h) => (hours[h] += n));
    const peak = hours.indexOf(Math.max(...hours));

    const ranked = Object.entries(models).map(([key, four]) => {
      const [tool, id] = key.split('|');
      return { name: modelName(id), tool, tokens: Math.round(sum(four)), four };
    }).sort((a, b) => b.tokens - a.tokens);
    const all = ranked.reduce((s, m) => s + m.tokens, 0);
    const theirs = remote.map((m) => ({ name: m.name, tokens: Math.round(extra[m.name] || 0) }));

    const calendar = [];
    for (let date = today, i = 0; i < WEEKS * 7; i++, date = dayBefore(date)) calendar.unshift({ date, count: days.get(date)?.messages || 0 });

    return {
      range,
      sessions,
      messages,
      tokens: all,
      breakdown: Object.fromEntries(CLASSES.map((name, i) => [name, Math.round(ranked.reduce((s, m) => s + m.four[i], 0))])),
      machines: [{ name: machineName, tokens: all - theirs.reduce((s, m) => s + m.tokens, 0) }, ...theirs],
      missing: ['cloud'], // work that only ran in a vendor's cloud leaves no record here
      activeDays,
      streak,
      longestStreak: Math.max(longest, streak), // the running streak may start before the range
      ...(hours[peak] ? { peakHour: peak } : {}),
      ...(ranked[0] ? { favorite: ranked[0].name } : {}),
      days: calendar,
      models: ranked.slice(0, 12).map(({ four, ...m }) => m),
      ...(usage.upTo() ? { upTo: usage.upTo() } : {}),
      ...(running ? { building: true } : {}),
    };
  }

  return {
    /** What is known, at once; counting goes on behind it. */
    read(range) {
      usage.load();
      start();
      return get(range);
    },
    settled: () => running ?? Promise.resolve(),
  };
}
