import { Failure } from '../gateway/errors.mjs';

export const kinds = 'goal person screen service data flow money reuse skill risk needs-you'.split(' ');
function check(ok) {
  if (!ok) throw new Failure(400, 'Invalid plan entry or plan limit exceeded.');
}
export function plain(s, max = 2000, empty = false) {
  check(typeof s === 'string' && (empty || s.trim()) && s.length <= max && !/<[!/?a-z][^>]*>|[\x00-\x08\x0b-\x1f]/i.test(s));
  return s.trim();
}
function key(id) {
  check(typeof id === 'string' && /^[a-z0-9_-]{1,40}$/i.test(id) && !(id in {}));
  return id;
}
export function draft(goal, lead, at, days = 2) {
  check(Number.isInteger(days) && days >= 1 && days <= 7);
  const p = { rev: '1', state: 'draft', goAt: null, goRev: null, days, nodes: {}, edges: {}, questions: {} };
  addNode(p, { id: 'goal', kind: 'goal', title: 'Goal', text: goal.slice(0, 1996) }, 'owner', at, lead);
  return p;
}
export function addNode(p, n, by, at, owner = by) {
  const id = key(n.id);
  check(!p.nodes[id] && Object.keys(p.nodes).length < 120 && kinds.includes(n.kind));
  const title = plain(n.title, 160);
  const text = plain(n.text ?? '', 2000, true);
  const items = (n.items ?? []).map(({ k, v, link }) => {
    if (link !== undefined) check(/^https:\/\/[^\s<>"']+$/.test(plain(link, 400)) && !new URL(link).username);
    return { k: plain(k), v: plain(v), ...(link ? { link } : {}) };
  });
  const why = n.why === undefined ? '' : plain(n.why, 400);
  check((title + text + why + items.flatMap(Object.values).join('')).length <= 2000);
  const state = n.kind === 'needs-you' ? 'needs-you' : 'planned';
  return p.nodes[id] = { id, kind: n.kind, title, text, items, state, owner, by, at, isNew: p.state === 'go', ...(why ? { why } : {}) };
}
export function outline(plan, data, members, at) {
  check(Array.isArray(data.nodes) && data.nodes.length && Array.isArray(data.edges ?? []) && Array.isArray(data.questions ?? []));
  const p = structuredClone(plan);
  const lead = members.find(m => m.role === 'lead').id;
  for (const n of data.nodes ?? []) {
    check(n.kind !== 'skill');
    const owner = n.owner || lead;
    check(members.some(m => m.id === owner));
    const node = addNode(p, n, lead, at, n.kind === 'needs-you' ? 'owner' : owner);
    if (n.x !== undefined || n.y !== undefined) {
      check(Number.isFinite(n.x) && Number.isFinite(n.y));
      Object.assign(node,{x:n.x,y:n.y});
    }
  }
  for (const e of data.edges ?? []) {
    const id = key(e.id);
    check(!p.edges[id] && Object.keys(p.edges).length < 200 && p.nodes[key(e.from)] && p.nodes[key(e.to)]);
    p.edges[id] = { id, from: e.from, to: e.to, ...(e.label ? { label: plain(e.label, 120) } : {}) };
  }
  for (const q of data.questions ?? []) {
    const id = key(q.id);
    check(!p.questions[id] && Object.keys(p.questions).length < 5);
    p.questions[id] = { id, text: plain(q.text, 500), suggest: plain(q.suggest, 500) };
  }
  for (const m of members) {
    if (['customer','owner'].includes(m.role) || Object.values(p.nodes).some(n=>n.owner===m.id) || Object.keys(p.nodes).length>=120) continue;
    const id = 'area-'+m.id;
    if (!p.nodes[id]) addNode(p,{id,kind:'person',title:m.name,text:m.job},lead,at,m.id);
  }
  p.state = 'ready';
  return p;
}

export function amend(plan, body) {
  const p = structuredClone(plan);
  const id = body.id ?? body.node;
  if (body.do === 'days') {
    check(p.state !== 'go' && Number.isInteger(body.days) && body.days >= 1 && body.days <= 7);
    p.days = body.days;
  } else if (body.do === 'answer') {
    const q = p.questions[key(body.question ?? id)];
    check(p.state === 'ready' && q);
    q.answer = plain(body.answer, 500);
  } else {
    const n = p.nodes[key(id)];
    check(n);
    if (body.do === 'move') {
      check(Number.isFinite(body.x) && Number.isFinite(body.y));
      Object.assign(n, { x: body.x, y: body.y });
    } else {
      check(body.do === 'note');
      const text = plain(body.text, 2000, true);
      check((text + n.title + (n.why || '') + n.items.flatMap(Object.values).join('')).length <= 2000);
      n.text = text;
    }
  }
  return p;
}

const restricted = /\b(pay|payment|buy|purchase|billing|subscribe|paid|spend|charge|costs? money|sign ?up|register|(?:make|open|create) (?:an? |new )*accounts?|passwords?|credentials?|secrets?|(?:api|private|ssh|access)[ -]?keys?|tokens?|publish|deploy|push|email|send|contact|message (?:a|the|our)|(?:delete|remove|erase).*?(?:outside|\/|\.\.)|(?:prod(?:uction)?|live) (?:db|database)|(?:weaken|disable|skip|drop|remove|bypass|relax|turn off).*?(?:tests?|walls?|guards?|checks?|sandbox|proof))\b/i;
export const licensed = name => /^(MIT|ISC|Apache-2\.0|BSD-[23]-Clause|0BSD|CC0-1\.0|Unlicense)$/i.test(name);
export function requiresOwner(t) {
  const words = [t.words,t.title,t.brief].join(' ').replace(/\s+/g,' ');
  if (t.action && !['order','design','code','tests','idea','package','reuse','skill','polish'].includes(t.action)) return true;
  if (restricted.test(words) || t.needsYou || /\b(keys?|payment|paid|billing|account creation|sign[ -]?up|live db|production database|send messages?|posting publicly)\b|[$€£]\d/i.test(words)) return true;
  if (t.action === 'package' || t.package || /\binstall\b/i.test(words)) {
    if (!['npm','pypi','crates.io','rubygems'].includes(t.package?.registry) || t.package.lock !== true) return true;
  }
  if (t.action === 'reuse' || t.reuse || /\breuse (?:open|code|from)\b/i.test(words)) return !t.reuse?.name || !licensed(t.reuse.licence);
  return false;
}
const clean = s => String(s).replace(/[<>\x00-\x1f]/g,' ').trim() || 'Review';
export function need(p, text, by, at) {
  const title = clean(text).slice(0,150);
  const old = Object.values(p.nodes).find(n=>n.kind === 'needs-you' && n.title === title);
  if (old) return old.id;
  if (Object.keys(p.nodes).length >= 120) return;
  let i = 1;
  while (p.nodes['need-'+i]) i++;
  const id = 'need-'+i;
  return addNode(p,{id, kind:'needs-you',title,text:clean(text).slice(0,1800)},by,at,'owner').id;
}

// Link cards created through any path (chat, board, idea or round) in the same journal entry.
export function linkCards(s, ops, at) {
  let plan = ops.find(([op,path])=>op==='set' && path.length===1 && path[0]==='plan')?.[2];
  const changed = new Map();
  for (const [op,path,c] of ops) {
    if (op === 'set' && path[0] === 'cards') {
      const [,id,field] = path;
      if (!field) changed.set(id,c);
      else if (['column','node','words','title'].includes(field)) {
        const row = changed.get(id) || {...s.cards[id]};
        row[field] = c;
        changed.set(id,row);
      }
    }
    if (op !== 'set' || path[0] !== 'cards' || path.length !== 2 || !c || c.node) continue;
    if (!plan) {
      plan = structuredClone(s.plan);
      ops.push(['set',['plan'],plan]);
    }
    const id = 'wish-' + c.id;
    if (!plan.nodes[id] && Object.keys(plan.nodes).length < 120) {
      addNode(plan,{id,kind:'flow',title:clean(c.title).slice(0,120),text:clean(c.words).slice(0,1880)},c.from,at,s.members.find(m=>m.role==='lead').id);
      c.node = id;
    } else c.node = 'goal';
  }
  for (const card of changed.values()) {
    const n = (plan || s.plan).nodes[card?.node];
    if (!n || n.kind === 'needs-you') continue;
    const state = {now:'building',check:'building',done:'works',removed:'dropped',next:'planned',parked:'planned'}[card.column];
    if (state && n.state !== state) ops.push(['set',['plan','nodes',n.id,'state'],state]);
    if (n.id === 'wish-'+card.id && s.cards[card.id] && card.words !== s.cards[card.id].words) {
      ops.push(['set',['plan','nodes',n.id,'title'],clean(card.title).slice(0,120)],
        ['set',['plan','nodes',n.id,'text'],clean(card.words).slice(0,1880)]);
    }
  }
}

export function revise(p, change, by, at, members) {
  const id = key(change.id);
  const old = p.nodes[id];
  check(!['skill','needs-you','goal'].includes(old?.kind) && change.kind !== 'skill');
  const owner = change.kind === 'needs-you' ? 'owner' : change.owner || old?.owner || by;
  check(members.some(m=>m.id===owner));
  plain(change.why,400);
  const nodes = {...p.nodes};
  delete nodes[id];
  const node = addNode({...p,nodes},{...old,...change,id,kind:change.kind || old?.kind,title:change.title || old?.title,
    text:change.text ?? old?.text,items:change.items ?? old?.items},by,at,owner);
  if (old?.x !== undefined) Object.assign(node,{x:old.x,y:old.y});
  p.nodes[id] = node;
  return node;
}

export function report(s) {
  const titles = list => list.slice(-3).map(x=>x.title.slice(0,60)).join(', ') || 'none';
  const done = titles(Object.values(s.results));
  const next = titles(Object.values(s.cards).filter(c=>['now','check','next'].includes(c.column)).reverse());
  const needs = titles(Object.values(s.plan.nodes).filter(n=>n.state==='needs-you'));
  const spent = Math.max(0,...s.accounts.flatMap(a=>a.windows.map(w=>w.used)));
  const cust = s.customerMode ? ` Customer: ${s.customerMode}.` : '';
  return `Done: ${done}. Next: ${next}. Spent: ${spent}% of busiest limit. Needs you: ${needs}.${cust}`;
}
