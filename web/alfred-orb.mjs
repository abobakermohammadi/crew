const CORNERS = ['tl', 'tr', 'bl', 'br'];
const PRIORITY = { needs: 0, offline: 1, finished: 2, limit: 3 };
const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const isOffline = (m) => m.connected === false || m.online === false || m.state === 'offline';

export const parseOrbCorner = (value) => (CORNERS.includes(value) ? value : null);

export function orbCentres({ w, h }, inset, size) {
  const half = size / 2;
  return {
    tl: { x: inset.left + half, y: inset.top + half },
    tr: { x: w - inset.right - half, y: inset.top + half },
    bl: { x: inset.left + half, y: h - inset.bottom - half },
    br: { x: w - inset.right - half, y: h - inset.bottom - half },
  };
}

export function orbBox(centre, size) {
  const half = size / 2;
  return { left: centre.x - half, top: centre.y - half, right: centre.x + half, bottom: centre.y + half };
}

export function snapOrb(point, velocity, viewport, inset, size, blocked = []) {
  const px = point.x + velocity.x * 0.499, py = point.y + velocity.y * 0.499;
  const centres = orbCentres(viewport, inset, size);
  const free = CORNERS.filter((c) => !blocked.some((r) => overlaps(orbBox(centres[c], size), r)));
  return (free.length ? free : CORNERS).reduce((best, c) =>
    (centres[c].x - px) ** 2 + (centres[c].y - py) ** 2 < (centres[best].x - px) ** 2 + (centres[best].y - py) ** 2 ? c : best,
    free[0] || 'br');
}

export function reactionChanges(before, after) {
  if (!before) return [];
  const old = new Map((before.agents || []).map((a) => [a.id, a]));
  const needs = (s) => new Set([...(s.approvals || []).map((a) => a.agentId || a.id), ...(s.agents || []).filter((a) => a.state === 'waiting').map((a) => a.id)]);
  const oldNeeds = needs(before), newNeeds = needs(after), events = [], seenAgents = new Set();
  for (const a of after.agents || []) {
    if (a.parentId || a.archived || a.id === 'chief') continue;
    seenAgents.add(a.id);
    const prev = old.get(a.id), name = a.title || a.tool || 'An agent';
    if (newNeeds.has(a.id) && !oldNeeds.has(a.id)) events.push({ chat: a.id, kind: 'needs', text: `${name} needs a yes from you.` });
    else if (prev?.state === 'working' && a.state !== 'working' && !newNeeds.has(a.id)) events.push({ chat: a.id, kind: 'finished', text: `${name} is done.` });
  }
  for (const r of after.approvals || []) {
    const chat = r.agentId || r.id;
    if (chat && !seenAgents.has(chat) && !oldNeeds.has(chat)) events.push({ chat, kind: 'needs', text: `${r.project || 'An agent'} needs a yes from you.` });
  }
  const oldM = new Map((before.machines || []).map((m) => [m.name, m]));
  for (const m of after.machines || []) if (isOffline(m) && !isOffline(oldM.get(m.name) || {})) events.push({ chat: '', kind: 'offline', text: `${m.name || 'A computer'} went offline.` });
  if (before.limit?.limited && after.limit?.limited === false) events.push({ chat: before.limit.agentId || '', kind: 'limit', text: 'A limit is back.' });
  const oldW = new Map((before.tools || []).flatMap((t) => (t.windows || []).map((w) => [`${t.id}:${w.name}`, w.used])));
  for (const t of after.tools || []) for (const w of t.windows || []) if (oldW.get(`${t.id}:${w.name}`) >= 100 && w.used < 100) events.push({ chat: '', kind: 'limit', text: 'A limit is back.' });
  return events.sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind]).filter((e, i, all) => e.kind !== 'limit' || all.findIndex((x) => x.kind === 'limit') === i);
}

export function createReactionQueue() {
  let lastAt = -Infinity;
  const seen = new Set(), queue = [];
  return {
    add(events) {
      for (const e of events) {
        const key = `${e.kind}:${e.chat}:${e.text}`;
        if (!seen.has(key)) { seen.add(key); if (seen.size > 500) seen.delete(seen.values().next().value); queue.push({ ...e, key }); }
      }
      queue.sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind]);
    },
    take(now, { typing = false, quiet = false, cardVisible = false, visibleKinds = [], visibleCards = [] } = {}) {
      if (quiet || typing || cardVisible || now - lastAt < 60000) return null;
      const hidden = (item) => visibleKinds.includes(item.kind) || visibleCards.some((c) => c.kind === item.kind && (!c.chat || c.chat === item.chat));
      const at = queue.findIndex((item) => !hidden(item));
      if (at < 0) return null;
      const [next] = queue.splice(at, 1);
      if (!next) return null;
      lastAt = now;
      return next;
    },
    quietToday() { queue.length = 0; },
    get pending() { return queue.length; },
  };
}

export function startCards(state = {}) {
  const agents = (state.agents || []).filter((a) => !a.parentId && !a.archived && a.id !== 'chief');
  const approvals = state.approvals || [], machines = state.machines || [], tools = state.tools || [], accounts = state.accounts || [];
  const cards = [], push = (c) => cards.length < 4 && !cards.some((x) => x.id === c.id) && cards.push(c);
  const wAgent = approvals[0] ? agents.find((a) => a.id === approvals[0].agentId) : agents.find((a) => a.state === 'waiting');
  const wName = wAgent?.title || approvals[0]?.project || wAgent?.tool || (approvals[0] || wAgent ? 'An agent' : '');
  const wChat = approvals[0]?.agentId || wAgent?.id || '';
  if (wName) push({ id: 'needs', kicker: 'Needs you', title: `${wName} needs a yes`, prompt: `What does ${wName} need my approval for?`, ...(wChat ? { chat: wChat } : {}) });
  const down = machines.find(isOffline);
  if (down) { const name = down.name || 'A computer'; push({ id: 'offline', kicker: 'Offline', title: `${name} is offline`, prompt: `Why is ${name} offline?` }); }
  const working = agents.filter((a) => a.state === 'working');
  if (working.length) push({ id: 'working', kicker: 'Working now', title: working.length === 1 ? `${working[0].title || '1 chat'} is running` : `${working.length} chats are working`, prompt: 'What is running right now?' });
  const done = agents.filter((a) => a.state === 'done');
  if (done.length) push({ id: 'done', kicker: 'Finished', title: done.length === 1 ? `${done[0].title || '1 chat'} is done` : `${done.length} chats finished`, prompt: 'What did everyone finish?' });
  const near = state.limit?.limited || [...tools, ...accounts].some((t) => (t.windows || []).some((w) => w.used >= 80));
  if (near) push({ id: 'limits', kicker: 'Limits', title: state.limit?.limited ? 'At a limit' : 'Limits are high', prompt: 'How are my limits looking?' });
  if (agents.length || approvals.length) push({ id: 'brief', kicker: 'Overview', title: 'What needs me?', prompt: 'What needs my attention?' });
  if (done.length) push({ id: 'today', kicker: 'Today', title: 'What happened today?', prompt: 'What happened today?' });
  if ([...tools, ...accounts].some((t) => (t.windows || []).length)) push({ id: 'limits-check', kicker: 'Accounts', title: 'Which account has room left?', prompt: 'Which account has room left?' });
  if ((state.projects || []).length) push({ id: 'new', kicker: 'Start', title: 'Start something new', prompt: 'Help me start something new.' });
  return cards;
}

/** One short summary line for a run of steps or a message's own steps. */
export function summarizeSteps(steps = []) {
  if (!steps.length) return '';
  const active = steps.findLast((s) => s.status === 'running' || s.state === 'active');
  if (active && !active.name && (active.label || active.text)) return active.label || active.text;
  const counts = new Map();
  let unnamed = 0;
  for (const t of steps) {
    const key = t.name || '';
    if (!key) unnamed++;
    else counts.set(key, (counts.get(key) || 0) + 1);
  }
  if (!counts.size) {
    if (unnamed === 1) return steps[0].label || steps[0].text || '1 step';
    return `${unnamed} steps`;
  }
  const parts = [...counts].map(
    ([k, n]) => `${k} ${n}${/read|edit|write/i.test(k) ? (n === 1 ? ' file' : ' files') : ''}`,
  );
  if (unnamed) parts.push(`${unnamed} ${unnamed === 1 ? 'step' : 'steps'}`);
  return parts.join(', ');
}

export function stepLine(steps = []) {
  if (!steps.length) return '';
  const seconds = Math.max(0, Math.round(steps.reduce((sum, step) => sum + (Number(step.durationMs) || 0), 0) / 1000));
  const count = steps.length;
  return `Worked for ${seconds}s, ${count} ${count === 1 ? 'step' : 'steps'}`;
}

export function quietTime(value, previous, locale, nowValue = Date.now()) {
  const current = value == null ? NaN : new Date(value).getTime();
  const prior = previous == null ? NaN : new Date(previous).getTime();
  const refTime = nowValue == null ? Date.now() : new Date(nowValue).getTime();
  if (!Number.isFinite(current) || !Number.isFinite(refTime)) return '';
  const date = new Date(current);
  const ref = new Date(refTime);
  if (Number.isFinite(prior)) {
    const before = new Date(prior);
    if (date.toDateString() === before.toDateString() && current - prior < 60 * 60 * 1000) return '';
  } else if (date.toDateString() === ref.toDateString()) {
    return '';
  }
  const yesterday = new Date(refTime);
  yesterday.setDate(yesterday.getDate() - 1);
  const day =
    date.toDateString() === ref.toDateString()
      ? 'Today'
      : date.toDateString() === yesterday.toDateString()
        ? 'Yesterday'
        : date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${day} ${hh}:${mm}`;
}

/** Group messages into render blocks so every tool run or message.steps becomes one steps line. */
export function messageBlocks(messages = [], { alfred = false } = {}) {
  const blocks = [];
  const newestAnswer = messages.findLastIndex((m) => m.role === 'agent');
  const toStepBlock = (steps) => ({
    type: 'steps',
    steps,
    summary: summarizeSteps(steps),
    busy: steps.some((s) => s.status === 'running' || s.state === 'active'),
    failed: steps.some((s) => s.status === 'error' || s.status === 'failed' || s.state === 'failed'),
  });
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'tool' && m.card === 'met') {
      blocks.push({ type: 'met', message: m });
    } else if (m.role === 'tool') {
      const group = [m];
      while (messages[i + 1]?.role === 'tool' && messages[i + 1]?.card !== 'met') group.push(messages[++i]);
      const b = toStepBlock(group);
      if (!alfred || i + 1 === newestAnswer || (b.busy && i > newestAnswer)) blocks.push(b);
    } else {
      if (i === newestAnswer && Array.isArray(m.steps) && m.steps.length) blocks.push(toStepBlock(m.steps));
      blocks.push({ type: 'message', message: m, index: i });
    }
  }
  return blocks;
}
