// Two computers, one job list, through Chief's OWN clone of a private git repo (folder chief/). Never the owner's checkout.
// One file per item, so there are no merge conflicts. A job is claimed by the push that lands first.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { mkdir, newId, readJson, writeJson } from './util.mjs';
import { hasSecret, mask } from './safety.mjs';

const LEASE = 10 * 60_000;
const SILENT = 5 * 60_000;
const MARK = 'chief-own-clone'; // inside .git

export function createSync({ remote, dir, machine, primary = false, scanner, now = Date.now }) {
  const git = (args, cwd = dir) => new Promise((resolve, reject) => {
    const child = execFile('git', ['-c', `user.name=Chief on ${machine.replace(/[^\w .-]/g, '')}`, '-c', 'user.email=chief@localhost', '-c', 'commit.gpgsign=false', ...args],
      { cwd, timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (e, out, err) => (e ? reject(new Error(`git ${args[0]} failed: ${String(err).slice(-200)}`)) : resolve(out)));
    child.stdin.end();
  });
  let cloning = null;
  const root = () => path.join(dir, 'chief');
  const jobFile = (id) => {
    if (!/^job_[\w-]+$/.test(id)) throw new Error('Not a job id.');
    return path.join(root(), 'jobs', `${id}.json`);
  };

  const ready = () => (cloning ??= clone().finally(() => (cloning = null)));
  async function clone() {
    if (fs.existsSync(path.join(dir, '.git', MARK))) return;
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error('The sync folder is not one Chief made. It is left alone.');
    mkdir(path.dirname(dir));
    await git(['clone', '--quiet', '--', remote, dir], path.dirname(dir));
    fs.writeFileSync(path.join(dir, '.git', MARK), '');
  }

  async function pull() {
    await ready();
    try {
      await git(['pull', '--quiet', '--rebase', '--autostash']);
    } catch (e) {
      await git(['rebase', '--abort']).catch(() => {});
      // An empty remote has nothing to pull yet.
      if ((await git(['ls-remote', '--heads', 'origin'])).trim()) throw e;
    }
  }

  async function commit(message) {
    await git(['add', '--', 'chief']);
    const staged = (await git(['diff', '--cached', '--name-only', '-z'])).split('\0').filter(Boolean);
    if (!staged.length) return false;
    for (const f of staged) {
      const full = path.join(dir, f);
      // index/ is the locker's: only its own sealed index entries.
      const bad = !/^chief\/(jobs|locker)\/[\w./-]+\.(md|json|bin)$/.test(f) || f.includes('..') ||
        (fs.existsSync(full) && (fs.statSync(full).size > 64 * 1024 || hasSecret(fs.readFileSync(full, 'utf8'))));
      if (bad) {
        await git(['reset', '--quiet']);
        throw new Error(`Not committed: ${f} may hold a secret or does not belong in git.`);
      }
    }
    // The vault's own secret scan too, when there is one.
    if (scanner && fs.existsSync(scanner)) {
      const clean = await new Promise((done) => execFile('python3', ['-I', scanner], { cwd: dir, timeout: 60_000 }, (e) => done(!e)));
      if (!clean) {
        await git(['reset', '--quiet']);
        throw new Error('Not committed: the secret scan said no.');
      }
    }
    await git(['commit', '--quiet', '-m', message]);
    return true;
  }

  async function push() {
    for (let i = 0; i < 3; i++) {
      try {
        await git(['push', '--quiet', '-u', 'origin', 'HEAD']);
        return;
      } catch (e) {
        if (i === 2) throw e;
        await pull();
      }
    }
  }

  const jobs = () => {
    try {
      return fs.readdirSync(path.join(root(), 'jobs')).flatMap((f) => (/^job_[\w-]+\.json$/.test(f) ? readJson(path.join(root(), 'jobs', f)) || [] : []));
    } catch {
      return [];
    }
  };

  return {
    ready,
    pull,
    jobs,
    /**
     * One holder at a time for things like the Telegram bot: a ref of its own, swapped only if nobody else swapped it,
     * so no history grows. True if this machine holds it for the next `ms`.
     */
    async lease(name, ms) {
      await ready();
      const ref = `refs/chief/lease-${name.replace(/[^\w-]/g, '')}`;
      const old = (await git(['ls-remote', 'origin', ref])).trim().split(/\s/)[0] || '';
      if (old) {
        await git(['fetch', '--quiet', 'origin', ref]);
        let held = null;
        try {
          held = JSON.parse(await git(['log', '-1', '--format=%B', old]));
        } catch {}
        if (held && held.by !== machine && held.until > now()) return false;
      }
      const tree = (await git(['mktree'])).trim();
      const commit = (await git(['commit-tree', tree, '-m', JSON.stringify({ by: machine, until: now() + ms })])).trim();
      return git(['push', '--quiet', `--force-with-lease=${ref}:${old}`, 'origin', `${commit}:${ref}`]).then(() => true, () => false);
    },
    /** Commits what is under chief/ and pushes it. */
    async save(message = 'chief: jobs') {
      await pull();
      if (await commit(message)) await push();
    },
    async addJob(text) {
      await pull();
      const job = { id: newId('job'), text: String(text).slice(0, 4000), status: 'open', at: now(), by: machine };
      writeJson(jobFile(job.id), job);
      await commit('chief: new job');
      await push();
      return job;
    },
    /** True only for the one machine whose claim reached the remote first. */
    async claim(id) {
      await pull();
      const job = readJson(jobFile(id));
      if (!job || job.status === 'done') return false;
      if (job.lease && job.lease.until > now() && job.lease.by !== machine) return false;
      // The other computer waits: it only takes what the main one has left alone for 5 minutes.
      if (!primary && now() - (job.lease?.until ?? job.at) < SILENT) return false;
      writeJson(jobFile(id), { ...job, status: 'taken', lease: { by: machine, until: now() + LEASE } });
      await commit(`chief: ${machine.replace(/[^\w .-]/g, '')} takes a job`);
      try {
        await git(['push', '--quiet', 'origin', 'HEAD']);
        return true;
      } catch {
        // Someone else landed first. This clone is Chief's own, so our commit is simply dropped.
        await git(['reset', '--quiet', '--hard', '@{u}']);
        await pull();
        return false;
      }
    },
    async done(id, result = '') {
      await pull();
      const job = readJson(jobFile(id));
      if (!job || job.lease?.by !== machine) return false;
      writeJson(jobFile(id), { ...job, status: 'done', result: mask(String(result)).slice(0, 4000) });
      await commit('chief: job done');
      await push();
      return true;
    },
  };
}
