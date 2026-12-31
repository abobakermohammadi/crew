// Filling a new worktree without copying: on macOS a file clone shares its blocks with the original until
// one of them is written. Files that equal the wanted commit are cloned from the main checkout, the rest
// git writes as usual; rebuildable folders (node_modules, .build …) come as clones too, so nothing has to
// be installed first. Never a link to the original, and ignored files such as .env stay behind unless the
// owner allowed them for this project. Elsewhere this is an ordinary checkout.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gitEnv } from './git.mjs';

// .venv is left out: its scripts name the original by full path and would install into it.
const BRING = new Set(['node_modules', '.build', 'build', 'dist', 'target', '.next', '.turbo', 'DerivedData', 'Pods', '.gradle']);
const SECRET = /^\.env(\..*)?$/;
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'gc.auto=0'];

const run = (cmd, args, { input, ...opts } = {}) => new Promise((resolve) => {
  const child = execFile(cmd, args, { timeout: 600_000, maxBuffer: 64 << 20, ...opts }, (error, out) => resolve({ ok: !error, out: String(out) }));
  if (input !== undefined) child.stdin.end(input);
});

/** The owner's per-project yes to taking .env files along: "copyEnv": ["/path/to/repo"] in gateway.json. */
export function envAllowed(dir, main) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'gateway.json'), 'utf8')).copyEnv.includes(main);
  } catch {
    return false;
  }
}

/**
 * `dir` is a worktree just added with --no-checkout; `main` the checkout to clone from.
 * -> {cloned, written, folders}. Throws only when the files could not be put there at all.
 */
export async function fillWorktree({ main, dir, env = process.env, secrets = false, platform = process.platform }) {
  const git = (cwd, args, input) => run('git', [...SAFE, ...args], { cwd, env: { ...gitEnv(env), GIT_OPTIONAL_LOCKS: '0' }, input });
  const must = async (args, input) => {
    const r = await git(dir, args, input);
    if (!r.ok) throw new Error(`git ${args[0]} did not work`);
    return r.out;
  };
  await must(['read-tree', 'HEAD']);
  const files = (await must(['ls-files', '-s', '-z'])).split('\0').filter(Boolean).map((l) => ({ mode: l.slice(0, 6), file: l.slice(l.indexOf('\t') + 1) }));
  // What differs from the commit over there is not taken; git writes it.
  const head = (await must(['rev-parse', 'HEAD'])).trim();
  const diff = await git(main, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', head, '--']);
  const differs = new Set(diff.ok ? diff.out.split('\0') : files.map((f) => f.file));

  const can = platform === 'darwin';
  let cloned = 0;
  const rest = [];
  // `cp -c` clones (Node cannot on macOS). One call takes the files of one folder.
  const folderFiles = new Map();
  for (const { mode, file } of files) {
    if (!can || differs.has(file) || !mode.startsWith('100') || !fs.lstatSync(path.join(main, file), { throwIfNoEntry: false })?.isFile()) rest.push(file);
    else {
      const at = path.dirname(file);
      folderFiles.set(at, [...(folderFiles.get(at) || []), file]);
    }
  }
  const batches = [...folderFiles].flatMap(([at, list]) => Array.from({ length: Math.ceil(list.length / 400) }, (_, i) => [at, list.slice(i * 400, (i + 1) * 400)]));
  const clone = async ([at, list]) => {
    const to = path.join(dir, at);
    await fs.promises.mkdir(to, { recursive: true });
    if ((await run('/bin/cp', ['-c', '--', ...list.map((f) => path.join(main, f)), to])).ok) cloned += list.length;
    else rest.push(...list);
  };
  for (let i = 0; i < batches.length; i += 8) await Promise.all(batches.slice(i, i + 8).map(clone));
  if (rest.length) await must(['checkout-index', '-f', '-z', '--stdin'], `${rest.join('\0')}\0`);
  await git(dir, ['update-index', '-q', '--refresh']);
  // Line endings or filters can make a clone differ from what git would write: then git writes it all.
  if ((await must(['status', '--porcelain', '--untracked-files=no'])).trim()) await must(['checkout-index', '-f', '-a']);

  const folders = [];
  if (can) {
    const ignored = await git(main, ['ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z']);
    for (const entry of ignored.ok ? ignored.out.split('\0') : []) {
      const folder = entry.endsWith('/');
      const name = entry.replace(/\/$/, '');
      if (!name || !(folder ? BRING.has(path.basename(name)) : secrets && SECRET.test(path.basename(name)))) continue;
      const from = path.join(main, name);
      const to = path.join(dir, name);
      // Not a worktree inside the checkout itself, and nothing on top of what the commit has.
      if (dir === from || dir.startsWith(from + path.sep) || fs.lstatSync(to, { throwIfNoEntry: false })) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (!(await run('/bin/cp', ['-Rc', from, to])).ok) {
        fs.rmSync(to, { recursive: true, force: true });
        continue;
      }
      folders.push(name);
      if (folder) await relink(to, main, dir);
    }
  }
  return { cloned, written: rest.length, folders };
}

// A link by full path into the original would let a write go there: point it into the copy.
async function relink(folder, main, dir) {
  const found = await run('/usr/bin/find', [folder, '-type', 'l', '-print0']);
  for (const link of found.out.split('\0').filter(Boolean)) {
    const to = fs.readlinkSync(link);
    if (to !== main && !to.startsWith(main + path.sep)) continue;
    fs.unlinkSync(link);
    fs.symlinkSync(dir + to.slice(main.length), link);
  }
}
