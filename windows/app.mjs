import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createClient } from './net.mjs';

export const assets = [
  'index.html',
  'style.css',
  'app.mjs',
  'start.mjs',
  'ui.mjs',
  'markdown.mjs',
  'poll.mjs',
  'field.mjs',
  'messages.mjs',
  'asks.mjs',
  'settings.mjs',
  'cards.mjs',
  'stage.mjs',
  'changes.mjs',
  'corner.mjs',
  'fetched.mjs',
  'plugins.mjs',
  'accounts.mjs',
  'struggles.mjs',
  'telegram.mjs',
  'skills.mjs',
  'alfred-telegram.jpg',
  'alerts.mjs',
  'alfred-orb.mjs',
  'notes.mjs',
  'welcome.mjs',
  'hello.json',
  'today.mjs',
  'pc.mjs',
  'demo.mjs',
  'Body.png',
  'EyeL.png',
  'EyeR.png',
];
export const webRoot = fileURLToPath(
  fs.existsSync(new URL('web/index.html', import.meta.url))
    ? new URL('web/', import.meta.url)
    : new URL('../web/', import.meta.url),
);
const types = {
  html: 'text/html; charset=utf-8',
  css: 'text/css',
  mjs: 'text/javascript',
  json: 'application/json; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  ico: 'image/x-icon',
};
const reads = {
  state: 'since wait',
  chat: 'agent since wait limit',
  'chat/space': 'agent',
  'chat/ways': 'agent',
  'chat/commands': 'agent harness project',
  'chat/files': 'agent project',
  'chat/undo': 'agent text at',
  search: 'q',
  'chat/limit': 'agent',
  'chat/turns': 'agent',
  'chat/turn': 'agent turn',
  'chat/commit': 'agent',
  plugins: '',
  feed: 'before limit saved',
  'feed/image': 'id size',
  artifacts: 'agent',
  'plugins/found': '',
  todos: 'agent',
  changes: 'agent',
  tasks: 'agent',
  artifact: 'id size',
  stats: 'range',
  health: '',
  limits: '',
  struggles: '',
  logins: '',
  projects: '',
  'projects/options': 'id',
  harnesses: 'place',
  jobs: 'id since wait',
  rooms: '',
  'chief/memory': '',
  welcome: 'device replay',
  files: 'project path',
  file: 'project path',
};
const writes = new Set([
  'voice',
  'send',
  'queue',
  'chat/undo',
  'chat/fork',
  'chat/limit',
  'chat/commit',
  'plugins',
  'struggles',
  'logins',
  'chief/memory',
  'projects/cleanup',
  'projects/move',
  'feed/save',
  'answer',
  'stop',
  'away',
  'projects/start',
  'session/config',
  'chat/mark',
  'rooms',
  'health/close',
  'welcome',
]);
// Only for a server on this same PC: its tools, moving accounts out of Orca, and a proposal in a chat.
const aloneReads = { telegram: '', skills: '', 'skills/preview': 'id', setup: '', 'logins/adopt': '', 'plugins/proposals': '', 'pc/network': '', 'pc/clean': '', away: '', android: '', update: '', 'tool-updates': '' };
const aloneWrites = new Set(['telegram', 'skills', 'setup', 'logins/adopt', 'pc/network', 'pc/clean', 'pc/terminal', 'pc/chat', 'pc/away/open', 'android', 'share', 'update', 'tool-updates']);
export function routeFor(method, url, alone = false) {
  const [raw, ...rest] = url.split('?');
  if (!raw.startsWith('/v1/') || rest.length > 1) return;
  const name = raw.slice(4);
  if (method === 'POST') {
    if (!rest.length && (writes.has(name) || (alone && aloneWrites.has(name)) || /^rooms\/[a-f0-9]{10}\/(say|card|control|idea)$/.test(name)))
      return raw;
    return;
  }
  if (method !== 'GET') return;
  const allowed = alone && Object.hasOwn(aloneReads, name)
    ? aloneReads[name]
    : Object.hasOwn(reads, name)
    ? reads[name]
    : /^rooms\/[a-f0-9]{10}$/.test(name)
      ? 'since wait'
      : null;
  if (allowed === null) return;
  const params = new URLSearchParams(rest[0]);
  for (const [k, v] of params) {
    if (!k || !allowed.split(' ').includes(k) || params.getAll(k).length !== 1 || /[\x00-\x1f]/.test(v)) return;
    if (
      k === 'path' &&
      v &&
      (v.includes('\\') || v.includes(':') || v.split('/').some((s) => !s || s === '.' || s === '..'))
    )
      return;
  }
  return raw + (params.size ? '?' + params : '');
}
const key = () => crypto.randomBytes(32).toString('base64url');
async function read(req, max) {
  let size = 0;
  const chunks = [];
  for await (const part of req) {
    if ((size += part.length) > max) throw Error();
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}
export function saveView(file, view) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(view), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}
const policy =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; require-trusted-types-for 'script'";
export async function serveApp({ config, client = config && createClient(config, { owner: true }), log = () => {}, dir, root = webRoot, alone = false }) {
  const session = key();
  let host, entry, expires;
  const server = http.createServer({ requestTimeout: 15000 }, async (req, res) => {
    const end = (status, data = '', type = 'text/plain') => {
      res.writeHead(status, { 'Content-Type': type });
      res.end(data);
    };
    const fail = () => end(403, 'Open Crew again from Start.');
    res.setHeaders(
      new Headers({
        'Content-Security-Policy': policy,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
      }),
    );
    const { url, method, headers: h } = req;
    const origin = 'http://' + host;
    if (
      h.host !== host ||
      (h.origin !== undefined && h.origin !== origin) ||
      (h['sec-fetch-site'] && !['same-origin', 'none'].includes(h['sec-fetch-site']))
    )
      return fail();
    if (method === 'GET' && entry === url && Date.now() < expires) {
      log('entry redeemed');
      entry = null;
      res.setHeader(
        'Set-Cookie',
        'crew_' + server.address().port + '=' + session + '; Path=/; HttpOnly; SameSite=Strict',
      );
      res.setHeader('Location', '/');
      return end(303);
    }
    if (!h.cookie?.split(/;\s*/).includes('crew_' + server.address().port + '=' + session)) return fail();
    if (
      method === 'POST' &&
      (h.origin !== origin || h['content-type'] !== (url === '/v1/voice' ? 'audio/mp4' : 'application/json'))
    )
      return fail();
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
      if (method === 'GET') {
        const file = url === '/' || url === '/?demo' ? 'index.html' : url.slice(1);
        if (url.startsWith('/') && (assets.includes(file) || file === 'Crew.ico')) {
          if (file === 'index.html') log('page requested');
          const source = file === 'Crew.ico' ? new URL(file, import.meta.url) : path.join(root, file);
          return end(200, await fs.promises.readFile(source), types[file.split('.').pop()]);
        }
      }
      if (method === 'GET' && url === '/ready') return end(client ? 204 : 202);
      if (url === '/preferences' && ['GET', 'POST'].includes(method)) {
        const file = path.join(dir, 'view.json');
        if (method === 'POST') {
          const obj = JSON.parse(await read(req, 65536));
          const view = {};
          for (const k of [
            'zoom',
            'activity',
            'closed',
            'chatPanel',
            'alfredPanel',
            'project',
            'place',
            'mode',
            'model',
            'harness',
            'effort',
            'hidden',
            'drafts',
            'name',
            'cardSizes',
            'cardOrder',
            'cardWidth',
            'tellDone',
            'tellNeeds',
            'welcomed',
            'folder',
            'showAlfred',
            'alfredCorner',
            'alfredQuietUntil',
          ])
            if (Object.hasOwn(obj, k)) view[k] = obj[k];
          saveView(file, view);
        }
        // `alone` is told, never saved: this app talks to a server on this same PC.
        const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
        return end(200, JSON.stringify({ ...saved, ...(alone ? { alone: true } : {}) }), 'application/json');
      }
      const route = routeFor(method, url, alone);
      if (!route) return fail();
      if (!client) return end(503, '{"error":"Starting Crew…"}', 'application/json');
      const body =
        method === 'POST'
          ? await read(req, route === '/v1/send' ? 22 * 1024 ** 2 : route === '/v1/voice' ? 6 * 1024 ** 2 : 65536)
          : undefined;
      const token = config?.token;
      const reply = await client.request(
        method,
        route,
        body,
        // A first push, and the download of a built app, take minutes.
        method === 'GET' ? 40000 : ['/v1/share', '/v1/update'].includes(route) ? 720000 : 180000,
        controller.signal,
      );
      if (res.destroyed) return;
      const mime = reply.type?.split(';')[0];
      if (mime === 'application/json') {
        // Never relay pending device codes, sign-in URLs, response headers or credentials.
        let data = reply.data;
        if (route === '/v1/logins' && reply.status === 200) {
          const { accounts, hidden, pending, defaults } = JSON.parse(data);
          const waiting = (pending || []).filter((p) => p.id).map(({ id, tool, state, why, url, code }) => ({ id, tool, state, why, ...(alone && url?.startsWith('https://') ? { url } : {}), ...(alone && code ? { code } : {}) }));
          data = Buffer.from(JSON.stringify({ accounts, ...(defaults ? { defaults } : {}), ...(hidden?.length ? { hidden } : {}), ...(waiting.length ? { pending: waiting } : {}) }));
        }
        if (token && data.includes(token)) return fail();
        return end(reply.status, data, mime);
      }
      if (
        /^\/v1\/(file|artifact|feed\/image)\?/.test(route) &&
        reply.status === 200 &&
        /^(image\/(png|jpeg|webp|gif)|text\/plain|application\/pdf)$/.test(mime)
      ) {
        if (token && reply.data.includes(token)) return fail();
        return end(200, reply.data, mime);
      }
      return fail();
    } catch {
      if (!res.destroyed)
        end(
          502,
          '{"error":"Could not reach Crew. Check the connection and try again."}',
          'application/json',
        );
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  host = '127.0.0.1:' + server.address().port;
  return {
    connect(pairing) {
      client?.close();
      config = pairing;
      client = pairing && createClient(pairing, { owner: true });
    },
    address() {
      entry = '/open/' + key();
      expires = Date.now() + 60000;
      return 'http://' + host + entry;
    },
    close() {
      server.closeAllConnections();
      server.close();
      client?.close();
    },
  };
}

export function openWindow(url, dir, env = process.env, track = () => {}) {
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
  const options = { windowsHide: true, detached: true, stdio: 'ignore' };
  const choices = ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']
    .flatMap((exe) => roots.map((r) => path.join(r, exe)))
    .filter((f) => fs.existsSync(f));
  function next() {
    const exe = choices.shift();
    const child = exe
      ? spawn(
          exe,
          [
            '--app=' + url,
            '--user-data-dir=' + path.join(dir, 'CrewBrowser'),
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-background-mode',
          ],
          options,
        )
      : spawn(
          path.join(env.SystemRoot, 'System32', 'rundll32.exe'),
          ['url.dll,FileProtocolHandler', url],
          options,
        );
    child.once('error', () => {
      if (exe) next();
    });
    // Only a browser launched with Crew's dedicated profile belongs to us.
    if (exe) track(child);
    child.unref();
  }
  next();
}
