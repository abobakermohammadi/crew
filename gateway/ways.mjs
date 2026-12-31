// Carrying a chat on somewhere else, with only what each tool's own --help (and its app's links) offer,
// and the owner's own names and archive marks. Nothing here starts, changes or touches a chat.
import fs from 'node:fs';
import path from 'node:path';
import { defaultResolver } from './projects/cli.mjs';
import { Failure } from './errors.mjs';
import { oneLine } from './text.mjs';
import { folderOf } from './work.mjs';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{5,127}$/;
const KEEP = 2000;
const HOME_VAR = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' };

/** Where a command line tool is, or undefined. */
export function finder({ home, env, bins }) {
  // On a PC only a real .exe can be started by its path alone.
  if (process.platform === 'win32' && !bins) {
    const found = defaultResolver({ env, home });
    return (name) => {
      const cli = found(name);
      return cli && !cli.pre.length ? cli.cmd : undefined;
    };
  }
  const folders = bins ?? [...String(env.PATH || '').split(path.delimiter), path.join(home, '.local', 'bin'), path.join(home, '.local', 'nodejs', 'node', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  return (name) => folders.filter(path.isAbsolute).map((d) => path.join(d, name)).find((f) => {
    try {
      fs.accessSync(f, fs.constants.X_OK);
      return fs.statSync(f).isFile();
    } catch {
      return false;
    }
  });
}

/** A chat on one of Crew's own accounts needs that account's folder to be found again. */
export function accountEnv(dir, tool, file) {
  const root = path.join(dir, 'logins') + path.sep;
  if (!HOME_VAR[tool] || !file?.startsWith(root)) return null;
  const folder = file.slice(root.length).split(path.sep)[0];
  return /^(codex|claude)-a-[a-f0-9]{16}(-[a-f0-9]{8})?$/.test(folder) ? { [HOME_VAR[tool]]: root + folder } : null;
}

function toolOf(info) {
  if (!info.local) return null;
  if (info.source === 'opencode') return 'opencode';
  if (info.source !== 'deck') return null; // Orca's ids and workers are not sessions a CLI can resume
  return { 'Claude Code': 'claude', Codex: 'codex', 'Codex bot': 'codex', Antigravity: 'agy' }[info.tool] || null;
}

export function createWays({ home, dir, env, apps = '/Applications', bins }) {
  const which = finder({ home, env, bins });
  const app = (...names) => names.some((n) => fs.existsSync(path.join(apps, `${n}.app`)));

  function ways(info, agent) {
    const out = { terminal: null, app: null, cloud: null, remote: null, running: ['working', 'waiting'].includes(agent?.state) || !!agent?.openOnMac || agent?.claudeApp === 'on' || !!info.orcaId };
    const tool = toolOf(info);
    const id = info.sessionId;
    if (!tool || typeof id !== 'string' || !(tool === 'opencode' ? SESSION : UUID).test(id)) return out;
    // Antigravity's own editor keeps other chats, which `agy` cannot open.
    if (tool === 'agy' && !fs.existsSync(path.join(home, '.gemini', 'antigravity-cli', 'conversations', `${id}.db`))) return out;
    const cwd = folderOf(info);
    if (!cwd || !path.isAbsolute(cwd) || !fs.existsSync(cwd)) return out;
    const command = which(tool);
    const account = accountEnv(dir, tool, info.file);
    const run = (...args) => (command ? { command, args, cwd, ...(account ? { env: account } : {}) } : null);
    if (tool === 'claude') {
      out.terminal = run('--resume', id);
      out.remote = run('--resume', id, '--remote-control');
      // The desktop apps read the owner's main account only.
      if (!account && app('Claude')) out.app = run('--desktop', '--resume', id);
    } else if (tool === 'codex') {
      out.terminal = run('resume', id);
      if (!account && app('ChatGPT', 'Codex')) out.app = { url: `codex://threads/${id}` };
    } else if (tool === 'opencode') {
      out.terminal = run('--session', id);
    } else {
      out.terminal = run('--conversation', id);
      out.remote = run('--conversation', id, '--remote-control');
    }
    return out;
  }

  /** Crew's own name and archive mark for a chat. The tool's files are never touched. */
  function mark(agent, { name, archived }) {
    if (name === undefined && archived === undefined) throw new Failure(400, 'Give a name or say archived.');
    if (name !== undefined && name !== null && typeof name !== 'string') throw new Failure(400, 'The name is text.');
    if (archived !== undefined && typeof archived !== 'boolean') throw new Failure(400, 'Archived is true or false.');
    const file = path.join(dir, 'marks.json');
    let all = {};
    try {
      all = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {}
    const now = { ...all[agent] };
    if (name !== undefined) {
      const said = oneLine(name || '').trim().slice(0, 100);
      if (said) now.name = said;
      else delete now.name;
    }
    if (archived !== undefined) {
      if (archived) now.archived = true;
      else delete now.archived;
    }
    delete all[agent];
    if (now.name || now.archived) all[agent] = now;
    for (const key of Object.keys(all).slice(0, -KEEP)) delete all[key];
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(all), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    return { ok: true, name: now.name ?? null, archived: !!now.archived };
  }

  return { ways, mark };
}
