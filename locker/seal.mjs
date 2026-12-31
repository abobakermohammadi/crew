// The cryptography: AES-256-GCM, a key per file from the master key, a fresh random nonce every time.
import crypto from 'node:crypto';
import { LockerError } from './errors.mjs';

export const PIECE = 19 * 1024 * 1024; // the Bot API hands back files up to 20 MB
export const MAGIC = Buffer.from('CLK1');
export const HEADER = MAGIC.length + 12;
export const TAG = 16;
// The NUL byte makes git treat records as binary, so Windows line-ending conversion cannot damage them.
const INDEX_MAGIC = Buffer.from('CLK\0');

export const keyId = (master) => crypto.createHmac('sha256', master).update('crew-locker key id').digest().subarray(0, 8);

const derive = (master, id, purpose) => Buffer.from(crypto.hkdfSync('sha256', master, Buffer.from(id, 'hex'), `crew-locker ${purpose} v1`, 32));

export const fileKey = (master, id) => derive(master, id, 'file');

/** What a piece is bound to: its file, its place, how many there are and how long everything is. */
export function pieceAad(id, index, count, size, pieceSize) {
  return Buffer.from(JSON.stringify(['crew-locker piece v1', id, index, count, size, pieceSize]));
}

/** Small private records (index entries, resume notes). The id is bound in, so files cannot be renamed into each other. */
export function sealRecord(master, id, purpose, value) {
  const nonce = crypto.randomBytes(12);
  const kid = keyId(master);
  const cipher = crypto.createCipheriv('aes-256-gcm', derive(master, id, purpose), nonce);
  cipher.setAAD(Buffer.concat([INDEX_MAGIC, kid, Buffer.from(`${purpose}:${id}`)]));
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([INDEX_MAGIC, kid, nonce, body, cipher.getAuthTag()]);
}

export function openRecord(master, id, purpose, data) {
  if (data.length < 24 + TAG || !data.subarray(0, 4).equals(INDEX_MAGIC)) throw new LockerError('DAMAGED', 'That record is damaged.');
  const kid = data.subarray(4, 12);
  if (!kid.equals(keyId(master))) throw new LockerError('WRONG_KEY', 'That was sealed with a different locker key.');
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', derive(master, id, purpose), data.subarray(12, 24));
    d.setAAD(Buffer.concat([INDEX_MAGIC, kid, Buffer.from(`${purpose}:${id}`)]));
    d.setAuthTag(data.subarray(-TAG));
    return JSON.parse(Buffer.concat([d.update(data.subarray(24, -TAG)), d.final()]).toString('utf8'));
  } catch {
    throw new LockerError('DAMAGED', 'That record was changed or damaged.');
  }
}
