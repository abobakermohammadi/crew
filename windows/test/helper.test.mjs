import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import { selfSigned } from '../../gateway/selfcert.mjs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SHARED, SHIM } from '../bundle.mjs';
import { createTidy } from '../collect.mjs';
import { machineName, parsePairing, saveConfig, loadConfig } from '../config.mjs';
import { createHelper } from '../helper.mjs';
import { copyFiles, FILES, removeFiles, startupFile, vbs } from '../install.mjs';
import { createLog } from '../log.mjs';
import { createClient } from '../net.mjs';
import { CIM_SCRIPT, createProcesses, parseProcesses } from '../processes.mjs';
import { argvFor, createSender, resolveCli } from '../send.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-win-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check, ms = 4000) => {
  for (const end = Date.now() + ms; ; await sleep(20)) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
  }
};
const lines = (file, records) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
};
const NASTY = ['&calc', 'a" & calc & "b', "it's `x` $(y) ; z | w > out ^", '%USERPROFILE% !VAR!', 'line one\nline two\r\n&calc', '-c danger', '--dangerously-skip-permissions'];

const TLS = selfSigned();
const FP = crypto.createHash('sha256').update(new crypto.X509Certificate(TLS.cert).raw).digest('hex');
const TOKEN = 'machine-token-'.padEnd(43, 'x');

async function gateway({ port = 0, status = 200 } = {}) {
  const g = { reports: [], results: [], seen: [], queue: [], polls: 0 };
  const server = https.createServer(TLS, async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = new URL(req.url, 'https://x');
    g.seen.push({ path: url.pathname, token: req.headers['x-crew-machine-token'] });
    const reply = (s, b) => (res.writeHead(s), res.end(JSON.stringify(b)));
    if (status !== 200) return reply(status, { error: 'no' });
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    if (url.pathname === '/v1/machine/report') return g.reports.push(body), reply(200, { ok: true, next: 3 });
    if (url.pathname === '/v1/machine/result') return g.results.push(body), reply(200, { ok: true });
    g.polls++;
    for (let i = 0; i < 10 && !g.queue.length; i++) await sleep(20);
    reply(200, { commands: g.queue.splice(0) });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  g.port = server.address().port;
  g.config = { urls: [`https://127.0.0.1:${g.port}`], token: TOKEN, fp: FP, name: 'Desk PC' };
  g.close = () => (server.closeAllConnections(), new Promise((r) => server.close(r)));
  return g;
}

test('only the paired certificate is accepted, and the token is not sent to any other', async () => {
  const g = await gateway();
  const good = createClient(g.config);
  assert.equal((await good.request('POST', '/v1/machine/report', {})).next, 3);
  g.seen.length = 0;
  const bad = createClient({ ...g.config, fp: '0'.repeat(64) });
  await assert.rejects(bad.request('POST', '/v1/machine/report', { sessions: [] }), { code: 'BAD_CERT' });
  await assert.rejects(bad.request('GET', '/v1/machine/commands?name=x'), { code: 'BAD_CERT' });
  assert.equal(g.seen.length, 0);
  good.close();
  bad.close();
  await g.close();
});

test('pairing link: checked, name cleaned and never the Mac name', () => {
  const link = (d) => `crew-machine://pair?d=${Buffer.from(JSON.stringify(d)).toString('base64url')}`;
  const d = { v: 1, urls: ['https://192.168.1.5:3300'], token: TOKEN, fp: FP.toUpperCase(), name: 'Desk-PC' };
  const c = parsePairing(link(d), { computer: 'DESK-PC' });
  assert.deepEqual([c.fp, c.name], [FP, 'DESK-PC PC']);
  assert.equal(machineName('Bob’s <PC>&calc'), 'Bobs PCcalc');
  for (const bad of ['https://x', link({ ...d, urls: ['http://a:1'] }), link({ ...d, token: 'short' }), link({ ...d, fp: 'zz' }), 'crew-machine://pair?d=e30']) assert.throws(() => parsePairing(bad));
  const dir = tmp();
  saveConfig(dir, c);
  assert.deepEqual(loadConfig(dir), c);
});

test('claude and codex are resolved past their .cmd shims, never run through a shell', () => {
  const W = path.win32;
  const npm = 'C:\\Users\\bob\\AppData\\Roaming\\npm';
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const shim = (t) => `@ECHO off\r\n:start\r\nSET "_prog=%dp0%\\node.exe"\r\n"%_prog%"  "%dp0%\\${t}" %*\r\n`;
  const files = {
    [W.join(npm, 'codex.cmd')]: shim('node_modules\\@openai\\codex\\bin\\codex.js'),
    [W.join(npm, 'node_modules\\@openai\\codex\\bin\\codex.js')]: '',
    [W.join(npm, 'claude.cmd')]: '"%~dp0\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*',
    [W.join(npm, 'node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe')]: '',
    'C:\\tools\\claude.exe': '',
  };
  const opts = { platform: 'win32', node, exists: (f) => f in files, readFile: (f) => files[f], env: { Path: `.;relative;${npm}`, APPDATA: 'C:\\Users\\bob\\AppData\\Roaming' } };
  assert.deepEqual(resolveCli('codex', opts), { cmd: node, pre: [W.join(npm, 'node_modules\\@openai\\codex\\bin\\codex.js')] });
  assert.deepEqual(resolveCli('claude', opts), { cmd: W.join(npm, 'node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'), pre: [] });
  assert.equal(resolveCli('claude', { ...opts, env: { PATH: `C:\\tools;${npm}` } }).cmd, 'C:\\tools\\claude.exe');
  // A shim we cannot understand is refused, never handed to cmd.exe.
  assert.equal(resolveCli('codex', { ...opts, readFile: () => 'start calc.exe %*' }), null);
  assert.equal(resolveCli('codex', { ...opts, env: { PATH: 'C:\\none' } }), null);
  assert.equal(resolveCli('calc', opts), null);
});

const fakeCli = (dir) => {
  const script = path.join(dir, 'cli.js');
  fs.writeFileSync(script, `const fs=require('fs');fs.appendFileSync(${JSON.stringify(path.join(dir, 'argv.log'))},JSON.stringify(process.argv.slice(2))+'\\n');if(process.argv.includes('failnow'))process.exit(1);console.log('{}')`);
  return { cmd: process.execPath, pre: [script] };
};
const logged = (dir) => fs.readFileSync(path.join(dir, 'argv.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('message text is always one argument, whatever is in it', async () => {
  const dir = tmp();
  const sender = createSender({ resolve: () => fakeCli(dir) });
  let n = 0;
  for (const text of NASTY) {
    const session = { tool: n % 2 ? 'Codex' : 'Claude Code', sessionId: `s-${n}`, cwd: dir };
    assert.deepEqual(await sender.send(session, text, `request-${n++}`), { ok: true });
    await until(() => !sender.running(session.sessionId));
    const argv = logged(dir).at(-1);
    const expected = text.startsWith('-') ? `\u200B${text}` : text;
    assert.deepEqual(argv, argvFor(session.tool, session.sessionId, text));
    assert.equal(argv.filter((a) => a === expected).length, 1);
  }
  const before = logged(dir).length;
  const s = { tool: 'Claude Code', sessionId: 's-x', cwd: dir };
  for (const [text, id] of [['', 'request-a1'], ['a\0b', 'request-a2'], ['x'.repeat(8001), 'request-a3'], ['hi', 'no'], [5, 'request-a4']]) assert.equal((await sender.send(s, text, id)).ok, false);
  assert.equal((await sender.send({ ...s, cwd: path.join(dir, 'gone') }, 'hi', 'request-a5')).ok, false);
  await assert.rejects(sender.send({ ...s, sessionId: '--last' }, 'hi', 'request-a6').then((r) => (r.ok ? r : Promise.reject(r))));
  assert.equal((await createSender({ resolve: () => null }).send(s, 'hi', 'request-a7')).ok, false);
  assert.equal(logged(dir).length, before);
  // The same request never runs twice; a clear failure may be retried.
  await Promise.all([sender.send(s, 'once', 'request-b1'), sender.send(s, 'once', 'request-b1')]);
  assert.equal(logged(dir).length, before + 1);
  await until(() => !sender.running('s-x'));
  assert.equal((await sender.send(s, 'failnow', 'request-b2')).ok, false);
  assert.equal(sender.stop('s-x').ok, false);
});

function world() {
  const home = tmp();
  const cwd = path.join(home, 'work', 'shop');
  fs.mkdirSync(cwd, { recursive: true });
  const dir = path.join(home, '.claude', 'projects', '-work');
  const turn = (dirName) => [
    { type: 'user', uuid: 'u1', cwd: dirName, message: { content: 'fix the till' } },
    { type: 'assistant', uuid: 'a1', cwd: dirName, message: { model: 'claude-test', stop_reason: 'end_turn', content: [{ type: 'text', text: `Done. ghp_${'a'.repeat(30)} in C:\\Users\\secretbob\\x and /Users/secretbob/y` }] } },
  ];
  lines(path.join(dir, 'sess-1.jsonl'), turn(cwd));
  lines(path.join(dir, 'sess-win.jsonl'), turn('C:\\Users\\secretbob\\code\\till'));
  const agent = path.join(dir, 'sess-1', 'subagents', 'agent-w1');
  lines(`${agent}.jsonl`, [{ type: 'assistant', uuid: 'w', cwd, message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'Edit', input: { file_path: path.join(cwd, 'till.js'), old_string: 'a', new_string: 'API_KEY=supersecretvalue1' } }] } }]);
  fs.writeFileSync(`${agent}.meta.json`, JSON.stringify({ description: 'Read the till', spawnDepth: 1 }));
  return { home, cwd };
}

test('reports leads and workers, serves chats, sends, refuses everything else', async () => {
  const w = world();
  const g = await gateway();
  const logs = [];
  const sender = createSender({ resolve: () => fakeCli(w.home) });
  const helper = createHelper({ config: g.config, home: w.home, sender, log: (l) => logs.push(l), listProcesses: async () => '', timing: { wait: 1 } });
  helper.start();
  const ask = async (c) => {
    g.queue.push(c);
    return until(() => g.results.find((r) => r.id === c.id));
  };
  try {
    const report = await until(() => g.reports[0]);
    assert.equal(report.name, 'Desk PC');
    assert.ok(!/secretbob|ghp_a|\.jsonl|supersecret/.test(JSON.stringify(report)) && !JSON.stringify(report).includes(w.home));
    const by = Object.fromEntries(report.sessions.map((s) => [s.id, s]));
    assert.deepEqual([by['sess-1'].state, by['sess-1'].canSend, by['sess-1'].project], ['done', true, 'shop']);
    assert.deepEqual([by['agent-w1'].parent, by['agent-w1'].canSend, by['agent-w1'].title], ['sess-1', false, 'Read the till']);
    assert.deepEqual([by['sess-win'].project, by['sess-win'].canSend], ['till', false]); // its folder is not on this disk

    const chat = await ask({ id: 'c-1', type: 'chat', session: 'agent-w1', limit: 30 });
    assert.equal(chat.ok, true);
    assert.equal(chat.messages[0].name, 'Update');
    assert.equal(chat.messages[0].text, 'till.js');
    assert.ok(!/supersecretvalue1/.test(JSON.stringify(chat)));
    const lead = await ask({ id: 'c-2', type: 'chat', session: 'sess-1', limit: 30 });
    assert.ok(!/ghp_a|secretbob/.test(JSON.stringify(lead)));

    assert.equal((await ask({ id: 'c-3', type: 'send', session: 'sess-1', requestId: 'req-00001', text: NASTY[4] })).ok, true);
    assert.equal(logged(w.home)[0][1], NASTY[4].trim());

    for (const [i, c] of [
      { type: 'run', session: 'sess-1', command: 'calc' },
      { type: 'launch', session: 'sess-1' },
      { type: 'chat', session: '../../etc/passwd' },
      { type: 'chat', file: 'C:\\x.jsonl' },
      { type: 'send', session: 'agent-w1', requestId: 'req-00002', text: 'hi' },
      { type: 'send', session: 'nope', requestId: 'req-00003', text: 'hi' },
      { type: 'stop', session: 'sess-win' },
    ].entries()) assert.equal((await ask({ id: `bad-${i}`, ...c })).ok, false, c.type);
    const n = g.results.length;
    await helper.command({ id: 'c-3', type: 'send', session: 'sess-1', requestId: 'req-00009', text: 'again' });
    assert.equal(g.results.length, n);
    assert.equal(logged(w.home).length, 1);
    assert.ok(!/calc|fix the till|line one|again/.test(logs.join('\n')));
  } finally {
    helper.stop();
    await g.close();
  }
});

test('a lost gateway is retried with growing pauses and picked up again', async () => {
  const w = world();
  let g = await gateway();
  const { port } = g;
  await g.close();
  const logs = [];
  const helper = createHelper({ config: g.config, home: w.home, sender: createSender({ resolve: () => null }), log: (l) => logs.push(l), listProcesses: async () => '', timing: { backoffMs: 40, maxBackoffMs: 200, wait: 1 } });
  helper.start();
  await sleep(500);
  assert.equal(logs.filter((l) => /report failing/.test(l)).length, 1, 'logged once, not per try');
  g = await gateway({ port });
  await until(() => g.reports.length && g.polls);
  assert.ok(logs.includes('report working again'));
  helper.stop();
  await g.close();

  const refused = await gateway({ status: 401 });
  const h2 = createHelper({ config: refused.config, home: w.home, sender: createSender({ resolve: () => null }), listProcesses: async () => '', timing: { backoffMs: 20, maxBackoffMs: 5000 } });
  h2.start();
  await sleep(400);
  assert.equal(refused.seen.length, 1, 'a wrong token is not hammered');
  h2.stop();
  await refused.close();
});

test('processes: ancestry from one cached CIM query, reused pids ignored', async () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'sessions', '10.json'), JSON.stringify({ sessionId: 'lead', status: 'busy' }));
  const out = ['10,1,100,claude,', '11,10,200,,', '12,11,300,agy,gemini-3', '13,10,50,agy,', '14,1,100,,'].join('\r\n');
  let calls = 0;
  const { scan } = createProcesses({ home, env: { listProcesses: async () => (calls++, out), processMs: () => 1000 } });
  const a = await scan(1_000_000);
  await scan(1_005_000);
  assert.equal(calls, 1, 'never more than every 15 s');
  await scan(1_016_000);
  assert.equal(calls, 2);
  assert.deepEqual([...a.busy], ['lead']);
  assert.deepEqual(a.workers.map((x) => [x.parentKey, x.model]), [['lead', 'gemini-3'], [null, '']]);
  assert.equal(parseProcesses('garbage\n1,0,0,,').size, 1);
  assert.ok(!CIM_SCRIPT.includes('"') && !CIM_SCRIPT.includes('\n'));
});

test('paths are cleaned, the log stays small, install removes only its own files', () => {
  const tidy = createTidy('C:\\Users\\bob', () => ['C:\\Users\\bob\\code\\shop']);
  assert.equal(tidy('C:\\Users\\bob\\code\\shop\\src\\a.js and C:/Users/bob/x and D:\\\\Users\\\\Al\\\\y'), 'src\\a.js and ~/x and ~\\\\y');

  const dir = tmp();
  const log = createLog(dir, 500);
  for (let i = 0; i < 100; i++) log(`command chat ok ${i}\nx`);
  assert.ok(fs.statSync(path.join(dir, 'helper.log')).size < 700);
  assert.equal(fs.readdirSync(dir).length, 2);

  const env = { APPDATA: 'C:\\Users\\bob\\AppData\\Roaming' };
  assert.equal(startupFile(env, path.win32), 'C:\\Users\\bob\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\CrewHelper.vbs');
  assert.match(vbs('C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\A B\\AppData\\Local\\Crew'), /sh\.Run """C:\\Program Files\\nodejs\\node\.exe"" --max-old-space-size=64 ""C:\\Users\\A B\\AppData\\Local\\Crew\\helper\.mjs""", 0, False/);

  const to = path.join(tmp(), 'Crew');
  copyFiles(root, to);
  // The installed folder stands alone.
  execFileSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(path.join(to, 'helper.mjs')).href)})`]);
  fs.writeFileSync(path.join(to, 'mine.txt'), 'x');
  const startup = path.join(to, '..', 'CrewHelper.vbs');
  fs.writeFileSync(startup, 'x');
  removeFiles(to, startup);
  assert.deepEqual(fs.readdirSync(to), ['mine.txt']);
  assert.ok(!fs.existsSync(startup));
});

test('lib/ matches the gateway (if this fails: node windows/bundle.mjs), and every file gets installed', () => {
  for (const f of SHARED) assert.equal(fs.readFileSync(path.join(root, 'lib', f), 'utf8'), fs.readFileSync(path.join(root, '..', 'gateway', f), 'utf8'), f);
  assert.equal(fs.readFileSync(path.join(root, 'lib', 'processes.mjs'), 'utf8'), SHIM);
  for (const f of fs.readdirSync(root).filter((x) => x.endsWith('.mjs'))) assert.ok(FILES.includes(f), f);
});

test('token counts are sent with a report: numbers only, once per count', async () => {
  const g = await gateway();
  const w = world();
  try {
    const file = path.join(w.home, '.claude', 'projects', '-u', 'u.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ type: 'assistant', uuid: 'a', sessionId: 'SECRETSESSION', timestamp: new Date().toISOString(), requestId: 'q', message: { id: 'm', model: 'claude-x', content: [{ type: 'text', text: 'SECRETWORDS' }], usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 } } }) + '\n');
    const helper = createHelper({ config: { ...g.config, dir: path.join(w.home, 'crew') }, home: w.home, env: {}, sender: createSender({ resolve: () => null }), listProcesses: async () => '', timing: { wait: 1, usageStartMs: 0 } });
    const bodies = () => g.reports.filter((r) => r.usage);
    for (let i = 0; i < 100 && !bodies().length; i++) {
      await helper.report();
      await new Promise((r) => setTimeout(r, 30));
    }
    await helper.report();
    assert.equal(bodies().length, 1);
    const [day] = Object.values(bodies()[0].usage);
    assert.deepEqual(Object.values(day).map((s) => s.k['claude|claude-x']).filter(Boolean), [[1, 2, 3, 4]]);
    assert.ok(!/SECRET/.test(JSON.stringify(bodies()[0].usage)));
    helper.stop();
  } finally {
    g.close?.();
  }
});
