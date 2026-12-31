// Keep the first paint independent of the gateway and the application module graph.
const status = document.querySelector('#starting');
status.querySelector('a').hidden = true;
let expired = false;
function failed() {
  if (expired || !status.isConnected) return;
  expired = true;
  status.textContent = 'Crew could not start. ';
  const retry = document.createElement('button');
  retry.textContent = 'Try again';
  retry.onclick = () => location.reload();
  status.append(retry);
}
const timer = setTimeout(failed, 15000);
try {
  if (!new URLSearchParams(location.search).has('demo')) {
    for (;;) {
      const response = await fetch('/ready', { signal: AbortSignal.timeout(5000) });
      if (expired) break;
      if (response.status === 204) break;
      if (response.status !== 202) throw Error();
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  }
  if (!expired) await import('./app.mjs');
} catch {
  failed();
} finally {
  clearTimeout(timer);
}
