// Slow helpers (PowerShell/CIM, CLI lists, git status) go through one queue here: they run one after another,
// never two at once, each with a time limit. A request never waits for them. Each helper keeps its own last
// result (and its own file on disk), so a request answers with that at once and starts a new look behind it.

const sharedQueue = [];
let sharedBusy = false;

/**
 * Runs `fn` in the shared queue. Resolves to its value, to null when it passes `limit` ms (its signal aborts
 * then, so a child process can be stopped), or rejects when it fails. The caller decides what to keep, so a
 * timeout keeps the old result.
 */
export function slowRun(fn, { limit = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    sharedQueue.push({ fn, limit, resolve, reject });
    void pumpShared();
  });
}

async function pumpShared() {
  if (sharedBusy) return;
  sharedBusy = true;
  try {
    while (sharedQueue.length) {
      const job = sharedQueue.shift();
      try {
        job.resolve(await runLimited(job.fn, job.limit));
      } catch (e) {
        job.reject(e);
      }
    }
  } finally {
    sharedBusy = false;
  }
}

async function runLimited(fn, limit) {
  const ctrl = new AbortController();
  let timer;
  const limited = new Promise((resolve) => {
    timer = setTimeout(() => {
      ctrl.abort();
      resolve(null);
    }, limit);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => fn({ signal: ctrl.signal })), limited]);
  } finally {
    clearTimeout(timer);
  }
}
