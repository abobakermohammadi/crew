// Names of a project's files and folders for "@" in a field: GET /v1/chat/files.
// Names only, inside the project's real folder, what git ignores stays out, links are never followed,
// secrets are never named, and at most 5000 are sent, recently changed first.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { secretPath } from './projects/browse.mjs';

export const MOST = 5000;
const LOOKED = 20_000; // paths whose times are read at most
const WALKED = 20_000; // entries looked at when git cannot answer
const LONG = 1024;
const GIT_BYTES = 8 << 20;
const GIT_WAIT = 4000;
const SKIP = new Set(['node_modules']);

const hidden = (name) => name.startsWith('.');
// A secret anywhere on the way: a folder named "token", a file named ".env", "id_rsa" and so on.
function secret(rel) {
  let at = '';
  for (const part of rel.split('/')) {
    at = at ? `${at}/${part}` : part;
    if (secretPath(at)) return true;
  }
  return false;
}
function usable(rel) {
  if (typeof rel !== 'string' || !rel.length || rel.length > LONG || rel.includes('\0') || rel.includes('\\')) return false;
  const parts = rel.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..' || hidden(p) || SKIP.has(p))) return false;
  return !secret(rel);
}
const tooWide = (root, home) => root === home || home.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// Tracked files and untracked files git does not ignore. A listing git does not allow falls back to a walk.
function gitFiles(root, env) {
  return new Promise((resolve) => {
    const args = ['-C', root, '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
      'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'];
    const safe = { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', LC_ALL: 'C' };
    execFile('git', args, { env: safe, timeout: GIT_WAIT, maxBuffer: GIT_BYTES, windowsHide: true },
      (error, stdout) => {
        // No git here: walk. Too long or too slow: what git had said so far, never a walk past .gitignore.
        if (error && (error.code === 128 || error.code === 'ENOENT')) return resolve(null);
        const names = String(stdout).split('\0');
        if (error) names.pop();
        resolve(names.filter(Boolean));
      });
  });
}

function readTimes(root, listed) {
  const files = [];
  const seen = new Set();
  for (const rel of listed) {
    if (files.length >= LOOKED) return { files, cut: true };
    if (!usable(rel) || seen.has(rel)) continue;
    seen.add(rel);
    let s;
    try {
      s = fs.lstatSync(path.join(root, ...rel.split('/')));
    } catch {
      continue;
    }
    // lstat: a link is not a file, so links are never followed or named.
    if (!s.isFile() || !Number.isFinite(s.mtimeMs)) continue;
    files.push({ rel, at: s.mtimeMs });
  }
  return { files, cut: false };
}

function walkFiles(root) {
  const files = [];
  const dirs = [''];
  let looked = 0;
  while (dirs.length && files.length < WALKED) {
    const rel = dirs.shift();
    let entries;
    try {
      entries = fs.readdirSync(rel ? path.join(root, ...rel.split('/')) : root, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (++looked > WALKED || files.length >= WALKED) break;
      if (e.isSymbolicLink() || hidden(e.name) || SKIP.has(e.name)) continue;
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (!usable(at)) continue;
      if (e.isDirectory()) {
        dirs.push(at);
        continue;
      }
      if (!e.isFile()) continue;
      let s;
      try {
        s = fs.lstatSync(path.join(root, ...at.split('/')));
      } catch {
        continue;
      }
      if (!s.isFile() || !Number.isFinite(s.mtimeMs)) continue;
      files.push({ rel: at, at: s.mtimeMs });
    }
  }
  return files;
}

// Files and the folders that hold them, newest first; a folder takes the time of its newest file.
function ranked(files) {
  const folders = new Map();
  for (const f of files) {
    const parts = f.rel.split('/');
    for (let i = 1; i < parts.length; i++) {
      const rel = parts.slice(0, i).join('/');
      const old = folders.get(rel);
      if (old === undefined || f.at > old) folders.set(rel, f.at);
    }
  }
  const rows = files.map((f) => ({ path: f.rel, kind: 'file', at: f.at }));
  for (const [rel, at] of folders) rows.push({ path: rel, kind: 'folder', at });
  return rows.sort((a, b) => b.at - a.at || (a.kind === b.kind ? 0 : a.kind === 'folder' ? -1 : 1)
    || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// No link anywhere on the way: the resolved path is the plain one. (root itself is already real.)
function reachable(root, rel) {
  const plain = path.join(root, ...rel.split('/'));
  try {
    return fs.realpathSync.native(plain) === plain;
  } catch {
    return false;
  }
}

export function createMentions({ home = os.homedir(), env = process.env } = {}) {
  let realHome = null;
  try {
    realHome = fs.realpathSync.native(home);
  } catch {}

  /** { names: [{ path, kind }] } — files and folders inside `folder`, newest first, at most 5000. */
  async function list({ folder } = {}) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) return { names: [] };
    let root, info;
    try {
      root = fs.realpathSync.native(folder);
      info = fs.statSync(root);
    } catch {
      return { names: [] };
    }
    if (!info.isDirectory() || root === path.parse(root).root) return { names: [] };
    if (realHome && tooWide(root, realHome)) return { names: [] };

    const listed = await gitFiles(root, env);
    let files, cut;
    if (listed) ({ files, cut } = readTimes(root, listed));
    else {
      files = walkFiles(root);
      cut = false;
    }
    const rows = ranked(files);
    const names = [];
    for (const row of rows) {
      if (names.length >= MOST) break;
      if (reachable(root, row.path)) names.push({ path: row.path, kind: row.kind });
    }
    const truncated = cut || rows.length > MOST;
    return { names, ...(truncated ? { truncated: true } : {}) };
  }

  return { list };
}
