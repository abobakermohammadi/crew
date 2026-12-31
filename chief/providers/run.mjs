// Starts an AI command line safely: argv only, empty folder, a short environment, prompt on stdin.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProviderError } from './limits.mjs';

// No API keys pass through, so the claude and codex commands use the owner's plans and nothing else.
const KEEP = ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'SystemRoot', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'XDG_CONFIG_HOME'];
export const childEnv = (env) => Object.fromEntries(KEEP.filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));

export function runLines({ command, args, input, env, timeoutMs, signal, onLine, spawnImpl = spawn }) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-ask-'));
  return new Promise((resolve, reject) => {
    let rest = '', err = '', done = false;
    const child = spawnImpl(command, args, { cwd, env: childEnv(env), stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      fs.rm(cwd, { recursive: true, force: true }, () => {});
      error ? reject(error) : resolve(value);
    };
    const stop = () => (child.kill('SIGTERM'), finish(new ProviderError('stopped', 'Stopped')));
    const timer = setTimeout(() => (child.kill('SIGTERM'), finish(new ProviderError('busy', `${path.basename(command)} took too long`))), timeoutMs);
    signal?.addEventListener('abort', stop);
    child.on('error', (e) => finish(new ProviderError('auth', `${path.basename(command)} could not start (${e.code || 'error'})`)));
    child.stdout.setEncoding('utf8').on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      for (const line of lines) emit(line);
    });
    child.stderr.setEncoding('utf8').on('data', (d) => (err = (err + d).slice(-2000)));
    child.on('close', (code) => {
      emit(rest);
      finish(null, { code, err: err.trim() });
    });
    function emit(line) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      onLine(event);
    }
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    if (signal?.aborted) stop();
  });
}
