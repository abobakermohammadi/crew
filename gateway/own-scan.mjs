// The list of this Mac's agent sessions. Never blocks: file times decide what is newest, only the last 64 KB of a
// file is read, and at most two files are read at a time. What was read is kept on disk (an index, mode 0600),
// so the next start has the list at once. Files older than 14 days are only listed on demand (scan.older).
// Antigravity's list comes from sqlite3: it is asked in the background and shown from the next look.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const HOURS = 36;
const DEEP = 60_000;
const DAY = 24 * 3600_000;
const WINDOW = 14 * DAY;
const HOT = 3600_000; // a file changed within the hour is looked at on every round
const TAIL = 64 * 1024;
const MAX_INDEX = 2000;
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((p) => p && /^(text|input_text|output_text)$/.test(p.type)).map((p) => p.text).join(' ') : '');
const clean = (t, n = 140) => String(t || '').replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const baseName = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
const projectName = (cwd) => (!cwd ? '' : cwd.includes('scratch-workspaces') ? 'no folder' : baseName(cwd.trim()));
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
export function stateFor(age, finished) {
  if (age < 75_000) return finished ? 'waiting' : 'working';
  if (age < 30 * 60_000) return finished ? 'waiting' : 'idle';
  return 'idle';
}

const statA = (file) => fs.promises.stat(file).catch(() => null);
const listA = (dir) => fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);

/** At most `max` tasks at a time; the rest wait their turn (the event loop is never held by them). */
export function createGate(max = 2) {
  let active = 0;
  const waiting = [];
  const next = () => {
    if (active >= max || !waiting.length) return;
    active++;
    waiting.shift()();
  };
  return (task) => new Promise((resolve, reject) => {
    waiting.push(() => Promise.resolve().then(task).then(resolve, reject).finally(() => {
      active--;
      next();
    }));
    next();
  });
}

/** The last `bytes` of a file as text, without its first (maybe cut) line. Reads only that part. */
export async function readTail(file, size, bytes = TAIL) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const start = Math.max(0, size - bytes);
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, start);
    const text = buf.toString('utf8', 0, bytesRead);
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    await fh.close();
  }
}

function parseLines(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {} // a half line at either end
  }
  return out;
}

function claude(text, file) {
  let title = '', prompt = '', said = '', cwd = '', lastType = '', model = '', finished = false;
  for (const r of parseLines(text)) {
    if (r.type === 'custom-title' || r.type === 'ai-title') title = r.customTitle || r.aiTitle || title;
    if (r.type === 'summary' && !title) title = r.summary;
    if (r.type === 'last-prompt') prompt = r.lastPrompt || prompt;
    if (r.cwd) cwd = r.cwd;
    if (r.type === 'assistant') {
      const parts = r.message?.content || [];
      said = textOf(parts) || said;
      finished = !(Array.isArray(parts) && parts.some((p) => p?.type === 'tool_use')) && r.message?.stop_reason !== 'tool_use';
      lastType = 'assistant';
      if (r.message?.model && r.message.model !== '<synthetic>') model = r.message.model;
    }
    if (r.type === 'user') {
      const t = textOf(r.message?.content);
      if (t && !/^<|tool_result/.test(t)) prompt ||= t;
      finished = false;
      lastType = 'user';
    }
  }
  return {
    tool: 'Claude Code', id: path.basename(file, '.jsonl'), title: clean(title || prompt, 70) || 'Claude session',
    doing: clean(said || prompt, 160), cwd, model, finished: finished && lastType === 'assistant',
  };
}

function codex(text, file) {
  const records = parseLines(text);
  const meta = records.find((r) => r.type === 'session_meta')?.payload || {};
  const user = records.find((r) => r.payload?.type === 'message' && r.payload.role === 'user' && !/^<|^#/.test(textOf(r.payload.content).trim()));
  let finished = false, said = '', model = '', cwd = meta.cwd || '';
  for (const r of records) {
    const t = r.payload?.type;
    if (t === 'task_complete' || t === 'turn_aborted') (finished = true), (said = r.payload.last_agent_message || said);
    if (t === 'task_started') finished = false;
    if (t === 'message' && r.payload.role === 'assistant') said = textOf(r.payload.content) || said;
    if (r.type === 'turn_context' && r.payload?.model) model = r.payload.model;
    if (r.type === 'turn_context' && r.payload?.cwd && !cwd) cwd = r.payload.cwd;
  }
  const bot = /bot|exec/i.test(meta.originator || '') || meta.source === 'exec';
  return {
    tool: bot ? 'Codex bot' : 'Codex', id: meta.id || UUID.exec(file)?.[1] || path.basename(file, '.jsonl'),
    title: clean(textOf(user?.payload?.content), 70) || 'Codex session', doing: clean(said, 160), cwd, model, finished,
  };
}

/**
 * Every .jsonl under a folder with its last change. Folders are listed again only when they changed; a file is
 * looked at again on every round while it is hot (changed within the hour), and on the slow round otherwise.
 * `back` is how far back to look (default: the 14-day window).
 */
export function createTree(root, { deepMs = DEEP, now = Date.now, gate = createGate(2) } = {}) {
  const dirs = new Map(); // path -> {mtime, subs, files: Map path -> {m, size}}
  let deepAt = 0;
  const counts = { listed: 0, looked: 0 };

  async function walk(dir, depth, cutoff, deep, out, seen, t) {
    const st = await gate(() => statA(dir));
    if (!st?.isDirectory()) return;
    seen.add(dir);
    let d = dirs.get(dir);
    if (!d || d.mtime !== st.mtimeMs) {
      const old = d?.files;
      d = { mtime: st.mtimeMs, subs: [], files: new Map() };
      counts.listed++;
      for (const e of await gate(() => listA(dir))) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) e.name !== 'subagents' && d.subs.push(p);
        else if (e.name.endsWith('.jsonl')) d.files.set(p, old?.get(p) ?? null);
      }
      dirs.set(dir, d);
    }
    for (const [file, had] of d.files) {
      let f = had;
      // Hot files every round; a quiet one only on the slow round.
      if (!f || deep || f.m >= t - HOT) {
        const s = await gate(() => statA(file));
        counts.looked++;
        if (!s) continue;
        d.files.set(file, (f = { m: s.mtimeMs, size: s.size }));
      }
      if (f.m >= cutoff) out.push({ file, st: { mtimeMs: f.m, size: f.size } });
    }
    if (depth < 6) for (const sub of d.subs) await walk(sub, depth + 1, cutoff, deep, out, seen, t);
  }

  async function read({ back = WINDOW } = {}) {
    const t = now();
    const deep = t - deepAt >= deepMs;
    if (deep) deepAt = t;
    const out = [];
    const seen = new Set();
    await walk(root, 0, back === Infinity ? -Infinity : t - back, deep, out, seen, t);
    for (const dir of dirs.keys()) if (!seen.has(dir)) dirs.delete(dir);
    return out.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  }
  read.counts = counts;
  return read;
}

/** What was read per file, kept on disk: a file that did not change is not read again, even after a restart. */
function createIndex(dir) {
  const file = dir ? path.join(dir, 'index', 'sessions.json') : null;
  const map = new Map(); // path -> {m, size, v, seen}
  let timer = null;
  const loaded = file
    ? fs.promises.readFile(file, 'utf8').then((text) => {
      const saved = JSON.parse(text);
      if (saved?.v === 1 && saved.files) for (const [k, e] of Object.entries(saved.files)) map.set(k, e);
    }, () => {})
    : Promise.resolve();
  const save = () => {
    if (!file || timer) return;
    timer = setTimeout(async () => {
      timer = null;
      const keep = [...map.entries()].sort((a, b) => b[1].seen - a[1].seen).slice(0, MAX_INDEX);
      try {
        await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        const tmp = `${file}.${process.pid}.tmp`;
        await fs.promises.writeFile(tmp, JSON.stringify({ v: 1, files: Object.fromEntries(keep) }), { mode: 0o600 });
        await fs.promises.rename(tmp, file);
      } catch {}
    }, 2000);
    timer.unref();
  };
  return {
    loaded,
    get: (key, st) => {
      const e = map.get(key);
      return e && e.m === st.mtimeMs && e.size === st.size ? e.v : null;
    },
    set: (key, st, v, t) => {
      map.set(key, { m: st.mtimeMs, size: st.size, v, seen: t });
      save();
    },
  };
}

export function createScan({ home, env, deepMs, now = Date.now, dir, gate = createGate(2) }) {
  const index = createIndex(dir);
  const sources = [
    { tree: createTree(path.join(home, '.claude', 'projects'), { deepMs, now, gate }), parse: claude, most: 25 },
    { tree: createTree(path.join(home, '.codex', 'sessions'), { deepMs, now, gate }), parse: codex, most: 15 },
  ];
  const db = path.join(home, '.gemini', 'antigravity', 'conversation_summaries.db');
  let agy = { stamp: '', rows: [] };
  let agyBusy = false;

  // Asked in the background; the rows are shown from the next look (never waited for).
  async function antigravity() {
    if (agyBusy) return;
    const st = await statA(db);
    if (!st) return;
    const wal = await statA(`${db}-wal`);
    const stamp = `${st.mtimeMs}:${st.size}:${wal?.mtimeMs}:${wal?.size}`;
    if (stamp === agy.stamp) return;
    agyBusy = true;
    execFile('sqlite3', ['-json', db, "select conversation_id id, title, substr(preview,1,300) preview, status, last_modified_time t, workspace_uris w, not_fully_idle busy from conversation_summaries where parent_conversation_id='' order by last_modified_time desc limit 12"],
      { env, timeout: 5000, maxBuffer: 1 << 20 }, (error, out) => {
        agyBusy = false;
        if (error) return;
        try {
          agy = { stamp, rows: JSON.parse(out || '[]') };
        } catch {}
      });
  }

  async function sessionOf(file, st, parse, t) {
    const hit = index.get(file, st);
    if (hit) return hit;
    const v = parse(await gate(() => readTail(file, st.size)), file);
    index.set(file, st, v, t);
    return v;
  }

  async function sessionsFrom(files, t) {
    await index.loaded;
    const out = [];
    for (const { source, f } of files) {
      const { finished, model, ...s } = await sessionOf(f.file, f.st, source.parse, t);
      out.push({ ...s, file: f.file, project: projectName(s.cwd), at: Math.round(f.st.mtimeMs), state: stateFor(t - f.st.mtimeMs, finished), ...(model ? { model } : {}) });
    }
    return out;
  }

  async function agyRows(t) {
    void antigravity().catch(() => {});
    const out = [];
    for (const r of agy.rows) {
      const at = Date.parse(String(r.t).replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')) || 0;
      if (t - at >= HOURS * 3600_000) continue;
      let cwd = '';
      try {
        cwd = decodeURIComponent((JSON.parse(r.w || '[]')[0] || '').replace('file://', ''));
      } catch {}
      const running = /RUNNING|ACTIVE|BUSY/i.test(r.status) || r.busy === 1;
      out.push({
        tool: 'Antigravity', id: r.id, file: db, title: clean(r.title || r.preview, 70) || 'Antigravity task',
        doing: clean(r.preview, 160), project: projectName(cwd), cwd, at, state: running ? 'working' : stateFor(t - at, true),
      });
    }
    return out;
  }

  async function scan() {
    const t = now();
    const files = [];
    for (const source of sources) {
      for (const f of (await source.tree()).slice(0, source.most)) files.push({ source, f });
    }
    const sessions = await sessionsFrom(files, t);
    for (const s of await agyRows(t)) sessions.push(s);
    return sessions.sort((a, b) => b.at - a.at);
  }

  /** Older than the window: only when asked. The newest `limit` of them. */
  scan.older = async (limit = 40) => {
    const t = now();
    const files = [];
    for (const source of sources) {
      for (const f of (await source.tree({ back: Infinity })).filter((x) => x.st.mtimeMs < t - WINDOW).slice(0, limit)) files.push({ source, f });
    }
    return (await sessionsFrom(files, t)).sort((a, b) => b.at - a.at);
  };
  return scan;
}
