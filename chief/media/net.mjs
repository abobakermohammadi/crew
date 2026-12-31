// Only public web addresses, checked on every hop, and connected to the very address that was checked.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const blocked = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]])
  blocked.addSubnet(ip, bits, 'ipv4');
// IPv6: only global unicast is allowed (below), minus the ranges that smuggle an IPv4 address inside.
const global6 = new net.BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
for (const [ip, bits] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16]]) blocked.addSubnet(ip, bits, 'ipv6');

export function isPublic(address) {
  const family = net.isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) return global6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
  return false;
}

export function publicLookup(resolve = dns.lookup) {
  return (host, options, done) => {
    resolve(host, { all: true }, (error, list) => {
      if (error) return done(error);
      if (!list.length || list.some((a) => !isPublic(a.address))) return done(Object.assign(new Error('That address is not public.'), { code: 'EPRIVATE' }));
      if (options?.all) return done(null, list);
      done(null, list[0].address, list[0].family);
    });
  };
}

export function checkUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('That is not a link.');
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('Only plain http and https links.');
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (/^localhost$|\.(localhost|local|internal|lan|home\.arpa)$/i.test(host) || (net.isIP(host) && !isPublic(host)) || (!net.isIP(host) && !host.includes('.')))
    throw new Error('That address is not public.');
  return url;
}

/** A page's text, following at most 4 redirects, each checked. */
export async function fetchPublic(value, { max = 2 * 1024 * 1024, lookup = publicLookup(), request } = {}) {
  let url = checkUrl(value);
  for (let hop = 0; hop < 5; hop++) {
    const res = await new Promise((resolve, reject) => {
      const send = request || (url.protocol === 'https:' ? https : http).request;
      const req = send(url, { lookup, timeout: 15_000, headers: { 'user-agent': 'Mozilla/5.0 Crew', accept: 'text/html,text/plain' } }, resolve);
      req.on('timeout', () => req.destroy(new Error('The page took too long.')));
      req.on('error', reject);
      req.end();
    });
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      url = checkUrl(new URL(res.headers.location, url));
      continue;
    }
    if (res.statusCode !== 200) throw new Error(`The page answered ${res.statusCode}.`);
    const chunks = [];
    let size = 0;
    for await (const c of res) {
      chunks.push(c);
      if ((size += c.length) >= max) break;
    }
    return Buffer.concat(chunks).subarray(0, max).toString('utf8');
  }
  throw new Error('Too many redirects.');
}

/** A tiny proxy on this Mac for yt-dlp, so its redirects cannot reach private addresses either. */
export async function guardProxy({ lookup = publicLookup() } = {}) {
  const sockets = new Set();
  const track = (s) => (sockets.add(s), s.on('close', () => sockets.delete(s)), s);
  const server = http.createServer((req, res) => {
    let url;
    try {
      url = checkUrl(req.url);
    } catch {
      return res.writeHead(403).end();
    }
    const out = http.request(url, { method: req.method, headers: req.headers, lookup }, (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
    });
    out.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(403).end()));
    req.pipe(out);
  });
  server.on('connection', track);
  server.on('connect', (req, client, head) => {
    client.on('error', () => {});
    let url;
    try {
      url = checkUrl(`https://${req.url}`);
    } catch {
      return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    }
    const up = track(net.connect({ host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port) || 443, lookup }, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      up.write(head);
      up.pipe(client);
      client.pipe(up);
    }));
    up.on('error', () => client.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
    client.on('close', () => up.destroy());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      for (const s of sockets) s.destroy();
      return new Promise((r) => server.close(r));
    },
  };
}
