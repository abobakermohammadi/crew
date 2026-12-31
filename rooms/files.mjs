// Pictures and text a room hands out. The engine names every file itself and keeps a list; the app
// asks by that name only, never by a path.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { mask } from '../chief/safety.mjs';

export const FILE_LIMIT = 10 * 1024 * 1024;
const TEXT = 'text/plain; charset=utf-8';
// No SVG or HTML as such: they can carry script.
export const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
  txt: TEXT, md: TEXT, diff: TEXT, log: TEXT, json: TEXT,
};
export const REF = /^f-[a-f0-9]{16}\.[a-z]{2,4}$/;

function keep(roomDir, ext, data) {
  const ref = `f-${crypto.randomBytes(8).toString('hex')}.${ext}`;
  const dir = path.join(roomDir, 'files');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, ref), data, { mode: 0o600, flag: 'wx' });
  return ref;
}

export const keepText = (roomDir, ext, text) => keep(roomDir, ext, mask(text).slice(0, FILE_LIMIT / 4));

/** Copies a file a check made, only if it really lies inside `root`. Returns the ref, or undefined. */
export function keepFile(roomDir, root, file) {
  if (typeof file !== 'string' || !file) return undefined;
  try {
    const real = fs.realpathSync(path.resolve(root, file));
    const inside = path.relative(fs.realpathSync(root), real);
    const ext = path.extname(real).slice(1).toLowerCase();
    const st = fs.statSync(real);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || !Object.hasOwn(TYPES, ext) || !st.isFile() || st.size > FILE_LIMIT) return undefined;
    const data = fs.readFileSync(real);
    return TYPES[ext] === TEXT ? keepText(roomDir, ext, data.toString('utf8')) : keep(roomDir, ext, data);
  } catch {
    return undefined;
  }
}

/** {body, type, name} or null. */
export function readFile(roomDir, ref) {
  if (typeof ref !== 'string' || !REF.test(ref)) return null;
  const file = path.join(roomDir, 'files', ref);
  try {
    const st = fs.lstatSync(file);
    const type = TYPES[ref.split('.')[1]];
    return st.isFile() && st.size <= FILE_LIMIT && type ? { body: fs.readFileSync(file), type, name: ref } : null;
  } catch {
    return null;
  }
}
