// The owner's Commit button: exactly the listed files, their message, and nothing with a secret in it.
// No push, no pull request, no hooks (an agent could have written one), and nothing by itself.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { secretIn } from './projects/scan.mjs';

const SECRET_FILE = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p8|p12|keychain.*)|id_(rsa|ed25519|ecdsa)[^/]*|\.netrc|\.npmrc|credentials(\.json)?)$/i;
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off'];
const BIG = 5 * 1024 * 1024;

const run = (cwd, args, env) => new Promise((resolve) => {
  execFile('git', [...SAFE, ...args], { cwd, env: { ...env, GIT_TERMINAL_PROMPT: '0' }, timeout: 60_000, maxBuffer: 32 << 20 },
    (error, out, err) => resolve({ ok: !error, out: String(out), err: String(err) }));
});

async function status(cwd, env) {
  const top = cwd && (await run(cwd, ['rev-parse', '--show-toplevel'], env));
  if (!top?.ok) throw new Failure(409, 'Not a git folder.');
  const root = top.out.trim();
  const listed = await run(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'], env);
  if (!listed.ok) throw new Failure(409, 'Git could not read the folder.');
  const files = listed.out.split('\0').filter((e) => e.length > 3).map((e) => ({
    path: e.slice(3), status: e.slice(0, 2).includes('D') ? 'deleted' : e.startsWith('??') || e[0] === 'A' ? 'added' : 'modified',
    conflict: /^(DD|AU|UD|UA|DU|AA|UU)/.test(e),
  }));
  return { root, files };
}

/** Why a file may not be committed, or null. Only what the commit would add is read. */
async function refusal(root, file, env) {
  if (SECRET_FILE.test(file.path)) return 'looks like a secrets file';
  if (file.status === 'deleted') return fs.lstatSync(path.join(root, file.path), { throwIfNoEntry: false }) ? 'has been replaced' : null;
  let added;
  if (file.status === 'added') {
    const full = path.join(root, file.path);
    const s = fs.lstatSync(full, { throwIfNoEntry: false });
    if (!s?.isFile()) return null;
    if (s.size > BIG) return 'is too big to check';
    // In one piece, byte for byte: every pattern is plain letters, and pictures are mostly long rows of bytes.
    added = [await fs.promises.readFile(full, 'latin1')];
  } else {
    const diff = await run(root, ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--text', '--unified=0', 'HEAD', '--', file.path], env);
    if (!diff.ok) return 'could not be checked';
    added = diff.out.split('\n').filter((l) => l.startsWith('+')).map((l) => l.slice(1));
  }
  for (const line of added) {
    const kind = secretIn(line);
    if (kind) return `holds ${kind}`;
  }
  return null;
}

function suggest(files) {
  const names = files.slice(0, 3).map((f) => path.basename(f.path)).join(', ');
  const verb = files.every((f) => f.status === 'added') ? 'Add' : files.every((f) => f.status === 'deleted') ? 'Remove' : 'Change';
  return `${verb} ${names}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
}

/** -> {files:[{path,status,why?}], message} */
export async function plan(cwd, env = process.env) {
  const { root, files } = await status(cwd, env);
  const some = files.slice(0, 500);
  const out = new Array(some.length);
  let next = 0;
  // A few at a time: git is started once for each changed file.
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < some.length) {
      const i = next++;
      const f = some[i];
      const why = f.conflict ? 'has a conflict to solve first' : await refusal(root, f, env);
      out[i] = { path: f.path, status: f.status, ...(why ? { why } : {}) };
    }
  }));
  const can = out.filter((f) => !f.why);
  return { files: out, message: can.length ? suggest(can) : '' };
}

export async function commit(cwd, { message, files } = {}, env = process.env) {
  if (typeof message !== 'string' || !message.trim() || message.length > 4000) throw new Failure(400, 'Write what the commit is for.');
  if (!Array.isArray(files) || !files.length || files.length > 500) throw new Failure(400, 'Which files?');
  const { root, files: now } = await status(cwd, env);
  // Only files git itself lists as changed, checked again at this moment.
  const chosen = files.map((p) => now.find((f) => f.path === p));
  if (chosen.some((f) => !f)) throw new Failure(409, 'The files changed meanwhile. Look again.');
  for (const f of chosen) {
    const why = f.conflict ? 'has a conflict to solve first' : await refusal(root, f, env);
    if (why) throw new Failure(409, `Not committed: ${path.basename(f.path)} ${why}.`);
  }
  const paths = chosen.map((f) => f.path);
  const add = await run(root, ['--literal-pathspecs', 'add', '-A', '--', ...paths], env);
  // Only these paths: whatever else the owner had staged stays staged.
  const made = add.ok && (await run(root, ['--literal-pathspecs', 'commit', '--no-verify', '--only', '-m', message.trim(), '--', ...paths], env));
  if (!made?.ok) throw new Failure(409, /user\.(name|email)/.test(made?.err || '') ? 'Set your git name and email first.' : 'Git would not commit these files.');
  return { ok: true, commit: (await run(root, ['rev-parse', '--short', 'HEAD'], env)).out.trim(), files: paths.length };
}
