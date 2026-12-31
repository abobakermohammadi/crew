// Agents started from another agent's shell (agy, claude, codex), linked by process ancestry.
// Only process names are read, never command lines, apart from picking out agy's --model value.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { list } from './files.mjs';

/** Process ids of the calls in flight that ask a CLI how much is left (meters.mjs). */
export const probes = new Set();
const NAMES = new Set(['agy', 'claude', 'codex']);

export function createProcesses({ env, home }) {
  const run = (cmd, argv) =>
    new Promise((resolve) => execFile(cmd, argv, { env, timeout: 5000, maxBuffer: 4 << 20 }, (e, out) => resolve(e ? '' : String(out))));
  const facts = new Map(); // pid:name -> {cwd, model, since}
  const rollouts = new Map(); // codex pid -> thread id or null
  const ended = new Map(); // key -> finished worker, kept so the team still counts it
  let running = new Map();

  // ~/.claude/sessions/<pid>.json says which session a claude process is. The .key files are secrets and are not read.
  function claudeSessions() {
    const dir = path.join(home, '.claude', 'sessions');
    const out = new Map();
    for (const e of list(dir)) {
      const pid = /^(\d+)\.json$/.exec(e.name)?.[1];
      if (!pid) continue;
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dir, e.name), 'utf8'));
        if (typeof d.sessionId === 'string') out.set(Number(pid), { id: d.sessionId, busy: d.status === 'busy' });
      } catch {}
    }
    return out;
  }

  async function codexThread(pid) {
    if (!rollouts.has(pid)) {
      const open = (await run('lsof', ['-p', String(pid), '-Fn']))
        .split('\n').map((l) => /\/rollout-[^/]*?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/.exec(l)?.[1]).filter(Boolean);
      // A process holding several threads could mean any of them.
      rollouts.set(pid, new Set(open).size === 1 ? open[0] : null);
      if (rollouts.size > 200) rollouts.delete(rollouts.keys().next().value);
    }
    return rollouts.get(pid);
  }

  async function describe(pid, name) {
    const key = `${pid}:${name}`;
    if (!facts.has(key)) {
      const cwd = (await run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'])).split('\n').find((l) => l.startsWith('n'))?.slice(1) || '';
      const model = name === 'agy' ? /(?:^|\s)--model[ =]([\w.:-]{1,40})(?=\s|$)/.exec(await run('ps', ['-o', 'command=', '-p', String(pid)]))?.[1] || '' : '';
      facts.set(key, { cwd, model, since: Date.now() });
      if (facts.size > 500) facts.delete(facts.keys().next().value);
    }
    return facts.get(key);
  }

  async function processTable() {
    const table = new Map(); // pid -> {ppid, name}
    for (const line of (await run('ps', ['-axo', 'pid=,ppid=,comm='])).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
      if (m) table.set(Number(m[1]), { ppid: Number(m[2]), name: path.basename(m[3]) });
    }
    return table;
  }

  /** The agent a process belongs to: its session id, or its row's key. null unless certain. */
  async function whoIs(pid) {
    const table = await processTable();
    const sessions = claudeSessions();
    let at = table.get(pid)?.ppid;
    for (let hops = 0; at > 1 && hops < 20; hops++) {
      const p = table.get(at);
      if (!p) break;
      if (p.name === 'claude') return sessions.get(at)?.id ?? null;
      if (p.name === 'codex') return codexThread(at);
      if (p.name === 'agy') return `proc:${at}:${(await describe(at, 'agy')).since}`;
      at = p.ppid;
    }
    return null;
  }

  async function scan(now) {
    const table = await processTable();
    const sessions = claudeSessions();
    const busy = new Set();
    for (const [pid, s] of sessions) if (s.busy && table.get(pid)?.name === 'claude') busy.add(s.id);

    const sessionOf = async (pid) => {
      const name = table.get(pid)?.name;
      if (name === 'claude') return sessions.get(pid)?.id ?? null;
      if (name === 'codex') return codexThread(pid);
      return null;
    };
    /** The session of the nearest ancestor that is an agent; null if that one is not certain. */
    async function starter(pid) {
      let at = table.get(pid)?.ppid;
      for (let hops = 0; at > 1 && hops < 20; hops++) {
        const p = table.get(at);
        if (!p) break;
        if (NAMES.has(p.name)) {
          const id = await sessionOf(at);
          // An agent's own helper process (same session) is not a parent: look further up.
          if (id !== (await sessionOf(pid))) return id;
        }
        at = p.ppid;
      }
      return null;
    }

    const links = new Map(); // child session id -> parent session id
    const workers = [];
    const seen = new Map();
    for (const [pid, { name }] of table) {
      // The short calls that ask a CLI how much is left are not agents.
      if (!NAMES.has(name) || probes.has(pid) || probes.has(table.get(pid).ppid)) continue;
      const parentKey = await starter(pid);
      const own = await sessionOf(pid);
      if (own) {
        if (parentKey) links.set(own, parentKey);
        continue; // its session is listed from its transcript
      }
      // Without a session of its own only agy is worth a row; others are helpers of a session already listed.
      if (name !== 'agy' && !(name === 'claude' && parentKey)) continue;
      const f = await describe(pid, name);
      const key = `proc:${pid}:${f.since}`;
      const worker = {
        key,
        parentKey,
        tool: name === 'agy' ? 'agy' : 'Claude Code',
        kind: name === 'agy' ? 'antigravity' : 'claude',
        title: `${name}${f.cwd && f.cwd !== home && f.cwd !== '/' ? ` · ${path.basename(f.cwd)}` : ''}`,
        doing: 'Running',
        model: f.model,
        cwd: f.cwd,
        at: f.since,
        state: 'working',
        file: null,
      };
      seen.set(key, worker);
      workers.push(worker);
    }
    for (const [key, w] of running) if (!seen.has(key) && w.parentKey) ended.set(key, { ...w, state: 'done', doing: '', at: now });
    running = seen;
    for (const [key, w] of ended) if (now - w.at > 36 * 3600_000 || ended.size > 200) ended.delete(key);
    return { workers: [...workers, ...ended.values()], links, busy };
  }

  return { scan, whoIs };
}
