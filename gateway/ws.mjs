// A small WebSocket server side (RFC 6455), no packages. Only what Crew needs, checked strictly.
import crypto from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const OP = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 };

export const acceptKey = (key) => crypto.createHash('sha1').update(key + GUID).digest('base64');

// A server-to-client frame (never masked).
export function frame(opcode, payload, fin = true) {
  const n = payload.length;
  const head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
  head[0] = (fin ? 0x80 : 0) | opcode;
  if (n < 126) head[1] = n;
  else if (n < 65536) (head[1] = 126), head.writeUInt16BE(n, 2);
  else (head[1] = 127), head.writeBigUInt64BE(BigInt(n), 2);
  return Buffer.concat([head, payload]);
}

/** Answers an upgrade request. Returns null (and closes the socket) when it is not a proper one. */
export function accept(req, socket, head, options = {}) {
  const key = req.headers['sec-websocket-key'];
  if (req.method !== 'GET' || String(req.headers.upgrade).toLowerCase() !== 'websocket'
    || req.headers['sec-websocket-version'] !== '13' || !/^[A-Za-z0-9+/]{22}==$/.test(key || '')) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return null;
  }
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
  return connection(socket, head, options);
}

export function connection(socket, head, { maxPayload = 128 * 1024, onMessage = () => {}, onClose = () => {}, onDrain = () => {} } = {}) {
  let buffer = Buffer.alloc(0);
  let parts = [];
  let partsSize = 0;
  let partsOp = 0;
  let closed = false;
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const conn = {
    lastReceived: Date.now(),
    get buffered() {
      return socket.writableLength;
    },
    send(data, { binary = Buffer.isBuffer(data) } = {}) {
      if (closed || socket.destroyed) return false;
      return socket.write(frame(binary ? OP.binary : OP.text, Buffer.isBuffer(data) ? data : Buffer.from(data)));
    },
    ping() {
      if (!closed && !socket.destroyed) socket.write(frame(OP.ping, Buffer.alloc(0)));
    },
    close(code = 1000, reason = '') {
      if (closed) return;
      const why = Buffer.from(reason).subarray(0, 123);
      const body = Buffer.alloc(2 + why.length);
      body.writeUInt16BE(code, 0);
      why.copy(body, 2);
      if (!socket.destroyed) socket.end(frame(OP.close, body));
      finish(code, reason);
      setTimeout(() => socket.destroy(), 1000).unref();
    },
  };
  function finish(code, reason) {
    if (closed) return;
    closed = true;
    buffer = Buffer.alloc(0);
    parts = [];
    onClose(code, reason);
  }
  const fail = (code, reason) => conn.close(code, reason);

  function deliver(opcode, payload) {
    if (opcode === OP.text) {
      let text;
      try {
        text = utf8.decode(payload);
      } catch {
        return fail(1007, 'not utf-8');
      }
      onMessage(text, false);
    } else onMessage(payload, true);
  }

  // Returns false when more bytes are needed.
  function step() {
    if (buffer.length < 2) return false;
    const fin = (buffer[0] & 0x80) !== 0;
    const opcode = buffer[0] & 0x0f;
    if (buffer[0] & 0x70) return fail(1002, 'reserved bits'), false;
    if (!(buffer[1] & 0x80)) return fail(1002, 'not masked'), false;
    let n = buffer[1] & 0x7f;
    let at = 2;
    const control = opcode >= 8;
    if (![0, 1, 2, 8, 9, 10].includes(opcode)) return fail(1002, 'unknown opcode'), false;
    if (control && (!fin || n > 125)) return fail(1002, 'bad control frame'), false;
    if (n === 126) {
      if (buffer.length < 4) return false;
      n = buffer.readUInt16BE(2);
      at = 4;
    } else if (n === 127) {
      if (buffer.length < 10) return false;
      const big = buffer.readBigUInt64BE(2);
      if (big > BigInt(maxPayload)) return fail(1009, 'too big'), false;
      n = Number(big);
      at = 10;
    }
    if (!control && n + partsSize > maxPayload) return fail(1009, 'too big'), false;
    if (buffer.length < at + 4 + n) return false;
    const mask = buffer.subarray(at, at + 4);
    const payload = Buffer.from(buffer.subarray(at + 4, at + 4 + n));
    for (let i = 0; i < n; i++) payload[i] ^= mask[i & 3];
    buffer = buffer.subarray(at + 4 + n);

    if (opcode === OP.ping) socket.write(frame(OP.pong, payload));
    else if (opcode === OP.pong) return true;
    else if (opcode === OP.close) {
      const code = n >= 2 ? payload.readUInt16BE(0) : 1000;
      conn.close(code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code) ? code : 1002);
      return false;
    } else if (opcode === OP.continuation) {
      if (!partsOp) return fail(1002, 'nothing to continue'), false;
      parts.push(payload);
      partsSize += n;
      if (parts.length > 1024) return fail(1009, 'too many fragments'), false;
      if (fin) {
        const all = Buffer.concat(parts);
        const op = partsOp;
        parts = [];
        partsSize = 0;
        partsOp = 0;
        deliver(op, all);
      }
    } else {
      if (partsOp) return fail(1002, 'expected a continuation'), false;
      if (fin) deliver(opcode, payload);
      else {
        partsOp = opcode;
        parts = [payload];
        partsSize = n;
      }
    }
    return true;
  }

  function receive(data) {
    if (closed) return;
    conn.lastReceived = Date.now();
    buffer = buffer.length ? Buffer.concat([buffer, data]) : data;
    while (!closed && step());
  }

  socket.setNoDelay?.(true);
  socket.setTimeout?.(0);
  socket.on('data', receive);
  socket.on('drain', () => !closed && onDrain());
  socket.on('error', () => {
    socket.destroy();
    finish(1006, 'error');
  });
  socket.on('end', () => {
    socket.end();
    finish(1006, 'gone');
  });
  socket.on('close', () => finish(1006, 'gone'));
  if (head?.length) queueMicrotask(() => receive(head));
  return conn;
}
