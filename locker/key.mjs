// The master key: 32 random bytes made on this computer, in a file only this user can read.
// It is printed once, when made, to be typed or pasted into the second laptop. Without it nothing can be opened.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LockerError } from './errors.mjs';
import { keyId } from './seal.mjs';

const PREFIX = 'crew-locker-key-v1';
export const defaultKeyFile = (home = os.homedir()) => path.join(home, '.config', 'crew', 'locker.key');

const check = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 6); // catches typos
const format = (key) => `${PREFIX}:${key.toString('base64url')}:${check(key)}`;
export const fingerprint = (key) => keyId(key).toString('hex');

export function parseKey(text) {
  const m = /^crew-locker-key-v1:([A-Za-z0-9_-]{43}):([0-9a-f]{6})$/.exec(String(text).trim());
  const key = m && Buffer.from(m[1], 'base64url');
  if (!key || key.length !== 32 || check(key) !== m[2]) throw new LockerError('BAD_KEY', 'That is not a complete locker key. Copy the whole line.');
  return key;
}

function write(file, key) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(file, `${format(key)}\n`, { mode: 0o600, flag: 'wx' }); // never over an existing key
  } catch (e) {
    throw new LockerError('KEY_EXISTS', e.code === 'EEXIST' ? 'There is already a key here. It was not replaced.' : 'The key file could not be written.');
  }
}

/** Makes a new key. The returned text is the one time it is shown. */
export function createKey(file = defaultKeyFile()) {
  const key = crypto.randomBytes(32);
  write(file, key);
  return format(key);
}

export function importKey(text, file = defaultKeyFile()) {
  const key = parseKey(text);
  write(file, key);
  return fingerprint(key);
}

export function loadKey(file = defaultKeyFile()) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new LockerError('NO_KEY', 'This computer has no locker key yet. See locker/README.md.');
  }
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
  return parseKey(text);
}
