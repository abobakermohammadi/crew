// A single atomic snapshot. The profile is a projection, never a second copy to erase.
import fs from 'node:fs';
import path from 'node:path';
import { dayOf, mkdir, newId, normal, sha, writeJson } from '../util.mjs';
import { eligible } from '../safety.mjs';

const KINDS = ['rule', 'preference', 'fact', 'skill'];
const canonical = body => normal(body.normalize('NFKC')).replace(/\s+/g, ' ').trim()
  .replace(/^(?:(?:remember|note)(?: that)? |(?:btw|actually|now) )+/, '')
  .replace(/^(i|we) (?:now|usually) /, '$1 ');
const mark = (body) => sha(canonical(body));

// Only replace when the subject is clear. A preference for tea shouldn't replace a preference for terse answers.
export function subject(body) {
  const s = canonical(body).replace(/^(?:i|we) /, '');
  const decision = /^(?:decided|agreed|chose|picked|settled on|will use) (.+?) for (.+)$/.exec(s);
  if (decision) return 'decision ' + decision[2];
  if (/^(?:prefer|like|use|want) (?:the )?(?:dark|light|system) (?:theme|mode)$/.test(s)) return 'theme';
  if (/^(?:my (?:current )?goal is|aim to) /.test(s)) return 'goal';
  if (/^my (?:main |current )?project is /.test(s)) return 'project';
  const name = /^my (.{1,48}?) (?:is|are) /.exec(s);
  if (name) return 'my ' + name[1];
  if (/\b(?:answers?|responses?|replies|messages?)\b/.test(s) && /\b(?:prefer|like|want|keep|use)\b/.test(s)) return 'reply style';
  if (/^(?:use|work on|own|have) (?:an? |the )?(?:macbook|mac|imac|windows pc|laptop)\b/.test(s)) return 'computer';
  if (/^(?:use|own|have) (?:an? |the )?(?:iphone|pixel|android|phone)\b/.test(s)) return 'phone';
  if (/^(?:speak|reply in|answer in|prefer) (english|spanish|german|french|turkish|persian|arabic)\b/.test(s)) return 'language';
  if (/^(?:prefer|like|love|want) (?:tea|coffee|espresso)$/.test(s)) return 'drink';
  return '';
}

export function createMemory({ dir, now = Date.now, erase = () => {} }) {
  const folder = mkdir(dir);
  fs.chmodSync(folder, 0o700);
  const file = path.join(folder, 'memory.json');
  // Fail closed on unreadable state: losing the block list would re-enable forgotten facts.
  const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) :
    { items: [], blocked: [], paused: false, since: 0, wins: {} };
  if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
  const persist = () => writeJson(file, state);
  const list = (status = 'active') => state.items.filter(m => m.status === status);
  const history = [];
  const denied = new Set(state.blocked);
  const blocked = body => denied.size > 0 && denied.has(mark(body));
  function remove(m) {
    state.items = state.items.filter(item => item.id !== m.id);
    if (!blocked(m.body)) {
      const digest = mark(m.body);
      denied.add(digest);
      state.blocked.push(digest);
    }
    erase(m.body);
  }

  // Upgrade the old Markdown store once. Old review prose had no trustworthy evidence.
  const legacy = fs.readdirSync(folder).filter(n => /^mem_[\w-]+\.md$/.test(n));
  for (const name of legacy) {
    const old = path.join(folder, name);
    if (!fs.lstatSync(old).isFile()) continue;
    const [, head, raw] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(fs.readFileSync(old, 'utf8')) || [];
    if (!head) continue;
    const field = key => head.split('\n').find(l => l.startsWith(key + ': '))?.slice(key.length + 2);
    if (name !== field('id') + '.md' || !['owner', 'review'].includes(field('source'))) continue;
    const body = raw.trim(), kind = field('kind'), at = Number(field('at'));
    if (field('status') === 'forgotten' || !eligible(body)) remove({ body });
    else if (field('source') === 'owner' && field('status') === 'active' && KINDS.includes(kind) && at &&
      !state.items.some(m => mark(m.body) === mark(body))) {
      state.items.push({ id: name.slice(0, -3), kind, at, date: dayOf(at), body, source: 'owner', status: 'active' });
    }
    state.items = state.items.filter(m => !blocked(m.body)).sort((a, b) => a.at - b.at);
    persist();
    fs.unlinkSync(old);
  }

  function save({ kind, body, source, status = 'active', replaces, at = now(), chat = 'chief', message }) {
    if (!KINDS.includes(kind) || !['owner', 'review'].includes(source) || !['active', 'pending'].includes(status) ||
      !eligible(body) || !canonical(body)) return { result: 'refused', why: 'I can’t save that safely. Leave out secrets and private details.' };
    body = body.trim();
    if (blocked(body)) return { result: 'refused', why: 'You asked me to forget that.' };
    if (source === 'review' && (state.paused || at <= state.since)) return { result: 'refused' };
    const key = subject(body);
    const old = replaces ? state.items.find(m => m.id === replaces) :
      key && state.items.find(m => m.status === status && m.kind !== 'skill' && subject(m.body) === key);
    if (replaces && !old) return { result: 'missing' };
    if (replaces && key && state.items.some(m => m !== old && m.status === status && subject(m.body) === key))
      return { result: 'refused' };
    const twin = state.items.find(m => mark(m.body) === mark(body));
    if (twin) return { result: 'duplicate', memory: twin };
    if (!replaces && old && (old.at > at || (source === 'review' && old.source === 'owner' && old.at === at))) return { result: 'stale' };
    if (!old && list(status).length >= 200) return { result: 'refused', why: 'Memory is full. Tell me what to forget.' };
    if (old) remove(old);
    const memory = { id: newId('mem'), kind, status, date: dayOf(at), at, source, chat, message, body };
    state.items.push(memory);
    state.items.sort((a, b) => a.at - b.at);
    persist();
    history.push(memory.id);
    if (history.length > 200) history.shift();
    return { result: status === 'active' ? 'saved' : 'pending', memory };
  }

  function forget(id) {
    const m = state.items.find(x => x.id === id);
    if (!m) return null;
    remove(m);
    persist();
    return m;
  }
  function section(items, limit, included = new Set()) {
    let text = '';
    for (const m of items) {
      const line = `- [${m.kind}, ${m.date}, ${m.chat || m.source}] ${m.body}\n`;
      if (text.length + line.length <= limit) {
        text += line;
        included.add(m.id);
      }
    }
    return text.trim();
  }
  const profile = included => section(list().reverse().filter(m => m.kind !== 'skill' && (m.kind !== 'fact' ||
    /^(?:my |i |we |i'm )/i.test(m.body))).sort((a, b) => Number(b.kind === 'rule') - Number(a.kind === 'rule')), 1200, included);
  return {
    list, save, forget, blocked, profile,
    snapshot: () => ({ paused: state.paused, profile: profile(), items: list(), pending: list('pending') }),
    paused: () => state.paused,
    since: () => state.since,
    pause(value) {
      if (value !== state.paused) {
        state.paused = value;
        state.since = now();
        persist();
      }
    },
    correct(id, body) {
      const old = state.items.find(m => m.id === id);
      return old ? save({ kind: old.kind, body, source: 'owner', status: old.status, replaces: id, chat: 'editor' }) : { result: 'missing' };
    },
    approve(id) {
      const m = list('pending').find(x => x.id === id);
      if (!m || list().length >= 200) return null;
      const key = subject(m.body);
      const previous = key && list().find(x => subject(x.body) === key);
      if (previous) remove(previous);
      m.status = 'active';
      persist();
      return m;
    },
    // Count distinct evidence, never the number of scans. Categories come from a fixed vocabulary.
    win(category, evidence) {
      const ids = state.wins[category] ??= [];
      if (ids.length < 3 && !ids.includes(evidence)) {
        ids.push(evidence);
        persist();
      }
      return ids.length >= 3;
    },
    find(words) {
      const want = normal(words).split(' ').filter(w => w.length > 2);
      if (!want.length) return words.trim() ? null : list().at(-1);
      return list().reverse().find(m => want.every(w => normal(m.body).includes(w)));
    },
    undo() {
      const id = history.pop();
      return id && forget(id);
    },
    text(maxChars = 3000) {
      const included = new Set();
      const p = profile(included);
      const rest = list().reverse().filter(m => !included.has(m.id));
      return [p && 'Profile\n' + p, rest.length && 'Facts and accepted recipes\n' + section(rest, 2950 - p.length)]
        .filter(Boolean).join('\n').slice(0, Math.max(0, Math.min(3000, maxChars)));
    },
  };
}
