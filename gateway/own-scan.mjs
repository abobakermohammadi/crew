// The list of this Mac's agent sessions. The record reading comes from the owner's earlier Phone Deck
// (hub/scan.mjs), so ids, titles and states stayed the same. Lean: a folder is listed again only when it
// changed, a file is read again only when it changed, older files are looked at once a minute.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createCache, head, list, stat, tail } from './files.mjs';

const HOURS = 36;
const DEEP = 60_000;
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((p) => p && /^(text|input_text|output_text)$/.test(p.type)).map((p) => p.text).join(' ') : '');
const clean = (t, n = 140) => String(t || '').replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const baseName = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
const projectName = (cwd) => (!cwd ? '' : cwd.includes('scratch-workspaces') ? 'no folder' : baseName(cwd.trim()));
export function stateFor(age, finished) {
  if (age < 75_000) return finished ? 'waiting' : 'working';
  if (age < 30 * 60_000) return finished ? 'waiting' : 'idle';
  return 'idle';
}

function claude(file, size) {
  let title = '', prompt = '', said = '', cwd = '', lastType = '', model = '', finished = false;
  for (const r of tail(file, size, 256 * 1024)) {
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

function codex(file, size) {
  const first = head(file, 256 * 1024).slice(0, 60);
  const last = tail(file, size, 160 * 1024);
  const meta = first.find((r) => r.type === 'session_meta')?.payload || {};
  const user = [...first, ...last].find((r) => r.payload?.type === 'message' && r.payload.role === 'user' && !/^<|^#/.test(textOf(r.payload.content).trim()));
  let finished = false, said = '', model = '';
  for (const r of last) {
    const t = r.payload?.type;
    if (t === 'task_complete' || t === 'turn_aborted') (finished = true), (said = r.payload.last_agent_message || said);
    if (t === 'task_started') finished = false;
    if (t === 'message' && r.payload.role === 'assistant') said = textOf(r.payload.content) || said;
    if (r.type === 'turn_context' && r.payload?.model) model = r.payload.model;
  }
  const bot = /bot|exec/i.test(meta.originator || '') || meta.source === 'exec';
  return {
    tool: bot ? 'Codex bot' : 'Codex', id: meta.id || path.basename(file, '.jsonl'),
    title: clean(textOf(user?.payload?.content), 70) || 'Codex session', doing: clean(said, 160), cwd: meta.cwd || '', model, finished,
  };
}

/** Every .jsonl under a folder with its last change, listing and looking as little as possible. */
export function createTree(root, { deepMs = DEEP, now = Date.now } = {}) {
  const dirs = new Map(); // path -> {mtime, subs, files: Map path -> {m, size}}
  let deepAt = 0;
  const counts = { listed: 0, looked: 0 };

  function walk(dir, depth, cutoff, deep, out, seen) {
    const st = stat(dir);
    if (!st?.isDirectory()) return;
    seen.add(dir);
    let d = dirs.get(dir);
    if (!d || d.mtime !== st.mtimeMs) {
      const old = d?.files;
      d = { mtime: st.mtimeMs, subs: [], files: new Map() };
      counts.listed++;
      for (const e of list(dir)) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) e.name !== 'subagents' && d.subs.push(p);
        else if (e.name.endsWith('.jsonl')) d.files.set(p, old?.get(p) ?? null);
      }
      dirs.set(dir, d);
    }
    for (const [file, had] of d.files) {
      let f = had;
      // Recent files every time; a quiet old one only on the slow round.
      if (!f || deep || f.m >= cutoff) {
        const s = stat(file);
        counts.looked++;
        if (!s) continue;
        d.files.set(file, (f = { m: s.mtimeMs, size: s.size }));
      }
      if (f.m >= cutoff) out.push({ file, st: { mtimeMs: f.m, size: f.size } });
    }
    if (depth < 6) for (const sub of d.subs) walk(sub, depth + 1, cutoff, deep, out, seen);
  }

  const read = () => {
    const t = now();
    const deep = t - deepAt >= deepMs;
    if (deep) deepAt = t;
    const out = [];
    const seen = new Set();
    walk(root, 0, t - HOURS * 3600_000, deep, out, seen);
    for (const dir of dirs.keys()) if (!seen.has(dir)) dirs.delete(dir);
    return out.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  };
  read.counts = counts;
  return read;
}

export function createScan({ home, env, deepMs, now = Date.now }) {
  const sources = [
    { tree: createTree(path.join(home, '.claude', 'projects'), { deepMs, now }), parse: claude, most: 25, cache: createCache(100) },
    { tree: createTree(path.join(home, '.codex', 'sessions'), { deepMs, now }), parse: codex, most: 15, cache: createCache(100) },
  ];
  const db = path.join(home, '.gemini', 'antigravity', 'conversation_summaries.db');
  let agy = { stamp: '', rows: [] };

  function antigravity() {
    const st = stat(db);
    if (!st) return Promise.resolve([]);
    const wal = stat(`${db}-wal`);
    const stamp = `${st.mtimeMs}:${st.size}:${wal?.mtimeMs}:${wal?.size}`;
    if (stamp === agy.stamp) return Promise.resolve(agy.rows);
    return new Promise((resolve) => {
      execFile('sqlite3', ['-json', db, "select conversation_id id, title, substr(preview,1,300) preview, status, last_modified_time t, workspace_uris w, not_fully_idle busy from conversation_summaries where parent_conversation_id='' order by last_modified_time desc limit 12"],
        { env, timeout: 5000, maxBuffer: 1 << 20 }, (error, out) => {
          if (error) return resolve(agy.rows);
          let rows = [];
          try {
            rows = JSON.parse(out || '[]');
          } catch {}
          agy = { stamp, rows };
          resolve(rows);
        });
    });
  }

  return async function scan() {
    const t = now();
    const sessions = sources.flatMap(({ tree, parse, most, cache }) => tree().slice(0, most).map(({ file, st }) => {
      const { finished, model, ...s } = cache(file, st, () => parse(file, st.size));
      return { ...s, file, project: projectName(s.cwd), at: Math.round(st.mtimeMs), state: stateFor(t - st.mtimeMs, finished), ...(model ? { model } : {}) };
    }));
    for (const r of await antigravity()) {
      const at = Date.parse(String(r.t).replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')) || 0;
      if (t - at >= HOURS * 3600_000) continue;
      let cwd = '';
      try {
        cwd = decodeURIComponent((JSON.parse(r.w || '[]')[0] || '').replace('file://', ''));
      } catch {}
      const running = /RUNNING|ACTIVE|BUSY/i.test(r.status) || r.busy === 1;
      sessions.push({
        tool: 'Antigravity', id: r.id, file: db, title: clean(r.title || r.preview, 70) || 'Antigravity task',
        doing: clean(r.preview, 160), project: projectName(cwd), cwd, at, state: running ? 'working' : stateFor(t - at, true),
      });
    }
    return sessions.sort((a, b) => b.at - a.at);
  };
}
