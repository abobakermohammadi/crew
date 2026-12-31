// Counting tokens and messages from what each tool wrote down on this computer. Shared with the Windows
// helper. Per local day, kept as numbers and hashed ids only: no text, titles or paths in what is stored.
//
// The token classes, the folders and the once-only rule follow T3 Code (MIT, pingdotgg/t3code;
// see THIRD_PARTY.md): input + output + cache read + cache write, Claude replies keyed by message id
// and request id with the largest number seen per class, Codex forks' copied history skipped.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { list, stat } from './files.mjs';

const VERSION = 2;
const CHUNK = 256 * 1024;
const MAX_LINE = 8 * 1024 * 1024;
const FLUSH_EVERY = 32 * 1024 * 1024;
const FORK_GAP = 1000; // a fork re-stamps its parent's history in one burst

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('base64url').slice(0, 11);
const num = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
export const dayOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// Every token class, in this order, everywhere.
export const CLASSES = ['input', 'output', 'cacheRead', 'cacheWrite'];

const emptyDay = () => ({ hours: new Array(24).fill(0), per: {}, seen: {} });
const slot = (day, session) => (day.per[session] ??= { m: 0, k: {} });

/** Adds what is new about one reply: the same id seen again only counts where it has grown. */
export function addUsage(day, session, model, id, totals, counts = true) {
  const had = id ? day.seen[id] || [0, 0, 0, 0] : [0, 0, 0, 0];
  const more = totals.map((n, i) => Math.max(0, num(n) - num(had[i])));
  if (id) day.seen[id] = totals.map((n, i) => Math.max(num(n), num(had[i])));
  if (!counts || !more.some(Boolean)) return;
  const k = (slot(day, session).k[model] ??= [0, 0, 0, 0]);
  more.forEach((n, i) => (k[i] += n));
}

function addMessage(day, session, id, at) {
  if (id in day.seen) return;
  day.seen[id] = 0;
  slot(day, session).m++;
  day.hours[new Date(at).getHours()]++;
}

// ---- Claude Code ----
export function claudeRecord(r, ctx, dayFor) {
  if (r.type !== 'user' && r.type !== 'assistant') return 0;
  const at = Date.parse(r.timestamp);
  if (!at) return 0;
  const day = dayFor(at);
  const session = hash(r.sessionId || ctx.file);
  // Resumed and copied history keeps its ids.
  if (!r.isSidechain && !ctx.sub && r.uuid) addMessage(day, session, `u${hash(r.uuid)}`, at);
  const m = r.message;
  if (r.type !== 'assistant' || !m?.usage || !m.model || m.model === '<synthetic>') return at;
  const key = m.id || r.requestId ? `m${hash(`${m.id ?? ''}:${r.requestId ?? ''}`)}` : null;
  const totals = (u) => [u.input_tokens, u.output_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens];
  addUsage(day, session, `claude|${m.model}`, key, totals(m.usage));
  // Advisor calls run another model and are only listed among the iterations.
  (Array.isArray(m.usage.iterations) ? m.usage.iterations : []).forEach((it, i) => {
    if (it?.type === 'advisor_message' && it.model) addUsage(day, session, `claude|${it.model}`, key && `${key}a${i}`, totals(it));
  });
  return at;
}

// ---- Codex ----
const codexTotals = (u) => {
  const read = num(u.cached_input_tokens);
  const write = num(u.cache_write_input_tokens);
  return [num(u.input_tokens) - read - write, u.output_tokens, read, write]; // Codex's input includes both
};
const same = (a, b) => !!a && !!b && a.input_tokens === b.input_tokens && a.output_tokens === b.output_tokens && a.total_tokens === b.total_tokens;

export function codexRecord(r, ctx, dayFor) {
  const p = r.payload;
  if (!p) return 0;
  const at = Date.parse(r.timestamp) || 0;
  if (r.type === 'session_meta') {
    if (ctx.meta) return 0; // later ones are copied from ancestors
    ctx.meta = true;
    ctx.session = p.id || p.session_id;
    ctx.sub = !!p.source?.subagent;
    if (p.forked_from_id || p.source?.subagent?.thread_spawn?.parent_thread_id) ctx.copying = at;
    return 0;
  }
  if (r.type === 'turn_context') {
    ctx.ledger = false;
    ctx.model = p.model || ctx.model;
    return 0;
  }
  if (!at) return 0;
  const session = hash(ctx.session || ctx.file);
  const copied = () => {
    if (!ctx.copying) return false;
    if (at - ctx.copying < FORK_GAP) return (ctx.copying = at), true;
    ctx.copying = 0;
    return false;
  };
  if (r.type === 'response_item' && p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
    if (ctx.sub || (ctx.copying && at - ctx.copying < FORK_GAP)) return 0;
    addMessage(dayFor(at), session, `c${hash(p.id || `${ctx.session}|${r.timestamp}|${p.role}`)}`, at);
    return at;
  }
  const model = `codex|${ctx.model || 'codex'}`;
  if (r.type === 'token_usage_record') {
    if (!ctx.model || !p.usage || copied() || !p.response_id) return 0;
    ctx.ledger = true; // these are exact, so the snapshots of this turn are not counted too
    addUsage(dayFor(at), session, model, `r${hash(`${ctx.session}|${p.response_id}`)}`, codexTotals(p.usage));
    return at;
  }
  const info = p.type === 'token_count' && p.info;
  if (!info || !ctx.model) return 0;
  const last = info.last_token_usage;
  const total = info.total_token_usage;
  const unchanged = same(total, ctx.total);
  if (total) ctx.total = { input_tokens: total.input_tokens, output_tokens: total.output_tokens, total_tokens: total.total_tokens };
  if (copied() || ctx.ledger || !last || unchanged) return 0;
  const id = `t${hash(JSON.stringify([ctx.session, total ?? r.timestamp, last]))}`;
  const day = dayFor(at);
  if (id in day.seen) return 0;
  addUsage(day, session, model, id, codexTotals(last));
  return at;
}

// ---- Antigravity: each conversation is a SQLite file of protobuf records (field numbers as in T3 Code) ----
export function protoFields(bytes) {
  const out = new Map();
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const byte = bytes[at++];
      if (byte === undefined || scale > 2 ** 63) throw new Error('bad varint');
      value += (byte & 127) * scale;
      if (byte < 128) return value;
    }
  };
  while (at < bytes.length) {
    const tag = varint();
    const wire = tag % 8;
    let value;
    if (wire === 0) value = varint();
    else {
      const length = wire === 2 ? varint() : wire === 1 ? 8 : wire === 5 ? 4 : -1;
      if (length < 0 || length > bytes.length - at) throw new Error('bad field');
      value = bytes.subarray(at, at + length);
      at += length;
    }
    const number = Math.floor(tag / 8);
    (out.get(number) ?? out.set(number, []).get(number)).push(value);
  }
  return out;
}
const sub = (f, n) => {
  const v = f?.get(n)?.[0];
  try {
    return v instanceof Uint8Array ? protoFields(v) : null;
  } catch {
    return null;
  }
};
const int = (f, n) => (typeof f?.get(n)?.[0] === 'number' ? f.get(n)[0] : 0);
const word = (f, n) => {
  const v = f?.get(n)?.[0];
  return v instanceof Uint8Array ? Buffer.from(v).toString('utf8').trim() : '';
};
const stamp = (f) => (int(f, 1) > 0 ? int(f, 1) * 1000 + Math.floor(int(f, 2) / 1e6) : 0);
const agyName = (s) => {
  const n = s.toLowerCase().replace(/\s*\(([^)]*)\)\s*$/, '-$1').replace(/\s+/g, '-');
  return /^(gemini-\d|claude-|gpt-)/.test(n) ? n : '';
};

/** One row of gen_metadata (step: false) or steps (step: true). */
export function agyRecords(blob, step) {
  const root = protoFields(blob);
  const data = step ? root : sub(root, 1);
  if (!data) return [];
  const about = step ? sub(data, 24) : data;
  const model = agyName(word(about, step ? 12 : 19)) || agyName(word(about, step ? 8 : 21));
  const at = step ? stamp(sub(data, 8)) || stamp(sub(data, 1)) : stamp(sub(sub(data, 9), 4));
  const usages = [sub(data, step ? 9 : 4)];
  for (const retry of data.get(step ? 28 : 17) ?? []) if (retry instanceof Uint8Array) usages.push(sub(protoFields(retry), 2));
  return usages.filter(Boolean).flatMap((u) => {
    const totals = [int(u, 2), Math.max(int(u, 3), int(u, 9) + int(u, 10)), int(u, 5), int(u, 4)];
    const id = [11, 12, 7].map((k) => word(u, k)).find(Boolean);
    return totals.some(Boolean) ? [{ at, model, totals, id }] : [];
  });
}

export function createUsage({ home, dir, env = process.env, pauseMs = 5, now = Date.now, accountRoots = () => [] }) {
  const root = path.join(dir, 'stats');
  const dayFile = (date) => path.join(root, `day-${date}.json`);
  const indexFile = path.join(root, 'files.json');
  const days = new Map(); // date -> {hours, per}: the numbers, without the id sets
  let loaded = false;
  let upTo = 0;

  const read = (file, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  };
  const write = (file, value) => {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };
  const numbers = (d) => ({ hours: d.hours, per: structuredClone(d.per) });

  function load() {
    if (loaded) return;
    loaded = true;
    const index = read(indexFile, {});
    if (index.v !== VERSION) {
      // An older way of counting: our own summaries are thrown away and made again.
      for (const e of list(root)) if (/^(day-.*|files)\.json$/.test(e.name)) fs.rmSync(path.join(root, e.name), { force: true });
      return;
    }
    upTo = index.upTo || 0;
    for (const e of list(root)) {
      const date = /^day-(\d{4}-\d\d-\d\d)\.json$/.exec(e.name)?.[1];
      const d = date && read(dayFile(date), null);
      if (d) days.set(date, numbers(d));
    }
  }

  async function scan() {
    load();
    const offsets = read(indexFile, {}).files || {};
    const open = new Map(); // date -> day with its id sets
    const dayFor = (at) => {
      const date = dayOf(at);
      let d = open.get(date);
      if (!d) open.set(date, (d = read(dayFile(date), null) || emptyDay()));
      return d;
    };
    let unsaved = 0;
    const flush = () => {
      for (const [date, d] of open) {
        write(dayFile(date), d);
        days.set(date, numbers(d));
      }
      write(indexFile, { v: VERSION, files: offsets, upTo });
      open.clear(); // the id sets are read back when needed, not all held at once
      unsaved = 0;
    };

    async function follow(file, size, feed, wanted, ctx) {
      let from = offsets[file]?.o || 0;
      if (size < from) from = 0;
      else Object.assign(ctx, offsets[file]?.c);
      ctx.file = file;
      if (size === from) return;
      // Read in small pieces with the loop in between: a big transcript never holds the event loop.
      const fh = await fs.promises.open(file, 'r');
      try {
        const buf = Buffer.allocUnsafe(CHUNK);
        let carry = [];
        let carried = 0;
        let dropping = false;
        let done = from; // bytes up to the last whole line
        while (from < size) {
          const { bytesRead: n } = await fh.read(buf, 0, Math.min(CHUNK, size - from), from);
          if (!n) break;
          from += n;
          const data = buf.subarray(0, n);
          let start = 0;
          for (let i = data.indexOf(10); i >= 0; i = data.indexOf(10, start)) {
            const piece = data.subarray(start, i);
            start = i + 1;
            if (dropping) dropping = false;
            else {
              const line = carried ? Buffer.concat([...carry, piece]) : piece;
              // Looked for in the bytes first: most of a transcript is records that count for nothing.
              if (wanted.some((w) => line.includes(w))) {
                try {
                  upTo = Math.max(upTo, feed(JSON.parse(line.toString('utf8')), ctx, dayFor) || 0);
                } catch {}
              }
            }
            carry = [];
            carried = 0;
            done = from - n + start;
          }
          if (!dropping && start < n) {
            carry.push(Buffer.from(data.subarray(start)));
            carried += n - start;
            if (carried > MAX_LINE) (carry = []), (carried = 0), (dropping = true);
          }
          const { file: _, ...kept } = ctx;
          offsets[file] = { o: done, c: kept };
          unsaved += n;
          if (unsaved >= FLUSH_EVERY) flush();
          await pause(pauseMs);
        }
      } finally {
        await fh.close();
      }
    }

    // Symlinked folders are not followed, so a linked account home is not read twice.
    function files(at, out = [], depth = 0) {
      for (const e of list(at)) {
        const p = path.join(at, e.name);
        if (e.isDirectory()) depth < 6 && files(p, out, depth + 1);
        else if (e.name.endsWith('.jsonl') && e.name !== 'journal.jsonl') {
          const st = stat(p);
          if (st) out.push({ p, size: st.size, sub: p.includes(`${path.sep}subagents${path.sep}`) });
        }
      }
      return out;
    }
    const wanted = (names) => names.map((s) => Buffer.from(s));
    const claudeHomes = env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CONFIG_DIR.split(',') : [path.join(home, '.claude'), path.join(home, '.config', 'claude')];
    // Account folders too. A moved conversation keeps its ids, so it is counted once.
    for (const at of [...claudeHomes.map((h) => path.join(h.trim(), 'projects')), ...accountRoots('claude')]) {
      for (const f of files(at)) await follow(f.p, f.size, claudeRecord, wanted(['"type":"user"', '"type":"assistant"']), { sub: f.sub });
    }
    const codexHome = env.CODEX_HOME || path.join(home, '.codex');
    for (const at of [...['sessions', 'archived_sessions'].map((name) => path.join(codexHome, name)), ...accountRoots('codex')]) {
      for (const f of files(at)) {
        await follow(f.p, f.size, codexRecord, wanted(['"session_meta"', '"turn_context"', '"token_count"', '"token_usage_record"', '"type":"message"']), {});
      }
    }
    await antigravity(offsets, dayFor, flush);
    await openCode(dayFor);
    flush();
  }

  async function antigravity(offsets, dayFor, flush) {
    let sqlite;
    try {
      sqlite = await import('node:sqlite');
    } catch {
      return;
    }
    let read = 0;
    for (const app of ['antigravity', 'antigravity-cli', 'antigravity-ide', 'antigravity-backup']) {
      const folder = path.join(home, '.gemini', app, 'conversations');
      for (const e of list(folder)) {
        const file = path.join(folder, e.name);
        const st = e.name.endsWith('.db') && stat(file);
        if (!st) continue;
        const changed = `${st.size}:${stat(`${file}-wal`)?.mtimeMs ?? 0}:${st.mtimeMs}`;
        if (offsets[file]?.o === changed) continue;
        let db;
        try {
          db = new sqlite.DatabaseSync(file, { readOnly: true });
          const tables = new Set(db.prepare("select name from sqlite_master where type='table'").all().map((t) => t.name));
          const session = hash(e.name);
          // The same call is written both as a step and as a generation: its id, else its place, names it once.
          const generations = new Set();
          for (const [table, column, step] of [['gen_metadata', 'data', false], ['steps', 'metadata', true]]) {
            if (!tables.has(table)) continue;
            for (const row of db.prepare(`select idx, ${column} as data from ${table} order by idx`).iterate()) {
              if (!(row.data instanceof Uint8Array)) continue;
              let found = [];
              try {
                found = agyRecords(row.data, step);
              } catch {}
              found.forEach((r, n) => {
                if (!step) generations.add(row.idx);
                else if (!r.id && generations.has(row.idx)) return;
                const at = r.at || st.mtimeMs;
                upTo = Math.max(upTo, at);
                addUsage(dayFor(at), session, `antigravity|${r.model || 'gemini'}`, `g${hash(r.id || `${e.name}|${row.idx}|${n}`)}`, r.totals);
              });
            }
          }
          offsets[file] = { o: changed };
        } catch {
        } finally {
          db?.close();
        }
        if (++read % 10 === 0) flush();
        await pause(pauseMs);
      }
    }
  }

  // OpenCode keeps a database; only ids, times and counts are selected, never any text.
  async function openCode(dayFor) {
    const db = path.join(home, '.local', 'share', 'opencode', 'opencode.db');
    if (!fs.existsSync(db)) return;
    const t = (name) => `json_extract(data,'$.tokens.${name}')`;
    const sql = `select id, session_id, time_created, json_extract(data,'$.role'), json_extract(data,'$.modelID'), ${t('input')}, ${t('output')}, ${t('reasoning')}, ${t('cache.read')}, ${t('cache.write')} from message`;
    const out = await new Promise((resolve) => execFile('sqlite3', ['-readonly', '-separator', '\t', db, sql], { env, timeout: 30_000, maxBuffer: 32 << 20 }, (e, o) => resolve(e ? '' : String(o))));
    for (const line of out.split('\n')) {
      const [id, session, at, role, model, input, output, reasoning, cacheRead, cacheWrite] = line.split('\t');
      if (!(Number(at) > 0)) continue;
      upTo = Math.max(upTo, Number(at));
      const day = dayFor(Number(at));
      addMessage(day, hash(session), `o${hash(id)}`, Number(at));
      if (role === 'assistant') {
        addUsage(day, hash(session), `opencode|${model || 'opencode'}`, `p${hash(id)}`, [Number(input), num(Number(output)) + num(Number(reasoning)), Number(cacheRead), Number(cacheWrite)]);
      }
    }
  }

  return {
    scan,
    load,
    days: () => days,
    upTo: () => upTo,
    now,
  };
}

/** Numbers only, for sending to the gateway: the last `count` days. */
export function usageReport(days, count = 120, now = Date.now()) {
  const since = dayOf(now - count * 86_400_000);
  return Object.fromEntries([...days].filter(([date]) => date > since).map(([date, d]) => [date, d.per]));
}

const ID = /^[A-Za-z0-9_-]{8,16}$/;
const MODEL = /^(claude|codex|antigravity|opencode)\|[A-Za-z0-9._:\/\[\]-]{1,80}$/;
/** What another machine says, checked: {date: {session: {m, k: {"tool|model": [4 numbers]}}}}. */
export function cleanUsage(u) {
  const out = {};
  for (const [date, per] of Object.entries(u && typeof u === 'object' ? u : {}).slice(0, 400)) {
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || !per || typeof per !== 'object') continue;
    out[date] = {};
    for (const [session, s] of Object.entries(per).slice(0, 2000)) {
      if (!ID.test(session)) continue;
      const k = {};
      for (const [model, n] of Object.entries(s?.k || {}).slice(0, 40)) {
        if (MODEL.test(model) && Array.isArray(n) && n.length === 4) k[model] = n.map(num);
      }
      out[date][session] = { m: num(s?.m), k };
    }
  }
  return out;
}

/** One day from two computers. A session on both (copied or moved) is counted once: the larger of each number. */
export function mergeSessions(mine = {}, theirs = {}) {
  const out = structuredClone(mine);
  for (const [session, s] of Object.entries(theirs)) {
    const have = (out[session] ??= { m: 0, k: {} });
    have.m = Math.max(have.m, s.m);
    for (const [model, n] of Object.entries(s.k)) have.k[model] = (have.k[model] || [0, 0, 0, 0]).map((v, i) => Math.max(v, n[i]));
  }
  return out;
}
