import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { serveApp } from '../app.mjs';
import { startupLog } from '../log.mjs';

test('the one-use redirect and shell work before the local gateway exists', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'crew.log');
  fs.writeFileSync(file, 'x'.repeat(199999));
  let handle;
  t.mock.method(http, 'createServer', (_, listener) => {
    handle = listener;
    return Object.assign(new EventEmitter(), {
      listen() { queueMicrotask(() => this.emit('listening')); },
      address: () => ({ port: 12345 }), close() {}, closeAllConnections() {},
    });
  });
  const app = await serveApp({ dir, alone: true, log: startupLog(dir) });
  t.after(() => app.close());
  const link = new URL(app.address());
  async function get(url, cookie) {
    const headers = new Headers();
    const res = Object.assign(new EventEmitter(), {
      setHeaders(h) { h.forEach((value, key) => headers.set(key, value)); },
      setHeader(k, v) { headers.set(k, v); },
      writeHead(status) { this.status = status; },
      end(body) { this.body = String(body); },
    });
    await handle({ method: 'GET', url, headers: { host: link.host, cookie } }, res);
    return { ...res, headers };
  }
  const first = await get(link.pathname);
  assert.equal(first.status, 303);
  assert.equal(first.headers.get('location'), '/');
  const cookie = first.headers.get('set-cookie').split(';')[0];
  assert.equal((await get(link.pathname)).status, 403);
  const page = await get('/', cookie);
  assert.match(page.body, /Starting Crew…/);
  assert.ok(!page.body.includes(link.pathname));
  assert.equal((await get('/ready', cookie)).status, 202);
  assert.equal((await get('/v1/state', cookie)).status, 503);
  app.connect({ urls: ['https://127.0.0.1:1'], token: 'private', fp: 'fake' });
  assert.equal((await get('/ready', cookie)).status, 204);
  const log = fs.readFileSync(file, 'utf8');
  assert.ok(log.includes('page requested') && Buffer.byteLength(log) <= 200000);
  for (const secret of [cookie, link.pathname, dir, 'private']) assert.ok(!log.includes(secret));
});

test('failed readiness checks show a working retry', async t => {
  let retry, reloaded = false;
  const status = { isConnected: true, append(button) { retry = button; }, querySelector: () => ({}) };
  const globals = {
    location: { search: '', reload() { reloaded = true; } },
    document: { querySelector: () => status, createElement: () => ({}) },
    fetch: async () => ({ ok: false }),
  };
  for (const [name, value] of Object.entries(globals)) {
    const old = globalThis[name];
    globalThis[name] = value;
    t.after(() => { globalThis[name] = old; });
  }
  await import('../../web/start.mjs');
  assert.equal(retry.textContent, 'Try again');
  retry.onclick();
  assert.ok(reloaded);
});

test('a busy pipe is retried and a stalled connection stays bounded', async t => {
  const { default: net } = await import('node:net');
  const { stopRunning } = await import('../instance.mjs');
  const sent = [];
  let attempts = 0;
  t.mock.method(net, 'connect', () => {
    const socket = Object.assign(new EventEmitter(), {
      end(command) { sent.push(command); }, destroy() { this.emit('close'); },
    });
    const attempt = ++attempts;
    queueMicrotask(() => {
      if (attempt === 1 || attempt > 4) return;
      if (attempt === 4) socket.emit('error', Object.assign(Error(), { code: 'ENOENT' }));
      else socket.emit('connect');
    });
    return socket;
  });
  assert.ok(await stopRunning('fake', 2000));
  assert.deepEqual(sent, ['stop']);
  const start = Date.now();
  assert.equal(await stopRunning('fake', 100), false);
  assert.ok(Date.now() - start < 300);
});
