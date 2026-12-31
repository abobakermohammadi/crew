// One PowerShell that stays open on a PC. A question goes in on its stdin and its answer ends with a marker line, so
// no new PowerShell starts for each question (on a busy PC that costs seconds each time). One question at a time.
// A question past its limit ends the shell; the next question starts a new one.
import { spawn } from 'node:child_process';
import path from 'node:path';

const ARGS = ['-NoProfile', '-NonInteractive', '-NoExit', '-Command', '-'];

export function createShell({ exe, args = ARGS, limit = 10_000, spawnFn = spawn } = {}) {
  let child = null;
  let buf = '';
  let current = null; // {id, script, resolve, timer, limit}
  const queue = [];
  let seq = 0;

  function start() {
    const me = spawnFn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child = me;
    // Only the shell that is current may answer: a stopped one that exits late must not end the next question.
    const gone = () => {
      if (child !== me) return;
      child = null;
      finish('');
    };
    me.stdout.setEncoding('utf8');
    me.stdout.on('data', (d) => {
      if (child !== me) return;
      buf += d;
      answer();
    });
    me.on('error', gone);
    me.on('exit', gone);
    me.stdin.on('error', gone);
  }

  function answer() {
    if (!current) {
      buf = '';
      return;
    }
    const mark = `<<CREW-END-${current.id}>>`;
    const at = buf.indexOf(mark);
    if (at < 0) return;
    const text = buf.slice(0, at);
    buf = buf.slice(at + mark.length).replace(/^\r?\n/, '');
    finish(text);
  }

  function finish(text) {
    if (!current) return;
    const job = current;
    current = null;
    clearTimeout(job.timer);
    job.resolve(text);
    next();
  }

  function stop() {
    const me = child;
    child = null;
    try {
      me?.kill();
    } catch {}
  }

  function next() {
    if (current || !queue.length) return;
    current = queue.shift();
    if (!child) {
      buf = '';
      try {
        start();
      } catch {
        return finish('');
      }
    }
    current.timer = setTimeout(() => {
      stop();
      finish('');
    }, current.limit);
    child.stdin.write(`${current.script}\nWrite-Output '<<CREW-END-${current.id}>>'\n`);
  }

  return {
    /** Runs one script and resolves with its text ('' when it fails or runs past the limit). */
    run(script, { timeout = limit } = {}) {
      return new Promise((resolve) => {
        queue.push({ id: ++seq, script: String(script).replace(/\r?\n/g, ' '), resolve, limit: timeout });
        next();
      });
    },
    close() {
      stop();
    },
  };
}

// One shell per PowerShell program, shared by everything in this process.
const shared = new Map();
export function sharedShell(exe = path.win32.join('C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')) {
  if (!shared.has(exe)) shared.set(exe, createShell({ exe }));
  return shared.get(exe);
}
