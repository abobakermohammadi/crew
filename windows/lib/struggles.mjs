// What went wrong, counted by fixed kind, place, code and tool. Never chat text, prompts, paths, names,
// mail, tokens or command lines. Only the person's own words and (short, masked) agent notes are free text.
// Kept in the config folder, mode 0600, at most 500 entries, nothing older than 60 days. Never sent by itself.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { maskSecrets } from './projects/scan.mjs';

export const VERSION = '0.1';
export const DAY = 24 * 3600_000;
export const KINDS = ['run', 'room', 'account', 'signin', 'connector', 'tool', 'gateway', 'request', 'agent'];
export const PLACES = ['chat', 'room', 'account', 'signin', 'connector', 'tool', 'gateway', 'request', 'agent'];
export const TOOLS = ['claude', 'codex', 'opencode', 'antigravity', 'orca', 'git'];
export const CODES = [
  'run_failed', 'limit', 'out_of_credits', 'signed_out', 'signin_failed', 'connector_failed',
  'tool_missing', 'gateway_restart', 'server_error', 'repeat_failure',
];
const TOOL_NAMES = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity', orca: 'Orca', git: 'Git' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const AGENT_MAX = 200;
const WORDS_MAX = 500;

const label = (code, kind) => ({
  run_failed: kind === 'room' ? 'room run failed' : 'chat run failed',
  limit: 'usage limit reached',
  out_of_credits: 'out of credits',
  signed_out: 'signed out',
  signin_failed: 'sign-in failed',
  connector_failed: 'connector failed',
  tool_missing: 'tool missing',
  gateway_restart: 'restarted after a crash',
  server_error: 'request failed with a server error',
  repeat_failure: 'same step failed three times',
}[code] || 'went wrong');

/** One line of free text: secrets masked, mail, links and paths hidden, control characters gone. */
export function cleanText(raw, max = WORDS_MAX) {
  return maskSecrets(String(raw ?? ''))
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\bhttps?:\/\/[^\s]+/gi, '[link]')
    .replace(/(^|[\s("'\[=])((?:[A-Za-z]:\\|\/)[^\s,;:'"<>]{2,})/g, '$1[path]')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const dayOf = (at) => new Date(at).toISOString().slice(0, 10);
const dateLabel = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
export function defaultSystem(platform = process.platform, release = os.release()) {
  return platform === 'darwin' ? `macOS ${release}` : platform === 'win32' ? `Windows ${release}` : `${platform} ${release}`;
}

/**
 * dir: config folder. now: clock for tests. system/version: only these fixed strings in the report.
 * Nothing here talks to a network.
 */
export function createStruggles({ dir, file, now = Date.now, system = defaultSystem(), version = VERSION, maxEntries = 500, keepDays = 60 } = {}) {
  const store = file || path.join(dir, 'struggles.json');
  const marker = path.join(path.dirname(store), 'struggles-run.json');
  let data = { entries: [], settledAt: 0 };

  const validTool = (t) => t === undefined || t === null || t === '' || TOOLS.includes(t);
  const allowed = (o) => o && typeof o === 'object'
    && KINDS.includes(o.kind) && PLACES.includes(o.where) && CODES.includes(o.code) && validTool(o.tool);

  function read() {
    try {
      const raw = JSON.parse(fs.readFileSync(store, 'utf8'));
      const entries = Array.isArray(raw?.entries) ? raw.entries.filter((e) => {
        if (e?.kind === 'words' && typeof e.text === 'string' && Number.isFinite(e.at)) return true;
        if (e?.kind === 'agent' && typeof e.text === 'string' && Number.isFinite(e.at)) return true;
        return allowed(e) && typeof e.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.day) && Number.isFinite(e.count) && e.count > 0 && Number.isFinite(e.firstAt);
      }) : [];
      data = {
        entries: entries.map((e) => (e.kind === 'words' || e.kind === 'agent' ? { ...e, text: cleanText(e.text, e.kind === 'agent' ? AGENT_MAX : WORDS_MAX) } : {
          kind: e.kind, where: e.where, code: e.code, ...(e.tool ? { tool: e.tool } : {}), day: e.day, count: Math.floor(e.count), firstAt: e.firstAt, lastAt: Number.isFinite(e.lastAt) ? e.lastAt : e.firstAt,
        })),
        settledAt: Number.isFinite(raw?.settledAt) ? raw.settledAt : 0,
      };
    } catch {
      data = { entries: [], settledAt: 0 };
    }
    prune();
  }

  function prune() {
    const cutoff = dayOf(now() - keepDays * DAY);
    const old = now() - keepDays * DAY;
    data.entries = data.entries.filter((e) => (e.kind === 'words' || e.kind === 'agent' ? e.at >= old : e.day >= cutoff));
    if (data.entries.length > maxEntries) {
      data.entries = data.entries
        .sort((a, b) => (a.firstAt ?? a.at) - (b.firstAt ?? b.at))
        .slice(data.entries.length - maxEntries);
    }
  }

  function save() {
    prune();
    try {
      fs.mkdirSync(path.dirname(store), { recursive: true, mode: 0o700 });
      const out = JSON.stringify(data);
      fs.writeFileSync(`${store}.new`, out, { mode: 0o600 });
      fs.chmodSync(`${store}.new`, 0o600);
      fs.renameSync(`${store}.new`, store);
      fs.chmodSync(store, 0o600);
    } catch {}
  }

  /** Counts an equal one (same day, kind, place, code, tool) once. Unknown fields are dropped. */
  function note(o) {
    if (!allowed(o)) return null;
    const at = now();
    const day = dayOf(at);
    const tool = o.tool || undefined;
    const same = data.entries.find((e) => e.kind === o.kind && e.where === o.where && e.code === o.code && (e.tool || undefined) === tool && e.day === day);
    if (same) {
      same.count += 1;
      same.lastAt = at;
      if (!Number.isFinite(same.firstAt)) same.firstAt = at;
    } else {
      data.entries.push({ kind: o.kind, where: o.where, code: o.code, ...(tool ? { tool } : {}), day, count: 1, firstAt: at, lastAt: at });
    }
    save();
    return true;
  }

  /** The person's own words from the one field. */
  function add({ text } = {}) {
    const words = cleanText(text, WORDS_MAX);
    if (!words) return null;
    const at = now();
    const id = 'w:' + crypto.randomBytes(6).toString('hex');
    data.entries.push({ id, kind: 'words', text: words, at });
    save();
    return id;
  }

  /** An agent's one short note, marked as said by an agent. */
  function addAgent({ text } = {}) {
    const words = cleanText(text, AGENT_MAX);
    if (!words) return null;
    const at = now();
    const id = 'a:' + crypto.randomBytes(6).toString('hex');
    data.entries.push({ id, kind: 'agent', text: words, at });
    save();
    return id;
  }

  function remove(id) {
    if (typeof id !== 'string' || !id) return false;
    const before = data.entries.length;
    if (id.startsWith('c:')) {
      const [, kind, where, code, tool = ''] = id.split(':');
      data.entries = data.entries.filter((e) => !(!e.id && e.kind === kind && e.where === where && e.code === code && (e.tool || '') === tool));
    } else {
      data.entries = data.entries.filter((e) => e.id !== id);
    }
    if (data.entries.length !== before) { save(); return true; }
    return false;
  }

  function clear() {
    data.entries = [];
    save();
  }

  /** After the person sent: the list is done. Server never sends anything itself. */
  function sent() {
    data.entries = [];
    data.settledAt = now();
    save();
  }

  /** "Later": keep the entries, stay quiet for 7 days. */
  function later() {
    data.settledAt = now();
    save();
  }

  function counts() {
    const groups = new Map();
    for (const e of data.entries) {
      if (e.id) continue;
      const key = [e.kind, e.where, e.code, e.tool || ''].join('|');
      const g = groups.get(key);
      const span = g
        ? { ...g, count: g.count + e.count, firstAt: Math.min(g.firstAt, e.firstAt), lastAt: Math.max(g.lastAt, e.lastAt) }
        : { kind: e.kind, where: e.where, code: e.code, ...(e.tool ? { tool: e.tool } : {}), count: e.count, firstAt: e.firstAt, lastAt: e.lastAt };
      groups.set(key, span);
    }
    return [...groups.values()];
  }

  function header() {
    const ats = data.entries.map((e) => e.at ?? e.firstAt).filter(Number.isFinite);
    const days = data.entries.map((e) => e.day ?? dayOf(e.at)).filter(Boolean).sort();
    const dates = days.length ? (days[0] === days.at(-1) ? dateLabel(days[0]) : `${dateLabel(days[0])} to ${dateLabel(days.at(-1))}`) : dateLabel(dayOf(now()));
    return `Crew ${version}\n${system}\n${dates}`;
  }

  function reportedLines() {
    const counted = counts()
      .map((g) => {
        const key = ['c', g.kind, g.where, g.code, g.tool || ''].join(':');
        const who = g.tool ? `${TOOL_NAMES[g.tool]}: ` : '';
        const custom = g.code === 'repeat_failure' || g.code === 'gateway_restart' || g.code === 'server_error' || g.code === 'tool_missing' || g.code === 'signin_failed' || g.code === 'connector_failed';
        const text = custom && !g.tool ? `${g.count}x ${label(g.code, g.kind)}` : `${g.count}x ${who}${label(g.code, g.kind)}`;
        return { id: key, text, firstAt: g.firstAt, sort: 0, n: g.count };
      });
    const words = data.entries.filter((e) => e.kind === 'words').map((e) => ({ id: e.id, text: e.text, firstAt: e.at, sort: 1, n: 1 }));
    const agents = data.entries.filter((e) => e.kind === 'agent').map((e) => ({ id: e.id, text: `said by an agent: ${e.text}`, firstAt: e.at, sort: 2, n: 1 }));
    return [...counted.sort((a, b) => b.n - a.n || a.text.localeCompare(b.text) || a.firstAt - b.firstAt), ...words.sort((a, b) => a.firstAt - b.firstAt), ...agents.sort((a, b) => a.firstAt - b.firstAt)]
      .map(({ id, text }) => ({ id, text }));
  }

  function report() {
    const head = header();
    const lines = reportedLines();
    return { header: head, lines, text: [head, ...lines.map((l) => l.text)].join('\n') };
  }

  function count() {
    return data.entries.reduce((n, e) => n + (e.id ? 1 : e.count), 0);
  }

  function weekly() {
    const since = now() - 7 * DAY;
    const recent = data.entries.filter((e) => (e.at ?? e.lastAt ?? e.firstAt) >= since);
    const n = recent.reduce((sum, e) => sum + (e.id ? 1 : Math.max(1, e.count)), 0);
    const show = n > 0 && now() >= (data.settledAt || 0) + 7 * DAY;
    return { count: n, show, text: n === 1 ? '1 thing went wrong this week. Send them?' : `${n} things went wrong this week. Send them?` };
  }

  function view() {
    const { header: head, lines, text } = report();
    return { count: count(), header: head, text, lines, weekly: weekly(), version, system };
  }

  function gatewayStart() {
    let crashed = false;
    try { crashed = fs.existsSync(marker); } catch {}
    if (crashed) note({ kind: 'gateway', where: 'gateway', code: 'gateway_restart' });
    try {
      fs.mkdirSync(path.dirname(marker), { recursive: true, mode: 0o700 });
      fs.writeFileSync(marker, JSON.stringify({ pid: process.pid, at: now() }), { mode: 0o600 });
      fs.chmodSync(marker, 0o600);
    } catch {}
    return crashed;
  }
  function gatewayClose() {
    try { fs.unlinkSync(marker); } catch {}
  }

  read();
  return { note, add, addAgent, remove, clear, sent, later, report, weekly, view, count, gatewayStart, gatewayClose, _data: () => data };
}

// The gateway attaches its one store; hooks elsewhere are quiet when it is not there (tests, standalone).
let current = null;
export function attach(struggles) { current = struggles; return struggles; }
export function note(o) { return current?.note(o) ?? null; }
export function currentStruggles() { return current; }
