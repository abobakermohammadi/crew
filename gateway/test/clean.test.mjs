import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { contextFrom } from '../context.mjs';
import { createHealth, groupApps, parseProcesses, processId, seconds } from '../health.mjs';
import { sleep, until, world } from './helpers.mjs';

const lstart = (pid) => execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { env: { LC_ALL: 'C', TZ: 'UTC' } }).toString().trim();
const sleeper = (code = 'setInterval(()=>{},1000)') => spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
const alive = (child) => child.exitCode === null && child.signalCode === null;

test('a chat open in a window is marked and refused; headless and dead ones are not', async () => {
  const w = await world({ brain: false, orca: false });
  const child = sleeper();
  try {
    const dir = path.join(w.home, '.claude', 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    const record = (extra) => {
      const d = { pid: child.pid, sessionId: 's1', entrypoint: 'claude-desktop', kind: 'interactive', procStart: lstart(child.pid), startedAt: Date.now(), ...extra };
      fs.writeFileSync(path.join(dir, `${d.pid}.json`), JSON.stringify(d));
      fs.writeFileSync(path.join(w.dir, 'procs.json'), JSON.stringify([{ pid: child.pid, ppid: 1, comm: 'claude', lstart: lstart(child.pid) }]));
    };
    fs.writeFileSync(path.join(dir, 'junk.json'), 'not json');
    fs.writeFileSync(path.join(dir, '999999.json'), '{"odd":true}');
    record();
    const open = await until(async () => {
      const a = await w.agent('Fix the login page');
      return a.openOnMac && a;
    }, 12_000);
    const send = (id) => w.call('POST', '/v1/send', { body: { agent: open.id, text: 'hi', requestId: id } });
    const sends = () => w.deck.calls.filter((c) => c.path === '/api/agent/send').length;
    const r = await send('req-open-001');
    assert.deepEqual([r.status, r.body], [409, { error: 'This chat is open on your Mac.', code: 'open_on_mac' }]);
    const other = (await w.state()).agents.find((a) => a.title === 'Ship the billing page');
    const h = await w.call('POST', '/v1/handoff', { body: { from: other.id, to: open.id } });
    assert.deepEqual([h.status, h.body.code, sends()], [409, 'open_on_mac', 0]);

    for (const [i, extra] of [{ entrypoint: 'sdk-cli' }, { procStart: 'Mon Jan  5 00:00:00 2026', startedAt: 1 }].entries()) {
      record(extra);
      await sleep(5200); // the list is cached for 5 s
      assert.equal((await send(`req-open-10${i}`)).status, 200, JSON.stringify(extra));
    }
    record();
    await sleep(5200);
    child.kill();
    await until(() => !alive(child));
    const last = await send('req-open-200');
    assert.equal(last.status, 200, `a dead process is not an open window: ${last.text}`);
  } finally {
    child.kill('SIGKILL');
    await w.close();
  }
});

test('context: what was used, and the size only when the tool says it', async () => {
  assert.deepEqual(contextFrom([{ type: 'assistant', message: { usage: { input_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 8, output_tokens: 999 } } }]), { used: 110 });
  assert.deepEqual(contextFrom([{ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 500 }, model_context_window: 1000 } } }]), { used: 500, max: 1000 });
  assert.equal(contextFrom([{ type: 'assistant', isSidechain: true, message: { usage: { input_tokens: 5 } } }, { type: 'user' }]), null);

  const w = await world({ brain: false, orca: false });
  try {
    const file = path.join(w.home, '.claude', 'projects', '-x', 's1.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 10, cache_read_input_tokens: 40_000 } } }) + '\n');
    w.deck.data.sessions[0].file = file;
    await until(async () => (await w.agent('Fix the login page')).context);
    assert.deepEqual((await w.agent('Fix the login page')).context, { used: 40_010 });
    assert.equal((await w.agent('Ship the billing page')).context, undefined);
  } finally {
    await w.close();
  }
});

const row = (o) => ({ pid: 1000, ppid: 1, uid: 501, cpu: 0, mem: 1, spent: 0, start: Date.now() - 3600_000, path: '/Applications/Zed.app/Contents/MacOS/zed', ...o });
const fake = (rows, extra = {}) => createHealth({ machineName: 'Mac', me: 501, self: 1, processes: async () => rows, kill: () => {}, barDir: '/nope', waitMs: 0, ...extra });

test('ps lines, app groups and times', () => {
  const [p] = parseProcesses('  52   1   501  99.5  2048   1-01:02:03.50 Tue Dec 29 15:55:41 2026 /Applications/My App.app/Contents/MacOS/My App\n');
  assert.deepEqual([p.pid, p.mem, p.spent, p.path], [52, 2048 * 1024, 90123.5, '/Applications/My App.app/Contents/MacOS/My App']);
  assert.equal(seconds('3:04.05'), 184.05);
  const [g] = groupApps([
    row({ pid: 11, ppid: 10, cpu: 5, mem: 7, path: '/Applications/Zed.app/Contents/Frameworks/Zed Helper.app/Contents/MacOS/Zed Helper' }),
    row({ pid: 10, cpu: 1, mem: 3 }),
  ]);
  assert.deepEqual([g.name, g.main.pid, g.cpu, g.mem], ['Zed', 10, 6, 10]);
});

test('never closes system parts, other people, or Crew; only asks first; checks the start time again', async () => {
  const forbidden = [
    row({ pid: 2, path: '/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder' }),
    row({ pid: 3, path: '/usr/libexec/secd' }),
    row({ pid: 4, uid: 0, path: '/Applications/Other.app/Contents/MacOS/other' }),
    row({ pid: 5, path: '/Users/x/Work/Active/crew/bar/build/Crew Bar.app/Contents/MacOS/CrewBar' }),
    row({ pid: 700, path: '/bin/zsh' }),
    row({ pid: 701, ppid: 700, path: '/usr/local/bin/node' }), // the gateway itself (self)
    row({ pid: 702, ppid: 701, path: '/usr/local/bin/worker' }),
  ];
  const sent = [];
  let rows = [...forbidden, row({ pid: 9, cpu: 80, spent: 3500 })];
  const health = createHealth({ machineName: 'Mac', me: 501, self: 701, processes: async () => rows, kill: (pid, sig) => sent.push([pid, sig]), barDir: '/nope', waitMs: 0 });
  const h = await health.get();
  assert.deepEqual(h.apps.map((a) => a.name), ['Zed']);
  assert.deepEqual(h.stuck.map((s) => [s.name, s.minutes]), [['Zed', 60]]);
  assert.ok(h.cpu >= 0 && h.memTotal > 0 && h.diskTotal > 0 && !('heat' in h));
  assert.ok(!JSON.stringify(h).includes('/Applications'));
  for (const p of forbidden) await assert.rejects(health.close({ id: processId(p.pid, p.start) }), { status: 403 }, p.path);
  const id = h.apps[0].id;
  await assert.rejects(health.close({ id, force: true }), { status: 409 });
  await health.close({ id });
  await health.close({ id, force: true });
  assert.deepEqual(sent, [[9, 'SIGTERM'], [9, 'SIGKILL']]);
  rows = [row({ pid: 9, start: Date.now() })]; // the pid now belongs to something else
  await assert.rejects(health.close({ id }), { status: 409 });
  assert.equal(sent.length, 2);
});

test('closes a throwaway process: SIGTERM first, SIGKILL only after it ignored that', async () => {
  const polite = sleeper();
  const stubborn = sleeper("process.on('SIGTERM',()=>{});console.log('ready');setInterval(()=>{},1000)");
  try {
    await new Promise((r) => stubborn.stdout.once('data', r));
    // Real listing and real signals, but only these two processes are ever visible.
    const mine = async () => parseProcesses(execFileSync('/bin/ps', ['-o', 'pid=,ppid=,uid=,pcpu=,rss=,time=,lstart=,comm=', '-p', `${polite.pid},${stubborn.pid}`].filter(Boolean), { env: { LC_ALL: 'C', TZ: 'UTC' } }).toString()).map((p) => ({ ...p, ppid: 1 }));
    const safe = () => mine().catch(() => []);
    const health = createHealth({ machineName: 'Mac', self: 1, processes: safe, barDir: '/nope', waitMs: 1500 });
    const rows = await safe();
    const id = (child) => {
      const p = rows.find((r) => r.pid === child.pid);
      return processId(p.pid, p.start);
    };
    const first = id(polite);
    assert.deepEqual(await health.close({ id: first }), { ok: true, closed: true });
    await until(() => !alive(polite));
    const second = id(stubborn);
    assert.deepEqual(await health.close({ id: second }), { ok: true, closed: false });
    assert.ok(alive(stubborn));
    await health.close({ id: second, force: true });
    await until(() => stubborn.signalCode === 'SIGKILL');
  } finally {
    polite.kill('SIGKILL');
    stubborn.kill('SIGKILL');
  }
});

test('health routes: heat from Crew Bar when built, a PC as it reports itself, close passed to it', async () => {
  const bar = fs.mkdtempSync('/private/tmp/claude-501/crew-bar-');
  fs.writeFileSync(path.join(bar, 'CrewBar'), "#!/bin/sh\necho 'temperature  61.5 C (8 die sensors), thermal fair'\n", { mode: 0o755 });
  const w = await world({ brain: false, orca: false, extra: { health: { barDir: bar, processes: async () => [], waitMs: 0 } } });
  try {
    const machine = (method, route, body) => w.call(method, route, { body, token: null, headers: { 'X-Crew-Machine-Token': w.app.config.machineToken } });
    await machine('POST', '/v1/machine/report', { name: 'Desk PC', sessions: [], health: { cpu: 12, memTotal: 5, evil: 'C:\\secret', apps: [{ id: 'a1', name: 'Code', cpu: 1, mem: 2, path: 'C:\\x' }, { id: '../x', name: 'bad' }] } });
    const r = (await w.call('GET', '/v1/health')).body;
    assert.deepEqual([r.machines[0].platform, r.machines[0].heat, r.machines[0].thermal], ['mac', 61.5, 'fair']);
    const pc = r.machines[1];
    assert.deepEqual([pc.name, pc.cpu, pc.apps, pc.stuck], ['Desk PC', 12, [{ id: 'a1', name: 'Code', cpu: 1, mem: 2 }], []]);
    assert.ok(!JSON.stringify(r).includes('secret'));

    const poll = machine('GET', '/v1/machine/commands?name=Desk%20PC&wait=5');
    const closing = w.call('POST', '/v1/health/close', { body: { machine: 'Desk PC', id: 'a1' } });
    const [command] = (await poll).body.commands;
    assert.deepEqual([command.type, command.target, command.force], ['close', 'a1', false]);
    await machine('POST', '/v1/machine/result', { name: 'Desk PC', id: command.id, ok: true, closed: true });
    assert.deepEqual((await closing).body, { ok: true, closed: true });
    assert.equal((await w.call('POST', '/v1/health/close', { body: { machine: 'Nope', id: 'a1' } })).status, 404);
    assert.equal((await w.call('GET', '/v1/health', { token: w.app.config.agentToken })).status, 401);
  } finally {
    fs.rmSync(bar, { recursive: true, force: true });
    await w.close();
  }
});

test('good morning is offered for phone requests only, and nothing wakes with nobody there', async () => {
  let hellos = 0;
  let made = 0;
  const chief = { createChief: () => (made++, { agent: () => ({ id: 'chief', title: 'Chief', tool: 'Chief', project: 'Chief', state: 'idle', at: 1, canSend: true, canStop: false, pinned: true, doing: '' }), hello: () => hellos++, onState: async () => {}, tick: async () => {}, close() {} }) };
  let here = true;
  const w = await world({ brain: false, orca: false, extra: { modules: { chief, projects: null }, onThisMac: () => here } });
  try {
    await sleep(300);
    assert.deepEqual([made, hellos], [0, 0]);
    const lead = await w.agent('Fix the login page');
    await w.call('GET', `/v1/chat?agent=${lead.id}`);
    assert.equal(hellos, 0, 'the desktop on this Mac');
    here = false;
    await w.call('GET', '/v1/brief');
    await w.call('GET', '/v1/limits');
    assert.equal(hellos, 0, 'only state and chat');
    await w.call('GET', '/v1/state');
    await w.call('GET', `/v1/chat?agent=${lead.id}`);
    await until(() => hellos === 2);
    assert.equal(made, 1);
  } finally {
    await w.close();
  }
});
