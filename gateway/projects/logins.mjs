// Crew's own Codex and Claude accounts. Each is a private folder used as CODEX_HOME / CLAUDE_CONFIG_DIR, and
// signing in is the tool's own command: it opens the browser. Crew never opens a login file or the keychain.
// One folder per account follows Orca (MIT, stablyai/orca); see THIRD_PARTY.md.
// The owner's own ~/.codex and ~/.claude are only ever read. Accounts share no live state.
import { execFile, spawn } from 'node:child_process';
import { note } from '../struggles.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from '../errors.mjs';
import { createMeters, NO_CREDITS } from '../meters.mjs';
import { masked } from './accounts.mjs';
import { childEnv, defaultResolver, exec, endTree, windowsRunning } from './cli.mjs';
import { copySkills, skillsNote } from './skills.mjs';
import { discover, linkedId, orcaHome, orcaRoot } from './linked.mjs';
import { createAdopt } from './adopt.mjs';

export const STOP_AT = 95;
export const COLORS = ['orange', 'blue', 'green', 'purple', 'pink', 'gray'];
const WAIT = 10 * 60_000;
const NAMES = { codex: 'Codex', claude: 'Claude' };
const HOME_VAR = { codex: 'CODEX_HOME', claude: 'CLAUDE_CONFIG_DIR' };
const LOGIN = { codex: ['login'], claude: ['auth', 'login'] };
const LOGOUT = { codex: ['logout'], claude: ['auth', 'logout'] };
// A key or token in the environment would win over the account in the folder.
const OVERRIDES = ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN'];
// Copied from the owner's own folder, from real files only (skills: see skills.mjs). Everything else stays
// behind: history, plugins, hooks, environment, sign-in settings and MCP servers.
const COPIES = { codex: ['AGENTS.md', 'config.toml'], claude: ['CLAUDE.md', 'settings.json', 'keybindings.json'] };
const CODEX_KEYS = /^(model|model_reasoning_effort|model_reasoning_summary|model_verbosity|personality|hide_agent_reasoning|show_raw_agent_reasoning|file_opener)[ \t]*=[ \t]*("[^"\\\r\n]*"|true|false|\d+)[ \t]*$/;
const CLAUDE_KEYS = ['model', 'effortLevel', 'outputStyle', 'language', 'includeCoAuthoredBy', 'alwaysThinkingEnabled'];
const ONLY = {
  // Top level only: a table may hold servers, hooks and keys.
  'config.toml': (text) => `${text.split(/^[ \t]*\[/m)[0].split('\n').filter((l) => CODEX_KEYS.test(l)).join('\n')}\n`,
  'settings.json': (text) => {
    const had = JSON.parse(text);
    return JSON.stringify(Object.fromEntries(CLAUDE_KEYS.filter((k) => ['string', 'boolean'].includes(typeof had[k])).map((k) => [k, had[k]])), null, 2);
  },
};
const HISTORY = { codex: ['sessions', 'archived_sessions'], claude: ['projects'] };
// Goes along too when the same person signs in again; the old folder keeps all of it either way.
const ALSO = { codex: ['history.jsonl', 'session_index.jsonl'], claude: ['history.jsonl', 'file-history', 'todos', 'plans', 'tasks'] };
const SESSION = /^[A-Za-z0-9_-]{8,80}$/;

const NAMES_FRESH = 5 * 60_000;
const CREDIT_RETRY_MS = 60 * 60_000; // re-check out-of-credits after 1 hour or explicit refresh

export const isOwnId = (id) => typeof id === 'string' && /^a-[a-f0-9]{16}$/.test(id);

const at = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
const realDir = (p) => !!at(p)?.isDirectory();
const realFile = (p) => !!at(p)?.isFile();

// Written beside and renamed over, so a link in the way is replaced and never written through.
function writePrivate(file, data) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}

function share(from, to, tool) {
  // Nothing in an account folder may lead out of it at the top level (an older Crew linked histories).
  for (const e of fs.readdirSync(to, { withFileTypes: true })) if (e.isSymbolicLink()) fs.unlinkSync(path.join(to, e.name));
  try {
    copySkills(path.dirname(from), from, to);
  } catch {} // the account works without them
  // Once per folder: an earlier Crew copied settings and hooks whole.
  if (!at(path.join(to, '.crew-shared-2'))) {
    for (const name of ['config.toml', 'settings.json', 'hooks.json']) fs.rmSync(path.join(to, name), { force: true });
    writePrivate(path.join(to, '.crew-shared-2'), '');
  }
  if (!realDir(from)) return;
  for (const name of COPIES[tool]) {
    const source = path.join(from, name);
    if (!realFile(source) || at(path.join(to, name))?.mtimeMs >= fs.statSync(source).mtimeMs) continue;
    try {
      const text = fs.readFileSync(source, 'utf8');
      writePrivate(path.join(to, name), ONLY[name] ? ONLY[name](text) : text);
    } catch {}
  }
}

/** The file of one conversation inside a tool folder, as a path relative to it. Links are never followed. */
function conversation(base, tool, session) {
  if (!SESSION.test(session) || !realDir(base)) return null;
  const hit = (name) => (tool === 'claude' ? name === `${session}.jsonl` : name.endsWith(`${session}.jsonl`));
  const walk = (rel, depth) => {
    if (!realDir(path.join(base, rel))) return null;
    for (const e of fs.readdirSync(path.join(base, rel), { withFileTypes: true })) {
      const next = path.join(rel, e.name);
      const found = e.isDirectory() && depth < 3 && e.name !== 'subagents' ? walk(next, depth + 1) : e.isFile() && hit(e.name) ? next : null;
      if (found) return found;
    }
    return null;
  };
  for (const top of HISTORY[tool]) {
    const found = walk(top, 0);
    if (found) return found;
  }
  return null;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

/** Is any process running with this account's folder? Only yes or no leaves this function. Unsure counts as yes. */
export const folderInUse = (dir) => (process.platform === 'win32'
  // A PC does not show another program's environment, so any running tool counts.
  ? windowsRunning(['codex.exe', 'claude.exe'])
  : new Promise((resolve) => {
  execFile('ps', ['eww', '-axo', 'command='], { maxBuffer: 32 << 20 }, (error, out) =>
    resolve(!!error || [HOME_VAR.codex, HOME_VAR.claude].some((v) => String(out).includes(`${v}=${dir}`))));
  }));

export function createLogins({ env = process.env, home, dir, resolveCli = defaultResolver({ env, home }), now = Date.now, timeoutMs = WAIT, inUse = folderInUse, meters, orcaList, orcaOpen, space, copyTree, step = () => {} } = {}) {
  const root = path.join(dir, 'logins');
  const file = path.join(dir, 'logins.json');
  const pending = new Map(); // id -> {tool, state, url?, code?, why?, stop}
  const readers = new Map(); // id -> its meter
  const asked = new Map(); // id -> when its limits were last asked
  const trouble = new Map(); // id -> the trouble already noted
  let asking = Promise.resolve();
  let retired = Promise.resolve(); // old folders being signed out

  // A sign-in keeps the path it was made in (the tool may key its keychain entry on it), so signing in
  // again makes a new folder and the record moves to it.
  const folder = (a) => (a.linked ? a.path : path.join(root, a.dir || `${a.tool}-${a.id}`));
  const ownHome = (tool) => path.join(home, `.${tool}`);
  const envFor = (a) => ({ ...Object.fromEntries(OVERRIDES.map((k) => [k, undefined])), [HOME_VAR[a.tool]]: folder(a) });
  const toolEnv = (a) => ({ ...childEnv(env), ...envFor(a) });

  // Read each time: the gateway and the launch code each hold one of these.
  function load() {
    let had = {};
    try {
      had = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Failure(500, 'The list of accounts could not be read.');
    }
    return { accounts: had.accounts || [], linked: had.linked || {}, sessions: had.sessions || {}, defaults: { codex: 'auto', claude: 'auto', projects: {}, chats: {}, useAll: {}, ...had.defaults } };
  }
  function change(edit) {
    const data = load();
    edit(data);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    writePrivate(file, JSON.stringify(data));
    return data;
  }

  const mine = (p) => {
    const s = at(p);
    return !!s?.isDirectory() && (process.platform === 'win32' || (s.uid === process.getuid() && !(s.mode & 0o077)));
  };
  function privateDir(p) {
    fs.mkdirSync(p, { recursive: true, mode: 0o700 });
    if (!realDir(p)) throw new Failure(409, 'An account folder is a link, so nothing was touched.');
    fs.chmodSync(p, 0o700);
  }
  /** Before anything runs in, signs out of or removes a folder: right name, real, private and ours. */
  function verify(a) {
    // A linked folder is checked again each time and only ever handed to the tool.
    if (a.linked) {
      const ok = a.source === 'mac' ? a.path === ownHome(a.tool) && !!at(a.path)?.isDirectory() : orcaHome(orcaRoot(home), a.orcaId) === a.path;
      if (!ok) throw new Failure(409, 'That account’s folder is not there any more.');
      return;
    }
    const name = path.basename(folder(a));
    const ok = isOwnId(a.id) && !!NAMES[a.tool] && new RegExp(`^${a.tool}-${a.id}(-[a-f0-9]{8})?$`).test(name)
      && (a.dir === undefined || a.dir === name) && realDir(dir) && mine(root) && mine(folder(a));
    if (!ok) throw new Failure(409, 'That account’s folder is not as Crew made it, so nothing was touched.');
  }

  /**
   * One lock per account, across processes. Launches and limit checks share it; signing in and removing
   * take it alone. Returns the release, or null when it is taken. A dead process holds nothing.
   */
  function lock(id, alone = false) {
    if (!isOwnId(id)) throw new Failure(400, 'Which account?');
    privateDir(root);
    privateDir(path.join(root, '.locks'));
    const held = path.join(root, '.locks', id);
    privateDir(held);
    const name = `${alone ? 'alone' : 'shared'}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(path.join(held, name), '', { flag: 'wx', mode: 0o600 });
    const free = () => fs.rmSync(path.join(held, name), { force: true });
    const taken = fs.readdirSync(held).some((other) => {
      if (other === name) return false;
      if (!alive(Number(other.split('-')[1]))) return void fs.rmSync(path.join(held, other), { force: true });
      return alone || other.startsWith('alone');
    });
    if (!taken) return free;
    free();
    return null;
  }
  async function shared(id) {
    for (let i = 0; i < 300; i++) {
      const free = lock(id);
      if (free) return free;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Failure(409, 'That account is being changed. Try again in a moment.');
  }
  /** Accounts signed in elsewhere, with what Crew remembers about each (name, limits, hidden). */
  function linked(data = load()) {
    // One that moved to Crew keeps its id, so Orca's old folder is not listed beside it.
    const moved = new Set(data.accounts.filter((a) => a.adopted).map((a) => a.id));
    return discover(home, { keepMac: moved.size > 0 }).filter((a) => !moved.has(a.id)).map((a) => ({ ...data.linked[a.id], ...a }));
  }
  /** Every account once: the Mac's login first, then Orca's, then Crew's own. */
  function everyone(data = load()) {
    const seen = new Set();
    return [...linked(data), ...data.accounts].filter((a) => {
      const same = a.identity && `${a.tool}:${a.identity}`;
      if (same && seen.has(same)) return false;
      if (same) seen.add(same);
      return true;
    });
  }
  const usable = (data) => everyone(data).filter((a) => !a.hidden);
  const patch = (id, fields) => change((d) => {
    const own = d.accounts.find((a) => a.id === id);
    if (own) Object.assign(own, fields);
    else d.linked[id] = { ...d.linked[id], ...fields };
  });
  const find = (id) => everyone().find((a) => a.id === id);
  const ownOnly = (id) => {
    if (linked().some((a) => a.id === id)) throw new Failure(409, 'Managed by Orca. Change it there.');
  };

  let synced = 0;
  /** Names and addresses: from Orca while it runs, else from the tool itself once; remembered afterwards. */
  async function sync() {
    const found = linked();
    if (!found.length) return;
    const known = load().linked;
    const stale = now() - synced >= NAMES_FRESH;
    if (!stale && found.every((a) => known[a.id]?.identity)) return;
    synced = now();
    const list = await Promise.resolve(orcaList?.()).catch(() => null);
    const learnt = {};
    for (const a of found) {
      const row = a.source === 'mac' ? list?.systemDefault : list?.accounts?.find((x) => x.id === a.orcaId);
      let email = typeof row?.email === 'string' ? row.email : null;
      if (!email && !known[a.id]?.identity && env.CREW_METERS !== 'off') email = (await who(a))?.email ?? null;
      // Only a short form of the address is kept, and a hash to tell the same account twice.
      if (email) learnt[a.id] = { email: masked(email), identity: identityOf({ email }) };
    }
    if (Object.keys(learnt).length) change((d) => Object.entries(learnt).forEach(([id, v]) => (d.linked[id] = { ...d.linked[id], ...v })));
  }
  const must = (id) => {
    const a = find(id);
    if (!a) throw new Failure(404, 'That account is not there any more.');
    return a;
  };

  /** Codex tells who is signed in over app-server; `codex login status` has no address. */
  function codexWho(cli, a) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(cli.cmd, [...cli.pre, 'app-server'], { env: toolEnv(a), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
      } catch {
        return resolve(null);
      }
      let text = '';
      let answer = null;
      let asked_ = false;
      const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
      const timer = setTimeout(() => child.kill(), 20_000);
      child.stdin.on('error', () => {});
      child.stdout.setEncoding('utf8').on('data', (d) => {
        const lines = (text + d).split('\n');
        text = lines.pop().slice(-100_000);
        for (const line of lines) {
          let m;
          try {
            m = JSON.parse(line);
          } catch {
            continue;
          }
          if (m.id === 1 && !asked_) {
            asked_ = true;
            send({ method: 'initialized' });
            send({ id: 2, method: 'account/read', params: { refreshToken: false } });
          }
          if (m.id === 2) {
            if (m.result) answer = { signedIn: !!m.result.account, email: m.result.account?.email };
            child.kill();
          }
        }
      });
      child.once('error', () => {});
      child.once('close', () => (clearTimeout(timer), resolve(answer)));
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'crew', title: 'Crew', version: '1.0.0' } } });
    });
  }

  /** {signedIn, email?} from the tool's own status command, or null when it cannot say. */
  async function who(a) {
    const cli = resolveCli(a.tool);
    if (!cli) return null;
    if (a.tool === 'codex') return codexWho(cli, a);
    const r = await exec(cli, ['auth', 'status', '--json'], { env: toolEnv(a), timeout: 20_000 });
    try {
      const s = JSON.parse(r.stdout);
      return { signedIn: s.loggedIn === true, email: s.email, org: s.orgId };
    } catch {
      return null;
    }
  }

  // ---- signing in ----

  const identityOf = (me) => (me.email ? crypto.createHash('sha256').update(`${me.email.toLowerCase()}|${me.org || ''}`).digest('hex') : null);

  async function add({ tool, device = false, name, color, id }) {
    if (!NAMES[tool]) throw new Failure(400, 'The tool is codex or claude.');
    const cli = resolveCli(tool);
    if (!cli) { note({ kind: 'tool', where: 'tool', code: 'tool_missing', ...(tool === 'claude' || tool === 'codex' ? { tool } : {}) }); throw new Failure(409, `${NAMES[tool]} is not installed here.`); }
    // Codex waits for the browser on a fixed port, so one sign-in per tool at a time.
    if ([...pending.values()].some((p) => p.tool === tool && ['waiting', 'confirm', 'swapping'].includes(p.state))) throw new Failure(409, 'A sign-in is already waiting. Finish or cancel it first.');
    if (id !== undefined) ownOnly(id);
    const old = id === undefined ? null : must(id);
    if (old && old.tool !== tool) throw new Failure(400, 'That account belongs to the other tool.');
    const fresh = old ? { ...old, dir: `${tool}-${old.id}-${crypto.randomBytes(4).toString('hex')}` } : null;
    const a = fresh || { id: `a-${crypto.randomBytes(8).toString('hex')}`, tool, ...label({ name, color }), color: color ?? COLORS[load().accounts.length % COLORS.length] };
    // Held until the sign-in ends: nothing else signs in to or removes this account meanwhile.
    let free = lock(a.id);
    if (!free) throw new Failure(409, 'That account is being changed. Try again in a moment.');
    privateDir(folder(a));
    share(ownHome(tool), folder(a), tool);

    const entry = { tool, state: 'waiting' };
    for (const [key, p] of pending) if (!['waiting', 'confirm', 'swapping'].includes(p.state)) pending.delete(key);
    pending.set(a.id, entry);
    const args = [...LOGIN[tool], ...(device && tool === 'codex' ? ['--device-auth'] : [])];
    // stdin stays open and nothing is ever written to it.
    const child = spawn(cli.cmd, [...cli.pre, ...args], { cwd: folder(a), env: toolEnv(a), detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const kill = () => {
      try {
        process.platform === 'win32' ? void endTree(child) : process.kill(-child.pid, 'SIGTERM');
      } catch {}
    };
    let said = '';
    const read = (d) => {
      // Only the device page and its one-time code are taken: the rest of the output is never kept.
      if (!device || tool !== 'codex' || entry.code) return;
      said = (said + d).replace(/\x1b\[[0-9;]*m/g, '').slice(-4000);
      entry.url ??= /https:\/\/auth\.openai\.com\/[A-Za-z0-9/_-]*device[A-Za-z0-9/_-]*/.exec(said)?.[0];
      entry.code = /^\s*([A-Z0-9]{4,6}-[A-Z0-9]{4,6})\s*$/m.exec(said)?.[1];
    };
    child.stdout.setEncoding('utf8').on('data', read);
    child.stderr.setEncoding('utf8').on('data', read);
    child.stdin.on('error', () => {});

    const fail = (state, why) => {
      if (!['waiting', 'confirm'].includes(entry.state)) return;
      Object.assign(entry, { state, ...(why ? { why } : {}), url: undefined, code: undefined });
      clearTimeout(timer);
      kill();
      // Only the folder this sign-in made is thrown away; a working one is never touched.
      entry.done.then(async () => {
        await discard(a);
        free();
      }).catch(() => {});
    };
    const timer = setTimeout(() => fail('timed_out', 'Nobody signed in within 10 minutes.'), timeoutMs);
    timer.unref?.();
    entry.done = new Promise((resolve) => {
      child.once('error', () => resolve(1));
      child.once('close', resolve);
    });
    entry.cancel = () => fail('cancelled');

    /**
     * Puts the sign-in that just happened in place. Signing in again never removes a folder: the same
     * person's chats are copied over and checked, then one write moves the account to the new folder.
     * A stop at any earlier moment leaves the account as it was.
     */
    const take = async (fields) => {
      if (!old) {
        entry.state = 'swapping';
        clearTimeout(timer);
        change((d) => d.accounts.push({ ...a, ...fields, createdAt: now() }));
        free();
        return done(fields);
      }
      free();
      const got = lock(a.id, true);
      const before = find(a.id);
      const busy = !got || !before || (await inUse(folder(before)));
      await step('checked');
      // Cancelled or timed out while we looked.
      if (entry.state !== 'waiting') return void got?.();
      if (busy) {
        got?.();
        free = lock(a.id) || (() => {});
        Object.assign(entry, { state: 'confirm', why: 'Something is running on this account. Say yes when it has stopped.' });
        entry.confirm = () => take(fields);
        return;
      }
      // From here it cannot be cancelled.
      entry.state = 'swapping';
      clearTimeout(timer);
      try {
        verify(before);
        verify(a);
        await step('locked');
        const same = !!before.identity && before.identity === fields.identity;
        if (same && !(await bring(before, a))) throw new Error('not everything arrived');
        await step('copied');
        change((d) => {
          const had = d.accounts.find((x) => x.id === a.id);
          Object.assign(had, fields, { dir: a.dir, old: [...(had.old || []), { dir: path.basename(folder(before)), same }] });
        });
        await step('recorded');
        // Only its login goes. The folder and every chat in it stay.
        retired = retired.then(() => signOut(before)).catch(() => {});
        done(fields);
      } catch {
        const switched = find(a.id)?.dir === a.dir;
        if (switched) return done(fields);
        Object.assign(entry, { state: 'failed', why: 'The chats could not all be copied, so nothing was changed. The account is as it was.' });
        await discard(a);
      } finally {
        got();
      }
    };
    const done = (fields) => {
      readers.delete(a.id);
      asked.delete(a.id);
      Object.assign(entry, { state: 'signed_in', ...(fields.email ? { email: fields.email } : {}), why: undefined, url: undefined, code: undefined });
    };

    entry.settled = entry.done.then(async (code) => {
      if (entry.state !== 'waiting') return;
      const me = code === 0 ? await who(a) : null;
      if (entry.state !== 'waiting') return;
      if (!me?.signedIn) { note({ kind: 'signin', where: 'signin', code: 'signin_failed', tool: a.tool }); return fail('failed', 'The sign-in did not finish.'); }
      const fields = { email: me.email ? masked(me.email) : null, identity: identityOf(me), signedOut: false };
      if (old && (!fields.identity || (old.identity && old.identity !== fields.identity))) {
        Object.assign(entry, { state: 'confirm', why: `That is another account (${fields.email || 'no address'}). Use it here? Chats made so far stay on your Mac but are not shown under it.`, url: undefined, code: undefined });
        entry.confirm = () => take(fields);
        return;
      }
      await take(fields);
    });
    return a.id;
  }

  /**
   * Copies every chat (and what goes with it) from one account folder into another, never over a file
   * that is there. True only when every chat is there, byte for byte.
   */
  async function bring(from, to) {
    let whole = true;
    const walk = async (rel, chat) => {
      const source = path.join(folder(from), rel);
      const s = at(source);
      if (!s) return;
      if (s.isDirectory()) {
        for (const name of fs.readdirSync(source)) await walk(path.join(rel, name), chat);
        return;
      }
      if (!s.isFile()) return void (whole &&= !chat);
      const target = path.join(folder(to), rel);
      let parent = folder(to);
      for (const part of path.dirname(rel).split(path.sep).filter((p) => p !== '.')) privateDir(parent = path.join(parent, part));
      if (!at(target)) {
        // Whole or not at all: written beside, then given its name only if that is still free.
        const tmp = `${target}.${process.pid}.tmp`;
        fs.rmSync(tmp, { force: true });
        fs.copyFileSync(source, tmp, fs.constants.COPYFILE_EXCL);
        try {
          fs.linkSync(tmp, target);
        } finally {
          fs.rmSync(tmp, { force: true });
        }
        await step('copy');
      }
      if (chat) whole &&= realFile(target) && fs.readFileSync(source).equals(fs.readFileSync(target));
    };
    for (const top of HISTORY[from.tool]) await walk(top, true);
    for (const top of ALSO[from.tool]) await walk(top, false);
    return whole;
  }

  async function signOut(a) {
    verify(a);
    const cli = resolveCli(a.tool);
    if (cli) await exec(cli, LOGOUT[a.tool], { env: toolEnv(a), timeout: 30_000 });
  }

  /** Throws away the folder of a sign-in that was never put in place. */
  async function discard(a) {
    try {
      verify(a);
    } catch {
      return;
    }
    const cli = resolveCli(a.tool);
    if (cli) await exec(cli, LOGOUT[a.tool], { env: toolEnv(a), timeout: 30_000 });
    // rm takes a link away and never follows it.
    fs.rmSync(folder(a), { recursive: true, force: true });
  }

  async function confirm(id) {
    const p = pending.get(id);
    if (p?.state !== 'confirm') throw new Failure(409, 'Nothing is waiting for a yes.');
    p.state = 'waiting'; // taken once
    await p.confirm();
  }

  async function remove(id, yes) {
    ownOnly(id);
    const a = must(id);
    if (yes !== true) throw new Failure(409, 'Confirm that this account should be removed.');
    await asking; // its own limit check may be running
    const busy = new Failure(409, 'Something is running on this account. Stop it first.');
    const free = lock(id, true);
    if (!free) throw busy;
    try {
      verify(a);
      // Folders this same person signed in to before hold copies of these chats: they go with it.
      const earlier = (a.old || []).filter((o) => o.same).map((o) => ({ ...a, dir: o.dir })).filter((x) => at(folder(x)));
      for (const x of [a, ...earlier]) {
        verify(x);
        if (await inUse(folder(x))) throw busy;
      }
      const cli = resolveCli(a.tool);
      if (!cli) { note({ kind: 'tool', where: 'tool', code: 'tool_missing', tool: a.tool }); throw new Failure(409, `${NAMES[a.tool]} is not installed here.`); }
      const out = await exec(cli, LOGOUT[a.tool], { env: toolEnv(a), timeout: 30_000 });
      if (!out.ok) throw new Failure(502, `${NAMES[a.tool]} could not sign out. Nothing was removed.`);
      for (const x of [...earlier, a]) {
        verify(x);
        fs.rmSync(folder(x), { recursive: true, force: true });
      }
      // What was fixed to it stays fixed: it stops with a message until the owner chooses.
      change((d) => (d.accounts = d.accounts.filter((x) => x.id !== id)));
      readers.delete(id);
    } finally {
      free();
    }
  }

  function label({ name, color }) {
    if (name !== undefined && (typeof name !== 'string' || name.length > 40 || /[\x00-\x1f\x7f@]/.test(name))) throw new Failure(400, 'A name is at most 40 characters, without an e-mail address.');
    if (color !== undefined && !COLORS.includes(color)) throw new Failure(400, 'That is not one of the colours.');
    return { ...(name === undefined ? {} : { name: name.trim() }), ...(color === undefined ? {} : { color }) };
  }

  function rename(id, fields) {
    must(id);
    patch(id, label(fields));
  }

  /**
   * `auto` or one account, for a tool everywhere, or for one project or chat. null takes it away again.
   * `useAll` (project or chat): its conversation may be copied to whichever account has room.
   */
  function setDefault({ tool, account, project, chat, useAll }) {
    if (!NAMES[tool]) throw new Failure(400, 'The tool is codex or claude.');
    for (const key of [project, chat]) if (key !== undefined && !/^[A-Za-z0-9_.:-]{1,128}$/.test(key)) throw new Failure(400, 'Which one?');
    if (useAll !== undefined) {
      if (typeof useAll !== 'boolean' || (project ?? chat) === undefined) throw new Failure(400, 'Which project or chat?');
      change((d) => (d.defaults.useAll[chat !== undefined ? `chat:${chat}` : `project:${project}`] = useAll));
      if (account === undefined) return;
    }
    if (account !== 'auto' && account !== null && must(account).tool !== tool) throw new Failure(400, 'That account belongs to the other tool.');
    change((d) => {
      const map = chat !== undefined ? d.defaults.chats : project !== undefined ? d.defaults.projects : null;
      if (!map) return void (d.defaults[tool] = account ?? 'auto');
      const key = `${tool}:${chat ?? project}`;
      if (account === null) delete map[key];
      else map[key] = account;
    });
  }

  // ---- limits ----

  const windowsOf = (a) => (a.limits?.windows || []).filter((w) => (w.resetsAt ? w.resetsAt > now() : now() - a.limits.asOf < 6 * 3600_000));
  const full = (a) => windowsOf(a).filter((w) => w.used >= STOP_AT);

  function view(a, _, list = []) {
    const windows = windowsOf(a);
    const top = Math.max(-1, ...windows.map((w) => w.used));
    // A full window that resets says when it is back, even when the tool calls it out of credits.
    const outOfCredits = !a.signedOut && !full(a).some((w) => w.resetsAt) && (!!a.outOfCreditsAt || !!a.limits?.outOfCredits);
    const state = a.signedOut ? 'out'
      : outOfCredits ? 'out of credits'
      : a.limits?.refused || top >= STOP_AT ? 'out'
      : top >= 80 ? 'low' : top >= 0 ? 'ok' : 'unknown';
    const resumeAt = outOfCredits ? 0 : Math.max(0, ...full(a).map((w) => w.resetsAt || 0));
    const plain = a.name || a.email || `${NAMES[a.tool]} account`;
    // Two short addresses may look alike; a number keeps them apart.
    const before = list.slice(0, list.indexOf(a)).filter((x) => (x.name || x.email || `${NAMES[x.tool]} account`) === plain && x.tool === a.tool).length;
    return {
      id: a.id, tool: a.tool, label: before ? `${plain} ${before + 1}` : plain, name: a.name || '', ...(a.email ? { email: a.email } : {}),
      color: a.color ?? COLORS[Math.max(0, list.indexOf(a)) % COLORS.length], windows, state, active: false, signedIn: !a.signedOut, own: true,
      ...(a.linked ? { source: a.source } : skillsNote(folder(a))), ...(a.adopted ? { adopted: true } : {}), ...(a.limits ? { asOf: a.limits.asOf } : {}), ...(resumeAt ? { resumeAt } : {}), ...(outOfCredits ? { why: 'Out of credits.' } : {}),
    };
  }

  function markOutOfCredits(id) {
    if (!find(id)) return;
    patch(id, { outOfCreditsAt: now() });
  }

  // One after another, and only when somebody asked for the list.
  function refresh(force = false) {
    if (env.CREW_METERS === 'off') return;
    for (const a of usable()) {
      let reader = readers.get(a.id);
      if (!reader) {
        const probeEnv = { ...env, ...envFor(a) };
        readers.set(a.id, reader = (meters || createMeters)({ env: probeEnv, home, dir: path.join(root, '.probe'), resolveCli })[a.tool]);
      }
      const creditAt = a.outOfCreditsAt || (a.limits?.outOfCredits ? a.limits.asOf : 0);
      const every = creditAt ? Math.max(reader.every, CREDIT_RETRY_MS) : reader.every;
      if (!force && (now() - (asked.get(a.id) ?? -Infinity) < every || (creditAt && now() - creditAt < CREDIT_RETRY_MS))) continue;
      asked.set(a.id, now());
      asking = asking.then(async () => {
        const current = find(a.id);
        const free = current && lock(a.id);
        if (!free) return void asked.delete(a.id);
        try {
          verify(current);
          const r = await reader.read();
          if (r) {
            const outOfCredits = !!(r.outOfCredits || /credit/i.test(r.refused || '') || (NO_CREDITS.test(r.refused || '') && !r.windows?.some((w) => w.resetsAt > now())));
            if (r.refused || outOfCredits) {
              const why = outOfCredits ? 'out_of_credits' : 'limit';
              if (trouble.get(a.id) !== why) note({ kind: 'account', where: 'account', code: why, tool: a.tool });
              trouble.set(a.id, why);
            } else trouble.set(a.id, '');
            const curCreditAt = current.outOfCreditsAt || (current.limits?.outOfCredits ? current.limits.asOf : 0);
            const cleared = !outOfCredits && (!curCreditAt || force || now() - curCreditAt >= CREDIT_RETRY_MS);
            return void patch(a.id, {
              limits: { windows: r.windows, refused: !!r.refused, outOfCredits: outOfCredits || !cleared, asOf: now() },
              outOfCreditsAt: outOfCredits ? now() : cleared ? null : curCreditAt,
              signedOut: false,
            });
          }
          const me = await who(current);
          if (me) {
            if (!me.signedIn && trouble.get(a.id) !== 'signed_out') note({ kind: 'account', where: 'account', code: 'signed_out', tool: a.tool });
            trouble.set(a.id, me.signedIn ? '' : 'signed_out');
            patch(a.id, { signedOut: !me.signedIn });
          }
        } finally {
          free();
        }
      }).catch(() => {});
    }
  }

  // ---- which one ----

  /** The account the owner fixed for this chat, project or tool, or null for `auto`. */
  const fixed = (tool, { project, chat } = {}) => {
    const d = load().defaults;
    const id = d.chats[`${tool}:${chat}`] ?? d.projects[`${tool}:${project}`] ?? d[tool];
    return !id || id === 'auto' ? null : id;
  };

  function outError(tool, list) {
    const reset = Math.min(...list.map((a) => view(a).resumeAt || Infinity));
    const until = Number.isFinite(reset) ? ` until ${new Date(reset).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}` : '';
    return new Failure(409, `${list.length > 1 ? `Every ${NAMES[tool]} account is` : `This ${NAMES[tool]} account is`} at its limit${until}.`, { code: 'account_out' });
  }
  const creditError = (tool, count = 1) => new Failure(409, `${count > 1 ? `Every ${NAMES[tool]} account is` : `This ${NAMES[tool]} account is`} out of credits.`, { code: 'account_out_of_credits' });
  const unavailable = (why) => new Failure(409, `The account chosen for this ${why}. Choose another account.`, { code: 'account_unavailable' });

  function check(id, tool) {
    const a = find(id);
    if (!a) throw unavailable('was removed');
    if (tool && a.tool !== tool) throw new Failure(400, 'That account belongs to the other tool.');
    if (a.signedOut) throw unavailable('is signed out');
    const st = view(a).state;
    if (st === 'out of credits') throw creditError(a.tool);
    if (st === 'out') throw outError(a.tool, [a]);
  }

  /**
   * The account a new chat takes. A fixed one is that one or nothing; `auto` is the one with room that
   * resets soonest. undefined: the owner has none of Crew's own, so the normal login is used.
   */
  function pick(tool, where) {
    const wanted = fixed(tool, where);
    const all = usable().filter((a) => a.tool === tool);
    if (!wanted && !all.length) return undefined;
    refresh();
    if (wanted) return check(wanted, tool), wanted;
    const signedIn = all.filter((a) => !a.signedOut);
    if (!signedIn.length) throw unavailable('has no signed-in account left');
    const soonest = (a) => Math.min(Number.MAX_SAFE_INTEGER, ...windowsOf(a).map((w) => w.resetsAt || Number.MAX_SAFE_INTEGER));
    const free = signedIn.filter((a) => !['out', 'out of credits'].includes(view(a).state)).sort((a, b) => soonest(a) - soonest(b) || windowsOf(b).length - windowsOf(a).length);
    if (!free.length) {
      if (signedIn.every((a) => view(a).state === 'out of credits')) throw creditError(tool, signedIn.length);
      throw outError(tool, signedIn);
    }
    return free[0].id;
  }

  const record = (session, { account, project, pinned }) => change((d) => {
    delete d.sessions[session];
    d.sessions[session] = { account, ...(project ? { project } : {}), ...(pinned ? { pinned: true } : {}) };
    for (const key of Object.keys(d.sessions).slice(0, -500)) delete d.sessions[key];
  });

  /**
   * Every follow-up of a chat asks this. `run` is Crew's own record of having started it. A chat stays on
   * the account it has; it moves only when the owner chose another for it, or allowed all accounts.
   * undefined: it lives on the normal login and nothing was chosen.
   */
  function follow(tool, session, run) {
    const { defaults: d, sessions } = load();
    const had = sessions[session] ?? (run?.login ? { account: run.login, project: run.project, pinned: run.pinned } : located(tool, session));
    const pin = d.chats[`${tool}:${session}`];
    const chosen = pin && pin !== 'auto' ? pin : null;
    if (!had && !chosen && pin !== 'auto') return undefined;
    const useAll = d.useAll[`chat:${session}`] ?? d.useAll[`project:${had?.project}`] ?? false;
    let account = chosen ?? had?.account ?? pick(tool, { chat: session });
    if (!account) return undefined;
    try {
      check(account, tool);
    } catch (e) {
      // A fixed account never gives way by itself.
      if (chosen || (had?.pinned && pin !== 'auto') || !useAll) throw e;
      account = pick(tool, { project: had?.project, chat: session });
    }
    const from = had?.account ?? 'default';
    return { account, session, from, allowed: !!chosen || useAll, project: had?.project, pinned: !!chosen || !!had?.pinned };
  }

  // Nothing was written down: a conversation that only an account folder has (or has newer) belongs to it.
  function located(tool, session) {
    const written = (base) => {
      const rel = conversation(base, tool, session);
      return rel ? fs.statSync(path.join(base, rel)).mtimeMs : 0;
    };
    let best = null;
    let newest = written(ownHome(tool));
    // Linked accounts share one sessions folder, so a file says nothing about them.
    for (const a of load().accounts.filter((x) => x.tool === tool)) {
      const at_ = written(folder(a));
      if (at_ > newest) [best, newest] = [{ account: a.id }, at_];
    }
    return best;
  }

  /** Copies that one conversation into the account that goes on with it. */
  function carry(a, { session, from, allowed }) {
    const other = from && from !== 'default' ? find(from) : null;
    if (a.linked) {
      // Nothing is ever written into another program's folder: the chat must already be in the shared one.
      if (other && !other.linked && conversation(folder(other), a.tool, session) && !conversation(ownHome(a.tool), a.tool, session)) {
        throw new Failure(409, 'This chat cannot move to an account of Orca.', { code: 'account_move' });
      }
      return;
    }
    const to = folder(a);
    // A moved account's earlier chats lie in the Mac's own folder, where Orca shared them. They are its own.
    const earlier = a.adopted && (!from || from === a.id) && !conversation(to, a.tool, session);
    const source = () => {
      if (earlier) return [ownHome(a.tool)];
      if (from === 'default') return [ownHome(a.tool)];
      if (from) return [find(from)].filter(Boolean).flatMap((x) => (verify(x), x.linked ? [folder(x), ownHome(a.tool)] : [folder(x)]));
      if (conversation(to, a.tool, session)) return [];
      return [ownHome(a.tool), ...load().accounts.filter((x) => x.tool === a.tool && x.id !== a.id).map(folder)];
    };
    for (const base of source()) {
      if (base === to) return;
      const rel = conversation(base, a.tool, session);
      if (!rel) continue;
      const target = path.join(to, rel);
      const have = at(target);
      if (have?.isFile() && have.mtimeMs >= fs.statSync(path.join(base, rel)).mtimeMs) return;
      if (!allowed && !earlier) throw new Failure(409, 'This chat belongs to another account. Choose that it may move first.', { code: 'account_move' });
      let step = to;
      for (const part of path.dirname(rel).split(path.sep)) privateDir(step = path.join(step, part));
      writePrivate(target, fs.readFileSync(path.join(base, rel)));
      return;
    }
  }

  const adoption = createAdopt({ dir, root, load, change, linked, lock, verify, privateDir, inUse, orcaOpen, space, copyTree, idle: () => asking });

  const self = {
    adoption,
    has: (id) => isOwnId(id) && !!find(id),
    sync,
    hide(id, on) {
      if (!linked().some((a) => a.id === id)) throw new Failure(409, 'Only an account of Orca or the Mac can be hidden.');
      patch(id, { hidden: on });
    },
    wrap: (orca) => withLogins(self, orca),
    list({ refresh: force = false } = {}) {
      refresh(force);
      return usable().map(view);
    },
    refresh(force = true) {
      refresh(force);
      return self.settled();
    },
    markOutOfCredits,
    pick,
    check,
    fixed,
    follow,
    record,
    add,
    confirm,
    async cancel(id) {
      const p = pending.get(id);
      if (p?.state === 'swapping') throw new Failure(409, 'It is being put in place and can no longer be cancelled.');
      if (!p || !['waiting', 'confirm'].includes(p.state)) throw new Failure(409, 'That sign-in is not waiting.');
      p.cancel();
      await p.done;
    },
    rename,
    setDefault,
    remove,
    /**
     * `start(env)` runs a CLI as this account; several can run at once, nothing global is switched.
     * `chat` {session, from?, allowed} takes that conversation along first.
     */
    async launch(id, start, chat) {
      // A starter that takes no environment would quietly run on the owner's normal login.
      if (!start.length) throw new Failure(500, 'This start cannot be given an account yet.');
      const free = await shared(id);
      try {
        check(id);
        const a = must(id);
        verify(a);
        if (!a.linked) share(ownHome(a.tool), folder(a), a.tool);
        if (chat?.session) carry(a, chat);
        return await start(envFor(a));
      } finally {
        free();
      }
    },
    /** What GET /v1/logins answers. */
    status({ refresh: force = false } = {}) {
      const accounts = self.list({ refresh: force });
      return {
        hidden: everyone().filter((a) => a.hidden).map((a) => ({ id: a.id, tool: a.tool, label: a.name || a.email || `${NAMES[a.tool]} account` })),
        accounts,
        pending: [...pending].map(([id, { tool, state, url, code, why, email }]) => ({ id, tool, state, ...(url ? { url } : {}), ...(code ? { code } : {}), ...(why ? { why } : {}), ...(email ? { email } : {}) })),
        defaults: load().defaults, stopAt: STOP_AT, colors: COLORS,
      };
    },
    /** For tests: sign-ins and limit checks that are under way. */
    settled: () => Promise.all([...pending.values()].filter((p) => p.state !== 'waiting').map((p) => p.settled)).then(() => Promise.all([asking, retired])),
    waitFor: (id) => pending.get(id)?.settled,
  };
  return self;
}

/** One list for the launch code and Rooms: Crew's own accounts first, Orca's after them. */
export function withLogins(logins, orca) {
  return {
    async list() {
      await logins.sync?.();
      const own = logins.list();
      // Orca's accounts that are linked are in Crew's list already.
      if (own.some((a) => a.source === 'orca' || a.adopted)) return { accounts: own };
      const theirs = await orca.list().catch((e) => {
        if (!own.length) throw e;
        return { accounts: [] };
      });
      return own.length ? { accounts: [...own, ...theirs.accounts] } : theirs;
    },
    async check(account, tool = 'codex') {
      if (account !== undefined && logins.has(account)) return logins.check(account, tool);
      if (account === undefined && logins.pick(tool) !== undefined) return;
      if (tool === 'codex') return orca.check(account);
      if (account !== undefined) throw new Failure(400, 'That account is not a Claude account.');
    },
    launch: (account, start) => (logins.has(account) ? logins.launch(account, start) : orca.launch(account, () => start())),
    markOutOfCredits: (id) => logins.markOutOfCredits(id),
    refresh: () => logins.refresh(true),
  };
}
