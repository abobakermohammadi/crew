// A project's files, read only: GET /v1/files and /v1/file (owner token; never over the watch relay).
// Only inside the real project folder, never through a link, never a special file, never a secret.
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from '../errors.mjs';
import { secretIn } from './scan.mjs';

const MOST = 500;
const MAX_BYTES = 2 << 20;
// macOS: refuse a link anywhere in the path, not only at its end. Elsewhere the check after opening holds.
const NOFOLLOW = process.platform === 'darwin' ? 0x20000000 : fs.constants.O_NOFOLLOW || 0;
const SECRETS = 'This file can hold secrets. Open it on your Mac.';
const SECRET_DIR = /^(\.ssh|\.aws|\.gnupg|\.secrets|secrets|keychains)$/i;
const SECRET_NAME = /^(\.env.*|.*\.env|id_(rsa|dsa|ecdsa|ed25519).*|\.npmrc|\.netrc|_netrc|\.pypirc|\.git-credentials|\.htpasswd|\.dockercfg|auth\.json|\.credentials.*|hosts\.yml|settings\.local\.json|token|agent-token|machine-token|.*\.(pem|p8|p12|pfx|key|keystore|jks|asc|gpg|ppk|kdbx|mobileprovision|keychain|keychain-db|tfstate|tfvars))$/i;
// Words that are harmless in code (tokens.ts) but not in a data file.
const SECRET_WORD = /(credential|secret|token|api[-_]?key|service[-_]?account)/i;
const DATA_FILE = /^[^.]*$|\.(json|ya?ml|txt|toml|ini|xml|plist|conf|cfg|properties|csv|dat|bak|db)$/i;
const WRITTEN = /"(client_secret|private_key|refresh_token|access_token|id_token|api_key|apiKey|password)"\s*:\s*"[^"]{8,}"/;

export const secretPath = (rel) => {
  const parts = rel.split('/');
  const name = parts.at(-1);
  return parts.some((p) => SECRET_DIR.test(p)) || SECRET_NAME.test(name) || (SECRET_WORD.test(name) && DATA_FILE.test(name));
};
const hidden = (name) => name.startsWith('.');
const gone = () => new Failure(404, 'There is no such file in this project.');

function typeOf(data) {
  const head = data.subarray(0, 12).toString('latin1');
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (/^GIF8[79]a/.test(head)) return 'image/gif';
  if (/^RIFF....WEBP/s.test(head)) return 'image/webp';
  if (/^....ftyp(heic|heix|mif1)/s.test(head)) return 'image/heic';
  if (head.startsWith('%PDF-')) return 'application/pdf';
  if (data.includes(0)) return null;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return null;
  }
  return 'text/plain; charset=utf-8'; // HTML and SVG too: shown as text, never run
}

/** folderOf(projectId) -> the project's folder on this Mac, or null. `step` is for tests. */
export function createBrowse({ folderOf, git, home, step = () => {} }) {
  async function locate(project, rel = '') {
    if (typeof project !== 'string' || !/^[a-f0-9]{16}$/.test(project)) throw new Failure(400, 'Which project?');
    const parts = rel === '' ? [] : String(rel).split('/');
    // `.git` holds remotes and logins: it is not part of what can be looked at.
    if (rel.length > 2000 || rel.includes('\0') || parts.some((p) => p === '' || p === '.' || p === '..' || /^\.git$/i.test(p))) throw new Failure(400, 'That is not a path inside the project.');
    const folder = await folderOf(project);
    if (!folder) throw new Failure(404, 'That project is not on this Mac.');
    let root, real;
    try {
      root = fs.realpathSync.native(folder);
      real = fs.realpathSync.native(path.join(root, ...parts));
    } catch {
      throw gone();
    }
    const whole = fs.realpathSync.native(home);
    if (root === whole || whole.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) throw new Failure(403, 'That folder is too wide to browse.');
    // Any link on the way, inside or out, makes the two differ.
    if (real !== path.join(root, ...parts)) throw gone();
    return { root, target: real, parts };
  }

  /** What tells whether any folder on the way was swapped or changed meanwhile. */
  const chain = (root, parts) => [root, ...parts.map((_, i) => path.join(root, ...parts.slice(0, i + 1)))].map((p) => {
    const s = fs.lstatSync(p, { bigint: true });
    return `${s.ino}:${s.mtimeNs}:${s.ctimeNs}:${s.isDirectory()}`;
  }).join();

  async function listed(root, rel) {
    const spec = rel ? [`:(literal)${rel}/`] : [];
    const names = async (args) => {
      const r = await git.attempt(root, [...args, '--', ...spec], { readOnly: true });
      if (!r.ok) throw new Failure(409, 'Git could not read this project.');
      return r.stdout.split('\0').filter(Boolean);
    };
    const ignored = await names(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']);
    const status = await names(['status', '--porcelain', '-z', '--untracked-files=normal']);
    const changed = [];
    for (let i = 0; i < status.length; i++) {
      changed.push(status[i].slice(3));
      if (/^[RC]/.test(status[i])) i++; // the old name follows a rename
    }
    return { ignored, changed };
  }

  async function list({ project, path: rel = '', hidden: all = false }) {
    for (let turn = 0; ; turn++) {
      const { root, target, parts } = await locate(project, rel);
      let before, found;
      try {
        before = chain(root, parts);
        await step('listing');
        found = fs.readdirSync(target, { withFileTypes: true });
      } catch {
        throw gone();
      }
      const git_ = await listed(root, parts.join('/'));
      const at = (name) => [...parts, name].join('/');
      // A folder that is ignored as a whole takes everything under it with it.
      const left = (name, dir) => git_.ignored.some((i) => i === at(name) + (dir ? '/' : '') || (i.endsWith('/') && at(name).startsWith(i)));
      const wanted = found.filter((e) => (e.isFile() || e.isDirectory()) && !/^\.git$/i.test(e.name) && (all || (!hidden(e.name) && !left(e.name, e.isDirectory()))))
        .sort((a, b) => b.isDirectory() - a.isDirectory() || a.name.localeCompare(b.name));
      const entries = wanted.slice(0, MOST).flatMap((e) => {
        const s = fs.lstatSync(path.join(target, e.name), { throwIfNoEntry: false });
        if (!s || (!s.isFile() && !s.isDirectory())) return [];
        const dir = s.isDirectory();
        const changed = git_.changed.some((c) => c === at(e.name) || (dir && c.startsWith(`${at(e.name)}/`)) || (c.endsWith('/') && at(e.name).startsWith(c)));
        return [{ name: e.name, path: at(e.name), kind: dir ? 'folder' : 'file', size: dir ? 0 : s.size, at: Math.round(s.mtimeMs), ...(changed ? { changed: true } : {}) }];
      });
      let still = null;
      try {
        still = chain(root, parts);
      } catch {}
      if (still === before) return { path: parts.join('/'), entries, ...(wanted.length > MOST ? { truncated: true } : {}) };
      if (turn >= 2) throw new Failure(409, 'This folder is changing. Try again.');
    }
  }

  async function read({ project, path: rel = '' }) {
    const { target, parts } = await locate(project, rel);
    if (!parts.length) throw gone();
    const secret = () => new Failure(403, SECRETS, { code: 'secret_file' });
    await step('opening');
    let fd;
    try {
      // Non-blocking, so a pipe cannot hold the gateway.
      fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | NOFOLLOW);
    } catch {
      throw gone();
    }
    try {
      const s = fs.fstatSync(fd);
      let now = null;
      try {
        if (fs.realpathSync.native(target) === target) now = fs.lstatSync(target);
      } catch {}
      if (!s.isFile() || now?.ino !== s.ino || now?.dev !== s.dev) throw gone();
      if (secretPath(parts.join('/'))) throw secret();
      // A second name for the file may lie anywhere, a key folder included.
      if (s.nlink > 1) throw new Failure(403, 'This file is also linked from somewhere else. Open it on your Mac.');
      const tooBig = (size) => Object.assign(new Failure(413, `That file is ${(size / (1 << 20)).toFixed(1)} MB. Open it on your Mac.`), { size });
      if (s.size > MAX_BYTES) throw tooBig(s.size);
      const data = Buffer.alloc(MAX_BYTES + 1);
      let n = 0;
      for (let got; n < data.length && (got = fs.readSync(fd, data, n, data.length - n, n)) > 0; n += got);
      if (n > MAX_BYTES) throw tooBig(fs.fstatSync(fd).size);
      const bytes = Buffer.from(data.subarray(0, n));
      const type = typeOf(bytes);
      if (!type) throw new Failure(415, 'That kind of file cannot be shown here. Open it on your Mac.');
      if (type.startsWith('text/')) {
        const text = bytes.toString('utf8');
        if (WRITTEN.test(text) || text.split('\n').some((l) => secretIn(l))) throw secret();
      }
      return { data: bytes, type };
    } finally {
      fs.closeSync(fd);
    }
  }

  return { list, read };
}
