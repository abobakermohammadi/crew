// "I need you to do something": an agent stuck on a step only the person can do.
// Its words are untrusted and are only ever shown, never acted on.
import crypto from 'node:crypto';
import { Failure } from './errors.mjs';
import { cut, oneLine, plain } from './text.mjs';

const LIFE = 30 * 60_000;
export const webUrl = (s) => {
  try {
    const u = new URL(String(s));
    if ((u.protocol === 'https:' || u.protocol === 'http:') && String(s).length <= 500) return u.href;
  } catch {}
  return null;
};

export function createHands({ tidy, onChange, abandonMs = 90_000, openPerProject = 3, lifeMs = LIFE }) {
  const all = new Map(); // id -> {public fields, result, waiters, timers}
  const open = () => [...all.values()].filter((h) => !h.result);
  const clean = (s, n) => cut(oneLine(tidy(plain(s))), n);

  function finish(h, result) {
    if (h.result) return;
    h.result = result;
    clearTimeout(h.abandon);
    clearTimeout(h.life);
    for (const wake of h.waiters) wake();
    h.waiters.clear();
    onChange();
    setTimeout(() => all.delete(h.id), 60_000).unref(); // long enough for the asker to hear
  }
  // An agent that stopped asking no longer needs anyone.
  const expectAgain = (h) => {
    clearTimeout(h.abandon);
    h.abandon = setTimeout(() => finish(h, 'timed out'), abandonMs).unref();
  };

  return {
    /** who: {agentId?, project} */
    create({ reason, app, url }, who) {
      const text = typeof reason === 'string' ? clean(reason, 300) : '';
      if (!text) throw new Failure(400, 'Say what you need the person to do.');
      const project = clean(who.project, 60) || 'no folder';
      if (open().filter((h) => h.public.project === project).length >= openPerProject || open().length >= 20) {
        throw new Failure(429, 'There are already enough open requests for hands. Wait for those first.');
      }
      const link = url === undefined ? null : webUrl(url);
      const id = `h-${crypto.randomBytes(9).toString('base64url')}`;
      const h = {
        id,
        waiters: new Set(),
        public: {
          id,
          ...(who.agentId ? { agentId: who.agentId } : {}),
          project,
          reason: text,
          ...(typeof app === 'string' && clean(app, 60) ? { app: clean(app, 60) } : {}),
          ...(link ? { url: link } : {}),
          at: Date.now(),
        },
      };
      all.set(id, h);
      expectAgain(h);
      h.life = setTimeout(() => finish(h, 'timed out'), lifeMs).unref();
      onChange();
      return { id };
    },
    async wait(id, ms, signal) {
      const h = all.get(id);
      if (!h) throw new Failure(404, 'That request is gone.');
      if (!h.result) {
        expectAgain(h);
        await new Promise((resolve) => {
          const done = () => {
            clearTimeout(timer);
            h.waiters.delete(done);
            signal?.removeEventListener('abort', done);
            resolve();
          };
          const timer = setTimeout(done, ms);
          h.waiters.add(done);
          signal?.addEventListener('abort', done);
        });
        if (!h.result) expectAgain(h);
      }
      return h.result ? { result: h.result } : {};
    },
    answer({ id, result }) {
      if (result !== 'done' && result !== 'skipped') throw new Failure(400, 'Answer with done or skipped.');
      const h = all.get(id);
      if (!h || h.result) throw new Failure(409, 'Already answered or gone.');
      finish(h, result);
      return { ok: true };
    },
    /** Names the sub-agent that asked, once its transcript shows it. */
    attribute(id, { worker }) {
      const h = all.get(id);
      if (!h || h.result || !worker) return;
      h.public.worker = clean(worker, 40);
      onChange();
    },
    withdraw(id) {
      const h = all.get(id);
      if (h) finish(h, 'skipped');
      return { ok: true };
    },
    list: () => open().map((h) => h.public),
    close() {
      for (const h of all.values()) clearTimeout(h.abandon), clearTimeout(h.life);
    },
  };
}
