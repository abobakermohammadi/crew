// A Codex turn that words can still be put into: run over Codex's own `app-server` (thread/resume,
// turn/start, turn/steer, turn/interrupt) instead of `codex exec`. One process per running turn, on the same
// sign-in as before; while it runs it is the only writer of that chat. Gone as soon as the turn is over.
import { browserSpawn } from './browser/bridge.mjs'; // Crew Browser
import path from 'node:path';
import { Failure } from './errors.mjs';
import { finder } from './ways.mjs';

const START = 30_000;
const LONGEST = 2 * 3600_000;
const LINE = 8 << 20;
const words = (text) => [{ type: 'text', text, text_elements: [] }];

export function createCodexTurns({ home, env, bins, command, onChange = () => {}, startMs = START }) {
  const live = new Map(); // session id -> entry
  const which = finder({ home, env, bins });

  function end(e) {
    if (live.get(e.id) !== e) return;
    live.delete(e.id);
    clearTimeout(e.timer);
    for (const wait of e.waiting.values()) wait({ error: { message: 'gone' } });
    e.child.stdin.end();
    e.child.kill();
    onChange();
  }

  const write = (e, message) => e.child.stdin.writable && e.child.stdin.write(`${JSON.stringify(message)}\n`);
  const ask = (e, method, params) => new Promise((resolve) => {
    const id = ++e.seq;
    const timer = setTimeout(() => resolve({ error: { message: 'no answer' } }), startMs);
    e.waiting.set(id, (answer) => {
      clearTimeout(timer);
      e.waiting.delete(id);
      resolve(answer);
    });
    write(e, { id, method, params });
  });

  function read(e, m) {
    if (m.id !== undefined && !m.method) return e.waiting.get(m.id)?.(m);
    // Nothing is approved here: turns run with "never ask", like `codex exec`.
    if (m.id !== undefined) return void write(e, { id: m.id, error: { code: -32601, message: 'Not supported.' } });
    if (m.method === 'turn/completed' && (!e.turn || m.params?.turn?.id === e.turn)) {
      e.over = true;
      end(e);
    }
  }

  return {
    busy: (id) => live.has(id),
    /**
     * Starts a turn in an existing chat. False when it could not be started and nothing was said, so the
     * usual way may take it. `mode` as modes.mjs names it; full only when the owner chose it for this chat.
     */
    async send({ sessionId, cwd, text, mode, model, effort, account }) {
      if (live.has(sessionId)) throw new Failure(409, 'It is still answering. Wait a moment.');
      const cli = command ?? which('codex');
      if (!cli) return false;
      let child;
      try {
        child = browserSpawn(/* Crew Browser */ sessionId, cli, ['app-server'], { cwd, env: { ...env, ...account, PATH: `${path.dirname(cli)}:${env.PATH || ''}` }, stdio: ['pipe', 'pipe', 'ignore'] });
      } catch {
        return false;
      }
      const e = { id: sessionId, child, seq: 0, waiting: new Map(), turn: null };
      live.set(sessionId, e);
      child.stdin.on('error', () => {});
      child.on('error', () => end(e));
      child.on('close', () => end(e));
      let buf = '';
      child.stdout.setEncoding('utf8').on('data', (d) => {
        buf += d;
        for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
          try {
            read(e, JSON.parse(buf.slice(0, i)));
          } catch {}
        }
        if (buf.length > LINE) buf = '';
      });
      const hello = await ask(e, 'initialize', { clientInfo: { name: 'crew', title: 'Crew', version: '1.0.0' } });
      if (!hello.error) write(e, { method: 'initialized' });
      const sandbox = mode === 'full' ? 'danger-full-access' : mode === 'ask' ? 'read-only' : 'workspace-write';
      const resumed = hello.error ? hello : await ask(e, 'thread/resume', { threadId: sessionId, cwd, sandbox, approvalPolicy: 'never', excludeTurns: true, ...(model ? { model } : {}) });
      if (resumed.error) {
        end(e);
        return false;
      }
      const started = await ask(e, 'turn/start', { threadId: sessionId, input: words(text), ...(effort ? { effort } : {}) });
      if (started.error) {
        const unsure = started.error.message === 'no answer' || started.error.message === 'gone';
        end(e);
        // It may have begun: never said a second time.
        if (unsure && !e.over) throw new Failure(504, 'Not sure it arrived. Check the chat.', { ambiguous: true });
        return !!e.over;
      }
      if (e.over) return true; // completion can arrive in the same chunk as the start reply
      e.turn = started.result?.turn?.id ?? null;
      e.timer = setTimeout(() => end(e), LONGEST);
      e.timer.unref?.();
      onChange();
      return true;
    },
    /** Words into the running turn. False when there is none to take them. */
    async steer(sessionId, text) {
      const e = live.get(sessionId);
      if (!e?.turn) return false;
      const r = await ask(e, 'turn/steer', { threadId: sessionId, expectedTurnId: e.turn, input: words(text) });
      if (['no answer', 'gone'].includes(r.error?.message)) throw new Failure(504, 'Not sure it arrived. Check the chat.', { ambiguous: true });
      return !r.error;
    },
    stop(sessionId) {
      const e = live.get(sessionId);
      if (!e) return false;
      if (e.turn) write(e, { id: ++e.seq, method: 'turn/interrupt', params: { threadId: sessionId, turnId: e.turn } });
      // The interrupt is written down by Codex itself; if it says nothing, the process ends.
      setTimeout(() => end(e), 3000).unref?.();
      return true;
    },
    close() {
      for (const e of [...live.values()]) end(e);
    },
  };
}
