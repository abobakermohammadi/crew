// A Bot API on localhost that keeps pieces on disk and can be told to misbehave.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export const TOKEN = '123456:FAKE-token_for-tests-only';
export const CHAT = '-1001234567890';

export async function fakeTelegram(dir) {
  const t = { files: new Map(), calls: [], faults: [], next: 1, uploads: 0 };
  fs.mkdirSync(dir, { recursive: true });
  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const m = /^\/(file\/)?bot([^/]+)\/(.+)$/.exec(req.url);
    if (!m || m[2] !== TOKEN) return reply(401, { ok: false, error_code: 401, description: `Unauthorized ${req.url}` });
    const method = m[1] ? 'download' : m[3];
    t.calls.push(method);
    const fault = t.faults.find((f) => f.method === method && (f.skip ? (f.skip--, false) : f.times-- > 0));
    if (fault?.kind === 'drop') return req.socket.destroy();
    if (fault?.kind === 'reply') {
      req.resume();
      return reply(fault.status, { ok: false, error_code: fault.status, description: fault.description || `no ${req.url}`, parameters: fault.parameters });
    }
    if (method === 'download') {
      const file = t.files.get(m[3]);
      if (!file || !fs.existsSync(file)) return reply(404, { ok: false, error_code: 404, description: 'Not Found' });
      res.writeHead(200, { 'Content-Length': fs.statSync(file).size });
      if (fault?.kind === 'cut') {
        res.write(fs.readFileSync(file).subarray(0, 40));
        return setTimeout(() => res.destroy(), 10);
      }
      return fs.createReadStream(file).pipe(res);
    }
    if (method === 'sendDocument') {
      // Streams the document part to disk without holding it.
      const id = `f${t.next++}`;
      const file = path.join(dir, id);
      const fd = fs.openSync(file, 'w');
      const boundary = req.headers['content-type'].split('boundary=')[1];
      const tail = boundary.length + 8;
      const marker = Buffer.from('application/octet-stream\r\n\r\n');
      let head = Buffer.alloc(0);
      let inBody = false;
      let held = Buffer.alloc(0);
      for await (let chunk of req) {
        if (!inBody) {
          head = Buffer.concat([head, chunk]);
          const at = head.indexOf(marker);
          if (at < 0) continue;
          inBody = true;
          chunk = head.subarray(at + marker.length);
        }
        const both = held.length ? Buffer.concat([held, chunk]) : chunk;
        const n = Math.max(0, both.length - tail);
        fs.writeSync(fd, both, 0, n);
        held = Buffer.from(both.subarray(n));
      }
      fs.closeSync(fd);
      if (!req.complete) return;
      t.uploads++;
      t.files.set(id, file);
      if (fault?.kind === 'lost-answer') return req.socket.destroy();
      return reply(200, { ok: true, result: { message_id: t.next++, document: { file_id: id } } });
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (method === 'getFile') return reply(200, { ok: true, result: { file_path: body.file_id } });
    if (method === 'deleteMessage') return reply(200, { ok: true, result: true });
    reply(404, { ok: false, error_code: 404 });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.url = `http://127.0.0.1:${server.address().port}`;
  t.close = () => (server.closeAllConnections(), new Promise((r) => server.close(r)));
  return t;
}
