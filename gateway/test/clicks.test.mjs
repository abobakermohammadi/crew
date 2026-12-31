import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createGit, credentialHelper } from '../projects/git.mjs';
import { createAndroid, steps } from '../android.mjs';
import { createShare, findGh } from '../share.mjs';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clicks-')));
const envOf = (home) => ({ HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' });

test('steps are counted from the ticks', () => {
  assert.deepEqual(steps('- [x] a\n- [ ] b\n1. [X] c\ntext [x]'), { step: 2, of: 3 });
});

test('the Android click copies the kit once, commits it and starts one chat', async () => {
  const home = tmp(), kit = tmp();
  fs.writeFileSync(path.join(kit, 'PROMPT.md'), 'Build it.');
  fs.writeFileSync(path.join(kit, 'STEPS.md'), '- [ ] one\n- [ ] two\n');
  fs.mkdirSync(path.join(home, 'Work', 'Active', 'crew-android'), { recursive: true }); // taken
  const started = [];
  const env = envOf(home);
  const android = createAndroid({ dir: home, home, env, kit, git: createGit({ env }), sessions: async () => [{ id: 's1', agent: 'A1' }],
    start: async (folder, choice) => (started.push([folder, choice.task]), { sessionId: 's1' }) });
  assert.equal((await android.status()).state, 'none');
  const [a, b] = await Promise.all([android.start({ do: 'start', harness: 'claude' }), android.start({ do: 'start', harness: 'claude' })]);
  await android.start({ do: 'start', harness: 'claude' });
  assert.equal(started.length, 1);
  assert.equal(started[0][1], 'Build it.');
  assert.deepEqual([a.state, a.name, a.agent, b.name], ['building', 'crew-android-2', 'A1', 'crew-android-2']);
  assert.equal(execFileSync('git', ['-C', started[0][0], 'log', '--oneline'], { env }).toString().trim().split('\n').length, 1);
  fs.writeFileSync(path.join(started[0][0], 'STEPS.md'), '- [x] one\n- [x] two\n');
  assert.equal((await android.status()).state, 'done');
});

function fakeGh(root, visibility = 'PRIVATE') {
  const file = path.join(root, 'gh');
  fs.writeFileSync(file, `#!${process.execPath}
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(path.join(root, 'gh.log'))}, a.join(' ') + '\\n');
if (a[0] === 'api') console.log('owner');
else if (a[0] === 'repo' && a[1] === 'create') {
  execFileSync('git', ['init', '--bare', ${JSON.stringify(path.join(root, 'remote.git'))}]);
  execFileSync('git', ['remote', 'add', 'origin', ${JSON.stringify(path.join(root, 'remote.git'))}]);
} else if (a[0] === 'repo') console.log(JSON.stringify({ visibility: '${visibility}', url: 'https://example.invalid/owner/p', name: 'p' }));
else if (a[0] === 'run' && a[1] === 'list') console.log(JSON.stringify([{ databaseId: 7, status: 'completed', conclusion: 'success' }]));
else if (a[0] === 'run') fs.mkdirSync(a[a.indexOf('-D') + 1], { recursive: true });
`, { mode: 0o755 });
  return file;
}

function project(env, content = 'hello\n') {
  const folder = tmp();
  const run = (...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env });
  run('init', '-b', 'main');
  fs.writeFileSync(path.join(folder, 'a.txt'), content);
  run('add', '-A');
  run('commit', '-m', 'one');
  return folder;
}

test('share looks first, then makes a private repository and pushes the checked commit', async () => {
  const root = tmp(), env = { ...envOf(root), CREW_GH: fakeGh(root) };
  const folder = project(env);
  const share = createShare({ env, git: createGit({ env }), folderOf: async () => folder });
  const seen = await share.act({ do: 'look', project: 'p' });
  assert.deepEqual([seen.account, seen.files, seen.exists, seen.branch], ['owner', 1, false, 'main']);
  await assert.rejects(share.act({ do: 'share', project: 'p', name: '--public' }), { status: 400 });
  const done = await share.act({ do: 'share', project: 'p', name: 'p' });
  assert.equal(done.url, 'https://example.invalid/owner/p');
  assert.match(fs.readFileSync(path.join(root, 'gh.log'), 'utf8'), /repo create p --private/);
  assert.equal(execFileSync('git', ['-C', path.join(root, 'remote.git'), 'rev-list', '--count', 'main'], { env }).toString().trim(), '1');
  assert.deepEqual(await share.act({ do: 'apk' }), { state: 'green' });
  assert.equal((await share.act({ do: 'download' })).folder, path.join(folder, 'download', '7'));
});

test('a secret, a public repository or an agent run stops it before anything leaves', async () => {
  const root = tmp(), base = { ...envOf(root), CREW_GH: fakeGh(root) };
  const secret = project(base, `key = sk-ant-${'a'.repeat(40)}\n`);
  const share = createShare({ env: base, git: createGit({ env: base }), folderOf: async () => secret });
  await assert.rejects(share.act({ do: 'share', name: 'p' }), /a\.txt/);
  assert.ok(!fs.existsSync(path.join(root, 'remote.git')));

  const inRun = { ...base, CREW_RUN: 'x' };
  await assert.rejects(createShare({ env: inRun, git: createGit({ env: inRun }), folderOf: async () => secret }).act({ do: 'share' }), { status: 403 });

  const open = tmp(), env = { ...envOf(open), CREW_GH: fakeGh(open, 'PUBLIC') };
  const folder = project(env);
  execFileSync('git', ['-C', folder, 'remote', 'add', 'origin', path.join(open, 'nowhere.git')], { env });
  await assert.rejects(createShare({ env, git: createGit({ env }), folderOf: async () => folder }).act({ do: 'share' }), /public/);
});

test('the real kit: the project lies at the top and its steps are counted', async () => {
  const { steps } = await import('../android.mjs');
  const fs = await import('node:fs');
  const kit = new URL('../../android-kit/', import.meta.url);
  const { step, of } = steps(fs.readFileSync(new URL('STEPS.md', kit), 'utf8'));
  assert.equal(step, 1);
  assert.ok(of >= 10, String(of));
  for (const f of ['template/check.sh', 'template/.github/workflows/apk.yml', 'PROMPT.md', 'SPEC.md']) assert.ok(fs.existsSync(new URL(f, kit)), f);
});

test('a Windows gh path with spaces and backslashes is handed to git whole', async () => {
  assert.equal(credentialHelper('C:\\Program Files\\GitHub CLI\\gh.exe'), '!"C:/Program Files/GitHub CLI/gh.exe" auth git-credential');
  assert.equal(credentialHelper('\\\\pc\\tools $1\\gh.exe'), '!"//pc/tools \\$1/gh.exe" auth git-credential');
  assert.throws(() => credentialHelper('C:\\a" & b\\gh.exe'), { status: 403 });
  // The shell that git uses reads it back as that one program.
  const helper = credentialHelper('C:\\My Tools\\$x `y`\\gh.exe').slice(1);
  assert.equal(execFileSync('/bin/sh', ['-c', `set -- ${helper}; printf %s "$1"`]).toString(), 'C:/My Tools/$x `y`/gh.exe');
  const folder = project(envOf(tmp()));
  await assert.rejects(createGit().pushShared(folder, 'a'.repeat(40), 'main', 'C:\\"\\gh.exe'), { status: 403 });
});

test('on a PC a missing gh or git is said in its words', async () => {
  const home = tmp(), bin = tmp(), base = envOf(home);
  const folder = project(base);
  const env = { HOME: home, USERPROFILE: home, Path: bin };
  const share = createShare({ env, git: createGit({ env: base }), folderOf: async () => folder, platform: 'win32' });
  await assert.rejects(share.act({ do: 'look' }), (e) => /https:\/\/cli\.github\.com/.test(e.message) && !/brew|Terminal/.test(e.message));
  fs.writeFileSync(path.join(bin, 'gh.exe'), '');
  assert.equal(findGh(env, 'win32'), path.join(bin, 'gh.exe'));

  const none = createGit({ env: base, bin: path.join(home, 'no-git') });
  await assert.rejects(createShare({ env, git: none, folderOf: async () => folder, platform: 'win32' }).act({ do: 'look' }), /git-scm\.com\/download\/win/);
  const kit = tmp();
  fs.writeFileSync(path.join(kit, 'PROMPT.md'), 'Build it.');
  const android = createAndroid({ dir: home, home, env: base, kit, git: none, sessions: async () => [], start: async () => ({}), platform: 'win32' });
  assert.equal((await android.status()).where, path.join(home, 'Work', 'Active', 'crew-android'));
  await assert.rejects(android.start({ do: 'start' }), /git-scm/);
  assert.ok(!fs.existsSync(path.join(home, 'Work')));
});
