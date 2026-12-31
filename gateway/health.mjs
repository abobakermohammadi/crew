// How this Mac is doing, and closing what eats it. Readings are taken only when a client asks.
// The never-close rules are docs/HEALTH.md's: a process is named by pid + start time, checked again
// right before the signal; SIGTERM first; only the person's own processes; never system parts or Crew's.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Failure } from './errors.mjs';

const TTL = 3000;
const STUCK_AGE = 10 * 60; // seconds
const STUCK_SHARE = 0.8; // of one core
const APPS = 8;
const BAR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bar', 'build', 'Crew Bar.app', 'Contents', 'MacOS');
const SYSTEM_PATHS = /^\/(System|usr\/libexec|usr\/sbin|sbin|Library\/Apple)\//;
const SYSTEM_NAMES = /^(launchd|kernel_task|WindowServer|loginwindow|Finder|Dock|SystemUIServer|Control ?Center|NotificationCenter|Spotlight)$/i;
const CREW = /crew[- ](bar|screen|brain|whisper)|\/crew\/(gateway|brain|bar|screen|chief)\/|gateway\/server\.mjs|gateway\/mcp\.mjs/i;
const AGENTS = /^(claude|codex|agy|orca|antigravity|terminal|iterm2?|ghostty|kitty|warp|wezterm(-gui)?|alacritty|tmux)$/i;
const INTERPRETERS = /^(node|python[\d.]*|ruby|bash|zsh|sh|deno|bun)$/i;

const percent = (n) => Math.round(Math.max(0, n) * 10) / 10;
export const processId = (pid, start) => crypto.createHash('sha256').update(`${pid}:${start}`).digest('base64url').slice(0, 20);
/** "1-02:03:04.05" or "3:04.05" to seconds. */
export const seconds = (s) => String(s).split(/[-:]/).map(Number).reverse().reduce((sum, v, i) => sum + v * [1, 60, 3600, 86400][i], 0);

export function parseProcesses(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    out.push({ pid: +m[1], ppid: +m[2], uid: +m[3], cpu: +m[4], mem: +m[5] * 1024, spent: seconds(m[6]), start: Date.parse(`${m[7]} UTC`), path: m[8] });
  }
  return out;
}
const appOf = (p) => /\/([^/]+)\.app\//.exec(p)?.[1];
export const nameOf = (p) => appOf(p.path) || path.basename(p.path);

/** pids that are this gateway, what started it, or what it started. */
function ours(rows, self) {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const out = new Set([self]);
  for (let at = byPid.get(self)?.ppid, hops = 0; at > 1 && hops < 20; at = byPid.get(at)?.ppid, hops++) out.add(at);
  for (const r of rows) {
    for (let at = r.ppid, hops = 0; at > 1 && hops < 20; at = byPid.get(at)?.ppid, hops++) {
      if (at === self) out.add(r.pid);
    }
  }
  return out;
}

/** Why a process may never be closed, or null. command is its command line, if it was needed. */
export function protectedWhy(p, { me, mine, command = '' }) {
  if (p.pid <= 1 || p.uid !== me) return 'It is not yours.';
  if (SYSTEM_PATHS.test(p.path) || SYSTEM_NAMES.test(nameOf(p))) return 'It is part of macOS.';
  if (mine.has(p.pid) || CREW.test(p.path) || CREW.test(command)) return 'Crew needs it.';
  return null;
}

/** Apps with their helpers added up; everything else one row per process. */
export function groupApps(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = appOf(r.path) ? `app:${appOf(r.path)}` : `pid:${r.pid}`;
    (groups.get(key) ?? groups.set(key, []).get(key)).push(r);
  }
  return [...groups.values()].map((members) => {
    const inGroup = new Set(members.map((m) => m.pid));
    // The one to ask to quit: started from outside the group, preferably the app's own binary.
    const roots = members.filter((m) => !inGroup.has(m.ppid));
    const main = roots.find((m) => /\.app\/Contents\/MacOS\/[^/]+$/.test(m.path) && !/Helper|disclaimer/i.test(path.basename(m.path))) ||
      roots.sort((a, b) => a.start - b.start)[0] || members[0];
    return { main, name: nameOf(main), cpu: members.reduce((s, m) => s + m.cpu, 0), mem: members.reduce((s, m) => s + m.mem, 0) };
  });
}

const run = (cmd, argv, env, timeout = 5000) =>
  new Promise((resolve) => execFile(cmd, argv, { env: { ...env, LC_ALL: 'C', TZ: 'UTC' }, timeout, maxBuffer: 4 << 20 }, (_, out) => resolve(String(out || ''))));

export function createHealth({ env = process.env, home = os.homedir(), machineName, self = process.pid, me = process.getuid?.(), kill = (pid, sig) => process.kill(pid, sig), barDir = BAR, processes, waitMs = 2000 }) {
  let cached = null;
  let running = null;
  let lastCpu = null;
  const asked = new Map(); // id -> when SIGTERM was sent

  const listProcesses = processes ?? (async () => parseProcesses(await run('ps', ['-axo', 'pid=,ppid=,uid=,pcpu=,rss=,time=,lstart=,comm='], env)));
  const commandOf = (pid) => run('ps', ['-o', 'command=', '-p', String(pid)], env);

  const cpuTimes = () => os.cpus().reduce((a, c) => {
    const total = Object.values(c.times).reduce((x, y) => x + y, 0);
    return { total: a.total + total, idle: a.idle + c.times.idle };
  }, { total: 0, idle: 0 });
  async function cpu() {
    if (!lastCpu || Date.now() - lastCpu.at > 60_000) {
      lastCpu = { at: Date.now(), ...cpuTimes() };
      await new Promise((r) => setTimeout(r, 200));
    }
    const now = cpuTimes();
    const total = now.total - lastCpu.total;
    const busy = total > 0 ? 100 * (1 - (now.idle - lastCpu.idle) / total) : 0;
    lastCpu = { at: Date.now(), ...now };
    return percent(busy);
  }

  async function memory() {
    const text = await run('vm_stat', [], env);
    const page = Number(/page size of (\d+)/.exec(text)?.[1]);
    const pages = (name) => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(text)?.[1] ?? NaN);
    const used = (pages('Pages active') + pages('Pages wired down') + pages('Pages occupied by compressor')) * page;
    const swap = /used = ([\d.]+)([MG])/.exec(await run('sysctl', ['-n', 'vm.swapusage'], env));
    return {
      ...(Number.isFinite(used) ? { memUsed: Math.min(used, os.totalmem()) } : {}),
      memTotal: os.totalmem(),
      ...(swap ? { swapUsed: Math.round(+swap[1] * (swap[2] === 'G' ? 1024 ** 3 : 1024 ** 2)) } : {}),
    };
  }

  function disk() {
    try {
      const s = fs.statfsSync(home);
      return { diskFree: s.bavail * s.bsize, diskTotal: s.blocks * s.bsize };
    } catch {
      return {};
    }
  }

  async function battery() {
    const text = await run('pmset', ['-g', 'batt'], env);
    const m = /(\d+)%;\s*([a-z ]+)/i.exec(text);
    return m ? { battery: +m[1], charging: /^(charging|charged|finishing)/i.test(m[2]) } : {};
  }

  // The temperature needs the sensors, which the Crew Bar app reads. Without it, there is none.
  async function heat() {
    let binary;
    try {
      binary = fs.readdirSync(barDir).map((n) => path.join(barDir, n))[0];
    } catch {}
    if (!binary) return {};
    const text = await run(binary, ['--print-once'], env, 8000);
    const t = /^temperature\s+([\d.]+) C/m.exec(text);
    const state = /^temperature.*thermal (\w+)/m.exec(text);
    return { ...(t ? { heat: Number(t[1]) } : {}), ...(state ? { thermal: state[1] } : {}) };
  }

  async function lists() {
    const rows = await listProcesses();
    const mine = ours(rows, self);
    const judge = async (p) => {
      const command = INTERPRETERS.test(path.basename(p.path)) ? await commandOf(p.pid) : '';
      return { command, why: protectedWhy(p, { me, mine, command }) };
    };
    const apps = [];
    const top = groupApps(rows.filter((r) => r.uid === me)).sort((a, b) => b.cpu - a.cpu || b.mem - a.mem);
    const heavy = [...top].sort((a, b) => b.mem - a.mem).slice(0, APPS / 2);
    for (const g of new Set([...top.slice(0, APPS), ...heavy])) {
      if (apps.length >= APPS || (await judge(g.main)).why) continue;
      apps.push({ id: processId(g.main.pid, g.main.start), name: g.name.slice(0, 40), cpu: percent(g.cpu), mem: g.mem, ...(AGENTS.test(g.name) ? { agent: true } : {}) });
    }
    const stuck = [];
    for (const p of rows) {
      const age = (Date.now() - p.start) / 1000;
      // Averaged over its whole life, and still busy now.
      if (p.uid !== me || age < STUCK_AGE || p.spent / age <= STUCK_SHARE || p.cpu < 50 || stuck.length >= 10) continue;
      const { command, why } = await judge(p);
      if (why) continue;
      const script = command.split(/\s+/).slice(1).find((a) => /\.(py|m?js|ts|rb|sh)$/.test(a));
      stuck.push({
        id: processId(p.pid, p.start),
        name: `${nameOf(p)}${script ? ` (${path.basename(script)})` : ''}`.slice(0, 60),
        minutes: Math.round(age / 60),
        cpu: percent((p.spent / age) * 100),
      });
    }
    return { apps, stuck };
  }

  async function read() {
    const [c, m, b, h, l] = await Promise.all([cpu(), memory(), battery(), heat(), lists()]);
    return { name: machineName, platform: 'mac', at: Date.now(), ...h, cpu: c, ...m, ...disk(), ...b, ...l };
  }

  async function find(id) {
    const rows = await listProcesses();
    const p = rows.find((r) => processId(r.pid, r.start) === id);
    if (!p) return null;
    const command = INTERPRETERS.test(path.basename(p.path)) ? await commandOf(p.pid) : '';
    const why = protectedWhy(p, { me, mine: ours(rows, self), command });
    if (why) throw new Failure(403, `That cannot be closed. ${why}`);
    return p;
  }

  return {
    async get() {
      if (cached && Date.now() - cached.at < TTL) return cached;
      return (running ??= read().then((v) => (cached = v)).finally(() => (running = null)));
    },
    async close({ id, force }) {
      if (typeof id !== 'string') throw new Failure(400, 'Which one?');
      const gone = () => new Failure(409, 'It is already closed.');
      const p = await find(id);
      if (!p) throw gone();
      if (force === true && !(Date.now() - (asked.get(id) || 0) < 10 * 60_000)) {
        throw new Failure(409, 'Ask it to close first, then force it.');
      }
      // Looked up a second time, right before the signal: a pid can be handed to someone else.
      const again = await find(id);
      if (!again) throw gone();
      try {
        kill(again.pid, force === true ? 'SIGKILL' : 'SIGTERM');
      } catch (e) {
        if (e.code === 'ESRCH') throw gone();
        throw new Failure(409, 'macOS would not let Crew close it.');
      }
      if (force !== true) asked.set(id, Date.now());
      if (asked.size > 100) asked.delete(asked.keys().next().value);
      let closed = false;
      for (let waited = 0; !closed && waited <= waitMs; waited += 250) {
        await new Promise((r) => setTimeout(r, 250));
        closed = !(await listProcesses()).some((r) => r.pid === again.pid && r.start === again.start);
      }
      cached = null;
      return { ok: true, closed };
    },
  };
}

const text = (v, n) => String(v ?? '').replace(/[\x00-\x1f\x7f]/g, '').slice(0, n);
const number = (v) => (Number.isFinite(v) && v >= 0 ? v : undefined);
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** What a Windows helper says about its PC, checked field by field. */
export function cleanHealth(h) {
  if (!h || typeof h !== 'object') return null;
  const out = {};
  for (const k of ['heat', 'cpu', 'memUsed', 'memTotal', 'swapUsed', 'diskFree', 'diskTotal', 'battery']) {
    if (number(h[k]) !== undefined) out[k] = h[k];
  }
  if (typeof h.thermal === 'string') out.thermal = text(h.thermal, 20);
  if (typeof h.charging === 'boolean') out.charging = h.charging;
  const rows = (list, max, make) => (Array.isArray(list) ? list.slice(0, max) : []).filter((x) => x && ID.test(x.id)).map(make);
  out.apps = rows(h.apps, APPS, (a) => ({ id: a.id, name: text(a.name, 40), cpu: number(a.cpu) ?? 0, mem: number(a.mem) ?? 0, ...(a.agent === true ? { agent: true } : {}) }));
  out.stuck = rows(h.stuck, 10, (s) => ({ id: s.id, name: text(s.name, 60), minutes: number(s.minutes) ?? 0, cpu: number(s.cpu) ?? 0 }));
  return out;
}
