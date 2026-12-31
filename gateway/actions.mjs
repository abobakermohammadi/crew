// What a client can do to an agent: read its chat, send, answer, stop, switch away mode.
import crypto from 'node:crypto';
import { Failure } from './errors.mjs';
import { oneLine } from './text.mjs';
import { decode } from './attach.mjs';
import * as running from './projects/running.mjs';
import { createQueue } from './queue.mjs';

export const MAX_TEXT = 8000;
const DAY = 24 * 3600_000;

export const openOnMac = () => new Failure(409, 'This chat is open on your Mac.', { code: 'open_on_mac' });

export function createActions({ ownerMessages, state, deck, orca, remotes, extras, openChats, attachments, phone, codex, dir, queueTimings, checkpoint, atLimit }) {
  const sends = new Map(); // requestId -> {at, key, promise}
  // What we ourselves turned speech or another agent's words into, so Chief is told honestly.
  const heard = new Set();
  const handed = new Set();
  const remember = (set, text) => {
    set.add(text.trim());
    if (set.size > 50) set.delete(set.values().next().value);
  };

  async function find(id) {
    await state.current();
    const info = typeof id === 'string' ? state.info(id) : null;
    if (!info) throw new Failure(404, 'That agent is not there any more.');
    return { info, agent: state.agent(id) };
  }

  // Chats on this Mac that run through a CLI: a message can wait for their answer to end. Orca, another
  // computer and Chief keep their own order.
  const queueable = (info, agent) => !agent.parentId && !agent.openOnMac && !info.orcaId &&
    (info.source === 'opencode' || (info.source === 'deck' && !!info.local && /^(Claude Code|Codex)/.test(info.tool)));
  const isCodex = (info) => info.source === 'deck' && !!info.local && /^Codex/.test(info.tool);
  async function busy(info, agent) {
    return agent.state === 'working' || !!info.run || running.has(info.sessionId) || !!phone?.busy(info.sessionId) || !!codex?.busy(info.sessionId) || !!(await extras().projects?.busy?.(info.sessionId));
  }
  /** Ends the answer that is running, where it is Crew's to end. */
  async function stopTurn(info) {
    if (phone?.stop(info.sessionId) || codex?.stop(info.sessionId)) return true;
    const ended = running.stop(info.sessionId);
    if (ended) {
      if ((await ended) === false) throw new Failure(409, 'Windows did not let Crew stop it. Close it in Task Manager, or restart the PC.');
      return true;
    }
    if (!info.run) return false;
    state.stoppedRun(info.run);
    await deck.stop({ run: info.run });
    return true;
  }
  async function interruptTurn(info) {
    if (!(await stopTurn(info))) throw new Failure(409, 'This answer cannot be stopped from here. Let it wait instead.');
    for (let i = 0; running.has(info.sessionId) || phone?.busy(info.sessionId) || codex?.busy(info.sessionId) || (await extras().projects?.busy?.(info.sessionId)); i++) {
      if (i === 50) throw new Failure(409, 'It is still answering. Wait a moment.');
      await new Promise((r) => setTimeout(r, 200));
    }
    state.refresh();
  }
  const withFiles = (text, files) => files.length ? `${text}\n\nAttached files (open them):\n${files.map(f => f.path).join('\n')}` : text;
  const starting = new Set(); // direct sends, including time spent taking the checkpoint
  const queue = createQueue({
    dir, ...queueTimings,
    onChange: () => state.changed(true),
    async ready(id) {
      await state.current();
      const info = state.info(id);
      if (!info) return null;
      const agent = state.agent(id);
      return !starting.has(id) && queueable(info, agent) && !(await busy(info, agent)) && !(await atLimit?.(id));
    },
    async deliver(item, immediate) {
      const { agent: id, text, id: requestId, from, files = [] } = item;
      if (starting.has(id)) throw new Failure(409, 'It is still answering. The message will wait.');
      if (immediate) {
        const { info, agent } = await find(id);
        if (!queueable(info, agent) || !agent.canSend) throw new Failure(409, 'This chat cannot take that message right now.');
        if (await busy(info, agent)) {
          if (immediate.interrupt && agent.canStop) await interruptTurn(info);
          else if (agent.canSteer && codex?.busy(info.sessionId)) {
            if (files.length || from.voice || from.forwarded) ownerMessages.exclude(text);
            if (await codex.steer(info.sessionId, withFiles(text, files))) return;
            throw new Failure(409, 'It is still answering. The message will wait.');
          } else if (!agent.canSteer || !phone?.busy(info.sessionId)) {
            throw new Failure(409, 'It is still answering. The message will wait.');
          }
        }
      }
      return deliver(id, text, requestId, from, [], files);
    },
  });

  async function deliverOrQueue(id, text, requestId, from, incoming, { steer, interrupt, emptyCaption } = {}) {
    await state.current();
    await state.orcaReady();
    const { info, agent } = await find(id);
    if (queue.knows(requestId)) return { ok: true, queued: queue.waiting(requestId, id) };
    const wait = () => {
      queue.add({ id: requestId, agent: id, text, from, emptyCaption, files: attachments.save(requestId, incoming) });
      return { ok: true, queued: true };
    };
    if (!queueable(info, agent)) return deliver(id, text, requestId, from, incoming);
    const claimed = () => starting.has(id) || queue.inFlight(id);
    if (claimed()) return wait();
    // Into the running turn, where the process Crew keeps can take it.
    if (steer && phone?.busy(info.sessionId)) {
      await deliver(id, text, requestId, from, incoming);
      return { ok: true, steered: true };
    }
    if (steer && !incoming.length && codex?.busy(info.sessionId) && await codex.steer(info.sessionId, text)) return { ok: true, steered: true };
    const active = await busy(info, agent);
    if (claimed() || (active ? !interrupt || !agent.canStop : queue.has(id))) return wait();
    starting.add(id);
    try {
      if (interrupt && active) {
        await interruptTurn(info);
        await deliver(id, text, requestId, from, incoming);
        return { ok: true, interrupted: true };
      }
      return await deliver(id, text, requestId, from, incoming);
    } catch (e) {
      // It began answering between the look and the send.
      if (!interrupt && e.status === 409 && /still answering/i.test(e.message)) return wait();
      throw e;
    } finally {
      starting.delete(id);
    }
  }

  async function deliver(id, text, requestId, from, incoming, saved) {
    await state.current();
    await state.orcaReady();
    const { info, agent } = await find(id);
    if (agent.parentId) throw new Failure(409, 'This is a worker. Talk to its lead instead.');
    if (!agent.canSend) throw new Failure(409, info.run ? 'It is still answering. Wait a moment.' : 'This agent cannot be messaged from here.');
    const orcaId = info.orcaId ?? (info.source === 'orca' ? info.sessionId : null);
    if (saved && !queueable(info, agent)) throw new Failure(409, 'This chat cannot take that message right now.');
    if (incoming.length && (info.source === 'remote' || info.source === 'chief' || info.tool === 'Antigravity')) {
      throw new Failure(409, 'This agent cannot take attachments from here.');
    }
    if (info.source !== 'chief' && (from.voice || from.forwarded || heard.has(text) || handed.has(text) || incoming.length || saved?.length))
      ownerMessages.exclude(text);
    const files = saved ?? attachments.save(requestId, incoming);
    // The files as they are before this turn, so it can be undone (git projects on this Mac).
    if (info.local && info.cwd && !agent.openOnMac && info.source !== 'chief') {
      await checkpoint?.({ agent: id, cwd: info.cwd, text, done: async () => (await state.current(), !(await busy(state.info(id) ?? info, state.agent(id) ?? agent))) });
    }
    try {
      if (info.source === 'chief') {
        const voice = from.voice || heard.has(text);
        const forwarded = from.forwarded || handed.has(text);
        await extras().chief.send({ text, requestId, ...(voice ? { voice } : {}), ...(forwarded ? { forwarded } : {}) });
        state.changed();
      } else if (info.source === 'remote') {
        await remotes.send(info.machine, info.sessionId, text, requestId);
      } else if (orcaId) {
        // Orca runs on the normal login: a chat that has another account must not go there.
        if (await extras().projects?.accountOf?.({ sessionId: info.sessionId, tool: info.tool })) {
          throw new Failure(409, 'This chat has its own account, but it is open in Orca. Close it there first.');
        }
        await orca.send(orcaId, withFiles(text, files));
        state.refresh({ orca: true });
      } else {
        // Looked at again at the moment of sending: the window may have been opened since the list was made.
        if (info.local && info.tool === 'Claude Code' && !info.run && (await openChats?.read(true))?.has(info.sessionId)) {
          phone?.close(info.sessionId); // one writer: the window has it now
          state.refresh();
          throw openOnMac();
        }
        // The CLIs get the text as an argument, where a leading "-" reads as an option.
        // A zero-width space survives trim() and changes nothing visible.
        const whole = withFiles(text, files);
        const safe = whole.startsWith('-') ? `\u200B${whole}` : whole;
        // A session with a chosen model or effort is resumed here; every other one goes through Phone Deck.
        // Exactly one of the two sends it: an error from either is returned, never tried the other way.
        // A chat that is also in the Claude app has one writer: the process Crew keeps for it.
        if (['on', 'away'].includes(agent.claudeApp) && await phone?.send({ sessionId: info.sessionId, cwd: info.cwd, text: safe, files })) {
          state.refresh();
        } else if (!files.length && isCodex(info) && await codex?.send({ sessionId: info.sessionId, cwd: info.cwd, text: safe })) {
          // A Codex turn over its app server, so it can be steered (codexturns.mjs).
          state.refresh();
        } else if (await extras().projects?.send?.({ sessionId: info.sessionId, tool: info.tool, cwd: info.cwd, text: safe, ...(files.length ? { files } : {}) })) {
          state.refresh();
        } else {
          if (info.source === 'opencode') throw new Failure(409, 'OpenCode is not available.');
          const r = await deck.send({ machine: info.machine, tool: info.tool, id: info.sessionId, cwd: info.cwd, text: safe, title: info.title });
          state.startedRun(r.run);
          state.refresh();
        }
      }
    } catch (e) {
      if (e.ambiguous) throw new Failure(504, 'Not sure it arrived. Check the chat.', { ambiguous: true });
      throw e;
    }
    return { ok: true };
  }

  function send({ agent, text, requestId, voice, forwarded, steer, interrupt, attachments: attached }) {
    if (typeof requestId !== 'string' || !/^[\w-]{8,64}$/.test(requestId)) throw new Failure(400, 'A request id is needed.');
    const incoming = decode(attached);
    if (typeof text !== 'string' || (!text.trim() && !incoming.length)) throw new Failure(400, 'Say something first.');
    const emptyCaption = !text.trim();
    text = text.trim() || 'Look at the attached files.';
    if (text.length > MAX_TEXT) throw new Failure(413, 'That message is too long.');
    if (text.includes('\0')) throw new Failure(400, 'That message has characters that cannot be sent.');

    const now = Date.now();
    for (const [k, v] of sends) if (now - v.at > DAY || sends.size > 2000) sends.delete(k);
    const key = crypto.createHash('sha256').update(JSON.stringify([agent, text, incoming.map((f) => crypto.createHash('sha256').update(f.data).digest('base64url'))])).digest('base64url');
    const old = sends.get(requestId);
    if (old) {
      if (old.key !== key) throw new Failure(409, 'That request id was already used for another message.');
      return old.promise.then(result => result.queued ? { ...result, queued: queue.waiting(requestId, agent) } : result);
    }
    const entry = { at: now, key, promise: deliverOrQueue(agent, text, requestId, { voice: voice === true, forwarded: forwarded === true }, incoming, { steer: steer === true, interrupt: interrupt === true, emptyCaption }) };
    sends.set(requestId, entry);
    // A clear refusal may be retried; if it might have gone out, the same id must never send again.
    entry.promise.catch((e) => !e.ambiguous && sends.get(requestId) === entry && sends.delete(requestId));
    return entry.promise;
  }

  return {
    send,
    // Ahead of whatever waits: "go on" after a limit (limithold.mjs).
    goOn: (agent, text, requestId) => deliver(agent, text, requestId, {}, []),
    queue,
    ownerMessages: ownerMessages.read,
    heard: (text) => text && remember(heard, text),
    handed: (text) => text && remember(handed, text),
    async answer({ approval, behavior, answers }) {
      if (typeof approval !== 'string' || !approval) throw new Failure(400, 'Which approval?');
      if (behavior !== 'allow' && behavior !== 'deny') throw new Failure(400, 'Answer with allow or deny.');
      const valid = answers === undefined || (answers && typeof answers === 'object' && !Array.isArray(answers));
      if (!valid) throw new Failure(400, 'Those answers are not in the right shape.');
      try {
        await deck.answer({ id: approval, behavior, answers });
      } catch (e) {
        if (e.status === 409) state.answered(approval);
        throw e;
      }
      state.answered(approval);
      return { ok: true };
    },
    async stop({ agent }) {
      const { info, agent: a } = await find(agent);
      if (info.source === 'chief') return extras().chief.stop();
      if (!a.canStop || !(await stopTurn(info))) throw new Failure(409, 'Only runs started from Crew can be stopped.');
      state.refresh();
      return { ok: true };
    },
    async away({ on }) {
      if (typeof on !== 'boolean') throw new Failure(400, 'Say on or off.');
      const r = await deck.away({ on });
      state.setAway(!!r.away);
      return { away: !!r.away };
    },
    findAgent: async (id) => (await find(id)).agent,
    title: (a) => oneLine(`${a.project} ${a.title}`).slice(0, 60),
  };
}
