import https from 'node:https';
import { resolve4 } from 'node:dns/promises';
import { isIP } from 'node:net';
import { StringDecoder } from 'node:string_decoder';

export class ServiceError extends Error {}

export function check(ok) {
  if (!ok) throw new Error('Plugin request refused.');
}

export function address(value, proposal = false) {
  check(typeof value === 'string' && value.length <= 1024 && !/[\s\\#]/.test(value));
  const u = new URL(value);
  check(u.protocol === 'https:' && !u.username && !u.password && !isIP(u.hostname) &&
    /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(u.hostname) && !u.port &&
    (!proposal || (!u.search && !/%|@/.test(value))));
  return u;
}

export function publicIP(ip) {
  const [a,b,c] = ip.split('.').map(Number);
  return isIP(ip) === 4 && a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && [0,88,168].includes(b)) &&
    !(a === 198 && [18,19,51].includes(b)) && !(a === 203 && b === 0 && c === 113);
}

// Resolve once per connection, including discovery endpoints. Keep the DNS name for TLS.
// No redirect following, proxy environment, cookies or shared connection pool.
export async function request(url, { method = 'GET', headers = {}, body, signal } = {}) {
  const u = address(url);
  const ips = await resolve4(u.hostname);
  check(ips.length && ips.every(publicIP));
  return new Promise((resolve, reject) => {
    const req = https.request(u, {
      method, headers, signal, agent: false, family: 4,
      lookup: (_, opts, done) => done(null, ips[0], 4),
    }, res => resolve({ status: res.statusCode, headers: res.headers, body: res }));
    req.on('error', reject);
    req.end(body);
  });
}

async function* chunks(body) {
  const decoder = new StringDecoder();
  let bytes = 0;
  for await (const chunk of body) {
    check((bytes += Buffer.byteLength(chunk)) <= 2 ** 21);
    yield decoder.write(Buffer.from(chunk));
  }
  yield decoder.end();
}

export async function json(res) {
  let data = '';
  for await (const chunk of chunks(res.body)) data += chunk;
  return JSON.parse(data);
}

export async function* events(res) {
  let buffer = '', type = 'message', lines = [];
  for await (const chunk of chunks(res.body)) {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end).replace(/\r$/, '');
      buffer = buffer.slice(end + 1);
      if (!line) {
        if (lines.length) yield { type, data: lines.join('\n') };
        type = 'message';
        lines = [];
      } else if (line.startsWith('event:')) type = line.slice(6).trim();
      else if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''));
    }
  }
}
