// Everything about who works for whom that is not in Phone Deck's or Orca's lists.
import path from 'node:path';
import { createProcesses } from './processes.mjs';
import { createClaudeWorkers, createCodexWorkers } from './workers.mjs';

export function createTeams({ env, home }, { procMs = 15_000, accountRoots = () => [] } = {}) {
  const fresh = (make, tool) => make({ home, more: () => accountRoots(tool) });
  let claude = fresh(createClaudeWorkers, 'claude');
  let codex = fresh(createCodexWorkers, 'codex');
  const processes = createProcesses({ env, home });
  let found = null; // the process table costs more than the files, so it is read less often
  let foundAt = 0;
  const scanStats = { scans: 0, ms: 0, cpuMs: 0 };

  return {
    stats: () => scanStats,
    whoIs: processes.whoIs,
    /** Drops the read caches while nobody is looking. */
    forget() {
      found = null;
      claude = fresh(createClaudeWorkers, 'claude');
      codex = fresh(createCodexWorkers, 'codex');
    },
    /** deckSessions: Phone Deck's local sessions. Returns workers, leads it left out, links and busy sessions. */
    async scan(deckSessions, machine, { procMs: every = procMs } = {}) {
      const started = Date.now();
      const cpu = process.cpuUsage();
      const now = Date.now();
      const c = claude(now);
      const x = codex(now);
      const fileCpu = process.cpuUsage(cpu);
      if (!found || now - foundAt >= every) {
        found = await processes.scan(now);
        foundAt = now;
      }
      const p = found;

      const listed = new Set(deckSessions.map((s) => s.id));
      const workers = [...c.workers, ...x.workers, ...p.workers];
      const wanted = new Set([...workers.map((w) => w.parentKey), ...p.links.values()].filter(Boolean));
      const active = (w) => w.state === 'working' || w.state === 'failed';

      // A lead Phone Deck left out (its own workers can crowd it off the list) is read from its own file.
      const leads = [];
      const lead = (tool, id, file, at, state, title, cwd) => {
        if (/^\/(private\/)?tmp(\/|$)/.test(cwd)) return;
        listed.add(id);
        leads.push({ tool, id, file, cwd, machine, title, doing: '', project: path.basename(cwd), at: Math.round(at), state });
      };
      for (const [id, s] of c.sessions) {
        if (listed.has(id) || !c.workers.some((w) => w.parentKey === id && active(w))) continue;
        const { title, cwd } = s.lead();
        const state = p.busy.has(id) || now - s.at < 75_000 ? 'working' : 'idle';
        lead('Claude Code', id, s.file, s.at, state, title || 'Claude session', cwd);
      }
      const plain = [];
      for (const w of workers) {
        // A Codex thread nobody spawned is a lead, listed here only because it has workers.
        if (w.tool === 'Codex' && !w.parentKey) {
          if (!listed.has(w.key) && wanted.has(w.key)) lead('Codex', w.key, w.file, w.at, w.state, w.title, w.cwd);
        } else plain.push(w);
      }

      const total = process.cpuUsage(cpu);
      scanStats.scans++;
      scanStats.ms = Date.now() - started;
      scanStats.cpuMs = Math.round((total.user + total.system) / 1000);
      scanStats.fileCpuMs = Math.round((fileCpu.user + fileCpu.system) / 1000);
      return { workers: plain, leads, links: p.links, busy: p.busy };
    },
  };
}
