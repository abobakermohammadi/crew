// The chats that live in Crew's own account folders (projects/logins.mjs), made readable like any other.
// Read only: the list of accounts, real folders and real files. Recent ones only, like the other readers.
import fs from 'node:fs';
import path from 'node:path';
import { createCache, head, list, stat, tail } from './files.mjs';
import { baseName, cut, oneLine } from './text.mjs';
import { discover, sharesSessions } from './projects/linked.mjs';

const RECENT = 36 * 3600_000;
const QUIET = 2 * 60_000;
const DONE = 30 * 60_000;
const MOST = 40;
const HEAD = 96 * 1024;
const TAIL = 64 * 1024;
const NAMES = { codex: 'Codex', claude: 'Claude' };
const TOOL = { codex: 'Codex', claude: 'Claude Code' };
const HISTORY = { codex: ['sessions', 'archived_sessions'], claude: ['projects'] };

const real = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x?.text || '').join(' ') : '');
const spoken = (r, role) => {
  const p = r.payload || r.message;
  const is = r.payload ? p?.type === 'message' && p.role === role : r.type === (role === 'user' ? 'user' : 'assistant') && !r.isMeta && !r.isSidechain;
  const text = is ? oneLine(textOf(p.content)).trim() : '';
  return /^[<#[]/.test(text) ? '' : text;
};

function summarise(tool, file, size) {
  const first = head(file, HEAD);
  const last = tail(file, size, TAIL);
  const meta = first.find((r) => r.type === 'session_meta')?.payload;
  let title = '', doing = '', model = '', open = true;
  for (const r of first) if (!title) title = spoken(r, 'user');
  for (const r of [...first.slice(0, 40), ...last]) {
    model = r.payload?.model || (r.message?.model !== '<synthetic>' && r.message?.model) || model;
    if (r.type === 'ai-title' || r.type === 'custom-title') title = r.aiTitle || r.customTitle || title;
  }
  for (const r of last) {
    doing = spoken(r, 'assistant') || doing;
    if (r.payload?.type === 'task_started') open = true;
    else if (r.payload?.type === 'task_complete' || r.payload?.type === 'turn_aborted') open = false;
    else if (r.type === 'assistant') open = r.message?.stop_reason !== 'end_turn';
    else if (r.type === 'user') open = true;
  }
  return {
    id: tool === 'claude' ? path.basename(file, '.jsonl') : meta?.id,
    // A thread another one started is a worker, and listed under its lead.
    sub: !!meta?.source?.subagent,
    cwd: (tool === 'claude' ? first.find((r) => r.cwd)?.cwd : meta?.cwd) || '',
    title: cut(title, 100), doing: cut(doing, 200), model, open,
  };
}

/** dir: Crew's config folder. */
export function createAccountHomes({ dir, home, now = Date.now }) {
  const root = path.join(dir, 'logins');
  const summaries = createCache(200);
  let cached = { stamp: '', homes: [], recorded: {} };

  // A linked account that keeps its chats to itself. Orca's normally share the Mac's sessions folder, which
  // is listed already, so this is empty and nothing shows twice.
  let apart = { at: -Infinity, homes: [] };
  function linked() {
    if (!home || now() - apart.at < 60_000) return apart.homes;
    const moved = new Set(read().homes.map((h) => h.id));
    apart = { at: now(), homes: discover(home).filter((a) => a.source === 'orca' && !moved.has(a.id) && !sharesSessions(home, a.path)).map((a) => ({ id: a.id, tool: a.tool, path: a.path, name: 'Orca account' })) };
    return apart.homes;
  }

  function read() {
    const file = path.join(dir, 'logins.json');
    const st = stat(file);
    const stamp = st ? `${st.mtimeMs}:${st.size}` : '';
    if (stamp === cached.stamp) return cached;
    let had = {};
    try {
      had = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {}
    const homes = (had.accounts || []).flatMap((a) => {
      const folder = a.dir || `${a.tool}-${a.id}`;
      if (!NAMES[a.tool] || !/^(codex|claude)-a-[a-f0-9]{16}(-[a-f0-9]{8})?$/.test(folder)) return [];
      const at = path.join(root, folder);
      return real(root)?.isDirectory() && real(at)?.isDirectory() ? [{ id: a.id, tool: a.tool, path: at, name: a.name || a.email || `${NAMES[a.tool]} account` }] : [];
    });
    cached = { stamp, homes, recorded: had.sessions || {} };
    return cached;
  }

  /** History folders of one tool: claude's projects, or codex's sessions and archived ones. */
  const roots = (tool, names = HISTORY[tool]) => [...read().homes, ...linked()].filter((h) => h.tool === tool)
    .flatMap((h) => names.map((n) => path.join(h.path, n))).filter((p) => real(p)?.isDirectory());

  // Links are skipped: a Dirent of one is neither a file nor a folder.
  function files(at, since, out, depth) {
    for (const e of list(at)) {
      const p = path.join(at, e.name);
      if (e.isDirectory()) depth > 0 && e.name !== 'subagents' && files(p, since, out, depth - 1);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        const st = stat(p);
        if (st && st.mtimeMs >= since) out.push({ file: p, st });
      }
    }
    return out;
  }

  /**
   * Recent chats in the account folders, shaped like Phone Deck's, one per conversation: a conversation
   * that was moved is the copy of the account it is recorded on, else the newest.
   */
  function sessions(machine) {
    const { homes: own, recorded } = read();
    const homes = [...own, ...linked()];
    if (!homes.length) return [];
    const t = now();
    const found = homes.flatMap((h) => HISTORY[h.tool].flatMap((name) => files(path.join(h.path, name), t - RECENT, [], h.tool === 'codex' ? 3 : 1))
      .map((f) => ({ ...f, home: h }))).sort((a, b) => b.st.mtimeMs - a.st.mtimeMs).slice(0, MOST * 2);
    const byId = new Map();
    for (const { file, st, home } of found) {
      const s = summaries(file, st, () => summarise(home.tool, file, st.size));
      if (!s.id || s.sub || (byId.has(s.id) && recorded[s.id]?.account !== home.id)) continue;
      const age = t - st.mtimeMs;
      byId.set(s.id, {
        tool: TOOL[home.tool], id: s.id, file, cwd: s.cwd, machine, project: baseName(s.cwd), title: s.title, doing: s.doing, model: s.model,
        state: s.open && age < QUIET ? 'working' : age < DONE ? 'done' : 'idle', at: Math.round(st.mtimeMs), account: home.name,
      });
    }
    return [...byId.values()].slice(0, MOST);
  }

  return { roots, sessions };
}
