// What the files of a project looked like before and after a turn Crew started, so the turn can be undone.
// Kept as private refs (refs/crew/checkpoints/…) made with Crew's own index file: the owner's index, HEAD,
// branches and stashes are never written. The scratch-index idea follows T3 Code (MIT), see THIRD_PARTY.md.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';

const REF = 'refs/crew/checkpoints';
const AGE = 7 * 24 * 3600_000;
const KEEP = 200;
const EVERY = 3000;
const LONGEST = 2 * 3600_000;
const SLOW_START = 6; // looks: a turn that has not begun yet is not over
const NEW_FILES = 5000;
const NEW_BYTES = 200 * 1024 * 1024; // untracked files above this (videos, downloads) are never copied into git
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'gc.auto=0', '-c', 'core.quotepath=off', '-c', 'commit.gpgsign=false'];
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

export function createCheckpoints({ dir, env = process.env, everyMs = EVERY, now = Date.now }) {
  const file = path.join(dir, 'checkpoints.json');
  const chains = new Map(); // project root -> the work before
  const watching = new Set();
  const open = new Map(); // chat -> its turn that is not over yet

  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return [];
    }
  };
  function write(turns) {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(turns.slice(-KEEP)), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }
  const change = (id, fields) => write(read().map((t) => (t.id === id ? { ...t, ...fields } : t)));

  const base = () => {
    const out = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('GIT_')));
    return { ...out, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 'Crew', GIT_AUTHOR_EMAIL: 'crew@localhost', GIT_COMMITTER_NAME: 'Crew', GIT_COMMITTER_EMAIL: 'crew@localhost' };
  };
  const git = (cwd, args, index) => new Promise((resolve, reject) => {
    execFile('git', [...SAFE, ...args], { cwd, env: { ...base(), ...(index ? { GIT_INDEX_FILE: index } : {}) }, timeout: 30_000, maxBuffer: 16 << 20 },
      (error, out) => (error ? reject(new Error('git did not work')) : resolve(String(out))));
  });

  /** {root, common} of a git project, or null. */
  async function project(cwd) {
    if (!cwd) return null;
    try {
      const [root, common] = (await git(cwd, ['rev-parse', '--show-toplevel', '--git-common-dir'])).trim().split('\n');
      return { root, common: path.resolve(cwd, common) };
    } catch {
      return null;
    }
  }

  const inTurn = (root, work) => {
    const next = (chains.get(root) || Promise.resolve()).then(work, work);
    chains.set(root, next.catch(() => {}));
    return next;
  };

  /** The working files (ignored ones left out) as a commit of Crew's own. */
  async function snapshot({ root, common }) {
    const mine = path.join(common, `crew-index-${crypto.createHash('sha256').update(root).digest('hex').slice(0, 12)}`);
    // Seeded from the owner's index once, for its file times: only read.
    if (!fs.existsSync(mine)) {
      const theirs = (await git(root, ['rev-parse', '--git-path', 'index'])).trim();
      try {
        fs.copyFileSync(path.resolve(root, theirs), mine);
      } catch {}
    }
    // A git that was ended in the middle leaves its lock; only our own file is ever unlocked.
    try {
      if (now() - fs.statSync(`${mine}.lock`).mtimeMs > 60_000) fs.rmSync(`${mine}.lock`, { force: true });
    } catch {}
    const fresh = (await git(root, ['ls-files', '--others', '--exclude-standard', '-z'], mine)).split('\0').filter(Boolean);
    let bytes = 0;
    for (const f of fresh.slice(0, NEW_FILES + 1)) {
      try {
        bytes += fs.lstatSync(path.join(root, f)).size;
      } catch {}
    }
    if (fresh.length > NEW_FILES || bytes > NEW_BYTES) throw new Error('too much that is new');
    await git(root, ['add', '-A', '--', '.'], mine);
    const tree = (await git(root, ['write-tree'], mine)).trim();
    const commit = (await git(root, ['commit-tree', tree, '-m', 'crew checkpoint'])).trim();
    await git(root, ['update-ref', `${REF}/${now()}-${crypto.randomBytes(3).toString('hex')}`, commit]);
    return commit;
  }

  async function tidy(root) {
    const refs = (await git(root, ['for-each-ref', '--format=%(refname)', REF])).split('\n').filter(Boolean);
    for (const ref of refs) {
      const at = Number(ref.slice(REF.length + 1).split('-')[0]);
      if (ref.startsWith(`${REF}/`) && now() - at > AGE) await git(root, ['update-ref', '-d', ref]);
    }
  }

  /** path -> {mode, blob} for those paths as they are in a commit. */
  async function entries(root, commit, paths) {
    const out = new Map();
    for (let i = 0; i < paths.length; i += 200) {
      const listed = await git(root, ['--literal-pathspecs', 'ls-tree', '-r', '-z', commit, '--', ...paths.slice(i, i + 200)]);
      for (const line of listed.split('\0').filter(Boolean)) {
        const tab = line.indexOf('\t');
        const [mode, , blob] = line.slice(0, tab).split(' ');
        out.set(line.slice(tab + 1), { mode, blob });
      }
    }
    return out;
  }
  const changed = async (root, from, to) => (await git(root, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', '--no-commit-id', from, to])).split('\0').filter(Boolean);
  const same = (a, b) => a?.blob === b?.blob && a?.mode === b?.mode;

  /** What undoing from this turn on would do, seen against the files as they are now. */
  async function plan(turn, at) {
    const all = turn.undoOf ? [turn] : read().filter((t) => t.root === turn.root && t.agent === turn.agent && t.at >= turn.at && t.after);
    const last = new Map(); // path -> the commit that shows how the last turn left it
    const between = new Set(); // edits outside the recorded turns must survive even if touched again
    let previous = turn.before;
    for (const t of all) {
      if (previous !== t.before) for (const p of await changed(turn.root, previous, t.before)) between.add(p);
      for (const p of await changed(turn.root, t.before, t.after)) last.set(p, t.after);
      previous = t.after;
    }
    const paths = [...last.keys()];
    const current = await snapshot(at);
    const [was, is] = await Promise.all([entries(turn.root, turn.before, paths), entries(turn.root, current, paths)]);
    const left = new Map();
    for (const commit of new Set(last.values())) for (const [p, e] of await entries(turn.root, commit, paths.filter((x) => last.get(x) === commit))) left.set(p, e);
    const files = [];
    const kept = [];
    for (const p of paths) {
      if (same(is.get(p), was.get(p))) continue; // already as it was
      // An ignored replacement is invisible in the tree, but checkout-index -f would overwrite it.
      if (between.has(p) || !same(is.get(p), left.get(p)) ||
          (!is.has(p) && fs.lstatSync(path.join(turn.root, p), { throwIfNoEntry: false }))) kept.push(p);
      else files.push({ path: p, action: !was.has(p) ? 'remove' : !is.has(p) ? 'bring back' : 'restore' });
    }
    // Bind a confirmation to the listed changes, even when another device starts a turn meanwhile.
    const preview = crypto.createHash('sha256').update(JSON.stringify(files.map(f => [f, is.get(f.path)]))).digest('base64url');
    return { files, kept, current, preview };
  }

  const must = (agent, id) => {
    const turn = read().find((t) => t.id === id && t.agent === agent && t.after);
    if (!turn) throw new Failure(404, 'That turn cannot be undone any more.');
    return turn;
  };

  return {
    /**
     * Before a turn. `done()` -> true once the answer is over; then the files are looked at again.
     * Never throws and never holds a message up for good: without git there is simply nothing to undo.
     */
    async before({ agent, cwd, text, done }) {
      try {
        const at = await project(cwd);
        if (!at) return null;
        const commit = await inTurn(at.root, () => snapshot(at));
        // A message that waited goes out the moment the answer before it ends: that one is over now.
        const last = open.get(agent);
        if (last?.root === at.root) {
          clearInterval(last.timer);
          watching.delete(last.timer);
          change(last.id, { after: commit });
        }
        const turn = { id: crypto.randomBytes(8).toString('hex'), agent, root: at.root, at: now(), text: clean(text).slice(0, 200), before: commit };
        write([...read(), turn]);
        inTurn(at.root, () => tidy(at.root)).catch(() => {});
        const since = now();
        let looks = 0, begun = false, looking = false;
        const timer = setInterval(async () => {
          if (looking) return;
          looking = true;
          const over = await done().catch(() => false);
          looking = false;
          looks += 1;
          if (!over) begun = true;
          if (now() - since < LONGEST && (!over || (!begun && looks < SLOW_START))) return;
          if (!watching.has(timer)) return;
          clearInterval(timer);
          watching.delete(timer);
          if (open.get(agent)?.id === turn.id) open.delete(agent);
          await inTurn(at.root, async () => change(turn.id, { after: await snapshot(at) })).catch(() => {});
        }, everyMs);
        timer.unref();
        watching.add(timer);
        open.set(agent, { id: turn.id, root: at.root, timer });
        return turn.id;
      } catch {
        return null;
      }
    },
    /** The turn a message of the chat started (by its words, nearest in time), and what undoing it would do. */
    async look({ agent, text, at }) {
      const said = clean(text).slice(0, 200);
      const turn = read().filter((t) => t.agent === agent && t.after && !t.undoOf && t.text === said)
        .sort((a, b) => Math.abs(a.at - (at || a.at)) - Math.abs(b.at - (at || b.at)))[0];
      if (!turn) return { available: false };
      const where = await project(turn.root);
      if (!where) return { available: false };
      const { files, kept, preview } = await inTurn(where.root, () => plan(turn, where));
      return { available: files.length > 0, turn: `${turn.id}.${preview}`, files, kept };
    },
    /** The finished turns of a chat that changed something, newest first. */
    async turns(agent) {
      const out = [];
      for (const t of read().filter((x) => x.agent === agent && x.after && !x.undoOf).reverse().slice(0, 30)) {
        try {
          const count = (await changed(t.root, t.before, t.after)).length;
          if (count) out.push({ id: t.id, at: t.at, text: t.text, files: count });
        } catch {} // the folder is gone, or its ref was tidied
      }
      return out;
    },
    /** What one turn changed: {files:[{path,status,added,removed,diff}], truncated?}, as /v1/changes gives it. */
    async diff(agent, id, mask = String) {
      const turn = must(agent, id);
      const names = (await git(turn.root, ['diff-tree', '-r', '-z', '--no-renames', '--no-commit-id', '--name-status', turn.before, turn.after])).split('\0');
      const files = [];
      let left = 1500;
      for (let i = 0; i + 1 < names.length && files.length < 100; i += 2) {
        const [code, name] = [names[i], names[i + 1]];
        const file = { path: name, status: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified', added: 0, removed: 0, diff: [] };
        files.push(file);
        if (/(^|\/)(\.env(\..*)?|.*\.(pem|key|p8|p12)|id_(rsa|ed25519|ecdsa).*|\.netrc|\.npmrc|credentials(\.json)?|.*token)$/i.test(name)) {
          file.why = 'Hidden: it may hold secrets.';
          continue;
        }
        const text = await git(turn.root, ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', turn.before, turn.after, '--', name]).catch(() => null);
        if (text === null) {
          file.why = 'Too big to show.';
          continue;
        }
        const start = text.indexOf('\n@@');
        if (start < 0 && /Binary files/.test(text)) file.why = 'Not text.';
        const lines = start < 0 ? [] : text.slice(start + 1).split('\n').filter((l) => /^[ +-]/.test(l));
        const shown = mask(lines.map((l) => l.slice(1)).join('\n')).split('\n');
        file.added = lines.filter((l) => l[0] === '+').length;
        file.removed = lines.filter((l) => l[0] === '-').length;
        file.diff = lines.slice(0, Math.min(400, left)).map((l, n) => ({ sign: l[0], text: (shown[n] ?? '').slice(0, 300) }));
        left -= file.diff.length;
        if (file.diff.length < lines.length) file.truncated = true;
      }
      return { files, ...(files.some((f) => f.truncated) || names.length > 201 ? { truncated: true } : {}) };
    },
    /** Puts back what the turn changed. Answers the id that undoes this undo. */
    async undo({ agent, turn: key }) {
      const [id, expected] = String(key).split('.');
      const turn = must(agent, id);
      const where = await project(turn.root);
      if (!where) throw new Failure(409, 'The project folder is not there.');
      return inTurn(where.root, async () => {
        // An undo is taken back by putting its own "before" again.
        const { files, kept, current, preview } = await plan(turn, where);
        if (expected !== undefined && expected !== preview) throw new Failure(409, 'The changes have moved on. Review them again.');
        if (!files.length) throw new Failure(409, 'There is nothing to put back.');
        const back = files.filter((f) => f.action !== 'remove').map((f) => f.path);
        const scratch = path.join(where.common, `crew-restore-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
        try {
          await git(where.root, ['read-tree', turn.before], scratch);
          for (let i = 0; i < back.length; i += 200) await git(where.root, ['checkout-index', '-f', '--', ...back.slice(i, i + 200)], scratch);
        } finally {
          fs.rmSync(scratch, { force: true });
        }
        for (const f of files.filter((x) => x.action === 'remove')) fs.rmSync(path.join(where.root, f.path), { force: true });
        const after = await snapshot(where);
        const undo = { id: crypto.randomBytes(8).toString('hex'), agent, root: where.root, at: now(), text: '', before: current, after, undoOf: id };
        write([...read(), undo]);
        return { ok: true, restored: files.map((f) => f.path), kept, undo: undo.id };
      });
    },
    close() {
      for (const timer of watching) clearInterval(timer);
      watching.clear();
    },
  };
}
