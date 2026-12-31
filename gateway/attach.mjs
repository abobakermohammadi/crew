// Pictures and files sent along with a message: kept in Crew's own folder (0600), handed to the CLI
// by path, and removed after a week.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { identify } from './images.mjs';

const MAX_FILES = 4;
export const MAX_ATTACHED = 20 * 1024 * 1024;
const WEEK = 7 * 24 * 3600_000;

/** attachments: [{name, data}] with base64 data. Throws before anything is written. */
export function decode(attachments) {
  if (attachments === undefined) return [];
  if (!Array.isArray(attachments) || attachments.length > MAX_FILES) throw new Failure(400, `Attach at most ${MAX_FILES} files.`);
  let total = 0;
  return attachments.map((a, i) => {
    if (typeof a?.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(a.data)) throw new Failure(400, 'An attachment could not be read.');
    const data = Buffer.from(a.data, 'base64');
    total += data.length;
    if (!data.length || total > MAX_ATTACHED) throw new Failure(413, 'Attachments may be 20 MB together.');
    const clean = path.basename(String(a.name || 'file')).replace(/[^\w. -]/g, '_').replace(/^[.-]+/, '').slice(-60) || 'file';
    return { name: `${i + 1}-${clean}`, data, image: !!identify(data) };
  });
}

export function createAttachments(dir, waiting = () => false) {
  const root = path.join(dir, 'attachments');

  function sweep() {
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch {}
    for (const n of names) {
      if (waiting(n)) continue;
      const at = path.join(root, n);
      try {
        if (Date.now() - fs.statSync(at).mtimeMs > WEEK) fs.rmSync(at, { recursive: true, force: true }); // only inside our own folder
      } catch {}
    }
  }

  return {
    sweep,
    // A new local chat needs stable paths even if the start request is retried.
    startFiles(attached) {
      const files = decode(attached);
      if (!files.length) throw new Failure(400, 'Choose a file.');
      const key = crypto.createHash('sha256');
      for (const file of files) key.update(JSON.stringify([file.name, file.data.length])).update(file.data);
      return { paths: this.save(key.digest('hex'), files).map(f => f.path) };
    },
    /** requestId is checked by the caller to be safe as a folder name. */
    save(requestId, files) {
      if (!files.length) return [];
      sweep();
      const folder = path.join(root, requestId);
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      return files.map((f) => {
        const file = path.join(folder, f.name);
        fs.writeFileSync(file, f.data, { mode: 0o600 });
        return { path: file, image: f.image };
      });
    },
  };
}
