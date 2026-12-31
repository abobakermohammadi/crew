// Screen sharing: tickets, the one live session, and the relay between the phone (WebSocket)
// and "Crew Screen.app" (unix socket). The phone and the helper talk end to end: frames and
// keystrokes pass through here sealed, and nothing here can read or forge them. What is checked
// here (tickets, allow file, idle) only ever narrows what the helper itself allows.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { computerName, here } from './config.mjs';
import { Failure } from './errors.mjs';
import { readAllow } from './screen-allow.mjs';
import { pack, unpacker } from './screen-wire.mjs';
export { pack, unpacker } from './screen-wire.mjs';
import { windowsRelay } from './windows-screen.mjs';
import { accept } from './ws.mjs';

export const LIMITS = {
  ticketMs: 30_000,
  idleMs: 5 * 60_000,
  helperMs: 10_000, // the helper must connect within this
  tickMs: 1_000,
  pingMs: 5_000,
  deadMs: 20_000, // nothing from the phone for this long: the link is gone
  staleMs: 8_000, // a new session may replace one that has been silent this long
  inflight: 768 * 1024, // video sent but not yet acknowledged by the phone
  buffered: 512 * 1024,
  helperFrame: 4 * 1024 * 1024,
  fromPhone: 128 * 1024,
  perSecond: 600,
};

const JSON_FRAME = 1;
const VIDEO_FRAME = 2; // sealed, on its way to the phone
const SEALED_FRAME = 3; // sealed, on its way to the helper

// First byte of a sealed message.
const INPUT = 3;
const HEARTBEAT = 4;
const TO_PHONE = 5; // [5, flags, 0, 0, seq u32, counter u64, sealed]
const KEYFRAME = 1;
const NOT_A_FRAME = 2 | 4; // decoder setup, or a message

// The handshake, rebuilt field by field. The helper and the phone check it; we only carry it.
const B64 = /^[A-Za-z0-9+/]{1,200}={0,2}$/;
export function handshake(m, fields) {
  const out = { t: m.t };
  for (const k of fields) {
    if (k === 'mode') {
      if (m.mode !== 'view' && m.mode !== 'control') return null;
    } else if (typeof m[k] !== 'string' || !B64.test(m[k])) return null;
    out[k] = m[k];
  }
  return out;
}
const FROM_PHONE = { e1: ['mode', 'nonce', 'eph'], e3: ['sig'] };

// What the helper may say to the phone unsealed: its half of the handshake, and why it refused.
const FROM_HELPER = new Set(['e2', 'error']);

function isThisMac(address) {
  const a = String(address || '').replace(/^::ffff:/, '').split('%')[0];
  if (a === '::1' || a.startsWith('127.')) return true;
  return Object.values(os.networkInterfaces()).some((list) => (list || []).some((n) => n.address.split('%')[0] === a));
}

const appPath = (env) => env.CREW_SCREEN_APP || path.join(here, '..', 'screen', 'build', 'Crew Screen.app');

// `open` makes the app its own process to macOS, so permissions belong to it and not to node.
function openApp(app, nonce, done) {
  execFile('/usr/bin/open', ['-n', '-g', app, '--args', '--nonce', nonce], { timeout: 8000 }, (e) => done(e));
}

export function attachScreen(server, { config, authorize, machineCheck, remotes, launch, allowLocal = false, limits = {}, log = console.log }) {
  const L = { ...LIMITS, ...limits };
  const windows = remotes && windowsRelay({ authorize, machineCheck, remotes, limits: L, handshake, dir: config.dir });
  const socketPath = path.join(config.dir, 'screen.sock');
  const tickets = new Map(); // ticket -> {expires, mode, maxSide, ip}
  let session = null;

  const installed = () => !!launch || (process.platform === 'darwin' && fs.existsSync(appPath(config.env || {})));

  function reply(res, status, data) {
    if (res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }

  function check(req) {
    if (req.headers.origin !== undefined) throw new Failure(403, 'Screen is only for the Crew app.');
    authorize(req);
    // An agent on this Mac can read the token. It must not be able to see or drive the screen with it.
    if (!allowLocal && isThisMac(req.socket.remoteAddress)) throw new Failure(403, 'Screen only works from another device.');
  }

  const busy = () => session && !session.ending && Date.now() - session.ws.lastReceived < L.staleMs;

  function body(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (d) => {
        size += d.length;
        if (size > 4096) return req.destroy();
        chunks.push(d);
      });
      req.on('end', () => {
        try {
          const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          if (!v || typeof v !== 'object') throw new Error();
          resolve(v);
        } catch {
          reject(new Failure(400, 'The request is not valid JSON.'));
        }
      });
      req.on('error', () => reject(new Failure(400, 'The request broke off.')));
    });
  }

  // Adding an iPhone. The person starts it in Crew Screen on the Mac, which writes the offer;
  // here it is only passed back and forth. The codes on both screens are what protect it.
  const offerFile = path.join(config.dir, 'screen-enrol.json');
  const phoneFile = path.join(config.dir, 'screen-enrol-phone.json');

  function offer() {
    try {
      const v = JSON.parse(fs.readFileSync(offerFile, 'utf8'));
      if (!(v.expires > Date.now()) || typeof v.commit !== 'string') return null;
      return { commit: v.commit, pub: v.pub, nonce: v.nonce };
    } catch {
      return null;
    }
  }

  async function enrol(req) {
    const open = offer();
    if (!open) throw new Failure(404, 'On your Mac, open Crew Screen and press "Add my iPhone".');
    if (req.method === 'GET') return open;
    const asked = handshake({ t: 'enrol', ...(await body(req)) }, ['pub', 'nonce']);
    if (!asked) throw new Failure(400, 'That is not an iPhone key.');
    try {
      fs.writeFileSync(phoneFile, JSON.stringify({ pub: asked.pub, nonce: asked.nonce }), { mode: 0o600, flag: 'wx' });
    } catch {
      throw new Failure(409, 'Another phone already asked. Cancel on the Mac and start again.');
    }
    return { ok: true };
  }

  async function http(req, res, pathname) {
    try {
      if (windows && pathname.startsWith('/v1/screen/windows/')) {
        return reply(res, 200, await windows.http(req, pathname, body));
      }
      check(req);
      const allow = readAllow(config.dir);
      if (req.method === 'GET' && pathname === '/v1/screen/status') {
        return reply(res, 200, { machine: computerName(), installed: installed(), view: allow.view, control: allow.control, busy: !!busy() });
      }
      if (pathname === '/v1/screen/enrol' && (req.method === 'GET' || req.method === 'POST')) return reply(res, 200, await enrol(req));
      if (req.method !== 'POST' || pathname !== '/v1/screen/ticket') throw new Failure(404, 'There is nothing here.');
      const asked = await body(req);
      const now = readAllow(config.dir);
      if (!now.view) throw new Failure(403, 'The screen is off on your Mac. There, open Crew, Settings, Devices, Set up, and press "Allow viewing and control".');
      if (!installed()) throw new Failure(503, 'Crew Screen is not built on this Mac yet.');
      if (busy()) throw new Failure(409, 'The screen is already open on another device.');
      for (const [k, t] of tickets) if (t.expires < Date.now()) tickets.delete(k);
      if (tickets.size >= 8) tickets.delete(tickets.keys().next().value);
      const ticket = crypto.randomBytes(32).toString('base64url');
      const mode = asked.mode === 'control' && now.control ? 'control' : 'view';
      const maxSide = Number.isInteger(asked.maxSide) ? Math.min(1920, Math.max(960, asked.maxSide)) : 1600;
      tickets.set(ticket, { expires: Date.now() + L.ticketMs, mode, maxSide, ip: req.socket.remoteAddress });
      return reply(res, 200, { ticket, mode, expiresIn: Math.round(L.ticketMs / 1000), machine: computerName() });
    } catch (e) {
      if (e instanceof Failure) return reply(res, e.status, { error: e.message });
      console.error(`crew: screen request failed (${e?.name || 'error'} ${e?.code || ''})`);
      return reply(res, 500, { error: 'Something went wrong on the Mac.' });
    } finally {
      req.resume();
    }
  }

  function upgrade(req, socket, head) {
    socket.on('error', () => socket.destroy());
    const refuse = (status) => socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    try {
      const pathname = new URL(req.url, 'https://crew.invalid').pathname;
      if (windows && (pathname === '/v1/screen/windows' || pathname === '/v1/machine/screen')) {
        return windows.upgrade(req, socket, head, pathname);
      }
      if (pathname !== '/v1/screen') return refuse(404);
      check(req);
      const key = String(req.headers['x-crew-ticket'] || '');
      const ticket = tickets.get(key);
      tickets.delete(key); // one use, whatever happens next
      if (!ticket || ticket.expires < Date.now() || ticket.ip !== req.socket.remoteAddress) return refuse(403);
      const allow = readAllow(config.dir);
      if (!allow.view) return refuse(403);
      if (busy()) return refuse(409);
      session?.end('replaced');
      session = open(req, socket, head, ticket, ticket.mode === 'control' && allow.control);
    } catch (e) {
      refuse(e instanceof Failure ? e.status : 500);
    }
  }

  function open(req, socket, head, ticket, control) {
    const s = { ending: false, control, started: Date.now(), touched: Date.now(), pinged: Date.now() };
    const inflight = new Map(); // video seq -> bytes
    let inflightBytes = 0;
    let dropping = false;
    let askedKey = 0;
    let toldSlow = 0;
    let helper = null;
    let windowAt = 0;
    let windowCount = 0;
    const nonce = crypto.randomBytes(24).toString('base64url');
    const listener = net.createServer();

    const toHelper = (m) => {
      if (helper && !helper.destroyed && helper.writableLength < 1024 * 1024) helper.write(pack(JSON_FRAME, Buffer.from(JSON.stringify(m))));
    };
    const toPhone = (m) => s.ws.send(JSON.stringify(m), { binary: false });

    s.end = (why) => {
      if (s.ending) return;
      s.ending = true;
      clearInterval(s.timer);
      clearTimeout(s.wait);
      toHelper({ t: 'end' });
      helper?.end();
      const h = helper;
      setTimeout(() => h?.destroy(), 1000).unref();
      listener.close();
      try {
        fs.unlinkSync(socketPath);
      } catch {}
      if (why !== 'gone') toPhone({ t: 'bye', message: why });
      s.ws.close(why === 'gone' ? 1001 : 4000, why);
      if (session === s) session = null;
      log(`crew: screen session ended after ${Math.round((Date.now() - s.started) / 1000)}s`);
    };

    const askKeyframe = () => {
      if (Date.now() - askedKey < 500) return;
      askedKey = Date.now();
      toHelper({ t: 'keyframe' });
    };
    const full = () => inflightBytes > L.inflight || s.ws.buffered > L.buffered;

    // Old video is dropped, never queued. After a drop only a keyframe can restart the picture.
    function video(packet) {
      if (packet.length < 16 || packet[0] !== TO_PHONE) return;
      if (packet[1] & NOT_A_FRAME) return s.ws.send(packet, { binary: true });
      const key = (packet[1] & KEYFRAME) === 1;
      const seq = packet.readUInt32BE(4);
      if (full() || (dropping && !key)) {
        const behind = full();
        dropping = true;
        if (behind && Date.now() - toldSlow > 1000) {
          toldSlow = Date.now();
          toHelper({ t: 'slow' });
        }
        if (!behind) askKeyframe();
        return;
      }
      dropping = false;
      inflight.set(seq, packet.length);
      inflightBytes += packet.length;
      s.ws.send(packet, { binary: true });
    }

    function acknowledged(upTo) {
      for (const [seq, bytes] of inflight) {
        if (seq > upTo) break;
        inflight.delete(seq);
        inflightBytes -= bytes;
      }
      if (dropping && !full()) askKeyframe();
    }

    function fromPhone(data, binary) {
      const second = Math.floor(Date.now() / 1000);
      if (second !== windowAt) (windowAt = second), (windowCount = 0);
      if (++windowCount > L.perSecond) return s.end('too many messages');
      if (binary) {
        if (data[0] !== INPUT && data[0] !== HEARTBEAT) return s.end('bad message');
        if (data[0] === INPUT) s.touched = Date.now();
        if (helper && !helper.destroyed) {
          // Dropping one would break the sealed stream, so a helper that stops reading ends it.
          if (helper.writableLength > 1024 * 1024) return s.end('Crew Screen stopped answering');
          helper.write(pack(SEALED_FRAME, data));
        }
        return;
      }
      let m;
      try {
        m = JSON.parse(data);
      } catch {}
      if (!m || typeof m !== 'object') return s.end('bad message');
      if (m.t === 'ack') return Number.isInteger(m.seq) && acknowledged(m.seq);
      if (m.t === 'keyframe') return askKeyframe();
      if (m.t === 'bye') return s.end('closed');
      if (m.t === 'touch') return void (s.touched = Date.now());
      const hello = Object.hasOwn(FROM_PHONE, m.t) && handshake(m, FROM_PHONE[m.t]);
      if (hello) toHelper(hello);
    }

    s.ws = accept(req, socket, head, {
      maxPayload: L.fromPhone,
      onMessage: fromPhone,
      onClose: () => s.end?.('gone'),
      onDrain: () => dropping && !full() && askKeyframe(),
    });
    if (!s.ws) return null;
    log('crew: screen session started');

    function connected(sock) {
      let trusted = false;
      sock.on('error', () => sock.destroy());
      const hello = setTimeout(() => !trusted && sock.destroy(), 3000);
      sock.on(
        'data',
        unpacker(
          L.helperFrame,
          (type, payload) => {
            let m;
            if (type === JSON_FRAME) {
              try {
                m = JSON.parse(payload.toString('utf8'));
              } catch {
                return sock.destroy();
              }
            }
            if (!trusted) {
              const given = Buffer.from(String(m?.nonce ?? ''));
              if (helper || m?.t !== 'hello' || given.length !== nonce.length || !crypto.timingSafeEqual(given, Buffer.from(nonce))) return sock.destroy();
              trusted = true;
              helper = sock;
              clearTimeout(hello);
              clearTimeout(s.wait);
              listener.close();
              toHelper({ t: 'start', control: s.control, maxSide: ticket.maxSide });
              return;
            }
            if (s.ending) return;
            if (type === VIDEO_FRAME) return video(Buffer.from(payload));
            if (type !== JSON_FRAME) return sock.destroy();
            if (m?.t === 'stopped') return s.end('stopped on the Mac');
            if (m && FROM_HELPER.has(m.t)) toPhone(m);
          },
          () => sock.destroy(),
        ),
      );
      sock.on('close', () => {
        clearTimeout(hello);
        if (sock === helper) s.end('Crew Screen closed');
      });
    }

    try {
      fs.unlinkSync(socketPath);
    } catch {}
    listener.on('connection', connected);
    listener.on('error', () => s.end('Crew Screen could not be reached'));
    listener.listen(socketPath, () => {
      if (s.ending) return;
      try {
        fs.chmodSync(socketPath, 0o600);
      } catch {
        return s.end('Crew Screen could not be reached');
      }
      const failed = (e) => e && s.end('Crew Screen did not start');
      if (launch) launch({ socketPath, nonce }, failed);
      else openApp(appPath(config.env || {}), nonce, failed);
    });
    s.wait = setTimeout(() => s.end('Crew Screen did not start'), L.helperMs);

    s.timer = setInterval(() => {
      const now = Date.now();
      const allow = readAllow(config.dir);
      if (!allow.view) return s.end('screen was turned off');
      if (s.control && !allow.control) {
        s.control = false;
        toHelper({ t: 'viewonly' });
        toPhone({ t: 'notice', code: 'view-only', message: 'Control was turned off on the Mac.' });
      }
      if (now - s.touched > L.idleMs) return s.end('idle');
      if (now - s.ws.lastReceived > L.deadMs) return s.end('gone');
      if (now - s.pinged >= L.pingMs) {
        s.pinged = now;
        s.ws.ping();
        toHelper({ t: 'ping' });
      }
    }, L.tickMs);

    return s;
  }

  // The gateway's own request handler stays as it is; only /v1/screen/* is taken out first.
  const others = server.listeners('request');
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    let pathname = '';
    try {
      pathname = new URL(req.url, 'https://crew.invalid').pathname;
    } catch {}
    if (pathname.startsWith('/v1/screen/')) return void http(req, res, pathname);
    for (const handler of others) handler.call(server, req, res);
  });
  server.on('upgrade', upgrade);

  const close = () => {
    session?.end('the gateway is stopping');
    windows?.close();
    tickets.clear();
  };
  // An upgraded connection would otherwise keep server.close() waiting.
  const closeServer = server.close.bind(server);
  server.close = (done) => {
    close();
    return closeServer(done);
  };
  return { close };
}
