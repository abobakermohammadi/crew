// Every git call Crew's projects engine makes goes through this file.
// execFile with argv only. A fixed list of subcommands. Two functions can push: an agent's work only ever
// goes to crew/<name>, and the owner's own "Share to my GitHub" click sends the current branch (share.mjs).
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from '../errors.mjs';

const BRANCH = /^crew\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONTRIB_BRANCH = /^(?:android|idea)\/[a-z0-9][a-z0-9-]{0,49}$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export const isCrewBranch = (b) => typeof b === 'string' && b.length <= 80 && BRANCH.test(b);
export const isContribBranch = (b) => typeof b === 'string' && CONTRIB_BRANCH.test(b);
export const isSha = (s) => typeof s === 'string' && SHA.test(s) && !/^0+$/.test(s);
export const shortHash = (s, n = 12) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, n);

/** crew/<short-task>-<id>. Only a-z, 0-9 and "-" survive from the text, whatever it holds. */
export function branchName(text, requestId) {
  const slug = String(text || '').normalize('NFKD').replace(/[^\x20-\x7e]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 32).replace(/-+$/, '');
  return `crew/${slug || 'task'}-${shortHash(requestId, 6)}`;
}

/** No prompts, no askpass windows, and nothing inherited that points git somewhere else. */
export function gitEnv(env) {
  const out = { ...env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_OBJECT_DIRECTORY', 'GIT_CONFIG_PARAMETERS']) delete out[k];
  return { ...out, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', LC_ALL: 'C' };
}

// Hooks are repo code; they never run for Crew. Signing could open a password window.
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false', '-c', 'gc.auto=0', '-c', 'submodule.recurse=false'];

// What each allowed subcommand may look like. Anything else (push, reset, stash, clean, rebase, checkout...) is refused.
const RULES = {
  status: () => true,
  // Only to learn which files git ignores.
  'ls-files': (a) => ['-z', '--others', '--ignored'].every((x) => a.includes(x)),
  'rev-parse': () => true,
  'ls-tree': () => true,
  'merge-base': () => true,
  log: (a) => !a.some((x) => x.startsWith('--output')),
  'symbolic-ref': (a) => a.filter((x) => !x.startsWith('-')).length === 1 && !a.includes('-d') && !a.includes('--delete'),
  // Only ever writes remote-tracking refs.
  fetch: (a) => !a.some((x) => ['-f', '--force', '--prune', '-p'].includes(x)) && a.filter((x) => x.includes(':')).every((x) => /^\+?refs\/heads\/[^:]+:refs\/remotes\/origin\/[^:]+$/.test(x)),
  add: (a) => a.join(' ') === '-A',
  commit: (a) => a.length === 2 && a[0] === '-m',
  'commit-tree': () => true,
  'write-tree': () => true,
  'read-tree': (a, o) => !!o.index, // only ever into a throwaway index
  'update-ref': (a) => a.length === 3 && a[0].startsWith('refs/heads/') && isCrewBranch(a[0].slice(11)) && isSha(a[1]) && (a[2] === '' || isSha(a[2])),
  merge: (a) => a.length === 2 && a[0] === '--ff-only' && isSha(a[1]),
  worktree: (a) => a[0] === 'list' || (a[0] === 'add' && !a.some((x) => ['-f', '--force', '-B'].includes(x))) ||
    (a[0] === 'remove' && a.length === 2 && !a[1].startsWith('-')), // git itself refuses unsaved work without --force
};

function exec(bin, argv, { cwd, env, timeout, maxBuffer }) {
  return new Promise((resolve) => {
    execFile(bin, argv, { cwd, env, timeout, maxBuffer, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr), timedOut: !!error?.killed, missing: error?.code === 'ENOENT' });
    });
  });
}

export const gitMissing = (platform = process.platform) =>
  `Git is not installed. Get it from https://git-scm.com${platform === 'win32' ? '/download/win' : ''} and try again.`;

/**
 * The line git's shell runs to ask `gh` for the sign-in. A Windows path goes with forward slashes, which that
 * shell and Windows both take; "$" and "`" are kept from being read as anything else.
 */
export function credentialHelper(gh) {
  if (gh.includes('"')) throw new Failure(403, 'That branch cannot be shared.');
  const file = /^([A-Za-z]:\\|\\\\)/.test(gh) ? gh.replace(/\\/g, '/') : gh;
  return `!"${file.replace(/[\\$`]/g, '\\$&')}" auth git-credential`;
}

export function createGit({ env = process.env, bin = 'git', onCall } = {}) {
  const base = gitEnv(env);

  /** {ok, stdout, stderr}. stderr may hold private URLs: never show it to anyone. */
  function attempt(cwd, args, { timeout = 30_000, maxBuffer = 8 << 20, index, readOnly } = {}) {
    const [sub, ...rest] = args;
    if (!Object.hasOwn(RULES, sub) || !RULES[sub](rest, { index })) throw new Error(`crew never runs "git ${sub}" like that`);
    onCall?.(cwd, args);
    const pre = readOnly ? ['--no-optional-locks', ...SAFE] : SAFE;
    return exec(bin, [...pre, ...args], { cwd, env: index ? { ...base, GIT_INDEX_FILE: index } : base, timeout, maxBuffer });
  }

  async function run(cwd, args, { fail = 'Git could not do that.', ...opts } = {}) {
    const r = await attempt(cwd, args, opts);
    if (!r.ok) throw new Failure(409, fail);
    return r.stdout.trim();
  }

  /**
   * THE ONLY PUSH IN CREW. One exact commit to one crew/ branch on origin.
   * No force, no delete, no other branch, no tags. A remote that moved on rejects it.
   */
  async function pushCrewBranch(cwd, sha, branch) {
    if (!isSha(sha) || !isCrewBranch(branch)) throw new Failure(403, 'Crew only ever pushes its own crew/ branches.');
    const refspec = `${sha}:refs/heads/${branch}`;
    onCall?.(cwd, ['push', 'origin', refspec]);
    const r = await exec(bin, [...SAFE, '-c', 'push.followTags=false', '-c', 'remote.origin.mirror=false',
      'push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', 'origin', refspec], { cwd, env: base, timeout: 180_000, maxBuffer: 1 << 20 });
    if (r.ok) return;
    if (/\[rejected\]|non-fast-forward|fetch first/.test(r.stdout + r.stderr)) throw new Failure(409, `${branch} on the remote has newer work. Nothing was overwritten.`);
    if (/Authentication failed|Permission denied \(publickey|terminal prompts disabled|could not read (Username|Password)|Permission to \S+ denied|error: 403/i.test(r.stderr)) throw new Failure(401, 'Git has no saved login that can push here. Sign in once in a terminal.');
    throw new Failure(502, r.timedOut ? 'The push took too long.' : 'The push did not go through. Is the network up?');
  }

  /** A folder Crew has just made itself gets its first commit (android.mjs). */
  async function newRepo(folder, message) {
    const go = (args) => exec(bin, [...SAFE, ...args], { cwd: folder, env: base, timeout: 60_000, maxBuffer: 1 << 20 });
    const must = async (args) => {
      if (!(await go(args)).ok) throw new Failure(500, 'Git could not set up the new folder.');
    };
    await must(['init', '-b', 'main']);
    await must(['add', '-A']);
    if (!(await go(['commit', '-m', message])).ok) await must(['-c', 'user.name=Crew', '-c', 'user.email=crew@localhost', 'commit', '-m', message]);
  }

  /** Is there a git to run at all? On a PC there may be none. */
  async function found(cwd) {
    return !(await exec(bin, ['--version'], { cwd, env: base, timeout: 30_000, maxBuffer: 1 << 16 })).missing;
  }

  async function originUrl(cwd) {
    const r = await exec(bin, [...SAFE, 'remote', 'get-url', 'origin'], { cwd, env: base, timeout: 30_000, maxBuffer: 1 << 16 });
    return r.ok ? r.stdout.trim() : null;
  }

  /**
   * The owner's "Share to my GitHub" and nothing else: the checked commit to the same branch on origin, no
   * force, no delete, no tags. The sign-in is asked from `gh` by git itself; Crew never sees it.
   */
  async function pushShared(cwd, sha, branch, gh) {
    if (!isSha(sha) || !/^(?![-/.])[^\s:~^?*\[\\]{1,200}$/.test(branch) || branch.includes('..')) throw new Failure(403, 'That branch cannot be shared.');
    const refspec = `${sha}:refs/heads/${branch}`;
    const helper = credentialHelper(gh);
    onCall?.(cwd, ['push', 'origin', refspec]);
    return exec(bin, [...SAFE, '-c', 'push.followTags=false', '-c', 'remote.origin.mirror=false', '-c', 'credential.helper=', '-c', `credential.helper=${helper}`,
      'push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', 'origin', refspec], { cwd, env: base, timeout: 300_000, maxBuffer: 1 << 20 });
  }

  /**
   * "Send it to Crew": pushes one exact commit to android/<name> or idea/<name> on the person's OWN fork.
   * Never force, never delete, never tags, and never the main Crew repository.
   */
  async function pushForkBranch(cwd, sha, branch, gh, forkUrl, upstream) {
    if (!isSha(sha) || !isContribBranch(branch)) throw new Failure(403, 'Only android/ or idea/ branches can be sent to Crew.');
    if (typeof forkUrl !== 'string' || !forkUrl || forkUrl.startsWith('-')) throw new Failure(403, 'Invalid fork repository.');
    const upUrl = upstream.includes('://') || path.isAbsolute(upstream) ? upstream : `https://github.com/${upstream}`;
    const forkKey = remoteKey(forkUrl);
    const upKey = remoteKey(upUrl);
    if (!forkKey || !upKey || forkKey === upKey) throw new Failure(403, 'Crew never pushes to the main Crew repository.');
    const refspec = `${sha}:refs/heads/${branch}`;
    const helper = gh ? credentialHelper(gh) : null;
    onCall?.(cwd, ['push', forkUrl, refspec]);
    return exec(bin, [...SAFE, '-c', 'push.followTags=false', '-c', 'remote.origin.mirror=false',
      ...(helper ? ['-c', 'credential.helper=', '-c', `credential.helper=${helper}`] : []),
      'push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', forkUrl, refspec], { cwd, env: base, timeout: 300_000, maxBuffer: 1 << 20 });
  }

  /** Fetches the current main branch into a throwaway staging folder for Android contributions. */
  async function fetchMain(folder, upstreamUrl, gh) {
    if (typeof upstreamUrl !== 'string' || !upstreamUrl || upstreamUrl.startsWith('-')) throw new Failure(403, 'Invalid upstream repository.');
    const helper = gh && /^https?:\/\//i.test(upstreamUrl) ? credentialHelper(gh) : null;
    const go = (args) => exec(bin, [...SAFE, ...(helper ? ['-c', 'credential.helper=', '-c', `credential.helper=${helper}`] : []), ...args],
      { cwd: folder, env: base, timeout: 120_000, maxBuffer: 4 << 20 });
    const must = async (args, msg) => {
      const r = await go(args);
      if (!r.ok) throw new Failure(409, msg);
      return r;
    };
    await must(['init', '-b', 'main'], 'Could not prepare a clean copy of Crew.');
    await must(['fetch', '--no-tags', '--recurse-submodules=no', upstreamUrl, 'refs/heads/main:refs/remotes/upstream/main'],
      'Could not read the current main branch of Crew.');
    await must(['update-ref', 'refs/heads/main', 'refs/remotes/upstream/main'], 'Could not set up the base branch.');
    await must(['read-tree', 'refs/heads/main'], 'Could not read the base files.');
    await must(['checkout-index', '-a'], 'Could not unpack the base files.');
  }

  /** Commits staged contribution files on top of the fetched main branch in a throwaway folder. */
  async function commitStage(folder, branch, message) {
    if (!isContribBranch(branch)) throw new Failure(403, 'Only android/ or idea/ branches can be sent to Crew.');
    const go = (args) => exec(bin, [...SAFE, ...args], { cwd: folder, env: base, timeout: 60_000, maxBuffer: 4 << 20 });
    const must = async (args, msg) => {
      const r = await go(args);
      if (!r.ok) throw new Failure(409, msg);
      return r;
    };
    await must(['add', '-A'], 'Could not stage the files.');
    const st = await go(['status', '--porcelain']);
    if (!st.ok || !st.stdout.trim()) throw new Failure(409, 'Nothing changed to send.');
    if (!(await go(['commit', '-m', message])).ok) {
      await must(['-c', 'user.name=Crew', '-c', 'user.email=crew@localhost', 'commit', '-m', message], 'Could not save the commit.');
    }
    const rev = await must(['rev-parse', 'HEAD'], 'Could not read the commit.');
    return rev.stdout.trim();
  }

  return { run, attempt, pushCrewBranch, pushForkBranch, fetchMain, commitStage, newRepo, originUrl, pushShared, found };
}

// ---- reading a repo without starting git ----

const readText = (f) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
};
export const realPath = (f) => {
  try {
    return fs.realpathSync.native(f);
  } catch {
    return path.resolve(f);
  }
};

/** The checkout that holds `dir`: {root, gitDir, commonDir, linked} or null. Never climbs to `stop` or above. */
export function findCheckout(dir, stop) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return null;
  const limit = stop ? realPath(stop) : null;
  for (let at = realPath(dir); at !== path.dirname(at) && at !== limit; at = path.dirname(at)) {
    const dot = path.join(at, '.git');
    let st;
    try {
      st = fs.statSync(dot);
    } catch {
      continue;
    }
    let gitDir = dot;
    if (st.isFile()) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dot));
      if (!m) return null;
      gitDir = path.resolve(at, m[1]);
    }
    const common = readText(path.join(gitDir, 'commondir')).trim();
    const commonDir = realPath(common ? path.resolve(gitDir, common) : gitDir);
    return { root: at, gitDir, commonDir, linked: !!common };
  }
  return null;
}

export const headBranch = (gitDir) => /^ref:\s*refs\/heads\/(.+?)\s*$/m.exec(readText(path.join(gitDir, 'HEAD')))?.[1] || null;

export function originUrl(commonDir) {
  let inOrigin = false;
  for (const line of readText(path.join(commonDir, 'config')).split('\n')) {
    const section = /^\s*\[(.*)\]/.exec(line);
    if (section) inOrigin = section[1].trim() === 'remote "origin"';
    else if (inOrigin) {
      const m = /^\s*url\s*=\s*(.+?)\s*$/.exec(line);
      if (m) return m[1].replace(/^"|"$/g, '');
    }
  }
  return null;
}

/** "host/owner/repo" for matching across machines. Never carries a user name, token, query or port. */
export function remoteKey(url) {
  if (typeof url !== 'string' || !url) return null;
  let host;
  let p;
  const scp = /^(?:[^@/:]+@)?([A-Za-z0-9._-]{2,}):(?!\/\/)([^\\]+)$/.exec(url);
  if (scp) [, host, p] = scp;
  else if (path.isAbsolute(url) || /^[A-Za-z]:[\\/]/.test(url)) [host, p] = ['file', url.replace(/\\/g, '/')];
  else {
    try {
      const u = new URL(url);
      if (!['https:', 'http:', 'ssh:', 'git:', 'file:'].includes(u.protocol)) return null;
      host = u.protocol === 'file:' ? 'file' : u.hostname;
      p = u.pathname;
    } catch {
      return null;
    }
  }
  p = p.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/^\/+/, '');
  if (!host || !p) return null;
  return `${host}/${p}`.toLowerCase();
}

/** A remote that is safe to show: built from the key, so nothing secret can be left in it. */
export const publicRemote = (key) => (!key || key.startsWith('file/') || key.startsWith('local:') ? undefined : `https://${key}`);
