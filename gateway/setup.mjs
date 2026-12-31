// A PC on its own, at first start and after: which tools are there and signed in, and on the owner's click
// their makers' own installer or sign-in. Answers hold names and yes or no, never a login or a path.
import { spawn } from 'node:child_process';
import { note } from './struggles.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { childEnv, defaultResolver, exec, endTree } from './projects/cli.mjs';

// Each maker's documented Windows installer, run in PowerShell after the owner's click.
export const TOOLS = {
  claude: { name: 'Claude Code', install: 'irm https://claude.ai/install.ps1 | iex' },
  codex: { name: 'Codex', install: 'irm https://chatgpt.com/codex/install.ps1 | iex' },
  agy: { name: 'Antigravity', install: 'curl.exe -fsSL https://antigravity.google/cli/install.cmd -o "$env:TEMP\\agy-install.cmd"; if ($LASTEXITCODE -ne 0) { exit 1 }; & "$env:TEMP\\agy-install.cmd"; $c = $LASTEXITCODE; Remove-Item "$env:TEMP\\agy-install.cmd"; exit $c' },
};
const LIMIT = 10 * 60_000;
const SPACE = 500 * 1024 ** 2;

export function createSetup({ env, home, resolveCli = () => defaultResolver({ env, home }), start = spawn, run = exec, free, platform = process.platform }) {
  let job = null; // one installer at a time: {tool, state, line}
  const room = free ?? (() => {
    const s = fs.statfsSync(home);
    return s.bavail * s.bsize;
  });

  /** The tool's own answer to "am I signed in"; unknown where it has no such question. */
  async function signedIn(id, cli) {
    if (id === 'codex') return (await run(cli, ['login', 'status'], { env: childEnv(env), timeout: 20_000 })).ok;
    if (id !== 'claude') return null;
    const r = await run(cli, ['auth', 'status'], { env: childEnv(env), timeout: 20_000 });
    try {
      return JSON.parse(r.stdout).loggedIn === true;
    } catch {
      return null;
    }
  }

  async function status() {
    const find = resolveCli();
    const tools = await Promise.all(Object.entries(TOOLS).map(async ([id, t]) => {
      const cli = find(id);
      return { id, name: t.name, installed: !!cli, ...(cli ? { signedIn: await signedIn(id, cli) } : { command: t.install }) };
    }));
    return { tools, git: !!find('git'), ...(job ? { job: { ...job } } : {}) };
  }

  function install(id) {
    if (platform !== 'win32') throw new Failure(409, 'This installs on a Windows PC.');
    if (job?.state === 'installing') throw new Failure(409, `${TOOLS[job.tool].name} is still being installed.`);
    if (room() < SPACE) throw new Failure(409, 'There is less than 500 MB free on this PC. Free some space first.');
    job = { tool: id, state: 'installing', line: 'Starting…' };
    const shell = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = start(shell, ['-NoProfile', '-NonInteractive', '-Command', `$ProgressPreference='SilentlyContinue'; ${TOOLS[id].install}`], { env: childEnv(env), cwd: home, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const mine = job;
    const say = (d) => {
      const last = String(d).replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').pop().trim();
      if (last) mine.line = last.split(home).join('~').slice(0, 160);
    };
    child.stdout?.on('data', say);
    child.stderr?.on('data', say);
    const timer = setTimeout(() => (platform === 'win32' ? void endTree(child) : child.kill?.()), LIMIT);
    timer.unref?.();
    const end = (ok) => {
      clearTimeout(timer);
      if (mine.state !== 'installing') return;
      mine.state = ok && resolveCli()(id) ? 'done' : 'failed';
      if (mine.state === 'failed') mine.line = `${TOOLS[id].name} was not installed: ${mine.line}. Check the internet connection and try again.`;
    };
    child.once('error', () => end(false));
    child.once('close', (code) => end(code === 0));
  }

  /** A tool with no sign-in command of its own to drive: it is opened in its window, where it asks. */
  async function open(id) {
    const cli = resolveCli()(id);
    if (!cli) { note({ kind: 'tool', where: 'tool', code: 'tool_missing', tool: id === 'agy' ? 'antigravity' : id }); throw new Failure(409, `${TOOLS[id].name} is not installed here.`); }
    const child = start(cli.cmd, cli.pre, { env: childEnv(env), cwd: home, detached: true, stdio: 'ignore', windowsHide: false });
    await new Promise((resolve, reject) => {
      child.once('error', () => reject(new Failure(500, 'Could not open the tool. Try again.')));
      child.once('spawn', resolve);
    });
    child.unref?.();
  }

  return {
    status,
    async change({ do: what, tool } = {}) {
      if (!Object.hasOwn(TOOLS, tool)) throw new Failure(400, 'Which tool?');
      if (what === 'install') install(tool);
      else if (what === 'open') await open(tool);
      else throw new Failure(400, 'Say install or open.');
      return status();
    },
  };
}
