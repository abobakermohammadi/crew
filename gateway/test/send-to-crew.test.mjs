// "Send it to Crew" and owner "From others" tests using fake `gh` and local bare repositories only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createGit, isContribBranch } from '../projects/git.mjs';
import { createShare, sanitizeContribName } from '../share.mjs';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'send-crew-')));
const envOf = (home) => ({ HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' });

function makeBare(root, name, env, initialFile = 'README.md') {
  const bare = path.join(root, `${name}.git`);
  const seed = path.join(root, `${name}-seed`);
  execFileSync('git', ['init', '--bare', '-b', 'main', bare], { env });
  execFileSync('git', ['init', '-b', 'main', seed], { env });
  fs.writeFileSync(path.join(seed, initialFile), '# Crew\n');
  execFileSync('git', ['-C', seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { env });
  execFileSync('git', ['-C', seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'base'], { env });
  execFileSync('git', ['-C', seed, 'push', bare, 'main'], { env });
  fs.rmSync(seed, { recursive: true, force: true });
  return bare;
}

function makeFakeGh(root, { login = 'friend', forkUrl, forkNameWithOwner, upstreamRepo = 'testowner/crew', prs = [], prUrl = 'https://github.com/testowner/crew/pull/42', signedIn = true } = {}) {
  const log = path.join(root, 'gh.log');
  const file = path.join(root, 'gh');
  fs.writeFileSync(file, `#!${process.execPath}
const fs = require('node:fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
if (a[0] === 'api' && a[1] === 'user') {
  if (!${JSON.stringify(signedIn)}) process.exit(1);
  console.log(${JSON.stringify(login)});
} else if (a[0] === 'repo' && a[1] === 'fork') {
  console.log('forked');
} else if (a[0] === 'repo' && a[1] === 'view') {
  console.log(JSON.stringify({ nameWithOwner: ${JSON.stringify(forkNameWithOwner ?? `${login}/crew`)}, url: ${JSON.stringify(forkUrl || '')} }));
} else if (a[0] === 'pr' && a[1] === 'create') {
  console.log(${JSON.stringify(prUrl)});
} else if (a[0] === 'pr' && a[1] === 'list') {
  console.log(JSON.stringify(${JSON.stringify(prs)}));
} else {
  process.exit(1);
}
`, { mode: 0o755 });
  return { bin: file, log: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []) };
}

function makeAndroidRepo(env, files = {}) {
  const dir = tmp();
  const run = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env });
  run('init', '-b', 'main');
  const all = {
    'PROMPT.md': 'Build the app.\n',
    'app/Main.kt': 'fun main() {}\n',
    'build/output.txt': 'ignored build output\n',
    '.gradle/cache.bin': Buffer.from([0, 1, 2]),
    'download/1/app.apk': Buffer.from([0, 1, 2, 3]),
    'local.properties': 'sdk.dir=/something\n',
    ...files,
  };
  for (const [rel, content] of Object.entries(all)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  run('add', '-A');
  run('commit', '-m', 'android app');
  return dir;
}

function makeIdeaRepo(env, upstreamBare, file = 'idea.txt', content = 'A nice small fix.\n') {
  const dir = tmp();
  execFileSync('git', ['clone', upstreamBare, dir], { env });
  fs.writeFileSync(path.join(dir, file), content);
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { env });
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'small idea'], { env });
  return dir;
}

test('Android sendLook and send place cleaned source in community/android/<name>/ on the fork only, never force', async (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const envBase = envOf(root);
  const upstreamBare = makeBare(root, 'upstream', envBase);
  const forkBare = makeBare(root, 'fork', envBase);
  const gh = makeFakeGh(root, { login: 'friend', forkUrl: forkBare, upstreamRepo: 'testowner/crew' });
  const env = { ...envBase, CREW_GH: gh.bin };
  const ownerBundle = `com.${['abo', 'baker', 'builds'].join('')}.crew.desktop`;
  const androidDir = makeAndroidRepo(env, { 'app/Config.kt': `val id = "${ownerBundle}"\n` });

  const gitCalls = [];
  const git = createGit({ env, onCall: (_, args) => gitCalls.push(args) });
  const share = createShare({
    env,
    git,
    folderOf: async () => androidDir,
    upstream: 'testowner/crew',
    upstreamUrl: upstreamBare,
    denyWords: ['SecretProject'],
    includeLocalIdentity: false,
  });

  const seen = await share.act({ do: 'sendLook', android: true, name: 'pixel-9' });
  assert.equal(seen.account, 'friend');
  assert.equal(seen.kind, 'android');
  assert.equal(seen.branch, 'android/pixel-9');
  assert.equal(seen.files, 3); // PROMPT.md, app/Main.kt, app/Config.kt (no build outputs)
  assert.equal(seen.public, true);
  assert.equal(seen.replaced, 1);
  assert.match(seen.plain, /public.*everybody can see/i);
  assert.match(seen.note, /What changed:/);
  assert.match(seen.note, /Tried on/);
  assert.match(seen.note, /What does not work/);

  const beforeUpstream = execFileSync('git', ['-C', upstreamBare, 'for-each-ref'], { env }).toString();
  const done = await share.act({ do: 'send', android: true, name: 'pixel-9', title: 'Android Pixel 9 build', note: 'Tried on Pixel 9.\nNo push alerts yet.' });
  assert.equal(done.url, 'https://github.com/testowner/crew/pull/42');
  assert.equal(done.branch, 'android/pixel-9');
  assert.equal(done.fork, 'friend/crew');

  // Forked without cloning.
  const ghCalls = gh.log();
  assert.ok(ghCalls.some((c) => c[0] === 'repo' && c[1] === 'fork' && c[2] === 'testowner/crew' && c.includes('--clone=false')));
  assert.ok(ghCalls.some((c) => c[0] === 'pr' && c[1] === 'create' && c.includes('--head') && c.includes('friend:android/pixel-9') && c.includes('Tried on Pixel 9.\nNo push alerts yet.')));

  // Never pushed to the owner's repository.
  assert.equal(execFileSync('git', ['-C', upstreamBare, 'for-each-ref'], { env }).toString(), beforeUpstream);

  // Never used force or +refspec.
  for (const args of gitCalls) {
    assert.ok(!args.includes('--force') && !args.includes('-f'), `unexpected force in ${args.join(' ')}`);
    if (args[0] === 'push') assert.ok(!args.some((a) => a.startsWith('+')), `unexpected + refspec in ${args.join(' ')}`);
  }

  // Branch on fork has community/android/pixel-9/ on top of main without build outputs, and bundle ID replaced.
  const tree = execFileSync('git', ['-C', forkBare, 'ls-tree', '-r', '--name-only', 'android/pixel-9'], { env }).toString().trim().split('\n');
  assert.ok(tree.includes('README.md'));
  assert.ok(tree.includes('community/android/pixel-9/PROMPT.md'));
  assert.ok(tree.includes('community/android/pixel-9/app/Main.kt'));
  assert.ok(tree.includes('community/android/pixel-9/app/Config.kt'));
  assert.ok(!tree.some((f) => f.includes('build/') || f.includes('.gradle/') || f.includes('download/') || f.endsWith('.apk') || f.endsWith('local.properties')));
  const cfg = execFileSync('git', ['-C', forkBare, 'show', 'android/pixel-9:community/android/pixel-9/app/Config.kt'], { env }).toString();
  assert.match(cfg, /com\.yourname\.crew\.desktop/);
  assert.ok(!cfg.includes(ownerBundle));
});

test('idea send pushes idea/<name> strictly to the fork even when origin points to upstream', async (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const envBase = envOf(root);
  const upstreamBare = makeBare(root, 'upstream', envBase);
  const forkBare = makeBare(root, 'fork', envBase);
  const gh = makeFakeGh(root, { login: 'friend', forkUrl: forkBare, upstreamRepo: 'testowner/crew' });
  const env = { ...envBase, CREW_GH: gh.bin };
  const ideaDir = makeIdeaRepo(env, upstreamBare);

  const beforeUpstream = execFileSync('git', ['-C', upstreamBare, 'for-each-ref'], { env }).toString();
  const gitCalls = [];
  const share = createShare({
    env,
    git: createGit({ env, onCall: (_, args) => gitCalls.push(args) }),
    folderOf: async () => ideaDir,
    upstream: 'testowner/crew',
    upstreamUrl: upstreamBare,
    denyWords: ['SecretProject'],
    includeLocalIdentity: false,
  });

  const seen = await share.act({ do: 'sendLook', project: 'crew', name: 'fix-typo' });
  assert.equal(seen.branch, 'idea/fix-typo');
  assert.equal(seen.files, 1);

  const done = await share.act({ do: 'send', project: 'crew', name: 'fix-typo', title: 'Fix typo', note: 'Small doc fix.' });
  assert.equal(done.branch, 'idea/fix-typo');
  assert.equal(execFileSync('git', ['-C', upstreamBare, 'for-each-ref'], { env }).toString(), beforeUpstream);
  const forkRefs = execFileSync('git', ['-C', forkBare, 'for-each-ref'], { env }).toString();
  assert.match(forkRefs, /refs\/heads\/idea\/fix-typo/);
  for (const args of gitCalls) {
    assert.ok(!args.includes('--force') && !args.includes('-f'));
  }
});

test('stops on planted secrets (including earlier commits) and private names before forking or pushing', async (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const envBase = envOf(root);
  const upstreamBare = makeBare(root, 'upstream', envBase);
  const forkBare = makeBare(root, 'fork', envBase);
  const gh = makeFakeGh(root, { login: 'friend', forkUrl: forkBare, upstreamRepo: 'testowner/crew' });
  const env = { ...envBase, CREW_GH: gh.bin };

  // 1) Planted secret in an earlier commit that was later removed.
  const dir = makeIdeaRepo(env, upstreamBare, 'leak.txt', `token = sk-ant-${'x'.repeat(32)}\n`);
  fs.unlinkSync(path.join(dir, 'leak.txt'));
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { env });
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'remove leak'], { env });

  const mk = (folder) => createShare({
    env,
    git: createGit({ env }),
    folderOf: async () => folder,
    upstream: 'testowner/crew',
    upstreamUrl: upstreamBare,
    denyWords: ['PrivateClient'],
    includeLocalIdentity: false,
  });

  await assert.rejects(mk(dir).act({ do: 'sendLook', name: 'clean' }), /leak\.txt/);
  await assert.rejects(mk(dir).act({ do: 'send', name: 'clean' }), /leak\.txt/);
  assert.ok(!gh.log().some((c) => c[0] === 'repo' && c[1] === 'fork'));

  // 2) Private email / denied name / owner bundle ID in an idea commit.
  const mailDir = makeIdeaRepo(env, upstreamBare, 'note.txt', `mail me at ${['someone', 'example.com'].join('@')}\n`);
  await assert.rejects(mk(mailDir).act({ do: 'send', name: 'mail' }), /mail address/);

  const deniedDir = makeIdeaRepo(env, upstreamBare, 'note.txt', 'work for PrivateClient\n');
  await assert.rejects(mk(deniedDir).act({ do: 'send', name: 'denied' }), /denied name/);

  const ownerBundle = `com.${['abo', 'baker', 'builds'].join('')}.crew.desktop`;
  const bundleDir = makeIdeaRepo(env, upstreamBare, 'id.txt', `${ownerBundle}\n`);
  await assert.rejects(mk(bundleDir).act({ do: 'send', name: 'bundle' }), /owner bundle id/);
});

test('refuses agent run, pushes pointed at upstream, bad branch names, and missing/signed-out gh', async (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const envBase = envOf(root);
  const upstreamBare = makeBare(root, 'upstream', envBase);
  const forkBare = makeBare(root, 'fork', envBase);
  const ideaDir = makeIdeaRepo(envBase, upstreamBare);

  // Refused inside agent run (CREW_RUN).
  const ghOk = makeFakeGh(root, { login: 'friend', forkUrl: forkBare, upstreamRepo: 'testowner/crew' });
  const inRunEnv = { ...envBase, CREW_GH: ghOk.bin, CREW_RUN: 'agent-1' };
  const inRun = createShare({ env: inRunEnv, git: createGit({ env: inRunEnv }), folderOf: async () => ideaDir, upstream: 'testowner/crew', upstreamUrl: upstreamBare, includeLocalIdentity: false });
  await assert.rejects(inRun.act({ do: 'send', name: 'ok' }), { status: 403 });

  // Refused if gh repo view points at the upstream repo itself.
  const ghTrap = makeFakeGh(root, { login: 'testowner', forkUrl: upstreamBare, forkNameWithOwner: 'testowner/crew', upstreamRepo: 'testowner/crew' });
  const trapEnv = { ...envBase, CREW_GH: ghTrap.bin };
  const trap = createShare({ env: trapEnv, git: createGit({ env: trapEnv }), folderOf: async () => ideaDir, upstream: 'testowner/crew', upstreamUrl: upstreamBare, includeLocalIdentity: false });
  await assert.rejects(trap.act({ do: 'send', name: 'ok' }), { status: 403 });

  // Direct pushForkBranch guards.
  const git = createGit({ env: envBase });
  await assert.rejects(git.pushForkBranch(ideaDir, 'a'.repeat(40), 'main', null, forkBare, upstreamBare), { status: 403 });
  await assert.rejects(git.pushForkBranch(ideaDir, 'a'.repeat(40), 'idea/ok', null, upstreamBare, upstreamBare), { status: 403 });
  assert.equal(isContribBranch('android/my-phone'), true);
  assert.equal(isContribBranch('idea/fix-1'), true);
  assert.equal(isContribBranch('main'), false);
  assert.equal(sanitizeContribName('My Pixel 9!'), 'my-pixel-9');

  // Missing gh and signed-out gh show official page.
  const noGhEnv = { HOME: root, PATH: path.join(root, 'empty') };
  const noGh = createShare({ env: noGhEnv, git: createGit({ env: envBase }), folderOf: async () => ideaDir, includeLocalIdentity: false });
  await assert.rejects(noGh.act({ do: 'sendLook', name: 'ok' }), /https:\/\/cli\.github\.com/);

  const ghOut = makeFakeGh(root, { signedIn: false });
  const outEnv = { ...envBase, CREW_GH: ghOut.bin };
  const signedOut = createShare({ env: outEnv, git: createGit({ env: outEnv }), folderOf: async () => ideaDir, includeLocalIdentity: false });
  await assert.rejects(signedOut.act({ do: 'sendLook', name: 'ok' }), /gh auth login.*https:\/\/cli\.github\.com/);
});

test('POST /v1/share refuses web pages (Origin header) and non-loopback addresses', async () => {
  const { createProjects } = await import('../projects/engine.mjs');
  const root = tmp();
  try {
    const projects = createProjects({ dir: root, home: root, env: envOf(root), allSessions: async () => [] });
    const handler = projects.routes({ json: async () => ({ do: 'sendLook' }), seconds: () => 0 })['POST /v1/share'];
    await assert.rejects(handler({ socket: { remoteAddress: '127.0.0.1' }, headers: { origin: 'https://evil.example' } }), { status: 403 });
    await assert.rejects(handler({ socket: { remoteAddress: ['192', '168', '1', '50'].join('.') }, headers: {} }), { status: 403 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fromOthers returns open PRs only when signed in as the repository owner', async (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const envBase = envOf(root);
  const samplePrs = [
    { number: 7, title: 'Pixel 9 build', author: { login: 'pal' }, files: [{ path: 'community/android/pixel-9/README.md' }], url: 'https://github.com/testowner/crew/pull/7' },
    { number: 8, title: 'Bad link', author: { login: 'x' }, files: [], url: 'javascript:alert(1)' },
  ];

  const ghFriend = makeFakeGh(root, { login: 'pal', upstreamRepo: 'testowner/crew', prs: samplePrs });
  const friendShare = createShare({ env: { ...envBase, CREW_GH: ghFriend.bin }, git: createGit({ env: envBase }), folderOf: async () => null, upstream: 'testowner/crew', includeLocalIdentity: false });
  assert.deepEqual(await friendShare.act({ do: 'fromOthers' }), { owner: false, pulls: [] });

  const ghOwner = makeFakeGh(root, { login: 'testowner', upstreamRepo: 'testowner/crew', prs: samplePrs });
  const ownerShare = createShare({ env: { ...envBase, CREW_GH: ghOwner.bin }, git: createGit({ env: envBase }), folderOf: async () => null, upstream: 'testowner/crew', includeLocalIdentity: false });
  const res = await ownerShare.act({ do: 'fromOthers' });
  assert.equal(res.owner, true);
  assert.equal(res.pulls.length, 1);
  assert.deepEqual(res.pulls[0], {
    number: 7,
    title: 'Pixel 9 build',
    author: 'pal',
    files: ['community/android/pixel-9/README.md'],
    fileCount: 1,
    url: 'https://github.com/testowner/crew/pull/7',
  });
});
