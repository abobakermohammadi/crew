// A self-signed certificate without openssl, for a PC that has none: the few DER pieces of X.509 written by
// hand, the key and the signature from node:crypto. The Mac keeps its own way and the certificate it has.
import crypto from 'node:crypto';

const length = (n) => {
  if (n < 128) return Buffer.from([n]);
  const bytes = [];
  for (; n; n >>= 8) bytes.unshift(n & 255);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
const seq = (...parts) => tlv(0x30, ...parts);
const oid = (text) => {
  const [a, b, ...rest] = text.split('.').map(Number);
  const out = [40 * a + b];
  for (let v of rest) {
    const group = [v & 127];
    for (v >>= 7; v; v >>= 7) group.unshift(128 | (v & 127));
    out.push(...group);
  }
  return tlv(0x06, Buffer.from(out));
};
/** UTCTime until 2049, GeneralizedTime from 2050, as the standard asks. */
const time = (date) => {
  const s = date.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z';
  return date.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(s.slice(2))) : tlv(0x18, Buffer.from(s));
};
const extension = (id, value, critical = false) => seq(oid(id), ...(critical ? [tlv(0x01, Buffer.from([0xff]))] : []), tlv(0x04, value));
const ip = (text) => Buffer.from(text.split('.').map(Number));

/** -> {key, cert} as PEM. `ips`: IPv4 addresses, `names`: DNS names. */
export function selfSigned({ names = ['localhost'], ips = ['127.0.0.1'], days = 3650, now = new Date() } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const algorithm = seq(oid('1.2.840.113549.1.1.11'), tlv(0x05)); // sha256WithRSAEncryption
  const who = seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from('Crew')))));
  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40;
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    algorithm,
    who,
    seq(time(new Date(now.getTime() - 24 * 3600_000)), time(new Date(now.getTime() + days * 24 * 3600_000))),
    who,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, seq(
      extension('2.5.29.19', seq(tlv(0x01, Buffer.from([0xff]))), true), // its own authority, as openssl makes it
      extension('2.5.29.17', seq(...names.map((n) => tlv(0x82, Buffer.from(n))), ...ips.map((a) => tlv(0x87, ip(a))))),
      extension('2.5.29.37', seq(oid('1.3.6.1.5.5.7.3.1'))),
    )),
  );
  const der = seq(tbs, algorithm, tlv(0x03, Buffer.from([0]), crypto.sign('sha256', tbs, privateKey)));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`,
  };
}
