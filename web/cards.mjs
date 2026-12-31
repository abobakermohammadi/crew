// The small cards beside a chat (as on the Mac: CardLayout.swift, Cards.swift): three sizes, the owner's
// order by dragging, the column's width by its left edge.
import { el, div, small, row, gap, button } from './ui.mjs';

export const SIZES = ['line', 'normal', 'big'];
export const WIDTHS = [220, 460];
export const NORMAL = 300;
export const sizeOf = (prefs, key) => (SIZES.includes(prefs.cardSizes?.[key]) ? prefs.cardSizes[key] : 'normal');
export const sized = (size, by) => SIZES[Math.min(2, Math.max(0, SIZES.indexOf(size) + by))];
export const clampWidth = (n) => Math.min(WIDTHS[1], Math.max(WIDTHS[0], Math.round(n)));
/** The saved ones first, unknown names dropped, new cards at the end. */
export const fullOrder = (saved, keys) => [...new Set([...(saved || []).filter((k) => keys.includes(k)), ...keys])];
export function moved(order, key, onto) {
  const from = order.indexOf(key),
    to = order.indexOf(onto);
  if (from < 0 || to < 0 || from === to) return order;
  const out = order.filter((k) => k !== key);
  out.splice(to, 0, key);
  return out;
}

let dragged = null;
const ALL = ['space', 'limits', 'mac', 'working', 'todo'];

/** `cards`: {key, name, value, share, body(big), open}. In the side panel put-away ones have a Show button. */
export function column(cards, { prefs, set, panel }) {
  const order = fullOrder(prefs.cardOrder, ALL);
  const hidden = prefs.hidden || [];
  return order
    .map((key) => cards.find((c) => c.key === key))
    .filter(Boolean)
    .filter((c) => panel || !hidden.includes(c.key))
    .map((c) => {
      const size = sizeOf(prefs, c.key),
        away = hidden.includes(c.key);
      const resize = (to) => set({ cardSizes: { ...prefs.cardSizes, [c.key]: to } });
      const title = button(c.name, () => resize(size === 'big' ? 'line' : sized(size, 1)), 'cardName', c.name + ', ' + size + ' size. Click to change, drag to move.');
      title.draggable = true;
      title.ondragstart = (e) => {
        dragged = c.key;
        e.dataTransfer.setData('text/plain', c.key);
      };
      const step = (label, text, by, on) => {
        const b = button(text, () => resize(sized(size, by)), 'cardStep', label + ' ' + c.name);
        b.disabled = !on;
        return b;
      };
      const bar = el('progress', 'thin');
      bar.max = 1;
      bar.value = c.share || 0;
      const node = div(
        'card size-' + size,
        row(
          title,
          gap(),
          size === 'line' && c.value ? small(c.value) : null,
          step('Smaller', '−', -1, size !== 'line'),
          step('Bigger', '+', 1, size !== 'big'),
          button(panel ? (away ? 'Show' : 'Hide') : '×', () => set({ hidden: away ? hidden.filter((k) => k !== c.key) : [...hidden, c.key] }), panel ? 'muted' : 'cardStep', (away ? 'Show ' : 'Put away ') + c.name),
        ),
        size === 'line' ? (c.share != null ? bar : null) : c.body(size === 'big'),
      );
      node.dataset.card = c.key;
      node.ondragover = (e) => e.preventDefault();
      node.ondrop = (e) => {
        e.preventDefault();
        if (dragged) set({ cardOrder: moved(order, dragged, c.key) });
        dragged = null;
      };
      node.onclick = (e) => {
        if (!e.target.closest('button')) c.open?.();
      };
      return node;
    });
}

/** The column's left edge: pull to change its width, double click for the normal one. */
export function edge(prefs, set) {
  const bar = div('edge');
  bar.title = 'Width of the cards';
  bar.ondblclick = () => set({ cardWidth: 0 });
  bar.onpointerdown = (e) => {
    e.preventDefault();
    const from = e.clientX,
      wide = prefs.cardWidth || NORMAL;
    let now = wide;
    const move = (m) => {
      now = clampWidth(wide + from - m.clientX);
      // The page may have been drawn again since the pull began.
      const col = document.querySelector('.float');
      if (col) col.style.width = now + 'px';
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      set({ cardWidth: now });
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  };
  return bar;
}
