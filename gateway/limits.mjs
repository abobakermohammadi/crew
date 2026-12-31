// How much is left: what each CLI answers through its own read-only command (meters.mjs), what it has
// written down itself, and Orca. No login tokens and no vendor endpoints. The newest reading of each
// window wins, and the last good one is kept on disk (numbers and times only) until the window resets.
// Worked in the background, and only when a client asks.
import fs from 'node:fs';
import path from 'node:path';
import { createCache, list, stat, tail } from './files.mjs';
import { claudeEvent, CLAUDE_WINDOWS, nameOf, NO_CREDITS } from './meters.mjs';

const TTL = 60_000;
const FRESH = 6 * 3600_000; // an older percentage says too little about now
const CREDIT_RETRY = 3600_000; // re-check out-of-credits after 1 hour or explicit refresh
const DAY = 24 * 3600_000;
const OLD = 10 * 60_000;
const WEEK = 7 * 24 * 3600_000;
const TAIL = 128 * 1024;
const breathe = () => new Promise((resolve) => setImmediate(resolve));
const percent = (n) => Math.round(Math.min(100, Math.max(0, n)) * 10) / 10;
const BIG_LOG = 2 * 1024 * 1024;
const TOOLS = ['claude', 'codex', 'antigravity'];
const rank = (name) => (name === '5h' ? 0 : name === 'week' ? 1 : name.startsWith('5h') ? 2 : 3);

function files(dir, since, out = [], depth = 0) {
  for (const e of list(dir)) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) depth < 3 && e.name !== 'subagents' && files(p, since, out, depth + 1);
    else if (e.name.endsWith('.jsonl')) {
      const st = stat(p);
      if (st && st.mtimeMs >= since) out.push({ file: p, st });
    }
  }
  return out;
}

function toolState(id, windows, refused, why, outOfCredits = false) {
  // agy's other models (Claude, GPT) have their own share: running out of it does not stop Gemini.
  const others = id === 'antigravity' ? windows.filter((w) => /other/.test(w.name)) : [];
  const top = Math.max(-1, ...windows.filter((w) => !others.includes(w)).map((w) => w.used));
  const spent = others.some((w) => w.used >= 100);
  const out = refused || top >= 100;
  const state = outOfCredits ? 'out of credits' : out ? 'out' : top >= 80 || spent ? 'low' : windows.length ? 'ok' : 'unknown';
  const note = outOfCredits ? why || 'Out of credits.' : out ? why || 'The limit is used up.' : spent ? 'Third-party models are used up; Gemini still works.' : why;
  return { id, windows, state, ...(note ? { why: note } : {}) };
}

export function createLimits({ home, dir, meters = {}, resting = () => [], onLimits = () => {}, ttl = TTL, now = Date.now, orca = async () => null }) {
  const rejected = createCache(800);
  const codexFiles = createCache(200);
  const agyFiles = createCache(100);
  const runLogs = createCache(100);
  const store = dir && path.join(dir, 'limits.json');
  const memory = remembered(); // tool -> window name -> [used, resetsAt or 0, when it was read]
  const credits = rememberedCredits(); // tool -> timestamp when out of credits was seen
  const official = {}; // tool -> {at, refused, outOfCredits} of the last answer from its own command
  const askedAt = {};
  let asking = Promise.resolve();
  let saved = JSON.stringify({ ...memory, ...(Object.keys(credits).length ? { credits } : {}) });
  let cached = null;
  let running = null;
  let asked = 0; // `at` of the placeholder stays put until there is a real answer

  function readStore() {
    try {
      return JSON.parse(fs.readFileSync(store, 'utf8'));
    } catch {
      return {};
    }
  }
  function remembered() {
    const had = readStore();
    return Object.fromEntries(TOOLS.map((id) => [id, Object.fromEntries(Object.entries(had?.[id] || {}).filter(([, v]) => Array.isArray(v) && v.every(Number.isFinite)))]));
  }
  function rememberedCredits() {
    const had = readStore();
    return Object.fromEntries(TOOLS.flatMap((id) => (Number.isFinite(had?.credits?.[id]) ? [[id, had.credits[id]]] : [])));
  }

  function remember(id, { name, used, resetsAt, at }) {
    if (!(memory[id][name]?.[2] >= at)) memory[id][name] = [used, resetsAt || 0, at];
  }

  function save() {
    const next = JSON.stringify({ ...memory, ...(Object.keys(credits).length ? { credits } : {}) });
    if (!store || next === saved) return;
    saved = next;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${store}.new`, next, { mode: 0o600 });
      fs.renameSync(`${store}.new`, store);
    } catch {}
  }

  // One command at a time (8 GB of RAM), and no sooner than each says.
  function ask(t, force = false) {
    for (const id of TOOLS) {
      const meter = meters[id];
      const every = credits[id] ? Math.max(meter?.every || 0, CREDIT_RETRY) : meter?.every;
      if (!meter || (!force && (t - (askedAt[id] ?? -Infinity) < every || (credits[id] && t - credits[id] < CREDIT_RETRY)))) continue;
      askedAt[id] = t;
      asking = asking.then(async () => {
        const r = await meter.read();
        if (!r) return;
        const at = now();
        const outOfCredits = !!(r.outOfCredits || /credit/i.test(r.refused || ''));
        official[id] = { at, refused: r.refused || null, outOfCredits };
        if (outOfCredits) credits[id] = at;
        else if (force || !credits[id] || at - credits[id] >= CREDIT_RETRY) delete credits[id];
        // It is the whole list: an older window it no longer names is gone.
        for (const [name, v] of Object.entries(memory[id])) if (v[2] < at) delete memory[id][name];
        for (const w of r.windows) remember(id, { ...w, at });
        save();
        cached &&= { ...cached, at: 0 };
        await refresh();
      }).catch(() => {});
    }
  }

  // rate_limit_event lines of the runs Crew started itself.
  async function events() {
    if (!dir) return;
    const runs = path.join(dir, 'projects', 'runs');
    for (const e of list(runs)) {
      if (!e.name.endsWith('.jsonl')) continue;
      const file = path.join(runs, e.name);
      const st = stat(file);
      if (!st || now() - st.mtimeMs > WEEK) continue;
      let harness;
      try {
        harness = e.name === 'resumed.jsonl' ? 'claude' : JSON.parse(fs.readFileSync(file.slice(0, -1), 'utf8')).harness;
      } catch {}
      if (harness !== 'claude') continue;
      const found = runLogs(file, st, () => tail(file, st.size, 2 * BIG_LOG).filter((r) => r.type === 'rate_limit_event').flatMap((r) => claudeEvent(r.rate_limit_info)));
      for (const w of found) remember('claude', { ...w, at: st.mtimeMs });
      // Claude Code keeps the conversation itself; only these lines were wanted.
      if (st.size > BIG_LOG) {
        try {
          fs.truncateSync(file, 0);
        } catch {}
      }
      await breathe();
    }
  }

  // ~/.claude.json holds what Claude Code last fetched for its own /usage screen. Only that key is used.
  async function claudeCache() {
    try {
      const c = JSON.parse(await fs.promises.readFile(path.join(home, '.claude.json'), 'utf8')).cachedUsageUtilization;
      return c?.utilization ? { at: Number(c.fetchedAtMs) || 0, use: c.utilization } : null;
    } catch {
      return null;
    }
  }

  async function claude(t) {
    const known = await claudeCache();
    let why;
    if (known && t - known.at < FRESH) {
      for (const [key, name] of Object.entries(CLAUDE_WINDOWS)) {
        const w = known.use[key];
        const resetsAt = Date.parse(w?.resets_at);
        if (typeof w?.utilization === 'number' && resetsAt > t) remember('claude', { name, used: percent(w.utilization_precise ?? w.utilization), resetsAt, at: known.at });
      }
    } else if (known) why = `Claude Code last checked ${Math.round((t - known.at) / 3600_000)} h ago.`;
    // A refused request records the window that ran out and when it comes back.
    let n = 0;
    let creditAt = 0, okAt = 0;
    for (const { file, st } of files(path.join(home, '.claude', 'projects'), t - WEEK)) {
      const hits = rejected(file, st, () => tail(file, st.size, TAIL).flatMap((r) => {
        const at = Date.parse(r.timestamp) || st.mtimeMs;
        if (r.apiErrorStatus === 429 && r.quotaLimits?.status === 'rejected') {
          return [{ kind: 'limit', type: r.quotaLimits.rateLimitType, resetsAt: Number(r.quotaLimits.resetsAt) * 1000, at }];
        }
        const text = typeof r.message?.content === 'string' ? r.message.content : Array.isArray(r.message?.content) ? r.message.content.map((p) => p?.text || '').join(' ') : String(r.result || '');
        if ((r.isApiErrorMessage || (r.type === 'result' && r.is_error)) && NO_CREDITS.test(text)) return [{ kind: 'credit', at }];
        if (r.type === 'assistant' && !r.isApiErrorMessage) return [{ kind: 'ok', at }];
        return [];
      }));
      for (const hit of hits) {
        if (hit.kind === 'limit' && hit.resetsAt > t) remember('claude', { name: CLAUDE_WINDOWS[hit.type] || 'limit', used: 100, resetsAt: hit.resetsAt, at: hit.at });
        if (hit.kind === 'credit' && hit.at > creditAt) creditAt = hit.at;
        if (hit.kind === 'ok' && hit.at > okAt) okAt = hit.at;
      }
      if (++n % 20 === 0) await breathe();
    }
    await events();
    if (creditAt > okAt && (!credits.claude || creditAt > credits.claude)) credits.claude = creditAt;
    else if (okAt > (credits.claude || 0)) delete credits.claude;
    const outOfCredits = !!credits.claude && !(official.claude?.at >= credits.claude && !official.claude.outOfCredits);
    return { why, ...(outOfCredits ? { outOfCredits: true, refused: 'Out of credits.' } : {}) };
  }

  async function codex(t) {
    const byLimit = new Map(); // limit id -> latest record with windows
    let newest = null;
    let creditAt = 0;
    let okAt = 0;
    let n = 0;
    for (const { file, st } of files(path.join(home, '.codex', 'sessions'), t - WEEK)) {
      const records = codexFiles(file, st, () => tail(file, st.size, TAIL).flatMap((r) => {
        const at = Date.parse(r.timestamp) || st.mtimeMs;
        if (r.payload?.type === 'token_count' && r.payload.rate_limits) return [{ kind: 'rl', at, rl: r.payload.rate_limits }];
        if (r.type === 'event_msg' && /^(error|stream_error)$/.test(r.payload?.type || '') && NO_CREDITS.test(String(r.payload.message || ''))) return [{ kind: 'credit', at }];
        if (r.type === 'turn.failed' && NO_CREDITS.test(String(r.error?.message || ''))) return [{ kind: 'credit', at }];
        if (r.type === 'response_item' && r.payload?.type === 'message' && r.payload.role === 'assistant') return [{ kind: 'ok', at }];
        return [];
      }).slice(-30));
      for (const r of records) {
        if (r.kind === 'credit') { if (r.at > creditAt) creditAt = r.at; continue; }
        if (r.kind === 'ok') { if (r.at > okAt) okAt = r.at; continue; }
        if (!newest || r.at > newest.at) newest = r;
        const id = r.rl.limit_id || 'codex';
        if ((r.rl.primary || r.rl.secondary) && !(byLimit.get(id)?.at > r.at)) byLimit.set(id, r);
      }
      if (++n % 20 === 0) await breathe();
    }
    for (const { at, rl } of byLimit.values()) {
      if (t - at >= FRESH) continue;
      for (const w of [rl.primary, rl.secondary]) {
        const resetsAt = Number(w?.resets_at) * 1000;
        if (typeof w?.used_percent !== 'number' || !(resetsAt > t)) continue;
        remember('codex', { name: nameOf(Number(w.window_minutes) || 0), used: percent(w.used_percent), resetsAt, at });
      }
    }
    // The latest answer says whether it was refused; credits stay empty until a request succeeds again or refresh clears it.
    const reached = newest?.rl.rate_limit_reached_type;
    const rlCredit = !!reached && /credit/i.test(reached);
    const newestCredit = Math.max(creditAt, rlCredit ? newest.at : 0);
    if (newestCredit > okAt && (!credits.codex || newestCredit > credits.codex)) credits.codex = newestCredit;
    else if (okAt > (credits.codex || 0)) delete credits.codex;
    const outOfCredits = !!credits.codex;
    if (outOfCredits) return { refused: 'Out of credits.', outOfCredits: true };
    const refused = reached ? 'The limit is used up.' : null;
    return official.codex?.at > (newest?.at ?? 0) ? { refused: official.codex.refused } : { refused };
  }

  // agy only logs when a quota is refused, with how long until it is back (or out of credits).
  async function antigravity(t) {
    const dir = path.join(home, '.gemini', 'antigravity-cli', 'log');
    const logs = list(dir).filter((e) => e.name.endsWith('.log')).map((e) => ({ file: path.join(dir, e.name), st: stat(path.join(dir, e.name)) }))
      .filter((l) => l.st && t - l.st.mtimeMs < WEEK).sort((a, b) => b.st.mtimeMs - a.st.mtimeMs).slice(0, 5);
    let latest = null;
    let creditAt = 0;
    let okAt = 0;
    for (const { file, st } of logs) {
      const parsed = agyFiles(file, st, () => {
        let text = '';
        try {
          const fd = fs.openSync(file, 'r');
          const buf = Buffer.alloc(Math.min(st.size, TAIL));
          text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, st.size - buf.length));
          fs.closeSync(fd);
        } catch {}
        const year = Number(/(20\d\d)\d{4}/.exec(path.basename(file))?.[1]) || new Date(st.mtimeMs).getFullYear();
        const tsOf = (m) => new Date(year, m[1] - 1, +m[2], +m[3], +m[4], +m[5]).getTime();
        let lLatest = null, lCredit = 0, lOk = 0;
        for (const line of text.split('\n')) {
          const lm = /^[EWI](\d\d)(\d\d) (\d\d):(\d\d):(\d\d)\S*\s(.*)$/.exec(line);
          const at = lm ? tsOf(lm) : st.mtimeMs;
          const body = lm ? lm[6] : line;
          const qm = /(Individual|Third-party) quota reached.*?Resets in (?:(\d+)h)?(?:(\d+)m)?/.exec(body);
          if (qm) {
            const resetsAt = at + (Number(qm[2] || 0) * 60 + Number(qm[3] || 0)) * 60_000;
            if (resetsAt > t && !(lLatest?.at > at)) lLatest = { at, resetsAt, kind: qm[1] };
          } else if (NO_CREDITS.test(body)) {
            if (at > lCredit) lCredit = at;
          } else if (/\bsuccess\b|turn.?completed/i.test(body)) {
            if (at > lOk) lOk = at;
          }
        }
        return { lLatest, lCredit, lOk };
      });
      if (parsed.lLatest && !(latest?.at > parsed.lLatest.at)) latest = parsed.lLatest;
      if (parsed.lCredit > creditAt) creditAt = parsed.lCredit;
      if (parsed.lOk > okAt) okAt = parsed.lOk;
      await breathe();
    }
    if (latest && !(official.antigravity?.at > latest.at)) {
      remember('antigravity', { name: latest.kind === 'Individual' ? 'quota' : 'other models', used: 100, resetsAt: latest.resetsAt, at: latest.at });
    }
    if (creditAt > okAt && (!credits.antigravity || creditAt > credits.antigravity)) credits.antigravity = creditAt;
    else if (okAt > (credits.antigravity || 0)) delete credits.antigravity;
    return credits.antigravity ? { refused: 'Out of credits.', outOfCredits: true } : {};
  }

  // A window is shown until it resets; one without a reset time, for as long as a reading says much.
  function shown(id, t, note = {}) {
    for (const [name, [, resetsAt, at]] of Object.entries(memory[id])) {
      if (resetsAt ? resetsAt <= t : t - at >= FRESH) delete memory[id][name];
    }
    const kept = Object.entries(memory[id]).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
    const windows = kept.map(([name, [used, resetsAt]]) => ({ name, used, ...(resetsAt ? { resetsAt } : {}) }));
    const tool = toolState(id, windows, !!note.refused, note.refused || (windows.length ? undefined : note.why), !!note.outOfCredits);
    return kept.length ? { ...tool, asOf: Math.round(Math.min(...kept.map(([, v]) => v[2]))) } : tool;
  }

  async function compute() {
    const t = now();
    const notes = {};
    for (const [id, read] of [['claude', claude], ['codex', codex], ['antigravity', antigravity]]) {
      notes[id] = await read(t).catch(() => ({}));
    }
    let tools = TOOLS.map((id) => shown(id, t, notes[id]));
    // Orca asks the providers itself: it fills a gap, or replaces a reading that has got old.
    if (tools.some((x) => !x.windows.length || t - x.asOf > OLD)) {
      const theirs = await orca().catch(() => null);
      for (const id of TOOLS) {
        const r = theirs?.[id];
        for (const w of [r?.session, r?.weekly]) {
          if (typeof w?.usedPercent !== 'number' || !(w.resetsAt > t) || !(t - r.updatedAt < DAY)) continue;
          // A short window moves too fast for an old reading.
          if (w.windowMinutes <= 1440 && t - r.updatedAt >= FRESH) continue;
          remember(id, { name: nameOf(w.windowMinutes), used: percent(w.usedPercent), resetsAt: w.resetsAt, at: r.updatedAt });
        }
      }
      tools = TOOLS.map((id) => shown(id, t, notes[id]));
    }
    // Chief has been refused by an account and is waiting for it.
    for (const p of resting()) {
      const tool = tools.find((x) => x.id === p.name);
      if (tool && p.why === 'limit' && p.restingUntil > t && tool.state !== 'out') {
        tool.state = 'out';
        tool.why = 'Resting until the limit resets.';
        tool.windows.push({ name: 'limit', used: 100, resetsAt: p.restingUntil });
      }
    }
    save();
    return { at: now(), tools };
  }

  function refresh() {
    running ??= compute().then((value) => {
      cached = value;
      onLimits(value);
    }).catch(() => {}).finally(() => (running = null));
    return running;
  }

  return {
    /** Never waits: the last answer at once, a new one worked out behind it. */
    get() {
      const t = now();
      if (!cached || t - cached.at >= ttl) setImmediate(refresh);
      ask(t);
      asked ||= t;
      return cached ?? { at: asked, tools: TOOLS.map((id) => ({ id, windows: [], state: 'unknown' })) };
    },
    async refresh() {
      ask(now(), true);
      await asking;
      return await refresh();
    },
  };
}
