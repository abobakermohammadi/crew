// "Also in the Claude app": Crew keeps one claude process per such chat (stream-json) and switches Remote
// Control on in it, so the chat can be read and answered in the Claude app too. While that process lives it
// is the only writer: Crew's messages go into it. Proven in docs/PHONE-APPS.md.
import { execFileSync } from 'node:child_process';
import { browserSpawn } from './browser/bridge.mjs'; // Crew Browser
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { childEnv } from './projects/cli.mjs';
import { attachArgs } from './projects/launch.mjs';
import { modeFlags } from './projects/modes.mjs';
import { finder } from './ways.mjs';

const MOST = 2; // about 200 MB each
const IDLE = 10 * 60_000;
const ASK = 20_000;
const REFUSED = 10 * 60_000;
const LINE = 8 << 20;
const KEEP = 500;

/** macOS says it itself: 1 is normal, 2 and 4 are tight. */
function memoryTight() {
  if (process.platform !== 'darwin') return false;
  try {
    return Number(execFileSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2000 })) > 1;
  } catch {
    return false;
  }
}

export function createPhoneChats({ home, dir, env, flags = async () => ({ choice: [] }), approve, onChange = () => {}, command, tight = memoryTight, most = MOST, idleMs = IDLE, askMs = ASK }) {
  const file = path.join(dir, 'phone-chats.json');
  const live = new Map(); // session id -> entry
  let refusedUntil = 0;
  let closing = false;

  function saved() {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return {};
    }
  }
  function keep(id, fields) {
    const all = saved();
    const now = { ...all[id], ...fields };
    delete all[id];
    all[id] = now;
    for (const k of Object.keys(all).slice(0, -KEEP)) delete all[k];
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(all), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }

  const write = (e, message) => e.child.stdin.writable && e.child.stdin.write(`${JSON.stringify(message)}\n`);

  function rest(e) {
    clearTimeout(e.timer);
    e.timer = setTimeout(() => (e.busy || e.waiting.size ? rest(e) : end(e.id)), idleMs);
    e.timer.unref();
  }

  /** Ends the process; `back` keeps it on the list to bring back after a restart. */
  function end(id, { back = false } = {}) {
    const e = live.get(id);
    if (!e) return;
    live.delete(id);
    clearTimeout(e.timer);
    for (const a of e.waiting.values()) a.abort();
    e.child.stdin.end();
    const hard = setTimeout(() => e.child.kill('SIGKILL'), 5000);
    hard.unref();
    e.child.once('exit', () => clearTimeout(hard));
    if (!back) keep(id, { live: false });
    onChange();
  }

  // A permission question: shown in Crew as well as in the Claude app, the first answer counts.
  async function ask(e, id, request) {
    const stop = new AbortController();
    e.waiting.set(id, stop);
    const answer = await Promise.resolve(approve?.({ tool_name: request.tool_name, tool_input: request.input, session_id: e.id, cwd: e.cwd, deck_run: 'claude-app' }, stop.signal)).catch(() => null);
    if (e.waiting.get(id) !== stop) return;
    e.waiting.delete(id);
    if (stop.signal.aborted) return;
    const response = answer?.behavior === 'allow' ? { behavior: 'allow', updatedInput: answer.updatedInput ?? request.input }
      : { behavior: 'deny', message: answer?.message || 'Nobody answered.' };
    write(e, { type: 'control_response', response: { subtype: 'success', request_id: id, response } });
  }

  function read(e, j) {
    if (j.type === 'control_response') return e.answered?.(j.response?.subtype);
    if (j.type === 'control_cancel_request') return void e.waiting.get(j.request_id)?.abort();
    if (j.type === 'control_request') {
      if (j.request?.subtype === 'can_use_tool') return void ask(e, j.request_id, j.request);
      return void write(e, { type: 'control_response', response: { subtype: 'error', request_id: j.request_id, error: 'Not supported.' } });
    }
    // Anything said, from Crew or from the Claude app, keeps it awake.
    if (j.type === 'assistant' || j.type === 'user' || j.type === 'result') {
      const busy = j.type !== 'result';
      if (busy !== e.busy) (e.busy = busy), onChange();
      rest(e);
      if (!busy && e.off) end(e.id);
    }
  }

  /** A living process for this chat with these flags, or null: then the chat runs as it always did. */
  async function open(id, cwd, { resume = true, mode, choice = [], files = [], name } = {}) {
    const args = [...(mode ? modeFlags('claude', mode) : []), ...choice, ...attachArgs('claude', files)];
    const key = JSON.stringify(args);
    let e = live.get(id);
    if (e) {
      await e.ready;
      // New model, mode or folder for attachments: start again, unless it is in the middle of something.
      if (live.get(id) === e && (e.key === key || e.busy)) return e;
      end(id);
    }
    if (closing || Date.now() < refusedUntil || !cwd || !fs.existsSync(cwd) || tight()) return null;
    const cli = command ?? finder({ home, env })('claude');
    if (!cli) return null;
    if (live.size >= most) {
      const idle = [...live.values()].filter((x) => !x.busy && !x.waiting.size).sort((a, b) => a.used - b.used)[0];
      if (!idle) return null;
      end(idle.id);
    }
    const child = browserSpawn(/* Crew Browser */ id, cli, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio',
      resume ? '--resume' : '--session-id', id, ...args], { cwd, env: childEnv(env), stdio: ['pipe', 'pipe', 'ignore'] });
    e = { id, cwd, key, child, busy: false, waiting: new Map(), used: Date.now() };
    live.set(id, e);
    child.stdin.on('error', () => {});
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        try {
          read(e, JSON.parse(buf.slice(0, i)));
        } catch {}
      }
      if (buf.length > LINE) buf = '';
    });
    const gone = () => {
      e.answered?.('gone');
      if (live.get(id) === e) end(id);
    };
    child.on('error', gone);
    child.on('exit', gone);
    e.ready = new Promise((resolve) => {
      const timer = setTimeout(() => e.answered?.('timeout'), askMs);
      e.answered = (how) => {
        e.answered = null;
        clearTimeout(timer);
        resolve(how);
      };
    });
    write(e, { type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'remote_control', enabled: true, name: name || `Crew: ${path.basename(cwd)}` } });
    const how = await e.ready;
    if (how !== 'success') {
      // No claude.ai login, an organisation that does not allow it, or a changed CLI: leave it for a while.
      if (how === 'error') refusedUntil = Date.now() + REFUSED;
      end(id);
      return null;
    }
    rest(e);
    keep(id, { cwd, live: true, used: e.used });
    onChange();
    return e;
  }

  function say(e, text) {
    e.used = Date.now();
    e.busy = true;
    rest(e);
    keep(e.id, { used: e.used });
    write(e, { type: 'user', message: { role: 'user', content: text } });
    onChange();
  }

  return {
    alive: (id) => live.has(id),
    busy: (id) => !!live.get(id)?.busy,
    /** The owner's choice for one chat, or undefined: then chats Crew started are on. */
    choice: (id) => saved()[id]?.on,
    /** A new chat the owner starts in Crew. -> {sessionId} or null */
    async start({ cwd, prompt, choice, mode, name }) {
      const id = crypto.randomUUID();
      const e = await open(id, cwd, { resume: false, mode, choice, name });
      if (!e) return null;
      say(e, prompt);
      return { sessionId: id, pid: e.child.pid };
    },
    /** True when the message went into the living chat; false: send it the usual way. */
    async send({ sessionId, cwd, text, files = [] }) {
      const e = await open(sessionId, cwd, { ...(await flags(sessionId)), files });
      if (!e) return false;
      say(e, text);
      return true;
    },
    async set(sessionId, on, cwd) {
      keep(sessionId, { on, cwd });
      if (on) await open(sessionId, cwd, await flags(sessionId));
      else if (live.get(sessionId)?.busy) live.get(sessionId).off = true;
      else end(sessionId);
      return { ok: true, on, reachable: on && live.has(sessionId) };
    },
    stop(id) {
      const e = live.get(id);
      if (!e?.busy) return false;
      write(e, { type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'interrupt' } });
      return true;
    },
    close: (id) => end(id),
    /** After a restart: those that were alive and recently used. */
    async revive() {
      const back = Object.entries(saved()).filter(([, v]) => v.live && v.on !== false && Date.now() - v.used < idleMs).sort((a, b) => b[1].used - a[1].used).slice(0, most);
      for (const [id, v] of back) await open(id, v.cwd, await flags(id));
    },
    closeAll() {
      closing = true;
      for (const id of [...live.keys()]) end(id, { back: true });
    },
  };
}
