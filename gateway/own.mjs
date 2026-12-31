// The agents on this Mac and on machines reached over ssh: list, chat, talk, stop, permission questions and
// away mode. It took over from the owner's Phone Deck hub (hub/agents.mjs) and keeps its calls and words.
import { execFile } from 'node:child_process';
import { browserSpawn } from './browser/bridge.mjs'; // Crew Browser
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { toApproval } from './agents.mjs';
import { Failure } from './errors.mjs';
import { createScan } from './own-scan.mjs';
import { createFollower } from './transcripts.mjs';

/** A request is shown whole, or it cannot be allowed. agents.mjs marks what was cut here. */
const SHOWN = 20_000;
const lines = (sign, text) => (text ? String(text).split('\n').map((l) => sign + l) : []);

const FRESH = 2500; // the list is not made twice within this
const REMOTE = 15_000; // ssh is slow and costs: asked at most this often, and only when the list is asked for
const ASKED = 9 * 60_000;
const LINE = 1 << 20;
const short = (s, n = 600) => (String(s ?? '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s ?? ''));

/** What a permission question shows. */
export function describe(toolName, input, cwd) {
  const i = input || {};
  switch (toolName) {
    case 'Bash': return { title: 'Run a command', detail: short(i.command, SHOWN), note: i.description || '' };
    case 'Edit': case 'MultiEdit': case 'Write': {
      const file = i.file_path || '';
      const relative = cwd && path.isAbsolute(file) ? path.relative(cwd, file) : file;
      const outside = !relative || path.isAbsolute(relative) || relative.startsWith('..' + path.sep);
      const title = `${toolName === 'Write' ? 'Write' : 'Edit'} ${path.basename(file)}`;
      const change = toolName === 'Write' ? i.content : (i.edits || [i]).map(e =>
        [...(e.replace_all ? ['Replace all matches'] : []), ...lines('- ', e.old_string), ...lines('+ ', e.new_string)].join('\n')).join('\n\n');
      // A place outside the project is named whole and can be decided on; only an unknown one cannot.
      const target = !file ? 'Unknown file' : outside ? `Outside the project: ${JSON.stringify(file)}` : JSON.stringify(relative);
      return { title, detail: short(`${target}\n\n${change ?? ''}`, SHOWN), truncated: !file };
    }
    case 'WebFetch': return { title: 'Open a web page', detail: short([i.url, i.prompt].filter(Boolean).join('\n\n'), SHOWN) };
    case 'WebSearch': return { title: 'Search the web', detail: i.query };
    case 'AskUserQuestion': return { title: 'It has a question', questions: (i.questions || []).map((q) => ({ question: q.question, header: q.header, multiSelect: !!q.multiSelect, options: (q.options || []).map((o) => ({ label: o.label, description: o.description })) })) };
    case 'ExitPlanMode': return { title: 'Approve the plan', detail: short([i.plan, i.allowedPrompts?.length && JSON.stringify(i.allowedPrompts, null, 2)].filter(Boolean).join('\n\n'), SHOWN) };
    default: return { title: toolName.startsWith('mcp__') ? `Use ${toolName.split('__').slice(1).join(' ')}` : `Use ${toolName}`, detail: short(JSON.stringify(i, null, 1), SHOWN) };
  }
}

// Readable lines out of claude's stream-json and codex's --json.
function parseLine(tool, line) {
  let j;
  try {
    j = JSON.parse(line);
  } catch {
    return null;
  }
  if (tool === 'Claude Code') {
    if (j.type === 'system' && j.subtype === 'init') return { kind: 'start', sessionId: j.session_id };
    if (j.type === 'assistant') {
      const parts = j.message?.content || [];
      const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n').trim();
      const tools = parts.filter((p) => p.type === 'tool_use').map((p) => p.name);
      return text ? { kind: 'text', text } : tools.length ? { kind: 'tool', text: tools.join(', ') } : null;
    }
    if (j.type === 'result') return { kind: 'done', text: j.result || '', error: j.is_error ? j.result || j.subtype : null, sessionId: j.session_id };
    return null;
  }
  const m = j.msg || j.payload || j;
  if (j.type === 'thread.started' || m.type === 'session_configured') return { kind: 'start', sessionId: j.thread_id || m.session_id };
  if (j.type === 'item.completed' && j.item?.type === 'agent_message') return { kind: 'text', text: j.item.text };
  if (j.type === 'item.started' && j.item?.type === 'command_execution') return { kind: 'tool', text: `Ran: ${j.item.command}` };
  if (m.type === 'agent_message') return { kind: 'text', text: m.message };
  if (j.type === 'turn.completed' || m.type === 'task_complete') return { kind: 'done', text: m.last_agent_message || '' };
  if (j.type === 'turn.failed' || j.type === 'error') return { kind: 'done', error: j.error?.message || j.message || 'failed' };
  return null;
}

export function createOwnDeck({ home, env, dir }, { machine: machineName, hosts: given, bins, deepMs, freshMs = FRESH, askMs = ASKED } = {}) {
  const scan = createScan({ home, env, deepMs, dir });
  const awayFile = path.join(dir, 'away');
  const listeners = new Set();
  const approvals = new Map();
  const runs = new Map();
  const remotes = new Map(); // name -> {at, busy, data}
  let follow = createFollower(2);
  let cache = null;
  let name = machineName;
  let looking = null;

  const emit = (m) => {
    for (const listen of listeners) listen(m);
  };
  // Machines read over ssh: "hosts" in gateway.json.
  function hosts() {
    let list = given;
    try {
      list ??= JSON.parse(fs.readFileSync(path.join(dir, 'gateway.json'), 'utf8')).hosts;
    } catch {}
    return (Array.isArray(list) ? list : []).filter((h) => h?.name && h.ssh && h.dir && !String(h.ssh).startsWith('-'));
  }

  const quote = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
  function ssh(h, script, args = []) {
    const command = `${h.home ? `set "DECK_HOME=${h.home}" && ` : ''}${h.node || 'node'} ${quote(`${h.dir}\\hub\\${script}`)} ${args.map(quote).join(' ')}`;
    return new Promise((resolve) => {
      execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=4', '-o', 'LogLevel=ERROR', h.ssh, command], { env, timeout: 12_000, maxBuffer: 4 << 20 }, (error, out, err) => {
        let data = null;
        try {
          data = error ? null : JSON.parse(String(out).trim().split('\n').pop());
        } catch {}
        resolve({ data, denied: /denied|Permission/i.test(String(err)) });
      });
    });
  }
  function askRemote(h) {
    // What it last said is kept (also over a restart), so its chats stay listed while it is off.
    const c = remotes.get(h.name) || { at: 0, ...lastSeen()[h.name] };
    remotes.set(h.name, c);
    if (c.busy || Date.now() - c.at < REMOTE) return c;
    c.busy = true;
    ssh(h, 'scan.mjs').then(({ data, denied }) => {
      const ok = !!data;
      Object.assign(c, { busy: false, at: Date.now(), ok, data: data || c.data, seen: ok ? Date.now() : c.seen, note: ok ? (data.denied ? 'No access yet' : undefined) : denied ? 'No access yet' : 'Offline' });
      if (ok) remember(h.name, c);
    });
    return c;
  }

  const seenFile = path.join(dir, 'hosts-seen.json');
  let written = 0;
  function lastSeen() {
    try {
      return JSON.parse(fs.readFileSync(seenFile, 'utf8'));
    } catch {
      return {};
    }
  }
  function remember(name, c) {
    if (Date.now() - written < 60_000) return;
    written = Date.now();
    try {
      fs.writeFileSync(seenFile, JSON.stringify({ ...lastSeen(), [name]: { data: c.data, seen: c.seen } }), { mode: 0o600 });
    } catch {}
  }

  const away = () => fs.existsSync(awayFile);
  const publicApproval = (a) => ({ id: a.id, at: a.at, tool: 'Claude Code', toolName: a.toolName, sessionId: a.sessionId, project: a.project, fromPhone: a.fromPhone, ...a.view });
  const running = (sessionId) => [...runs.values()].find((r) => r.sessionId === sessionId && !r.done);

  async function makeList() {
    const local = await scan();
    name ||= (await import('./config.mjs')).computerName();
    const machines = [{ name, platform: process.platform === 'win32' ? 'windows' : 'mac', connected: true }];
    const theirs = [];
    for (const h of hosts()) {
      const c = askRemote(h);
      const connected = !!c.ok && !c.data.denied;
      machines.push({ name: h.name, platform: 'windows', connected, note: c.note || (c.ok ? undefined : 'Connecting…') });
      const off = connected || !c.seen ? {} : { seenAt: c.seen, state: 'idle' };
      theirs.push(...(c.data?.sessions || []).map((s) => ({ ...s, ...off, machine: h.name })));
    }
    return { machine: name, machines, sessions: [...local.filter((s) => !/^\/(private\/)?tmp(\/|$)/.test(s.cwd || '')).map((s) => ({ ...s, machine: name })), ...theirs] };
  }

  async function agents() {
    if (!cache || Date.now() - cache.at >= freshMs) {
      looking ??= makeList().then((data) => (cache = { at: Date.now(), data })).finally(() => (looking = null));
      await looking;
    }
    const data = cache.data;
    // Open questions and our own runs say more than the files do.
    const sessions = data.sessions.map((s) => {
      const q = [...approvals.values()].find((a) => a.sessionId === s.id);
      const run = running(s.id);
      return { ...s, state: q ? 'waiting' : run ? 'working' : s.state, question: q ? publicApproval(q) : null, run: run?.id || null };
    }).sort((a, b) => b.at - a.at);
    return { ...data, sessions, away: away(), at: Date.now() };
  }

  async function chat({ machine, file, limit = 160 }) {
    const n = Math.min(Math.max(Number(limit) || 160, 1), 160);
    const h = hosts().find((x) => x.name === machine);
    if (h) {
      if (!/^[A-Za-z]:\\[^"<>|?*]+\.jsonl$/.test(file || '')) throw new Failure(409, 'bad file');
      const { data } = await ssh(h, 'transcript.mjs', [file, String(n)]);
      if (!data) throw new Failure(409, 'Could not read it');
      return data;
    }
    const real = path.resolve(String(file || ''));
    const roots = [path.join(home, '.claude', 'projects'), path.join(home, '.codex', 'sessions')];
    if (!real.endsWith('.jsonl') || !roots.some((r) => real.startsWith(r + path.sep)) || !fs.existsSync(real)) throw new Failure(409, 'not an agent chat');
    const { state, mtime } = follow(real);
    const messages = state.rows.slice(-n).map((r) => (r.role === 'tool'
      ? { id: r.id, role: 'tool', text: `${r.name} ${r.text}`.trim(), at: r.at, tool: { name: r.name, summary: r.text, status: r.status, output: r.output?.slice(0, 400) } }
      : { id: r.id, role: r.role === 'you' ? 'user' : 'assistant', text: r.text, at: r.at }));
    const last = state.rows.at(-1);
    // A tool still running with nothing after it, and a quiet file: it is probably asking.
    const pending = last?.role === 'tool' && last.status === 'running' && Date.now() - mtime > 20_000 ? { kind: 'tool', name: last.name, summary: last.text } : null;
    return { messages, pending };
  }

  const push = (r, item) => emit({ type: 'run', run: r.id, sessionId: r.sessionId, item });

  async function send({ machine, tool, id, cwd, text }) {
    text = String(text || '').trim();
    if (!text) throw new Failure(409, 'Say something first');
    if (hosts().some((h) => h.name === machine)) throw new Failure(409, `Talking to ${machine} agents from the phone isn't set up yet. You can read them.`);
    const folder = cwd && fs.existsSync(cwd) ? cwd : home;
    if (id && running(id)) throw new Failure(409, 'It is still answering. Wait a moment.');
    let kind, argv;
    if (tool === 'Claude Code') (kind = 'claude'), (argv = ['-p', text, '--output-format', 'stream-json', '--verbose', ...(id ? ['--resume', id] : [])]);
    else if (tool === 'Codex' || tool === 'Codex bot') {
      kind = 'codex';
      const sandbox = ['-c', 'sandbox_mode="workspace-write"'];
      argv = id ? ['exec', 'resume', '--json', '--skip-git-repo-check', ...sandbox, id, text] : ['exec', '--json', '--skip-git-repo-check', ...sandbox, text];
    } else throw new Failure(409, `Sending to ${tool} isn't possible yet. Claude Code and Codex work.`);
    const command = (await import('./ways.mjs')).finder({ home, env, bins })(kind);
    if (!command) throw new Failure(409, `${kind} was not found on this Mac.`);

    const r = { id: randomUUID().slice(0, 8), sessionId: id || null, done: false };
    runs.set(r.id, r);
    const child = browserSpawn(/* Crew Browser */ () => r.sessionId, command, argv, {
      cwd: folder,
      // CREW_RUN tells the permission hook that this run was started from a device.
      env: { ...env, CREW_RUN: r.id, PATH: `${path.dirname(process.execPath)}:${path.dirname(command)}:${env.PATH || ''}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    r.child = child;
    push(r, { kind: 'you', text });
    let buf = '', err = '', said = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        const ev = parseLine(tool, buf.slice(0, i).trim());
        if (!ev) continue;
        r.sessionId ||= ev.sessionId || null;
        said ||= ev.kind === 'done';
        if (ev.kind !== 'start') push(r, ev);
      }
      if (buf.length > LINE) buf = '';
    });
    child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    const end = (error) => {
      if (r.done) return;
      r.done = true;
      if (error && !said) push(r, { kind: 'done', error });
      emit({ type: 'run-end', run: r.id, sessionId: r.sessionId });
      cache = null;
      setTimeout(() => runs.delete(r.id), 10 * 60_000).unref();
    };
    child.on('close', (code) => end(code === 0 ? null : err.trim().split('\n').pop() || `stopped (${code ?? 'signal'})`));
    child.on('error', (e) => end(e.message));
    emit({ type: 'run-start', run: r.id, sessionId: r.sessionId, tool });
    cache = null;
    return { ok: true, run: r.id, sessionId: r.sessionId };
  }

  /** The permission hook asks here and waits. {behavior: null} means: show the normal prompt. */
  function request(b, signal) {
    if (!away() && !b?.deck_run) return Promise.resolve({ behavior: null });
    return new Promise((resolve) => {
      const toolName = String(b.tool_name || '');
      const a = {
        id: randomUUID().slice(0, 10), at: Date.now(), toolName, input: b.tool_input || {}, sessionId: b.session_id || null,
        project: path.basename(b.cwd || ''), fromPhone: !!b.deck_run, view: describe(toolName, b.tool_input, b.cwd),
      };
      const gone = () => a.finish({ behavior: null });
      const timer = setTimeout(gone, askMs);
      a.finish = (decision) => {
        if (!approvals.delete(a.id)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', gone);
        emit({ type: 'approval-done', id: a.id, decision: decision.behavior || 'timeout' });
        resolve(decision);
      };
      signal?.addEventListener('abort', gone);
      approvals.set(a.id, a);
      emit({ type: 'approval', approval: publicApproval(a) });
    });
  }

  return {
    agents,
    // Chats older than the 14-day window: read only when asked (GET /v1/state/older).
    async older() {
      name ||= (await import('./config.mjs')).computerName();
      const found = await scan.older(40);
      return { sessions: found.map((s) => ({ ...s, machine: name })) };
    },
    chat,
    send,
    async stop({ run }) {
      const r = runs.get(run);
      if (r && !r.done) r.child.kill('SIGINT');
      return { ok: true };
    },
    async answer({ id, behavior, message, answers }) {
      const a = approvals.get(id);
      if (!a) throw new Failure(409, 'Already answered');
      if (behavior === 'allow') {
        if (toApproval(publicApproval(a), { tidy: String }).truncated) throw new Failure(400, 'This request cannot be allowed. Decline it and ask for smaller steps.');
        const d = { behavior: 'allow' };
        if (a.toolName === 'AskUserQuestion') d.updatedInput = { ...a.input, answers: answers || {} };
        else if (a.toolName === 'ExitPlanMode') d.updatedInput = a.input;
        a.finish(d);
      } else a.finish({ behavior: 'deny', message: message || 'Not now (answered from the phone).' });
      return { ok: true };
    },
    async away({ on }) {
      if (on) fs.writeFileSync(awayFile, String(Date.now()), { mode: 0o600 });
      else fs.rmSync(awayFile, { force: true });
      emit({ type: 'away', away: !!on });
      return { away: !!on };
    },
    events(onEvent) {
      listeners.add(onEvent);
      onEvent({ type: 'hello', approvals: [...approvals.values()].map(publicApproval), away: away() });
      return () => listeners.delete(onEvent);
    },
    request,
    close() {
      for (const a of [...approvals.values()]) a.finish({ behavior: null });
      follow = createFollower(2);
    },
  };
}
