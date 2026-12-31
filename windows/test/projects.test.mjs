import { selfSigned } from '../../gateway/selfcert.mjs';
// The project commands on the PC side: bundled, typed, run beside the command loop, and Windows paths.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PROJECTS } from '../bundle.mjs';
import { createHelper } from '../helper.mjs';
import { FILES } from '../install.mjs';
import { findCheckout, remoteKey } from '../lib/projects/git.mjs';
import { createSender, argvFor, resolveCli } from '../send.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-win-')));
after(() => fs.rmSync(home, { recursive: true, force: true }));

test('the engine is bundled, installed and the same as the gateway copy', () => {
  for (const f of PROJECTS) {
    assert.ok(FILES.includes(`lib/projects/${f}`), f);
    const source = path.join(root, '..', 'gateway', 'projects', f);
    if (fs.existsSync(source)) assert.equal(fs.readFileSync(path.join(root, 'lib', 'projects', f), 'utf8'), fs.readFileSync(source, 'utf8'), `run node windows/bundle.mjs (${f})`);
  }
});

test('Windows paths: remotes, npm shims and choice flags', () => {
  assert.equal(remoteKey('C:\\repos\\App.git'), 'file/c:/repos/app');
  assert.equal(remoteKey('https://me:secret@github.com/O/App.git'), 'github.com/o/app');
  const files = new Set(['C:\\Users\\A\\AppData\\Roaming\\npm\\codex.cmd', 'C:\\Users\\A\\AppData\\Roaming\\npm\\node_modules\\codex\\bin\\codex.js']);
  const cli = resolveCli('codex', {
    platform: 'win32', env: { APPDATA: 'C:\\Users\\A\\AppData\\Roaming', Path: '' }, node: 'C:\\node\\node.exe',
    exists: (f) => files.has(f), readFile: () => '"%_prog%" "%dp0%\\node_modules\\codex\\bin\\codex.js" %*',
  });
  assert.deepEqual(cli, { cmd: 'C:\\node\\node.exe', pre: ['C:\\Users\\A\\AppData\\Roaming\\npm\\node_modules\\codex\\bin\\codex.js'] });
  assert.deepEqual(argvFor('Claude Code', 's1', 'hi', ['--model=opus']).slice(-3), ['--model=opus', '--resume', 's1']);
  assert.deepEqual(argvFor('Codex', 's1', 'hi', ['--model=x']).slice(-3), ['--model=x', 's1', 'hi']);
});

const noGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return false;
  } catch {
    return 'git is not installed here';
  }
})();
test('project commands run beside the command loop, tell their steps, and take nothing else', { skip: noGit }, async () => {
  // A repo, a fake claude and a fake gateway.
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  fs.writeFileSync(path.join(home, 'gitconfig'), '[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n');
  const repo = path.join(home, 'Work', 'Active', 'app');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/o/app.git');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(repo, 'config', 'url.' + path.join(home, 'nowhere') + '.insteadOf', 'https://github.com/o/app.git');
  const fake = path.join(home, 'claude.cjs');
  fs.writeFileSync(fake, `if (process.argv[2] === 'auth') console.log('{"loggedIn": true}'); else require('fs').writeFileSync('${path.join(home, 'argv.json').replaceAll('\\', '/')}', JSON.stringify(process.argv.slice(2)));`);

  const made = selfSigned();
  const posts = [];
  const server = https.createServer(made, async (req, res) => {
    const chunks = [];
    for await (const d of req) chunks.push(d);
    posts.push({ path: req.url.split('?')[0], body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : null });
    res.writeHead(200);
    res.end('{"ok":true}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const fp = crypto.createHash('sha256').update(new crypto.X509Certificate(made.cert).raw).digest('hex');

  const helper = createHelper({
    config: { name: 'Desk PC', urls: [`https://127.0.0.1:${server.address().port}`], token: 'x'.repeat(43), fp },
    home, env, dir: path.join(home, 'crew'), sender: createSender({ env, resolve: () => null }), listProcesses: async () => [],
    projects: { minFree: 1, launch: { earlyMs: 8000 }, resolveCli: (n) => (n === 'claude' ? { cmd: process.execPath, pre: [fake] } : null) },
  });
  const result = (id) => posts.find((p) => p.path === '/v1/machine/result' && p.body.id === id)?.body;
  try {
    // Both are handed over at once: the quick one does not wait for the slow one.
    await Promise.all([
      helper.command({ id: 'c-start', type: 'session-start', repo: 'github.com/o/app', harness: 'claude', task: 'tidy up', requestId: 'request-0001' }),
      helper.command({ id: 'c-bad', type: 'run', command: 'calc' }),
      helper.command({ id: 'c-extra', type: 'session-start', repo: 'github.com/o/app', harness: 'claude', task: 't', requestId: 'request-0002', cwd: 'C:\\Windows' }),
    ]);
    const done = result('c-start');
    assert.equal(done.ok, true, done.error);
    assert.ok(done.lines.length >= 2);
    assert.ok(posts.some((p) => p.path === '/v1/machine/progress' && p.body.id === 'c-start'));
    assert.ok(!JSON.stringify(done).includes(home));
    assert.ok(JSON.parse(fs.readFileSync(path.join(home, 'argv.json'), 'utf8')).includes('acceptEdits'));
    assert.deepEqual(result('c-bad'), { name: 'Desk PC', id: 'c-bad', ok: false, error: 'This PC does not do that.' });
    assert.equal(result('c-extra').ok, false);
    await helper.command({ id: 'c-scan', type: 'project-scan' });
    assert.equal(result('c-scan').result.repos[0].key, 'github.com/o/app');
    assert.equal(result('c-scan').result.repos[0].worktrees.count, 1);
  } finally {
    helper.stop();
    server.closeAllConnections();
    server.close();
  }
});

test('findCheckout follows a gitdir file', () => {
  const repo = path.join(home, 'r');
  fs.mkdirSync(path.join(repo, '.git', 'worktrees', 'w'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'worktrees', 'w', 'commondir'), '../..\n');
  fs.mkdirSync(path.join(home, 'w'));
  fs.writeFileSync(path.join(home, 'w', '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'w')}\n`);
  const c = findCheckout(path.join(home, 'w'), home);
  assert.deepEqual([c.linked, c.commonDir], [true, path.join(repo, '.git')]);
});
