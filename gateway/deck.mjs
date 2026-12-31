// Phone Deck client. TLS is verified against Phone Deck's own cert.pem, as hub/hook.mjs does.
// Token and cert are read per request because Phone Deck remakes its cert when the Mac's IP changes.
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';

const MAX = 8 << 20;

export function createDeck({ deckUrl, deckDir }, { sendTimeout = 12_000 } = {}) {
  const base = new URL(deckUrl);
  // The list is asked for every few seconds: reuse that connection instead of a TLS handshake each time.
  const keptAlive = new https.Agent({ keepAlive: true, maxSockets: 1 });

  function options(method, route, headers = {}) {
    let token, ca;
    try {
      token = fs.readFileSync(path.join(deckDir, 'token'), 'utf8').trim();
      ca = fs.readFileSync(path.join(deckDir, 'cert.pem'));
    } catch {
      throw new Failure(502, 'Phone Deck is not set up on this Mac.');
    }
    return {
      host: base.hostname, port: base.port || 443, path: route, method, ca, servername: 'localhost',
      headers: { ...headers, 'X-Deck-Token': token }, agent: false,
    };
  }

  function request(method, route, body, timeout = 10_000) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const headers = data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {};
      let connected = false;
      let req;
      // Only a request that reached Phone Deck can have had an effect.
      const lost = () => new Failure(502, 'Phone Deck is not answering.', { ambiguous: connected && method === 'POST' });
      try {
        const sent = options(method, route, headers);
        if (route === '/api/agents') sent.agent = keptAlive;
        req = https.request(sent, (res) => {
          const chunks = [];
          let size = 0;
          res.on('data', (d) => ((size += d.length) > MAX ? req.destroy() : chunks.push(d)));
          res.on('error', () => reject(lost()));
          res.on('end', () => {
            let json;
            try {
              json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch {
              return reject(lost());
            }
            if (res.statusCode !== 200) {
              // A crash (5xx) may come after the work was started; a 4xx never does.
              return reject(new Failure(502, 'Phone Deck refused the request.', { ambiguous: method === 'POST' && res.statusCode >= 500 }));
            }
            // Phone Deck reports its own failures as 200 {error}.
            if (json && typeof json.error === 'string') return reject(new Failure(409, json.error));
            resolve(json);
          });
        });
      } catch (e) {
        return reject(e);
      }
      const timer = setTimeout(() => req.destroy(new Error('timeout')), timeout);
      req.on('socket', (s) => (s.connecting ? s.once('secureConnect', () => (connected = true)) : (connected = true)));
      req.on('close', () => clearTimeout(timer));
      req.on('error', () => reject(lost()));
      req.end(data ?? undefined);
    });
  }

  /** Follows /api/events forever. onEvent gets each message, onDown is called when the stream drops. */
  function events(onEvent, onDown, retryMs = 3000) {
    let req, timer, stopped = false, delay = retryMs;
    const again = () => {
      if (stopped || timer) return;
      onDown();
      timer = setTimeout(() => {
        timer = null;
        open();
      }, delay);
      delay = Math.min(delay * 2, 30_000);
    };
    const open = () => {
      if (stopped) return;
      try {
        req = https.request(options('GET', '/api/events'), (res) => {
          if (res.statusCode !== 200) return res.resume(), again();
          let buf = '';
          res.setEncoding('utf8');
          res.on('data', (d) => {
            buf += d;
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, i);
              buf = buf.slice(i + 1);
              if (!line.startsWith('data: ')) continue;
              delay = retryMs;
              try {
                onEvent(JSON.parse(line.slice(6)));
              } catch {}
            }
            if (buf.length > MAX) req.destroy();
          });
          res.on('close', again);
          res.on('error', again);
        });
      } catch {
        return again();
      }
      // Phone Deck pings every 20 s, so a silent minute means the stream is dead.
      req.setTimeout(60_000, () => req.destroy());
      req.on('error', again);
      req.on('close', again);
      req.end();
    };
    open();
    return () => {
      stopped = true;
      clearTimeout(timer);
      req?.destroy();
    };
  }

  return {
    events,
    agents: () => request('GET', '/api/agents'),
    chat: ({ machine, file, limit }) => request('GET', `/api/agent/chat?${new URLSearchParams({ machine, file, limit })}`, undefined, 15_000),
    send: (b) => request('POST', '/api/agent/send', b, sendTimeout),
    stop: (b) => request('POST', '/api/agent/stop', b),
    answer: (b) => request('POST', '/api/agent/answer', b),
    away: (b) => request('POST', '/api/agent/away', b),
  };
}
