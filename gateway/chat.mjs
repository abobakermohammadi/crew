// The session screen: rows like the CLI's own, a "still working" line, and a long poll that
// watches the transcript only while somebody is looking.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from './errors.mjs';
import { clip, cut, oneLine, plain, unnote } from './text.mjs';
import { folderOf } from './work.mjs';
import { createFollower } from './transcripts.mjs';
import { openCodeRows } from './opencode.mjs';

const VERBS = ['Cooking', 'Brewing', 'Pondering', 'Noodling', 'Crunching', 'Simmering', 'Tinkering', 'Percolating', 'Churning', 'Wrangling'];
const ORCA_TOOL_STATUS = { completed: 'ok', failed: 'error' };
const SETTLE = 80; // a burst of writes becomes one answer
const hash = (s) => crypto.createHash('sha256').update(s).digest('base64url');
/** A source's own time in ms: milliseconds, seconds or an ISO string. Nothing else counts. */
const when = (v) => {
  const n = typeof v === 'string' ? Date.parse(v) : typeof v === 'number' ? (v < 1e11 ? v * 1000 : v) : 0;
  return n > 0 ? { at: Math.round(n) } : {};
};

/** A free model says nothing at all once its limit is used up; the chat would only spin. */
export function silent(model, last, now) {
  const minutes = Math.floor((now - (last?.at || now)) / 60_000);
  // A command that still runs may take its time.
  if (minutes < 2 || !/free/i.test(model || '') || (last.role === 'tool' && last.status && last.status !== 'ok' && last.status !== 'error')) return null;
  return `Silent for ${minutes} min, its free limit may be used up`;
}

export function createChat({ state, deck, orca, remotes, extras, tidy, home, accountRoots = () => [], pictures, queued = () => [], forkOf = () => null, timings = {} }) {
  const t = { statMs: 2000, pollMs: 2000, orcaMs: 3000, freshMs: 30_000, ...timings };
  let follow = createFollower();
  const roots = [path.join(home, '.claude', 'projects'), path.join(home, '.codex', 'sessions')];

  async function find(id) {
    await state.current();
    const info = typeof id === 'string' ? state.info(id) : null;
    if (!info) throw new Failure(404, 'That agent is not there any more.');
    return { info, agent: state.agent(id) };
  }

  /** The transcript on this Mac, if there is one we may read. */
  function localFile(info) {
    if (info.source === 'orca' || !info.local || !info.file) return null;
    const file = path.resolve(info.file);
    return file.endsWith('.jsonl') && [...roots, ...accountRoots('claude'), ...accountRoots('codex')].some((r) => file.startsWith(r + path.sep)) && fs.existsSync(file) ? file : null;
  }

  async function rows(info, agent, limit) {
    if (info.source === 'opencode') return { rows: openCodeRows(info.file).slice(-limit) };
    const file = localFile(info);
    if (file) {
      const { state: parsed, mtime } = follow(file);
      // Codex keeps a fork's past in the original only: it is shown from there, up to where it was cut.
      const fork = forkOf(info.sessionId);
      const past = fork?.file && parsed.rows.length < limit && fs.existsSync(fork.file) ? follow(fork.file).state.rows.filter((r) => !(r.at > fork.cutAt)) : [];
      // An offset always belongs to the transcript that provided it.
      const original = past.length && localFile({ ...info, file: fork.file });
      const history = past.map(row => row.pictures ? { ...row, pictureFile: original, pictures: original ? row.pictures : undefined } : row);
      return { rows: [...history, ...parsed.rows].slice(-limit), parsed, mtime };
    }
    if (info.source === 'remote') return remotes.chat(info.machine, info.sessionId, limit);
    if (info.source === 'orca') {
      const seen = new Map();
      const out = [];
      for (const e of await orca.read(info.sessionId, limit)) {
        let m = null;
        if (e.kind === 'message' && (e.role === 'user' || e.role === 'assistant')) m = { role: e.role === 'user' ? 'you' : 'agent', text: e.text };
        else if (e.kind === 'tool') m = { role: 'tool', name: e.name, text: '', status: ORCA_TOOL_STATUS[e.state] || 'running' };
        else if (e.kind === 'question' && e.pending) m = { role: 'agent', text: e.text };
        if (!m || !(m.text || m.name)) continue;
        const key = `${m.role}\n${m.name || ''}\n${m.text}`;
        const n = (seen.get(key) || 0) + 1;
        seen.set(key, n);
        out.push({ id: hash(`${key}\n${n}`).slice(0, 16), ...m, ...when(e.at ?? e.timestamp ?? e.createdAt) });
      }
      return { rows: out };
    }
    // Phone Deck cannot read Antigravity, and agy workers have no transcript: show the preview.
    if (info.tool === 'Antigravity' || !info.file) return { rows: agent.doing ? [{ id: 'preview', role: 'agent', text: agent.doing }] : [] };
    const chat = await deck.chat({ machine: info.machine, file: info.file, limit });
    return {
      rows: (chat.messages || []).map((m, i) => ({
        id: String(m.id ?? i),
        ...when(m.at ?? m.timestamp),
        role: m.role === 'user' ? 'you' : m.role === 'tool' ? 'tool' : 'agent',
        ...(m.role === 'tool'
          ? { name: m.tool?.name, text: m.tool?.summary || m.text, status: m.tool?.status || 'ok', output: m.tool?.output }
          : { text: m.text }),
      })),
    };
  }

  // Cleaned before it is cut, so a secret is never split past its pattern.
  const clean = (s) => tidy(plain(s));
  function present(row) {
    const out = { id: row.id, role: row.role, text: row.role === 'tool' ? cut(oneLine(clean(row.text)), 200) : cut(clean(row.role === 'you' ? unnote(row.text) : row.text), 4000), ...when(row.at) };
    if (row.role !== 'tool') return out;
    out.status = row.status || 'ok';
    if (row.name) out.name = cut(oneLine(clean(row.name)), 40);
    const output = row.output ? clip(clean(row.output)) : '';
    if (output) out.output = output;
    if (row.diff?.length) {
      const lines = clean(row.diff.map((d) => d.text.replace(/\n/g, ' ')).join('\n')).split('\n');
      out.diff = row.diff.slice(0, 40).map((d, i) => ({ sign: d.sign, text: cut(lines[i] ?? '', 200) }));
      if (row.diff.length > 40) out.diff[39] = { sign: ' ', text: `… +${row.diff.length - 39} lines` };
    }
    return out;
  }

  // Text from a run Phone Deck started arrives on its stream before the transcript has it.
  function early(info, list) {
    const run = info.sessionId ? state.runStream(info.sessionId) : null;
    if (!run) return [];
    const flat = (s) => oneLine(s).slice(0, 400);
    const known = (role, text) => list.slice(-30).some((m) => m.role === role && flat(m.text).includes(text));
    return run.items.flatMap((item, i) => {
      const role = item.kind === 'you' ? 'you' : item.kind === 'text' ? 'agent' : null;
      if (!role || !item.text || known(role, flat(clean(item.text)))) return [];
      return [{ id: `run:${run.run}:${i}`, role, text: item.text }];
    });
  }

  function live({ agent, parsed, mtime, info }) {
    if (agent.state === 'waiting') return undefined;
    const running = info.sessionId && state.runStream(info.sessionId)?.done === false;
    const fresh = mtime && Date.now() - mtime < t.freshMs;
    // The transcript knows first that a turn began or ended; the list catches up.
    const working = running || (parsed?.open === false ? false : agent.state === 'working' || (parsed?.open === true && fresh));
    if (!working) {
      // The lead's turn is over but its team is not: say so, or the screen looks frozen.
      const busy = agent.team?.working;
      if (!busy) return undefined;
      return { verb: `Waiting on ${busy} worker${busy === 1 ? '' : 's'}`, startedAt: Math.round(parsed?.startedAt || agent.at) };
    }
    const turn = parsed?.turn || agent.id;
    const out = {
      verb: VERBS[parseInt(hash(turn).replace(/\W|_/g, '').slice(0, 6), 36) % VERBS.length],
      startedAt: Math.round(parsed?.startedAt || agent.at),
    };
    const tokens = parsed ? [...parsed.usage.values()].reduce((a, b) => a + b, 0) : 0;
    if (tokens) out.tokens = tokens;
    const model = parsed?.model || agent.model;
    if (model) out.model = cut(model, 40);
    if (parsed?.queued) out.queued = parsed.queued;
    return out;
  }

  async function snapshot(id, limit) {
    const { info, agent } = await find(id);
    const { rows: found, parsed, mtime, live: theirs } = await rows(info, agent, limit);
    let messages = found.map(present);
    // Loaded only for a chat that has a picture in it.
    const illustrated = info.source === 'remote' ? [] : found.map(row => {
      if (row.role === 'agent') {
        // Only explicit Markdown images. The project/scratch allowlist still applies.
        const paths = Array.from(row.text?.matchAll(/!\[[^\]\n]*\]\((\/[^\n)]+\.(?:png|jpe?g|gif|webp))\)/gi) ?? [], m => m[1]).slice(0,8);
        if (paths.length) return { ...row, paths };
      }
      if (row.role !== 'you' || row.pictures) return row;
      const paths = row.text?.split('\n\nAttached files (open them):\n')[1]?.split('\n', 4);
      return paths ? { ...row, attached: paths } : row;
    });
    if (pictures && illustrated.some((r) => r.pictures || r.paths || r.attached)) {
      const shown = (await pictures()).attach(illustrated, { file: localFile(info), cwd: folderOf(info) });
      for (const m of messages) if (shown.has(m.id)) m.images = shown.get(m.id);
    }
    messages = [...messages, ...early(info, messages).map(present)].slice(-limit);
    const now = info.source === 'remote' ? theirs : live({ agent, parsed, mtime, info });
    const still = now && info.source === 'opencode' && silent(now.model, messages.at(-1), Date.now());
    if (still) now.verb = still;
    // Messages waiting for the answer to end.
    const waiting = await queued(id);
    const out = { agent: id, rev: hash(JSON.stringify([messages, now ?? null, waiting])).slice(0, 16), messages };
    if (waiting.length) out.queued = waiting;
    if (now) out.live = now;
    return { out, info };
  }

  /** Resolves on the first sign that the chat may have changed. */
  function change(info, ms, signal) {
    return new Promise((resolve) => {
      const file = localFile(info);
      let watcher, settle, stamp = '';
      const done = () => {
        clearTimeout(limit);
        clearTimeout(settle);
        clearInterval(timer);
        watcher?.close();
        unsubscribe();
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const soon = () => (settle ??= setTimeout(done, SETTLE));
      const look = () => {
        try {
          const st = fs.statSync(file);
          const next = `${st.mtimeMs}:${st.size}`;
          if (stamp && next !== stamp) soon();
          stamp = next;
        } catch {
          soon();
        }
      };
      if (file) {
        look();
        try {
          watcher = fs.watch(file, soon);
          watcher.on('error', () => {});
        } catch {} // the stat below still works
      }
      // No file to watch: simply ask again after a while.
      const timer = file ? setInterval(look, t.statMs) : setInterval(done, info.source === 'orca' ? t.orcaMs : t.pollMs);
      const limit = setTimeout(done, ms);
      const unsubscribe = state.watch(info.sessionId, soon);
      signal?.addEventListener('abort', done);
    });
  }

  return {
    /** The transcript on this Mac, or null. */
    fileOf: localFile,
    async read({ agent, limit, since, wait = 0, signal }) {
      const n = Math.min(Math.max(Math.trunc(Number(limit)) || 30, 1), 100);
      const until = Date.now() + wait;
      // Chief keeps its own conversation and has the same shape.
      if (agent === 'chief' && (await find(agent)).info.source === 'chief') {
        state.touch();
        const out = await extras().chief.chat({ limit: n, since, wait, signal });
        const images = pictures && out.messages.some(m => m.attached) ? (await pictures()).attach(out.messages, {}) : null;
        return { ...out, messages: out.messages.map(({ attached, ...m }) => ({
          ...m, text: tidy(m.text), ...(images?.has(m.id) ? { images: images.get(m.id) } : {})
        })) };
      }
      for (;;) {
        state.touch();
        const { out, info } = await snapshot(agent, n);
        const left = until - Date.now();
        if (!since || out.rev !== since || left <= 0 || signal?.aborted) return out;
        await change(info, left, signal);
      }
    },
    /** The agent's own to-do list, as its transcript last had it. */
    async todos(id) {
      const { info } = await find(id);
      const file = localFile(info);
      const parsed = file ? follow(file).state : null;
      const items = (parsed?.todos ? [...parsed.todos.values()] : []).slice(0, 100)
        .map((x) => ({ id: cut(String(x.id), 40), text: cut(oneLine(clean(x.text)), 200), state: x.state }))
        .filter((x) => x.text);
      return { agent: id, items, ...(items.length && parsed.todosAt ? { at: parsed.todosAt } : {}) };
    },
    forget() {
      follow = createFollower();
    },
    async messages(id, limit) {
      return (await snapshot(id, limit)).out.messages;
    },
  };
}
