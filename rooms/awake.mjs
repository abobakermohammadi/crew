// Keep macOS awake on power while a room is after Go and running, via `caffeinate -s`.
// Bound to the gateway/server PID (`-w`), and stopped when resting > 30 min, done, or closed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

export const REST_AWAKE_MS = 30 * 60_000;
const CAFFEINATE = '/usr/bin/caffeinate';

export function holdReason(s, at) {
  if (s.plan?.state !== 'go') return null;
  if (s.state === 'running' || s.state === 'finishing') return 'Running after Go';
  if (s.state === 'resting') {
    const start = s.restingAt || at;
    const elapsed = at - start;
    const planned = s.restingUntil ? s.restingUntil - start : 0;
    if (elapsed >= REST_AWAKE_MS || planned > REST_AWAKE_MS) return null;
    return 'Resting under 30 minutes';
  }
  return null;
}

export function createKeepAwake({ spawnImpl = spawn, platform = process.platform, pid = process.pid, now = Date.now, binary = CAFFEINATE } = {}) {
  let child = null;
  let since = null;
  let timer = null;
  let closed = false;

  const stop = () => {
    clearTimeout(timer);
    timer = null;
    if (!child) return;
    const c = child;
    child = null;
    since = null;
    try {
      c.kill?.('SIGTERM');
    } catch {}
  };

  const start = () => {
    if (child || closed || platform !== 'darwin') return;
    if (binary === CAFFEINATE && !fs.existsSync(binary)) return;
    try {
      const c = spawnImpl(binary, ['-s', '-w', String(pid)], { stdio: 'ignore' });
      c.unref?.();
      c.once?.('exit', () => {
        if (child === c) {
          child = null;
          since = null;
        }
      });
      c.once?.('error', () => {
        if (child === c) {
          child = null;
          since = null;
        }
      });
      child = c;
      since = now();
    } catch {}
  };

  function sync(rooms) {
    clearTimeout(timer);
    timer = null;
    if (closed) return stop();
    const t = now();
    const active = [];
    let soonest = Infinity;
    for (const R of rooms) {
      const s = R.store.state;
      const why = holdReason(s, t);
      if (!why) continue;
      active.push({ id: R.id, why });
      if (s.state === 'resting') {
        const left = Math.max(0, REST_AWAKE_MS - (t - (s.restingAt || t)));
        if (left < soonest) soonest = left;
      }
    }
    if (!active.length) return stop();
    start();
    if (Number.isFinite(soonest)) {
      timer = setTimeout(() => sync(rooms), soonest + 10);
      timer.unref?.();
    }
  }

  return {
    sync,
    statusFor(s) {
      const t = now();
      const why = holdReason(s, t);
      if (why && child) return { active: true, by: 'caffeinate -s', why, since };
      if (why) return { active: false, by: null, why: `${why} (keep-awake unavailable)` };
      const reason = s.plan?.state !== 'go' ? 'Before Go'
        : s.state === 'done' ? 'Room is done'
          : s.state === 'resting' ? 'Resting longer than 30 minutes'
            : `Room is ${s.state}`;
      return { active: false, by: null, why: reason };
    },
    get active() {
      return !!child;
    },
    close() {
      closed = true;
      stop();
    },
  };
}
