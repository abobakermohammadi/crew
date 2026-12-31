// One picture of every agent. Polls Phone Deck and Orca, follows Phone Deck's events, wakes long polls.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createCache, stat } from './files.mjs';
import { readForks } from './projects/fork.mjs';
import * as liveRuns from './projects/running.mjs';
import { cut, headline, oneLine, unnoteTitle, usefulTitle } from './text.mjs';
import { createProjectNames, modelName } from './names.mjs';
import { arrangeTeams, byAttention, opaqueId, fromDeck, fromOpenCode, fromOrca, fromRemote, fromWorker, matchOrca, recentOrca, toApproval } from './agents.mjs';
import { note } from './struggles.mjs';

const NO_FOLDER = 'no folder';
const CLOUD_DAYS = 14 * 24 * 3600_000;
const BLOCKING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

// Sized for the footprint budgets: `orca agent list` costs about 0.4 s of CPU and `worktree ps` about 0.9 s.
const DEFAULTS = {
  activeMs: 3000, idleMs: 60_000, activeWindow: 60_000, retryMs: 3000, wakeMs: 2000, promptQuietMs: 20_000,
  orcaActiveMs: 60_000, orcaIdleMs: 5 * 60_000, orcaPatienceMs: 2000, lineageMs: 5 * 60_000, lineageGapMs: 2 * 60_000, teamsMs: 6000,
  // Someone on the home screen while nothing changes: look less often. Approvals still arrive by event.
  calmAfterMs: 60_000, calmMs: 8000, calmTeamsMs: 18_000, calmOrcaMs: 3 * 60_000, calmProcMs: 45_000,
  // How long a request waits for the open chats look when it comes back from idle; after that it goes without.
  openMs: 800,
};

export function createState({ codexBusy = () => false, queued = () => 0, roomsDir, phone = () => null, crewStarted = () => [], ownSessions = () => [], accountSessions = () => [], openChats, contextOf, home, dir, deck, orca, teams, hands, remotes, wanted = () => false, rest = () => {}, localName, tidy, timings = {}, onUpdate = () => {} }) {
  const t = { ...DEFAULTS, ...timings };
  const projectOf = createProjectNames({ home, dir });
  // Chats the owner let run without questions: what was chosen since, else how Crew started it.
  const readModes = createCache(1);
  const modesFile = path.join(dir, 'projects', 'resume.json');
  function fullAccess() {
    const st = stat(modesFile);
    let saved = {};
    try {
      if (st) saved = readModes(modesFile, st, () => JSON.parse(fs.readFileSync(modesFile, 'utf8')));
    } catch {}
    const started = new Set(crewStarted().filter((r) => r.mode === 'full').map((r) => r.sessionId));
    return (id) => !!id && (saved[`mode:${id}`]?.mode ?? (started.has(id) ? 'full' : '')) === 'full';
  }
  // "Also in the Claude app": off, on (reachable there now) or away. Only for the owner's own Claude chats on
  // this Mac: never helpers, rooms, Alfred, or chats another app holds.
  const readPhone = createCache(1);
  const phoneFile = path.join(dir, 'phone-chats.json');
  function claudeApp() {
    const st = stat(phoneFile);
    let saved = {};
    try {
      if (st) saved = readPhone(phoneFile, st, () => JSON.parse(fs.readFileSync(phoneFile, 'utf8')));
    } catch {}
    const started = new Set(crewStarted().filter((r) => r.harness === 'claude').map((r) => r.sessionId));
    return (e) => {
      const { info, agent } = e;
      if (info.source !== 'deck' || !info.local || info.tool !== 'Claude Code' || info.orcaId || e.parent || e.parentKey || agent.account) return undefined;
      if (roomsDir && String(info.cwd).startsWith(roomsDir)) return undefined;
      const id = info.sessionId;
      if (!(saved[id]?.on ?? started.has(id))) return 'off';
      return phone()?.alive(id) ? 'on' : 'away';
    };
  }
  // Cloud chats Crew started itself. The tools have no official way to list any others.
  const readJobs = createCache(1);
  const jobsFile = path.join(dir, 'projects', 'jobs.json');
  function cloudChats() {
    const st = stat(jobsFile);
    let jobs = {};
    try {
      if (st) jobs = readJobs(jobsFile, st, () => JSON.parse(fs.readFileSync(jobsFile, 'utf8')));
    } catch {}
    return Object.values(jobs).filter((j) => j.cloud && /^https:\/\/claude\.ai\/code\/(session|cse)_[A-Za-z0-9]+$/.test(j.open || '') && Date.now() - (j.cloud.at || 0) < CLOUD_DAYS)
      .slice(-20).map((j) => {
        const agent = {
          id: opaqueId('cloud', j.id), kind: 'claude', tool: 'Claude Code', title: cut(tidy(oneLine(j.cloud.title || 'Cloud chat')), 100), doing: '',
          project: cut(j.cloud.name || 'no folder', 60), machine: 'Cloud', where: 'cloud', state: 'idle', at: j.cloud.at, canSend: false, canStop: false, url: j.open,
        };
        return { agent, info: { source: 'cloud', local: false, machine: 'Cloud', tool: 'Claude Code', sessionId: null, title: agent.title, run: null }, key: `cloud:${j.id}` };
      });
  }
  // The owner's own names and archive marks (ways.mjs writes them).
  const marksFile = path.join(dir, 'marks.json');
  const readMarks = createCache(1);
  function marks() {
    const st = stat(marksFile);
    try {
      return st ? readMarks(marksFile, st, () => JSON.parse(fs.readFileSync(marksFile, 'utf8'))) : {};
    } catch {
      return {};
    }
  }
  const approvals = new Map(); // Phone Deck's public approval records
  const answered = new Set(); // so a slow poll cannot bring one back
  const failed = new Map(); // sessionId -> when its run failed
  const crewRuns = new Set();
  const stopped = new Set();
  const runFails = new Map(); // sessionId -> failing runs in a row
  const toolIds = { 'Claude Code': 'claude', Codex: 'codex', OpenCode: 'opencode', Antigravity: 'antigravity' };
  const waiters = new Set();
  const watchers = new Set(); // open chat polls: {sessionId, wake}
  const streams = new Map(); // sessionId -> {run, items, done} of a run Phone Deck started
  const links = new Map(); // Phone Deck session id -> the Orca agent it really is
  const prompts = new Map(); // session id -> {at, asking} from its transcript
  const reading = new Set();
  let team = { workers: [], leads: [], links: new Map(), busy: new Set() };
  let teamsAt = 0;
  let teamsRunning = null;
  let teamsScanned = false;
  let orcaParents = new Map();
  let publishedAt = 0;
  let held = null; // timer for a change waiting its turn
  let keys = new Map(); // session key -> entry, including workers not shown
  let sources = []; // local transcripts, for the feed
  let pinned = null; // an agent that is always first (Chief)
  let everyone = []; // all entries of the last picture
  let resting = false;
  let lineageAt = 0;
  let lineageOf = '';
  let orcaUp = false;
  let orcaFails = 0;
  let orcaFirst = null;
  let infos = new Map(); // opaque id -> how to reach it. Memory only.
  let deckData = null;
  let deckFails = 0;
  let polled = false; // nothing is shown until Phone Deck has been asked once
  let away = false;
  let orcaList = [];
  let orcaAt = 0;
  let orcaRunning = null;
  let snapshot = { rev: 'looking', at: 0, away: false, machines: [], agents: [], approvals: [], hands: [], looking: true };
  // The list as it was last time (agents and machines only: approvals are live and private). Shown at once after
  // a start; the picture is looked at again behind it.
  const lastFile = path.join(dir, 'state-last.json');
  let lastTimer = null;
  const saveLast = () => {
    if (lastTimer) return;
    lastTimer = setTimeout(async () => {
      lastTimer = null;
      const { rev, at, machines, agents } = snapshot;
      try {
        await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
        const tmp = `${lastFile}.${process.pid}.tmp`;
        await fs.promises.writeFile(tmp, JSON.stringify({ v: 1, rev, at, machines, agents }), { mode: 0o600 });
        await fs.promises.rename(tmp, lastFile);
      } catch {}
    }, 1000);
    lastTimer.unref();
  };
  const lastLoaded = fs.promises.readFile(lastFile, 'utf8').then((text) => {
    const saved = JSON.parse(text);
    if (saved?.v === 1 && Array.isArray(saved.agents) && snapshot.rev === 'looking') {
      snapshot = { ...snapshot, rev: `saved:${saved.rev}`, at: saved.at || 0, machines: saved.machines || [], agents: saved.agents, saved: true };
    }
  }, () => {});
  let lastClient = 0;
  let timer = null;
  let running = null;
  let again = false;
  let closed = false;
  let stopEvents = () => {};

  const active = () => waiters.size > 0 || Date.now() - lastClient < t.activeWindow;
  const calm = () => !watchers.size && publishedAt > 0 && Date.now() - publishedAt > t.calmAfterMs;

  function addApproval(a) {
    if (a?.id && !answered.has(a.id)) approvals.set(a.id, a);
  }
  function removeApproval(id) {
    answered.add(id);
    if (answered.size > 500) answered.delete(answered.values().next().value);
    approvals.delete(id);
  }

  // Everything as entries {agent, info, key, parentKey}, before teams are arranged.
  function collect(sessions, localMachine, connected, now) {
    const local = sessions.filter((s) => (s.machine || localMachine) === localMachine);
    const { rest, merged } = matchOrca(recentOrca(orcaList, now), local, links, orcaUp);
    const workerOf = new Map(team.workers.map((w) => [w.key, w]));
    const sessionOfOrca = new Map([...merged].map(([sessionId, m]) => [m.id, sessionId]));
    const keyOfOrca = (id) => (id ? sessionOfOrca.get(id) ?? id : null);

    const entries = sessions.map((s) => {
      const twin = local.includes(s) ? merged.get(s.id) : undefined;
      const e = fromDeck(s, {
        localMachine, connected: connected.has(s.machine || localMachine), tidy, failed,
        asking: prompts.get(s.id)?.at === s.at && prompts.get(s.id).asking,
        orca: twin,
      });
      e.key = s.id;
      if (s.seenAt) Object.assign(e.agent, { offline: true, seenAt: Math.round(s.seenAt) });
      // A claude process that says it is busy is working, however quiet its file is.
      if (team.busy.has(s.id) && (e.agent.state === 'idle' || e.agent.state === 'done')) e.agent.state = 'working';
      const w = workerOf.get(s.id);
      e.parentKey = w?.parentKey ?? team.links.get(s.id) ?? keyOfOrca(twin && orcaParents.get(twin.id));
      if (w?.parentKey) {
        // Phone Deck titles a spawned thread with its instructions; use the worker's own short name.
        e.agent.title = tidy(w.title) || 'Worker';
        e.agent.doing = tidy(w.doing);
        if (e.agent.state !== 'waiting') e.agent.state = w.state;
      }
      return e;
    });
    for (const o of rest) {
      entries.push({ ...fromOrca(o, { localMachine, tidy }), key: o.orcaSessionId, parentKey: keyOfOrca(orcaParents.get(o.orcaSessionId)) });
    }
    const listed = new Set(entries.map((e) => e.key));
    const projects = new Map(entries.map((e) => [e.key, e.agent.project]));
    for (const w of team.workers) {
      if (listed.has(w.key)) continue;
      entries.push({ ...fromWorker(w, { localMachine, tidy, project: projects.get(w.parentKey), home }), key: w.key, parentKey: w.parentKey });
    }
    return entries;
  }

  // Chats in Crew's own account folders are listed like any other, once: the account's copy of a moved
  // conversation replaces the original, unless the original has been carried on since.
  function withAccounts(theirs, machine) {
    const known = new Map(theirs.map((s) => [s.id, s]));
    const mine = accountSessions(machine).filter((s) => !(known.get(s.id)?.at > s.at + 1000));
    const moved = new Set(mine.map((s) => s.id));
    return [...theirs.filter((s) => !moved.has(s.id)), ...mine];
  }

  /** Publishes the picture. Changes go out at most once per wakeMs, except approvals and away. */
  function rebuild(immediately = false) {
    if (!polled) return;
    const now = Date.now();
    const localMachine = deckData?.machine || localName;
    const up = !!deckData && deckFails < 3;
    const machines = up
      ? (deckData.machines || []).map((m) => ({ name: String(m.name), connected: !!m.connected, ...(m.note ? { note: String(m.note) } : {}) }))
      : [{ name: localMachine, connected: false, note: 'Phone Deck is not answering' }];
    // A machine whose own helper reports in replaces whatever Phone Deck knew about it.
    const linked = remotes?.list() || [];
    const theirs = new Set(linked.map((m) => m.name));
    for (let i = machines.length - 1; i >= 0; i--) if (theirs.has(machines[i].name)) machines.splice(i, 1);
    for (const m of linked) machines.push({ name: m.name, connected: m.connected, ...(m.connected ? {} : { note: 'Offline' }) });
    const connected = new Set(machines.filter((m) => m.connected).map((m) => m.name));
    const listed = up ? withAccounts(deckData.sessions || [], localMachine) : accountSessions(localMachine);
    const sessions = [...listed, ...(up ? team.leads.filter((l) => !listed.some((s) => s.id === l.id)) : [])];
    const entries = collect(sessions.filter((s) => !theirs.has(s.machine)), localMachine, connected, now);
    for (const s of ownSessions()) entries.push({ ...fromOpenCode(s, { localMachine, tidy }), key: s.id });
    for (const m of linked) {
      for (const s of m.sessions) {
        entries.push({ ...fromRemote(s, { machine: m.name, tidy, platform: m.platform, connected: m.connected, seenAt: m.seenAt }), key: `remote:${m.name}:${s.id}`, parentKey: s.parent && `remote:${m.name}:${s.parent}` });
      }
    }

    entries.push(...cloudChats());

    const bySession = new Map(entries.filter((e) => e.info.source === 'deck').map((e) => [e.info.sessionId, e]));
    const waitingOn = [...approvals.values()].sort((a, b) => a.at - b.at).map((a) => {
      const e = a.sessionId ? bySession.get(a.sessionId) : null;
      if (e) {
        e.agent.state = 'waiting';
        e.agent.approvalId ??= String(a.id);
      }
      return { a, e };
    });
    const marked = marks();
    const full = fullAccess();
    const forks = readForks(dir);
    const asked = new Map(crewStarted().filter((r) => r.requestId && r.sessionId).map((r) => [r.sessionId, r.requestId]));
    const inApp = claudeApp();
    for (const e of entries) {
      // A chat in a worktree belongs to that project, not to the branch's folder.
      const owner = e.info.local && projectOf(e.info.cwd, e.agent.project);
      if (owner) e.agent.project = owner;
      if (e.agent.model) e.agent.modelName = modelName(e.agent.model);
      e.agent.canStop = !!e.info.run && crewRuns.has(e.info.run);
      e.agent.where ??= e.info.local ? 'mac' : 'pc';
      // A message can be written while it answers: it waits and goes out by itself (queue.mjs).
      if (!e.parent && !e.parentKey && !e.agent.openOnMac && !e.info.orcaId && (e.info.source === 'opencode' || (e.info.source === 'deck' && e.info.local && /^(Claude Code|Codex)/.test(e.info.tool)))) {
        e.agent.canQueue = true;
        e.agent.canSend = true;
        const n = queued(e.agent.id);
        if (n) e.agent.queued = n;
      }
      // What fits on a watch: no Markdown, one sentence, never a title that is only a cut path.
      e.agent.title = usefulTitle(unnoteTitle(e.agent.title), e.agent.doing) || e.agent.tool;
      e.agent.doing = headline(unnoteTitle(e.agent.doing));
      const mark = marked[e.agent.id];
      if (mark?.name) e.agent.title = mark.name;
      if (mark?.archived) e.agent.archived = true;
      // Shown in the chat all the time. Another machine says it itself (remotes.mjs).
      if (e.info.local && full(e.info.sessionId)) e.agent.mode = 'full';
      // The request that started it, so an app can tell which chat is the one it asked for.
      if (e.info.local && asked.has(e.info.sessionId)) e.agent.requestId = asked.get(e.info.sessionId);
      // A chat in a room's work copy belongs to that room.
      if (roomsDir && String(e.info.cwd).startsWith(roomsDir + path.sep)) e.agent.room = String(e.info.cwd).slice(roomsDir.length + 1).split(path.sep)[0];
      const app = inApp(e);
      if (app) e.agent.claudeApp = app;
      if (app === 'on' && phone().busy(e.info.sessionId)) e.agent.canStop = true;
      // A second chat from here on: from any message, with the tool's own fork.
      if (e.info.source === 'deck' && e.info.local && !e.info.orcaId && !e.parent && !e.parentKey && /^(Claude Code|Codex)/.test(e.info.tool)) e.agent.canFork = 'any';
      const fork = e.info.local && forks[e.info.sessionId];
      if (fork) {
        e.agent.forkedFrom = fork.from;
        if (/^Codex( session)?$/.test(e.agent.title) && fork.title) e.agent.title = fork.title;
      }
      // A run Crew started here, of any of the tools.
      if (e.info.local && e.info.sessionId && liveRuns.has(e.info.sessionId)) e.agent.canStop = true;
      // Words can go into a running answer only where Crew holds the process.
      if (app === 'on') e.agent.canSteer = true;
      if (e.info.local && codexBusy(e.info.sessionId)) e.agent.canSteer = e.agent.canStop = true;
      // A Claude chat in a window here: a send through its CLI would start a second copy.
      if (e.info.source === 'deck' && e.info.local && !e.info.orcaId && e.info.tool === 'Claude Code' && !e.info.run &&
          openChats?.last().has(e.info.sessionId)) e.agent.openOnMac = true;
      // Only while someone is looking: it reads the end of transcripts that changed.
      const context = e.info.local && e.info.file && active() ? contextOf?.(e.info.file) : null;
      if (context) e.agent.context = context;
    }
    const openHands = hands?.list() || [];
    for (const h of openHands) {
      const e = h.agentId && entries.find((x) => x.agent.id === h.agentId);
      if (e) e.agent.state = 'waiting';
    }

    const top = arrangeTeams(entries, now).sort(byAttention);
    // agy often runs nowhere in particular: it belongs with whoever started it.
    for (const e of top) {
      if (e.agent.kind !== 'antigravity' || e.agent.project !== NO_FOLDER) continue;
      let lead = e;
      while (lead.parent) lead = lead.parent;
      e.agent.project = lead.agent.project !== NO_FOLDER ? lead.agent.project : 'other';
    }
    const shown = new Set(top);
    const approvalList = waitingOn.map(({ a, e }) => toApproval(a, { agentId: shown.has(e) ? e.agent.id : undefined, tidy }));
    const ids = new Set(top.map((e) => e.agent.id));
    const handList = openHands.map(({ agentId, ...h }) => (ids.has(agentId) ? { ...h, agentId } : h));
    const agents = top.map((e) => e.agent);
    let first = null;
    try {
      first = pinned?.();
    } catch {}
    if (first) agents.unshift({ ...first, doing: tidy(first.doing || '') });
    everyone = entries;
    const content = { away, machines, agents, approvals: approvalList, hands: handList };
    keys = new Map(entries.filter((e) => e.key).map((e) => [e.key, e]));
    sources = entries.filter((e) => e.info.local && e.info.file && (e.info.source !== 'deck' || /Claude|Codex/.test(e.info.tool)));
    // Times and a worker's current step change constantly; neither is worth a wake-up.
    const rev = crypto.createHash('sha256')
      .update(JSON.stringify(content, function (k, v) { return k === 'at' || (k === 'doing' && this.parentId) ? undefined : k === 'used' ? Math.floor(v / 10_000) : v; }))
      .digest('base64url').slice(0, 16);
    const changed = rev !== snapshot.rev;
    const urgent = away !== snapshot.away || approvalList.map((a) => a.id).join() !== snapshot.approvals.map((a) => a.id).join() ||
      handList.map((h) => h.id).join() !== (snapshot.hands || []).map((h) => h.id).join();
    const wait = publishedAt + t.wakeMs - now;
    if (changed && !urgent && !immediately && wait > 0) {
      held ??= setTimeout(() => ((held = null), closed || rebuild()), wait);
      return;
    }
    infos = new Map(top.map((e) => [e.agent.id, e.info]));
    if (first) infos.set(first.id, { source: 'chief', sessionId: null, title: first.title, run: null });
    snapshot = { rev, at: now, ...content };
    if (changed) {
      publishedAt = now;
      saveLast();
      clearTimeout(held);
      held = null;
      for (const wake of [...waiters]) wake();
      for (const w of watchers) w.wake();
    }
    onUpdate(snapshot, infos, { ready: teamsScanned });
  }

  // Sub-agents are read from disk and the process table; never more than every teamsMs.
  function pollTeams(force = false) {
    if (!teams || teamsRunning) return teamsRunning || Promise.resolve();
    if (!force && !active() && !wanted()) return Promise.resolve();
    if (!force && Date.now() - teamsAt < (!active() ? t.idleMs : calm() ? t.calmTeamsMs : t.teamsMs)) return Promise.resolve();
    teamsAt = Date.now();
    const machine = deckData?.machine || localName;
    const local = withAccounts(deckData?.sessions || [], machine).filter((s) => (s.machine || machine) === machine);
    let late = false;
    const done = teams.scan(local, machine, { procMs: force ? 0 : calm() ? t.calmProcMs : undefined }).then((found) => {
      team = found;
      teamsScanned = true;
    }, (e) => console.error(`crew: looking for sub-agents failed (${e?.name || 'error'})`)).then(() => {
      teamsRunning = null;
      if (late && !closed) rebuild();
    });
    teamsRunning = done;
    let timer;
    const patience = new Promise((resolve) => (timer = setTimeout(() => ((late = true), resolve()), t.orcaPatienceMs)));
    return Promise.race([done.finally(() => clearTimeout(timer)), patience]);
  }

  // A question or plan left open in a Claude transcript blocks on the person even with "away" off.
  // Only quiet, recent sessions are read, and only once per change.
  async function findPrompts(data) {
    const now = Date.now();
    const quiet = (data.sessions || []).filter((s) => s.tool === 'Claude Code' && s.machine === data.machine &&
      (s.state === 'idle' || s.state === 'working') && now - s.at > t.promptQuietMs && now - s.at < 30 * 60_000 &&
      prompts.get(s.id)?.at !== s.at && !reading.has(s.id));
    let found = false;
    await Promise.all(quiet.slice(0, 4).map(async (s) => {
      reading.add(s.id);
      try {
        const chat = await deck.chat({ machine: s.machine, file: s.file || '', limit: 1 });
        const asking = BLOCKING_TOOLS.has(chat.pending?.name);
        found ||= asking !== !!prompts.get(s.id)?.asking;
        prompts.set(s.id, { at: s.at, asking });
        if (prompts.size > 200) prompts.delete(prompts.keys().next().value);
      } catch {}
      reading.delete(s.id);
    }));
    return found;
  }

  async function pollDeck() {
    try {
      const data = await deck.agents();
      deckData = data;
      deckFails = 0;
      away = !!data.away;
      // The event stream is the authority on approvals; the list fills any gap.
      for (const s of data.sessions || []) if (s.question) addApproval(s.question);
      // In the background: reading transcripts must not delay the picture.
      findPrompts(data).then((found) => found && !closed && rebuild());
    } catch {
      deckFails++;
      if (deckFails >= 3) approvals.clear();
    }
    polled = true;
  }

  // Orca is asked less often (each call starts a process), and a slow one never holds up Phone Deck.
  function pollOrca(force) {
    if (orcaRunning) return orcaRunning;
    if (!force && !active() && !wanted()) return Promise.resolve();
    if (!force && Date.now() - orcaAt < (!active() ? t.orcaIdleMs : calm() ? t.calmOrcaMs : t.orcaActiveMs)) return Promise.resolve();
    orcaAt = Date.now();
    let late = false;
    // One slow or failed call on a busy Mac keeps the last list; three in a row mean Orca is gone.
    const done = orca.list().then(
      (list) => ((orcaUp = true), (orcaFails = 0), list),
      () => ((orcaUp = false), ++orcaFails < 3 ? orcaList : []),
    ).then(async (list) => {
      // Lineage rarely changes: ask again only for new agents, or now and then.
      const seenIds = list.map((o) => o.orcaSessionId).sort().join();
      const age = Date.now() - lineageAt;
      if (list.length && (age > t.lineageMs || (seenIds !== lineageOf && age > t.lineageGapMs))) {
        lineageOf = seenIds;
        lineageAt = Date.now();
        orcaParents = await orca.parents().catch(() => orcaParents);
      }
      orcaList = list;
      orcaRunning = null;
      if (late && !closed) rebuild();
    });
    orcaRunning = done;
    orcaFirst ??= done;
    let timer;
    const patience = new Promise((resolve) => (timer = setTimeout(() => ((late = true), resolve()), t.orcaPatienceMs)));
    return Promise.race([done.finally(() => clearTimeout(timer)), patience]);
  }

  /** One refresh at a time; a request during one causes another right after. */
  function refresh({ orca: force = false } = {}) {
    if (force) orcaAt = 0;
    if (running) {
      again = true;
      return running;
    }
    clearTimeout(timer);
    const looking = active() || wanted() ? openChats?.read().catch(() => {}) : null;
    // The picture goes out as soon as the agent list has answered; Orca and sub-agents follow and publish again.
    running = pollDeck().then(() => {
      if (!closed) rebuild();
      return Promise.all([pollOrca(force), looking]);
    }).then(() => pollTeams()).then(() => {
      running = null;
      if (closed) return;
      rebuild();
      if (again) {
        again = false;
        refresh(); // not waited for: whoever asked already has a fresh enough picture
        return;
      }
      schedule();
    }, () => {
      // A look that broke must not hold every later one back.
      running = null;
      if (!closed) schedule();
    });
    return running;
  }

  function schedule() {
    clearTimeout(timer);
    // Going quiet: give back what was only kept for someone looking.
    if (!active() && !resting) rest(), teams?.forget();
    resting = !active();
    if (!closed) timer = setTimeout(refresh, !active() ? t.idleMs : calm() ? t.calmMs : t.activeMs);
  }

  function onEvent(m) {
    if (m.type === 'hello') {
      approvals.clear();
      for (const a of m.approvals || []) addApproval(a);
      away = !!m.away;
    } else if (m.type === 'approval') addApproval(m.approval);
    else if (m.type === 'approval-done') removeApproval(m.id);
    else if (m.type === 'away') away = !!m.away;
    else if (m.type === 'run') {
      if (!m.item || !m.sessionId) return;
      let s = streams.get(m.sessionId);
      if (s?.run !== m.run) streams.set(m.sessionId, (s = { run: m.run, items: [], done: false }));
      if (s.items.length < 200) s.items.push({ kind: m.item.kind, text: String(m.item.text ?? '').slice(0, 8000) });
      if (m.item.kind === 'done') s.done = true;
      if (streams.size > 20) streams.delete(streams.keys().next().value);
      for (const w of watchers) if (w.sessionId === m.sessionId) w.wake();
      if (m.item.kind !== 'done') return;
      if (m.item.error && !stopped.has(m.run)) {
        failed.set(m.sessionId, Date.now());
        const tool = toolIds[[...keys.values()].find((e) => e.info.sessionId === m.sessionId)?.info.tool];
        note({ kind: 'run', where: 'chat', code: 'run_failed', ...(tool ? { tool } : {}) });
        const n = (runFails.get(m.sessionId) || 0) + 1;
        runFails.set(m.sessionId, n);
        if (n === 3) note({ kind: 'run', where: 'chat', code: 'repeat_failure', ...(tool ? { tool } : {}) });
      } else {
        failed.delete(m.sessionId);
        runFails.delete(m.sessionId);
      }
    } else if (m.type === 'run-start' || m.type === 'run-end') return void refresh();
    else return;
    rebuild();
  }

  return {
    start() {
      stopEvents = deck.events(onEvent, () => {}, t.retryMs);
      return refresh();
    },
    close() {
      closed = true;
      clearTimeout(timer);
      clearTimeout(held);
      clearTimeout(lastTimer); // a pending save of the last list is not written after close
      stopEvents();
      for (const wake of [...waiters]) wake();
    },
    /** Returns the state, waiting up to `wait` ms while it still equals `since`. */
    async read({ since, wait = 0, signal } = {}) {
      const wasIdle = !active();
      lastClient = Date.now();
      // Never waits for the look: what is known goes out now, the look goes on behind it.
      if (!running && wasIdle && Date.now() - snapshot.at > t.activeMs) void refresh();
      else if (wasIdle) schedule();
      // Coming back: what is only looked up while watched belongs in this answer, but a slow look is not waited for.
      if (wasIdle && polled) {
        await Promise.race([openChats?.read().catch(() => {}), new Promise((r) => setTimeout(r, t.openMs).unref())]);
        rebuild(true);
      }
      if (since && since === snapshot.rev && wait > 0 && !closed) {
        await new Promise((resolve) => {
          const done = () => {
            clearTimeout(limit);
            waiters.delete(done);
            signal?.removeEventListener('abort', done);
            resolve();
          };
          const limit = setTimeout(done, wait);
          waiters.add(done);
          signal?.addEventListener('abort', done);
        });
        lastClient = Date.now();
      }
      return snapshot;
    },
    /** The current picture, fetched first if there is none yet. */
    async current() {
      lastClient = Date.now();
      if (!snapshot.rev) await (running || refresh());
      return snapshot;
    },
    refresh,
    /** Resolves once Orca has been asked at least once, so a send takes the right route. */
    async orcaReady() {
      if (!orcaFirst) return;
      await orcaFirst;
      rebuild(true);
    },
    info: (id) => infos.get(id),
    /** Every sub-agent under an agent, finished ones included. */
    workersOf(id) {
      return [...keys.values()].filter((e) => {
        for (let up = e.parent, hops = 0; up && hops < 20; up = up.parent, hops++) if (up.agent.id === id) return true;
        return false;
      }).map((e) => ({ agent: e.agent, file: e.info.local ? e.info.file : null }));
    },
    active,
    changed: (now) => rebuild(now === true),
    pin(get) {
      pinned = get;
      rebuild(true);
    },
    /** Every lead with what is needed to work on its project. Stays on this Mac. */
    sessions: () => everyone.filter((e) => !e.parent && e.info.source !== 'worker').map(({ agent, info }) => ({
      agentId: agent.id, sessionId: info.sessionId, machine: agent.machine, tool: agent.tool, cwd: info.cwd, file: info.local ? info.file : undefined,
      at: agent.at, title: agent.title, model: agent.model, state: agent.state, canSend: agent.canSend,
      // May be resumed through its own CLI with a chosen model (Phone Deck cannot pass one).
      resumeFlags: info.source === 'opencode' || (info.source === 'deck' && !info.orcaId && !!info.local && /^(Claude Code|Codex)$/.test(info.tool)),
    })),
    /** Looks for sub-agents now, whoever is or is not watching. */
    async findWorkers() {
      if (!snapshot.rev) await (running || refresh());
      await pollTeams(true);
      rebuild(true);
    },
    /** Who a session key is: its agent, the lead of its team, and its own name if it is a worker. */
    who(key) {
      const e = key ? keys.get(key) : null;
      if (!e) return null;
      let lead = e;
      for (let hops = 0; lead.parent && hops < 20; hops++) lead = lead.parent;
      const listed = snapshot.agents.some((a) => a.id === e.agent.id) ? e : lead;
      return { agentId: listed.agent.id, leadId: lead.agent.id, project: lead.agent.project, by: lead.agent.title, ...(e === lead ? {} : { worker: e.agent.title }) };
    },
    /** Local transcripts and whose they are, newest teams included. */
    sources() {
      return sources.map((e) => ({ file: e.info.file, ...this.who(e.key) }));
    },
    touch() {
      const wasIdle = !active();
      lastClient = Date.now();
      if (wasIdle && !running) schedule();
    },
    runStream: (sessionId) => streams.get(sessionId),
    /** Calls wake when the list changes or this session's run says something. */
    watch(sessionId, wake) {
      const w = { sessionId, wake };
      watchers.add(w);
      return () => watchers.delete(w);
    },
    agent: (id) => snapshot.agents.find((a) => a.id === id),
    startedRun: (run) => run && crewRuns.add(run),
    stoppedRun: (run) => stopped.add(run),
    answered(id) {
      removeApproval(id);
      rebuild();
    },
    setAway(on) {
      away = on;
      rebuild();
    },
  };
}
