// One helper per installation. The first one holds a named pipe (on Windows a pipe name can only
// be owned once, like a named mutex). Setup asks it to stop through the same pipe and waits.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export function pipeName(dir, platform = process.platform) {
  return platform === 'win32'
    ? `\\\\.\\pipe\\crew-helper-${crypto.createHash('sha256').update(dir.toLowerCase()).digest('hex').slice(0, 16)}`
    : path.join(dir, 'helper.sock');
}

const reach = (name, ms = 1000) => new Promise((resolve) => {
  const socket = net.connect(name);
  const timeout = setTimeout(() => { socket.destroy(); resolve(false); }, ms);
  socket.once('connect', () => clearTimeout(timeout)).once('close', () => clearTimeout(timeout));
  socket.once('connect', () => resolve(socket)).once('error', (e) => resolve(e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? null : false));
});

/** Null when another helper already holds it. `onStop` runs when setup asks. */
export async function claim(name, onStop, onOpen) {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', (d) => {
      if (String(d) === 'stop') onStop(server, socket);
      else if (String(d) === 'open') { socket.end(); onOpen?.(); }
    });
  });
  const listen = () => new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(name, () => resolve(true));
  });
  if (await listen()) return server;
  const other = await reach(name);
  if (other !== null) return other && other.destroy(), null;
  if (!name.startsWith('\\\\')) fs.rmSync(name, { force: true }); // left behind by a crash
  return (await listen()) ? server : null;
}

/** True only when it is certain that no helper is running any more. */
export async function stopRunning(name, ms = 8000) {
  const end = Date.now() + ms;
  let requested = false;
  while (Date.now() < end) {
    const socket = await reach(name, Math.min(500, end - Date.now()));
    if (socket === null) return true;
    // A busy pipe may not accept the first connection. Send once, then probe.
    if (socket) {
      socket.on('error', () => {});
      if (requested) socket.destroy();
      else { socket.end('stop'); requested = true; }
    }
    const remaining = end - Date.now();
    if (remaining > 0) await new Promise(r => setTimeout(r, Math.min(100, remaining)));
  }
  return false;
}

export async function requestOpen(name) {
  const socket = await reach(name);
  if (socket) {
    socket.on('error', () => {});
    socket.end('open');
  }
}
