// Hands a message to the local claude or codex CLI. Never through cmd.exe or any shell: the npm ".cmd"
// shims are only READ to find the real exe or node script, which is then run directly with an argv array.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { endTree } from './lib/projects/cli.mjs';

export const MAX_TEXT = 8000;
const SESSION = /^[A-Za-z0-9_.:][A-Za-z0-9_.:-]{0,127}$/;

const isFile = (f) => {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
};
const read = (f) => fs.readFileSync(f, 'utf8');

/** {cmd, pre} that starts the tool without a shell, or null. All candidate folders must be absolute. */
export function resolveCli(name, { env = process.env, platform = process.platform, exists = isFile, readFile = read, node = process.execPath } = {}) {
  if (name !== 'claude' && name !== 'codex') return null;
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const get = (k) => env[k] ?? env[Object.keys(env).find((x) => x.toLowerCase() === k.toLowerCase())];
  const dirs = String(get('PATH') || '').split(win ? ';' : ':').map((d) => d.replace(/^"|"$/g, ''));
  if (win) {
    if (get('USERPROFILE')) dirs.push(P.join(get('USERPROFILE'), '.local', 'bin'));
    if (get('APPDATA')) dirs.push(P.join(get('APPDATA'), 'npm'));
  }
  for (const dir of dirs) {
    if (!dir || !P.isAbsolute(dir)) continue;
    if (!win) {
      if (exists(P.join(dir, name))) return { cmd: P.join(dir, name), pre: [] };
      continue;
    }
    const exe = P.join(dir, `${name}.exe`);
    if (exists(exe)) return { cmd: exe, pre: [] };
    const shim = P.join(dir, `${name}.cmd`);
    if (!exists(shim)) continue;
    let text = '';
    try {
      text = readFile(shim);
    } catch {}
    // npm's shim names its target as "%dp0%\node_modules\...\cli.js" (older: "%~dp0\...").
    for (const m of text.matchAll(/"%(?:~dp0|dp0%)\\?([^"%\r\n]+\.(?:js|mjs|cjs|exe))"/gi)) {
      const target = P.resolve(dir, m[1]);
      if (/^node\.exe$/i.test(P.basename(target)) || !exists(target)) continue;
      return /\.exe$/i.test(target) ? { cmd: target, pre: [] } : { cmd: node, pre: [target] };
    }
    return null; // the first one on PATH is what the person runs; if we cannot read it, do not guess another
  }
  return null;
}

/** The arguments after the program. Text is one element; a leading "-" would read as an option, so it is guarded. */
export function argvFor(tool, sessionId, text, choice = []) {
  if (!SESSION.test(sessionId)) throw new Error('bad session id');
  const safe = text.startsWith('-') ? `\u200B${text}` : text;
  if (tool === 'Claude Code') return ['-p', safe, '--output-format', 'stream-json', '--verbose', ...choice, '--resume', sessionId];
  if (tool === 'Codex') return ['exec', 'resume', '--json', '--skip-git-repo-check', ...(choice.some((c) => c.startsWith('sandbox_mode=')) ? [] : ['-c', 'sandbox_mode="workspace-write"']), ...choice, sessionId, safe];
  throw new Error('that tool cannot be messaged');
}

const refuse = (error) => ({ ok: false, error });

export function createSender({ env = process.env, resolve = (n) => resolveCli(n, { env }), spawnFn = spawn, startMs = 8000 } = {}) {
  const runs = new Map(); // session id -> child
  const done = new Map(); // requestId -> promise, so one request never runs twice

  const running = (id) => runs.has(id);
  const canRun = (tool) => !!resolve(tool === 'Codex' ? 'codex' : 'claude');

  function start({ tool, sessionId, cwd, choice }, text) {
    const cli = resolve(tool === 'Codex' ? 'codex' : 'claude');
    if (!cli) return Promise.resolve(refuse(`Could not find a safe way to run ${tool} on this PC.`));
    if (runs.has(sessionId)) return Promise.resolve(refuse('It is still answering. Wait a moment.'));
    let folder = false;
    try {
      folder = !!cwd && fs.statSync(cwd).isDirectory();
    } catch {}
    if (!folder) return Promise.resolve(refuse('The folder of that session is gone.'));
    let child;
    try {
      child = spawnFn(cli.cmd, [...cli.pre, ...argvFor(tool, sessionId, text, choice)], { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      return Promise.resolve(refuse(`${tool} could not be started.`));
    }
    runs.set(sessionId, child);
    return new Promise((done) => {
      // The CLI's first output means it has the message. Its output is otherwise thrown away.
      const timer = setTimeout(() => done({ ok: true }), startMs);
      const settle = (r) => (clearTimeout(timer), done(r));
      child.stdout.once('data', () => settle({ ok: true }));
      child.stdout.resume();
      child.stderr.resume();
      child.once('error', () => (runs.delete(sessionId), settle(refuse(`${tool} could not be started.`))));
      child.once('close', (code) => {
        runs.delete(sessionId);
        settle(code ? refuse(`${tool} stopped before it took the message.`) : { ok: true });
      });
    });
  }

  return {
    running,
    canRun,
    send(session, text, requestId) {
      if (typeof requestId !== 'string' || !/^[\w-]{8,64}$/.test(requestId)) return Promise.resolve(refuse('A request id is needed.'));
      if (typeof text !== 'string' || !text.trim()) return Promise.resolve(refuse('Say something first.'));
      text = text.trim();
      if (text.length > MAX_TEXT) return Promise.resolve(refuse('That message is too long.'));
      if (text.includes('\0')) return Promise.resolve(refuse('That message has characters that cannot be sent.'));
      if (done.has(requestId)) return done.get(requestId);
      const result = start(session, text);
      done.set(requestId, result);
      if (done.size > 500) done.delete(done.keys().next().value);
      result.then((r) => !r.ok && done.delete(requestId)); // a clear refusal may be tried again
      return result;
    },
    /** Only runs this helper started, with everything they started: claude's own children would stay. */
    stop(sessionId) {
      const child = runs.get(sessionId);
      if (!child) return refuse('Only runs started from Crew can be stopped.');
      if (process.platform === 'win32') {
        return endTree(child).then((gone) => (gone ? { ok: true } : refuse('Windows did not let Crew stop it. Close it in Task Manager, or restart the PC.')));
      }
      child.kill('SIGINT');
      return { ok: true };
    },
  };
}
