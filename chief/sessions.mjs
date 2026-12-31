// The owner's agents, through the gateway. The rule is enforced here, not in any prompt:
// a direct order from the owner sends; everything else is a draft that needs their button.
import { cut, newId, normal, oneLine } from './util.mjs';
import { fence, mask } from './safety.mjs';

const DRAFT_LIFE = 24 * 3600_000;
const MAX_TEXT = 8000;

/** Proof that words were typed by the owner. Only chief.mjs mints these; a model's text never becomes one. */
const owned = new WeakSet();
export function ownerTurn(text) {
  const turn = Object.freeze({ text: String(text) });
  owned.add(turn);
  return turn;
}

const ORDER = /^\s*(?:hey,?\s+)?(?:(?:can|could) you\s+)?(?:please\s+)?(?:tell|ask|message|msg|ping|send(?:\s+(?:this\s+)?to)?)\s+(?:the\s+)?([\p{L}\p{N} ._/-]{1,40}?)\s*(:|,\s|\s+(?:to|that|if|whether)\s)\s*([\s\S]+)$/iu;

/** {who, text} when the message is plainly an order to pass something on. */
export function parseOrder(message) {
  const m = ORDER.exec(message);
  if (!m || /^(me|us|you|him|her|them|chief)$/i.test(m[1].trim())) return null;
  const word = m[2].trim().toLowerCase();
  const text = (word === 'if' || word === 'whether' ? `${word} ${m[3]}` : m[3]).trim();
  return { who: m[1].trim(), text };
}

export function createSessions({ gateway, now = Date.now }) {
  const drafts = new Map();

  async function leads() {
    const state = await gateway.state();
    return (state?.agents || []).filter((a) => !a.parentId && a.id !== 'chief');
  }

  /** Exactly one match, or none. A guess never gets a message. */
  async function find(name) {
    const want = normal(name).replace(/ (agent|session|lead)$/, '');
    if (!want) return { matches: [] };
    const all = await leads();
    const keys = (a) => [a.project, a.title, a.tool, `${a.tool} ${a.project}`, `${a.project} ${a.tool}`, `${a.project} ${a.title}`].map((k) => normal(k || ''));
    let matches = all.filter((a) => a.id === name || keys(a).includes(want));
    if (!matches.length && want.length > 2) matches = all.filter((a) => ` ${normal(`${a.project} ${a.title}`)} `.includes(` ${want} `));
    return { agent: matches.length === 1 ? matches[0] : null, matches };
  }

  async function deliver(agentId, text, requestId) {
    await gateway.send({ agent: agentId, text, requestId });
    return { ok: true };
  }

  return {
    leads,
    find,
    /** Short lines for the context pack and "what's running". */
    async lines() {
      return (await leads()).slice(0, 30)
        .map((a) => oneLine(`${a.project} (${a.tool}${a.model ? `, ${a.model}` : ''}): ${a.state}${a.team?.working ? `, ${a.team.working} workers` : ''} - ${cut(a.doing || a.title, 90)}`))
        .join('\n');
    },
    /** What an agent said, marked as data. */
    async read(agentId, limit = 8) {
      const chat = await gateway.chat({ agent: agentId, limit });
      return fence('agent chat', (chat.messages || []).filter((m) => m.role !== 'tool').map((m) => `${m.role}: ${cut(m.text, 600)}`).join('\n'));
    },
    /** Sends at once. Throws unless `turn` is the owner's own and `text` is a piece of exactly what they typed. */
    async order(turn, agent, text) {
      if (!owned.has(turn) || !text || !turn.text.includes(text)) throw new Error('Not a direct order from the owner.');
      if (text.length > MAX_TEXT) throw new Error('That message is too long.');
      return deliver(agent.id, text, newId('chief').replace(/_/g, '-'));
    },
    draft({ agent, text, from }) {
      for (const [id, d] of drafts) if (now() - d.at > DRAFT_LIFE || drafts.size >= 50) drafts.delete(id);
      const draft = { id: newId('d'), agentId: agent.id, name: oneLine(`${agent.project} ${agent.tool}`), text: mask(String(text).trim()).slice(0, MAX_TEXT), from, at: now() };
      drafts.set(draft.id, draft);
      return draft;
    },
    drop: (id) => drafts.delete(id),
    /** The owner pressed send. One press, one message. */
    async sendDraft(id) {
      const d = drafts.get(id);
      if (!d || now() - d.at > DRAFT_LIFE) throw new Error('That draft is gone.');
      drafts.delete(id);
      await deliver(d.agentId, d.text, d.id.replace(/_/g, '-'));
      return d;
    },
  };
}
