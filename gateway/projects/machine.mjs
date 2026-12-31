// What one machine can do for the projects screen: a fixed list of commands with typed fields, nothing else.
// The Mac gateway calls it directly; the Windows helper calls the same run(). No paths go in or out.
import { createAccounts, validAccount } from './accounts.mjs';
import { defaultMode, MODES } from './modes.mjs';
import { envAllowed, fillWorktree } from './clone.mjs';
import { createRuns } from './runs.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Failure } from '../errors.mjs';
import { createDiscovery, diskFree, machineStats } from './discover.mjs';
import { branchName, createGit, findCheckout, headBranch, isCrewBranch, isSha, realPath, shortHash } from './git.mjs';
import { choiceArgs, createHarnesses, harnessOf, HARNESSES, pick, publicHarnesses } from './harnesses.mjs';
import { createLauncher } from './launch.mjs';
import { scanOutgoing } from './scan.mjs';
import { createStore } from './store.mjs';
import { createWorktrees } from './worktrees.mjs';

// A worktree shares the history, so it needs only the files themselves.
export const MIN_FREE = 1024 ** 3;
const NO_LOGINS = { has: () => false, pick: () => undefined, fixed: () => null, follow: () => undefined, record: () => {}, wrap: (accounts) => accounts };

const text = (max) => (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const flag = (v) => typeof v === 'boolean';
const TYPES = {
  mode: (v) => /^[a-z]{2,8}$/.test(v),
  confirmFull: (v) => typeof v === 'boolean',
  account: validAccount,
  project: (v) => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(v),
  repo: (v) => typeof v === 'string' && v.length <= 300 && /^(local:[0-9a-f]{12}|[a-z0-9._~-]+(\/[^\s\\:?#@]+)+)$/.test(v) && !v.split('/').some((p) => p === '..' || p === '.'),
  harness: (v) => HARNESSES.some((h) => h.id === v),
  // Shape only; the value must also be in the harness list.
  model: (v) => typeof v === 'string' && /^(?!-)[A-Za-z0-9._:/\[\]-]{1,80}$/.test(v),
  effort: (v) => typeof v === 'string' && /^[a-z]{2,16}$/.test(v),
  session: (v) => typeof v === 'string' && /^(?!-)[A-Za-z0-9_.:-]{1,128}$/.test(v),
  requestId: (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v),
  task: text(4000),
  note: text(8000),
  title: (v) => typeof v === 'string' && v.length <= 200,
  branch: isCrewBranch,
  head: isSha,
  expectRepo: (v) => TYPES.repo(v),
  expectBranch: isCrewBranch,
  base: isSha,
  cloud: flag,
  includeUnsaved: flag,
  local: flag, // the next harness runs on this same machine: nothing needs to travel
  scope: (v) => ['message', 'chat', 'project'].includes(v),
};
/** name -> its fields. A "?" marks an optional one. */
export const COMMANDS = {
  'project-scan': [],
  'project-cleanup': ['repo'],
  'session-config': ['session', 'scope', 'model?', 'effort?', 'mode?', 'confirmFull?'],
  'session-start': ['repo', 'harness', 'model?', 'effort?', 'task', 'requestId', 'cloud?', 'account?', 'project?', 'mode?', 'confirmFull?'],
  'session-save': ['session', 'requestId', 'title?', 'includeUnsaved?', 'local?', 'expectRepo?', 'expectBranch?', 'base?'],
  'session-open': ['repo', 'branch', 'head', 'harness', 'model?', 'effort?', 'note', 'requestId', 'cloud?', 'local?', 'account?', 'project?', 'mode?', 'confirmFull?'],
};

export function checkFields(command, fields = {}) {
  if (!Object.hasOwn(COMMANDS, command)) throw new Failure(400, 'This machine does not do that.');
  const spec = COMMANDS[command];
  const known = new Set(spec.map((f) => f.replace('?', '')));
  for (const k of Object.keys(fields)) if (!known.has(k)) throw new Failure(400, `Unknown field for ${command}.`);
  for (const f of spec) {
    const name = f.replace('?', '');
    if (fields[name] === undefined && f.endsWith('?')) continue;
    if (!TYPES[name](fields[name])) throw new Failure(400, `The ${name} is missing or not usable.`);
  }
}

const clean = (s) => s.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');

/** sessions: async () => [{id, cwd, at, title?, state?, tool?, model?}] for the agents on THIS machine. */
export function createMachine({
  live,
  home = os.homedir(), env = process.env, dir, sessions = async () => [], resolveCli, roots, ownLogins,
  minFree = MIN_FREE, free = diskFree, gitOptions, launch: launchOptions,
  // Orca starts agents with its own permission setting (often full access), so it is used only if asked for.
  orcaStarts = env.CREW_ORCA_LAUNCH === '1',
}) {
  const git = createGit({ env, ...gitOptions });
  const runs = createRuns(path.join(dir, 'projects', 'runs'));
  const launcher = createLauncher({ env, home, resolveCli, runs, ...launchOptions });
  // Crew's own accounts are handed in by the Mac's engine; the Windows helper ships without them.
  const logins = ownLogins?.(launcher.resolveCli) ?? NO_LOGINS;
  const accounts = logins.wrap(createAccounts(launcher.orca, { file: path.join(dir, 'projects', 'account-restore.json') }));
  const harnesses = createHarnesses({ env, home, resolveCli: launcher.resolveCli, orca: launcher.orca, file: path.join(dir, 'harnesses.json') });
  const store = createStore(path.join(dir, 'projects', 'machine.json'));
  const worktrees = path.join(home, '.crew', 'worktrees');
  const discovery = createDiscovery({ home, git, roots, extraFolders: () => launcher.orca.repos() });
  const locks = new Map();
  const mine = createWorktrees({ home, root: worktrees, file: path.join(dir, 'projects', 'worktrees.json'), git, sessions });
  const config = createStore(path.join(dir, 'projects', 'resume.json'), { max: 200 });
  const viaOrca = async () => orcaStarts && launcher.orca.running();

  // What was picked since, else what the chat was started with: a follow-up on the tool's own default would
  // quietly use another, often dearer, model. A new model does not take the old one's effort along.
  const chosenFor = (session) => {
    const since = { ...config.get(`chat:${session}`), ...config.get(`once:${session}`) };
    if (since.model || !session) return since;
    const start = runs.list().find((r) => r.sessionId === session);
    return { ...(start?.model ? { model: start.model } : {}), ...(start?.model && start.effort ? { effort: start.effort } : {}), ...since };
  };
  // A later choice overrides the starting mode, including read-only and plan.
  const modeFor = (session) => config.get(`mode:${session}`)?.mode ??
    (session ? runs.list().find((r) => r.sessionId === session && r.mode !== 'edits')?.mode : undefined);
  /** Whether Crew itself started this session. */
  const startedByCrew = (session) => !!session && runs.list().some((r) => r.sessionId === session);
  /** A mode as it may be used, or a refusal. Full access needs saying twice. */
  function checkMode(harness, mode, confirmFull) {
    if (mode === undefined) return;
    if (!MODES[harness]?.some((m) => m.id === mode)) throw new Failure(400, 'That tool does not have that mode.');
    if (mode === 'full' && confirmFull !== true) throw new Failure(409, 'Bypass permissions means no more questions. Confirm it to go on.', { code: 'confirm_full' });
  }
  /** The flags to add when a session on this machine is resumed. A "this message" choice is used up. */
  function resumeArgs(session, tool) {
    const args = choiceArgs(harnessOf(tool), chosenFor(session));
    if (config.get(`once:${session}`)) config.set(`once:${session}`, {});
    return args;
  }

  async function configure({ session, scope, model, effort, mode, confirmFull }) {
    if (mode !== undefined) {
      const found = (await sessions()).find((x) => x.id === session);
      const tool = harnessOf(found?.tool) || runs.list().find((r) => r.sessionId === session)?.harness;
      if (!tool) throw new Failure(404, 'That agent is not there any more.');
      checkMode(tool, mode, confirmFull);
      if (mode === 'full' && !startedByCrew(session)) throw new Failure(403, 'Bypass permissions is only for sessions Crew started.');
      config.set(`mode:${session}`, { mode });
      if (model === undefined && effort === undefined) return { harness: tool, mode };
    }
    const s = (await sessions()).find((x) => x.id === session);
    const harness = harnessOf(s?.tool);
    if (!harness) throw new Failure(404, 'That agent is not there any more.');
    if (model === undefined && effort === undefined) throw new Failure(400, 'Choose a model or an effort.');
    const list = await harnesses.all();
    const offered = list.find((h) => h.id === harness)?.models || [];
    const now = chosenFor(session).model ?? (offered.some((m) => m.id === s.model) ? s.model : undefined);
    const choice = pick(list, { harness, model: model ?? now, effort });
    if (choice.why) throw new Failure(409, choice.why);
    if (scope === 'message') config.set(`once:${session}`, choice);
    else {
      config.set(`chat:${session}`, choice);
      config.set(`once:${session}`, {});
    }
    return { harness, ...choice };
  }

  function locked(key, fn) {
    const next = (locks.get(key) || Promise.resolve()).then(fn, fn);
    locks.set(key, next.catch(() => {}));
    return next;
  }

  async function needSpace() {
    const bytes = await free(home);
    if (bytes < minFree) throw new Failure(409, `Only ${(bytes / 1024 ** 3).toFixed(1)} GB free here. A new chat needs 1 GB for its own copy of the project.`);
  }

  const repoFor = async (key) => {
    const repo = await discovery.byKey(key, await sessions());
    if (!repo) throw new Failure(404, 'That repo is not on this machine.');
    return repo;
  };

  const hasRef = async (cwd, ref) => {
    const r = await git.attempt(cwd, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]);
    return r.ok ? r.stdout.trim() : null;
  };
  const isAncestor = async (cwd, a, b) => (await git.attempt(cwd, ['merge-base', '--is-ancestor', a, b])).ok;

  const checkoutOf = async (cwd, branch) => (await git.run(cwd, ['worktree', 'list', '--porcelain'])).split('\n\n').map((block) => ({
    dir: /^worktree (.+)$/m.exec(block)?.[1],
    branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1],
  })).find((w) => w.branch === branch && w.dir && fs.existsSync(w.dir))?.dir;

  const dirFor = (repo, branch) => path.join(worktrees, `${repo.name.replace(/[^A-Za-z0-9._-]/g, '_')}-${shortHash(repo.commonDir, 8)}`, branch.slice(5));

  /** The default branch, fetched now if the network allows; otherwise what was last seen; otherwise HEAD. */
  async function baseFor(repo, line) {
    const here = () => git.run(repo.main, ['rev-parse', 'HEAD'], { fail: 'This repo has no commit yet.' });
    if (!repo.remoteKey) return here();
    const head = await git.attempt(repo.main, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
    let name = head.ok ? head.stdout.trim().slice('origin/'.length) : null;
    for (const guess of ['main', 'master']) if (!name && (await hasRef(repo.main, `refs/remotes/origin/${guess}`))) name = guess;
    if (name) {
      const got = await git.attempt(repo.main, ['fetch', '--no-tags', 'origin', `+refs/heads/${name}:refs/remotes/origin/${name}`], { timeout: 120_000 });
      line(got.ok ? `Fetched ${name}` : `Could not fetch ${name}; starting from the copy here`, 'ok');
      const sha = await hasRef(repo.main, `refs/remotes/origin/${name}`);
      if (sha) return sha;
    }
    return here();
  }

  /** Makes (or finds) the worktree for `branch` at `sha`. A branch with work of its own is never moved. */
  async function openWorktree(repo, branch, sha, line) {
    for (let n = 1; n < 20; n++) {
      const name = n === 1 ? branch : `${branch}-${n}`;
      const have = await hasRef(repo.main, `refs/heads/${name}`);
      const at = have ? await checkoutOf(repo.main, name) : null;
      if (at) {
        if (!findCheckout(at)?.linked) continue; // the owner's own checkout has it: leave it alone
        if (have === sha) return { dir: at, branch: name };
        const status = await git.run(at, ['status', '--porcelain'], { readOnly: true });
        if (status || !(await isAncestor(at, have, sha))) continue;
        await git.run(at, ['merge', '--ff-only', sha], { fail: 'Could not bring the old worktree up to date.' });
        line('Brought the old worktree up to date', 'ok');
        return { dir: at, branch: name };
      }
      if (have && have !== sha) {
        if (!(await isAncestor(repo.main, have, sha))) continue;
        await git.run(repo.main, ['update-ref', `refs/heads/${name}`, sha, have]);
      }
      let target = dirFor(repo, name);
      for (let i = 2; fs.existsSync(target); i++) target = `${dirFor(repo, name)}-${i}`;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const args = have ? ['worktree', 'add', '--no-checkout', target, name] : ['worktree', 'add', '--no-checkout', '--no-track', '-b', name, target, sha];
      await git.run(repo.main, args, { fail: 'Could not make the worktree.', timeout: 180_000 });
      mine.record(target);
      // Clones from the main checkout: no disk, and node_modules is there without installing.
      await fillWorktree({ main: realPath(repo.main), dir: realPath(target), env, secrets: envAllowed(dir, repo.main) }).catch(() => {
        throw new Failure(409, 'Could not make the worktree.');
      });
      if ((await git.run(target, ['rev-parse', 'HEAD'])) !== sha) throw new Failure(409, 'The new worktree is not at the expected commit.');
      return { dir: target, branch: name };
    }
    throw new Failure(409, 'Too many branches with that name already.');
  }

  /** Start exactly once per requestId, even across restarts and lost replies. */
  async function startOnce(id, start) {
    const rec = store.get(id) || {};
    if (rec.result) return rec.result;
    if (rec.starting) throw new Failure(409, 'It may already have started. Look at the agents before starting a new one.', { ambiguous: true });
    store.set(id, { ...rec, starting: true });
    try {
      const result = await start();
      store.set(id, { ...store.get(id), starting: false, result });
      return result;
    } catch (e) {
      if (!e.ambiguous) store.set(id, { ...store.get(id), starting: false });
      throw e;
    }
  }

  async function startIn(repo, { branch, sha, harness, model, effort, mode, confirmFull, prompt, account, project, cloud, requestId }, line) {
    if (!cloud) checkMode(harness, mode, confirmFull);
    if (store.get(requestId)?.result) return store.get(requestId).result;
    await needSpace();
    let choice = {};
    if (cloud) {
      if (!repo.remoteKey?.startsWith('github.com/')) throw new Failure(409, 'The cloud needs this repo on GitHub.');
      if (model || effort) line('The cloud uses its own model and effort', 'ok');
    } else {
      choice = pick(await harnesses.all(), { harness, model, effort });
      if (choice.why) throw new Failure(409, choice.why);
    }

    const codex = !cloud && harness === 'codex';
    const takes = !cloud && (harness === 'codex' || harness === 'claude');
    const named = !!account && logins.has(account);
    if (account && !(named ? takes : codex)) throw new Failure(400, 'Choose Codex or Claude on the Mac to use an account.');
    let kept;
    return startOnce(requestId, async () => {
      const own = named ? account : !account && takes ? logins.pick(harness, { project }) : undefined;
      // Kept with the session, so every follow-up goes to the same account.
      if (own) kept = { login: own, ...(project ? { project } : {}), ...(logins.fixed(harness, { project }) === own || named ? { pinned: true } : {}) };
      return { ...(await (own ? logins.launch(own, launch) : codex ? accounts.launch(account, launch) : launch())), ...choice };
    });

    // `env` is set for one of Crew's own accounts. Orca cannot be given it, so then the CLI is started here.
    async function launch(env) {
      // Orca makes the worktree itself for a brand-new branch, so it shows up there properly.
      // Orca has no permission flags, so a chosen mode starts the CLI itself.
      if (!env && !account && !cloud && !mode && harness !== 'opencode' && !(harness === 'claude' && live) && !(await hasRef(repo.main, `refs/heads/${branch}`)) && (await viaOrca())) {
        const made = await launcher.orcaCreate({ repoRoot: repo.main, branch, base: sha, harness, prompt, ...choice });
        if (made) {
          const at = await checkoutOf(repo.main, branch);
          if (at) mine.record(at);
          line('Orca uses its own permission setting for this agent', 'ok');
          line(at ? 'Orca made the worktree and started the agent' : 'Orca started the agent on a branch of its own naming; check it in Orca', 'ok');
          return { branch, head: sha, via: 'orca', dir: at };
        }
      }
      const opened = await openWorktree(repo, branch, sha, line);
      line(`Opened the worktree on ${opened.branch}`, 'ok');
      if (cloud) {
        await scanOutgoing(git, opened.dir, sha);
        await git.pushCrewBranch(opened.dir, sha, opened.branch);
        line(`Pushed ${opened.branch}`, 'ok');
        const c = await launcher.cloud({ dir: opened.dir, harness, prompt });
        line(c.manual ? c.note : 'Started in the cloud', 'ok');
        return { branch: opened.branch, head: sha, via: 'cloud', url: c.url, ...(c.manual ? { copy: c.copy } : {}) };
      }
      // A Claude chat the owner starts here is also in the Claude app: Crew holds it (phonechats.mjs).
      if (!env && !account && harness === 'claude' && live) {
        const title = prompt.replace(/\s+/g, ' ').slice(0, 80);
        const r = await live.start({ cwd: opened.dir, prompt, choice: choiceArgs(harness, choice), mode: mode || defaultMode(harness), name: title }).catch(() => null);
        if (r) {
          runs.create({ harness, sessionId: r.sessionId, cwd: opened.dir, model: choice.model, mode: mode || defaultMode(harness), requestId, title });
          line('Started the agent. It is in the Claude app too', 'ok');
          return { branch: opened.branch, head: sha, via: 'cli', dir: opened.dir, sessionId: r.sessionId };
        }
      }
      if (!env && (account || (!mode && harness !== 'opencode' && await viaOrca()))) {
        if (await launcher.orcaLaunch({ dir: opened.dir, harness, prompt, ...choice })) {
          line('Started the agent in Orca', 'ok');
          return { branch: opened.branch, head: sha, via: 'orca', dir: opened.dir };
        }
      }
      if (!env && account) throw new Failure(409, 'Orca could not start this session. Check Orca before retrying.');
      const r = await launcher.plain({ dir: opened.dir, harness, prompt, ...choice, mode: mode || defaultMode(harness), account: env, kept, requestId });
      if (kept && r.sessionId) logins.record(r.sessionId, { account: kept.login, project, pinned: kept.pinned });
      line('Started the agent', 'ok');
      return { branch: opened.branch, head: sha, via: 'cli', dir: opened.dir, sessionId: r.sessionId };
    }
  }

  /** The one resolver for a follow-up: which of Crew's accounts, if any, this chat goes on with. */
  function accountFor(harness, session) {
    if (harness !== 'codex' && harness !== 'claude') return undefined;
    return logins.follow(harness, session, runs.list().find((r) => r.sessionId === session && r.login));
  }

  /** The model and effort a session here was given: what was chosen since, else what it was started with. */
  function choiceOf(session, root) {
    const starts = store.entries().map(([, v]) => v.result).filter(Boolean);
    const start = starts.findLast((r) => r.sessionId === session) || starts.findLast((r) => r.dir && realPath(r.dir) === root);
    const { model, effort } = { ...start, ...chosenFor(session) };
    return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  }

  /** The working files as a commit on top of HEAD, through a throwaway index: the checkout is not touched. */
  async function snapshot(root, parent, message) {
    const index = path.join(os.tmpdir(), `crew-index-${process.pid}-${shortHash(`${root}${Math.random()}`)}`);
    try {
      await git.run(root, ['read-tree', parent], { index });
      await git.run(root, ['add', '-A'], { index, fail: 'Could not read the unsaved files.', timeout: 120_000 });
      const tree = await git.run(root, ['write-tree'], { index });
      return await git.run(root, ['commit-tree', tree, '-p', parent, '-m', message], { fail: 'Could not save: set your git name and email first.' });
    } finally {
      fs.rmSync(index, { force: true });
    }
  }

  async function save({ session, requestId, title = '', includeUnsaved = false, local = false, expectRepo, expectBranch, base }, line) {
    const all = await sessions();
    const found = all.find((s) => s.id === session);
    const c = found?.cwd && findCheckout(found.cwd, home);
    if (!c) throw new Failure(404, 'That session is not in a git repo on this machine.');
    const repo = (await discovery.find(all)).find((r) => r.commonDir === c.commonDir);
    if (!repo || (!local && !repo.remoteKey)) throw new Failure(409, 'This repo has no remote, so it cannot move.');
    // A room's save is held to what the owner agreed to: that repo, that branch, on top of that commit.
    const bound = expectRepo !== undefined || expectBranch !== undefined || base !== undefined;
    const held = () => {
      let config = '';
      try {
        config = fs.readFileSync(path.join(c.commonDir, 'config'), 'utf8');
      } catch {}
      // A second push address or a rewrite rule would send it somewhere else.
      if (repo.remoteKey !== expectRepo || /^\s*pushurl\s*=|insteadof\s*=/im.test(config)) throw new Failure(409, 'The remote there is not the agreed one. Nothing was pushed.');
      if (!c.linked || headBranch(c.gitDir) !== expectBranch) throw new Failure(409, 'The work there is not on the agreed branch. Nothing was pushed.');
    };
    if (bound) {
      if (!expectRepo || !expectBranch || !base || local) throw new Failure(400, 'A room save names the repo, the branch and the base.');
      held();
    }
    return locked(c.commonDir, async () => {
      let { branch, head } = store.get(requestId)?.saved || {};
      if (!head) {
        for (const f of ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD']) {
          if (fs.existsSync(path.join(c.gitDir, f))) throw new Failure(409, 'A merge or rebase is half done there. Finish it first.');
        }
        const tip = await git.run(c.root, ['rev-parse', 'HEAD'], { fail: 'This repo has no commit yet.' });
        const changes = (await git.run(c.root, ['status', '--porcelain'], { readOnly: true })).split('\n').filter(Boolean);
        if (changes.some((l) => /^(U.|.U|AA|DD)/.test(l))) throw new Failure(409, 'There are unresolved conflicts there. Fix them first.');
        const current = headBranch(c.gitDir);
        // Crew's own place to commit: a linked worktree on a crew/ branch. Anything else is the owner's.
        if (c.linked && isCrewBranch(current)) {
          branch = current;
          head = tip;
          if (changes.length) {
            await git.run(c.root, ['add', '-A'], { fail: 'Could not save the changes.', timeout: 120_000 });
            await git.run(c.root, ['commit', '-m', `crew: save ${branch.slice(5)}`], { fail: 'Could not commit: set your git name and email first.' });
            head = await git.run(c.root, ['rev-parse', 'HEAD']);
            line(`Saved ${changes.length} changed file(s) on ${branch}`, 'ok');
          } else line(`Nothing unsaved on ${branch}`, 'ok');
        } else {
          if (changes.length && !includeUnsaved) {
            throw new Failure(409, `${changes.length} unsaved file(s) in your own checkout. Choose "copy my unsaved changes", or commit them yourself.`);
          }
          branch = branchName(title || found.title || 'moved', requestId);
          head = await hasRef(c.root, `refs/heads/${branch}`);
          if (!head) {
            head = changes.length ? await snapshot(c.root, tip, `crew: copy of unsaved work for ${branch.slice(5)}`) : tip;
            await git.run(c.root, ['update-ref', `refs/heads/${branch}`, head, '']);
          }
          line(changes.length ? `Copied ${changes.length} unsaved file(s) to ${branch}; your checkout is as it was` : `Made ${branch} from your checkout`, 'ok');
        }
      }
      if (bound) {
        held();
        if (branch !== expectBranch || !(await isAncestor(c.root, base, head))) throw new Failure(409, 'The work there does not build on the agreed commit. Nothing was pushed.');
      }
      if (!local) {
        await scanOutgoing(git, c.root, head);
        line('Checked for secrets', 'ok');
        await git.pushCrewBranch(c.root, head, branch);
        line(`Pushed ${branch}`, 'ok');
      }
      store.set(requestId, { ...store.get(requestId), saved: { branch, head } });
      discovery.forget();
      return { repo: repo.key, branch, head, ...choiceOf(session, c.root) };
    });
  }

  const commands = {
    async 'project-scan'() {
      const all = await sessions();
      let [repos, stats, orca, list] = await Promise.all([discovery.repos(all), machineStats(home), launcher.orca.running(), harnesses.all()]);
      // Background git status may have finished while harnesses/stats were loading; read it if so.
      if (!discovery.looking() && repos.some((r) => r.dirty === null)) repos = await discovery.repos(all);
      const known = new Set(all.map((s) => s.id));
      return {
        platform: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : process.platform,
        ...stats,
        orca,
        harnesses: publicHarnesses(list),
        ...(discovery.looking() ? { looking: true } : {}),
        repos: await Promise.all(repos.map(async (r) => ({
          worktrees: await mine.sizeOf(r.commonDir),
          key: r.key, name: r.name, remote: !!r.remoteKey, branch: r.branch, dirty: r.dirty, ahead: r.ahead, behind: r.behind,
          checkouts: r.checkouts.size, at: r.at, sessions: [...new Set(r.sessions.map((s) => s.id))].filter((id) => known.has(id)),
        }))),
      };
    },
    async 'session-start'(f, line) {
      const repo = await repoFor(f.repo);
      return locked(repo.commonDir, async () => {
        const branch = branchName(f.task, f.requestId);
        let sha = store.get(f.requestId)?.base;
        if (!sha) {
          await needSpace();
          sha = await baseFor(repo, line);
          store.set(f.requestId, { ...store.get(f.requestId), base: sha });
        }
        const prompt = `${clean(f.task)}\n\n(You are in your own git worktree on branch ${branch}. Commit here only; do not push, merge or switch branches.)`;
        const r = await startIn(repo, { ...f, branch, sha, prompt }, line);
        return { repo: repo.key, ...r };
      });
    },
    'session-save': save,
    'session-config': configure,
    async 'project-cleanup'(f, line) {
      const repo = await repoFor(f.repo);
      return locked(repo.commonDir, async () => {
        const r = await mine.clean(repo);
        line(r.removed ? `Removed ${r.removed} finished worktree(s)` : 'Nothing was safe to remove', 'ok');
        for (const k of r.kept.slice(0, 10)) line(`Kept ${k.branch}: ${k.why}`, 'ok');
        return r;
      });
    },
    async 'session-open'(f, line) {
      const repo = await repoFor(f.repo);
      if (!f.local && !repo.remoteKey) throw new Failure(409, 'This repo has no remote here.');
      return locked(repo.commonDir, async () => {
        await needSpace();
        if (!f.local) {
          await git.run(repo.main, ['fetch', '--no-tags', 'origin', `+refs/heads/${f.branch}:refs/remotes/origin/${f.branch}`],
            { fail: `Could not fetch ${f.branch}. Is the network up and git signed in?`, timeout: 180_000 });
          if (!(await hasRef(repo.main, f.head)) || !(await isAncestor(repo.main, f.head, `refs/remotes/origin/${f.branch}`))) {
            throw new Failure(409, 'The saved commit did not arrive here.');
          }
          line(`Fetched ${f.branch}`, 'ok');
        } else if (!(await hasRef(repo.main, f.head))) throw new Failure(409, 'The saved commit is not here.');
        const r = await startIn(repo, { ...f, sha: f.head, prompt: clean(f.note) }, line);
        return { repo: repo.key, ...r };
      });
    },
  };

  return {
    /** The only way in. `line(text, status)` hears about each step. Returns the result, without any path. */
    async run(command, fields = {}, line = () => {}) {
      checkFields(command, fields);
      const { dir: _, ...out } = await commands[command](fields, line);
      return out;
    },
    accounts,
    logins,
    /** A chat straight in a folder Crew has just made itself (android.mjs): no worktree, never full access. */
    async startHere(dir, { harness, model, effort, account, task, requestId, mode: requestedMode, title: requestedTitle }) {
      const choice = pick(await harnesses.all(), { harness, model, effort });
      if (choice.why) throw new Failure(409, choice.why);
      const takes = harness === 'codex' || harness === 'claude';
      if (account && !(takes && logins.has(account))) throw new Failure(400, 'Choose Codex or Claude to use an account.');
      const own = account || (takes ? logins.pick(harness, {}) : undefined);
      const mode = requestedMode || defaultMode(harness);
      const title = requestedTitle || 'Android app';
      const go = async (env) => {
        if (!env && harness === 'claude' && live) {
          const r = await live.start({ cwd: dir, prompt: task, choice: choiceArgs(harness, choice), mode, name: title }).catch(() => null);
          if (r) return runs.create({ harness, sessionId: r.sessionId, cwd: dir, model: choice.model, mode, requestId, title }), { sessionId: r.sessionId };
        }
        return launcher.plain({ dir, harness, prompt: task, ...choice, mode, account: env, requestId, kept: { title, ...(own ? { login: own } : {}) } });
      };
      return startOnce(requestId, () => (own ? logins.launch(own, go) : go()));
    },
    /** For browse.mjs: the main checkout of a project the screen lists. Never leaves this process. */
    async folderOf(project) {
      const repo = (await discovery.find(await sessions())).find((r) => shortHash(r.key, 16) === project);
      return repo && fs.existsSync(path.join(repo.main, '.git')) ? repo.main : null;
    },
    harnesses,
    runs,
    modeFor,
    startedByCrew,
    folderByKey: async (key) => (await discovery.byKey(key, await sessions()))?.main,
    resolveCli: (name) => launcher.resolveCli(name),
    busy: (sessionId) => launcher.busy(sessionId),
    checkMode,
    resumeArgs,
    chosenFor,
    accountFor,
    /** Runs `go(account environment)` on the account this chat goes on with, or without one. False: it did not start. */
    async within(harness, sessionId, go) {
      const use = accountFor(harness, sessionId);
      if (!use) return go(undefined);
      const began = await logins.launch(use.account, (account) => go(account), use);
      if (began) logins.record(sessionId, use);
      return began;
    },
    async resume(m) {
      const use = accountFor(m.harness, m.sessionId);
      if (!use) return launcher.resume(m);
      await logins.launch(use.account, (account) => launcher.resume({ ...m, account, onOutOfCredits: () => logins.markOutOfCredits(use.account) }), use);
      logins.record(m.sessionId, use);
    },
    /** Where a start happened, for matching it to an agent on this machine. */
    started: (requestId) => store.get(requestId)?.result,
  };
}
