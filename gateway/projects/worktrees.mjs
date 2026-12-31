// The worktrees Crew made: how big they are, and removing the ones that hold nothing that could be lost.
import fs from 'node:fs';
import path from 'node:path';
import { recentFolders } from './discover.mjs';
import { findCheckout, headBranch, isCrewBranch, realPath } from './git.mjs';
import { createStore } from './store.mjs';

const SIZE_MS = 10 * 60_000;
const MAX_ENTRIES = 100_000;
const LIVE = new Set(['working', 'waiting', 'done']);
// Ignored files that a build or install brings back. Any other ignored file keeps the worktree.
const REBUILDABLE = new Set(['node_modules', '.build', 'build', 'dist', 'target', '.next', '.turbo', '__pycache__', 'DerivedData', '.venv', 'Pods', '.gradle', 'coverage', '.DS_Store']);

export const isInside = (child, parent, P = path) => {
  const rel = P.relative(parent, child);
  return !rel || (rel !== '..' && !rel.startsWith(`..${P.sep}`) && !P.isAbsolute(rel));
};

export const onlyRebuildable = (porcelain) => porcelain.split('\n').filter((l) => l.startsWith('!! '))
  .every((l) => l.slice(3).replace(/^"|"$/g, '').split('/').some((part) => REBUILDABLE.has(part)));

/** Bytes on disk, links not followed. Stops counting after many files, so it stays cheap. */
export async function folderBytes(dir) {
  let bytes = 0;
  let seen = 0;
  const todo = [dir];
  while (todo.length && seen < MAX_ENTRIES) {
    const at = todo.pop();
    const entries = await fs.promises.readdir(at, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (++seen >= MAX_ENTRIES) break;
      const full = path.join(at, e.name);
      if (e.isDirectory()) todo.push(full);
      else bytes += (await fs.promises.lstat(full).catch(() => null))?.size || 0;
    }
  }
  return bytes;
}

export function createWorktrees({ home, root, file, git, sessions }) {
  const made = createStore(file, { max: 500 });
  const sizes = new Map(); // dir -> {at, bytes}

  /** [{dir, commonDir}] of every worktree Crew made that is still there. */
  function all() {
    const dirs = new Set(made.entries().map(([dir]) => dir));
    for (const repo of fs.existsSync(root) ? fs.readdirSync(root) : []) {
      try {
        for (const d of fs.readdirSync(path.join(root, repo))) dirs.add(path.join(root, repo, d));
      } catch {}
    }
    return [...dirs].filter((d) => fs.existsSync(d)).map((d) => ({ dir: realPath(d), c: findCheckout(d, home) }))
      .filter((w) => w.c?.linked && realPath(w.c.root) === w.dir).map((w) => ({ dir: w.dir, commonDir: w.c.commonDir, gitDir: w.c.gitDir }));
  }

  async function size(dir) {
    const old = sizes.get(dir);
    if (old && Date.now() - old.at < SIZE_MS) return old.bytes;
    const bytes = await folderBytes(dir);
    sizes.set(dir, { at: Date.now(), bytes });
    return bytes;
  }

  async function inUse(dir) {
    const real = (p) => isInside(realPath(p), dir);
    if ((await sessions()).some((s) => s.cwd && (s.state === undefined || LIVE.has(s.state)) && real(s.cwd))) return true;
    return recentFolders(home).some((r) => Date.now() - r.at < 30 * 60_000 && real(r.cwd));
  }

  async function why(w, main) {
    const branch = headBranch(w.gitDir);
    if (!isCrewBranch(branch)) return 'it is not on a crew/ branch';
    if (await inUse(w.dir)) return 'an agent is using it';
    const status = await git.attempt(w.dir, ['status', '--porcelain', '--untracked-files=all', '--ignored=matching'], { readOnly: true, timeout: 60_000 });
    if (!status.ok) return 'git could not read it';
    if (status.stdout.split('\n').some((l) => l && !l.startsWith('!! '))) return 'it has unsaved work';
    if (!onlyRebuildable(status.stdout)) return 'it has ignored files that a build would not bring back';
    // Asked now, not remembered: the branch must be on the remote and hold this commit.
    const fetched = await git.attempt(main, ['fetch', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { timeout: 60_000 });
    if (!fetched.ok) return 'its branch is not on the remote';
    if (!(await git.attempt(w.dir, ['merge-base', '--is-ancestor', 'HEAD', `refs/remotes/origin/${branch}`])).ok) return 'it has commits that are not pushed';
    return null;
  }

  return {
    record: (dir) => made.set(realPath(dir), { at: Date.now() }),
    all,
    async sizeOf(commonDir) {
      const mine = all().filter((w) => w.commonDir === commonDir);
      let bytes = 0;
      for (const w of mine) bytes += await size(w.dir);
      return { count: mine.length, bytes };
    },
    /** {removed, freed, kept:[{branch, why}]}. Never forced, and branches are never deleted. */
    async clean(repo) {
      const out = { removed: 0, freed: 0, kept: [] };
      for (const w of all().filter((x) => x.commonDir === repo.commonDir)) {
        let reason = await why(w, repo.main);
        const branch = headBranch(w.gitDir);
        if (!reason) {
          const bytes = await folderBytes(w.dir);
          const r = await git.attempt(repo.main, ['worktree', 'remove', w.dir], { timeout: 120_000 });
          if (r.ok) {
            out.removed++;
            out.freed += bytes;
            sizes.delete(w.dir);
            continue;
          }
          reason = 'git would not remove it';
        }
        out.kept.push({ branch: String(branch || 'no branch').slice(0, 80), why: reason });
      }
      return out;
    },
  };
}
