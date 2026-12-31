// Which Claude chats are open in a window on this Mac. Sending to one would start a hidden second
// copy writing into the same transcript. Only <pid>.json is read; never the .key files or sockets.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const TTL = 5000;

export function createOpen({ home, env }) {
  const dir = path.join(home, '.claude', 'sessions');
  let cached = new Set();
  let at = 0;
  let running = null;

  function records() {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {}
    return names.filter((n) => /^\d+\.json$/.test(n)).flatMap((n) => {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
        // "sdk-…" is a headless run (claude -p, including the ones Crew starts): no window to collide with.
        const windowed = d.kind === 'interactive' && !/^sdk/.test(String(d.entrypoint || ''));
        return windowed && typeof d.sessionId === 'string' && Number.isInteger(d.pid) && d.pid > 1 ? [d] : [];
      } catch {
        return [];
      }
    });
  }

  function alive(pid) {
    try {
      process.kill(pid, 0); // signal 0 only asks whether it exists
      return true;
    } catch (e) {
      return e.code === 'EPERM';
    }
  }

  // Start times, to tell the process from a later one that was given the same pid. procStart is UTC.
  const starts = (pids) =>
    new Promise((resolve) => {
      execFile('ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], { env: { ...env, LC_ALL: 'C', TZ: 'UTC' }, timeout: 5000 }, (_, out) => {
        const found = new Map();
        for (const line of String(out || '').split('\n')) {
          const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
          if (m) found.set(Number(m[1]), Date.parse(`${m[2]} UTC`));
        }
        resolve(found);
      });
    });

  function fits(d, start) {
    if (!Number.isFinite(start)) return true; // cannot tell: better to refuse a send than to double a chat
    const said = Date.parse(`${d.procStart} UTC`);
    if (Number.isFinite(said)) return Math.abs(said - start) <= 2000;
    return !d.startedAt || (d.startedAt - start > -5000 && d.startedAt - start < 120_000);
  }

  async function look() {
    const live = records().filter((d) => alive(d.pid));
    const started = live.length ? await starts(live.map((d) => d.pid)) : new Map();
    cached = new Set(live.filter((d) => fits(d, started.get(d.pid))).map((d) => d.sessionId));
    at = Date.now();
    return cached;
  }

  return {
    /** Session ids open in a window. fresh: look again now (before a send). */
    read(fresh = false) {
      // Before a send, a look already under way is not good enough: it may have begun before a window opened or closed.
      if (fresh) return look();
      if (Date.now() - at < TTL) return Promise.resolve(cached);
      return (running ??= look().finally(() => (running = null)));
    },
    last: () => cached,
  };
}
