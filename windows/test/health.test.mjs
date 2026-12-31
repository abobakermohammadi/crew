// Health and close, with a fake PowerShell. No Windows here: the scripts themselves are unproven.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { selfSigned } from '../../gateway/selfcert.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { createHelper } from '../helper.mjs';
import { createHealth, readLhm } from '../health.mjs';

const NOW = Date.UTC(2026, 11, 30, 12);
const born = (minutesAgo) => String((BigInt(NOW - minutesAgo * 60_000) + 11_644_473_600_000n) * 10_000n);
const P = (pid, ppid, path, o = {}) => ({ pid, ppid, name: path ? path.split('\\').pop() : o.name, path, cmd: o.cmd ?? path, born: born(o.age ?? 100), time: String(Math.round((o.spent ?? 1) * 1e7)), mem: o.mem ?? 1e6 });
const CODE = 'C:\\Users\\bob\\AppData\\Local\\Programs\\Code\\Code.exe';
const PY = 'C:\\Python\\python.exe';
const ME = 'S-1-5-21-me';

function machine() {
  const m = {
    scripts: [],
    result: 'gone',
    owners: { 50: ME, 60: ME, 61: ME, 62: ME, 70: ME, 80: 'S-1-5-21-other', 90: ME, 100: ME, 101: ME, 110: ME, 120: '' },
    processes: [
      P(4, 0, null, { name: 'System' }),
      P(20, 4, 'C:\\Windows\\System32\\csrss.exe', { spent: 5000 }),
      P(21, 4, 'C:\\Windows\\explorer.exe'),
      P(50, 21, 'C:\\Program Files\\nodejs\\node.exe', { cmd: 'node C:\\Users\\bob\\AppData\\Local\\Crew\\helper.mjs' }), // us
      P(60, 21, CODE, { mem: 5e8, age: 200 }),
      P(61, 60, CODE, { mem: 3e8 }),
      P(62, 61, 'C:\\Users\\bob\\AppData\\Local\\Programs\\Code\\resources\\rg.exe', { mem: 1e7 }),
      P(70, 21, PY, { cmd: 'python C:\\secret\\leak.py --key=hunter2', spent: 5900, age: 100 }),
      P(80, 4, 'C:\\Games\\other.exe', { spent: 6000 }),
      P(90, 50, 'C:\\tools\\claude.exe'), // started by Crew
      P(100, 21, 'C:\\tools\\claude.exe', { mem: 2e8 }),
      P(110, 21, 'C:\\Program Files\\nodejs\\node.exe', { cmd: 'node C:\\crew\\gateway\\server.mjs' }),
      P(120, 4, 'C:\\Vendor\\locked.exe'),
    ],
    async run(script) {
      m.scripts.push(script);
      if (script.includes('GetOwnerSid')) return /\$ids=@\(([\d,]*)\)/.exec(script)[1].split(',').map((p) => `${p},${m.owners[p] ?? ''}`).join('\r\n');
      if (script.includes('CloseMainWindow') || script.includes('.Kill()')) {
        if (m.result === 'gone') {
          const ids = [...script.matchAll(/@\{i=(\d+);b='(\d+)'\}/g)].map((x) => Number(x[1]));
          m.processes = m.processes.filter((p) => !ids.includes(p.pid));
        }
        return `${m.result}\r\n`;
      }
      const at = m.spentMore ?? 0;
      m.spentMore = at + 1;
      // The busy one keeps burning between the two looks.
      return JSON.stringify({ processes: m.processes.map((p) => (p.pid === 70 ? { ...p, time: String(Number(p.time) + at * 1e7) } : p)), battery: { EstimatedChargeRemaining: 80, BatteryStatus: 2 }, swapMb: 100, sensors: m.sensors ?? [] });
    },
  };
  let clock = NOW;
  m.health = createHealth({ run: m.run, env: { SystemRoot: 'C:\\Windows' }, self: 50, dir: 'C:\\Users\\bob\\AppData\\Local\\Crew', now: () => clock, sleep: async (ms) => (clock += ms), lhm: async () => null });
  return m;
}

test('readings: apps added up, stuck named by script, nothing private, system and others left out', async () => {
  const m = machine();
  const h = await m.health.read();
  assert.deepEqual(h.apps.map((a) => a.name).sort(), ['Code', 'claude', 'python (leak.py)']);
  const code = h.apps.find((a) => a.name === 'Code');
  assert.equal(code.mem, 8.1e8);
  assert.equal(h.apps.find((a) => a.name === 'claude').agent, true);
  assert.deepEqual(h.stuck.map((s) => [s.name, s.minutes]), [['python (leak.py)', 100]]);
  assert.ok(h.stuck[0].cpu > 90);
  assert.deepEqual([h.battery, h.charging, h.swapUsed], [80, false, 100 * 1024 * 1024]);
  assert.ok(!('heat' in h) && !('thermal' in h));
  for (const a of [...h.apps, ...h.stuck]) assert.match(a.id, /^[A-Za-z0-9_-]{1,64}$/);
  assert.ok(!/hunter2|secret|C:\\\\|Users/.test(JSON.stringify(h)));
});

test('heat only from LibreHardwareMonitor, and only a believable CPU reading', async () => {
  const m = machine();
  m.sensors = [{ name: 'Core #1', value: 55 }, { name: 'CPU Package', value: 61.5 }];
  assert.equal((await m.health.read()).heat, 61.5);
  const tree = { Text: 'Sensor', Children: [{ Text: 'Intel Core', Children: [{ Text: 'CPU Package', SensorId: '/intelcpu/0/temperature/0', Value: '72,0 °C', Children: [] }] }, { Text: 'GPU', SensorId: '/gpu/0/temperature/0', Value: '90 °C' }] };
  const server = http.createServer((req, res) => res.end(req.url === '/data.json' ? JSON.stringify(tree) : 'x'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  assert.equal(await readLhm(server.address().port), 72);
  await new Promise((r) => server.close(r));
  assert.equal(await readLhm(1), null);
});

test('close: polite first, force only second, only what was reported, checked again', async () => {
  const m = machine();
  const h = await m.health.read();
  const code = h.apps.find((a) => a.name === 'Code').id;
  await assert.rejects(m.health.close(code, true), /first/);
  await assert.rejects(m.health.close('made-up', false), /closed|there/);
  m.result = 'alive';
  assert.deepEqual(await m.health.close(code, false), { closed: false });
  let kill = m.scripts.at(-1);
  assert.ok(kill.includes('CloseMainWindow') && !kill.includes('.Kill()') && kill.includes('@{i=60;') && !kill.includes('@{i=61;'));
  m.result = 'gone';
  assert.deepEqual(await m.health.close(code, true), { closed: true });
  kill = m.scripts.at(-1);
  for (const pid of [60, 61, 62]) assert.ok(kill.includes(`@{i=${pid};`), String(pid));
  await assert.rejects(m.health.close(code, false), /already closed/);
});

test('a reused pid or a changed owner is never signalled', async () => {
  const m = machine();
  const h = await m.health.read();
  const py = h.stuck[0].id;
  const before = () => m.scripts.filter((s) => s.includes('CloseMainWindow')).length;
  m.processes = m.processes.map((p) => (p.pid === 70 ? { ...p, born: born(1) } : p));
  await assert.rejects(m.health.close(py, false), /already closed/);
  assert.equal(before(), 0);
  // Even a reported id is refused if the never-close rules now apply to it.
  const n = machine();
  const again = await n.health.read();
  n.processes = n.processes.map((p) => (p.pid === 70 ? { ...p, path: 'C:\\WINDOWS\\py.exe' } : p));
  await assert.rejects(n.health.close(again.stuck[0].id, false), /already closed/);
  n.result = 'denied';
  n.processes = n.processes.map((p) => (p.pid === 70 ? { ...p, path: PY } : p));
  await assert.rejects(n.health.close(again.stuck[0].id, false), /would not/);
  for (const s of [...m.scripts, ...n.scripts]) assert.ok(!s.includes('"') && !s.includes('\n') && !s.includes('hunter2'));
});

test('the helper sends health only while watched, and takes the close command', async () => {
  const sent = [];
  let next = 30;
  const tls = await fakeGateway((route, body) => (sent.push([route, body]), route.endsWith('/report') ? { ok: true, next } : {}));
  const health = { reads: 0, async read() { return this.reads++, { cpu: 5, apps: [], stuck: [] }; }, async close(target, force) { return { closed: force && target === 'x1' }; } };
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-health-'));
  const helper = createHelper({ config: tls.config, home, dir: home, health, listProcesses: async () => '', sender: { running: () => false, canRun: () => false }, timing: { healthMs: 0 } });
  const reports = () => sent.filter(([r]) => r.endsWith('/report')).map(([, b]) => b);
  const tick = () => new Promise((r) => setTimeout(r, 20));
  try {
    await helper.report();
    assert.equal(health.reads, 0);
    next = 3;
    await helper.report(); // now told someone is watching
    await helper.report();
    await tick();
    await helper.report();
    assert.equal(reports()[0].health, undefined);
    assert.equal(reports().at(-1).health.cpu, 5);
    next = 30;
    await helper.report();
    await helper.report();
    assert.equal(reports().at(-1).health, undefined);
    await helper.command({ id: 'c-1', type: 'close', target: 'x1', force: true });
    assert.deepEqual(sent.find(([r]) => r.endsWith('/result'))[1], { name: 'Desk PC', id: 'c-1', ok: true, closed: true });
  } finally {
    helper.stop();
    await tls.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

async function fakeGateway(answer) {
  const made = selfSigned();
  const server = https.createServer(made, async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    res.end(JSON.stringify(answer(req.url, chunks.length ? JSON.parse(Buffer.concat(chunks)) : null)));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const fp = crypto.createHash('sha256').update(new crypto.X509Certificate(made.cert).raw).digest('hex');
  return {
    config: { urls: [`https://127.0.0.1:${server.address().port}`], token: 't'.repeat(43), fp, name: 'Desk PC' },
    close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))),
  };
}
