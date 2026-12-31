// Speaking up first, with plain code only: no AI calls here. Limits, quiet hours, never the same thing twice.
import path from 'node:path';
import { clockOf, cut, dayOf, readJson, writeJson } from './util.mjs';

const WAIT = 15 * 60_000;
const BIG = 20 * 60_000;
const MUTE = 7 * 86400_000;
const AWAY = 2 * 3600_000;

export function createProactive({ config, deliver, ideas = () => [], now = Date.now }) {
  const file = path.join(config.dataDir, 'proactive.json');
  const s = { sent: [], seen: {}, muted: {}, wake: [], reminders: [], events: [], told: [], toldDay: '', ownerAt: 0, last: null, ...readJson(file, {}) };
  const agents = new Map(); // id -> {state, since, workingSince, finished}
  const save = () => writeJson(file, s);
  const quiet = (at) => {
    const h = new Date(at).getHours();
    return config.quietFrom > config.quietTo ? h >= config.quietFrom || h < config.quietTo : h >= config.quietFrom && h < config.quietTo;
  };

  /** Returns true if it went out. `asked` = something the owner asked for (a reminder), not counted against the day. */
  async function note({ key, kind, about = '', text, urgent = false, asked = false, actions }) {
    const t = now();
    if (s.seen[key]) return false;
    if (!asked && (s.muted[`${kind}:${about}`] > t || s.muted[`${kind}:`] > t)) return false;
    const awake = urgent && s.wake.some((w) => about.toLowerCase().includes(w));
    if (!asked && quiet(t) && !awake) return false; // not marked as seen, so it can go out in the morning
    s.sent = s.sent.filter((x) => dayOf(x) === dayOf(t));
    if (!asked && s.sent.length >= config.maxNotesPerDay) return false;
    s.seen[key] = t;
    for (const [k, at] of Object.entries(s.seen)) if (t - at > 3 * 86400_000) delete s.seen[k];
    if (!asked) s.sent.push(t);
    s.last = { kind, about };
    save();
    await deliver({ text, actions, kind, urgent });
    return true;
  }

  const record = (type, text) => {
    s.events.push({ at: now(), type, text: cut(text, 140) });
    s.events = s.events.slice(-60);
    save();
  };

  /** The same step over and over: ten changes in half an hour between at most three things. */
  function looping(old, doing, t) {
    if (doing && doing !== old.steps.at(-1)?.doing) old.steps.push({ doing, at: t });
    old.steps = old.steps.filter((x) => t - x.at < 30 * 60_000).slice(-12);
    return old.steps.length >= 10 && new Set(old.steps.map((x) => x.doing)).size <= 3;
  }

  /** An idea he saved that fits what is being built right now. One a day, each idea once ever. */
  async function fitting(a) {
    if (s.toldDay === dayOf(now())) return;
    const word = ` ${a.project.toLowerCase()} `;
    const idea = ideas().find((i) => !s.told.includes(i.key) && ` ${i.fits.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(word));
    if (!idea || !(await note({ key: `idea:${idea.key}`, kind: 'idea', about: a.project, text: `You're on ${a.project} right now, and you have a saved idea for it: ${idea.text}` }))) return;
    s.told = [...s.told, idea.key].slice(-200);
    s.toldDay = dayOf(now());
    save();
  }

  return {
    note,
    record,
    /** Call with each new gateway State. Agent words are only quoted, never acted on. */
    async onState(state) {
      const t = now();
      const present = new Set();
      for (const a of state?.agents || []) {
        if (a.parentId || a.id === 'chief') continue;
        present.add(a.id);
        const name = `${a.project} (${a.tool})`;
        let old = agents.get(a.id);
        if (!old || old.state !== a.state) {
          const finished = !!(old && a.state === 'done' && old.workingSince && t - old.workingSince >= BIG);
          if (finished) record('done', `${name}: ${a.title}`);
          if (old && a.state === 'failed') record('broken', `${name} failed: ${a.title}`);
          old = { state: a.state, since: t, workingSince: a.state === 'working' ? t : null, finished, steps: [] };
          agents.set(a.id, old);
        }
        if (a.state === 'waiting' && t - old.since >= WAIT)
          await note({ key: `wait:${a.id}:${old.since}`, kind: 'waiting', about: a.project, urgent: true, text: `${name} has been waiting on you for ${Math.round((t - old.since) / 60_000)} min.` });
        if (a.state === 'failed' || a.team?.failed >= 3)
          await note({ key: `fail:${a.id}:${old.since}`, kind: 'failed', about: a.project, text: a.state === 'failed' ? `${name} failed.` : `${name}: ${a.team.failed} workers failed. It may be going in circles.` });
        if (a.state === 'working' && looping(old, a.doing, t))
          await note({ key: `loop:${a.id}:${old.since}`, kind: 'loop', about: a.project, text: `${name} keeps repeating the same steps. It may be stuck in a loop.` });
        if (a.state === 'working') await fitting(a);
        if (old.finished) await note({ key: `done:${a.id}:${old.since}`, kind: 'done', about: a.project, text: `${name} finished a long one. Your turn.` });
      }
      for (const id of agents.keys()) if (!present.has(id)) agents.delete(id);
    },
    /** Once per tool and window at 80% used, once when it is out. `next(id)` names who takes over. */
    async onLimits(tools, next) {
      const label = (id) => id[0].toUpperCase() + id.slice(1);
      for (const tool of tools) {
        if (tool.state === 'unknown') continue;
        const windows = (tool.windows || []).filter((w) => w.used >= 80);
        if (tool.state === 'out' && !windows.some((w) => w.used >= 100)) windows.push({ name: 'limit', used: 100 });
        // Back to normal: an end with no reset time may be announced again another day.
        if (tool.state === 'ok') s.told = s.told.filter((k) => !(k.startsWith(`limit:${tool.id}:`) && k.endsWith(':')));
        for (const w of windows) {
          const gone = w.used >= 100;
          const key = `limit:${tool.id}:${w.name}:${gone ? 'out' : 'low'}:${w.resetsAt ? Math.round(w.resetsAt / 600_000) : ''}`;
          if (s.told.includes(key)) continue;
          const other = next(tool.id);
          const back = w.resetsAt ? `${gone ? ', back' : ', resets'} ${clockOf(w.resetsAt, now())}` : '';
          const then = other ? `${other} takes over${gone ? '' : ' when it runs out'}.` : 'Nothing else is free right now.';
          const what = `${label(tool.id)} ${w.name === 'limit' ? '' : `${w.name} `}`;
          const text = gone ? `${what}is out${back}. ${then}` : `${what}is ${Math.round(w.used)}% used${back}. ${then}`;
          if (!(await note({ key, kind: 'limit', about: tool.id, text }))) continue;
          s.told = [...s.told, key].slice(-200);
          save();
        }
      }
    },
    remind(at, text) {
      s.reminders.push({ at, text });
      save();
    },
    wakeFor(name) {
      s.wake = [...new Set([...s.wake, name.toLowerCase().trim()])].slice(-20);
      save();
    },
    less() {
      if (!s.last) return null;
      s.muted[`${s.last.kind}:${s.last.about}`] = now() + MUTE;
      save();
      return s.last;
    },
    /** The "while you were gone" note: done, broken, needs you, one suggestion. */
    gone(state, since = s.ownerAt) {
      const events = s.events.filter((e) => e.at > since);
      const list = (type) => events.filter((e) => e.type === type).map((e) => e.text).slice(-4);
      const waiting = (state?.agents || []).filter((a) => !a.parentId && a.state === 'waiting').map((a) => `${a.project} (${a.tool})`);
      const parts = [
        list('done').length && `Done: ${list('done').join('; ')}.`,
        list('broken').length && `Broken: ${list('broken').join('; ')}.`,
        waiting.length && `Needs you: ${waiting.join(', ')}.`,
        list('learned').length && `Learned: ${list('learned').join('; ')}.`,
      ].filter(Boolean);
      if (!parts.length) return null;
      parts.push(waiting.length ? `I'd start with ${waiting[0]}.` : list('broken').length ? "I'd look at what broke first." : 'Nothing is stuck; good time to start the next thing.');
      return parts.join('\n');
    },
    ownerAt: () => s.ownerAt,
    events: (since) => s.events.filter((e) => e.at > since),
    /** The owner said something. Returns when they were last here, if that was long ago. */
    seenOwner() {
      const away = s.ownerAt && now() - s.ownerAt > AWAY;
      const since = s.ownerAt;
      s.ownerAt = now();
      save();
      return away ? since : null;
    },
    async tick() {
      const due = s.reminders.filter((r) => r.at <= now());
      if (!due.length) return;
      s.reminders = s.reminders.filter((r) => r.at > now());
      save();
      for (const r of due) await note({ key: `remind:${r.at}:${r.text}`, kind: 'reminder', asked: true, text: `Reminder: ${r.text}` });
    },
  };
}
