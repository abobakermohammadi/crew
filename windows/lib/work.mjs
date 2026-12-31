// What an agent did in its folder: changed files (git, read only) and the things it made or sent.
// Paths stay on this Mac: the app gets names, relative paths and opaque ids.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { head, stat, tail } from './files.mjs';
import { identify } from './images.mjs';
import { cut, mask, plain } from './text.mjs';

const MAX_FILES = 100;
const FILE_LINES = 200;
const ALL_LINES = 1500;
const MAX_FILE = 20 * 1024 * 1024;
const TEXT_DIFF = 200 * 1024;
const SECRET = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p8|p12|keychain.*)|id_(rsa|ed25519|ecdsa).*|\.netrc|\.npmrc|credentials(\.json)?|.*token)$/i;
const PAGE = /\.(html?|svg|xhtml)$/i;
const TEXT = /\.(txt|md|json|csv|log|ya?ml|toml|xml|css|[cm]?[jt]sx?|py|rb|go|rs|swift|java|kt|c|h|cpp|sh|sql|diff|patch)$/i;
const inside = (root, file) => file === root || file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

/** The session's folder: what the gateway knows, else the one its transcript records. */
export function folderOf(info) {
  if (info.cwd) return info.cwd;
  if (!info.file) return null;
  for (const r of head(info.file, 64 * 1024)) {
    const cwd = r.cwd || r.payload?.cwd;
    if (typeof cwd === 'string') return cwd;
  }
  return null;
}

export function createWork({ home, env, uid = process.getuid?.() }) {
  const secret = crypto.randomBytes(32);
  const known = new Map(); // artifact id -> {file, agent, roots}

  // Read only: no hooks, no external diff or text filters, no index refresh.
  const git = (cwd, args) => new Promise((resolve) => {
    execFile('git', ['-C', cwd, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.quotepath=off', ...args],
      { env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' }, timeout: 15_000, maxBuffer: 4 << 20 },
      (error, out) => resolve(error ? null : String(out)));
  });

  /** A file's lines as a diff, with secrets hidden across the whole text (a key block spans lines). */
  function lines(pairs, room) {
    const masked = mask(plain(pairs.map((p) => p.text).join('\n'))).split('\n');
    return pairs.slice(0, room).map((p, i) => ({ sign: p.sign, text: cut(masked[i] ?? '', 300) }));
  }

  async function changes(cwd) {
    const root = cwd && (await git(cwd, ['rev-parse', '--show-toplevel']))?.trim();
    if (!root) return { files: [], why: 'Not a git folder.' };
    const born = (await git(root, ['rev-parse', '-q', '--verify', 'HEAD'])) !== null;
    const status = (await git(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'])) || '';
    const entries = status.split('\0').filter((e) => e.length > 3);
    const files = [];
    let left = ALL_LINES;
    let truncated = entries.length > MAX_FILES;
    for (const entry of entries.slice(0, MAX_FILES)) {
      const code = entry.slice(0, 2);
      const name = entry.slice(3);
      const full = path.join(root, name);
      const added = code === '??' || code.includes('A');
      const file = { path: cut(name, 300), status: code.includes('D') ? 'deleted' : added ? 'added' : 'modified', added: 0, removed: 0, diff: [] };
      files.push(file);
      if (SECRET.test(name)) {
        file.why = 'Hidden: it may hold secrets.';
        continue;
      }
      let pairs = [];
      if (code === '??' || !born) {
        let st = null;
        try {
          st = fs.lstatSync(full);
        } catch {}
        if (!st?.isFile() || st.size > TEXT_DIFF) {
          if (file.status !== 'deleted') file.why = 'Too big or not a plain file.';
          continue;
        }
        const data = fs.readFileSync(full);
        if (data.includes(0)) {
          file.why = 'Not text.';
          continue;
        }
        pairs = data.toString('utf8').replace(/\n$/, '').split('\n').map((text) => ({ sign: '+', text }));
      } else {
        const diff = await git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', 'HEAD', '--', name]);
        if (diff === null) {
          file.why = 'Too big to show.';
          continue;
        }
        const start = diff.indexOf('\n@@');
        if (start < 0 && /Binary files/.test(diff)) file.why = 'Not text.';
        pairs = start < 0 ? [] : diff.slice(start + 1).split('\n').filter((l) => /^[ +-]/.test(l)).map((l) => ({ sign: l[0], text: l.slice(1) }));
      }
      file.added = pairs.filter((p) => p.sign === '+').length;
      file.removed = pairs.filter((p) => p.sign === '-').length;
      file.diff = lines(pairs, Math.min(FILE_LINES, left));
      left -= file.diff.length;
      if (file.diff.length < pairs.length) (file.truncated = true), (truncated = true);
    }
    return { files, ...(truncated ? { truncated: true } : {}) };
  }

  // Where an agent's own things may live: its project (never the whole home folder) and Claude's scratch folders.
  function rootsFor(cwd) {
    const roots = [];
    const project = cwd && real(cwd);
    const whole = real(home);
    if (project && project !== path.parse(project).root && !(whole && inside(project, whole))) roots.push({ dir: project });
    const scratch = real(`/private/tmp/claude-${uid}`);
    if (scratch) roots.push({ dir: scratch, only: /\/(scratchpad|outputs)\// });
    return roots;
  }

  /** The real path of a file this agent may show, or null. */
  function allowed(file, roots) {
    if (!path.isAbsolute(file)) return null;
    const at = real(file);
    if (!at || SECRET.test(at) || /\/\.(ssh|aws|gnupg|config)\//.test(at)) return null;
    const ok = roots.some((r) => inside(r.dir, at) && at !== r.dir && (!r.only || r.only.test(at)));
    const st = ok ? stat(at) : null;
    return st?.isFile() && st.size <= MAX_FILE ? { at, st } : null;
  }

  // Files the transcript says were written or sent.
  function made(file) {
    const st = file && stat(file);
    if (!st) return [];
    const out = new Map();
    const failed = new Set();
    const records = tail(file, st.size, 2 * 1024 * 1024);
    for (const r of records) {
      for (const p of r.type === 'user' && Array.isArray(r.message?.content) ? r.message.content : []) if (p?.is_error) failed.add(p.tool_use_id);
    }
    for (const r of records) {
      const at = Date.parse(r.timestamp) || 0;
      if (r.type === 'assistant') {
        for (const p of Array.isArray(r.message?.content) ? r.message.content : []) {
          if (p?.type !== 'tool_use' || failed.has(p.id)) continue;
          const files = p.name === 'SendUserFile' ? p.input?.files : p.name === 'Write' || p.name === 'NotebookEdit' ? [p.input?.file_path || p.input?.notebook_path] : [];
          for (const f of Array.isArray(files) ? files : []) if (typeof f === 'string') out.set(f, at);
        }
      } else if (r.payload?.item?.type === 'FileChange' && r.payload.item.status !== 'failed') {
        for (const [f, c] of Object.entries(r.payload.item.changes || {})) if (!c.unified_diff) out.set(f, at);
      }
    }
    return [...out].map(([f, at]) => ({ file: f, at }));
  }

  const typeOf = (name, data) => {
    const picture = identify(data);
    if (picture) return { kind: 'image', type: picture.type };
    if (PAGE.test(name)) return { kind: 'page', type: 'application/octet-stream' }; // the gateway never renders one
    if (/\.pdf$/i.test(name)) return { kind: 'file', type: 'application/pdf' };
    if (TEXT.test(name)) return { kind: 'text', type: 'text/plain; charset=utf-8' };
    return { kind: 'file', type: 'application/octet-stream' };
  };
  const peek = (file) => {
    const b = Buffer.alloc(64);
    const fd = fs.openSync(file, 'r');
    try {
      return b.subarray(0, fs.readSync(fd, b, 0, 64, 0));
    } finally {
      fs.closeSync(fd);
    }
  };

  /** sources: the agent's transcript and its workers'. */
  function artifacts(agent, cwd, sources) {
    const roots = rootsFor(cwd);
    const seen = new Map();
    for (const source of sources) {
      for (const { file, at } of made(source)) {
        const ok = allowed(path.resolve(cwd || '/', file), roots);
        if (!ok) continue;
        const id = crypto.createHmac('sha256', secret).update(`${agent}\0${ok.at}`).digest('base64url').slice(0, 20);
        const name = path.basename(ok.at);
        seen.set(id, { id, name: cut(name, 120), ...typeOf(name, peek(ok.at)), size: ok.st.size, at: Math.round(at || ok.st.mtimeMs) });
        known.set(id, { file: ok.at, roots });
      }
    }
    for (const id of known.keys()) if (known.size > 2000) known.delete(id);
    return [...seen.values()].sort((a, b) => b.at - a.at).slice(0, 100);
  }

  function artifact(id) {
    const entry = known.get(String(id));
    // Checked again: a folder on the way may have become a link since the list was made.
    const ok = entry && allowed(entry.file, entry.roots);
    if (!ok || ok.at !== entry.file) throw new Failure(404, 'That file is not there any more.');
    const fd = fs.openSync(ok.at, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let data;
    try {
      data = fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const name = path.basename(ok.at);
    const { kind, type } = typeOf(name, data);
    if (kind === 'text') data = Buffer.from(mask(data.toString('utf8')));
    return { data, type, download: kind === 'page' || type === 'application/octet-stream' ? name : null };
  }

  /** A picture a step named, under the same rules as an artifact: {file, roots} or null. */
  function mayShow(file, cwd) {
    const roots = rootsFor(cwd);
    const ok = allowed(file, roots);
    return ok ? { file: ok.at, roots, mtime: ok.st.mtimeMs } : null;
  }
  const stillMay = ({ file, roots }) => allowed(file, roots)?.at === file;

  return { changes, artifacts, artifact, mayShow, stillMay };
}
