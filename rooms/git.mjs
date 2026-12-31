// Git for rooms. Only worktrees and branches named crew/room-<id>...; never reset, checkout, stash or
// clean, and never --force. In the owner's repo only refs under crew/room- are written. ONE function
// pushes, only a crew/room-…-task branch, and only places.mjs calls it, after the owner's yes.
// Worktrees are always addressed with --git-dir and --work-tree, so a worker that rewrites the
// worktree's ".git" file cannot point us at a config of its own making.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fillWorktree } from '../gateway/projects/clone.mjs';
import { gitEnv, remoteKey } from '../gateway/projects/git.mjs';

const BRANCH = /^crew\/room-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TASK_BRANCH = /^crew\/room-[a-z0-9]+(?:-[a-z0-9]+)+$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false', '-c', 'gc.auto=0',
  '-c', 'submodule.recurse=false', '-c', 'diff.ignoreSubmodules=all', '-c', 'user.name=Crew', '-c', 'user.email=crew@localhost'];

const must = (ok, what) => {
  if (!ok) throw new Error(`crew rooms refused: ${what}`);
};
const real = (f) => {
  try {
    return fs.realpathSync(f);
  } catch {
    return path.resolve(f);
  }
};

export function createRoomGit({ env = process.env, bin = 'git' } = {}) {
  const base = gitEnv(env);
  const attempt = (cwd, args) => new Promise((resolve) => {
    execFile(bin, [...SAFE, ...args], { cwd, env: base, timeout: 120_000, maxBuffer: 16 << 20 }, (error, stdout, stderr) => resolve({ ok: !error, out: String(stdout), stdout: String(stdout), err: String(stderr) }));
  });
  async function run(cwd, args) {
    const r = await attempt(cwd, args);
    if (!r.ok) throw new Error(`git ${args.find((a) => !a.startsWith('-') && !a.includes('=')) || ''} did not work: ${r.err.trim().split('\n').at(-1)?.slice(0, 160)}`);
    return r.out.trim();
  }
  const at = (wt) => [`--git-dir=${wt.gitDir}`, `--work-tree=${wt.dir}`];
  const tip = async (repo, branch) => {
    const r = await attempt(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
    return r.ok ? r.out.trim() : null;
  };
  const checkedOut = async (repo) =>
    (await run(repo, ['worktree', 'list', '--porcelain'])).split('\n\n').map((block) => ({
      dir: /^worktree (.+)$/m.exec(block)?.[1],
      branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1],
    }));

  const isAncestor = async (repo, a, b) => SHA.test(a) && SHA.test(b) && (await attempt(repo, ['merge-base', '--is-ancestor', a, b])).ok;

  // Two `worktree add` or `remove` at once in one repository can trip over each other's locks.
  const turns = new Map();
  const inTurn = (repo, fn) => {
    const next = (turns.get(repo) || Promise.resolve()).then(fn, fn);
    turns.set(repo, next.catch(() => {}));
    return next;
  };

  const api = {
    attempt, // for the secret scan, which only reads
    isAncestor,
    /** `own`: the commits of `sha` that are not on origin. `base`: the newest one under them that is. */
    async unpushed(repo, sha) {
      must(SHA.test(sha), 'rev-list');
      await attempt(repo, ['fetch', '--no-tags', '--recurse-submodules=no', 'origin', '+refs/heads/*:refs/remotes/origin/*']); // offline: what was last seen
      const lines = (await run(repo, ['rev-list', '--topo-order', '--boundary', sha, '--not', '--remotes=origin'])).split('\n').filter(Boolean);
      const own = lines.filter((l) => !l.startsWith('-'));
      return { own, base: own.length ? lines.find((l) => l.startsWith('-'))?.slice(1) || null : sha };
    },
    /** A file as it is in a commit, or null when it is not there. */
    async show(repo, sha, file) {
      must(SHA.test(sha), 'show');
      const r = await attempt(repo, ['cat-file', 'blob', `${sha}:${file}`]);
      return r.ok ? r.out : null;
    },
    /** [[status, path]], with a rename as the old path gone and the new one added. */
    async changes(repo, from, to) {
      must(SHA.test(from) && SHA.test(to), 'diff');
      const parts = (await run(repo, ['diff', '--name-status', '--no-renames', '--no-ext-diff', '-z', from, to])).split('\0');
      const out = [];
      for (let i = 0; i + 1 < parts.length; i += 2) out.push([parts[i], parts[i + 1]]);
      return out;
    },
    async deletedFiles(repo, from, to) {
      must(SHA.test(from) && SHA.test(to), 'diff');
      return (await run(repo, ['diff', '--name-only', '--diff-filter=D', '-M', '--no-ext-diff', from, to])).split('\n').filter(Boolean);
    },
    async changedFiles(repo, from, to) {
      must(SHA.test(from) && SHA.test(to), 'diff');
      return (await run(repo, ['diff', '--name-only', '--no-ext-diff', from, to])).split('\n').filter(Boolean);
    },
    subject: (repo, sha) => (must(SHA.test(sha), 'log'), run(repo, ['log', '-1', '--format=%s', sha])),
    /** Both what "origin" fetches from and every place it pushes to are the one named repo. */
    async remoteIs(repo, key) {
      const urls = [];
      for (const args of [['remote', 'get-url', '--all', 'origin'], ['remote', 'get-url', '--push', '--all', 'origin']]) {
        const r = await attempt(repo, args);
        if (!r.ok) return false;
        urls.push(...r.out.split('\n').filter(Boolean));
      }
      return urls.length > 0 && urls.every((u) => remoteKey(u) === key);
    },
    /** One commit to one task branch on origin. No force, no delete, no tags: a remote that moved on rejects it. */
    async push(repo, sha, branch) {
      must(SHA.test(sha) && TASK_BRANCH.test(branch), 'push');
      await run(repo, ['-c', 'push.followTags=false', '-c', 'remote.origin.mirror=false', 'push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', 'origin', `${sha}:refs/heads/${branch}`]);
    },
    /** The task branch as it is on origin now, or null. Only a remote-tracking ref is written. */
    async fetch(repo, branch) {
      must(TASK_BRANCH.test(branch), 'fetch');
      const ref = `refs/remotes/origin/${branch}`;
      if (!(await attempt(repo, ['fetch', '--no-tags', '--recurse-submodules=no', 'origin', `+refs/heads/${branch}:${ref}`])).ok) return null;
      const r = await attempt(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      return r.ok ? r.out.trim() : null;
    },
    head: async (repo) => run(repo, ['rev-parse', '--verify', 'HEAD^{commit}']),
    tip,
    /** Makes the branch at `sha` if it is not there yet; returns where it points. */
    async ensureBranch(repo, branch, sha) {
      must(BRANCH.test(branch) && SHA.test(sha), 'branch');
      const have = await tip(repo, branch);
      if (have) return have;
      await run(repo, ['update-ref', `refs/heads/${branch}`, sha, '']);
      return sha;
    },
    /** Safe to call again after a crash. Returns {dir, gitDir, branch}. */
    async addWorktree(repo, dir, branch, from) {
      must(BRANCH.test(branch) && SHA.test(from) && path.isAbsolute(dir), 'worktree');
      const found = (await checkedOut(repo)).find((w) => w.dir && real(w.dir) === real(dir));
      if (!found || !fs.existsSync(path.join(dir, '.git'))) {
        if (fs.existsSync(dir)) fs.renameSync(dir, `${dir}.broken-${Date.now()}`); // half made: kept, not deleted
        if (found) await attempt(repo, ['worktree', 'remove', dir]);
        fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
        await run(repo, ['worktree', 'add', '--no-checkout', ...((await tip(repo, branch)) ? [dir, branch] : ['-b', branch, dir, from])]);
        // Files and node_modules come as clones from the main checkout: no disk, no install.
        await fillWorktree({ main: real(repo), dir: real(dir), env });
      } else must(found.branch === branch, 'that folder holds another branch');
      const gitDir = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(dir, '.git'), 'utf8'))?.[1];
      must(gitDir, 'no git dir');
      return { dir, gitDir: path.resolve(dir, gitDir), branch };
    },
    /** Commits everything in a room worktree; returns its head either way. */
    async commitAll(wt, message) {
      must((await run(wt.dir, [...at(wt), 'symbolic-ref', 'HEAD'])) === `refs/heads/${wt.branch}` && BRANCH.test(wt.branch), 'the worktree left its branch');
      await run(wt.dir, [...at(wt), 'add', '-A']);
      if (!(await attempt(wt.dir, [...at(wt), 'diff', '--cached', '--quiet', '--no-ext-diff'])).ok) {
        await run(wt.dir, [...at(wt), 'commit', '--no-verify', '-m', String(message).slice(0, 200) || 'room work']);
      }
      return run(wt.dir, [...at(wt), 'rev-parse', 'HEAD']);
    },
    /** false = it clashes; nothing is left half merged. */
    async merge(wt, sha) {
      must(SHA.test(sha) && BRANCH.test(wt.branch) && (await run(wt.dir, [...at(wt), 'symbolic-ref', 'HEAD'])) === `refs/heads/${wt.branch}`, 'merge');
      await attempt(wt.dir, [...at(wt), 'merge', '--abort']); // left over from a crash
      const r = await attempt(wt.dir, [...at(wt), 'merge', '--no-edit', '--no-verify', sha]);
      if (!r.ok) await attempt(wt.dir, [...at(wt), 'merge', '--abort']);
      return r.ok;
    },
    headOf: (wt) => run(wt.dir, [...at(wt), 'rev-parse', 'HEAD']),
    async diff(repo, from, to, limit = 12_000) {
      must(SHA.test(from) && SHA.test(to), 'diff');
      const args = ['diff', '--no-ext-diff', '--no-textconv'];
      const stat = await run(repo, [...args, '--shortstat', from, to]);
      const patch = await run(repo, [...args, '--stat', '--patch', from, to]);
      return { stat, patch: patch.length > limit ? `${patch.slice(0, limit)}\n[cut]` : patch };
    },
    /** Moves a room branch from `from` to `to`. false when somebody has it checked out or it moved. */
    async advance(repo, branch, to, from) {
      must(BRANCH.test(branch) && SHA.test(to) && SHA.test(from), 'advance');
      const have = await tip(repo, branch);
      if (have === to) return true;
      if (have !== from || (await checkedOut(repo)).some((w) => w.branch === branch)) return false;
      return (await attempt(repo, ['update-ref', `refs/heads/${branch}`, to, from])).ok;
    },
    /** false = it holds unsaved work, so it stays. */
    async removeWorktree(repo, wt) {
      if (!fs.existsSync(wt.dir)) return true;
      return (await attempt(repo, ['worktree', 'remove', wt.dir])).ok;
    },
  };
  const { addWorktree, removeWorktree } = api;
  api.addWorktree = (repo, ...rest) => inTurn(repo, () => addWorktree(repo, ...rest));
  api.removeWorktree = (repo, wt) => inTurn(repo, () => removeWorktree(repo, wt));
  return api;
}
