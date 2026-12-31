// Outbound HTTPS to the gateway, trusting exactly one certificate by its SHA-256. The token is written
// only after the certificate has matched.
import crypto from 'node:crypto';
import https from 'node:https';
import tls from 'node:tls';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class Pinned extends https.Agent {
  constructor(fp) {
    super({ keepAlive: true, maxSockets: 4, maxCachedSessions: 0 }); // no resumption: always a certificate to check
    this.fp = fp;
  }
  createConnection(options, done) {
    const socket = tls.connect({ host: options.host, port: options.port, rejectUnauthorized: false, minVersion: 'TLSv1.2' });
    const fail = (e) => done(e);
    socket.once('error', fail);
    socket.setTimeout(10_000, () => socket.destroy(new Error('timeout')));
    socket.once('secureConnect', () => {
      socket.removeListener('error', fail);
      socket.setTimeout(0);
      const raw = socket.getPeerCertificate().raw;
      const got = raw ? crypto.createHash('sha256').update(raw).digest('hex') : '';
      if (got !== this.fp) {
        socket.destroy();
        return done(Object.assign(new Error('the gateway certificate is not the paired one'), { code: 'BAD_CERT' }));
      }
      done(null, socket);
    });
  }
}

// Said with the app's requests, so the Mac can show that this PC is connected.
export const BUILD = '202701010000';

export function createClient({ urls, token, fp }, { owner = false } = {}) {
  const bases = urls.map((u) => new URL(u)).filter((u) => u.protocol === 'https:');
  const agent = new Pinned(String(fp).toLowerCase());
  let at = 0; // the address that worked last

  function once(base, method, route, body, timeout, signal) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      const req = https.request({
        agent, signal, method, path: route, host: base.hostname.replace(/^\[|\]$/g, ''), port: base.port || 443,
        headers: { [owner ? 'X-Crew-Token' : 'X-Crew-Machine-Token']: token, ...(owner ? { 'X-Crew-Device': 'windows/' + BUILD } : {}), ...(data ? { 'Content-Type': owner && route === '/v1/voice' ? 'audio/mp4' : 'application/json', 'Content-Length': data.length } : {}) },
      }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (d) => ((size += d.length) > (owner ? 21 : 1) * 1024 ** 2 ? res.destroy(new Error('Response too large')) : chunks.push(d)));
        res.on('error', reject);
        res.on('end', () => {
          if (owner) return resolve({ status: res.statusCode, type: res.headers['content-type'], data: Buffer.concat(chunks) });
          let json = {};
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          } catch {
            return reject(new HttpError(res.statusCode, 'unreadable answer'));
          }
          if (res.statusCode !== 200) return reject(new HttpError(res.statusCode, String(json.error || 'refused').slice(0, 200)));
          resolve(json);
        });
      });
      const timer = setTimeout(() => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), timeout);
      req.on('close', () => clearTimeout(timer));
      req.on('error', reject);
      req.end(data ?? undefined);
    });
  }

  return {
    /** Tries the addresses in order, starting with the last good one. An HTTP answer is final. */
    async request(method, route, body, timeout = 15_000, signal) {
      let error;
      for (let i = 0; i < bases.length; i++) {
        const k = (at + i) % bases.length;
        try {
          const out = await once(bases[k], method, route, body, timeout, signal);
          at = k;
          return out;
        } catch (e) {
          error = e;
          if (signal?.aborted || e instanceof HttpError) throw e;
          // A POST is only sent again when it certainly never left.
          if (method !== 'GET' && e.code !== 'ECONNREFUSED' && e.code !== 'BAD_CERT') {
            at = (k + 1) % bases.length;
            throw e;
          }
        }
      }
      throw error || new Error('no gateway address');
    },
    // Called only after a command arrived, using the same pinned address.
    screen(name, nonce) {
      const base = bases[at];
      return new Promise((resolve, reject) => {
        const req = https.request({
          agent, host: base.hostname.replace(/^\[|\]$/g, ''), port: base.port || 443, path: '/v1/machine/screen',
          headers: { Connection: 'Upgrade', Upgrade: 'crew-screen', 'X-Crew-Machine-Token': token,
            'X-Crew-Machine': name, 'X-Crew-Nonce': nonce },
        });
        const timer = setTimeout(() => req.destroy(new Error('timeout')), 8000);
        req.on('close', () => clearTimeout(timer));
        req.on('error', reject);
        req.on('response', (res) => { res.resume(); reject(new Error('Refused.')); });
        req.on('upgrade', (res, socket, head) => {
          clearTimeout(timer);
          if (res.statusCode !== 101 || res.headers.upgrade !== 'crew-screen') {
            socket.destroy();
            return reject(new Error('Refused.'));
          }
          if (head.length) socket.unshift(head);
          resolve(socket);
        });
        req.end();
      });
    },
    close: () => agent.destroy(),
  };
}
