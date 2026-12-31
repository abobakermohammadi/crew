// One picture of this PC's agents: what goes in a report, and how to reach each session again.
import fs from 'node:fs';
import { createLeads } from './leads.mjs';
import { createTeams } from './lib/teams.mjs';
import { baseName, cut, mask, oneLine } from './lib/text.mjs';

const ID = /^[A-Za-z0-9_.:][A-Za-z0-9_.:-]{0,127}$/;
export const MAX_SESSIONS = 100;
const BUSY = new Set(['working', 'waiting', 'failed']);

const isFolder = (dir) => {
  try {
    return !!dir && fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

/** Masks secrets and takes account names and folder paths out of text. */
export function createTidy(home, folders = () => []) {
  return (s) => {
    let out = mask(s);
    // Inside a session's own folder, a path is shown relative to it, like the CLI does.
    for (const dir of folders()) if (dir && dir.length > 3) out = out.split(`${dir}\\`).join('').split(`${dir}/`).join('');
    if (home && home.length > 3) out = out.split(home).join('~').split(home.replaceAll('\\', '/')).join('~');
    return out
      .replace(/(?:\b[A-Za-z]:|\/[A-Za-z](?=\/Users\/))?[\\/]{1,2}Users[\\/]{1,2}[^\\/\s"'`…:*?<>|]+/g, '~');
  };
}

export function createCollector({ home, env = process.env, sender, processMs, listProcesses }) {
  const leads = createLeads({ home });
  const teams = createTeams({ home, env: { SystemRoot: env.SystemRoot, processMs, listProcesses } });
  let infos = new Map(); // session id -> {tool, file, cwd, parent, title, ...}
  let folders = [];
  const tidy = createTidy(home, () => folders);

  async function collect() {
    const now = Date.now();
    const own = leads(now);
    const found = await teams.scan(own, 'local');
    const workerOf = new Map(found.workers.map((w) => [w.key, w]));
    const all = new Map();
    for (const s of [...own, ...found.leads]) {
      const lead = { ...s, state: found.busy.has(s.id) && (s.state === 'idle' || s.state === 'done') ? 'working' : s.state };
      const w = workerOf.get(s.id); // a spawned Codex thread is also a session file
      all.set(s.id, w ? { ...lead, title: w.title, doing: w.doing, state: w.state, parent: w.parentKey } : { ...lead, parent: found.links.get(s.id) });
    }
    for (const w of found.workers) {
      if (!all.has(w.key)) {
        all.set(w.key, { id: w.key, tool: w.tool, file: w.file, cwd: w.cwd, at: w.at, state: w.state, title: w.title, doing: w.doing, model: w.model, project: baseName(w.cwd), parent: w.parentKey, worker: true });
      }
    }
    for (const [id, s] of all) {
      if (s.parent === id || !all.has(s.parent)) s.parent = undefined;
      s.project ||= all.get(s.parent)?.project;
    }

    // Leads and busy workers first; a busy worker brings the ones above it.
    const list = [...all.values()].filter((s) => ID.test(s.id)).sort((a, b) => b.at - a.at);
    const chosen = new Set();
    const add = (s) => {
      const chain = [];
      for (let x = s; x && !chosen.has(x) && !chain.includes(x); x = all.get(x.parent)) if (ID.test(x.id)) chain.push(x);
      if (chosen.size + chain.length <= MAX_SESSIONS) for (const x of chain.reverse()) chosen.add(x);
    };
    for (const s of list) if (!s.parent && !s.worker) add(s);
    for (const s of list) if (BUSY.has(s.state)) add(s);
    for (const s of list) if (s.parent && now - s.at < 30 * 60_000) add(s);

    folders = [...new Set([...all.values()].map((s) => s.cwd).filter((c) => c && c !== home))].sort((a, b) => b.length - a.length);

    infos = new Map([...chosen].map((s) => [s.id, s])); // commands may only name what was reported
    return [...chosen].map((s) => {
      s.canSend = !s.parent && !s.worker && (s.tool === 'Claude Code' || s.tool === 'Codex') &&
        s.state !== 'working' && s.state !== 'waiting' && !sender.running(s.id) && isFolder(s.cwd) && sender.canRun(s.tool);
      const out = {
        id: s.id,
        tool: cut(s.tool, 40),
        title: cut(tidy(oneLine(s.title)), 100) || s.tool,
        doing: cut(tidy(oneLine(s.doing)), 200),
        project: cut(baseName(s.project), 60) || 'no folder',
        state: sender.running(s.id) ? 'working' : s.state,
        at: Math.round(s.at),
        canSend: s.canSend,
      };
      if (s.parent) out.parent = s.parent;
      if (s.model) out.model = cut(String(s.model), 40);
      return out;
    });
  }

  /** For the projects engine: where each reported session works. Never sent anywhere. */
  const list = () => [...infos.values()].map((s) => ({
    id: s.id, cwd: s.cwd, at: s.at, title: s.title, tool: s.tool, model: s.model, state: sender.running(s.id) ? 'working' : s.state,
  }));

  return { collect, tidy, list, info: (id) => infos.get(id) };
}
