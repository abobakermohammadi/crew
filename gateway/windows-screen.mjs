// A viewer socket and a single outbound PC upgrade. No session survives either end.
// Only the two apps have the signing and session keys.
import { randomBytes } from 'node:crypto';
import { Failure } from './errors.mjs';
import { addViewer, offered, syncViewers } from './screen-viewers.mjs';
import { pack, unpacker } from './screen-wire.mjs';
import { accept } from './ws.mjs';

const id = () => randomBytes(32).toString('base64url');
const refuse = (status) => { throw new Failure(status, 'Screen connection refused.'); };

export function windowsRelay({ authorize, machineCheck, remotes, limits: L, handshake, dir }) {
  const tickets = new Map();
  const active = new Map();
  const status = () => remotes.screens().map((m) => ({ ...m, busy: active.has(m.machine) }));
  function available(name) {
    const pc = status().find((m) => m.machine === name);
    if (!pc?.connected) throw new Failure(503, 'Your PC is offline.');
    if (!pc.view) throw new Failure(403, 'Screen is off on your PC. Run Install Crew there once more.');
    if (pc.busy) throw new Failure(409, 'Someone is already watching this PC.');
    return pc;
  }

  async function http(req, path, body) {
    if (req.headers.origin !== undefined) refuse(403);
    // The PC's setup asks which apps exist. It only gets public keys and names.
    if (req.method === 'GET' && path === '/v1/screen/windows/viewers') {
      machineCheck(req);
      return { viewers: offered(dir) };
    }
    if (req.method === 'POST' && path === '/v1/screen/windows/viewers') {
      machineCheck(req);
      return syncViewers(dir, await body(req));
    }
    authorize(req);
    if (req.method === 'POST' && path === '/v1/screen/windows/viewer') return addViewer(dir, await body(req));
    if (req.method === 'GET' && path === '/v1/screen/windows/status') return { machines: status() };
    if (req.method !== 'POST' || path !== '/v1/screen/windows/ticket') refuse(404);
    const { machine, mode, maxSide } = await body(req);
    const pc = available(machine);
    const ticket = id();
    const grant = mode === 'control' && pc.control ? 'control' : 'view';
    if (tickets.size >= 8) tickets.delete(tickets.keys().next().value);
    tickets.set(ticket, {
      machine, mode: grant, ip: req.socket.remoteAddress, expires: Date.now() + L.ticketMs,
      maxSide: Number.isInteger(maxSide) ? Math.min(1920, Math.max(480, maxSide)) : 1280,
    });
    return { ticket, machine, mode: grant, expiresIn: L.ticketMs / 1000 };
  }

  function upgrade(req, socket, head, path) {
    if (req.headers.origin !== undefined) refuse(403);
    if (path === '/v1/machine/screen') {
      machineCheck(req);
      const s = active.get(req.headers['x-crew-machine']);
      if (!s || !s.nonce || req.headers['x-crew-nonce'] !== s.nonce || req.method !== 'GET'
        || req.headers.upgrade !== 'crew-screen' || head.length) refuse(403);
      s.nonce = null;
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: crew-screen\r\n\r\n');
      s.join(socket);
      return;
    }
    authorize(req);
    const key = req.headers['x-crew-ticket'];
    const ticket = tickets.get(key);
    tickets.delete(key);
    if (!ticket || ticket.ip !== req.socket.remoteAddress || ticket.expires <= Date.now()) refuse(403);
    const pc = available(ticket.machine);
    if (!pc.control) ticket.mode = 'view';
    open(req, socket, head, ticket);
  }

  function open(req, socket, head, { machine, mode, maxSide }) {
    const s = { nonce: id() };
    let pc, timer, closed = false, stage = 'connecting', pending = 0, needFull = true;
    let second = 0, count = 0;
    const start = Date.now();
    let ping = start;
    function end(code = 'closed') {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      active.delete(machine);
      pc?.destroy();
      ws.send(JSON.stringify({ t: 'bye', code }));
      ws.close();
    }
    function send(m) {
      if (!pc || pc.destroyed || pc.writableLength > L.buffered) return end('connection');
      pc.write(Buffer.isBuffer(m) ? pack(3, m) : pack(1, Buffer.from(JSON.stringify(m))));
    }
    function viewer(data, binary) {
      if (closed) return;
      const now = Math.floor(Date.now() / 1000);
      if (second !== now) second = now, count = 0;
      if (++count > L.perSecond) return end('rate');
      if (binary) {
        if (stage !== 'live' || ![3, 4].includes(data[0])) return end('protocol');
        return send(data);
      }
      let m;
      try { m = JSON.parse(data); } catch {}
      if (m?.t === 'bye') return end();
      if (stage === 'e1' && m?.t === 'e1' && m.mode === mode) {
        const hello = handshake(m, ['mode', 'pub', 'nonce', 'eph']);
        if (!hello) return end('protocol');
        stage = 'e2';
        return send(hello);
      }
      if (stage === 'e3' && m?.t === 'e3') {
        const proof = handshake(m, ['sig']);
        if (!proof) return end('protocol');
        stage = 'live';
        return send(proof);
      }
      if (stage === 'live' && m?.t === 'ack') {
        if (pending && m.seq === pending) {
          send({ t: 'ack', seq: pending });
          pending = 0;
        }
        return;
      }
      end('protocol');
    }
    function helper(type, data) {
      if (closed) return;
      if (type === 1 && stage === 'e2' && data.length < 2048) {
        let m;
        try { m = JSON.parse(data); } catch {}
        const reply = m?.t === 'e2' && handshake(m, ['mode', 'pub', 'nonce', 'eph', 'sig']);
        if (!reply) return end('pairing');
        stage = 'e3';
        ws.send(JSON.stringify(reply));
        return;
      }
      if (stage !== 'live' || type !== 2 || data.length < 32 || data[0] !== 5) return end('protocol');
      if (ws.buffered > L.helperFrame) return end('connection');
      if (data[1] === 4) return ws.send(data);
      const seq = data.readUInt32BE(4);
      if (!seq || data[1] > 1) return end('protocol');
      // Only one picture awaiting display. Never apply a patch to a dropped base.
      if (pending || ws.buffered > L.buffered || (needFull && !data[1])) {
        needFull = true;
        return send({ t: 'drop', seq });
      }
      needFull = false;
      pending = seq;
      ws.send(data);
    }

    const ws = accept(req, socket, head, { maxPayload: L.fromPhone, onMessage: viewer, onClose: () => end() });
    if (!ws) return;
    s.end = end;
    s.join = (conn) => {
      pc = conn;
      pc.setTimeout(0);
      pc.setNoDelay(true);
      pc.on('data', unpacker(L.helperFrame, helper, () => end('protocol')));
      pc.on('end', () => end('connection'));
      pc.on('close', () => end('connection'));
      stage = 'e1';
      ws.send(JSON.stringify({ t: 'start', mode }));
    };
    active.set(machine, s);
    timer = setInterval(() => {
      const now = Date.now();
      if ((!pc && now - start > L.helperMs) || (stage !== 'live' && now - start > 90_000)
        || now - ws.lastReceived > L.deadMs) return end('timeout');
      if (now - ping >= L.pingMs) ping = now, ws.ping();
    }, L.tickMs);
    remotes.run(machine, 'screen', { nonce: s.nonce, mode, maxSide }, L.helperMs)
      .catch(() => { if (!pc) end('unavailable'); });
  }

  return { http, upgrade, close() {
    for (const s of active.values()) s.end();
    tickets.clear();
  } };
}
