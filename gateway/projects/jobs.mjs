// Starts and moves as jobs: idempotent by requestId, resumable from the last finished step, one clear failure line.
import { Failure } from '../errors.mjs';
import { shortHash } from './git.mjs';
import { createStore } from './store.mjs';

export function createJobs(file) {
  const store = createStore(file, { max: 60 });
  const live = new Map(); // id -> {job, waiters}
  const save = (job) => store.set(job.id, job);

  // Anything still "running" on disk was cut off by a restart.
  for (const [, job] of store.entries()) {
    if (job.state !== 'running') continue;
    job.state = 'failed';
    job.error = 'Crew restarted while this ran. Tap again to continue.';
    job.lines = [...job.lines.filter((l) => l.status !== 'running'), { text: job.error, status: 'error' }];
    job.rev++;
    save(job);
  }

  const view = (j) => ({
    id: j.id, state: j.state, rev: String(j.rev), lines: j.lines,
    ...(j.requestId ? { requestId: j.requestId } : {}),
    ...(j.agentId ? { agentId: j.agentId } : {}), ...(j.error ? { error: j.error } : {}),
    ...(j.open ? { open: j.open } : {}), ...(j.copy ? { copy: j.copy } : {}),
  });

  function touch(job) {
    job.rev++;
    save(job);
    const entry = live.get(job.id);
    for (const wake of entry?.waiters.splice(0) || []) wake();
  }

  /**
   * `work({line, step, job})`: `line` adds a journal line; `step(key, title, fn)` runs fn once ever for this job.
   * The same requestId returns the same job; after a failure it carries on where it stopped.
   */
  function post(requestId, what, work, { group } = {}) {
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) throw new Failure(400, 'The requestId is missing or not usable.');
    const id = `j-${shortHash(requestId, 16)}`;
    const digest = shortHash(JSON.stringify(what), 32);
    let job = store.get(id);
    if (job && job.digest !== digest) throw new Failure(409, 'That requestId was used for something else.');
    if (job && job.state !== 'failed') return view(job);
    // A second tap with a new requestId while the first still runs is the same wish.
    const twin = group && [...live.values()].find((e) => e.group === group && e.job.state === 'running');
    if (twin) return view(twin.job);
    job ??= { id, requestId, digest, state: 'running', rev: 0, lines: [], done: {} };
    Object.assign(job, { state: 'running', error: undefined, lines: job.lines.filter((l) => l.status === 'ok') });
    live.set(id, { job, group, waiters: live.get(id)?.waiters || [] });
    touch(job);

    const line = (text, status = 'ok') => {
      if (job.lines.at(-1)?.text !== text) job.lines.push({ text, status });
      touch(job);
    };
    async function step(key, title, fn) {
      if (key in job.done) return job.done[key];
      const mine = { text: title, status: 'running' };
      job.lines.push(mine);
      touch(job);
      try {
        const out = await fn();
        job.done[key] = out ?? null;
        mine.status = 'ok';
        touch(job);
        return out;
      } catch (e) {
        mine.status = 'error';
        throw e;
      }
    }
    const entry = live.get(id);
    entry.finished = (async () => {
      try {
        await work({ line, step, job });
        job.state = 'done';
      } catch (e) {
        job.state = 'failed';
        // Only our own sentences: another error's message could hold private text.
        job.error = e instanceof Failure ? e.message : 'Something went wrong. Nothing was lost.';
        job.lines.push({ text: job.error, status: 'error' });
      }
      touch(job);
      live.delete(id);
    })();
    return view(job);
  }

  async function get({ id, since, wait = 0, signal } = {}) {
    let job = live.get(id)?.job || store.get(id);
    if (!job) throw new Failure(404, 'There is no such job.');
    const entry = live.get(id);
    if (entry && wait > 0 && job.state === 'running' && String(job.rev) === String(since)) {
      await new Promise((resolve) => {
        const done = () => (clearTimeout(timer), signal?.removeEventListener('abort', done), resolve());
        const timer = setTimeout(done, wait);
        entry.waiters.push(done);
        signal?.addEventListener('abort', done);
      });
    }
    return view(job);
  }

  return {
    replay(requestId, what) {
      if (typeof requestId !== 'string') return false;
      const job = store.get('j-' + shortHash(requestId, 16));
      return job && job.state !== 'failed' && job.digest === shortHash(JSON.stringify(what), 32);
    },
    post,
    get,
    /** Resolves when the job stops running (for tests and shutdown). */
    async settled(id) {
      await live.get(id)?.finished;
      return get({ id });
    },
    all: () => store.entries().map(([, j]) => j),
  };
}
