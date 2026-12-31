import http from 'node:http';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { BrowserDesk } from './control.mjs';
import { brief } from './brief.mjs';

let current;
const secret = () => randomBytes(32).toString('hex');

// The session comes from the launching process, never from command arguments.
// Codex and OpenCode can name a new session after spawn.
export function browserSpawn(session, command, args, options) {
  // OpenCode works in PWD when it is set, whatever folder it was started in.
  if (options.cwd) options = { ...options, env: { ...(options.env ?? process.env), PWD: options.cwd } };
  const link = current?.agent(session);
  if (!link) return spawn(command, args, options);
  try {
    const search = [import.meta.dirname, options.env?.PATH || '/usr/bin:/bin', path.dirname(process.execPath)];
    const told = brief(command, args, { ...options.env, ...link.env, PATH: search.join(path.delimiter) });
    const child = spawn(command, told.args, { ...options, env: told.env });
    child.once('error', link.remove);
    child.once('close', link.remove);
    return child;
  } catch (e) { link.remove(); throw e; }
}

export async function startBrowser(desk = new BrowserDesk(), createServer = http.createServer) {
  const links = new Map();
  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 5000 }, async (req, res) => {
    const reply = (status, data) => {
      if (res.destroyed) return;
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify(data));
    };
    const access = req.headers['x-crew-browser'];
    const link = links.get(access);
    if (!link || link.until < Date.now() || req.method !== 'POST' || req.url !== '/' ||
        req.headers.host !== '127.0.0.1:' + port || req.headers.origin || req.headers['sec-fetch-site'] ||
        req.headers['content-type'] !== 'application/json') return reply(403, {});
    const stop = new AbortController();
    res.once('close', () => stop.abort());
    try {
      let body = '';
      req.setEncoding('utf8');
      for await (const part of req) {
        body += part;
        if (body.length > 16384) return reply(413, {});
      }
      const q = JSON.parse(body);
      if (links.get(access) !== link || link.until < Date.now()) return reply(403, {});
      if (!q || typeof q.op !== 'string' || link.removed) return reply(400, {});
      if (link.owner) link.until = Date.now() + 60_000;
      const chat = typeof link.session === 'function' ? link.session() : link.session;
      // Do not route a command to a throwaway profile while the CLI is naming the chat.
      if (!link.owner && !chat) return reply(200, { wait: 'Chat starting. Try again shortly.' });
      const answer = link.owner ? await desk.owner(link, q) : await desk.agent(chat, q, AbortSignal.any([stop.signal, link.life.signal]));
      reply(200, answer);
    } catch { reply(409, { error: 'Browser unavailable or page changed. Check Chrome and try again.' }); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const timer = setInterval(() => {
    for (const [key, link] of links) if (link.until < Date.now()) links.delete(key);
    desk.sweep().catch(() => {});
  }, 2000).unref();
  const service = {
    agent(session) {
      const key = secret();
      const link = { session, until: Infinity, life: new AbortController() };
      links.set(key, link);
      return {
        env: { CREW_BROWSER: path.join(import.meta.dirname, 'crew-browser'), CREW_BROWSER_PORT: String(port), CREW_BROWSER_ACCESS: key },
        remove() { link.removed = true; link.life.abort(); links.delete(key); },
      };
    },
    viewer(info) {
      const key = secret();
      const chat = info?.local && typeof info.sessionId === 'string' ? info.sessionId : '';
      const name = typeof info?.tool === 'string' && info.tool ? info.tool.slice(0, 40) : 'Agent';
      links.set(key, { owner: true, chat, name, until: Date.now() + 60_000 });
      return { port, key };
    },
    async close() {
      if (current === service) current = null;
      clearInterval(timer);
      server.closeAllConnections();
      server.close();
      for (const link of links.values()) link.life?.abort();
      links.clear();
      await desk.sweep(true);
    },
  };
  current = service;
  return service;
}
