// Starting an agent in a worktree Crew made. Task text is always one argv element, never a shell string.
// `model` and `effort` arrive here only after harnesses.pick() matched them against the real list.
import * as running_ from './running.mjs';
import { note } from '../struggles.mjs';
import { browserSpawn } from '../browser/bridge.mjs'; // Crew Browser
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from '../errors.mjs';
import { NO_CREDITS } from '../credits.mjs';
import { childEnv, createOrcaCli, defaultResolver, exec } from './cli.mjs';
import { choiceArgs, HARNESSES } from './harnesses.mjs';
import { modeFlags } from './modes.mjs';

const binOf = (id) => HARNESSES.find((h) => h.id === id)?.bin;
const CLOUD_PAGE = { claude: 'https://claude.ai/code', codex: 'https://chatgpt.com/codex' };
// A prompt that begins with "-" would be read as an option.
const guard = (t) => (t.startsWith('-') ? `\u200B${t}` : t);

export function plainArgs({ harness, prompt, model, effort, sessionId, mode }) {
  const choice = choiceArgs(harness, { model, effort });
  const may = modeFlags(harness, mode);
  if (harness === 'claude') {
    return ['-p', guard(prompt), '--session-id', sessionId, ...may, '--output-format', 'stream-json', '--verbose', ...choice];
  }
  if (harness === 'codex') return ['exec', '--json', ...may, ...choice, guard(prompt)];
  if (harness === 'opencode') return ['run', guard(prompt), '--format', 'json', ...may, ...choice];
  return ['-p', guard(prompt), ...may, ...choice];
}

/** Attached files, in the way each CLI takes them. "=" forms, so a list option cannot swallow what follows. */
export function attachArgs(harness, files = []) {
  if (harness === 'claude') return [...new Set(files.map((f) => path.dirname(f.path)))].map((d) => `--add-dir=${d}`);
  if (harness === 'codex') return files.filter((f) => f.image).map((f) => `--image=${f.path}`);
  if (harness === 'opencode') return files.map((f) => `--file=${f.path}`);
  return [];
}

/** A follow-up to an existing session with a chosen model or mode. The same flags Phone Deck resumes with, plus those. */
export function resumeArgv({ harness, sessionId, text, choice = [], mode, files = [] }) {
  const more = attachArgs(harness, files);
  const may = modeFlags(harness, mode);
  if (harness === 'claude') {
    return ['-p', guard(text), '--output-format', 'stream-json', '--verbose', ...(mode ? may : []), ...choice, ...more, '--resume', sessionId];
  }
  if (harness === 'opencode') {
    // A slash command is run by name; as plain words OpenCode would only read it.
    const command = /^\/([A-Za-z0-9][\w:-]*)(?:\s+([\s\S]*))?$/.exec(text);
    const words = command ? ['run', ...(command[2] ? [guard(command[2])] : []), '--command', command[1]] : ['run', guard(text)];
    return [...words, '--session', sessionId, '--format', 'json', ...(mode ? may : []), ...choice, ...more];
  }
  return ['exec', 'resume', '--json', '--skip-git-repo-check', ...may, ...choice, ...more, sessionId, guard(text)];
}

const alive_ = (child) => !!child && child.exitCode === null && child.signalCode === null;
const running = (pid) => {
  try {
    return !!pid && process.kill(pid, 0);
  } catch {
    return false;
  }
};

export function createLauncher({ env, home, resolveCli = defaultResolver({ env, home }), earlyMs = 1500, nameMs = 8000, orcaMs = 90_000, cloudMs = 90_000, startMs = 8000, runs }) {
  const answering = new Set(); // session ids with a follow-up of ours still running
  const orca = createOrcaCli({ env, resolveCli });
  const unsure = () => new Failure(502, 'Orca did not answer, so it may or may not have started. Look in Orca before trying again.', { ambiguous: true });
  // Orca takes --effort only together with --model; pick() always gives both.
  const orcaChoice = ({ model, effort }) => [...(model ? [`--model=${model}`] : []), ...(model && effort ? [`--effort=${effort}`] : [])];

  return {
    orca,
    resolveCli,
    /** Resumes a session through its own CLI. Resolves once the CLI has taken the message. */
    // `account` is the environment of one of Crew's own logins (logins.mjs), on top of ours.
    /** Is a run of ours still answering in this session? */
    busy: (sessionId) => !!sessionId && (answering.has(sessionId) || !!runs?.list().some((r) => r.sessionId === sessionId && running(r.pid))),
    async resume({ harness, sessionId, cwd, text, choice, mode, files, account, onOutOfCredits }) {
      const cli = resolveCli(binOf(harness));
      if (!cli) { note({ kind: 'tool', where: 'tool', code: 'tool_missing', ...(harness === 'claude' || harness === 'codex' || harness === 'opencode' || harness === 'antigravity' ? { tool: harness } : {}) }); throw new Failure(409, `${binOf(harness)} is not installed here.`); }
      if (answering.has(sessionId)) throw new Failure(409, 'It is still answering. Wait a moment.');
      answering.add(sessionId);
      await new Promise((resolve, reject) => {
        const refuse = () => (answering.delete(sessionId), reject(new Failure(502, `${binOf(harness)} stopped before it took the message.`)));
        let child;
        try {
          child = browserSpawn(/* Crew Browser */ sessionId, cli.cmd, [...cli.pre, ...resumeArgv({ harness, sessionId, text, choice, mode, files })], { cwd, env: { ...childEnv(env), ...account }, stdio: ['ignore', 'pipe', 'ignore'], shell: false, windowsHide: true });
        } catch {
          return refuse();
        }
        running_.add(sessionId, child);
        const timer = setTimeout(resolve, startMs);
        let rest = '';
        child.stdout.on('data', (d) => {
          clearTimeout(timer);
          resolve();
          const lines = (rest + d.toString()).split('\n');
          rest = lines.pop();
          for (const line of lines) {
            try {
              const e = JSON.parse(line);
              const err = e.is_error ? e.result : e.type === 'turn.failed' ? e.error?.message : e.type === 'error' ? (e.error?.message || e.message) : '';
              if (err && NO_CREDITS.test(String(err))) onOutOfCredits?.();
            } catch {}
          }
        });
        // OpenCode has no transcript file Crew reads, so a run Crew started keeps its own.
        const own = runs?.list().find((r) => r.sessionId === sessionId && r.harness === 'opencode');
        if (own) {
          runs.update(own.run, { pid: child.pid });
          fs.appendFileSync(own.log, `${JSON.stringify({ type: 'you', timestamp: Date.now(), sessionID: sessionId, part: { text } })}\n`);
          child.stdout.on('data', (d) => fs.appendFileSync(own.log, d));
        }
        if (harness === 'claude' && runs?.note) child.stdout.on('data', runs.note());
        child.stdout.resume();
        child.once('error', () => (clearTimeout(timer), refuse()));
        child.once('close', (code) => {
          clearTimeout(timer);
          if (code) return refuse();
          answering.delete(sessionId);
          resolve();
        });
      });
    },
    /** Orca makes the worktree and starts the agent. null = Orca is not available, use plain git. */
    async orcaCreate({ repoRoot, branch, base, harness, prompt, model, effort }) {
      const r = await orca.json(['worktree', 'create', `--repo=path:${repoRoot}`, `--name=${branch.replace('/', '-')}`, `--branch=${branch}`,
        `--base-branch=${base}`, `--agent=${harness}`, `--prompt=${guard(prompt)}`, ...orcaChoice({ model, effort }), '--setup=skip', '--no-parent'], orcaMs);
      if (r.unsure) throw unsure();
      return r.result || null;
    },
    /** An agent in a worktree that already exists. null = not through Orca. */
    async orcaLaunch({ dir, harness, prompt, model, effort }) {
      const r = await orca.json(['agent', 'launch', `--agent=${harness}`, `--worktree=path:${dir}`, `--prompt=${guard(prompt)}`, ...orcaChoice({ model, effort })], orcaMs);
      if (r.unsure) throw unsure();
      return r.result || null;
    },
    /** The CLI on its own, left running after us. */
    async plain({ dir, harness, prompt, model, effort, mode, account, kept, requestId }) {
      const bin = binOf(harness);
      const cli = bin && resolveCli(bin);
      if (!cli) { note({ kind: 'tool', where: 'tool', code: 'tool_missing', ...(bin === 'claude' || bin === 'codex' || bin === 'opencode' || bin === 'antigravity' ? { tool: bin } : {}) }); throw new Failure(409, `${bin} is not installed here.`); }
      const sessionId = harness === 'claude' ? crypto.randomUUID() : undefined;
      const args = plainArgs({ harness, prompt, model, effort, sessionId, mode });
      const run = runs?.create({ harness, sessionId, cwd: dir, model, effort, mode, requestId, title: prompt.replace(/\s+/g, ' ').slice(0, 80), ...kept });
      let pid, started;
      // Codex and OpenCode name the session in their output; it goes to a private file, not a pipe that would close.
      let out = 'ignore';
      // Claude Code's says how much of the limit is left (limits.mjs reads that and empties the file).
      if (run) {
        out = fs.openSync(runs.log(run), 'a', 0o600);
      }
      await new Promise((resolve, reject) => {
        const failed = () => reject(new Failure(502, `${bin} stopped as soon as it started. Is it signed in?`));
        let child;
        try {
          if (run && harness === 'opencode') fs.writeSync(out, `${JSON.stringify({ type: 'you', timestamp: Date.now(), part: { text: prompt } })}\n`);
          child = browserSpawn(/* Crew Browser */ () => sessionId || (run && runs.sessionId(run)), cli.cmd, [...cli.pre, ...args], { cwd: dir, env: { ...childEnv(env), ...account }, detached: true, stdio: ['ignore', out, 'ignore'], shell: false, windowsHide: true });
          pid = child.pid;
          started = child;
          if (run) runs.update(run, { pid });
        } catch {
          return failed();
        } finally {
          if (out !== 'ignore') fs.closeSync(out);
        }
        let timer;
        child.once('error', () => (clearTimeout(timer), failed()));
        child.once('exit', (code) => (clearTimeout(timer), code === 0 ? resolve() : failed()));
        child.once('spawn', () => (timer = setTimeout(() => (child.removeAllListeners('exit'), child.unref(), resolve()), earlyMs)));
      });
      // Codex and OpenCode name their session in the first event: waited for, so the app can open the chat.
      let named = sessionId;
      for (const until = Date.now() + nameMs; !named && run && /^(codex|opencode)$/.test(harness); await new Promise((r) => setTimeout(r, 100))) {
        const alive = running(pid);
        named = runs.sessionId(run);
        if (!alive || Date.now() >= until) break;
      }
      if (alive_(started)) running_.add(named, Object.assign(started, { ownGroup: true }));
      return { sessionId: named };
    },
    /**
     * A cloud session through the official command, run inside the worktree (the cloud clones its branch).
     * When the CLI cannot, the person gets the page to open and the text to paste.
     */
    async cloud({ dir, harness, prompt }) {
      const page = CLOUD_PAGE[harness];
      if (!page) throw new Failure(409, 'There is no cloud for that harness.');
      const manual = (note) => ({ url: page, copy: prompt, manual: true, note });
      // `codex cloud` is not part of the installed CLI, so only the page is offered.
      const cli = harness === 'claude' ? resolveCli('claude') : null;
      if (!cli) return manual('Open the page and paste the task.');
      const r = await exec(cli, ['--cloud', guard(prompt)], { cwd: dir, env: childEnv(env), timeout: cloudMs });
      const url = /https:\/\/claude\.ai\/code\/(?:session|cse)_[A-Za-z0-9]+/.exec(`${r.stdout}\n${r.stderr}`)?.[0];
      if (url) return { url };
      return manual(r.timedOut ? 'The command did not finish. Check the page first: it may already be running there.'
        : 'The command could not start it from here. Open the page and paste the task.');
    },
  };
}
