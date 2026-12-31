// The pictures a step took, read or made. Embedded ones stay in the transcript until asked for: only the
// line's place is kept. Files follow the artifact rules (work.mjs), and everything the rules of images.mjs.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { identify, MAX_IMAGE, readImage } from './images.mjs';
import { picturesIn } from './transcripts.mjs';
import { cut } from './text.mjs';

const MOST = 8;
const KNOWN = 2000;
const SIDE = 240;
const CACHE = 20 * 1024 * 1024;
const LINE = 64 * 1024 * 1024;
const gone = () => new Failure(404, 'That picture is not there any more.');

export function createPictures({ dir, env, work, maxCache = CACHE }) {
  const secret = crypto.randomBytes(32);
  const known = new Map(); // id -> where it is
  const sizes = new Map(); // path and time -> {w, h} or null
  const cache = path.join(dir, 'pictures-small');
  let queue = Promise.resolve(); // one sips at a time

  function keep(where, name, info) {
    const id = `p-${crypto.createHmac('sha256', secret).update(JSON.stringify([where.file, where.at, where.i])).digest('base64url').slice(0, 20)}`;
    known.delete(id);
    known.set(id, where);
    if (known.size > KNOWN) known.delete(known.keys().next().value);
    return { id, name: cut(name, 120), ...(info.w ? { w: info.w, h: info.h } : {}) };
  }

  function fileRef(file, cwd) {
    const may = work.mayShow(file, cwd);
    if (!may) return null;
    const key = `${may.file}\0${may.mtime}`;
    if (!sizes.has(key)) {
      let info = null;
      try {
        const { w, h } = readImage(may.file);
        info = { w, h };
      } catch {}
      sizes.set(key, info);
      if (sizes.size > KNOWN) sizes.delete(sizes.keys().next().value);
    }
    const info = sizes.get(key);
    return info && keep({ file: may.file, roots: may.roots }, path.basename(may.file), info);
  }

  // A Crew upload is outside the project. Accept only the exact layout made by attach.mjs,
  // never a general path from a prompt. Recheck the directory and file on every read.
  function checkUpload(file) {
    const root = path.join(dir, 'attachments');
    const relative = path.relative(root, file);
    if (!/^[\w-]{8,64}\/[1-4]-[\w. -]{1,60}$/.test(relative) || file !== path.join(root, relative)) throw gone();
    if (fs.lstatSync(root).isSymbolicLink() || fs.lstatSync(path.dirname(file)).isSymbolicLink() ||
        fs.lstatSync(file).nlink !== 1) throw gone();
    return fs.lstatSync(file);
  }
  function uploadRef(file) {
    try {
      const st = checkUpload(file);
      const key = `upload:${file}\0${st.mtimeMs}`;
      if (!sizes.has(key)) {
        const { w,h } = readImage(file);
        sizes.set(key, { w,h });
        if (sizes.size > KNOWN) sizes.delete(sizes.keys().next().value);
      }
      return keep({ file, upload: true }, path.basename(file), sizes.get(key));
    } catch { return null; }
  }

  /** rows: the follower's. -> Map row id -> [{id, name, w, h}] */
  function attach(rows, { file, cwd }) {
    const out = new Map();
    for (const row of rows) {
      let list = [];
      if (row.attached) list = row.attached.map(uploadRef).filter(Boolean);
      else if (file && row.pictures) {
        const named = row.paths?.length === 1 ? path.basename(row.paths[0]) : null;
        list = row.pictures.slice(0, MOST).map((p, n) => keep({ file: row.pictureFile || file, at: p.at, len: p.len, i: p.i }, named || `picture${n ? `-${n + 1}` : ''}.${p.ext}`, p));
      } else if (row.paths && row.status !== 'error' && row.status !== 'running') {
        list = row.paths.map((f) => fileRef(f, cwd)).filter(Boolean).slice(0, MOST);
      }
      if (list.length) out.set(row.id, list);
    }
    return out;
  }

  function embedded({ file, at, len, i }) {
    let fd, record;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      if (len > LINE) throw new Error('too long');
      const line = Buffer.alloc(len);
      record = JSON.parse(line.toString('utf8', 0, fs.readSync(fd, line, 0, len, at)));
    } catch {
      throw gone();
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    const data = Buffer.from(picturesIn(record)[i]?.data ?? '', 'base64');
    const info = data.length <= MAX_IMAGE ? identify(data) : null;
    if (!info) throw gone();
    return { data, type: info.type };
  }

  function picture(id) {
    const where = known.get(String(id));
    if (!where) throw gone();
    if (where.upload) {
      try { checkUpload(where.file); const { data, type } = readImage(where.file); return { data, type }; } catch { throw gone(); }
    }
    if (!where.roots) return embedded(where);
    // Checked again: a folder on the way may have become a link since the list was made.
    if (!work.stillMay(where)) throw gone();
    const { data, type } = readImage(where.file);
    return { data, type };
  }

  function trim(keepFile) {
    const all = fs.readdirSync(cache).map((n) => ({ file: path.join(cache, n), st: fs.statSync(path.join(cache, n)) }))
      .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
    let bytes = 0;
    for (const x of all) if ((bytes += x.st.size) > maxCache && x.file !== keepFile) fs.rmSync(x.file, { force: true });
  }

  const sips = (from, to) => new Promise((resolve, reject) => {
    execFile('sips', ['-s', 'format', 'jpeg', '-Z', String(SIDE), from, '--out', to], { env, timeout: 20_000 }, (error) =>
      (error || !fs.existsSync(to) ? reject(new Failure(500, 'Could not make a small picture.')) : resolve()));
  });

  /** At most 240 px on the longest side. Made once, only when asked for. */
  function small(data) {
    const info = data.length <= MAX_IMAGE ? identify(data) : null;
    if (!info) throw new Failure(400, 'That is not a picture.');
    if (info.w && Math.max(info.w, info.h) <= SIDE) return { data, type: info.type };
    const name = crypto.createHash('sha256').update(data).digest('base64url').slice(0, 24);
    const out = path.join(cache, `${name}.jpg`);
    const make = async () => {
      if (!fs.existsSync(out)) {
        fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
        const from = path.join(cache, `${name}.in.${info.ext}`);
        fs.writeFileSync(from, data, { mode: 0o600 });
        try {
          await sips(from, out);
          fs.chmodSync(out, 0o600);
        } finally {
          fs.rmSync(from, { force: true });
        }
      }
      const made = fs.readFileSync(out);
      trim(out);
      return { data: made, type: 'image/jpeg' };
    };
    return (queue = queue.then(make, make));
  }

  return { attach, picture, small, uploadRef };
}
