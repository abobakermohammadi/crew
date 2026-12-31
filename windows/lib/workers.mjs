// Sub-agents recorded on disk: Claude Code's subagents folders and Codex's spawned threads.
// Only titles their lead gave them and tool names leave this file, never prompts or replies.
import path from 'node:path';
import { contextFrom } from './context.mjs';
import { createCache, head, list, stat, tail } from './files.mjs';
import { baseName, cut, oneLine } from './text.mjs';

const RECENT = 36 * 3600_000;
const QUIET = 2 * 60_000; // writes this fresh mean it is working
const STUCK = 30 * 60_000; // an open tool call may run this long
const HEAD = 96 * 1024;
const TAIL = 64 * 1024;
const DEEP = 512 * 1024; // Claude writes large request records between messages

const toolLine = (name, input = {}) => {
  const file = input?.file_path || input?.notebook_path;
  return cut(file ? `${name} ${baseName(file)}` : String(name), 60);
};

function claudeTail(file, size) {
  let records = tail(file, size, TAIL);
  if (!records.some((r) => r.type === 'assistant')) records = tail(file, size, DEEP);
  const out = { doing: '', model: '', end: 'open', cwd: '', context: contextFrom(records.map((r) => ({ ...r, isSidechain: false }))) };
  for (const r of records) {
    if (r.cwd) out.cwd = r.cwd;
    if (r.type === 'assistant') {
      const m = r.message || {};
      if (m.model && m.model !== '<synthetic>') out.model = m.model;
      const parts = Array.isArray(m.content) ? m.content : [];
      const tool = parts.filter((p) => p?.type === 'tool_use').pop();
      if (tool) out.doing = toolLine(tool.name, tool.input);
      else if (parts.some((p) => p?.type === 'text')) out.doing = 'Writing';
      out.end = r.isApiErrorMessage ? 'error' : tool || m.stop_reason === 'tool_use' ? 'open' : m.stop_reason ? 'turn' : 'open';
    } else if (r.type === 'user') out.end = 'open';
  }
  return out;
}

function claudeState({ finished, end, mtime, metaTime }, now) {
  const age = now - mtime;
  const resumed = finished && mtime > metaTime + 5000 && age < QUIET;
  if (end === 'error') return age < STUCK ? 'failed' : 'idle';
  if ((finished || end === 'turn') && !resumed) return 'done';
  return age < STUCK ? 'working' : 'idle';
}

/** Claude title for a session that Phone Deck does not list. */
function claudeLead(file, st) {
  const out = { title: '', cwd: '' };
  for (const r of tail(file, st.size, TAIL)) {
    if (r.cwd) out.cwd = r.cwd;
    if (r.type === 'custom-title' || r.type === 'ai-title') out.title = r.customTitle || r.aiTitle || out.title;
  }
  return out;
}

export function createClaudeWorkers({ home, more = () => [] }) {
  const root = path.join(home, '.claude', 'projects');
  const transcripts = createCache(1500);
  const metas = createCache(1500);
  const leads = createCache(200);
  const parents = new Map(); // agent id -> parent agent id, once found

  // Flat folder, plus one folder per workflow run.
  function agentFiles(dir, out = [], depth = 0) {
    for (const e of list(dir)) {
      if (e.isDirectory()) {
        if (depth < 2 && e.name !== 'model-calls') agentFiles(path.join(dir, e.name), out, depth + 1);
      } else if (/^agent-[\w-]+\.jsonl$/.test(e.name)) out.push(path.join(dir, e.name));
    }
    return out;
  }

  // A worker's parent is whichever sibling made the tool call that started it.
  function parentOf(worker, siblings) {
    if (worker.depth <= 1 || !worker.toolUseId) return null;
    if (parents.has(worker.id)) return parents.get(worker.id);
    const hit = siblings.find((s) => s.depth === worker.depth - 1 &&
      tail(s.file, s.size, DEEP).some((r) => r.type === 'assistant' && r.message?.content?.some?.((p) => p?.id === worker.toolUseId)));
    if (hit) parents.set(worker.id, hit.id);
    if (parents.size > 2000) parents.delete(parents.keys().next().value);
    return hit?.id ?? null;
  }

  return function scan(now) {
    const workers = [];
    const sessions = new Map(); // session id -> {file, at, lead()} for sessions that have workers
    for (const [base, project] of [root, ...more()].flatMap((base) => list(base).map((project) => [base, project]))) {
      if (!project.isDirectory()) continue;
      const dir = path.join(base, project.name);
      for (const e of list(dir)) {
        if (!e.isDirectory() || e.name === 'memory') continue;
        const files = agentFiles(path.join(dir, e.name, 'subagents'));
        if (!files.length) continue;
        const main = path.join(dir, `${e.name}.jsonl`);
        const mainStat = stat(main);
        const found = [];
        for (const file of files) {
          const st = stat(file);
          if (st && now - st.mtimeMs < RECENT) found.push({ file, st, size: st.size, id: path.basename(file, '.jsonl') });
        }
        // Active means the session or any of its workers wrote lately.
        if (!found.length) continue;
        for (const w of found) {
          const metaFile = w.file.replace(/\.jsonl$/, '.meta.json');
          const ms = stat(metaFile);
          const meta = ms ? metas(metaFile, ms, () => head(metaFile, HEAD)[0] || {}) : {};
          Object.assign(w, { meta, metaTime: ms?.mtimeMs || 0, depth: Number(meta.spawnDepth) || 1, toolUseId: meta.toolUseId });
        }
        if (mainStat && !(sessions.get(e.name)?.at > mainStat.mtimeMs)) {
          sessions.set(e.name, {
            file: main,
            at: mainStat.mtimeMs,
            lead: () => leads(main, mainStat, () => claudeLead(main, mainStat)),
          });
        }
        for (const w of found) {
          const t = transcripts(w.file, w.st, () => claudeTail(w.file, w.size));
          const parent = parentOf(w, found);
          workers.push({
            key: w.id,
            parentKey: parent ?? e.name,
            tool: 'Claude Code',
            kind: 'claude',
            title: oneLine(w.meta.description || w.meta.agentType || 'Sub-agent'),
            doing: t.doing,
            context: t.context,
            model: t.model || (typeof w.meta.model === 'string' ? w.meta.model : ''),
            cwd: t.cwd,
            at: w.st.mtimeMs,
            state: claudeState({ finished: w.meta.finished === true, end: t.end, mtime: w.st.mtimeMs, metaTime: w.metaTime }, now),
            file: w.file,
          });
        }
      }
    }
    return { workers, sessions };
  };
}

const userText = (p) => (Array.isArray(p?.content) ? p.content.map((c) => c?.text || '').join(' ') : '');

function codexHead(file) {
  const records = head(file, HEAD);
  const meta = records.find((r) => r.type === 'session_meta')?.payload || {};
  const spawn = meta.source?.subagent?.thread_spawn;
  const first = records.find((r) => r.payload?.type === 'message' && r.payload.role === 'user' && !/^\s*[<#]/.test(userText(r.payload)));
  return {
    id: typeof meta.id === 'string' ? meta.id : '',
    parent: spawn?.parent_thread_id || meta.parent_thread_id || null,
    name: oneLine([spawn?.agent_nickname ?? meta.agent_nickname, spawn?.agent_role ?? meta.agent_role].filter(Boolean).join(' · ')),
    cwd: typeof meta.cwd === 'string' ? meta.cwd : '',
    title: cut(oneLine(userText(first?.payload)), 70),
    model: records.find((r) => r.type === 'turn_context')?.payload?.model || '',
  };
}

function codexTail(file, size) {
  const records = tail(file, size, TAIL);
  const out = { end: '', doing: '', context: contextFrom(records) };
  for (const r of records) {
    const type = r.payload?.type;
    if (r.type === 'event_msg') {
      if (type === 'task_started') out.end = 'open';
      else if (type === 'task_complete') out.end = 'turn';
      else if (type === 'turn_aborted') out.end = 'aborted';
      else if (type === 'error' || type === 'turn_failed' || type === 'stream_error') out.end = 'error';
    } else if (type === 'function_call' || type === 'custom_tool_call') out.doing = cut(String(r.payload.name || 'tool'), 60);
    else if (type === 'message' && r.payload.role === 'assistant') out.doing = 'Writing';
  }
  return out;
}

export function createCodexWorkers({ home, more = () => [] }) {
  const root = path.join(home, '.codex', 'sessions');
  const heads = createCache(600);
  const tails = createCache(200);

  function files(dir, now, out, depth = 0) {
    for (const e of list(dir)) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) depth < 3 && files(p, now, out, depth + 1);
      else if (e.name.endsWith('.jsonl')) {
        const st = stat(p);
        if (st && now - st.mtimeMs < RECENT) out.push({ file: p, st });
      }
    }
    return out;
  }

  return function scan(now) {
    const threads = new Map(); // thread id -> record
    for (const { file, st } of [root, ...more()].flatMap((base) => files(base, now, []))) {
      // The first lines never change once written.
      const h = heads(file, { mtimeMs: 0, size: Math.min(st.size, HEAD) }, () => codexHead(file));
      // A moved conversation is in two places: the newest counts.
      if (!h.id || threads.get(h.id)?.at > st.mtimeMs) continue;
      threads.set(h.id, {
        ...h,
        file,
        at: st.mtimeMs,
        read: () => tails(file, st, () => codexTail(file, st.size)),
      });
    }
    const workers = [];
    const parentIds = new Set([...threads.values()].map((t) => t.parent).filter(Boolean));
    for (const t of threads.values()) {
      if (!t.parent && !parentIds.has(t.id)) continue;
      const { end, doing, context } = t.read();
      const age = now - t.at;
      const state = end === 'error' ? (age < STUCK ? 'failed' : 'idle')
        : end === 'turn' ? 'done'
        : end === 'open' && age < STUCK ? 'working'
        : 'idle';
      workers.push({
        key: t.id,
        parentKey: t.parent,
        tool: 'Codex',
        kind: 'codex',
        title: t.parent ? t.name || 'Codex worker' : t.title || 'Codex session',
        doing,
        context,
        model: t.model,
        cwd: t.cwd,
        at: t.at,
        state,
        file: t.file,
      });
    }
    return { workers };
  };
}
