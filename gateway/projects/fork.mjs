// A second chat that starts where another one stands (or stood). Only the tools' own ways: Claude Code's
// `--fork-session` (with `--resume-session-at` for a point in the middle) and Codex's `thread/fork`. The
// original is only read. Neither way asks a model, so it costs nothing.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Failure } from '../errors.mjs';

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.text || '')).filter(Boolean).join('\n') : '');

async function records(file, each) {
  for await (const line of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) {
    if (!/"(user|assistant|response_item|event_msg)"/.test(line)) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (each(r) === false) return;
  }
}

const nothingBefore = () => new Failure(409, 'There is nothing to keep before that message. Start a new chat instead.');
const unknown = () => new Failure(404, 'That message is not in this chat any more.');

/** The assistant record Claude Code can go back to for a row of the chat (`you` uuid, `uuid:part`, tool id). */
export async function claudePoint(file, messageId) {
  const id = String(messageId).replace(/:\d+$/, '');
  let last = null;
  let found = false;
  await records(file, (r) => {
    if (r.isSidechain) return;
    const parts = Array.isArray(r.message?.content) ? r.message.content : [];
    const said = r.type === 'assistant' && parts.some((p) => p.type === 'text' && p.text?.trim());
    if (r.uuid === id || parts.some((p) => p.type === 'tool_use' && p.id === id)) {
      if (said && r.uuid === id) last = r.uuid;
      found = true;
      return false;
    }
    if (said) last = r.uuid;
  });
  if (!found) throw unknown();
  if (!last) throw nothingBefore();
  return last;
}

/** -> {lastTurnId, cutAt}: the last finished turn to keep. Without a message: every finished one. */
export async function codexPoint(file, messageId) {
  const turns = []; // {id, end}
  let hit = null;
  await records(file, (r) => {
    const p = r.payload || {};
    const at = Date.parse(r.timestamp) || 0;
    if (r.type === 'event_msg' && p.type === 'task_started') turns.push({ id: p.turn_id, end: null });
    const turn = turns.at(-1);
    if (!turn) return;
    if (r.type === 'event_msg' && (p.type === 'task_complete' || p.type === 'turn_aborted')) turn.end = at;
    const key = p.call_id || p.id || (p.type === 'message' ? `m${at}:${textOf(p.content).trim().length}` : '');
    if (messageId && !hit && key === messageId) hit = { index: turns.length - 1, mine: p.role === 'user' };
  });
  if (messageId && !hit) throw unknown();
  // From your own message: everything before it. From an answer or a step: its turn too.
  let index = hit ? (hit.mine ? hit.index - 1 : hit.index) : turns.length - 1;
  while (index >= 0 && !turns[index].end) index--;
  if (index < 0) throw nothingBefore();
  return { lastTurnId: turns[index].id, cutAt: turns[index].end };
}

function claude({ cli, sessionId, cwd, env, at, timeout = 60_000 }) {
  // `/context` is answered by Claude Code itself: the fork is written and no model is asked.
  const args = [...cli.pre, '-p', '/context', '--output-format', 'json', '--resume', sessionId, '--fork-session', ...(at ? ['--resume-session-at', at] : [])];
  return new Promise((resolve, reject) => {
    const child = execFile(cli.cmd, args, { cwd, env, timeout, maxBuffer: 8 << 20, windowsHide: true }, (error, out) => {
      try {
        const all = JSON.parse(out);
        const r = Array.isArray(all) ? all.findLast((x) => x.type === 'result') : all;
        if (!r.is_error && r.session_id && r.session_id !== sessionId) return resolve(r.session_id);
      } catch {}
      reject(new Failure(502, 'Claude Code could not make the copy of this chat.'));
    });
    child.stdin?.end();
  });
}

function codex({ cli, sessionId, env, lastTurnId, timeout = 30_000 }) {
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Failure(502, 'Codex could not make the copy of this chat.'));
    let child;
    try {
      child = spawn(cli.cmd, [...cli.pre, 'app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch {
      return failed();
    }
    const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
    let buf = '';
    let made = null;
    const timer = setTimeout(() => child.kill(), timeout);
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8').on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        let m;
        try {
          m = JSON.parse(buf.slice(0, i));
        } catch {
          continue;
        }
        if (m.id === 1) {
          send({ method: 'initialized' });
          send({ id: 2, method: 'thread/fork', params: { threadId: sessionId, excludeTurns: true, ...(lastTurnId ? { lastTurnId } : {}) } });
        }
        if (m.id === 2) {
          made = m.result?.thread?.id ?? null;
          child.kill();
        }
      }
    });
    child.once('error', () => {});
    child.once('close', () => (clearTimeout(timer), made ? resolve(made) : failed()));
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'crew', title: 'Crew', version: '1.0.0' } } });
  });
}

/** -> {sessionId, cutAt?}. `cli` as resolveCli gives it; `env` with the chat's account. */
export async function forkSession({ harness, cli, sessionId, cwd, env, file, messageId }) {
  if (harness === 'claude') return { sessionId: await claude({ cli, sessionId, cwd, env, at: messageId ? await claudePoint(file, messageId) : null }) };
  const point = await codexPoint(file, messageId);
  return { sessionId: await codex({ cli, sessionId, env, lastTurnId: point.lastTurnId }), cutAt: point.cutAt };
}

// Which chats are forks: <data>/forks.json, new session id -> {from, file, cutAt, title}.
const cache = new Map();
export function readForks(dir) {
  const file = path.join(dir, 'forks.json');
  try {
    const at = fs.statSync(file).mtimeMs;
    if (cache.get(file)?.at !== at) cache.set(file, { at, value: JSON.parse(fs.readFileSync(file, 'utf8')) });
    return cache.get(file).value;
  } catch {
    return {};
  }
}
export function noteFork(dir, sessionId, fields) {
  const all = { ...readForks(dir), [sessionId]: fields };
  for (const k of Object.keys(all).slice(0, -200)) delete all[k];
  const file = path.join(dir, 'forks.json');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(all), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  cache.delete(file);
}
