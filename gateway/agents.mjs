// Turns Phone Deck and Orca records into the contract's Agent and Approval shapes.
import crypto from 'node:crypto';
import { baseName, cut, oneLine } from './text.mjs';

const DECK_SEND = new Set(['Claude Code', 'Codex', 'Codex bot']);
const STATES = new Set(['working', 'waiting', 'done', 'idle', 'failed']);
const ORCA_STATES = { working: 'working', blocked: 'waiting', waiting: 'waiting', done: 'done' };
const DONE_AGE = 30 * 60_000; // how long a finished turn stays "your turn"
const LINK_DRIFT = 5 * 60_000;
// Where describe() in Phone Deck's agents.mjs shortens each detail.
const DETAIL_LIMITS = { WebSearch: Infinity };
const FILE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const ORCA_AGE = 36 * 3600_000;
export const MAX_LEADS = 60;
const MAX_ELSEWHERE = 30;
export const MAX_WORKERS = 150;
const FRESH_FAILURE = 30 * 60_000;

export const opaqueId = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0, 22);

const kindOf = (name) => (/claude/i.test(name) ? 'claude' : /codex/i.test(name) ? 'codex' : /antigravity/i.test(name) ? 'antigravity' : null);
// The same cleaning Phone Deck applies to `doing`, so the two sources can be compared.
const comparable = (s) => String(s ?? '').replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

export function fromDeck(s, { localMachine, connected, tidy, failed, asking, orca }) {
  const tool = String(s.tool || 'Agent');
  const at = Math.round(Number(s.at) || 0);
  let state = STATES.has(s.state) ? s.state : 'idle';
  // Phone Deck says "waiting" for a finished turn. Real questions arrive as approvals or pending prompts.
  if (state === 'waiting') state = 'done';
  if (asking) state = 'waiting';
  const failedAt = failed.get(s.id);
  if (state !== 'working' && failedAt && at <= failedAt + 5000) state = 'failed';
  // Orca knows when its own chat is blocked on the person.
  if (orca && ORCA_STATES[orca.agent?.state] === 'waiting') state = 'waiting';
  const machine = String(s.machine || localMachine);
  const agent = {
    id: opaqueId(tool, machine, s.id),
    kind: kindOf(tool) || 'other',
    tool,
    title: cut(tidy(oneLine(s.title)), 100) || tool,
    doing: cut(tidy(oneLine(s.doing)), 200),
    project: cut(baseName(s.project), 60) || 'no folder',
    machine,
    state,
    at,
    canSend: orca?.route ? true : DECK_SEND.has(tool) && machine === localMachine && connected && !s.run && !!s.id,
    canStop: false,
  };
  if (s.model) agent.model = cut(String(s.model), 40);
  // Which of Crew's accounts the chat lives on.
  if (s.account) agent.account = cut(tidy(oneLine(s.account)), 40);
  const info = { source: 'deck', local: machine === localMachine, machine, tool, sessionId: s.id, cwd: s.cwd, file: s.file, title: agent.title, run: s.run || null };
  if (orca?.route) info.orcaId = orca.id; // messages go into the open Orca chat, never also through Phone Deck
  return { agent, info };
}

/**
 * Finds Phone Deck sessions that are also Orca agents, so each is listed once.
 * A link is certain only when exactly one session and one agent of the same kind show the same last words.
 * Certain links are remembered in `links` (session id -> Orca id) and, for chats, carry the send route.
 * A lookalike by title and instant is only a guess: listed once, but sent through Phone Deck.
 */
export function matchOrca(orcaAgents, deckSessions, links, orcaUp) {
  const sameKind = (o, s) => kindOf(o.agent) && kindOf(s.tool) === kindOf(o.agent);
  const sameWords = (o, s) => {
    const said = comparable(o.lastAssistantMessage);
    return said.length >= 40 && comparable(s.doing) === said;
  };
  const byId = new Map(orcaAgents.map((o) => [o.orcaSessionId, o]));
  const sessions = new Map(deckSessions.map((s) => [s.id, s]));

  for (const [sessionId, id] of links) {
    const s = sessions.get(sessionId);
    const o = byId.get(id);
    // Orca's ids outlive /clear, so a link whose two sides have drifted apart is dropped.
    if (orcaUp && (!o || (s && !sameWords(o, s) && Math.abs(o.updatedAt - s.at) > LINK_DRIFT))) links.delete(sessionId);
  }
  for (const o of orcaAgents) {
    const hits = deckSessions.filter((s) => sameKind(o, s) && sameWords(o, s));
    if (hits.length !== 1 || orcaAgents.filter((p) => sameKind(p, hits[0]) && sameWords(p, hits[0])).length !== 1) continue;
    for (const [sessionId, id] of links) if (id === o.orcaSessionId) links.delete(sessionId);
    links.set(hits[0].id, o.orcaSessionId);
  }

  const merged = new Map(); // session id -> {id, agent?, route}
  const used = new Set();
  for (const [sessionId, id] of links) {
    if (!sessions.has(sessionId)) continue;
    const o = byId.get(id);
    // With Orca not answering, the route stays: the send fails rather than going somewhere else.
    merged.set(sessionId, { id, agent: o, route: o ? o.kind === 'chat' : true });
    used.add(id);
  }
  const rest = orcaAgents.filter((o) => {
    if (used.has(o.orcaSessionId)) return false;
    const title = oneLine(o.title).toLowerCase().slice(0, 60);
    const guess = deckSessions.find((s) => !merged.has(s.id) && sameKind(o, s) &&
      (sameWords(o, s) || (title.length >= 20 && oneLine(s.title).toLowerCase().slice(0, 60) === title && Math.abs(o.updatedAt - s.at) < 2000)));
    if (guess) merged.set(guess.id, { id: o.orcaSessionId, agent: o, route: false });
    return !guess;
  });
  return { rest, merged };
}

export const recentOrca = (list, now) => list.filter((o) => o && typeof o.orcaSessionId === 'string' && /^[\w:-]{1,128}$/.test(o.orcaSessionId) && !o.orcaSessionId.startsWith('-') && now - o.updatedAt < ORCA_AGE);

export function fromOrca(o, { localMachine, tidy }) {
  const under = kindOf(o.agent);
  const agent = {
    id: opaqueId('orca', String(o.agent), o.orcaSessionId),
    kind: under || 'orca',
    tool: 'Orca',
    title: cut(tidy(oneLine(o.title)), 100) || 'Orca agent',
    doing: cut(tidy(oneLine(o.lastAssistantMessage)), 200),
    project: cut(baseName(o.repo || o.workspace), 60) || 'no folder',
    machine: localMachine,
    state: o.state === 'done' && Date.now() - o.updatedAt > DONE_AGE ? 'idle' : ORCA_STATES[o.state] || 'idle',
    at: Math.round(Number(o.updatedAt) || 0),
    canSend: o.kind === 'chat', // terminal agents refuse `agent send`
    canStop: false,
  };
  // An Orca worktree id is "repo::folder"; the folder stays on the Mac (projects needs it).
  const cwd = String(o.worktreeId || '').split('::')[1];
  return { agent, info: { source: 'orca', local: true, sessionId: o.orcaSessionId, title: agent.title, ...(cwd?.startsWith('/') ? { cwd } : {}) } };
}

export function toApproval(a, { agentId, tidy }) {
  const detail = String(a.detail ?? '');
  const limit = DETAIL_LIMITS[a.toolName] ?? 20_000;
  const out = {
    id: String(a.id),
    project: cut(baseName(a.project), 60),
    title: cut(tidy(oneLine(a.title)), 100) || 'It needs you',
    detail,
    // Signs that hide or turn round what is read. Joiners stay: Persian, Pashto and many emoji are written with them.
    truncated: a.truncated === true || (detail.endsWith('…') && detail.length >= limit) ||
      (!detail.trim() && a.toolName !== 'AskUserQuestion') || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2066-\u2069]/.test(detail),
    at: Math.round(Number(a.at) || 0),
  };
  if (agentId) out.agentId = agentId;
  if (a.toolName === 'ExitPlanMode') out.plan = true;
  // For file tools the note is the full path, which never leaves the Mac.
  if (a.note && !FILE_TOOLS.has(a.toolName)) out.note = cut(tidy(a.note), 300);
  if (Array.isArray(a.questions)) out.questions = a.questions;
  return out;
}

/** A sub-agent known only from its transcript or process: read-only. */
export function fromWorker(w, { localMachine, tidy, project, home }) {
  const folder = w.cwd && w.cwd !== home && w.cwd !== '/' ? baseName(w.cwd) : '';
  const agent = {
    id: opaqueId('worker', w.tool, w.key),
    kind: w.kind,
    tool: w.tool,
    title: cut(tidy(oneLine(w.title)), 40) || 'Worker',
    doing: cut(tidy(oneLine(w.doing)), 60),
    project: cut(folder, 40) || project || 'no folder',
    machine: localMachine,
    state: w.state,
    at: Math.round(w.at),
    canSend: false,
    canStop: false,
  };
  if (w.model) agent.model = cut(String(w.model), 40);
  if (w.context) agent.context = w.context;
  return { agent, info: { source: 'worker', local: true, sessionId: null, machine: localMachine, tool: w.tool, file: w.file, title: agent.title, run: null } };
}

/** A session on another machine, as its helper reported it (already checked). */
export function fromRemote(s, { machine, tidy, platform, connected = true, seenAt }) {
  const agent = {
    id: opaqueId('remote', machine, s.tool, s.id),
    kind: kindOf(s.tool) || (s.tool === 'agy' ? 'antigravity' : 'other'),
    tool: s.tool,
    title: cut(tidy(s.title), 100) || s.tool,
    doing: cut(tidy(s.doing), 200),
    project: cut(s.project, 60),
    machine,
    state: s.state,
    at: s.at,
    canSend: s.canSend,
    canStop: false,
  };
  if (s.model) agent.model = s.model;
  if (s.mode) agent.mode = s.mode;
  agent.where = /^(mac|darwin)/i.test(platform || '') ? 'mac' : 'pc';
  // Nothing is known to run on a computer that does not answer.
  if (!connected) Object.assign(agent, { offline: true, seenAt: Math.round(seenAt), state: 'idle', canSend: false });
  return { agent, info: { source: 'remote', local: false, machine, tool: s.tool, sessionId: s.id, title: agent.title, run: null } };
}

/** An OpenCode session Crew started. */
export function fromOpenCode(s, { localMachine, tidy }) {
  const agent = {
    id: opaqueId('opencode', localMachine, s.id), kind: 'other', tool: 'OpenCode', title: cut(tidy(s.title), 100) || 'OpenCode',
    doing: cut(tidy(s.doing), 200), project: cut(s.project, 60) || 'no folder', machine: localMachine, state: s.state, at: s.at,
    canSend: s.state !== 'working', canStop: false,
  };
  if (s.model) agent.model = cut(s.model, 60);
  return { agent, info: { source: 'opencode', local: true, sessionId: s.id, tool: 'OpenCode', cwd: s.cwd, file: s.file, title: agent.title, run: null } };
}

const RANK = { waiting: 1, failed: 2, done: 3, working: 4, idle: 5 };
const rank = (a) => (a.approvalId ? 0 : a.state !== 'waiting' && a.team?.waiting ? 1 : a.state !== 'waiting' && a.team?.failed ? 2 : RANK[a.state]);
export const byAttention = (l, r) => rank(l.agent) - rank(r.agent) || r.agent.at - l.agent.at || (l.agent.id < r.agent.id ? -1 : 1);

/**
 * Links entries to whoever started them, counts each team, and picks what to send:
 * up to 60 leads, and up to 150 workers that are busy, blocked or freshly failed.
 */
export function arrangeTeams(entries, now) {
  const byKey = new Map(entries.filter((e) => e.key).map((e) => [e.key, e]));
  for (const e of entries) {
    const parent = e.parentKey ? byKey.get(e.parentKey) : null;
    if (!parent || parent === e) continue;
    let up = parent;
    for (let hops = 0; up && hops < 20; hops++) up = up === e ? null : up.parent || undefined;
    if (up === null) continue; // a loop: leave it a lead
    e.parent = parent;
  }
  const counted = new Set(['working', 'waiting', 'done', 'failed']);
  for (const e of entries) {
    for (let up = e.parent; up; up = up.parent) {
      const team = (up.agent.team ??= { total: 0, working: 0, waiting: 0, done: 0, failed: 0 });
      team.total++;
      if (counted.has(e.agent.state)) team[e.agent.state]++;
    }
    if (e.parent) {
      e.agent.parentId = e.parent.agent.id;
      e.agent.canSend = false; // you steer a team through its lead
      e.agent.title = cut(e.agent.title, 40);
      e.agent.doing = cut(e.agent.doing, 60);
    }
  }
  const active = ({ agent }) => agent.state === 'working' || agent.state === 'waiting' ||
    (agent.state === 'failed' && now - agent.at < FRESH_FAILURE);

  // Chats elsewhere (another computer, the cloud) have room of their own, so this Mac's never push them out.
  let here = 0, there = 0;
  const leads = entries.filter((e) => !e.parent && (e.info.source !== 'worker' || active(e))).sort(byAttention)
    .filter((e) => (e.info.local === false ? ++there <= MAX_ELSEWHERE : ++here <= MAX_LEADS));
  const shown = new Set(leads);
  let workers = 0;
  for (const e of entries.filter((x) => x.parent && active(x)).sort(byAttention)) {
    const chain = []; // a busy worker brings the workers above it, so it stays in its team
    let up = e;
    for (; up.parent && !shown.has(up); up = up.parent) chain.push(up);
    if (!shown.has(up) || workers + chain.length > MAX_WORKERS) continue;
    workers += chain.length;
    for (const x of chain) shown.add(x);
  }
  return [...shown];
}
