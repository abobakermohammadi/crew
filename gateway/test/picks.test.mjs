import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { createAccounts } from '../projects/accounts.mjs';
import { createHarnesses, openCodeModels, publicHarnesses } from '../projects/harnesses.mjs';
import { createLauncher, plainArgs, resumeArgv } from '../projects/launch.mjs';
import { createMachine } from '../projects/machine.mjs';
import { createRuns } from '../projects/runs.mjs';
import { openCodeRows, openCodeSessions } from '../opencode.mjs';
import { createWork } from '../work.mjs';
import { until, world } from './helpers.mjs';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-picks-')));
const MODELS = `opencode/big\n{\n  "name": "Big",\n  "capabilities": { "toolcall": true, "output": { "text": true } },\n  "variants": { "high": {}, "max": {} }\n}\nnvidia/tts\n{\n  "name": "Voice",\n  "capabilities": { "toolcall": false },\n  "variants": {}\n}\n`;
function fakeCli(dir, name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!${process.execPath}\n${body}`, { mode: 0o755 });
  return { cmd: file, pre: [] };
}

test('opencode: listed only when installed, with the models and levels it reports; every tool has its modes', async () => {
  assert.deepEqual(openCodeModels(MODELS).map((m) => [m.id, m.name, m.efforts]), [['opencode/big', 'Big', ['high', 'max']]]);
  const dir = tmp();
  const cli = fakeCli(dir, 'opencode', `process.stdout.write(${JSON.stringify(MODELS)});`);
  const orca = { running: async () => false };
  const list = await createHarnesses({ env: { HOME: dir, PATH: '/usr/bin' }, orca, resolveCli: (n) => (n === 'opencode' ? cli : null) }).all();
  const shown = publicHarnesses(list);
  assert.deepEqual(shown.map((h) => h.id), ['claude', 'codex', 'antigravity', 'opencode']);
  assert.equal(shown[3].ready, true);
  assert.deepEqual(shown[3].modes.map((m) => m.id), ['ask', 'full']);
  assert.deepEqual(shown[0].modes.map((m) => [m.id, typeof m.says, m.flags]), [['plan', 'string', undefined], ['ask', 'string', undefined], ['edits', 'string', undefined], ['full', 'string', undefined]]);
  const without = await createHarnesses({ env: {}, orca, resolveCli: () => null }).all();
  assert.ok(!without.some((h) => h.id === 'opencode'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('modes become flags, never full by itself; full only on sessions Crew started, said twice', async () => {
  assert.ok(plainArgs({ harness: 'claude', prompt: 'x', sessionId: 's' }).includes('acceptEdits'));
  assert.ok(!JSON.stringify(['claude', 'codex', 'antigravity', 'opencode'].map((harness) => plainArgs({ harness, prompt: 'x' }))).match(/bypass|danger|--auto/));
  assert.ok(resumeArgv({ harness: 'codex', sessionId: 's', text: 't', mode: 'ask' }).includes('sandbox_mode="read-only"'));
  assert.deepEqual(resumeArgv({ harness: 'codex', sessionId: 's', text: '-t', files: [{ path: '/a/b.png', image: true }] }).slice(-3), ['--image=/a/b.png', 's', '\u200B-t']);
  assert.ok(resumeArgv({ harness: 'claude', sessionId: 's', text: 't', files: [{ path: '/a/b.pdf' }] }).includes('--add-dir=/a'));
  assert.deepEqual(plainArgs({ harness: 'opencode', prompt: 'go', model: 'a/b', effort: 'high', mode: 'full' }), ['run', 'go', '--format', 'json', '--auto', '--model', 'a/b', '--variant', 'high']);

  const dir = tmp();
  const machine = createMachine({ home: dir, dir, env: { HOME: dir }, sessions: async () => [{ id: 's-1', tool: 'Claude Code' }], resolveCli: () => null });
  const config = (extra) => machine.run('session-config', { session: 's-1', scope: 'chat', mode: 'full', ...extra });
  await assert.rejects(config({}), { status: 409, code: 'confirm_full' });
  await assert.rejects(config({ confirmFull: true }), { status: 403 });
  await assert.rejects(machine.run('session-config', { session: 's-1', scope: 'chat', mode: 'auto' }), { status: 400 });
  createRuns(path.join(dir, 'projects', 'runs')).create({ harness: 'claude', sessionId: 's-1' });
  assert.deepEqual(await config({ confirmFull: true }), { harness: 'claude', mode: 'full' });
  assert.equal(machine.modeFor('s-1'), 'full');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a session Crew starts with OpenCode is kept: listed, readable, and resumed by its id', async () => {
  const dir = tmp();
  const cli = fakeCli(dir, 'opencode', `
    const args = process.argv.slice(2);
    console.log(JSON.stringify({ type: 'tool_use', sessionID: 'ses_abc12345', part: { id: 't1', tool: 'bash', state: { status: 'completed', title: 'ls', output: 'a' } } }));
    console.log(JSON.stringify({ type: 'text', sessionID: 'ses_abc12345', part: { id: args.includes('--session') ? 'p2' : 'p1', text: args.includes('--session') ? 'again done' : 'first done' } }));
  `);
  const runs = createRuns(path.join(dir, 'runs'));
  const launcher = createLauncher({ env: { HOME: dir }, home: dir, resolveCli: (n) => (n === 'opencode' ? cli : null), runs, earlyMs: 3000, startMs: 4000 });
  await launcher.plain({ dir, harness: 'opencode', prompt: 'build it' });
  const [session] = await until(() => openCodeSessions(runs.list()).filter((s) => s.id === 'ses_abc12345' && s.doing === 'first done').length && openCodeSessions(runs.list()));
  assert.deepEqual([session.title, session.cwd], ['build it', dir]);
  await launcher.resume({ harness: 'opencode', sessionId: session.id, cwd: dir, text: 'and more' });
  const rows = await until(() => openCodeRows(session.file).some((r) => r.text === 'again done') && openCodeRows(session.file));
  assert.deepEqual(rows.filter((r) => r.role !== 'tool').map((r) => [r.role, r.text]), [['you', 'build it'], ['agent', 'first done'], ['you', 'and more'], ['agent', 'again done']]);
  assert.equal(fs.statSync(session.file).mode & 0o777, 0o600);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an account left switched by a gateway that died is put back; a later choice is respected', async () => {
  const dir = tmp();
  const file = path.join(dir, 'restore.json');
  let active = 'two';
  const picked = [];
  const orca = {
    running: async () => true,
    json: async (args) => {
      if (args[1] === 'select') active = picked[picked.push(args[3].split('=')[1]) - 1];
      return { result: { codex: { activeAccountId: active, accounts: ['one', 'two', 'three'].map((id) => ({ id, email: `${id}@x.io` })) } } };
    },
  };
  fs.writeFileSync(file, JSON.stringify({ original: 'one', target: 'two' }));
  await createAccounts(orca, { file }).check();
  assert.deepEqual([picked, active, fs.existsSync(file)], [['one'], 'one', false]);
  active = 'three';
  fs.writeFileSync(file, JSON.stringify({ original: 'one', target: 'two' }));
  await createAccounts(orca, { file }).check();
  assert.deepEqual([picked.length, active, fs.existsSync(file)], [1, 'three', false]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('changes: git, read only, limited, secrets hidden', async () => {
  const dir = tmp();
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env, stdio: 'pipe' });
  const work = createWork({ home: dir, env });
  assert.equal((await work.changes(dir)).why, 'Not a git folder.');
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'a.js'), 'one\ntwo\n');
  fs.writeFileSync(path.join(dir, 'gone.txt'), 'bye\n');
  git('add', '-A');
  git('commit', '-qm', 'x');
  fs.writeFileSync(path.join(dir, 'a.js'), 'one\nconst API_KEY=abcdef123456\n');
  fs.rmSync(path.join(dir, 'gone.txt'));
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
  fs.writeFileSync(path.join(dir, 'big.txt'), 'line\n'.repeat(900));
  fs.symlinkSync('/etc/hosts', path.join(dir, 'link'));
  const index = fs.statSync(path.join(dir, '.git', 'index')).mtimeMs;
  const out = await work.changes(dir);
  const by = Object.fromEntries(out.files.map((f) => [f.path, f]));
  assert.deepEqual([by['a.js'].status, by['a.js'].added, by['a.js'].removed], ['modified', 1, 1]);
  assert.ok(by['a.js'].diff.some((d) => d.sign === '+' && d.text === 'const API_KEY=[hidden]'));
  assert.deepEqual([by['gone.txt'].status, by['gone.txt'].removed], ['deleted', 1]);
  assert.deepEqual([by['.env'].diff, by.link.diff], [[], []]);
  assert.deepEqual([by['big.txt'].diff.length, by['big.txt'].truncated, out.truncated], [200, true, true]);
  assert.equal(fs.statSync(path.join(dir, '.git', 'index')).mtimeMs, index);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('artifacts, tasks and attachments over the API', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    const project = path.join(fs.realpathSync(w.dir), 'proj');
    fs.mkdirSync(project);
    const outside = path.join(fs.realpathSync(w.dir), 'outside.txt');
    fs.writeFileSync(outside, 'private');
    fs.writeFileSync(path.join(project, 'page.html'), '<script>x</script>');
    fs.writeFileSync(path.join(project, 'notes.md'), 'token TOKEN=abcd1234efgh');
    fs.writeFileSync(path.join(project, '.env'), 'x');
    fs.symlinkSync(outside, path.join(project, 'sneaky.txt'));
    const file = path.join(w.home, '.claude', 'projects', '-p', 's1.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const use = (id, name, input) => ({ type: 'assistant', timestamp: new Date().toISOString(), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } });
    fs.writeFileSync(file, [
      use('1', 'Write', { file_path: path.join(project, 'page.html') }), use('2', 'Write', { file_path: path.join(project, 'notes.md') }),
      use('3', 'SendUserFile', { files: [outside, path.join(project, '.env'), path.join(project, 'sneaky.txt')] }),
      use('4', 'Bash', { command: 'sleep 100' }),
    ].map((r) => JSON.stringify(r) + '\n').join(''));
    Object.assign(w.deck.data.sessions[0], { file, cwd: project, state: 'working' });
    const sub = path.join(w.home, '.claude', 'projects', '-p', 's1', 'subagents', 'agent-h.jsonl');
    fs.mkdirSync(path.dirname(sub), { recursive: true });
    fs.writeFileSync(sub, JSON.stringify(use('9', 'Bash', {})) + '\n');
    const lead = await until(async () => {
      const a = await w.agent('Fix the login page');
      return a.team && a;
    });

    const list = (await w.call('GET', `/v1/artifacts?agent=${lead.id}`)).body.artifacts;
    assert.deepEqual(list.map((a) => [a.name, a.kind]).sort(), [['notes.md', 'text'], ['page.html', 'page']]);
    assert.ok(!JSON.stringify(list).includes(project));
    const fetch = (id) => new Promise((resolve) => https.get({ host: '127.0.0.1', port: w.app.port, path: `/v1/artifact?id=${id}`, rejectUnauthorized: false, headers: { 'X-Crew-Token': w.app.config.token } }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    }));
    const page = await fetch(list.find((a) => a.kind === 'page').id);
    assert.deepEqual([page.headers['content-type'], page.headers['content-disposition']], ['application/octet-stream', "attachment; filename*=UTF-8''page.html"]);
    const notes = list.find((a) => a.kind === 'text');
    assert.equal((await fetch(notes.id)).text, 'token TOKEN=[hidden]');
    fs.rmSync(path.join(project, 'notes.md'));
    fs.symlinkSync(outside, path.join(project, 'notes.md'));
    assert.equal((await fetch(notes.id)).status, 404, 'swapped for a link since it was listed');
    assert.equal((await fetch('nope')).status, 404);

    const tasks = (await w.call('GET', `/v1/tasks?agent=${lead.id}`)).body.tasks;
    assert.ok(tasks.some((t) => t.kind === 'tool' && t.title === 'Bash sleep 100'));
    assert.ok(tasks.some((t) => t.kind === 'agent' && t.state === 'working' && t.agentId));
    assert.equal((await w.call('GET', `/v1/changes?agent=${lead.id}`)).body.why, 'Not a git folder.');

    const data = Buffer.from('hello').toString('base64');
    const body = { agent: lead.id, text: '', requestId: 'req-attach-001', attachments: [{ name: '../../evil name.txt', data }] };
    w.deck.data.sessions[0].state = 'idle'; // sent at once, not queued behind the running answer
    await until(async () => (await w.state()).agents.find((a) => a.title === 'Fix the login page')?.state !== 'working');
    assert.equal((await w.call('POST', '/v1/send', { body })).status, 200);
    assert.equal((await w.call('POST', '/v1/send', { body })).status, 200);
    const sent = w.deck.calls.filter((c) => c.path === '/api/agent/send');
    const saved = path.join(w.env.CREW_CONFIG_DIR, 'attachments', 'req-attach-001', '1-evil name.txt');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.text, `Look at the attached files.\n\nAttached files (open them):\n${saved}`);
    assert.deepEqual([fs.readFileSync(saved, 'utf8'), fs.statSync(saved).mode & 0o777], ['hello', 0o600]);
    const many = Array(5).fill({ name: 'a', data });
    assert.equal((await w.call('POST', '/v1/send', { body: { ...body, requestId: 'req-attach-002', attachments: many } })).status, 400);
    assert.equal((await w.call('POST', '/v1/send', { body: { ...body, requestId: 'req-attach-003', attachments: [{ name: 'x', data: '@@' }] } })).status, 400);
  } finally {
    await w.close();
  }
});
