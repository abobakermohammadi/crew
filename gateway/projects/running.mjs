import { endTree } from './cli.mjs';

// The CLI runs this process started and that are still answering, by session id: what "stop" can end.
const live = new Map(); // session id -> child

export const has = (sessionId) => live.has(sessionId);

export function add(sessionId, child) {
  if (!sessionId || !child) return;
  live.set(sessionId, child);
  child.once('exit', () => live.get(sessionId) === child && live.delete(sessionId));
  child.once('error', () => live.get(sessionId) === child && live.delete(sessionId));
}

/** Ends the run (a first turn runs in its own group, so its helpers end with it). On a PC: a promise of whether it is gone. */
export function stop(sessionId) {
  const child = live.get(sessionId);
  if (!child) return false;
  if (process.platform === 'win32') return endTree(child);
  try {
    if (!child.ownGroup) child.kill('SIGINT');
    else process.kill(-child.pid, 'SIGINT');
  } catch {
    child.kill('SIGINT');
  }
  return true;
}
