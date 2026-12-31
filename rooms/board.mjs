// The owner's board: every wish is a card, in their own words. No card disappears by itself, a new
// one never pushes a running or earlier one aside, and every agent sees all the open ones.
export const COLUMNS = ['next', 'now', 'check', 'done', 'parked'];
export const BOARD_LIMIT = 3000;
export const MAX_OPEN = 200;
const clip = (s, n) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s);
const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// What the owner took off the table themselves: removed, parked by hand, or a yes taken back.
export const takenBack = (c) => c.column === 'removed' || (c.column === 'parked' && /^You /.test(c.why || ''));

const FILLER = new Set(['a', 'an', 'the', 'and', 'or', 'to', 'of', 'in', 'on', 'it', 'is', 'be', 'add', 'make', 'please', 'also', 'can', 'you', 'we', 'me', 'my', 'some', 'with', 'for', 'that', 'this', 'new']);
const terms = (s) => new Set(String(s ?? '').normalize('NFKD').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !FILLER.has(w)));
/** How much of the shorter one is in the other, 0 to 1. */
export function overlap(a, b) {
  const [x, y] = [terms(a), terms(b)];
  if (!x.size || !y.size) return flat(a).toLowerCase() === flat(b).toLowerCase() ? 1 : 0;
  return [...x].filter((w) => y.has(w)).length / Math.min(x.size, y.size);
}
export const sameWish = (words, card) => Math.max(overlap(words, card.title), overlap(words, card.words)) >= 0.6;
const sentences = (text) => String(text).split(/(?<=[.!?])\s+|\n+/);

/**
 * May the lead put this wish of an earlier message back on the board? 'no': it is there, or the owner
 * took it back. 'ask': it may be what they took back. 'yes': it is something else.
 */
export function mayAdd(room, words, message) {
  const all = Object.values(room.cards || {});
  if (all.some((c) => sameWish(words, c))) return 'no';
  const near = (c) => Math.max(overlap(words, c.title), overlap(words, c.words)) > 0.3 ||
    (c.source === message?.id && sentences(message.text).some((s) => s.includes(words) && overlap(s, c.words) >= 0.6));
  return all.filter(takenBack).some(near) ? 'ask' : 'yes';
}

export const cardsOf = (room) => Object.values(room.cards || {}).sort((a, b) => a.order - b.order || a.at - b.at);
export const openCards = (room) => cardsOf(room).filter((c) => !['done', 'removed'].includes(c.column));
export const nextCards = (room) => cardsOf(room).filter((c) => c.column === 'next');

/** Every open card, however many: they get shorter, never fewer. The member's own card is in full. */
export function boardText(room, own) {
  const open = openCards(room);
  if (!open.length && !cardsOf(room).some(takenBack)) return '';
  const each = Math.max(24, Math.floor(BOARD_LIMIT / Math.max(1, open.length)) - 16);
  const lines = open.map((c) => `- [${c.id}] ${c.column}: ${clip(flat(c.title), each)}`);
  const mine = own && room.cards[own];
  const done = cardsOf(room).filter((c) => c.column === 'done').length;
  const back = cardsOf(room).filter(takenBack).slice(-10);
  return [
    `THE BOARD (the truth; the chat is only talk). Open cards in order${done ? `, ${done} already done` : ''}:`,
    ...lines,
    back.length ? `Taken back by the owner (never add, plan or build these again): ${back.map((c) => clip(flat(c.title), 60)).join('; ')}` : '',
    mine && mine.column !== 'removed' ? `YOUR CARD [${mine.id}], ${mine.from === 'owner' ? "in the owner's words" : `suggested by ${mine.from} and approved by the owner`}: ${mine.words}\nDo what this card says and nothing beyond it.` : '',
  ].filter(Boolean).join('\n');
}

/** One new card at the end of Next (or at the front). Returns [id, op]. */
export function newCard(room, { words, title, from = 'owner', at, front = false, source }) {
  const all = Object.values(room.cards || {});
  const n = all.reduce((top, c) => Math.max(top, Number(c.id.slice(1)) || 0), 0) + 1;
  const orders = all.map((c) => c.order);
  const order = front ? Math.min(0, ...orders) - 1 : Math.max(0, ...orders) + 1;
  const id = `c${n}`;
  return [id, ['set', ['cards', id], { id, at, from, words: String(words).slice(0, 2000), title: clip(flat(title || words), 120), column: 'next', order, taskIds: [], ...(source ? { source } : {}) }]];
}

/** The order number that puts a card before `before`, or at the end. */
export function orderBefore(room, id, before) {
  const list = cardsOf(room).filter((c) => c.id !== id);
  const i = list.findIndex((c) => c.id === before);
  if (i === -1) return Math.max(0, ...list.map((c) => c.order)) + 1;
  return i === 0 ? list[0].order - 1 : (list[i - 1].order + list[i].order) / 2;
}
