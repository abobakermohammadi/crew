// The Claude Code and Codex sessions of this user: title, folder name, state. Reads only the ends of files.
import path from 'node:path';
import { createCache, head, list, stat, tail } from './lib/files.mjs';
import { baseName, cut, oneLine } from './lib/text.mjs';

const RECENT = 36 * 3600_000;
const FRESH = 75_000;
const YOUR_TURN = 30 * 60_000;
const TAIL = 128 * 1024;
const BLOCKING = new Set(['AskUserQuestion', 'ExitPlanMode']);

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p?.text || '').join(' ') : '');
const typed = (t) => (t && !/^\s*[<#[]/.test(t) ? t : '');

function claude(file, size) {
  const out = { title: '', prompt: '', said: '', cwd: '', model: '', end: 'open', asking: false };
  for (const r of tail(file, size, TAIL)) {
    if (r.cwd) out.cwd = r.cwd;
    if (r.type === 'custom-title' || r.type === 'ai-title') out.title = r.customTitle || r.aiTitle || out.title;
    if (r.type === 'assistant') {
      const m = r.message || {};
      const parts = Array.isArray(m.content) ? m.content : [];
      if (m.model && m.model !== '<synthetic>') out.model = m.model;
      const tool = parts.filter((p) => p?.type === 'tool_use').pop();
      const text = textOf(parts).trim();
      if (tool) out.said = String(tool.name);
      else if (text) out.said = text;
      out.asking = BLOCKING.has(tool?.name);
      out.end = r.isApiErrorMessage ? 'error' : !tool && m.stop_reason && m.stop_reason !== 'tool_use' ? 'turn' : 'open';
    } else if (r.type === 'user' && !r.isMeta) {
      const text = textOf(r.message?.content);
      out.prompt ||= typed(text);
      out.asking = false;
      out.end = text.startsWith('[Request interrupted') ? 'turn' : 'open';
    }
  }
  return out;
}

function codexHead(file) {
  const records = head(file, 96 * 1024);
  const meta = records.find((r) => r.type === 'session_meta')?.payload || {};
  const first = records.find((r) => r.payload?.type === 'message' && r.payload.role === 'user' && typed(textOf(r.payload.content)));
  return { id: typeof meta.id === 'string' ? meta.id : '', cwd: typeof meta.cwd === 'string' ? meta.cwd : '', title: textOf(first?.payload.content) };
}

function codexTail(file, size) {
  const out = { said: '', model: '', end: 'open' };
  for (const r of tail(file, size, TAIL)) {
    const p = r.payload || {};
    if (r.type === 'turn_context') out.model = p.model || out.model;
    if (p.type === 'task_started') out.end = 'open';
    else if (p.type === 'task_complete' || p.type === 'turn_aborted') out.end = 'turn';
    else if (p.type === 'error' || p.type === 'turn_failed' || p.type === 'stream_error') out.end = 'error';
    if (p.type === 'message' && p.role === 'assistant') out.said = textOf(p.content);
    else if (p.type === 'function_call' || p.type === 'custom_tool_call') out.said = String(p.name || 'tool');
  }
  return out;
}

export function leadState({ end, asking }, age) {
  if (end === 'error') return age < YOUR_TURN ? 'failed' : 'idle';
  if (asking) return age < RECENT ? 'waiting' : 'idle';
  if (end === 'turn') return age < YOUR_TURN ? 'done' : 'idle';
  return age < FRESH ? 'working' : 'idle'; // a longer quiet tool call is caught by the busy claude process
}

export function createLeads({ home }) {
  const claudeTails = createCache(100);
  const codexHeads = createCache(100);
  const codexTails = createCache(100);
  const claudeRoot = path.join(home, '.claude', 'projects');
  const codexRoot = path.join(home, '.codex', 'sessions');

  function recent(file, now, out) {
    const st = stat(file);
    if (st && now - st.mtimeMs < RECENT) out.push({ file, st });
  }
  function codexFiles(dir, now, out, depth = 0) {
    for (const e of list(dir)) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) depth < 3 && codexFiles(p, now, out, depth + 1);
      else if (e.name.endsWith('.jsonl')) recent(p, now, out);
    }
    return out;
  }
  const newest = (files, n) => files.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs).slice(0, n);

  return function scan(now = Date.now()) {
    const out = [];
    const found = [];
    for (const project of list(claudeRoot)) {
      if (!project.isDirectory()) continue;
      const dir = path.join(claudeRoot, project.name);
      for (const e of list(dir)) if (e.isFile() && e.name.endsWith('.jsonl')) recent(path.join(dir, e.name), now, found);
    }
    const make = (tool, id, file, st, t, title) => ({
      tool, id, file, cwd: t.cwd || '', at: Math.round(st.mtimeMs),
      title: cut(oneLine(title), 100) || `${tool === 'Codex' ? 'Codex' : 'Claude'} session`,
      doing: cut(oneLine(t.said), 200), project: baseName(t.cwd || ''), model: t.model,
      state: leadState(t, now - st.mtimeMs),
    });
    for (const { file, st } of newest(found, 30)) {
      const t = claudeTails(file, st, () => claude(file, st.size));
      out.push(make('Claude Code', path.basename(file, '.jsonl'), file, st, t, t.title || t.prompt));
    }
    for (const { file, st } of newest(codexFiles(codexRoot, now, []), 20)) {
      const h = codexHeads(file, { mtimeMs: 0, size: Math.min(st.size, 96 * 1024) }, () => codexHead(file));
      if (!h.id) continue;
      const t = codexTails(file, st, () => codexTail(file, st.size));
      out.push(make('Codex', h.id, file, st, { ...t, cwd: h.cwd }, h.title));
    }
    return out;
  };
}
