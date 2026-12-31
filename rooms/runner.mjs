// The real runner: the owner's claude and codex commands. argv only, the prompt on stdin, a short
// environment without API keys, its own process group, and never a permission-bypass flag.
//   access 'none' = no tools, 'read' = read the folder, 'web' = search, 'write' = work in its own worktree.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { agyArgs } from '../chief/providers/agy.mjs';
import { childEnv } from '../chief/providers/run.mjs';
import { NO_CREDITS } from '../gateway/meters.mjs';
import { modeFlags } from '../gateway/projects/modes.mjs';
import { countPassed, NPM_CONFIG } from './proof.mjs';
import { readJson, writePrivate } from './store.mjs';

export class RunError extends Error {
  constructor(code, message, until) {
    super(message);
    this.code = code; // 'stopped' | 'timeout' | 'limit' | 'unusable' (no credits, not signed in) | 'broken' (this Mac) | 'failed'
    this.until = until;
  }
}

const CODEX_OFF = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'computer_use', 'image_generation', 'hooks', 'multi_agent', 'memories', 'tool_suggest', 'view_image'];
const CLAUDE_TOOLS = { none: '', read: 'Read,Glob,Grep', web: 'WebSearch,WebFetch', write: 'Read,Edit,Write,Glob,Grep' };

export function claudeArgs({ system, access, model, effort, resume, streamInput = false }) {
  return ['-p', ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []),
    ...(streamInput ? ['--input-format', 'stream-json'] : []),
    '--tools', CLAUDE_TOOLS[access], ...(access === 'web' ? ['--allowedTools', CLAUDE_TOOLS.web] : []),
    '--strict-mcp-config', '--setting-sources', '', '--safe-mode', '--disable-slash-commands',
    // A worker's session is kept, so it can carry on after a usage limit.
    ...(access === 'write' ? (resume ? ['--resume', resume] : []) : ['--no-session-persistence']),
    ...(access === 'write' ? modeFlags('claude', 'edits') : ['--permission-mode', 'dontAsk']),
    '--append-system-prompt', system, '--output-format', 'stream-json', '--verbose'];
}

export function codexArgs({ access, model, effort, resume, images = [] }) {
  // A worker needs its shell, inside the workspace-write sandbox (no network). Thinking roles get none.
  const off = access === 'write' ? CODEX_OFF.filter((f) => f !== 'shell_tool' && f !== 'unified_exec') : CODEX_OFF;
  return ['exec', ...(resume ? ['resume'] : []), '--json', ...(access === 'write' ? [] : ['--ephemeral']), '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
    ...modeFlags('codex', access === 'write' ? 'edits' : 'ask'), '-c', 'approval_policy="never"', ...off.flatMap((f) => ['--disable', f]),
    '-c', `web_search="${access === 'web' ? 'live' : 'disabled'}"`,
    ...(effort ? ['-c', `model_reasoning_effort="${effort.replace(/[^a-z]/g, '')}"`] : []), ...(model ? ['--model', model] : []),
    ...images.map((file) => `--image=${file}`), ...(resume ? [resume] : []), '-'];
}
const SESSION = /^[A-Za-z0-9_-]{8,80}$/;

const AGY_MS = 170_000; // agyArgs gives up by itself after 150 s
/** The line of a failed test's output that says most about why. */
export function firstUseful(out) {
  const lines = String(out).replace(/\x1b\[[0-9;]*m/g, '').split('\n').map((l) => l.trim()).filter((l) => l && !/^(>|ℹ|at )/.test(l));
  return (lines.find((l) => /error|EPERM|EACCES|ENOENT|denied|not permitted|not found|cannot|✖|not ok/i.test(l)) || lines.at(-1) || 'it printed nothing').slice(0, 200);
}
const WARNING = /^\s*(\d{4}-\d\d-\d\dT\S+\s+)?warn(ing)?\b/i;
const SIGNED_OUT = /not (signed|logged) in|please (run )?.{0,20}(log ?in|sign ?in)|401 unauthorized|unauthorized|authentication[_ ](error|failed)|invalid (api key|authentication)|login required|token (has )?expired/i;
const q = (p) => JSON.stringify(p);
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
/** Where a tool is installed, when that needs naming: never the home folder itself or a whole dot folder. */
function toolDirs(bins, home) {
  return [...new Set(bins.flatMap((bin) => {
    try {
      const at = path.dirname(fs.realpathSync(bin));
      const prefix = path.dirname(at);
      const rel = path.relative(home, prefix);
      return [path.basename(at) === 'bin' && (rel.startsWith('..') || rel.includes(path.sep)) ? prefix : at];
    } catch {
      return [];
    }
  }))].filter((d) => d !== home);
}
const onPath = (name, dirs) => (path.isAbsolute(name) ? [name] : dirs.map((d) => path.join(d, name)));

/** Nothing but the runtime, the copy under test and the scratch folder. No network, not even this Mac's. */
export function checkProfile({ tools, copy, scratch }) {
  const read = ['/usr', '/bin', '/sbin', '/System', '/Library/Developer', '/Library/Apple', '/private/var/select', '/private/var/db/dyld', '/opt/homebrew', ...tools, copy, scratch];
  return '(version 1)(deny default)(allow process-exec* process-fork)(allow signal (target same-sandbox))(allow process-info* (target same-sandbox))' +
    '(allow sysctl-read)(allow file-read-metadata)' +
    `(allow file-read* (literal "/") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") (literal "/private/etc/localtime") ${read.map((d) => `(subpath ${q(d)})`).join(' ')})` +
    `(allow file-write* (literal "/dev/null") (subpath ${q(copy)}) (subpath ${q(scratch)}))`;
}

/** Same walls as checkProfile, plus loopback-only bind/inbound on the single assigned port; outbound network remains denied. */
export function serveProfile({ tools, copy, scratch, port }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
  return `${checkProfile({ tools, copy, scratch })}(allow network-bind (local ip "localhost:${port}"))(allow network-inbound (local ip "localhost:${port}"))`;
}

/**
 * A Claude worker keeps its network and its own login; the rest of the owner's home is shut: it reads and
 * writes its worktree and Claude's own state, and of the past chats only this folder's.
 */
export function claudeProfile({ home, cwd, tmp, tools, config }) {
  const own = path.join(home, '.claude');
  const chats = path.join(own, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  const read = [cwd, tmp, ...tools, own, config, path.join(home, '.local', 'share', 'claude'), path.join(home, 'Library', 'Keychains'), path.join(home, 'Library', 'Preferences')].filter(Boolean);
  const write = [cwd, tmp, config, chats, ...['todos', 'debug', 'statsig', 'shell-snapshots', 'session-env', 'file-history', 'tasks'].map((d) => path.join(own, d))].filter(Boolean);
  return `(version 1)(allow default)(deny file-read* (subpath ${q(home)}))(allow file-read-metadata (subpath ${q(home)}))` +
    `(allow file-read* ${read.map((d) => `(subpath ${q(d)})`).join(' ')} (regex ${q(`^${home}/\\.claude\\.json`)}))` +
    // Of the past chats, of this and of its own account, only this folder's; no prompt history, no shared temp.
    [own, config].filter(Boolean).map((d) => `(deny file-read* (subpath ${q(path.join(d, 'projects'))}) (literal ${q(path.join(d, 'history.jsonl'))}))(allow file-read* (subpath ${q(path.join(d, 'projects', path.basename(chats)))}))`).join('') +
    // The shared temp folder is never opened; this process has its own.
    '(deny file-read* file-write* (subpath "/private/tmp"))' + `(allow file-read* (subpath ${q(cwd)}))` +
    `(deny file-write* (subpath ${q(home)}))(allow file-write* ${write.map((d) => `(subpath ${q(d)})`).join(' ')} (regex ${q(`^${home}/\\.claude\\.json`)}))`;
}

const BROKEN = /\b(EEXIST|EACCES|EPERM|ENOENT|ENOTDIR|EROFS|ENOSPC|ENAMETOOLONG)\b|sandbox-exec:|sandbox_apply|operation not permitted|command not found|spawn \S+ E[A-Z]+/i;
const startOf = (pid) => new Promise((resolve) => execFile('ps', ['-o', 'lstart=', '-p', String(pid)], (e, out) => resolve(e ? '' : String(out).trim())));
const killGroup = (pid, signal) => {
  try {
    process.kill(-pid, signal);
  } catch {}
};

/**
 * `withAccount(account, start)`: for a member's Claude or Codex account. It calls `start(env)` with what that
 * account adds to the environment (gateway/projects/logins.mjs), or `start()` for an Orca account.
 * `sandbox`: macOS sandbox-exec. Without it no check is run at all. It also walls in Claude workers.
 */
export function createRunner({ dir, env = process.env, claudePath = 'claude', codexPath = 'codex', agyPath = 'agy', withAccount, killMs = 3000, softMs = 60_000, sandbox = '/usr/bin/sandbox-exec', spawnImpl = spawn } = {}) {
  const procs = path.join(dir, 'procs.json');
  const live = new Map(); // pid -> ps start time
  const note = () => {
    try {
      writePrivate(procs, JSON.stringify([...live]));
    } catch {}
  };

  /** One child in its own process group. Resolves {code, out} once it is gone. */
  function launch(command, args, { cwd, input, signal, soft, timeoutMs, onLine, keep = 8000, environment = childEnv(env), onData }) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new RunError('stopped', 'Stopped'));
      let child;
      try {
        child = spawnImpl(command, args, { cwd, env: environment, stdio: ['pipe', 'pipe', 'pipe'], detached: true, shell: false });
      } catch {
        return reject(new RunError('broken', `${path.basename(command)} could not start`));
      }
      const { pid } = child;
      let rest = '', out = '', err = '', why = null, hard;
      if (pid) startOf(pid).then((at) => at && child.exitCode === null && (live.set(pid, at), note()));
      const stop = (code) => {
        if (why) return;
        why = code;
        killGroup(pid, 'SIGTERM');
        hard = setTimeout(() => killGroup(pid, 'SIGKILL'), killMs);
      };
      const onAbort = () => stop('stopped');
      // Asked to stop for a usage limit: after the step it is on, or in a minute at the latest.
      let softTimer, asked = false;
      const onSoft = () => ((asked = true), (softTimer = setTimeout(() => stop('limit_stop'), softMs)));
      soft?.addEventListener('abort', onSoft);
      const timer = timeoutMs && setTimeout(() => stop('timeout'), timeoutMs);
      signal?.addEventListener('abort', onAbort);
      const done = () => {
        clearTimeout(timer);
        clearTimeout(hard);
        clearTimeout(softTimer);
        soft?.removeEventListener('abort', onSoft);
        signal?.removeEventListener('abort', onAbort);
        if (live.delete(pid)) note();
      };
      child.on('error', (e) => (done(), reject(new RunError('broken', `${path.basename(command)} could not start (${e.code || 'error'})`))));
      const take = (d) => {
        onData?.();
        out = (out + d).slice(-keep);
      };
      child.stdout.setEncoding('utf8').on('data', (d) => {
        take(d);
        if (!onLine) return;
        const lines = (rest + d).split('\n');
        rest = lines.pop();
        for (const line of lines) {
          onLine(line);
          if (asked && /"type":"(item\.completed|user)"/.test(line)) stop('limit_stop');
        }
      });
      child.stderr.setEncoding('utf8').on('data', (d) => (take(d), (err = (err + d).slice(-keep))));
      // Anything it left running goes with it, and would otherwise hold our pipes open.
      child.on('exit', () => killGroup(pid, 'SIGKILL'));
      child.on('close', (code) => {
        done();
        onLine?.(rest);
        why ? reject(new RunError(why, why === 'timeout' ? 'It took too long' : 'Stopped')) : resolve({ code, out, err });
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input || '');
    });
  }

  async function run({ member, system, prompt, cwd, access = 'none', signal, timeoutMs, resume, soft, onSession, tmp, images = [] }) {
    if (!Object.hasOwn(CLAUDE_TOOLS, access)) throw new RunError('failed', 'Unknown access');
    const claude = member.harness === 'claude';
    const agy = member.harness === 'antigravity';
    if (!claude && !agy && member.harness !== 'codex') throw new RunError('failed', 'That harness cannot run in a room yet');
    // No tools, whatever was asked: only the advisor, scout, and customer roles come this way.
    if (agy && !['advisor', 'scout', 'customer'].includes(member.role)) throw new RunError('failed', 'Antigravity only advises, scouts, and tests');
    // Every process gets a temp folder of its own, inside the room: the shared /tmp holds other chats' files.
    let temp;
    try {
      const base = tmp || os.tmpdir();
      fs.mkdirSync(base, { recursive: true, mode: 0o700 });
      temp = real(fs.mkdtempSync(path.join(base, tmp ? 'p-' : 'crew-room-ask-')));
    } catch (e) {
      throw new RunError('broken', `no temp folder could be made (${e.code})`);
    }
    const validImages = !agy ? (images || []).filter((img) => typeof img?.data === 'string' && img.data.length > 0 && img.data.length < 4_000_000).slice(0, 2) : [];
    const imageFiles = validImages.map((img, i) => {
      const ext = /png/i.test(img.type || '') ? 'png' : 'jpg';
      const file = path.join(temp, `shot-${i + 1}.${ext}`);
      fs.writeFileSync(file, Buffer.from(img.data, 'base64'), { mode: 0o600 });
      return file;
    });
    let text = '', failure = '', ok = false, limited = null;
    const onLine = (line) => {
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        return;
      }
      const session = e.session_id || e.thread_id;
      if (session && SESSION.test(session)) onSession?.(session);
      if (agy) {
        if (e.event !== 'result') return;
        ok = !!e.result?.response && !/^error$/i.test(e.result.status || '');
        ok ? (text = String(e.result.response)) : (failure = String(e.result?.error || 'agy failed'));
      } else if (claude) {
        if (e.type === 'rate_limit_event' && e.rate_limit_info?.status === 'rejected') limited = { until: e.rate_limit_info.resetsAt * 1000 || undefined };
        if (e.type === 'result') {
          ok = !e.is_error && e.subtype === 'success';
          ok ? (text = String(e.result ?? '')) : (failure = String(e.result ?? e.subtype));
        }
      } else if (e.type === 'item.completed' && e.item?.type === 'agent_message') text = e.item.text || '';
      else if (e.type === 'turn.completed') ok = true;
      else if (e.type === 'turn.failed' || e.type === 'error') {
        const said = String(e.error?.message || e.message || '');
        if (!WARNING.test(said)) failure = said || failure; // warnings are not why it failed, and not for the chat
      }
    };
    const how = { system, access, model: member.model, effort: member.effort, ...(SESSION.test(resume || '') ? { resume } : {}), ...(claude && validImages.length ? { streamInput: true } : {}), ...(!claude && !agy && imageFiles.length ? { images: imageFiles } : {}) };
    const args = agy ? agyArgs(member.model || undefined, member.effort) : claude ? claudeArgs(how) : codexArgs(how);
    const claudeStdin = claude && validImages.length
      ? `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }, ...validImages.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.type || 'image/jpeg', data: img.data } }))] } })}\n`
      : prompt;
    let finished;
    // One parameter and no default: logins.mjs refuses a start that cannot be given an environment.
    const start = (account) => {
      let began;
      const ready = new Promise((r) => (began = r));
      const both = `${system}\n\n---\n\n${prompt}`;
      let command = agy ? agyPath : claude ? claudePath : codexPath;
      let argv = args;
      // Codex walls itself in (and a wall inside a wall does not start); Claude is walled in here.
      if (claude && process.platform === 'darwin' && sandbox && fs.existsSync(sandbox)) {
        const home = real(env.HOME || os.homedir());
        const tools = toolDirs([process.execPath, ...onPath(claudePath, String(env.PATH || '').split(path.delimiter))], home);
        const config = account?.CLAUDE_CONFIG_DIR || env.CLAUDE_CONFIG_DIR;
        argv = ['-p', claudeProfile({ home, cwd: real(cwd || temp), tmp: temp, tools, config: config && real(config) }), command, ...args];
        command = sandbox;
      }
      finished = launch(command, argv, {
        cwd: agy ? temp : cwd || temp,
        environment: { ...childEnv(env), ...account, TMPDIR: temp, CLAUDE_CODE_TMPDIR: temp },
        soft, input: agy ? `${JSON.stringify({ event: 'user', message: { role: 'user', content: both } })}\n` : claude ? claudeStdin : both,
        signal, timeoutMs: agy ? Math.min(timeoutMs || AGY_MS, AGY_MS) : timeoutMs, onLine, onData: () => began(),
      });
      finished.then(began, began);
      return ready; // an Orca account only has to stay selected until the CLI has read it
    };
    try {
      if (!agy && member.account) {
        if (!withAccount) throw new RunError('failed', 'Choosing an account is not wired up');
        await withAccount(member.account, start).catch((e) => {
          if (e instanceof RunError) throw e;
          if (e.code === 'account_out_of_credits') throw new RunError('unusable', 'has no credits');
          if (e.code === 'account_out') throw new RunError('limit', e.message);
          // Removed, signed out, or its folder is not right: the account, not the task.
          if (e.code === 'account_unavailable' || e.status === 409) {
            throw new RunError('unusable', String(e.message).replace(/^The account chosen for this /, '').replace(/\.? ?Choose another account\.?$/, '').replace(/\.$/, '').slice(0, 160));
          }
          throw new RunError('failed', String(e.message).slice(0, 200));
        });
      } else start();
      const { code, err } = await finished;
      if (ok && text) return { text };
      // Only what the CLI itself reported: the agent's own words may well be about billing or logins.
      const errors = String(err).split('\n').filter((l) => l.trim() && !WARNING.test(l));
      const why = failure || errors.join('\n');
      if (NO_CREDITS.test(why)) throw new RunError('unusable', 'has no credits');
      if (SIGNED_OUT.test(why)) throw new RunError('unusable', 'is not signed in');
      if (limited || /usage limit|rate.?limit|limit reached|quota/i.test(why)) throw new RunError('limit', 'The plan limit is reached', limited?.until);
      // The machine failing the tool (a folder, the wall, a missing program): no round can fix that.
      if (BROKEN.test(why) || (!why && code === 71)) throw new RunError('broken', (why || 'the sandbox would not start it').trim().slice(0, 200));
      throw new RunError('failed', (failure || errors.at(-1) || `It ended with ${code}`).trim().slice(0, 200));
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  /**
   * The owner's check command. The code it runs was just written by agents, so it only ever runs walled
   * in, on a throwaway copy, with its own HOME, npm cache and TMPDIR. No wall: it is not run.
   */
  async function check({ cwd, command, scratch, overlay, signal, timeoutMs = 10 * 60_000 }) {
    if (!Array.isArray(command) || !command.length || !command.every((a) => typeof a === 'string')) return null;
    const shown = command.join(' ');
    if (process.platform !== 'darwin' || !sandbox || !fs.existsSync(sandbox)) {
      return { ok: false, unavailable: true, kind: 'test', text: `"${shown}" was not run: there is no sandbox on this machine.`, why: 'there is no sandbox to run it in' };
    }
    const temporary = !scratch;
    if (temporary) scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-room-check-'));
    try {
      fs.rmSync(scratch, { recursive: true, force: true });
      for (const d of ['home', 'tmp', 'npm']) fs.mkdirSync(path.join(scratch, d), { recursive: true, mode: 0o700 });
      scratch = fs.realpathSync(scratch);
      const copy = path.join(scratch, 'copy');
      // npm and friends take their settings from these, and a worker can write them.
      fs.cpSync(cwd, copy, { recursive: true, verbatimSymlinks: true, filter: (from) => path.basename(from) !== '.git' && !NPM_CONFIG.test(path.basename(from)) });
      // The owner's own tests against the new code: put back as they were, and the added settings gone.
      for (const file of overlay?.remove || []) fs.rmSync(path.join(copy, file), { recursive: true, force: true });
      for (const file of overlay?.restore || []) {
        if (NPM_CONFIG.test(path.basename(file))) continue;
        fs.rmSync(path.join(copy, file), { recursive: true, force: true });
        const was = path.join(overlay.from, file);
        if (fs.existsSync(was)) fs.cpSync(was, path.join(copy, file), { recursive: true, verbatimSymlinks: true });
      }
      // The gateway's PATH can be very short, so the node it runs on and the usual places are added.
      const dirs = [...new Set([path.dirname(process.execPath), ...String(env.PATH || '').split(path.delimiter), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin'])].filter((d) => path.isAbsolute(d));
      const environment = {
        PATH: dirs.join(path.delimiter), HOME: path.join(scratch, 'home'), TMPDIR: path.join(scratch, 'tmp'), npm_config_cache: path.join(scratch, 'npm'),
        npm_config_update_notifier: 'false', npm_config_userconfig: '/dev/null', npm_config_script_shell: '/bin/sh', LANG: env.LANG || 'en_US.UTF-8',
      };
      const tools = toolDirs([process.execPath, ...onPath(command[0], dirs)], fs.realpathSync(os.homedir()));
      const profile = checkProfile({ tools, copy, scratch });
      const { code, out } = await launch(sandbox, ['-p', profile, ...command], { cwd: copy, signal, timeoutMs, keep: 6000, environment });
      return { ok: code === 0, passed: countPassed(out), kind: 'test', text: `"${shown}" ${code === 0 ? 'passed' : `failed (${code})`}\n${out.slice(-1500)}`, ...(code === 0 ? {} : { why: firstUseful(out) }) };
    } catch (e) {
      if (e.code === 'stopped') throw e;
      return { ok: false, kind: 'test', text: `The check did not finish: ${e.message}`, why: e.message };
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }

  /** Kills what an earlier gateway left running. The start time guards against a reused pid. */
  async function recover() {
    for (const [pid, at] of readJson(procs) || []) {
      if (!live.has(pid) && Number.isInteger(pid) && pid > 1 && at && (await startOf(pid)) === at) killGroup(pid, 'SIGKILL');
    }
    note();
  }

  /**
   * Serves a kept web page or app from a throwaway copy inside the same walls as `check`,
   * plus loopback-only bind/inbound on one allocated port, always ended, with a hard time limit.
   * Never loosens the walls; if the walls block a local server, returns { unavailable: true, rule, proposal }.
   */
  async function serve({ cwd, command, rootDir = '.', scratch, signal, timeoutMs = 6 * 60_000, profileFn = serveProfile } = {}) {
    const proposal = 'Allow loopback-only bind and inbound on the single allocated port: (allow network-bind (local ip "localhost:<port>")) (allow network-inbound (local ip "localhost:<port>")), keeping outbound network and host filesystem denied.';
    if (process.platform !== 'darwin' || !sandbox || !fs.existsSync(sandbox)) {
      return { unavailable: true, rule: 'No macOS sandbox-exec available.', proposal };
    }
    let port;
    try {
      port = await new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
          const p = srv.address().port;
          srv.close((e) => (e ? reject(e) : resolve(p)));
        });
      });
    } catch (e) {
      return { unavailable: true, rule: `Loopback socket bind/listen blocked (${e.code || e.message}).`, proposal };
    }
    const temporary = !scratch;
    if (temporary) scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-room-serve-'));
    let child = null, timer = null, hard = null, pid = null, cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      clearTimeout(hard);
      signal?.removeEventListener('abort', onStop);
      if (pid) {
        killGroup(pid, 'SIGKILL');
        if (live.delete(pid)) note();
      }
      fs.rmSync(scratch, { recursive: true, force: true });
    };
    const onStop = () => cleanup();
    try {
      fs.rmSync(scratch, { recursive: true, force: true });
      for (const d of ['home', 'tmp', 'npm']) fs.mkdirSync(path.join(scratch, d), { recursive: true, mode: 0o700 });
      scratch = fs.realpathSync(scratch);
      const copy = path.join(scratch, 'copy');
      fs.cpSync(cwd, copy, { recursive: true, verbatimSymlinks: true, filter: (from) => path.basename(from) !== '.git' && !NPM_CONFIG.test(path.basename(from)) });
      const dirs = [...new Set([path.dirname(process.execPath), ...String(env.PATH || '').split(path.delimiter), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin'])].filter((d) => path.isAbsolute(d));
      const environment = {
        PATH: dirs.join(path.delimiter), HOME: path.join(scratch, 'home'), TMPDIR: path.join(scratch, 'tmp'), npm_config_cache: path.join(scratch, 'npm'),
        npm_config_update_notifier: 'false', npm_config_userconfig: '/dev/null', npm_config_script_shell: '/bin/sh', LANG: env.LANG || 'en_US.UTF-8',
        PORT: String(port), HOST: '127.0.0.1',
      };
      const staticScript = `
        const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
        const root = fs.realpathSync(path.resolve(process.cwd(), ${JSON.stringify(rootDir)}));
        const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.txt': 'text/plain; charset=utf-8' };
        const s = http.createServer((req, res) => {
          const u = new URL(req.url, 'http://127.0.0.1');
          let rel = decodeURIComponent(u.pathname).replace(/^\\/+/, '');
          if (!rel) rel = 'index.html';
          let target = path.resolve(root, rel);
          if (target !== root && !target.startsWith(root + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
          try {
            if (fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
            const realTarget = fs.realpathSync(target);
            if (realTarget !== root && !realTarget.startsWith(root + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
            const ext = path.extname(realTarget).toLowerCase();
            res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
            fs.createReadStream(realTarget).pipe(res);
          } catch { res.writeHead(404); res.end('Not found'); }
        });
        s.listen(${port}, '127.0.0.1', () => process.stdout.write('READY\\n'));
      `;
      const cmd = Array.isArray(command) && command.length ? command : [process.execPath, '-e', staticScript];
      const tools = toolDirs([process.execPath, ...onPath(cmd[0], dirs)], fs.realpathSync(os.homedir()));
      const profile = profileFn({ tools, copy, scratch, port });
      if (signal?.aborted) return cleanup(), { unavailable: true, rule: 'Aborted before start.', proposal };
      child = spawnImpl(sandbox, ['-p', profile, ...cmd], { cwd: copy, env: environment, stdio: ['ignore', 'pipe', 'pipe'], detached: true, shell: false });
      pid = child.pid;
      if (pid) startOf(pid).then((at) => at && child.exitCode === null && (live.set(pid, at), note()));
      signal?.addEventListener('abort', onStop, { once: true });
      timer = setTimeout(cleanup, timeoutMs);
      timer.unref?.();
      let logs = '';
      const addLog = (d) => { logs = (logs + d).slice(-6000); };
      child.stdout?.setEncoding('utf8').on('data', addLog);
      child.stderr?.setEncoding('utf8').on('data', addLog);
      const exited = new Promise((resolve) => {
        child.once('error', (e) => resolve({ code: 1, err: e.message }));
        child.once('close', (code) => resolve({ code }));
      });
      const canConnect = () => new Promise((resolve) => {
        const sock = net.connect(port, '127.0.0.1', () => { sock.destroy(); resolve(true); });
        sock.once('error', () => { sock.destroy(); resolve(false); });
      });
      const deadline = Date.now() + Math.min(15_000, timeoutMs);
      let ready = false, early = null;
      exited.then((r) => { early = r; });
      while (!ready && !early && Date.now() < deadline && !signal?.aborted) {
        if (await canConnect()) { ready = true; break; }
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!ready) {
        const why = early?.err || logs;
        cleanup();
        if (BROKEN.test(why) || early?.code === 65 || early?.code === 71 || !early) {
          return { unavailable: true, rule: `(deny default) / sandbox-exec blocked local server: ${firstUseful(why)}`, proposal };
        }
        return { unavailable: true, rule: `Local server did not open port ${port}: ${firstUseful(why)}`, proposal };
      }
      return {
        url: `http://127.0.0.1:${port}`,
        port,
        async close() {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onStop);
          if (pid) {
            killGroup(pid, 'SIGTERM');
            hard = setTimeout(() => killGroup(pid, 'SIGKILL'), killMs);
            await Promise.race([exited, new Promise((r) => setTimeout(r, killMs + 200))]);
          }
          cleanup();
        },
      };
    } catch (e) {
      cleanup();
      return { unavailable: true, rule: `Local server blocked: ${e.message}`, proposal };
    }
  }

  return { harnesses: ['claude', 'codex', 'antigravity'], run, check, serve, recover };
}
