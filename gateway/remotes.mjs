// Other machines (Windows) connect OUT to us. Everything they say is untrusted: see docs/MACHINE.md.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { Failure } from './errors.mjs';
import { cleanHealth } from './health.mjs';
import { cleanUsage } from './usage.mjs';
import { baseName, cut, oneLine, plain } from './text.mjs';

const OFFLINE = 75_000;
const REMEMBERED = 7 * 24 * 3600_000; // how long an offline computer's last chats stay
const ID = /^(?!-)[A-Za-z0-9_.:-]{1,128}$/;
const NAME = /^[A-Za-z0-9 ._'-]{1,40}$/;
const STATES = new Set(['working', 'waiting', 'done', 'idle', 'failed']);
const str = (v, n) => (typeof v === 'string' ? cut(oneLine(plain(v.slice(0, 4 * n))), n) : '');

export function createRemotes({ localName, tidy, file, chatMs = 8000, sendMs = 12_000, offlineMs = OFFLINE }) {
  const machines = new Map(); // name -> {platform, sessions, at, queue, waiter}
  const pending = new Map(); // command id -> {name, resolve, delivered}
  let changed = () => {};
  let kept = { at: 0, text: '' };

  // What each computer last said, so its chats are still listed after a restart while it is off.
  try {
    for (const [name, m] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) {
      if (NAME.test(name) && machines.size < 4 && Date.now() - m.at < REMEMBERED) machines.set(name, { platform: m.platform, sessions: m.sessions, at: m.at, queue: [], waiter: null });
    }
  } catch {}
  function keep() {
    if (!file || Date.now() - kept.at < 60_000) return;
    const all = Object.fromEntries([...machines].map(([name, m]) => [name, { platform: m.platform, sessions: m.sessions, at: m.at }]));
    kept = { at: Date.now(), text: JSON.stringify(all) };
    try {
      fs.writeFileSync(`${file}.tmp`, kept.text, { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    } catch {}
  }

  function machine(name) {
    if (typeof name === 'string' && name.toLowerCase() === localName().toLowerCase()) throw new Failure(409, 'That name belongs to this Mac.');
    if (typeof name !== 'string' || !NAME.test(name) || !name.trim()) throw new Failure(400, 'That machine name is not usable.');
    let m = machines.get(name);
    if (!m) {
      if (machines.size >= 4) throw new Failure(429, 'Too many machines.');
      machines.set(name, (m = { platform: 'windows', sessions: [], at: 0, queue: [], waiter: null }));
    }
    return m;
  }

  // Only the fields of the protocol, each checked. No paths are taken from a machine.
  function session(s) {
    if (!s || typeof s !== 'object' || !ID.test(s.id)) return null;
    return {
      id: s.id,
      tool: str(s.tool, 40) || 'Agent',
      title: str(s.title, 100),
      doing: str(s.doing, 200),
      project: baseName(str(s.project, 60)) || 'no folder',
      state: STATES.has(s.state) ? s.state : 'idle',
      at: Math.min(Math.max(Math.round(Number(s.at)) || 0, 0), Date.now() + 60_000),
      canSend: s.canSend === true,
      parent: typeof s.parent === 'string' && ID.test(s.parent) && s.parent !== s.id ? s.parent : null,
      model: str(s.model, 40),
      ...(s.mode === 'full' ? { mode: 'full' } : {}),
    };
  }

  function command(name, fields, ms, tell) {
    const m = machines.get(name);
    if (!m || Date.now() - m.at > offlineMs) return Promise.reject(new Failure(502, `${name} is not connected.`));
    if (m.queue.length >= 20) return Promise.reject(new Failure(429, `${name} is busy.`));
    const id = `c-${crypto.randomBytes(12).toString('base64url')}`;
    return new Promise((resolve, reject) => {
      const entry = { name, delivered: false, tell };
      const timer = setTimeout(() => {
        pending.delete(id);
        m.queue = m.queue.filter((c) => c.id !== id); // never handed out later
        reject(new Failure(504, `${name} did not answer.`, { ambiguous: entry.delivered }));
      }, ms);
      entry.resolve = (body) => {
        clearTimeout(timer);
        pending.delete(id);
        if (body.ok === true) return resolve(body);
        reject(new Failure(409, str(body.error, 200) ? tidy(str(body.error, 200)) : `${name} could not do that.`, { ambiguous: body.ambiguous === true }));
      };
      pending.set(id, entry);
      m.queue.push({ id, ...fields });
      m.waiter?.();
    });
  }

  function message(x, i) {
    if (!x || !['you', 'agent', 'tool'].includes(x.role)) return null;
    const out = { id: typeof x.id === 'string' && ID.test(x.id) ? x.id : `m${i}`, role: x.role, text: typeof x.text === 'string' ? x.text.slice(0, 8000) : '' };
    if (Number.isSafeInteger(x.at) && x.at > 0) out.at = x.at;
    if (x.role !== 'tool') return out;
    out.status = ['running', 'ok', 'error'].includes(x.status) ? x.status : 'ok';
    if (typeof x.name === 'string') out.name = x.name.slice(0, 80);
    if (typeof x.output === 'string') out.output = x.output.slice(0, 8000);
    if (Array.isArray(x.diff)) {
      out.diff = x.diff.slice(0, 60).filter((d) => d && ['+', '-', ' '].includes(d.sign)).map((d) => ({ sign: d.sign, text: String(d.text ?? '').slice(0, 400) }));
    }
    return out;
  }

  return {
    onChange: (fn) => (changed = fn),
    screens: () => [...machines].map(([machine, m]) => ({
      machine, connected: Date.now() - m.at < offlineMs, view: !!m.screen, control: m.screen === 'control',
    })),
    report({ name, platform, sessions, health, usage, screen }) {
      const m = machine(name);
      m.screen = ['view', 'control'].includes(screen) ? screen : null;
      m.platform = str(platform, 20) || 'windows';
      m.sessions = (Array.isArray(sessions) ? sessions : []).slice(0, 100).map(session).filter(Boolean);
      m.at = Date.now();
      if (health !== undefined) m.health = { at: Date.now(), value: cleanHealth(health) };
      if (usage !== undefined) m.usage = { ...m.usage, ...cleanUsage(usage) };
      keep();
      changed();
      return m;
    },
    async commands(name, wait, signal) {
      const m = machine(name);
      m.at = Date.now();
      if (!m.queue.length && wait > 0) {
        m.waiter?.(); // one poll at a time
        await new Promise((resolve) => {
          const done = () => {
            clearTimeout(timer);
            if (m.waiter === done) m.waiter = null;
            signal?.removeEventListener('abort', done);
            resolve();
          };
          const timer = setTimeout(done, wait);
          m.waiter = done;
          signal?.addEventListener('abort', done);
        });
      }
      if (signal?.aborted) return { commands: [] };
      m.at = Date.now();
      const commands = m.queue.splice(0);
      for (const c of commands) {
        const p = pending.get(c.id);
        if (p) p.delivered = true;
      }
      return { commands };
    },
    result(body) {
      const p = typeof body.id === 'string' ? pending.get(body.id) : null;
      if (!p || p.name !== body.name || !p.delivered) throw new Failure(404, 'Nothing was waiting for that.');
      p.resolve(body);
      return { ok: true };
    },
    async chat(name, id, limit) {
      const r = await command(name, { type: 'chat', session: id, limit }, chatMs);
      const live = r.live && typeof r.live === 'object' ? {
        verb: str(r.live.verb, 30) || 'Working',
        startedAt: Math.round(Number(r.live.startedAt)) || Date.now(),
        ...(Number(r.live.tokens) > 0 ? { tokens: Math.round(Number(r.live.tokens)) } : {}),
        ...(str(r.live.model, 40) ? { model: str(r.live.model, 40) } : {}),
        ...(Number(r.live.queued) > 0 ? { queued: Math.round(Number(r.live.queued)) } : {}),
      } : null;
      return { rows: (Array.isArray(r.messages) ? r.messages : []).slice(-limit).map(message).filter(Boolean), live };
    },
    send: (name, id, text, requestId) => command(name, { type: 'send', session: id, text, requestId }, sendMs),
    /** Another part's command (projects). Its own fixed list of commands, never a shell line. */
    run: (name, type, fields, ms = sendMs, tell) => command(name, { ...fields, type }, ms, tell),
    /** A step of a long command, as it happens. */
    progress({ name, id, text, status }) {
      const p = typeof id === 'string' ? pending.get(id) : null;
      if (!p || p.name !== name || !p.delivered) throw new Failure(404, 'Nothing was waiting for that.');
      p.tell?.({ text: tidy(str(text, 200)), status: status === 'error' ? 'error' : 'ok' });
      return { ok: true };
    },
    /** Token counts the machines have sent: [{name, usage}]. */
    usage: () => [...machines].filter(([, m]) => m.usage).map(([name, m]) => ({ name, usage: m.usage })),
    /** What connected machines last said about themselves. */
    health: () => [...machines].flatMap(([name, m]) => (m.health?.value && Date.now() - m.at < offlineMs
      ? [{ name, platform: m.platform, at: m.health.at, ...m.health.value }] : [])),
    /** [{name, connected, sessions}] */
    list: () => [...machines].map(([name, m]) => {
      const connected = Date.now() - m.at < offlineMs;
      // Offline: its last known chats, with the time it was last seen.
      const sessions = connected || Date.now() - m.at < REMEMBERED ? m.sessions : [];
      return { name, platform: m.platform, connected, seenAt: m.at, sessions };
    }),
  };
}
