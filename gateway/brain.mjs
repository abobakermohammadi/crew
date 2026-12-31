// Keeps one brain process (JSON lines on stdin/stdout). Restarts it with backoff if it dies or stops answering ping.
// Everything it returns is untrusted; callers validate and have their own fallbacks.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Failure } from './errors.mjs';

const MAX_LINE = 1 << 20;
const WARM_FOR = 170_000; // the speech engine quits after 180 s without a recording

/** Half a second of silence, 16 kHz mono. */
function silence() {
  const b = Buffer.alloc(44 + 16_000);
  b.write('RIFF', 0); b.writeUInt32LE(36 + 16_000, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16_000, 24); b.writeUInt32LE(32_000, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(16_000, 40);
  return b;
}

const OFF = () => new Failure(503, 'The brain on the Mac is not available.');

export function createBrain({ brainPath, env }, { llmTimeout = 8000, transcribeTimeout = 60_000, pingTimeout = 10_000, backoff = 500, idleMs = 3 * 60_000 } = {}) {
  let child = null;
  let seq = 0;
  let fails = 0;
  let notBefore = 0;
  let rest = null; // quits an unused brain
  let heardAt = 0; // when the speech engine last did something, so it is loaded
  let warming = null;
  let closed = false;
  const pending = new Map();

  function drop(proc) {
    if (child !== proc) return;
    child = null;
    heardAt = 0;
    notBefore = Date.now() + Math.min(backoff * 2 ** fails++, 30_000);
    for (const p of pending.values()) p.reject(OFF());
    pending.clear();
    proc.kill('SIGKILL');
  }

  function start() {
    if (child) return child;
    if (closed || Date.now() < notBefore || !fs.existsSync(brainPath)) return null;
    let proc;
    try {
      // stderr is thrown away: it may mention what was said.
      proc = spawn(brainPath, [], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      notBefore = Date.now() + 30_000;
      return null;
    }
    child = proc;
    let buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        const p = pending.get(msg?.id);
        if (!p) continue;
        pending.delete(msg.id);
        fails = 0;
        if (msg.ok === true && p.op === 'transcribe') heardAt = Date.now();
        msg.ok === true ? p.resolve(msg) : p.reject(new Failure(502, 'The brain could not do that.'));
      }
      if (buf.length > MAX_LINE) drop(proc);
    });
    proc.stdin.on('error', () => drop(proc));
    proc.on('error', () => drop(proc));
    proc.on('exit', () => drop(proc));
    return proc;
  }

  // It runs only while someone is talking: nobody asked for a while, so let its memory go.
  function sleepSoon() {
    clearTimeout(rest);
    rest = setTimeout(() => {
      if (!child) return;
      if (pending.size) return sleepSoon();
      const proc = child;
      child = null;
      heardAt = 0;
      proc.kill();
    }, idleMs);
    rest.unref();
  }

  /** spawn: false asks only a brain that is already running. */
  function call(op, args = {}, { timeout, spawn: mayStart = true } = {}) {
    return new Promise((resolve, reject) => {
      const proc = mayStart ? start() : child;
      if (proc) sleepSoon();
      if (!proc) return reject(OFF());
      const id = `c${++seq}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Failure(504, 'The brain took too long.'));
        // A slow answer is no reason to kill it (the model may just be busy); silence on ping is.
        if (op === 'ping') drop(proc);
        else if (child === proc && ![...pending.values()].some((p) => p.op === 'ping')) call('ping').catch(() => {});
      }, timeout ?? { ping: pingTimeout, transcribe: transcribeTimeout }[op] ?? llmTimeout);
      const done = (fn) => (v) => (clearTimeout(timer), fn(v));
      pending.set(id, { op, resolve: done(resolve), reject: done(reject) });
      proc.stdin.write(JSON.stringify({ ...args, id, op }) + '\n');
    });
  }

  return {
    call,
    running: () => !!child,
    /** True once the speech engine has its model in memory. */
    warmed: () => !!child && Date.now() - heardAt < WARM_FOR,
    /** Starts the process and has it hear silence, which loads the speech model before the person speaks. */
    warm() {
      if (warming || (child && Date.now() - heardAt < 60_000)) return warming ?? Promise.resolve();
      warming = (async () => {
        await call('ping', {}, { timeout: 45_000 });
        const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'crew-warm-'));
        try {
          const file = path.join(dir, 'silence.wav');
          await fs.promises.writeFile(file, silence(), { mode: 0o600 });
          await call('transcribe', { path: file, hints: [] });
        } finally {
          await fs.promises.rm(dir, { recursive: true, force: true });
        }
      })().catch(() => {}).finally(() => (warming = null));
      return warming;
    },
    close() {
      closed = true;
      clearTimeout(rest);
      if (child) drop(child);
    },
  };
}
