// The orca CLI, always argv arrays, never a shell. Orca missing or closed is normal.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';

// Orca's own list of errors after which the message may still have been accepted.
const UNKNOWN = new Set(['runtime_timeout', 'runtime_unavailable', 'operation_unknown']);

export function createOrca({ env, home }, { sendTimeout = 12_000 } = {}) {
  const find = () => {
    const places = [
      env.CREW_ORCA,
      ...String(env.PATH || '').split(':').filter(Boolean).map((d) => path.join(d, 'orca')),
      path.join(home, '.local', 'bin', 'orca'), // a LaunchAgent has a short PATH
    ];
    return places.find((p) => p && fs.existsSync(p));
  };

  function run(argv, timeout = 15_000, { sending = false } = {}) {
    return new Promise((resolve, reject) => {
      const bin = find();
      if (!bin) return reject(new Failure(502, 'Orca is not installed on this Mac.'));
      execFile(bin, argv, { env, timeout, maxBuffer: 8 << 20 }, (error, stdout) => {
        let json;
        try {
          json = JSON.parse(stdout);
        } catch {}
        if (json && json.ok === false) {
          const requestId = json.error?.data?.orchestrationRequestId;
          if (sending && UNKNOWN.has(json.error?.code) && requestId) {
            const e = new Failure(502, 'Orca is not answering.', { ambiguous: true });
            e.requestId = String(requestId);
            return reject(e);
          }
          return reject(new Failure(409, 'Orca would not do that.'));
        }
        if (error || !json?.result) {
          // A send that started and then timed out or died may have got through.
          return reject(new Failure(502, 'Orca is not answering.', { ambiguous: sending && error?.code !== 'ENOENT' && error?.code !== 'EACCES' }));
        }
        resolve(json.result);
      });
    });
  }

  async function send(id, text) {
    // --text=value keeps text that starts with "-" from being read as an option.
    const argv = ['agent', 'send', id, `--text=${text}`, '--json'];
    try {
      return await run(argv, sendTimeout, { sending: true });
    } catch (e) {
      if (!/^[\w-]{8,128}$/.test(e.requestId || '')) throw e;
      // A replay only reports what happened to that send; Orca never sends it twice.
      try {
        return await run([...argv, `--retry-request=${e.requestId}`], sendTimeout / 2, { sending: true });
      } catch {
        throw e;
      }
    }
  }

  return {
    list: async () => {
      const r = await run(['agent', 'list', '--json']);
      return Array.isArray(r.agents) ? r.agents : [];
    },
    /** Who started whom: orcaSessionId -> parent's, from pane parents and worktree lineage. */
    parents: async () => {
      const r = await run(['worktree', 'ps', '--limit=200', '--json']);
      const trees = Array.isArray(r.worktrees) ? r.worktrees : [];
      const panes = new Map(trees.flatMap((t) => t.agents || []).map((a) => [a.paneKey, a.orcaSessionId]));
      const byTree = new Map(trees.map((t) => [t.worktreeId, t.agents || []]));
      const out = new Map();
      for (const tree of trees) {
        const above = byTree.get(tree.parentWorktreeId) || [];
        for (const a of tree.agents || []) {
          // A parent worktree names its starter only when a single agent lives there.
          const parent = panes.get(a.parentPaneKey) ?? (above.length === 1 ? above[0].orcaSessionId : null);
          if (a.orcaSessionId && parent && parent !== a.orcaSessionId) out.set(a.orcaSessionId, parent);
        }
      }
      return out;
    },
    /** What Orca last read from each provider. Only the numbers are passed on, never the accounts. */
    limits: async () => (await run(['account', 'list', '--json'], 25_000)).rateLimits ?? null,
    read: async (id, limit) => {
      const r = await run(['agent', 'read', id, `--limit=${limit}`, '--json']);
      return Array.isArray(r.entries) ? r.entries : [];
    },
    send,
  };
}
