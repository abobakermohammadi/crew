// Moving an account Orca keeps into a folder of Crew's own, so Orca can go. Files are copied as files: no
// login file is opened, printed or hashed. Orca's folder is only read, never changed or removed. Answers hold
// labels and sizes, never a path or an address.
import { ORCA_MARKERS } from './linked.mjs';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from '../errors.mjs';
import { windowsRunning } from './cli.mjs';

const SPARE = 200 * 1024 ** 2;
export const WARNING = 'This copies the account into Crew. The copy in Orca stays as it is. After the move, do not use this account in Orca: two copies of one sign-in can sign each other out.';

/** Orca or one of its helpers is running. Unsure counts as yes. */
export const orcaIsOpen = () => (process.platform === 'win32' ? windowsRunning(['Orca.exe']) : new Promise((resolve) => {
  execFile('ps', ['-axo', 'command='], { maxBuffer: 16 << 20 }, (error, out) => resolve(!!error || /\/Orca[^/]*\.app\/Contents\//i.test(String(out))));
}));

/** Real files and folders only: links (Orca shares the chats folder through one) are neither followed nor copied. */
function walk(root, rel = '', out = { files: [], folders: [], bytes: 0 }) {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const next = path.join(rel, e.name);
    if (ORCA_MARKERS.includes(next)) continue;
    if (e.isDirectory()) {
      out.folders.push(next);
      walk(root, next, out);
    } else if (e.isFile()) {
      const s = fs.lstatSync(path.join(root, next));
      out.files.push({ rel: next, size: s.size, mode: s.mode, atime: s.atime, mtime: s.mtime });
      out.bytes += s.size;
    }
  }
  return out;
}

async function copy(from, to) {
  const all = walk(from);
  for (const rel of all.folders) fs.mkdirSync(path.join(to, rel), { mode: 0o700 });
  for (const f of all.files) {
    const target = path.join(to, f.rel);
    // A clone where the disk can do it; never over anything.
    await fs.promises.copyFile(path.join(from, f.rel), target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
    fs.chmodSync(target, f.mode & 0o700);
    fs.utimesSync(target, f.atime, f.mtime);
  }
}

const freeBytes = (dir) => {
  const s = fs.statfsSync(dir);
  return s.bavail * s.bsize;
};

/** The parts of logins.mjs it needs: its list, its lock and its one way of writing the list. */
export function createAdopt({ dir, root, load, change, linked, lock, verify, privateDir, inUse, orcaOpen = orcaIsOpen, space = freeBytes, idle = async () => {}, copyTree = copy }) {
  const theirs = () => linked().filter((a) => a.source === 'orca');
  const label = (a, i) => a.name || `Codex account ${i + 1}`;
  const signedInHere = (a) => !!fs.lstatSync(path.join(a.path, 'auth.json'), { throwIfNoEntry: false })?.isFile();
  const running = async (a) => inUse(a.path);

  async function plan() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const open = await orcaOpen();
    const free = space(dir);
    const accounts = [];
    for (const [i, a] of theirs().entries()) {
      const size = walk(a.path);
      const busy = await running(a);
      const why = open ? 'Quit Orca first.' : busy ? 'A chat of this account is running. Stop it first.'
        : !signedInHere(a) ? 'Its sign-in is not kept in its folder. Add this account again in Crew instead.'
          : free < size.bytes + SPARE ? 'There is not enough free space.' : null;
      accounts.push({ id: a.id, label: label(a, i), files: size.files.length, bytes: size.bytes, running: busy, moved: false, can: !why, ...(why ? { why } : {}) });
    }
    for (const a of load().accounts.filter((x) => x.adopted)) accounts.push({ id: a.id, label: a.name || 'Codex account', moved: true, can: false });
    return { note: WARNING, orcaOpen: open, freeBytes: free, accounts };
  }

  async function move({ account, confirm } = {}) {
    if (confirm !== true) throw new Failure(409, 'Confirm that this account should move into Crew.');
    if (load().accounts.some((a) => a.id === account && a.adopted)) return { ok: true, already: true };
    const a = theirs().find((x) => x.id === account);
    if (!a) throw new Failure(404, 'That account is not there any more.');
    if (await orcaOpen()) throw new Failure(409, 'Orca is open. Quit it first, then try again.');
    await idle();
    const busy = new Failure(409, 'A chat of this account is running. Stop it first.');
    const release = lock(a.id, true);
    if (!release) throw busy;
    try {
      verify(a);
      if (await running(a)) throw busy;
      if (!signedInHere(a)) throw new Failure(409, 'Its sign-in is not kept in its folder. Add this account again in Crew instead.');
      const before = walk(a.path);
      if (space(dir) < before.bytes + SPARE) throw new Failure(409, 'There is not enough free space.');
      const name = `${a.tool}-${a.id}-${crypto.randomBytes(4).toString('hex')}`;
      const target = path.join(root, name);
      privateDir(root);
      fs.mkdirSync(target, { mode: 0o700 });
      try {
        await copyTree(a.path, target);
        const after = walk(a.path), made = walk(target);
        const originals = new Map(before.files.map(f => [f.rel, f]));
        const copies = new Map(made.files.map(f => [f.rel, f.size]));
        if (made.files.length !== after.files.length || originals.size !== after.files.length ||
            after.files.some(f => copies.get(f.rel) !== f.size || originals.get(f.rel)?.size !== f.size ||
              originals.get(f.rel).mtime.getTime() !== f.mtime.getTime())) throw new Failure(409, 'The copy does not match, so nothing changed. Try again.');
        if ((await orcaOpen()) || (await running(a))) throw new Failure(409, 'Orca or a chat started meanwhile, so nothing changed.');
        // The one step that switches: the list is written beside and renamed over.
        change((d) => {
          const { hidden, name: given, color, email, identity, limits } = d.linked[a.id] || {};
          delete d.linked[a.id];
          d.accounts.push({ id: a.id, tool: a.tool, dir: name, adopted: true, hidden, name: given, color, email, identity, limits });
        });
      } catch (e) {
        // Only the half copy Crew itself just made is taken away.
        fs.rmSync(target, { recursive: true, force: true });
        throw e instanceof Failure ? e : new Failure(500, 'The copy did not finish. Nothing changed; the account works as before.');
      }
      return { ok: true };
    } finally {
      release();
    }
  }

  return { plan, move };
}
