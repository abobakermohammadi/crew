// The makers' CLIs and Orca, found and run with argv arrays. Their login tokens are never read.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sharedShell } from '../win-shell.mjs';

/** A LaunchAgent has a short PATH, so the usual install folders are tried too. Windows passes its own resolver. */
export function defaultResolver({ env, home }) {
  if (process.platform === 'win32') return windowsResolver({ env, home });
  const dirs = [...String(env.PATH || '').split(path.delimiter), path.join(home, '.local', 'bin'), path.join(home, '.local', 'nodejs', 'node', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  return (name) => {
    if (name === 'orca' && env.CREW_ORCA) return { cmd: env.CREW_ORCA, pre: [] };
    const dir = dirs.find((d) => d && path.isAbsolute(d) && fs.existsSync(path.join(d, name)));
    return dir ? { cmd: path.join(dir, name), pre: [] } : null;
  };
}

/**
 * On a PC the tools are .exe files or npm's .cmd shims, and a program started by itself has a short PATH, so
 * their usual folders are tried too. A shim is only read, for the file it starts: never run through a shell.
 */
export function windowsResolver({ env, home }) {
  const get = (name) => env[name] ?? env[Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase())];
  const appData = get('APPDATA') || path.join(home, 'AppData', 'Roaming');
  const local = get('LOCALAPPDATA') || path.join(home, 'AppData', 'Local');
  const dirs = [...String(get('PATH') || '').split(path.delimiter).map((d) => d.replace(/^"|"$/g, '')),
    path.join(home, '.local', 'bin'), path.join(appData, 'npm'), path.join(local, 'agy', 'bin'), path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin')];
  const isFile = (f) => fs.statSync(f, { throwIfNoEntry: false })?.isFile();
  return (name) => {
    if (name === 'orca' && env.CREW_ORCA) return { cmd: env.CREW_ORCA, pre: [] };
    for (const dir of dirs) {
      if (!dir || !path.isAbsolute(dir)) continue;
      if (isFile(path.join(dir, `${name}.exe`))) return { cmd: path.join(dir, `${name}.exe`), pre: [] };
      const shim = path.join(dir, `${name}.cmd`);
      if (!isFile(shim)) continue;
      for (const m of fs.readFileSync(shim, 'utf8').matchAll(/"%(?:~dp0|dp0%)\\?([^"%\r\n]+\.(?:js|mjs|cjs|exe))"/gi)) {
        const target = path.join(dir, ...m[1].split(/[\\/]/));
        if (/^node\.exe$/i.test(path.basename(target)) || !isFile(target)) continue;
        return /\.exe$/i.test(target) ? { cmd: target, pre: [] } : { cmd: process.execPath, pre: [target] };
      }
      return null; // the first one found is what the person runs; if it cannot be read, do not guess another
    }
    return null;
  };
}

const system = (name) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name);

/** Every process with its parent, or null when Windows will not say. */
// Asked of the one PowerShell that stays open (win-shell.mjs), never a new one for each question.
const processList = (timeout = 15_000) => sharedShell(system('WindowsPowerShell\\v1.0\\powershell.exe')).run('Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }', { timeout })
  .then((out) => (out ? out.split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter(([pid, parent]) => pid > 0 && parent >= 0) : null));

/**
 * Ends a program with everything it started, on Windows, and says whether it is really gone. taskkill can be
 * refused ("Access denied", seen in some sessions); then each known child is ended by its number, then the
 * program itself. Never by name. `child`: {pid, kill()}.
 */
export async function endTree(child, { run = execFile, commandTimeout, list = () => processList(commandTimeout), kill = (pid, signal) => process.kill(pid, signal), wait = 5000 } = {}) {
  if (!child?.pid) return true;
  const alive = (pid) => {
    try {
      kill(pid, 0);
      return true;
    } catch (e) {
      return e.code === 'EPERM';
    }
  };
  // Looked at before anything ends: afterwards the children no longer say whose they were.
  const all = await list().catch(() => null);
  const below = [child.pid];
  for (let i = 0; all && i < below.length; i++) for (const [pid, parent] of all) if (parent === below[i] && !below.includes(pid)) below.push(pid);
  const taken = await new Promise((resolve) => run(system('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: commandTimeout }, (error) => resolve(!error)));
  if (!taken) {
    for (const pid of below.slice(1).reverse()) {
      try {
        kill(pid, 'SIGKILL');
      } catch {}
    }
    try {
      child.kill('SIGKILL');
    } catch {}
  }
  for (const until = Date.now() + wait; below.some(alive); await new Promise((r) => setTimeout(r, 100))) {
    if (Date.now() >= until) return false;
  }
  // Refused and the children unknown: something may still run.
  return taken || !!all;
}

/** Is a program of one of these names running? `names`: "codex.exe". Unsure counts as yes. */
export const windowsRunning = (names, run = execFile) => new Promise((resolve) => {
  run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe'), ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 8 << 20 }, (error, out) =>
    resolve(!!error || names.some((n) => String(out).toLowerCase().includes(`"${n.toLowerCase()}"`))));
});

export const exec = (cli, args, opts) => new Promise((resolve) => {
  const child = execFile(cli.cmd, [...cli.pre, ...args], { maxBuffer: 4 << 20, windowsHide: true, ...opts }, (error, stdout, stderr) => {
    resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr), timedOut: !!error?.killed });
  });
  child.stdin?.end(); // nothing to answer with: a question must not hang it
});

export function childEnv(env) {
  const out = { ...env };
  delete out.CLAUDECODE;
  // The server's own folder, which a tool could take for the chat's.
  delete out.PWD;
  delete out.OLDPWD;
  return out;
}

export function createOrcaCli({ env, resolveCli }) {
  /** {result} | {refused} | {down} | {unsure}: unsure means it may have happened anyway. */
  async function json(args, timeout = 8000) {
    const cli = resolveCli('orca');
    if (!cli) return { down: true };
    const r = await exec(cli, [...args, '--json'], { env: childEnv(env), timeout });
    let out;
    try {
      out = JSON.parse(r.stdout);
    } catch {}
    if (out?.ok === true) return { result: out.result || {} };
    if (out?.ok === false) return { refused: true, unsure: /timeout|unavailable|unknown/.test(out.error?.code || '') };
    return { unsure: r.timedOut, down: !r.timedOut };
  }
  let seen = { at: 0, value: false };
  return {
    json,
    async running() {
      if (Date.now() - seen.at > 15_000) {
        const r = await json(['status']);
        seen = { at: Date.now(), value: !!r.result && r.result.app?.running !== false };
      }
      return seen.value;
    },
    async repos() {
      const r = await json(['repo', 'list']);
      return (r.result?.repos || []).map((x) => x.path).filter((p) => typeof p === 'string');
    },
  };
}
