// Who started whom, from one CIM query. Same result shape as the gateway's processes.mjs (lib/teams.mjs uses it).
// Command lines are looked at inside PowerShell only to tell which tool a node.exe is; they never come back.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MIN_MS = 15_000;
// One line, single quotes only, so it survives Windows argument quoting untouched. Constant: nothing is ever added to it.
export const CIM_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,CreationDate | ForEach-Object { $n=[string]$_.Name; $c=[string]$_.CommandLine; $k=''; $m=''; " +
    "if($n -eq 'claude.exe'){$k='claude'} elseif($n -eq 'codex.exe'){$k='codex'} " +
    "elseif($n -eq 'agy.exe'){$k='agy'; if($c -match '--model[ =]([A-Za-z0-9_.:-]{1,40})'){$m=$Matches[1]}} " +
    "elseif($n -eq 'node.exe'){ if($c -match '@anthropic-ai[\\\\/]claude-code'){$k='claude'} elseif($c -match '@openai[\\\\/]codex'){$k='codex'} }; " +
    "$t=0; if($_.CreationDate){$t=$_.CreationDate.ToFileTimeUtc()}; '{0},{1},{2},{3},{4}' -f $_.ProcessId,$_.ParentProcessId,$t,$k,$m }",
].join('; ');

export const powershellPath = (env) =>
  path.win32.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

export function queryProcesses(env) {
  return new Promise((resolve) => {
    execFile(powershellPath(env), ['-NoProfile', '-NonInteractive', '-Command', CIM_SCRIPT],
      { timeout: 10_000, maxBuffer: 4 << 20, windowsHide: true }, (e, out) => resolve(e ? '' : String(out)));
  });
}

/** pid -> {ppid, name}. A "parent" that started after its child is a reused pid and is dropped. */
export function parseProcesses(out) {
  const table = new Map();
  for (const line of String(out).split(/\r?\n/)) {
    const m = /^(\d+),(\d+),(\d+),(claude|codex|agy)?,([\w.:-]*)\s*$/.exec(line.trim());
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), born: BigInt(m[3]), name: m[4] || '', model: m[5] });
  }
  for (const p of table.values()) {
    const parent = table.get(p.ppid);
    if (parent && p.born && parent.born > p.born) p.ppid = 0;
  }
  return table;
}

function claudeSessions(home) {
  const dir = path.join(home, '.claude', 'sessions');
  const out = new Map();
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {}
  for (const name of names) {
    const pid = /^(\d+)\.json$/.exec(name)?.[1];
    if (!pid) continue; // the .key files are secrets and are never opened
    try {
      const d = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (typeof d.sessionId === 'string') out.set(Number(pid), { id: d.sessionId, busy: d.status === 'busy' });
    } catch {}
  }
  return out;
}

export function createProcesses({ env, home }) {
  const list = env.listProcesses || (() => queryProcesses(env));
  const interval = env.processMs || (() => MIN_MS);
  let table = new Map();
  let at = -Infinity;
  const since = new Map(); // key -> first seen
  let running = new Map();
  const ended = new Map();

  async function scan(now) {
    if (now - at >= Math.max(MIN_MS, interval())) {
      at = now;
      const out = await list();
      if (out) table = parseProcesses(out); // a failed query keeps the last picture
    }
    const sessions = claudeSessions(home);
    const busy = new Set();
    for (const [pid, s] of sessions) if (s.busy && table.get(pid)?.name === 'claude') busy.add(s.id);
    const sessionOf = (pid) => (table.get(pid)?.name === 'claude' ? sessions.get(pid)?.id ?? null : null);

    /** The session of the nearest agent above this process whose session is known. */
    function starter(pid) {
      const own = sessionOf(pid);
      let up = table.get(pid)?.ppid;
      for (let hops = 0; up > 0 && hops < 20; hops++) {
        const p = table.get(up);
        if (!p) break;
        const id = p.name ? sessionOf(up) : null;
        if (id && id !== own) return id;
        up = p.ppid;
      }
      return null;
    }

    const links = new Map();
    const workers = [];
    const seen = new Map();
    for (const [pid, p] of table) {
      if (!p.name) continue;
      const parentKey = starter(pid);
      const own = sessionOf(pid);
      if (own) {
        if (parentKey) links.set(own, parentKey);
        continue;
      }
      // Only agy is worth a row without a session of its own; claude and codex are listed from their files.
      if (p.name !== 'agy') continue;
      const id = `${pid}:${p.born}`;
      if (!since.has(id)) since.set(id, now);
      if (since.size > 500) since.delete(since.keys().next().value);
      const worker = { key: `proc:${id}`, parentKey, tool: 'agy', kind: 'antigravity', title: 'agy', doing: 'Running', model: p.model, cwd: '', at: since.get(id), state: 'working', file: null };
      seen.set(worker.key, worker);
      workers.push(worker);
    }
    for (const [key, w] of running) if (!seen.has(key) && w.parentKey) ended.set(key, { ...w, state: 'done', doing: '', at: now });
    running = seen;
    for (const [key, w] of ended) if (now - w.at > 3600_000 || ended.size > 100) ended.delete(key);
    return { workers: [...workers, ...ended.values()], links, busy };
  }

  return { scan };
}
