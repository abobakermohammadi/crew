// The slash commands a chat or a new chat can use, from what each tool itself reports and the files it reads
// them from. Listing asks no model. Sending "/name" is an ordinary message; nothing here changes a permission.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { finder } from './ways.mjs';

const KEPT = 10 * 60_000;
const PROBE = 60_000;
const NAME = /^[A-Za-z0-9][\w:-]{0,80}$/;
// Never offered: they belong to the tool's own window, or would start over or change who is signed in.
const NOT_HERE = new Set(['clear', 'reset', 'new', 'exit', 'quit', 'login', 'logout', 'permissions', 'config', 'settings', 'resume', 'vim', 'terminal-setup', 'bypass', 'yolo']);
const CLAUDE = {
  compact: ['Shorten the chat so far and go on with a summary', '[what to keep]'],
  context: ['Show what fills the context'],
  goal: ['Keep working until the goal is met', '<what must be true>'],
  init: ['Write a CLAUDE.md for this project'],
  review: ['Review a pull request or the changes', '[pr]'],
  'security-review': ['Look for security problems in the changes'],
};
const NEAREST = 'For work that loops until it is done, use a room.';

/** name, description and argument hint from a command or skill file's front matter (else its first line). */
function about(file) {
  let text = '';
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const buf = Buffer.alloc(4096);
    text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, 4096, 0));
    fs.closeSync(fd);
  } catch {
    return null;
  }
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
  const field = (k) => new RegExp(`^${k}:\\s*["']?(.+?)["']?\\s*$`, 'm').exec(head)?.[1];
  const line = text.replace(/^---\n[\s\S]*?\n---/, '').split('\n').find((l) => l.trim() && !l.startsWith('#'));
  return { about: (field('description') || line || '').trim().slice(0, 120), hint: field('argument-hint')?.slice(0, 60) };
}

/** <folder>/**.md as commands ("a/b.md" -> "a:b"), or <folder>/<name>/SKILL.md as skills. */
function read(folder, source, skills = false, prefix = '', depth = 0, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {}
  for (const e of entries.slice(0, 300)) {
    const full = path.join(folder, e.name);
    if (skills) {
      const info = e.isDirectory() || e.isSymbolicLink() ? about(path.join(full, 'SKILL.md')) : null;
      if (info) out.push({ name: e.name, ...info, source: 'skill' });
    } else if (e.isDirectory() && depth < 2) read(full, source, false, `${prefix}${e.name}:`, depth + 1, out);
    else if (e.isFile() && e.name.endsWith('.md')) out.push({ name: `${prefix}${e.name.slice(0, -3)}`, ...about(full), source });
  }
  return out;
}

export function createCommands({ home, env, bins, command, probeMs = PROBE, now = Date.now }) {
  const which = finder({ home, env, bins });
  const probes = new Map(); // folder and account -> {at, names}

  /** The names Claude Code reports when it starts in that folder. null: it could not be asked. */
  function probe(cwd, account) {
    const key = `${cwd}\n${account?.CLAUDE_CONFIG_DIR || ''}`;
    const old = probes.get(key);
    if (old && now() - old.at < KEPT) return old.names;
    const cli = command ?? which('claude');
    if (!cli || env.CREW_METERS === 'off' && !command) return Promise.resolve(null);
    const names = new Promise((resolve) => {
      const child = spawn(cli, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'],
        { cwd, env: { ...env, ...account }, stdio: ['pipe', 'pipe', 'ignore'] });
      let buf = '';
      const done = (value) => {
        clearTimeout(timer);
        child.kill();
        resolve(value);
        if (!value) probes.delete(key);
      };
      const timer = setTimeout(() => done(null), probeMs);
      child.on('error', () => done(null));
      child.on('close', () => done(null));
      child.stdin.on('error', () => {});
      child.stdout.setEncoding('utf8').on('data', (d) => {
        buf += d;
        for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
          let j;
          try {
            j = JSON.parse(buf.slice(0, i));
          } catch {
            continue;
          }
          if (j.subtype === 'init' && Array.isArray(j.slash_commands)) {
            const skip = new Set(j.terminal_slash_commands || []);
            return done(j.slash_commands.filter((n) => typeof n === 'string' && !skip.has(n)));
          }
        }
      });
      // A local command: the tool answers it itself, and only the start is needed.
      child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: '/context' } })}\n`);
    });
    probes.set(key, { at: now(), names });
    return names;
  }

  async function list({ harness, cwd, account }) {
    const folder = cwd && fs.existsSync(cwd) ? cwd : home;
    const project = folder === home ? null : folder;
    let found = [];
    let note;
    if (harness === 'claude') {
      const base = account?.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
      found = [
        ...read(path.join(base, 'commands'), 'user'), ...read(path.join(base, 'skills'), 'user', true),
        ...(project ? [...read(path.join(project, '.claude', 'commands'), 'project'), ...read(path.join(project, '.claude', 'skills'), 'project', true)] : []),
      ];
      const known = new Map(found.map((c) => [c.name, c]));
      const names = await probe(folder, account);
      if (names) {
        found = names.map((n) => known.get(n) ?? (CLAUDE[n] ? { name: n, about: CLAUDE[n][0], hint: CLAUDE[n][1], source: 'built in' } : { name: n, about: '', source: n.includes(':') ? 'plugin' : 'built in' }));
        if (!names.includes('goal')) note = `This version has no /goal. ${NEAREST}`;
      } else {
        found.push(...Object.entries(CLAUDE).map(([name, [text, hint]]) => ({ name, about: text, hint, source: 'built in' })));
      }
    } else if (harness === 'opencode') {
      const places = [path.join(home, '.config', 'opencode'), ...(project ? [path.join(project, '.opencode')] : [])];
      found = places.flatMap((p, i) => ['command', 'commands'].flatMap((d) => read(path.join(p, d), i ? 'project' : 'user')));
      found.push({ name: 'init', about: 'Write an AGENTS.md for this project', source: 'built in' }, { name: 'review', about: 'Review the changes', source: 'built in' });
      note = `OpenCode has no /goal or /compact for a message from outside. ${NEAREST}`;
    } else if (harness === 'codex') {
      note = `Codex runs its commands only in its own window. ${NEAREST}`;
    }
    const seen = new Set();
    const commands = found.filter((c) => NAME.test(c.name) && !NOT_HERE.has(c.name) && !seen.has(c.name) && seen.add(c.name))
      .map(({ name, about: text = '', hint, source }) => ({ name, about: text, ...(hint ? { hint } : {}), source }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { commands: commands.slice(0, 500), ...(note ? { note } : {}) };
  }

  return { list };
}
