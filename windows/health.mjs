// How this PC is doing, and closing what eats it (docs/MACHINE.md "Health", never-close rules of docs/HEALTH.md).
// Built-in PowerShell/CIM only, no admin, nothing installed. Command lines are read to name a script and to
// spot Crew itself; neither they nor any path ever leave this PC.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { powershellPath } from './processes.mjs';

const W = path.win32;
const APPS = 8;
const STUCK_AGE = 10 * 60; // seconds
const STUCK_SHARE = 0.8; // of one core
const ASKED = 10 * 60_000;
const UTF8 = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ";

// The scripts hold no double quotes and no newlines, so they pass as one argument untouched.
// The only things ever put into them are whole numbers checked here.
const LIST = UTF8 + [
  "$p=@(Get-CimInstance Win32_Process | ForEach-Object { $t=0; if($_.CreationDate){$t=$_.CreationDate.ToFileTimeUtc()}; @{pid=$_.ProcessId; ppid=$_.ParentProcessId; name=$_.Name; path=$_.ExecutablePath; cmd=$_.CommandLine; born=[string]$t; time=[string]($_.KernelModeTime+$_.UserModeTime); mem=$_.WorkingSetSize} })",
  '$b=$null; try{$b=Get-CimInstance Win32_Battery | Select-Object -First 1 EstimatedChargeRemaining,BatteryStatus}catch{}',
  '$s=$null; try{$s=(Get-CimInstance Win32_PageFileUsage | Measure-Object CurrentUsage -Sum).Sum}catch{}',
  "$h=@(); try{$h=@(Get-CimInstance -Namespace root/LibreHardwareMonitor -ClassName Sensor | Where-Object { $_.SensorType -eq 'Temperature' -and $_.Identifier -like '*cpu*' } | ForEach-Object { @{name=$_.Name; value=$_.Value} })}catch{}",
  'ConvertTo-Json -Compress -Depth 4 @{processes=$p; battery=$b; swapMb=$s; sensors=$h}',
].join('; ');

const ownerScript = (pids) => `${UTF8}$ids=@(${pids.join(',')}); Get-CimInstance Win32_Process | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object { $s=''; try{$s=(Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid}catch{}; '{0},{1}' -f $_.ProcessId,$s }`;

/**
 * Holds each process by handle first (its pid cannot be reused while held), then checks it is still the
 * one started at that instant, then acts. Polite closes its window; hard ends it. Prints gone, alive or denied.
 */
function closeScript(targets, force) {
  // Hashtables, because PowerShell flattens a list holding a single list.
  const pairs = targets.map((t) => `@{i=${t.pid};b='${t.born}'}`).join(',');
  const act = force ? '$g.Kill(); if(-not $g.WaitForExit(3000)){$left=$true}' : 'if(-not $g.CloseMainWindow() -or -not $g.WaitForExit(3000)){$left=$true}';
  return `${UTF8}$left=$false; $no=$false; foreach($x in @(${pairs})){ try{ $g=Get-Process -Id $x.i -ErrorAction SilentlyContinue; if($g){ $null=$g.Handle; $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$x.i); if($p -and $p.CreationDate -and [string]$p.CreationDate.ToFileTimeUtc() -eq $x.b){ ${act} } } }catch{$no=$true} }; if($no){'denied'}elseif($left){'alive'}else{'gone'}`;
}

const powershell = (env) => (script) => new Promise((resolve) => {
  execFile(powershellPath(env), ['-NoProfile', '-NonInteractive', '-Command', script],
    { timeout: 8000, maxBuffer: 16 << 20, windowsHide: true }, (e, out) => resolve(e ? '' : String(out)));
});

/** A CPU temperature from LibreHardwareMonitor's own web server, if the owner runs it. Only this PC is asked. */
export function readLhm(port = 8085) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/data.json', timeout: 500 }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d).length > 2 << 20 && req.destroy());
      res.on('error', () => resolve(null));
      res.on('end', () => {
        try {
          const found = [];
          const walk = (n, depth) => {
            if (depth > 8 || !n) return;
            if (/cpu\/\d+\/temperature\//i.test(n.SensorId || '') || /^(CPU Package|Core \(Tctl\/Tdie\))$/.test(n.Text || '')) {
              found.push({ name: n.Text, value: parseFloat(String(n.Value).replace(',', '.')) });
            }
            for (const c of n.Children || []) walk(c, depth + 1);
          };
          walk(JSON.parse(text), 0);
          resolve(pickHeat(found));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

function pickHeat(sensors) {
  const good = sensors.filter((s) => Number.isFinite(s?.value) && s.value > 1 && s.value < 125);
  const whole = good.find((s) => /package|tctl|tdie|average/i.test(s.name));
  return whole?.value ?? (good.length ? Math.max(...good.map((s) => s.value)) : null);
}

// Never closed, whatever else is true.
const SYSTEM_NAMES = /^(system|registry|memory compression|secure system|idle|smss|csrss|wininit|winlogon|services|lsass|lsaiso|svchost|fontdrvhost|dwm|explorer|sihost|ctfmon|taskmgr|msmpeng|conhost|shellexperiencehost|startmenuexperiencehost|searchhost|logonui)(\.exe)?$/i;
const CREW = /[\\/]crew[\\/](helper|gateway|brain|bar|screen|chief|windows|locker)\b|helper\.mjs|gateway[\\/](server|mcp)\.mjs|CrewHelper\.vbs|phone-?deck|deckhelper/i;
const AGENTS = /^(claude|codex|agy|orca|antigravity|windowsterminal|wt|powershell|pwsh|cmd|wezterm(-gui)?|alacritty)$/i;
const INTERPRETERS = /^(node|python[\d.]*|pythonw|ruby|bash|sh|deno|bun|powershell|pwsh|cmd|java|javaw)$/i;

const bare = (p) => String(p.name || W.basename(p.path || '')).replace(/\.exe$/i, '');
const inside = (child, folder) => child.toLowerCase().startsWith(`${folder.toLowerCase().replace(/\\+$/, '')}\\`);
export const processId = (p) => crypto.createHash('sha256').update(`${p.pid}:${p.born}`).digest('base64url').slice(0, 20);
const startedAt = (born) => Number(BigInt(born || 0) / 10_000n) - 11_644_473_600_000;
const percent = (n) => Math.round(Math.max(0, n) * 10) / 10;

export function createHealth({ env = process.env, run, self = process.pid, dir = '', now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), lhm = () => readLhm(), home = os.homedir() } = {}) {
  run ??= powershell(env);
  const root = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
  const owners = new Map(); // pid:born -> SID
  const asked = new Map(); // id -> when it was asked politely
  let reported = new Set(); // ids in the last reading: nothing else can be closed
  let last = null; // {at, spent: Map(pid:born -> seconds)}
  let lastCpu = null;

  async function list() {
    let data;
    try {
      data = JSON.parse(await run(LIST));
    } catch {
      throw new Error('Windows did not list its processes.');
    }
    const rows = [data.processes].flat().filter((p) => Number.isInteger(p?.pid) && /^\d+$/.test(p.born)).map((p) => ({
      pid: p.pid, ppid: p.ppid, name: String(p.name || ''), path: String(p.path || ''), cmd: String(p.cmd || ''), born: p.born,
      start: startedAt(p.born), spent: Number(p.time) / 1e7 || 0, mem: Number(p.mem) || 0, key: `${p.pid}:${p.born}`,
    }));
    return { data, rows };
  }

  // Asking for an owner is slow, so each process is asked about once.
  async function learnOwners(rows) {
    const unknown = rows.filter((p) => (p.pid === self || (p.path && !inside(p.path, root))) && p.pid > 4 && !owners.has(p.key));
    if (unknown.length) {
      const sid = new Map(String(await run(ownerScript(unknown.map((p) => p.pid)))).split(/\r?\n/).map((l) => /^(\d+),(S-[\d-]+|[\w-]*)\s*$/.exec(l)).filter(Boolean).map((m) => [Number(m[1]), m[2]]));
      for (const p of unknown) if (sid.get(p.pid)) owners.set(p.key, sid.get(p.pid));
    }
    const alive = new Set(rows.map((p) => p.key));
    for (const key of owners.keys()) if (!alive.has(key)) owners.delete(key);
  }

  /** The processes that may be closed: the owner's own, not Windows, not Crew. */
  function closable(rows) {
    const byPid = new Map(rows.map((p) => [p.pid, p]));
    const parentOf = (p) => {
      const up = byPid.get(p.ppid);
      return up && up.start <= p.start ? up : null; // a "parent" younger than its child is a reused pid
    };
    const crew = new Set([self]);
    for (let p = byPid.get(self), hops = 0; p && hops < 20; p = parentOf(p), hops++) crew.add(p.pid);
    for (const p of rows) {
      for (let up = parentOf(p), hops = 0; up && hops < 20; up = parentOf(up), hops++) if (up.pid === self) crew.add(p.pid);
    }
    const me = rows.find((p) => p.pid === self);
    const mine = me && owners.get(me.key);
    const ok = rows.filter((p) => mine && owners.get(p.key) === mine && p.pid > 4 && p.path && !inside(p.path, root) &&
      !SYSTEM_NAMES.test(p.name) && !crew.has(p.pid) && !CREW.test(p.path) && !CREW.test(p.cmd) && !(dir && inside(p.path, dir)));
    return { ok, parentOf };
  }

  /** Helpers are added up under their app: same program, or a child living in the app's own folder. */
  function groups(rows) {
    const { ok, parentOf } = closable(rows);
    const open = new Set(ok);
    const keyOf = (p) => {
      let at = p;
      for (let up = parentOf(at), hops = 0; up && hops < 20 && open.has(up) && !INTERPRETERS.test(bare(up)) && W.dirname(up.path).length > 3 &&
        (up.path.toLowerCase() === at.path.toLowerCase() || inside(at.path, W.dirname(up.path))); up = parentOf(up), hops++) at = up;
      return INTERPRETERS.test(bare(at)) ? at.key : at.path.toLowerCase();
    };
    const map = new Map();
    for (const p of ok) {
      const key = keyOf(p);
      (map.get(key) ?? map.set(key, []).get(key)).push(p);
    }
    return [...map.values()].map((members) => {
      const pids = new Set(members.map((m) => m.pid));
      const main = members.filter((m) => !pids.has(m.ppid)).sort((a, b) => a.start - b.start)[0] || members[0];
      const script = INTERPRETERS.test(bare(main)) && /([^\\/\s"']+\.(py|pyw|m?js|cjs|ts|rb|sh|ps1|jar))(?=["'\s]|$)/i.exec(main.cmd)?.[1];
      const agent = AGENTS.test(bare(main)) || /@anthropic-ai[\\/]claude-code|@openai[\\/]codex/.test(main.cmd);
      return { main, members, agent, name: `${bare(main)}${script ? ` (${script})` : ''}` };
    });
  }

  function cpuTimes() {
    return os.cpus().reduce((a, c) => {
      const total = Object.values(c.times).reduce((x, y) => x + y, 0);
      return { total: a.total + total, idle: a.idle + c.times.idle };
    }, { total: 0, idle: 0 });
  }

  const spentBy = (rows) => ({ at: now(), spent: new Map(rows.map((p) => [p.key, p.spent])) });

  async function read() {
    // CPU is a rate: it needs two looks. A recent one is reused.
    if (!last || now() - last.at > 60_000) {
      lastCpu = cpuTimes();
      last = spentBy((await list()).rows);
      await sleep(1000);
    }
    const { data, rows } = await list();
    await learnOwners(rows);
    const seconds = Math.max((now() - last.at) / 1000, 1);
    // New since the last look: unknown rate, so zero rather than a guess.
    const rate = (p) => (last.spent.has(p.key) ? (Math.max(0, p.spent - last.spent.get(p.key)) / seconds) * 100 : 0);
    const all = groups(rows).map((g) => ({ ...g, cpu: g.members.reduce((s, p) => s + rate(p), 0), mem: g.members.reduce((s, p) => s + p.mem, 0) }));

    const stuck = [];
    for (const g of all) {
      for (const p of g.members) {
        const age = (now() - p.start) / 1000;
        if (stuck.length >= 10 || age < STUCK_AGE || p.spent / age <= STUCK_SHARE || rate(p) < 50) continue;
        stuck.push({ id: processId(p), name: (p === g.main ? g.name : bare(p)).slice(0, 60), minutes: Math.round(age / 60), cpu: percent((p.spent / age) * 100) });
      }
    }
    const busiest = [...all].sort((a, b) => b.cpu - a.cpu || b.mem - a.mem).slice(0, APPS);
    const biggest = [...all].sort((a, b) => b.mem - a.mem).slice(0, APPS / 2);
    const apps = [...new Set([...biggest, ...busiest])].slice(0, APPS)
      .map((g) => ({ id: processId(g.main), name: g.name.slice(0, 40), cpu: percent(g.cpu), mem: g.mem, ...(g.agent ? { agent: true } : {}) }));
    last = spentBy(rows);

    const times = cpuTimes();
    const total = times.total - (lastCpu?.total ?? 0);
    const cpu = total > 0 ? Math.min(100, percent(100 * (1 - (times.idle - (lastCpu?.idle ?? 0)) / total))) : null;
    lastCpu = times;
    let disk = {};
    try {
      const s = fs.statfsSync(home);
      disk = { diskFree: s.bavail * s.bsize, diskTotal: s.blocks * s.bsize };
    } catch {}
    const battery = data.battery?.EstimatedChargeRemaining;
    const heat = pickHeat([data.sensors].flat().filter(Boolean)) ?? (await lhm());

    reported = new Set([...apps, ...stuck].map((x) => x.id));
    return {
      ...(heat == null ? {} : { heat }),
      ...(cpu == null ? {} : { cpu }),
      memUsed: os.totalmem() - os.freemem(),
      memTotal: os.totalmem(),
      ...(Number.isFinite(data.swapMb) ? { swapUsed: data.swapMb * 1024 * 1024 } : {}),
      ...disk,
      // BatteryStatus 2 is "on mains", 6 to 9 are kinds of charging.
      ...(Number.isFinite(battery) && battery <= 100 ? { battery, charging: [6, 7, 8, 9].includes(data.battery.BatteryStatus) } : {}),
      apps,
      stuck,
    };
  }

  /** The processes an id stands for right now, under today's rules. */
  async function find(id) {
    const { rows } = await list();
    await learnOwners(rows);
    for (const g of groups(rows)) {
      if (processId(g.main) === id) return { main: g.main, members: g.members };
      const one = g.members.find((p) => processId(p) === id);
      if (one) return { main: one, members: [one] };
    }
    return null;
  }

  return {
    read,
    async close(id, force) {
      if (!reported.has(id)) throw new Error('That is not there any more: it may be already closed.');
      const hard = force === true;
      if (hard && !(now() - (asked.get(id) ?? -Infinity) < ASKED)) throw new Error('Ask it to close first, then force it.');
      const found = await find(id);
      if (!found) throw new Error('It is already closed, or may not be closed.');
      const answer = String(await run(closeScript(hard ? found.members : [found.main], hard))).trim().split(/\r?\n/).pop();
      if (answer !== 'gone' && answer !== 'alive') throw new Error('Windows would not let Crew close it.');
      if (!hard) asked.set(id, now());
      if (asked.size > 100) asked.delete(asked.keys().next().value);
      return { closed: answer === 'gone' };
    },
  };
}
