// OpenCode sessions Crew started. Nothing else lists them, so they come from Crew's own run records.
import { createCache, stat, tail } from './files.mjs';
import { baseName, cut, oneLine } from './text.mjs';

const RECENT = 36 * 3600_000;
const DONE = 30 * 60_000;
const rows = createCache(20);

/** Terminal rows from `opencode run --format json` events (and the person's own lines, which Crew adds). */
export function openCodeRows(file) {
  const st = stat(file);
  if (!st) return [];
  return rows(file, st, () => {
    const out = new Map();
    for (const [i, e] of tail(file, st.size, 1024 * 1024).entries()) {
      const p = e.part || {};
      const id = String(p.id || p.callID || `${e.type}-${e.timestamp || i}`);
      // The first time a row was seen is when it happened.
      const at = out.get(id)?.at || (e.timestamp > 0 ? e.timestamp : 0);
      const time = at ? { at } : {};
      if (e.type === 'you') out.set(`you-${i}`, { id: `you-${i}`, role: 'you', text: String(p.text || ''), ...time });
      else if (e.type === 'text' && p.text) out.set(id, { id, role: 'agent', text: String(p.text), ...time });
      else if (e.type === 'tool_use' || p.type === 'tool') {
        const s = p.state || {};
        out.set(id, {
          id, ...time, role: 'tool', name: String(p.tool || 'tool'), text: String(s.title || s.input?.command || s.input?.filePath || ''),
          status: s.status === 'error' ? 'error' : s.status === 'completed' ? 'ok' : 'running',
          output: String(s.output || s.error || '').slice(0, 8000),
        });
      } else if (e.type === 'error') out.set(id, { id, role: 'agent', text: String(e.error?.data?.message || e.error?.name || 'It failed.'), ...time });
    }
    return [...out.values()].slice(-200);
  });
}

const alive = (pid) => {
  try {
    return !!pid && process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** runs: projects' run records. -> [{id, title, project, state, at, doing, cwd, file, model}] */
export function openCodeSessions(runs, now = Date.now()) {
  return runs.filter((r) => r.harness === 'opencode' && r.sessionId).flatMap((r) => {
    const st = stat(r.log);
    if (!st || now - st.mtimeMs > RECENT) return [];
    const last = openCodeRows(r.log).at(-1);
    const state = alive(r.pid) ? 'working' : now - st.mtimeMs < DONE ? 'done' : 'idle';
    return [{ id: r.sessionId, title: cut(oneLine(r.title), 100), project: baseName(r.cwd), cwd: r.cwd, file: r.log, model: r.model, state, at: Math.round(st.mtimeMs), doing: cut(oneLine(last?.text), 160) }];
  });
}
