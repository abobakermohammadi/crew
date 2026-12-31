// Encrypted storage in a private Telegram channel, shared by two laptops.
//   const locker = createLocker({ token, chat, indexDir })
//   await locker.put('/path/video.mp4', { kind: 'video', name: 'demo.mp4' })  ->  {id, ...}
//   await locker.get(id, { to: '/path/out.mp4' })   list()   await locker.forget(id)
// It is a second copy, never the only one. It never deletes or overwrites a file it did not make.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deniedPath, secretScanner } from './deny.mjs';
import { LockerError } from './errors.mjs';
import { defaultKeyFile, loadKey } from './key.mjs';
import { fileKey, HEADER, MAGIC, openRecord, PIECE, pieceAad, sealRecord, TAG } from './seal.mjs';
import { createTelegram } from './telegram.mjs';

export { createKey, importKey, loadKey } from './key.mjs';
export { LockerError };

const CHUNK = 512 * 1024;
const MAX_BUFFER = 64 * 1024 * 1024;
const ID = /^[0-9a-f]{32}$/;
const sha = () => crypto.createHash('sha256');

/** A file or a buffer, read in small slices. */
function openSource(input) {
  if (Buffer.isBuffer(input)) return { size: input.length, read: (buf, n, at) => input.copy(buf, 0, at, at + n), close() {} };
  let fd;
  try {
    if (!fs.statSync(input).isFile()) throw new Error();
    fd = fs.openSync(input, 'r');
  } catch {
    throw new LockerError('NO_FILE', 'That file cannot be read.');
  }
  return {
    size: fs.fstatSync(fd).size,
    read(buf, n, at) {
      let got = 0;
      while (got < n) {
        const r = fs.readSync(fd, buf, got, n - got, at + got);
        if (!r) throw new LockerError('CHANGED', 'The file changed while it was being stored.');
        got += r;
      }
      return got;
    },
    close: () => fs.closeSync(fd),
  };
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function createLocker({ token, chat, indexDir, keyFile = defaultKeyFile(), stateDir, apiBase, pieceSize = PIECE, sleep, gapMs, retryMs } = {}) {
  if (!chat) throw new LockerError('NO_CHAT', 'The locker needs the channel id.');
  if (!indexDir) throw new LockerError('NO_INDEX', 'The locker needs a folder for its index.');
  if (!(pieceSize > 0 && pieceSize <= PIECE)) throw new LockerError('BAD_PIECE', 'Pieces cannot be larger than 19 MB.');
  const master = loadKey(keyFile);
  const telegram = createTelegram({ token, apiBase, sleep, gapMs, retryMs });
  const state = stateDir || path.join(os.homedir(), '.config', 'crew', 'locker-state'); // this computer only, never synced
  const busy = new Map(); // so the same thing is not stored twice at once

  const entryFile = (id) => path.join(indexDir, `${id}.clk`);
  function entry(id) {
    if (!ID.test(id)) throw new LockerError('NOT_FOUND', 'There is nothing with that id.');
    let data;
    try {
      data = fs.readFileSync(entryFile(id));
    } catch {
      throw new LockerError('NOT_FOUND', 'There is nothing with that id. Has this laptop pulled the latest index?');
    }
    const e = openRecord(master, id, 'index', data);
    const whole = e.id === id && Number.isSafeInteger(e.size) && e.size >= 0 && e.pieceSize > 0 &&
      e.count === Math.max(1, Math.ceil(e.size / e.pieceSize)) && e.pieces?.length === e.count;
    if (!whole) throw new LockerError('DAMAGED', 'The index entry does not add up: a piece is missing.');
    return e;
  }

  function list() {
    let names = [];
    try {
      names = fs.readdirSync(indexDir);
    } catch {}
    return names.filter((n) => /^[0-9a-f]{32}\.clk$/.test(n)).map((n) => {
      const id = n.slice(0, 32);
      try {
        const { name, kind, size, added } = entry(id);
        return { id, name, kind, size, added };
      } catch (e) {
        return { id, broken: e.code };
      }
    }).sort((a, b) => (b.added || 0) - (a.added || 0));
  }

  /** Hash of everything, refusing secrets, before a single byte goes out. */
  function inspect(source) {
    const whole = sha();
    const secret = secretScanner();
    const buf = Buffer.alloc(CHUNK);
    for (let at = 0; at < source.size; at += CHUNK) {
      const n = source.read(buf, Math.min(CHUNK, source.size - at), at);
      whole.update(buf.subarray(0, n));
      if (secret(buf.subarray(0, n))) throw new LockerError('DENIED', 'That holds what looks like a key or password. It was not stored.');
    }
    return whole.digest('hex');
  }

  async function store(source, { name, kind }) {
    const digest = inspect(source);
    const same = list().find((x) => !x.broken && x.name === name && x.kind === kind && x.size === source.size && entry(x.id).sha256 === digest);
    if (same) return { ...same, existed: true };

    // A note of what already went up, so a broken upload continues where it stopped.
    const tag = crypto.createHmac('sha256', master).update(JSON.stringify([digest, name, kind, chat, pieceSize])).digest('hex').slice(0, 32);
    const note = path.join(state, `up-${tag}`);
    let e;
    try {
      e = openRecord(master, tag, 'resume', fs.readFileSync(note));
    } catch {
      e = { v: 1, id: crypto.randomBytes(16).toString('hex'), name, kind, size: source.size, sha256: digest, pieceSize, count: Math.max(1, Math.ceil(source.size / pieceSize)), pieces: [] };
    }
    const key = fileKey(master, e.id);
    const buf = Buffer.alloc(CHUNK);
    let whole = sha();
    for (let i = 0; i < e.count; i++) {
      const start = i * pieceSize;
      const length = Math.min(pieceSize, source.size - start);
      if (e.pieces[i]) {
        for (let at = 0; at < length; at += CHUNK) whole.update(buf.subarray(0, source.read(buf, Math.min(CHUNK, length - at), start + at)));
        continue;
      }
      let after;
      const message = await telegram.sendDocument(chat, () => {
        const nonce = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
        cipher.setAAD(pieceAad(e.id, i, e.count, e.size, pieceSize));
        after = whole.copy();
        const hash = after;
        function* chunks() {
          yield Buffer.concat([MAGIC, nonce]);
          for (let at = 0; at < length; at += CHUNK) {
            const n = source.read(buf, Math.min(CHUNK, length - at), start + at);
            hash.update(buf.subarray(0, n));
            yield cipher.update(buf.subarray(0, n)); // a new buffer, so `buf` can be reused at once
          }
          cipher.final();
          yield cipher.getAuthTag();
        }
        return { length: HEADER + length + TAG, chunks: chunks() };
      });
      const fileId = message?.document?.file_id;
      if (!fileId || !message.message_id) throw new LockerError('TELEGRAM', 'Telegram did not say where it put a piece.');
      whole = after;
      e.pieces[i] = { message: message.message_id, file: fileId };
      writeAtomic(note, sealRecord(master, tag, 'resume', e));
    }
    if (whole.digest('hex') !== digest) {
      fs.rmSync(note, { force: true });
      throw new LockerError('CHANGED', 'The file changed while it was being stored. Try again.');
    }
    e.added = Date.now();
    writeAtomic(entryFile(e.id), sealRecord(master, e.id, 'index', e));
    fs.rmSync(note, { force: true });
    return { id: e.id, name, kind, size: e.size, added: e.added };
  }

  async function put(input, { kind = 'file', name } = {}) {
    const isPath = !Buffer.isBuffer(input);
    if (isPath && typeof input !== 'string') throw new LockerError('NO_FILE', 'Give a file path or a buffer.');
    name ??= isPath ? path.basename(input) : undefined;
    if (typeof name !== 'string' || !name.trim()) throw new LockerError('NO_NAME', 'It needs a name.');
    let real = input;
    if (isPath) {
      try {
        real = fs.realpathSync(input);
      } catch {
        throw new LockerError('NO_FILE', 'That file cannot be read.');
      }
    }
    if (deniedPath(name) || (isPath && (deniedPath(path.resolve(input)) || deniedPath(real)))) {
      throw new LockerError('DENIED', 'That is a secret or lives where secrets live. It is never stored.');
    }
    const meta = { name: path.basename(name.replace(/\\/g, '/')).slice(0, 200), kind: String(kind).slice(0, 40) };
    const source = openSource(real);
    const job = JSON.stringify([isPath ? real : sha().update(input).digest('hex'), meta]);
    if (busy.has(job)) return (source.close(), busy.get(job));
    const run = store(source, meta).finally(() => (source.close(), busy.delete(job)));
    busy.set(job, run);
    return run;
  }

  /** Decrypts one piece into write(chunk, offset). The bytes count only if this resolves. */
  function fetchPiece(e, i, write) {
    const length = Math.min(e.pieceSize, e.size - i * e.pieceSize);
    const altered = () => new LockerError('TAMPERED', `Piece ${i + 1} of ${e.count} is not the one that was stored.`);
    return telegram.download(e.pieces[i].file, () => {
      let header = Buffer.alloc(0);
      let held = Buffer.alloc(0); // the last 16 bytes are the tag
      let decipher;
      let done = 0;
      const plainHash = sha();
      const out = (chunk) => {
        const plain = decipher.update(chunk);
        if (done + plain.length > length) throw altered();
        plainHash.update(plain);
        write(plain, i * e.pieceSize + done);
        done += plain.length;
      };
      return {
        write(chunk) {
          if (!decipher) {
            header = Buffer.concat([header, chunk]);
            if (header.length < HEADER) return;
            if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw altered();
            decipher = crypto.createDecipheriv('aes-256-gcm', fileKey(master, e.id), header.subarray(MAGIC.length, HEADER), { authTagLength: TAG });
            decipher.setAAD(pieceAad(e.id, i, e.count, e.size, e.pieceSize));
            chunk = header.subarray(HEADER);
          }
          if (chunk.length >= TAG) {
            if (held.length) out(held);
            out(chunk.subarray(0, chunk.length - TAG));
            held = Buffer.from(chunk.subarray(chunk.length - TAG));
          } else {
            const both = Buffer.concat([held, chunk]);
            if (both.length > TAG) out(both.subarray(0, both.length - TAG));
            held = Buffer.from(both.subarray(Math.max(0, both.length - TAG)));
          }
        },
        end() {
          if (!decipher || held.length !== TAG || done !== length) throw altered();
          try {
            decipher.setAuthTag(held);
            decipher.final();
          } catch {
            throw altered();
          }
          return plainHash.digest('hex');
        },
      };
    }).catch((err) => {
      if (err.code === 'TELEGRAM') throw new LockerError('MISSING', `Piece ${i + 1} of ${e.count} could not be fetched from the channel. ${err.message}`);
      throw err;
    });
  }

  async function get(id, { to } = {}) {
    const e = entry(id);
    if (!to) {
      if (e.size > MAX_BUFFER) throw new LockerError('TOO_BIG', 'That is large: give a file to write it to.');
      const out = Buffer.alloc(e.size);
      for (let i = 0; i < e.count; i++) await fetchPiece(e, i, (chunk, at) => chunk.copy(out, at));
      if (sha().update(out).digest('hex') !== e.sha256) throw new LockerError('TAMPERED', 'The download does not match what was stored.');
      return out;
    }
    const target = path.resolve(to);
    if (fs.existsSync(target)) throw new LockerError('EXISTS', 'There is already a file there. It was left alone.');
    const part = `${target}.${id.slice(0, 8)}.locker-part`;
    const note = path.join(state, `down-${crypto.createHash('sha256').update(part).digest('hex').slice(0, 32)}.json`);
    let hashes = [];
    try {
      hashes = JSON.parse(fs.readFileSync(note, 'utf8')).hashes;
    } catch {}
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const fd = fs.openSync(part, fs.existsSync(part) ? 'r+' : 'w+', 0o600);
    let keep = false;
    try {
      const whole = sha();
      const buf = Buffer.alloc(CHUNK);
      // Pieces already here from an earlier try are checked again, then trusted.
      const read = (i, onChunk) => {
        const start = i * e.pieceSize;
        const length = Math.min(e.pieceSize, e.size - start);
        for (let at = 0; at < length; ) {
          const n = fs.readSync(fd, buf, 0, Math.min(CHUNK, length - at), start + at);
          if (!n) return false;
          onChunk(buf.subarray(0, n));
          at += n;
        }
        return true;
      };
      for (let i = 0; i < e.count; i++) {
        let have = false;
        if (hashes[i]) {
          const h = sha();
          const w = whole.copy();
          have = read(i, (c) => (h.update(c), w.update(c))) && h.digest('hex') === hashes[i];
        }
        if (!have) {
          try {
            hashes[i] = await fetchPiece(e, i, (chunk, at) => {
              for (let n = 0; n < chunk.length; ) n += fs.writeSync(fd, chunk, n, chunk.length - n, at + n);
            });
          } catch (err) {
            keep = err.code === 'NETWORK' || err.code === 'MISSING'; // worth continuing later
            throw err;
          }
          writeAtomic(note, JSON.stringify({ hashes: hashes.slice(0, i + 1) }));
        }
        read(i, (c) => whole.update(c));
      }
      fs.ftruncateSync(fd, e.size);
      if (whole.digest('hex') !== e.sha256) throw new LockerError('TAMPERED', 'The download does not match what was stored.');
      try {
        fs.linkSync(part, target); // fails rather than overwrite
      } catch (err) {
        if (err.code === 'EEXIST') throw new LockerError('EXISTS', 'There is already a file there. It was left alone.');
        fs.copyFileSync(part, target, fs.constants.COPYFILE_EXCL); // a disk without hard links
      }
      return target;
    } finally {
      fs.closeSync(fd);
      if (!keep) {
        fs.rmSync(part, { force: true });
        fs.rmSync(note, { force: true });
      }
    }
  }

  /** Removes the entry and asks Telegram to delete the pieces. Local files are never touched. */
  async function forget(id) {
    const e = entry(id);
    let left = 0;
    for (const p of e.pieces) {
      try {
        await telegram.deleteMessage(chat, p.message);
      } catch {
        left++;
      }
    }
    fs.rmSync(entryFile(id), { force: true });
    return { ok: true, piecesLeft: left };
  }

  return { put, get, list, forget };
}
