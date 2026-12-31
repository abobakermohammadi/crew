// What is left, asked of each CLI through its own read-only command. No login file or token is read
// here, and nothing can start a paid turn: Codex is asked over `app-server`, Claude Code runs its
// local /usage command (with a model that does not exist, so a version that took it for a prompt
// fails unbilled), and agy has `usage`. Each call is short-lived.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { probes } from './processes.mjs';
import { defaultResolver } from './projects/cli.mjs';

export { probes };

const percent = (n) => Math.round(Math.min(100, Math.max(0, n)) * 10) / 10;
export { NO_CREDITS } from './credits.mjs';
import { NO_CREDITS } from './credits.mjs';
export const nameOf = (minutes) => (minutes === 300 ? '5h' : minutes === 10080 ? 'week' : minutes % 1440 === 0 ? `${minutes / 1440}d` : `${Math.round(minutes / 60)}h`);
export const CLAUDE_WINDOWS = { five_hour: '5h', seven_day: 'week', seven_day_opus: 'week opus', seven_day_sonnet: 'week sonnet' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The `rate_limit_info` of a stream-json rate_limit_event. Utilization there is a fraction. */
export function claudeEvent(info) {
  const out = [];
  const add = (name, fraction, resets) => {
    if (name && typeof fraction === 'number') out.push({ name, used: percent(fraction * 100), ...(resets > 0 ? { resetsAt: resets * 1000 } : {}) });
  };
  for (const [key, w] of Object.entries(info?.unifiedWindows || {})) add(CLAUDE_WINDOWS[key], w?.utilization, Number(w?.resetsAt ?? w?.resets_at));
  const name = CLAUDE_WINDOWS[info?.rateLimitType];
  if (name && !out.some((w) => w.name === name)) add(name, info.status === 'rejected' ? 1 : info.utilization, Number(info.resetsAt));
  return out;
}

// The instant a wall clock in a named zone shows this.
function inZone(y, month, day, hour, minute, zone) {
  const wall = Date.UTC(y, month, day, hour, minute);
  try {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: zone || undefined, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    let at = wall;
    for (let i = 0; i < 2; i++) {
      const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, Number(x.value)]));
      at += wall - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    }
    return at;
  } catch {
    return undefined;
  }
}

// "Dec 30 at 12:10pm (Europe/Istanbul)", "Jan 4, 2027 at 8am (...)".
function resetTime(text, now) {
  const m = /^([A-Z][a-z]{2}) (\d{1,2})(?:, (\d{4}))?(?: at|,) (\d{1,2})(?::(\d\d))?\s?(am|pm)(?: \(([^)]+)\))?/.exec(text);
  const month = m ? MONTHS.indexOf(m[1]) : -1;
  if (month < 0) return undefined;
  const hour = (Number(m[4]) % 12) + (m[6] === 'pm' ? 12 : 0);
  const year = Number(m[3]) || new Date(now).getFullYear();
  const at = inZone(year, month, +m[2], hour, Number(m[5] || 0), m[7]);
  // Without a year it is the next such day.
  return at && !m[3] && at < now - 86_400_000 ? inZone(year + 1, month, +m[2], hour, Number(m[5] || 0), m[7]) : at;
}

export function claudeUsage(text, now = Date.now()) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const m = /^Current (session|week)(?: \(([^)]*)\))?: (\d+(?:\.\d+)?)% used(?:.*?· resets (.+))?/.exec(line.trim());
    if (!m) continue;
    const name = m[1] === 'session' ? '5h' : !m[2] || m[2] === 'all models' ? 'week' : `week ${m[2].toLowerCase().replace(/ only$/, '').slice(0, 20)}`;
    const resetsAt = m[4] ? resetTime(m[4], now) : undefined;
    out.push({ name, used: percent(Number(m[3])), ...(resetsAt ? { resetsAt } : {}) });
  }
  return out;
}

function codexWindows(result) {
  const snapshot = result?.rateLimitsByLimitId?.codex || result?.rateLimits;
  if (!snapshot) return null;
  const windows = [snapshot.primary, snapshot.secondary].filter((w) => typeof w?.usedPercent === 'number')
    .map((w) => ({ name: nameOf(Number(w.windowDurationMins) || 0), used: percent(w.usedPercent), ...(w.resetsAt ? { resetsAt: w.resetsAt * 1000 } : {}) }));
  const refused = snapshot.rateLimitReachedType;
  const outOfCredits = !!refused && /credit/i.test(refused);
  return { windows, refused: refused ? (outOfCredits ? 'Out of credits.' : 'The limit is used up.') : null, ...(outOfCredits ? { outOfCredits: true } : {}) };
}

function agyWindows(out) {
  const error = String(out?.error?.message || out?.error || out?.command?.error || '');
  if (NO_CREDITS.test(error)) return { windows: [], refused: 'Out of credits.', outOfCredits: true };
  const windows = [];
  for (const group of out?.command?.data?.groups || []) {
    const other = /gemini/i.test(group.name) ? '' : ' other';
    for (const b of group.buckets || []) {
      if (typeof b.remaining_fraction !== 'number') continue;
      const resetsAt = Date.parse(b.reset_time);
      windows.push({ name: `${b.window === 'weekly' ? 'week' : String(b.window).slice(0, 8)}${other}`, used: percent((1 - b.remaining_fraction) * 100), ...(resetsAt ? { resetsAt } : {}) });
    }
  }
  return windows.length ? { windows: windows.sort((a, b) => a.name.localeCompare(b.name)), refused: null } : null;
}

/** {claude, codex, antigravity}, each {every, read() -> {windows, refused} | null}. */
export function createMeters({ env, home, dir, resolveCli = defaultResolver({ env, home }), now = Date.now }) {
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => k !== 'CLAUDECODE' && !k.startsWith('CLAUDE_CODE_')));

  // Runs a command until `done` has what it wants from the output, it exits, or time is up.
  function run(name, args, { timeout, input, done }) {
    const cli = resolveCli(name);
    if (!cli) return Promise.resolve(null);
    return new Promise((resolve) => {
      let child;
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        child = spawn(cli.cmd, [...cli.pre, ...args], { cwd: dir, env: clean, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'ignore'], shell: false, windowsHide: true });
      } catch {
        return resolve(null);
      }
      if (child.pid) probes.add(child.pid);
      let text = '';
      let answer = null;
      const finish = () => {
        child.stdin?.end();
        child.kill();
      };
      const timer = setTimeout(finish, timeout);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        if (text.length > 1_000_000) return finish();
        text += d;
        if (!done) return;
        answer ??= done(text, child);
        if (answer !== null) finish();
      });
      child.once('error', () => {});
      child.stdin?.on('error', () => {});
      child.once('close', () => {
        clearTimeout(timer);
        probes.delete(child.pid);
        resolve(done ? answer : text);
      });
      if (input) child.stdin.write(input);
    });
  }

  const json = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };
  const line = (m) => `${JSON.stringify(m)}\n`;

  async function codex() {
    let seen = 0;
    const result = await run('codex', ['app-server'], {
      timeout: 20_000,
      input: line({ id: 1, method: 'initialize', params: { clientInfo: { name: 'crew', title: 'Crew', version: '1.0.0' } } }),
      done: (text, child) => {
        const lines = text.split('\n').slice(0, -1);
        for (const m of lines.slice(seen).map(json)) {
          if (m?.id === 1) child.stdin.write(line({ method: 'initialized' }) + line({ id: 2, method: 'account/rateLimits/read' }));
          if (m?.id === 2) return m.result || false;
        }
        seen = lines.length;
        return null;
      },
    });
    return result ? codexWindows(result) : null;
  }

  let claudeTakesIt = true;
  async function claude() {
    if (!claudeTakesIt) return null;
    const out = json(await run('claude', ['-p', '/usage', '--output-format', 'json', '--model', 'crew-no-such-model', '--no-session-persistence',
      '--strict-mcp-config', '--settings', '{"disableAllHooks":true}', '--tools', '', '--max-budget-usd', '0.01'], { timeout: 45_000 }) || '');
    if (!out) return null;
    if (out.is_error && NO_CREDITS.test(String(out.result || ''))) return { windows: [], refused: 'Out of credits.', outOfCredits: true };
    if (out.local_command !== 'usage' || out.num_turns !== 0) {
      claudeTakesIt = false;
      return null;
    }
    const windows = claudeUsage(out.result, now());
    return windows.length ? { windows, refused: null } : null;
  }

  async function antigravity() {
    return agyWindows(json(await run('agy', ['usage', '--output-format', 'json'], { timeout: 40_000 }) || ''));
  }

  // Claude and agy each take a few seconds and 200 MB, so they are asked half as often.
  return {
    codex: { every: 5 * 60_000, read: codex },
    claude: { every: 10 * 60_000, read: claude },
    antigravity: { every: 10 * 60_000, read: antigravity },
  };
}
