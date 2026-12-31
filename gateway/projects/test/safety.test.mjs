// The git safety rules: the part that must never break.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { branchName, createGit, isCrewBranch, publicRemote, remoteKey } from '../git.mjs';
import { checkFields } from '../machine.mjs';
import { scanOutgoing, secretIn } from '../scan.mjs';
import { world } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

describe('git safety', () => {
  const w = world();
  after(w.clean);
  const { repo } = w.machine('a');
  const git = createGit({ env: w.env });
  const head = () => w.git(repo, 'rev-parse', 'HEAD');

  test('only crew/ branches can be pushed: not main, no force, no delete', async () => {
    const before = w.refs();
    w.commit(repo, 'x', 'x');
    for (const branch of ['main', 'refs/heads/main', 'master', '+crew/x', 'crew/../main', 'crew/x:refs/heads/main', 'crew/', 'crew/-f', 'Crew/x', 'crew/x y', '--force', ':main']) {
      await assert.rejects(git.pushCrewBranch(repo, head(), branch), /only ever pushes/, branch);
    }
    for (const sha of ['', 'main', 'HEAD', '0'.repeat(40), `+${head()}`, '--delete']) {
      await assert.rejects(git.pushCrewBranch(repo, sha, 'crew/x'), /only ever pushes/, sha);
    }
    assert.equal(w.refs(), before);
  });

  test('the runner refuses push and everything destructive', () => {
    for (const args of [['push', 'origin', 'main'], ['reset', '--hard'], ['stash'], ['clean', '-fd'], ['rebase', 'main'], ['checkout', '.'], ['branch', '-D', 'main'],
      ['merge', 'main'], ['worktree', 'remove', '--force', 'x'], ['worktree', 'prune'], ['worktree', 'add', '--force', 'x'], ['update-ref', 'refs/heads/main', head(), ''], ['update-ref', '-d', 'refs/heads/crew/x'],
      ['fetch', 'origin', '+refs/heads/main:refs/heads/main'], ['fetch', '-f', 'origin'], ['add', '-f', '.'], ['commit', '--amend'], ['read-tree', 'HEAD'], ['config', 'a.b', 'c']]) {
      assert.throws(() => git.attempt(repo, args), /never runs/, args.join(' '));
    }
  });

  test('there are only the three known pushes in the source, never forced, and no shell', () => {
    const files = fs.readdirSync(path.join(here, '..')).filter((f) => f.endsWith('.mjs'));
    const src = files.map((f) => fs.readFileSync(path.join(here, '..', f), 'utf8')).join('\n');
    const nonGit = files.filter((f) => f !== 'git.mjs').map((f) => fs.readFileSync(path.join(here, '..', f), 'utf8')).join('\n');
    // An agent's crew/ branch (pushCrewBranch), "Share to my GitHub" (pushShared), and "Send it to Crew" (pushForkBranch).
    assert.equal(src.match(/'push', '--porcelain'/g).length, 3);
    assert.doesNotMatch(nonGit, /'push'|"push"/);
    assert.doesNotMatch(src, /'push'[^\n]*'--(force|mirror|delete|all|tags)/);
    assert.doesNotMatch(src, /shell:\s*true|execSync\(/);
  });

  test('a remote that moved on is never overwritten', async () => {
    const other = w.machine('b').repo;
    w.commit(other, 'theirs', '1');
    await git.pushCrewBranch(other, w.git(other, 'rev-parse', 'HEAD'), 'crew/shared');
    const theirs = w.refs();
    await assert.rejects(git.pushCrewBranch(repo, head(), 'crew/shared'), /newer work\. Nothing was overwritten/);
    assert.equal(w.refs(), theirs);
  });

  test('branch names keep only a-z, 0-9 and dashes', () => {
    for (const evil of ['--force; rm -rf / $(x) `y`', '../../main', 'main', '\u0000\n:refs/heads/main', 'é ünïcode 日本', '', '-'.repeat(200), 'a'.repeat(500)]) {
      const b = branchName(evil, 'request-1234');
      assert.ok(isCrewBranch(b), `${JSON.stringify(evil)} -> ${b}`);
    }
    assert.equal(branchName('Fix the login!', 'r1'), branchName('Fix the login!', 'r1'));
  });

  test('credentials never survive in a remote', () => {
    assert.equal(remoteKey('https://user:ghp_secret@github.com/O/Repo.git'), 'github.com/o/repo');
    assert.equal(remoteKey('git@github.com:O/Repo.git'), 'github.com/o/repo');
    assert.equal(remoteKey('ssh://git:pw@github.com:22/o/repo'), 'github.com/o/repo');
    assert.equal(publicRemote(remoteKey('https://x:tok@github.com/o/r')), 'https://github.com/o/r');
    assert.equal(publicRemote(remoteKey('/tmp/x.git')), undefined);
  });

  test('secrets anywhere in the outgoing commits stop the push', async () => {
    const r = w.machine('c').repo;
    const sha = () => w.git(r, 'rev-parse', 'HEAD');
    await scanOutgoing(git, r, sha());
    w.commit(r, 'ok.js', 'const password = process.env.PASSWORD;\n');
    w.commit(r, '.env.example', 'KEY=\n');
    await scanOutgoing(git, r, sha());
    const base = sha();
    const reset = () => w.git(r, 'reset', '-q', '--hard', base);
    const token = `ghp_${'a1'.repeat(18)}`;

    w.commit(r, 'a.js', `const t = "${token}";\n`);
    await assert.rejects(scanOutgoing(git, r, sha()), (e) => /GitHub token is in a\.js line 1 \(commit [0-9a-f]{7,}\)/.test(e.message) && !e.message.includes(token));
    w.commit(r, 'a.js', 'clean again\n'); // still in the history
    await assert.rejects(scanOutgoing(git, r, sha()), /GitHub token/);
    reset();
    w.commit(r, 'b.js', 'b\n', `note ${token}`);
    await assert.rejects(scanOutgoing(git, r, sha()), /is in line 1 of the message/);
    reset();
    for (const file of ['.env', 'sub dir/.env.local', 'keys/id_rsa', 'AuthKey.p8', 'credentials.json']) {
      w.commit(r, file, file.endsWith('.json') ? '{}' : '');
      await assert.rejects(scanOutgoing(git, r, sha()), /looks like a secrets file/, file);
      reset();
    }
    w.commit(r, 'long.js', 'a\nb\nc\n');
    w.commit(r, 'long.js', `a\nb\nc\nd\nkey = "${token}"\n`);
    await assert.rejects(scanOutgoing(git, r, sha()), /long\.js line 5 /);
    reset();
    w.commit(r, '.gitattributes', '*.txt -diff\n');
    w.commit(r, 'hidden.txt', `${token}\n`);
    await assert.rejects(scanOutgoing(git, r, sha()), /GitHub token/);
    reset();
    w.commit(r, 'big.txt', 'x'.repeat(5000));
    await assert.rejects(scanOutgoing(git, r, sha(), { max: 1000 }), /Could not check/);
    assert.ok(secretIn('-----BEGIN PRIVATE KEY-----'));
    assert.ok(secretIn('postgres://admin:hunter2hunter2@db.example.com/x'));
  });

  test('commands take only their typed fields', () => {
    const good = { repo: 'github.com/o/r', harness: 'claude', task: 't', requestId: 'request-1' };
    checkFields('session-start', good);
    for (const bad of [{ harness: 'bash' }, { harness: 'api' }, { model: '--dangerously-skip-permissions' }, { effort: 'high --x' }, { repo: '../x' }, { extra: 1 }, { requestId: '../../x' }, { task: 'a'.repeat(5000) }, { task: 7 }]) {
      assert.throws(() => checkFields('session-start', { ...good, ...bad }), undefined, JSON.stringify(bad));
    }
    assert.throws(() => checkFields('run', { command: 'ls' }), /does not do that/);
    assert.throws(() => checkFields('__proto__', {}), /does not do that/);
    assert.throws(() => checkFields('session-open', { repo: good.repo, harness: 'claude', requestId: 'request-1', branch: 'main', head: 'a'.repeat(40), note: 'n' }), /branch/);
  });
});
