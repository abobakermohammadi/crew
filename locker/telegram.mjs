// The four Bot API calls the locker needs. The token stays inside this closure: it is in every URL,
// so no URL, request object or underlying error ever leaves here.
import http from 'node:http';
import https from 'node:https';
import { once } from 'node:events';
import { LockerError } from './errors.mjs';

const IDLE = 120_000;
const TRIES = 6;
const BOUNDARY = 'crewlocker7MA4YWxkTrZu0gW';

export function createTelegram({ token, apiBase = 'https://api.telegram.org', sleep, gapMs = 3100, retryMs = 1000 }) {
  if (typeof token !== 'string' || !/^\d+:[A-Za-z0-9_-]{10,}$/.test(token)) throw new LockerError('BAD_TOKEN', 'That is not a bot token.');
  const base = new URL(apiBase);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && local)) throw new LockerError('BAD_API', 'The Telegram address must use https.');
  const lib = base.protocol === 'https:' ? https : http;
  sleep ??= (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => String(s ?? '').split(token).join('[token]').replace(/\d+:[A-Za-z0-9_-]{10,}/g, '[token]').slice(0, 200);
  let lastSend = 0;

  const failed = (e) => new LockerError('NETWORK', `Telegram could not be reached (${String(e?.code || 'connection lost').replace(/[^A-Z_a-z ]/g, '')}).`);

  function open(method, route, headers = {}) {
    let req;
    try {
      req = lib.request({ protocol: base.protocol, hostname: base.hostname.replace(/^\[|\]$/g, ''), port: base.port || undefined, method, path: route, headers });
    } catch (e) {
      throw failed(e);
    }
    req.setTimeout(IDLE, () => req.destroy(Object.assign(new Error(), { code: 'ETIMEDOUT' })));
    const response = new Promise((resolve, reject) => {
      req.on('response', resolve);
      req.on('error', (e) => reject(failed(e)));
    });
    response.catch(() => {});
    return { req, response };
  }

  async function json(res) {
    const chunks = [];
    let size = 0;
    try {
      for await (const c of res) if ((size += c.length) < 1 << 20) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body && typeof body === 'object') return body;
    } catch {}
    return { ok: false, error_code: res.statusCode, description: 'unreadable answer' };
  }

  /** Waits out 429 for as long as Telegram says; retries lost connections and server errors with backoff. */
  async function retrying(what, attempt) {
    let failures = 0;
    let limited = 0;
    for (;;) {
      let body;
      let error;
      try {
        body = await attempt();
      } catch (e) {
        if (e instanceof LockerError && e.code !== 'NETWORK') throw e;
        error = e instanceof LockerError ? e : failed(e);
      }
      if (body) {
        if (body.ok) return body.result;
        const wait = Number(body.parameters?.retry_after);
        if (body.error_code === 429 && wait >= 0 && wait <= 3600 && ++limited <= 20) {
          await sleep((wait + 0.5) * 1000);
          continue;
        }
        error = new LockerError('TELEGRAM', `Telegram refused to ${what}: ${clean(body.description)} (${Number(body.error_code) || '?'})`);
        if (!(body.error_code >= 500)) throw error;
      }
      if (++failures >= TRIES) throw error;
      await sleep(retryMs * 2 ** (failures - 1));
    }
  }

  const post = (method, params) => () => {
    const data = Buffer.from(JSON.stringify(params));
    const { req, response } = open('POST', `/bot${token}/${method}`, { 'Content-Type': 'application/json', 'Content-Length': data.length });
    req.end(data);
    return response.then(json);
  };

  return {
    /** `makeBody` is called again on every try: {length, chunks: async iterable}. Nothing is buffered. */
    sendDocument(chat, makeBody) {
      return retrying('take a piece', async () => {
        const wait = lastSend + gapMs - Date.now();
        if (wait > 0) await sleep(wait);
        lastSend = Date.now();
        const body = makeBody();
        const head = Buffer.from(
          `--${BOUNDARY}\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n${String(chat).replace(/[\r\n]/g, '')}\r\n` +
          `--${BOUNDARY}\r\nContent-Disposition: form-data; name="disable_notification"\r\n\r\ntrue\r\n` +
          `--${BOUNDARY}\r\nContent-Disposition: form-data; name="disable_content_type_detection"\r\n\r\ntrue\r\n` +
          `--${BOUNDARY}\r\nContent-Disposition: form-data; name="document"; filename="piece.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`);
        const tail = Buffer.from(`\r\n--${BOUNDARY}--\r\n`);
        const { req, response } = open('POST', `/bot${token}/sendDocument`, {
          'Content-Type': `multipart/form-data; boundary=${BOUNDARY}`, 'Content-Length': head.length + body.length + tail.length,
        });
        let answered = false;
        const early = response.then(() => (answered = true), () => (answered = true));
        try {
          req.write(head);
          for await (const chunk of body.chunks) {
            if (answered || req.destroyed) break;
            if (!req.write(chunk)) await Promise.race([once(req, 'drain').catch(() => {}), early]);
          }
          if (!answered && !req.destroyed) req.end(tail);
          return await json(await response);
        } catch (e) {
          req.destroy();
          throw e;
        }
      });
    },
    /** Streams a stored file into `sink(chunk)`. `begin` is called before each try. */
    download(fileId, begin) {
      return retrying('give a piece back', async () => {
        const info = await post('getFile', { file_id: fileId })();
        if (!info.ok) return info;
        const filePath = String(info.result?.file_path || '');
        if (!/^[\w./-]+$/.test(filePath) || filePath.includes('..')) return { ok: false, description: 'odd file path' };
        const { req, response } = open('GET', `/file/bot${token}/${filePath}`);
        req.end();
        const res = await response;
        if (res.statusCode !== 200) return json(res);
        const sink = begin();
        try {
          for await (const chunk of res) sink.write(chunk);
        } catch (e) {
          req.destroy();
          if (e instanceof LockerError) throw e;
          throw failed(e);
        }
        if (!res.complete) throw failed();
        return { ok: true, result: sink.end() };
      });
    },
    deleteMessage: (chat, id) => retrying('delete a piece', post('deleteMessage', { chat_id: chat, message_id: id })),
  };
}
