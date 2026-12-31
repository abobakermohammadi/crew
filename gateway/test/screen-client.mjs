import crypto from 'node:crypto';
import { OP } from '../ws.mjs';
export { clientFrame, phone };

// A client-to-server frame (masked), with knobs for breaking the rules.
function clientFrame(opcode, data, { fin = true, masked = true, rsv = 0, length } = {}) {
  const payload = Buffer.from(data);
  const n = length ?? payload.length;
  const head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
  head[0] = (fin ? 0x80 : 0) | rsv | opcode;
  if (n < 126) head[1] = n;
  else if (n < 65536) (head[1] = 126), head.writeUInt16BE(n, 2);
  else (head[1] = 127), head.writeBigUInt64BE(BigInt(n), 2);
  if (!masked) return Buffer.concat([head, payload]);
  head[1] |= 0x80;
  const mask = crypto.randomBytes(4);
  const out = Buffer.from(payload);
  for (let i = 0; i < out.length; i++) out[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, out]);
}

function phone(socket, head) {
  const c = { socket, frames: [], closed: false, text: [], binary: [] };
  let buf = Buffer.alloc(0);
  const read = (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      let n = buf[1] & 0x7f;
      let at = 2;
      if (n === 126) {
        if (buf.length < 4) return;
        (n = buf.readUInt16BE(2)), (at = 4);
      } else if (n === 127) {
        if (buf.length < 10) return;
        (n = Number(buf.readBigUInt64BE(2))), (at = 10);
      }
      if (buf.length < at + n) return;
      const f = { opcode: buf[0] & 0x0f, data: Buffer.from(buf.subarray(at, at + n)) };
      buf = buf.subarray(at + n);
      c.frames.push(f);
      if (f.opcode === OP.text) c.text.push(JSON.parse(f.data));
      if (f.opcode === OP.binary) c.binary.push(f.data);
      if (f.opcode === OP.close) c.closeCode = f.data.readUInt16BE(0);
    }
  };
  socket.on('data', read);
  socket.on('error', () => {});
  socket.on('close', () => (c.closed = true));
  if (head.length) read(head);
  c.send = (m) => socket.write(clientFrame(OP.text, JSON.stringify(m)));
  c.raw = (b) => socket.write(b);
  c.sealed = (kind, body) => socket.write(clientFrame(OP.binary, Buffer.concat([Buffer.from([kind]), Buffer.from(body)])));
  return c;
}
