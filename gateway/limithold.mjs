// A turn that stopped at an account's limit. Read from the end of the chat's own file. The owner chooses: go on
// with another account, or go on by itself when the limit resets (kept over a restart, sent at most once, can
// be taken back). Nothing switches by itself; waiting messages stay until the chat can take them.
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { tail } from './files.mjs';
import { note } from './struggles.mjs';
import { NO_CREDITS } from './meters.mjs';

const WORDS = 'Go on where you stopped.';
const EVERY = 30_000;
const DAY = 24 * 3600_000;
const LIMIT = new RegExp(`hit your [\\w\\s-]{0,30}limit|usage limit|limit reached|limit\\s*·\\s*resets|${NO_CREDITS.source}`, 'i');
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p?.text || '').join(' ') : '');

/** When it says it resets: an epoch, a clock time, or "in 2 hours 5 minutes". Else nothing. */
export function resetsAt(text, from) {
  const epoch = /\|(\d{10})\b/.exec(text);
  if (epoch) return Number(epoch[1]) * 1000;
  const wait = /(?:try again|resets?) in\s+(?:(\d+)\s*days?)?[\s,]*(?:(\d+)\s*hours?)?[\s,]*(?:(\d+)\s*min)?/i.exec(text);
  if (wait && (wait[1] || wait[2] || wait[3])) return from + ((Number(wait[1]) || 0) * 1440 + (Number(wait[2]) || 0) * 60 + (Number(wait[3]) || 0)) * 60_000;
  const clock = /(?:resets?|try again)(?: at)?\s+(\d{1,2})(?::(\d\d))?\s*(am|pm)?\b/i.exec(text);
  if (!clock || (!clock[2] && !clock[3])) return undefined;
  const at = new Date(from);
  at.setHours(clock[3] ? (Number(clock[1]) % 12) + (clock[3].toLowerCase() === 'pm' ? 12 : 0) : Number(clock[1]), Number(clock[2] || 0), 0, 0);
  return at.getTime() + (at.getTime() <= from ? DAY : 0);
}

/** {at, resumeAt?} when the last thing in the chat's file is a stop at a limit, else null. */
export function stoppedAtLimit(file, bytes = 64 * 1024) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const records = tail(file, stat.size, bytes);
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    if (r.isSidechain) continue;
    const p = r.payload || {};
    let said = null;
    if (r.type === 'assistant') said = r.isApiErrorMessage ? textOf(r.message?.content) : '';
    else if (r.type === 'user' && !r.isMeta) said = '';
    else if (r.type === 'event_msg' && /^(error|stream_error)$/.test(p.type)) said = String(p.message || '');
    else if (r.type === 'event_msg' && p.type === 'task_started') said = '';
    else if (r.type === 'response_item' && p.type === 'message' && /^(user|assistant)$/.test(p.role)) said = '';
    if (said === null) continue;
    if (!LIMIT.test(said)) return null;
    const at = Date.parse(r.timestamp) || Math.round(stat.mtimeMs);
    const resumeAt = resetsAt(said, at);
    const outOfCredits = !resumeAt && NO_CREDITS.test(said);
    return { at, ...(resumeAt ? { resumeAt } : {}), ...(outOfCredits ? { outOfCredits: true } : {}) };
  }
  return null;
}

/**
 * `find(agent)` -> {sessionId, tool: 'claude'|'codex', file} or null. `accounts()` -> the logins list.
 * `pin(tool, account, sessionId)` fixes this chat to an account. `goOn(agent, words, requestId)` sends.
 */
export function createLimitHold({ dir, find, accounts, pin, goOn, everyMs = EVERY, now = Date.now }) {
  const file = path.join(dir, 'holds.json');
  let holds = {}; // agent -> {at (when to go on), stop (the limit it is for), id}
  const noted = new Set();
  try {
    holds = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  let timer = null;
  let working = false;

  function save() {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(holds), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }
  const watch = () => {
    if (timer || !Object.keys(holds).length) return;
    timer = setInterval(() => tick().catch(() => {}), everyMs);
    timer.unref();
  };
  const rest = () => {
    if (Object.keys(holds).length) return;
    clearInterval(timer);
    timer = null;
  };
  const drop = (agent) => {
    delete holds[agent];
    save();
    rest();
  };

  async function limitOf(agent) {
    const chat = await find(agent);
    const stop = chat && stoppedAtLimit(chat.file);
    return stop ? { chat, stop } : null;
  }

  const stopId = (agent, stop) => `limit-${stop.at}-${String(agent).replace(/[^\w-]/g, '').slice(0, 30)}`;
  const resuming = new Set();
  async function tick() {
    if (working) return;
    working = true;
    try {
      for (const [agent, hold] of Object.entries(holds)) {
        if (now() < hold.at) continue;
        const found = await limitOf(agent);
        if (holds[agent] !== hold) continue; // cancelled or replaced during lookup
        // The chat has gone on meanwhile, or is gone for a day: nothing to send.
        if (!found) {
          if ((now() - hold.at > DAY || (await find(agent))) && holds[agent] === hold) drop(agent);
          continue;
        }
        drop(agent); // written down first: sent at most once, whatever happens next
        if (hold.id !== stopId(agent, found.stop)) continue;
        resuming.add(agent);
        try { await goOn(agent, WORDS, hold.id).catch(() => {}); }
        finally { resuming.delete(agent); }
      }
    } finally {
      working = false;
    }
  }
  watch();

  /** The account with most left, of the same tool. */
  async function other(tool) {
    const list = (await accounts().catch(() => null))?.accounts || [];
    const room = list.filter((a) => a.tool === tool && a.signedIn !== false && ['ok', 'low'].includes(a.state))
      .map((a) => ({ id: a.id, label: a.label, left: Math.floor(100 - Math.max(0, ...(a.windows || []).map((w) => w.used))) }));
    return room.sort((a, b) => b.left - a.left)[0];
  }

  return {
    tick,
    /** Waiting messages are not sent into a chat that stands at its limit. */
    async held(agent) {
      const found = await limitOf(agent);
      if (resuming.has(agent) || (found && holds[agent]?.id === stopId(agent, found.stop))) return true;
      return !!found && !(found.stop.resumeAt && found.stop.resumeAt <= now());
    },
    async look(agent) {
      const found = await limitOf(agent);
      if (!found) return { limited: false };
      const { stop, chat } = found;
      const seen = `${agent}:${stop.at}`;
      if (!noted.has(seen)) {
        noted.add(seen);
        if (noted.size > 500) noted.clear();
        note({ kind: 'run', where: 'chat', code: 'limit', ...(chat.tool === 'claude' || chat.tool === 'codex' ? { tool: chat.tool } : {}) });
      }
      const account = await other(chat.tool);
      return {
        limited: true, at: stop.at, ...(stop.resumeAt ? { resumeAt: stop.resumeAt } : {}), ...(stop.outOfCredits ? { outOfCredits: true } : {}), ...(account ? { account } : {}),
        ...(holds[agent]?.id === stopId(agent, stop) ? { goingOnAt: holds[agent].at } : {}),
      };
    },
    async choose({ agent, what, account }) {
      if (what === 'cancel') {
        drop(agent);
        return { ok: true };
      }
      const found = await limitOf(agent);
      if (!found) throw new Failure(409, 'This chat is not stopped at a limit.');
      const { chat, stop } = found;
      const id = stopId(agent, stop);
      if (what === 'wait') {
        if (!stop.resumeAt) throw new Failure(409, 'The tool did not say when the limit resets.');
        // A minute after the reset, so it is really over.
        holds[agent] = { at: Math.max(stop.resumeAt, now()) + 60_000, id };
        save();
        watch();
        return { ok: true, goingOnAt: holds[agent].at };
      }
      if (what !== 'switch') throw new Failure(400, 'Switch, wait or cancel.');
      const best = await other(chat.tool);
      if (!best || best.id !== account) throw new Failure(409, 'That account has no room any more. Look again.');
      drop(agent);
      await pin(chat.tool, account, chat.sessionId);
      await goOn(agent, WORDS, `${id}-switch`);
      return { ok: true };
    },
    close() {
      clearInterval(timer);
      timer = null;
    },
  };
}
