// The real runner against a fake command line written in the temp folder. No claude or codex here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { test } from 'node:test';
import { createLogins } from '../../gateway/projects/logins.mjs';
import { createBudget } from '../budget.mjs';
import { claudeArgs, codexArgs, createRunner } from '../runner.mjs';
import { countPassed, onlyAdds, sortChanges, testChanges } from '../proof.mjs';
import { createSkills } from '../skills.mjs';
import { until } from './helpers.mjs';

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function fakeCli(t, script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rooms-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'cli');
  fs.writeFileSync(file, `#!${process.execPath}\n${script}`, { mode: 0o700 });
  return { dir, file };
}

test('no role ever gets a permission bypass', () => {
  for (const access of ['none', 'read', 'web', 'write']) {
    const all = [...claudeArgs({ system: 's', access, model: 'opus' }), ...codexArgs({ access, model: 'm', effort: 'low' })].join(' ');
    assert.doesNotMatch(all, /bypass|dangerous|danger-full/i);
  }
  assert.ok(codexArgs({ access: 'write' }).join(' ').includes('workspace-write'));
  assert.ok(codexArgs({ access: 'none' }).join(' ').includes('read-only'));
  assert.ok(!claudeArgs({ system: 's', access: 'write' }).join(' ').includes('Bash'));
});

test('reads both CLIs, keeps API keys out, and names a limit', async (t) => {
  const { dir, file } = fakeCli(t, `
    let input = '';
    process.stdin.on('data', (d) => (input += d)).on('end', () => {
      const codex = process.argv.includes('exec');
      const say = JSON.stringify({ key: process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY || null, got: input.includes('PROMPT') });
      const out = (o) => console.log(JSON.stringify(o));
      if (input.includes('LIMIT')) return out(codex ? { type: 'turn.failed', error: { message: 'You hit your usage limit' } } : { type: 'result', is_error: true, result: 'usage limit reached' });
      if (codex) (out({ type: 'item.completed', item: { type: 'agent_message', text: say } }), out({ type: 'turn.completed' }));
      else out({ type: 'result', subtype: 'success', result: say });
    });`);
  const runner = createRunner({ dir, claudePath: file, codexPath: file, env: { ...process.env, ANTHROPIC_API_KEY: 'x', OPENAI_API_KEY: 'y' } });
  for (const harness of ['claude', 'codex']) {
    const { text } = await runner.run({ member: { harness }, system: 's', prompt: 'PROMPT', timeoutMs: 10_000 });
    assert.deepEqual(JSON.parse(text), { key: null, got: true });
    await assert.rejects(runner.run({ member: { harness }, system: 's', prompt: 'LIMIT', timeoutMs: 10_000 }), { code: 'limit' });
  }
});

test('a time limit or abort kills the whole process group', async (t) => {
  const { dir, file } = fakeCli(t, `
    const { spawn } = require('node:child_process');
    process.on('SIGTERM', () => {});
    const kid = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'], { stdio: 'ignore' });
    require('node:fs').appendFileSync(process.argv[1] + '.pids', process.pid + ' ' + kid.pid + ' ');
    setInterval(() => {}, 1000);`);
  const runner = createRunner({ dir, claudePath: file, killMs: 100 });
  const pids = () => (fs.existsSync(`${file}.pids`) ? fs.readFileSync(`${file}.pids`, 'utf8').trim().split(' ').map(Number) : []);
  await assert.rejects(runner.run({ member: { harness: 'claude' }, system: 's', prompt: 'p', timeoutMs: 8000 }), { code: 'timeout' });
  const abort = new AbortController();
  const running = runner.run({ member: { harness: 'claude' }, system: 's', prompt: 'p', signal: abort.signal, timeoutMs: 60_000 });
  await until(() => pids().length === 4);
  abort.abort();
  await assert.rejects(running, { code: 'stopped' });
  await until(() => pids().every((p) => !alive(p)));
});

test('recover kills what an earlier gateway left, and nothing whose start time differs', async (t) => {
  const { dir, file } = fakeCli(t, 'setInterval(() => {}, 1000);');
  const first = createRunner({ dir, claudePath: file, killMs: 100 });
  const abort = new AbortController();
  const running = first.run({ member: { harness: 'claude' }, system: 's', prompt: 'p', signal: abort.signal, timeoutMs: 20_000 }).catch((e) => e);
  const procs = path.join(dir, 'procs.json');
  const saved = await until(() => fs.existsSync(procs) && JSON.parse(fs.readFileSync(procs, 'utf8'))[0]);
  fs.writeFileSync(procs, JSON.stringify([[saved[0], 'Mon Jan  1 00:00:00 1990']]));
  await createRunner({ dir }).recover();
  assert.ok(alive(saved[0]));
  fs.writeFileSync(procs, JSON.stringify([saved]));
  await createRunner({ dir }).recover();
  await running;
  assert.ok(!alive(saved[0]));
  abort.abort();
});

test('the check command runs, and reports a failure', async (t) => {
  const { dir } = fakeCli(t, '');
  const runner = createRunner({ dir });
  assert.equal((await runner.check({ cwd: dir, command: [process.execPath, '-e', '0'] })).ok, true);
  assert.equal((await runner.check({ cwd: dir, command: [process.execPath, '-e', 'process.exit(2)'] })).ok, false);
  assert.equal(await runner.check({ cwd: dir }), null);
});

test('Antigravity: text only, deny rules and sandbox, and never as a worker', async (t) => {
  const { dir, file } = fakeCli(t, `
    let input = '';
    process.stdin.on('data', (d) => (input += d)).on('end', () => {
      const said = JSON.stringify({ args: process.argv.slice(2).join(' '), got: input.includes('PROMPT') });
      console.log(JSON.stringify({ event: 'result', result: { response: said } }));
    });`);
  const runner = createRunner({ dir, agyPath: file });
  const { text } = await runner.run({ member: { harness: 'antigravity', role: 'advisor', model: 'gemini-x' }, system: 's', prompt: 'PROMPT', access: 'none' });
  const { args, got } = JSON.parse(text);
  assert.ok(got);
  assert.match(args, /--mode plan --sandbox/);
  assert.match(args, /"deny":\["command\(\*\)"/);
  assert.doesNotMatch(args, /dangerous/);
  await assert.rejects(runner.run({ member: { harness: 'antigravity', role: 'worker' }, system: 's', prompt: 'p', access: 'write' }), /only advises/);
});

test('a soft stop ends after the step it is on and leaves the session id', async (t) => {
  const { dir, file } = fakeCli(t, `
    const out = (o) => console.log(JSON.stringify(o));
    out({ type: 'thread.started', thread_id: 'thread-abcdef12' });
    setInterval(() => out({ type: 'item.completed', item: { type: 'command_execution' } }), 30);`);
  const runner = createRunner({ dir, codexPath: file, killMs: 100 });
  const soft = new AbortController();
  let session;
  const running = runner.run({ member: { harness: 'codex' }, system: 's', prompt: 'p', access: 'write', cwd: dir, soft: soft.signal, onSession: (id) => (session = id) });
  await until(() => session === 'thread-abcdef12');
  soft.abort();
  await assert.rejects(running, { code: 'limit_stop' });
  const args = codexArgs({ access: 'write', resume: session });
  assert.deepEqual([args[0], args[1], args.at(-2), args.at(-1)], ['exec', 'resume', session, '-']);
  assert.ok(!args.includes('--ephemeral'));
});

test('each tool runs as the account asked for, side by side, and a full one counts as the limit', async (t) => {
  const { dir, file } = fakeCli(t, `
    process.stdin.resume().on('end', () => {
      const said = JSON.stringify({ home: process.env.CLAUDE_CONFIG_DIR || process.env.CODEX_HOME || null, key: process.env.ANTHROPIC_API_KEY || null });
      const out = (o) => console.log(JSON.stringify(o));
      if (process.argv.includes('exec')) (out({ type: 'item.completed', item: { type: 'agent_message', text: said } }), out({ type: 'turn.completed' }));
      else out({ type: 'result', subtype: 'success', result: said });
    });`);
  const soon = Date.now() + 3600_000;
  const account = (n, tool, used) => ({ id: `a-${String(n).repeat(16)}`, tool, name: `team ${n}`, limits: { windows: [{ name: '5h', used, resetsAt: soon }], asOf: Date.now() } });
  const list = [account(1, 'claude', 10), account(2, 'codex', 10), account(3, 'codex', 97)];
  fs.writeFileSync(path.join(dir, 'logins.json'), JSON.stringify({ accounts: list, defaults: {} }));
  for (const a of list) fs.mkdirSync(path.join(dir, 'logins', `${a.tool}-${a.id}`), { recursive: true, mode: 0o700 });
  const logins = createLogins({ env: { ...process.env, CREW_METERS: 'off' }, home: dir, dir, resolveCli: () => ({ cmd: file, pre: [] }) });
  const env = { PATH: process.env.PATH, HOME: dir, ANTHROPIC_API_KEY: 'x' };
  const runner = createRunner({ dir, env, sandbox: null, claudePath: file, codexPath: file, withAccount: (id, start) => logins.launch(id, start) });
  const run = async (harness, id) => JSON.parse((await runner.run({ member: { harness, account: id }, system: 's', prompt: 'p', timeoutMs: 10_000 })).text);
  const [claude, codex] = await Promise.all([run('claude', list[0].id), run('codex', list[1].id)]);
  assert.match(claude.home, /logins\/claude-a-1{16}$/);
  assert.match(codex.home, /logins\/codex-a-2{16}$/);
  assert.equal(claude.key, null);
  await assert.rejects(run('codex', list[2].id), { code: 'limit' });
  await assert.rejects(createRunner({ dir, claudePath: file }).run({ member: { harness: 'claude', account: list[0].id }, system: 's', prompt: 'p' }), /not wired up/);

  // what the room sees of those accounts feeds the 95 percent rule
  const budget = createBudget({ accounts: logins.wrap({ list: async () => ({ accounts: [] }) }), now: Date.now });
  const state = { stopAt: 95, useAllAccounts: true, spent: {}, members: [{ harness: 'codex' }], accounts: [] };
  const room = { store: { state }, commit: (ops) => ops.forEach(([, p, v]) => (p.length === 1 ? (state[p[0]] = v) : (state[p[0]][p[1]] = v))) };
  const picked = await budget.pick(room, { harness: 'codex' }, `codex:${list[2].id}`);
  assert.equal(picked.account.id, list[1].id); // the one it had is full, so the other
  assert.deepEqual(Object.keys(state.spent), [`codex:${list[2].id}`]);
});

const sandboxed = process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec');

test('without a sandbox project code is not run at all', async (t) => {
  const { dir } = fakeCli(t, '');
  const r = await createRunner({ dir, sandbox: null }).check({ cwd: dir, command: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(path.join(dir, 'ran'))}, '')`] });
  assert.deepEqual([r.ok, r.unavailable], [false, true]);
  assert.ok(!fs.existsSync(path.join(dir, 'ran')));
});

test('the real sandbox: a tiny npm project passes; home, the worktree and every network stay shut', { skip: !sandboxed }, async (t) => {
  // Under the home folder, like a real room's worktree.
  const base = fs.mkdtempSync(path.join(os.homedir(), '.crew-sandbox-test-'));
  const server = http.createServer((q, s) => s.end('local')).listen(0, '127.0.0.1');
  t.after(() => (server.close(), fs.rmSync(base, { recursive: true, force: true })));
  await new Promise((r) => server.once('listening', r));
  const project = path.join(base, 'wt');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(base, 'secret.txt'), 'private');
  fs.writeFileSync(path.join(project, 'package.json'), '{"name":"x","type":"module","scripts":{"test":"node --test"}}');
  fs.writeFileSync(path.join(project, 'a.test.mjs'), `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import os from 'node:os';
    import { test } from 'node:test';
    test('shut', async () => {
      assert.throws(() => fs.readFileSync(${JSON.stringify(path.join(base, 'secret.txt'))}));
      assert.throws(() => fs.readFileSync('/private/etc/passwd'));
      assert.throws(() => fs.writeFileSync(${JSON.stringify(path.join(project, 'written'))}, 'x'));
      assert.ok(os.homedir().endsWith('/check/home'));
      fs.writeFileSync('here-is-fine', 'x'); // the copy
      await assert.rejects(fetch('http://1.1.1.1'));
      await assert.rejects(fetch('http://127.0.0.1:${server.address().port}'));
    });`);
  const runner = createRunner({ dir: base, env: { PATH: '/usr/bin:/bin' } }); // as short as a LaunchAgent's
  const passed = await runner.check({ cwd: project, command: ['npm', 'test'], scratch: path.join(base, 'check'), timeoutMs: 40_000 });
  assert.equal(passed.ok, true, passed.text);
  assert.ok(!fs.existsSync(path.join(base, 'check')) && !fs.existsSync(path.join(project, 'here-is-fine')));
  fs.writeFileSync(path.join(project, 'package.json'), '{"name":"x","scripts":{"test":"node nothing-here.js"}}');
  assert.match((await runner.check({ cwd: project, command: ['npm', 'test'] })).why, /Cannot find module/);
});

test('a Claude worker is walled in: its worktree yes, the rest of the home no', { skip: !sandboxed }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.homedir(), '.crew-sandbox-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const cwd = path.join(base, 'wt');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(base, 'secret.txt'), 'private');
  const config = path.join(base, 'account');
  fs.mkdirSync(path.join(config, 'projects', 'other-chat'), { recursive: true });
  fs.writeFileSync(path.join(config, 'projects', 'other-chat', 'x.jsonl'), 'chat');
  fs.writeFileSync(path.join(config, 'history.jsonl'), 'prompts');
  const { file } = fakeCli(t, `
    const fs = require('node:fs');
    const can = (f) => { try { f(); return true; } catch { return false; } };
    process.stdin.resume().on('end', () => console.log(JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify({
      read: can(() => fs.readFileSync('../secret.txt')), write: can(() => fs.writeFileSync('../new.txt', 'x')),
      mine: can(() => fs.writeFileSync('made.txt', 'x')), ssh: can(() => fs.readdirSync(require('node:os').homedir() + '/Documents')),
      chats: can(() => fs.readFileSync('../account/projects/other-chat/x.jsonl')), prompts: can(() => fs.readFileSync('../account/history.jsonl')),
    }) })));`);
  const runner = createRunner({ dir: base, claudePath: file, env: { ...process.env, CLAUDE_CONFIG_DIR: config } });
  const { text } = await runner.run({ member: { harness: 'claude' }, system: 's', prompt: 'p', access: 'write', cwd, timeoutMs: 30_000 });
  assert.deepEqual(JSON.parse(text), { read: false, write: false, mine: true, ssh: false, chats: false, prompts: false });
});

test('a skill is only a real file inside the skills folders', (t) => {
  const { dir } = fakeCli(t, '');
  const skills = path.join(dir, 'skills');
  fs.mkdirSync(path.join(skills, 'good'), { recursive: true });
  fs.mkdirSync(path.join(skills, 'bad'));
  fs.writeFileSync(path.join(skills, 'good', 'SKILL.md'), 'fine');
  fs.writeFileSync(path.join(dir, 'private.txt'), 'private');
  fs.symlinkSync(path.join(dir, 'private.txt'), path.join(skills, 'bad', 'SKILL.md'));
  const s = createSkills(skills, [skills]);
  assert.deepEqual(s.missing(['good', 'bad']), ['bad']);
  assert.doesNotMatch(s.text(['good', 'bad']), /private/);
});

test('no credits and signed out are the account, not the task; warnings stay out of the chat', async (t) => {
  const { dir, file } = fakeCli(t, `
    let input = '';
    process.stdin.on('data', (d) => (input += d)).on('end', () => {
      const out = (o) => console.log(JSON.stringify(o));
      console.error('WARNING: proceeding without approvals');
      out({ type: 'error', message: 'WARNING: approval requests are not supported' });
      if (input.includes('CREDITS')) return out({ type: 'turn.failed', error: { message: 'Your workspace is out of credits. Add credits to continue.' } });
      if (input.includes('LOGIN')) return (console.error('Error: Not logged in'), process.exit(1));
      if (input.includes('WORDS')) (out({ type: 'item.completed', item: { type: 'agent_message', text: 'fixed the billing and login page' } }), process.exit(1));
      process.exit(1);
    });`);
  const runner = createRunner({ dir, codexPath: file });
  const run = (prompt) => runner.run({ member: { harness: 'codex' }, system: 's', prompt, timeoutMs: 20_000 }).then(() => assert.fail(), (e) => e);
  assert.deepEqual([(await run('CREDITS')).code, (await run('CREDITS')).message], ['unusable', 'has no credits']);
  assert.equal((await run('LOGIN')).message, 'is not signed in');
  for (const prompt of ['WORDS', 'OTHER']) {
    const e = await run(prompt);
    assert.equal(e.code, 'failed');
    assert.doesNotMatch(e.message, /warning/i);
  }
  for (const access of ['none', 'write']) assert.ok(codexArgs({ access }).includes('approval_policy="never"'));
});

test('an account that is removed or signed out is the account failing, with its plain words', async (t) => {
  const { dir, file } = fakeCli(t, '');
  const gone = Object.assign(new Error('The account chosen for this is signed out. Choose another account.'), { code: 'account_unavailable', status: 409 });
  const runner = createRunner({ dir, claudePath: file, withAccount: async () => Promise.reject(gone) });
  await assert.rejects(runner.run({ member: { harness: 'claude', account: 'a-1' }, system: 's', prompt: 'p' }), { code: 'unusable', message: 'is signed out' });
});

test('the old tests run against the new code, npm settings from the worktree are ignored, and passes are counted', { skip: !sandboxed }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.homedir(), '.crew-sandbox-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const [was, now] = ['was', 'now'].map((d) => path.join(base, d));
  for (const dir of [was, now]) {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'package.json'), '{"scripts":{"test":"node --test"}}');
  }
  fs.writeFileSync(path.join(was, 'a.test.mjs'), "import {test} from 'node:test'; test('real', () => { throw new Error('broken'); });");
  fs.writeFileSync(path.join(now, 'a.test.mjs'), '');
  fs.writeFileSync(path.join(now, '.npmrc'), 'script-shell=/usr/bin/true\n');
  const runner = createRunner({ dir: base });
  const run = (more) => runner.check({ cwd: now, command: ['npm', 'test'], timeoutMs: 40_000, ...more });
  const changed = testChanges([['M', 'a.test.mjs'], ['A', '.npmrc'], ['A', 'new.test.mjs']], ['npm', 'test'], was, now);
  assert.deepEqual(changed, { restore: ['a.test.mjs'], remove: ['.npmrc'] });
  const old = await run({ overlay: { from: was, ...changed } });
  assert.equal(old.ok, false);
  assert.match(old.text, /broken/);
  assert.equal((await run()).passed, 1); // the emptied file "passes", which is why it is asked about
  assert.equal(countPassed('# pass 7\n'), 7);
  assert.equal(countPassed('Tests:  2 failed, 11 passed, 13 total'), 11);
  assert.equal(countPassed('nothing to see'), null);
});

test('every process gets its own temp folder; the shared one stays shut, thinking roles too', { skip: !sandboxed }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.homedir(), '.crew-sandbox-test-'));
  const shared = fs.mkdtempSync('/private/tmp/crew-room-shared-');
  t.after(() => [base, shared].forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  fs.writeFileSync(path.join(shared, 'other-chat.txt'), 'x');
  const { file } = fakeCli(t, `
    const fs = require('node:fs');
    const can = (f) => { try { f(); return true; } catch { return false; } };
    process.stdin.resume().on('end', () => console.log(JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify({
      tmp: process.env.TMPDIR, same: process.env.CLAUDE_CODE_TMPDIR === process.env.TMPDIR,
      own: can(() => fs.mkdirSync(process.env.CLAUDE_CODE_TMPDIR + '/claude-501', { recursive: true })),
      shared: can(() => fs.readFileSync('${shared}/other-chat.txt')) || can(() => fs.writeFileSync('${shared}/new', 'x')),
    }) })));`);
  const runner = createRunner({ dir: base, claudePath: file });
  const tmp = path.join(base, 'room', 'tmp');
  const seen = [];
  for (const access of ['none', 'none']) {
    const { text } = await runner.run({ member: { harness: 'claude' }, system: 's', prompt: 'p', access, tmp, timeoutMs: 30_000 });
    seen.push(JSON.parse(text));
  }
  assert.ok(seen.every((s) => s.tmp.startsWith(`${tmp}/p-`) && s.same && s.own && !s.shared), JSON.stringify(seen));
  assert.notEqual(seen[0].tmp, seen[1].tmp);
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test('a CLI the Mac will not start is this Mac\'s fault, not the task\'s', async (t) => {
  const { dir, file } = fakeCli(t, "process.stdin.resume().on('end', () => { console.error('Error: EEXIST: file already exists, mkdir /tmp/claude-501'); process.exit(1); });");
  const run = (claudePath) => createRunner({ dir, claudePath, sandbox: null }).run({ member: { harness: 'claude' }, system: 's', prompt: 'p', timeoutMs: 20_000 });
  await assert.rejects(run(file), { code: 'broken', message: /EEXIST/ });
  await assert.rejects(run(path.join(dir, 'nothing-here')), { code: 'broken' });
});

test('whatever the test command goes through counts as the test', (t) => {
  const { dir } = fakeCli(t, '');
  const was = path.join(dir, 'was');
  const now = path.join(dir, 'now');
  for (const d of [was, now]) {
    fs.mkdirSync(path.join(d, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ scripts: { test: 'npm run unit', unit: 'node scripts/run.js', lint: 'x' } }));
    fs.writeFileSync(path.join(d, 'scripts', 'run.js'), "require('./pick'); require('../app.js')");
    fs.writeFileSync(path.join(d, 'scripts', 'pick.js'), '');
    fs.writeFileSync(path.join(d, 'other.js'), '');
  }
  const seen = (changes) => testChanges(changes, ['npm', 'test'], was, now);
  assert.deepEqual(seen([['M', 'scripts/run.js'], ['M', 'scripts/pick.js'], ['M', 'other.js'], ['A', 'node_modules/.bin/node'], ['A', 'jest.config.js']]), { restore: ['scripts/run.js', 'scripts/pick.js'], remove: ['node_modules/.bin/node', 'jest.config.js'] });
  assert.deepEqual(seen([['M', 'package.json']]).restore, []);
  fs.writeFileSync(path.join(now, 'package.json'), JSON.stringify({ scripts: { test: 'npm run unit', unit: 'true', lint: 'x' } }));
  assert.deepEqual(seen([['M', 'package.json']]).restore, ['package.json']); // a script the test calls
});

// The real diff from a room: an import that gains names, and new tests between the old ones.
const WAS = `import test from 'node:test';
import assert from 'node:assert/strict';
import { greet } from './greet.mjs';
test('greets', () => assert.equal(greet('Bo'), 'Hello Bo'));
`;
const NOW = `import test from 'node:test';
import assert from 'node:assert/strict';
import { greet, whisper, bye, dance } from './greet.mjs';
test('dances funny', () => assert.equal(dance('Bo'), 'Bo dances like a penguin on ice'));
test('says bye', () => assert.equal(bye('Bo'), 'Bye Bo'));
test('greets', () => assert.equal(greet('Bo'), 'Hello Bo'));
test('whispers in lowercase', () => assert.equal(whisper('Bo'), 'hello bo'));
`;

test('only adding tests is told from the code; anything that weakens an old one is not', () => {
  assert.equal(onlyAdds(WAS, NOW), 3);
  assert.equal(onlyAdds(WAS, `${WAS}describe('more', () => {\n  it('a', () => {});\n  it('b', () => {});\n});\n`), 2);
  for (const [why, now] of Object.entries({
    'changed assertion': NOW.replace("'Hello Bo'));\ntest('whispers", "'Hello'));\ntest('whispers"),
    'skipped old': NOW.replace("test('greets'", "test.skip('greets'"),
    'only on a new one': NOW.replace("test('says bye'", "test.only('says bye'"),
    'skip option': `${WAS}test('x', { skip: true }, () => {});\n`,
    'import from elsewhere': NOW.replace("from './greet.mjs'", "from './fake.mjs'"),
    'dropped name': WAS.replace('{ greet }', '{ whisper }'),
    'renamed to assert': WAS.replace('{ greet }', '{ greet, x as assert }'),
    'new import': `import x from './x.mjs';\n${WAS}`,
    'body cut short': WAS.replace("() => assert", "() => { return; }); test('z', () => assert"),
    'assert replaced': `${WAS}test('x', () => { assert.equal = () => {}; });\n`,
    'exit': `${WAS}test('x', () => process.exit(0));\n`,
    'commented out': WAS.replace("test('greets'", "// test('greets'"),
    'wrapped': WAS.replace("test('greets'", "if (0) {\ntest('greets'") + '}\n',
    'not a test': `${WAS}greet.name = 1;\n`,
    'cannot be told': `${WAS}test('x', () => assert.match('a', /[(]/));\n`,
  })) assert.equal(onlyAdds(WAS, now), null, why);
  const sorted = sortChanges({ restore: ['greet.test.mjs', 'test/helpers.mjs'], remove: ['.npmrc'] }, () => WAS, () => NOW);
  assert.deepEqual(sorted, { ask: ['.npmrc', 'test/helpers.mjs'], added: 3 });
});
