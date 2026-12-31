// Serialize generations. Changing pages or hiding the window cancels the current wait.
export function polling(step, onError, minDelay = 750) {
  let current,
    tail = Promise.resolve();
  async function loop(signal) {
    let first = true,
      failures = 0;
    while (!signal.aborted) {
      const start = Date.now();
      try {
        await step(signal, first);
        failures = 0;
        first = false;
      } catch (error) {
        if (signal.aborted) return;
        onError(error);
        failures++;
        first = true;
      }
      if (signal.aborted) return;
      const ms = failures ? Math.min(30000, 1500 * 2 ** failures) : minDelay - (Date.now() - start);
      if (ms > 0)
        await new Promise((resolve) => {
          const end = () => {
            signal.removeEventListener('abort', end);
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(end, ms);
          signal.addEventListener('abort', end, { once: true });
        });
    }
  }
  return (visible) => {
    current?.abort();
    if (visible) {
      current = new AbortController();
      const signal = current.signal;
      tail = tail.then(() => loop(signal));
    }
  };
}
