// Interoperates with ScreenSeal.swift. The PC plays the Mac role, each enrolled app
// plays the phone role. Public keys are X9.63, signatures DER. Only Node built-ins.
import crypto from 'node:crypto';

const curve = 'prime256v1';
function bytes(s, n) {
  const b = Buffer.from(s, 'base64');
  if (b.length !== n || b.toString('base64') !== s) throw Error('Invalid key.');
  return b;
}
function publicKey(pub) {
  const b = bytes(pub, 65);
  if (b[0] !== 4) throw Error('Invalid key.');
  return crypto.createPublicKey({ format: 'jwk', key: {
    kty: 'EC', crv: 'P-256', x: b.subarray(1, 33).toString('base64url'), y: b.subarray(33).toString('base64url'),
  } });
}
export function identity(key = crypto.generateKeyPairSync('ec', { namedCurve: curve }).privateKey.export({ format: 'jwk' })) {
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(key.x, 'base64url'), Buffer.from(key.y, 'base64url')]).toString('base64');
  return { key, pub };
}

export function usable(pub) {
  try { return !!publicKey(pub); } catch { return false; }
}
/** The short code people compare: 12 hex digits of SHA-256 of the public key. */
export const shortCode = (pub) => crypto.createHash('sha256').update(bytes(pub, 65)).digest('hex')
  .slice(0, 12).toUpperCase().replace(/(.{4})(?=.)/g, '$1 ');

function transcript(pc, viewer, a, b) {
  const h = crypto.createHash('sha256');
  for (const value of [Buffer.from('crew screen 1'), bytes(pc, 65), bytes(viewer, 65),
    bytes(a.nonce, 32), bytes(a.eph, 65), Buffer.from(a.mode),
    bytes(b.nonce, 32), bytes(b.eph, 65), Buffer.from(b.mode)]) {
    const n = Buffer.alloc(4);
    n.writeUInt32BE(value.length);
    h.update(n).update(value);
  }
  return h.digest();
}

function channel(key, strict) {
  let counter = 0n;
  const nonce = (c) => Buffer.concat([Buffer.alloc(4), c]);
  return {
    seal(header, body) {
      const c = Buffer.alloc(8);
      c.writeBigUInt64BE(++counter);
      const clear = Buffer.concat([header, c]);
      const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonce(c), { authTagLength: 16 });
      cipher.setAAD(clear, { plaintextLength: body.length });
      return Buffer.concat([clear, cipher.update(body), cipher.final(), cipher.getAuthTag()]);
    },
    open(data, headerSize) {
      const at = headerSize + 8;
      const c = data.subarray(headerSize, at);
      const n = c.readBigUInt64BE();
      if (data.length < at + 16 || n <= counter || (strict && n !== counter + 1n)) throw Error('Invalid sequence.');
      const cipher = crypto.createDecipheriv('chacha20-poly1305', key, nonce(c), { authTagLength: 16 });
      cipher.setAuthTag(data.subarray(-16));
      cipher.setAAD(data.subarray(0, at), { plaintextLength: data.length - at - 16 });
      const result = Buffer.concat([cipher.update(data.subarray(at, -16)), cipher.final()]);
      counter = n;
      return result;
    },
  };
}

export function exchange(who, mode, host = false) {
  const eph = crypto.createECDH(curve);
  const hello = { t: host ? 'e2' : 'e1', pub: who.pub, mode, nonce: crypto.randomBytes(32).toString('base64'), eph: eph.generateKeys('base64') };
  function agree(other) {
    const [a, b] = host ? [other, hello] : [hello, other];
    const t = transcript(b.pub, a.pub, a, b);
    const shared = eph.computeSecret(bytes(other.eph, 65));
    const derive = (label) => crypto.hkdfSync('sha256', shared, t, label, 32);
    const signed = (mac) => Buffer.concat([Buffer.from(mac ? 'mac' : 'phone'), t]);
    return {
      sig: crypto.sign('sha256', signed(host), crypto.createPrivateKey({ key: who.key, format: 'jwk' })).toString('base64'),
      verify: (sig) => crypto.verify('sha256', signed(!host), publicKey(other.pub), Buffer.from(sig, 'base64')),
      input: channel(derive('to mac'), true), output: channel(derive('to phone'), false),
    };
  }
  return { hello, agree };
}
