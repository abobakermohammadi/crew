// Feeds the icon by the clock (tray.ps1) from the server's state. Only chat names go to it.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { webRoot } from './app.mjs';
import { powershellPath } from './processes.mjs';

const { news } = await import(pathToFileURL(path.join(webRoot, 'alerts.mjs')));

export const waiting = (state) => new Set([...state.agents.filter((a) => !a.parentId && !a.archived && a.state === 'waiting').map((a) => a.id), ...(state.approvals || []).map((a) => a.agentId || a.id)]).size;

/** `read()` gives the server's state; `open()` shows the window. Returns stop(). */
export function tray({ track = () => {}, read, open, env = process.env, start = spawn, every = 10_000, script = path.join(import.meta.dirname, 'tray.ps1') }) {
  const child = start(powershellPath(env), ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  track(child);
  let before, timer, stopped = false, count = -1;
  const say = (line) => child.stdin?.writable && child.stdin.write(JSON.stringify(line) + '\n');
  child.stdin?.on('error', () => {});
  child.stdout?.on('data', (d) => String(d).includes('open') && open());
  child.once('error', () => (stopped = true));
  const look = async () => {
    try {
      const state = await read();
      for (const n of news(before, state)) say({ title: n.title || 'Crew', text: n.kind === 'needs' ? 'Needs your answer' : 'Finished' });
      before = state;
      const now = waiting(state);
      if (now !== count) say({ count: (count = now) });
    } catch {} // the server is starting: the next look finds it
    if (!stopped) timer = setTimeout(look, every);
  };
  look();
  return () => new Promise(resolve => {
    stopped = true;
    clearTimeout(timer);
    if (child.exitCode != null || child.signalCode != null) return resolve();
    child.stdin?.end();
    const limit = setTimeout(() => child.kill?.('SIGKILL'), 900);
    child.once('exit', () => { clearTimeout(limit); resolve(); });
    limit.unref();
    if (!child.pid) resolve();
  });
}
