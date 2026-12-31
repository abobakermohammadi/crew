// Opening pictures an agent pointed at, without being talked into serving anything else.
import fs from 'node:fs';
import { Failure } from './errors.mjs';

export const MAX_IMAGE = 20 * 1024 * 1024;

/** What the bytes really are, with their size in pixels when the header tells. */
export function identify(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) {
    return { ext: 'png', type: 'image/png', w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  }
  if (b.length > 10 && /^GIF8[79]a/.test(b.toString('latin1', 0, 6))) {
    return { ext: 'gif', type: 'image/gif', w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  }
  if (b.length > 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    const size = kind === 'VP8X' ? { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 }
      : kind === 'VP8 ' ? { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff }
      : kind === 'VP8L' ? { w: (b.readUInt32LE(21) & 0x3fff) + 1, h: ((b.readUInt32LE(21) >> 14) & 0x3fff) + 1 } : {};
    return { ext: 'webp', type: 'image/webp', ...size };
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
      const marker = b[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { ext: 'jpg', type: 'image/jpeg', w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      }
      i += 2 + b.readUInt16BE(i + 2);
    }
    return { ext: 'jpg', type: 'image/jpeg' };
  }
  return null;
}

/** Reads a regular png/jpg/gif/webp file up to 20 MB. Never follows a symlink. */
export function readImage(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MAX_IMAGE) throw new Error('unsuitable');
    const data = fs.readFileSync(fd);
    const info = identify(data);
    if (!info) throw new Error('not a picture');
    return { data, ...info };
  } catch {
    throw new Failure(400, 'That is not a picture Crew can show (png, jpg, gif or webp up to 20 MB).');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
