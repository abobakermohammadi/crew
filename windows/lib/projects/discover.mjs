// Finding projects, cheaply: the filesystem tells which checkouts are one repo, and each repo gets at most
// one `git status` per 30 s, only when somebody asks. No timers, no watchers, no fetch.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findCheckout, headBranch, originUrl, remoteKey, shortHash } from './git.mjs';
import { slowRun } from '../slow.mjs';

const STATUS_MS = 30_000;
const RECENT = 14 * 86_400_000;

const list = (d) => {
  try {
    return fs.readdirSync(d, { withFileTypes: true });
  } catch {
    return [];
  }
};
const mtime = (f) => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};

/** The folder a Claude or Codex transcript was working in. Only that field is taken. */
export function cwdFromTranscript(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(32 * 1024);
    const text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
    const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(text);
    return m ? JSON.parse(m[1]) : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** The model (and effort, where recorded) a session last ran with: {model?, effort?}. */
export function choiceFromTranscript(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, 64 * 1024));
    const text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, size - buf.length));
    const last = (re) => [...text.matchAll(re)].at(-1)?.[1];
    const model = last(/"model":"([A-Za-z0-9._:\/\[\]-]{1,80})"/g);
    const effort = last(/"(?:reasoning_effort|effort)":"([a-z]{2,16})"/g);
    return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  } catch {
    return {};
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Folders of recent sessions on this machine, newest first. */
export function recentFolders(home, cache = new Map()) {
  const out = [];
  const since = Date.now() - RECENT;
  const take = (file) => {
    const at = mtime(file);
    if (at < since) return;
    if (!cache.get(file)) cache.set(file, cwdFromTranscript(file));
    if (cache.get(file)) out.push({ cwd: cache.get(file), at });
  };
  const claude = path.join(home, '.claude', 'projects');
  for (const d of list(claude)) {
    if (!d.isDirectory()) continue;
    const dir = path.join(claude, d.name);
    const files = list(dir).filter((f) => f.name.endsWith('.jsonl')).map((f) => path.join(dir, f.name));
    if (files.length) take(files.reduce((a, b) => (mtime(b) > mtime(a) ? b : a)));
  }
  const codex = path.join(home, '.codex', 'sessions');
  for (let day = 0; day < 14; day++) {
    const [y, m, d] = new Date(Date.now() - day * 86_400_000).toISOString().slice(0, 10).split('-');
    for (const f of list(path.join(codex, y, m, d)).slice(-20)) take(path.join(codex, y, m, d, f.name));
  }
  if (cache.size > 2000) cache.clear();
  return out.sort((a, b) => b.at - a.at);
}

export function parseStatus(text) {
  const out = { dirty: 0, ahead: 0, behind: 0 };
  for (const line of text.split('\n')) {
    if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) [out.ahead, out.behind] = [Number(m[1]), Number(m[2])];
    } else if (line && !line.startsWith('#')) out.dirty++;
  }
  return out;
}

const output = (bin, args) => new Promise((resolve) => execFile(bin, args, { timeout: 3000, windowsHide: true }, (e, out) => resolve(e ? '' : String(out))));

let lastCpu = null;
function cpuPercent() {
  const now = os.cpus().reduce((s, c) => {
    const all = Object.values(c.times).reduce((a, b) => a + b, 0);
    return { busy: s.busy + all - c.times.idle, all: s.all + all };
  }, { busy: 0, all: 0 });
  const prev = lastCpu;
  lastCpu = now;
  if (!prev || now.all === prev.all) return Math.min(100, Math.round((os.loadavg()[0] / os.cpus().length) * 100));
  return Math.round(((now.busy - prev.busy) / (now.all - prev.all)) * 100);
}

export const diskFree = async (dir) => {
  const s = await fs.promises.statfs(dir);
  return s.bavail * s.bsize;
};

/** {cpu %, mem % used, diskFree bytes, battery %?} */
export async function machineStats(home) {
  const out = { cpu: cpuPercent(), mem: Math.round((1 - os.freemem() / os.totalmem()) * 100), diskFree: await diskFree(home).catch(() => undefined) };
  if (process.platform === 'darwin') {
    const [vm, batt] = await Promise.all([output('/usr/bin/vm_stat', []), output('/usr/bin/pmset', ['-g', 'batt'])]);
    const page = Number(/page size of (\d+)/.exec(vm)?.[1]);
    const pages = (n) => Number(new RegExp(`${n}:\\s+(\\d+)`).exec(vm)?.[1] || 0);
    if (page) out.mem = Math.round(((pages('Pages active') + pages('Pages wired down') + pages('Pages occupied by compressor')) * page * 100) / os.totalmem());
    const b = /(\d+)%/.exec(batt);
    if (b) out.battery = Number(b[1]);
  }
  return out;
}

/**
 * repos(sessions) -> [{key, name, remoteKey, main, commonDir, checkouts, sessions, at, branch, dirty, ahead, behind}]
 * sessions: {id, cwd, at}. `key` is the remote key, or local:<hash> without one.
 */
export function createDiscovery({ home, git, extraFolders = async () => [], roots }) {
  const cwdCache = new Map();
  const status = new Map(); // checkout root -> what git last said
  const lastRun = new Map(); // common dir -> when git last ran there
  let extras = { at: 0, value: [] };
  const scanRoots = roots || [path.join(home, 'Work', 'Active')];

  async function folders() {
    if (Date.now() - extras.at > 5 * 60_000) extras = { at: Date.now(), value: await extraFolders().catch(() => []) };
    const under = scanRoots.flatMap((r) => list(r).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => path.join(r, d.name)));
    return [...under, ...extras.value, ...recentFolders(home, cwdCache).map((r) => r.cwd)];
  }

  async function find(sessions = []) {
    const repos = new Map(); // common dir -> repo
    const add = (dir, session) => {
      const c = findCheckout(dir, home);
      if (!c) return;
      let repo = repos.get(c.commonDir);
      if (!repo) {
        const rk = remoteKey(originUrl(c.commonDir));
        const main = path.basename(c.commonDir) === '.git' ? path.dirname(c.commonDir) : c.commonDir;
        repo = {
          commonDir: c.commonDir, main, remoteKey: rk, key: rk || `local:${shortHash(c.commonDir)}`,
          name: path.basename(rk || main), checkouts: new Map(), sessions: [],
        };
        repos.set(c.commonDir, repo);
      }
      if (!repo.checkouts.has(c.root)) repo.checkouts.set(c.root, { ...c, at: mtime(path.join(c.gitDir, 'logs', 'HEAD')), sessionAt: 0 });
      if (session) {
        const co = repo.checkouts.get(c.root);
        co.sessionAt = Math.max(co.sessionAt, session.at || 0);
        repo.sessions.push({ id: session.id, root: c.root, at: session.at || 0 });
      }
    };
    for (const dir of await folders()) add(dir);
    for (const s of sessions) if (s.cwd) add(s.cwd, s);
    return [...repos.values()];
  }

  const primaryOf = (repo) => [...repo.checkouts.values()].sort((a, b) => b.sessionAt - a.sessionAt || Number(a.linked) - Number(b.linked) || b.at - a.at)[0];

  // The row from what is known now: git is never asked here. The status is the last one git said.
  function rowOf(repo) {
    const all = [...repo.checkouts.values()];
    const primary = primaryOf(repo);
    const got = status.get(primary.root);
    return {
      ...repo, at: Math.round(Math.max(...all.map((c) => Math.max(c.at, c.sessionAt)))),
      branch: headBranch(primary.gitDir), dirty: got?.dirty ?? null, ahead: got?.ahead ?? 0, behind: got?.behind ?? 0,
    };
  }

  // Asks git for a repo's status when it is stale. Behind the answer, never inside a request.
  async function refreshOne(repo) {
    const primary = primaryOf(repo);
    const now = Date.now();
    if (now - (lastRun.get(repo.commonDir) || 0) < STATUS_MS) return;
    lastRun.set(repo.commonDir, now);
    const r = await git.attempt(primary.root, ['status', '--porcelain=v2', '--branch'], { readOnly: true, timeout: 10_000 });
    if (r.ok) status.set(primary.root, parseStatus(r.stdout));
  }

  let looking = null;
  // Three at a time: an 8 GB machine full of agents should barely notice. One round at a time.
  function refreshAll(found) {
    const stale = found.filter((r) => Date.now() - (lastRun.get(r.commonDir) || 0) >= STATUS_MS);
    if (!stale.length) return looking;
    looking ??= (async () => {
      let next = 0;
      await Promise.all(Array.from({ length: 3 }, async () => {
        while (next < stale.length) {
          const repo = stale[next++];
          await slowRun(() => refreshOne(repo), { limit: 10_000 }).catch(() => {});
        }
      }));
    })().finally(() => (looking = null));
    return looking;
  }

  return {
    find,
    looking: () => !!looking,
    async repos(sessions) {
      const found = await find(sessions);
      void refreshAll(found);
      return found.map(rowOf).sort((a, b) => b.at - a.at);
    },
    /** This machine's repo for a key: the one used most lately if there are several clones. */
    async byKey(key, sessions) {
      const newest = (r) => Math.max(...[...r.checkouts.values()].map((c) => Math.max(c.at, c.sessionAt)));
      return (await find(sessions)).filter((r) => r.key === key).sort((a, b) => newest(b) - newest(a))[0] || null;
    },
    forget: () => (status.clear(), lastRun.clear()),
  };
}
