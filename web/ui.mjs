// Only application-owned tag and class names. Strings become text nodes.
// True when the server runs on this same PC: there is no Mac to speak of.
export let alone = false;
export const setAlone = (value) => (alone = !!value);
export const hereText = (text) => text.replace(/The Mac’s|The Mac's/g, 'This PC’s').replace(/your Mac|the Mac\b/g, 'this PC').replace(/This Mac|MacBook/g, 'This PC').replace(/ on Mac\b/g, ' on this PC');
export const here = (text) => (alone ? hereText(text) : text);
export function el(tag, cls, ...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children.flat(Infinity).filter((x) => x != null && x !== false));
  return node;
}
export const div = (cls, ...kids) => el('div', cls, ...kids);
export const small = (...kids) => el('span', 'muted', ...kids);
export const row = (...kids) => div('row', ...kids);
export const gap = () => div('gap');
let timeout;
export function notice(message) {
  const box = document.querySelector('#notice');
  box.textContent = message;
  clearTimeout(timeout);
  timeout = setTimeout(() => (box.textContent = ''), 6000);
}
export function button(label, action, cls = '', title = '') {
  const b = el('button', cls, label);
  b.type = 'button';
  if (title) {
    b.title = title;
    b.setAttribute('aria-label', title);
  }
  b.onclick = async (e) => {
    if (b.working) return;
    b.working = true;
    try {
      await action(e);
    } catch (err) {
      notice(err.message);
    } finally {
      b.working = false;
    }
  };
  return b;
}
export function pick(title, options, value, change) {
  const select = el('select');
  select.title = title;
  select.setAttribute('aria-label', title);
  for (const [id, name, why] of options) {
    const o = new Option(name, id, false, id === value);
    o.disabled = !!why;
    if (why) o.title = why;
    select.add(o);
  }
  select.onchange = () => Promise.resolve(change(select.value)).catch((e) => notice(e.message));
  return select;
}
export function modal(title, ...nodes) {
  const d = el('dialog');
  d.append(
    row(
      el('h2', '', title),
      gap(),
      button('×', () => d.close(), '', 'Close'),
    ),
    ...nodes,
  );
  document.body.append(d);
  d.onclose = () => d.remove();
  d.showModal();
  return d;
}
const paths = {
  new: 'M13 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8 M10 14l1-4 9-8 2 2-9 9z',
  search: 'M17 10a7 7 0 1 0-14 0 7 7 0 0 0 14 0M15 15l6 6',
  work: 'M2 12h5l3-9 4 18 3-9h5',
  rooms:
    'M9 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0M21 5a3 3 0 1 0-6 0 3 3 0 1 0 6 0M21 19a3 3 0 1 0-6 0 3 3 0 1 0 6 0M9 11l6-5M9 13l6 5',
  folder: 'M2 5h7l2 2h11v13H2zM2 10h20',
  open: 'M2 5h7l2 2h10v3M2 5v15h18l3-10H5L2 20',
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 1 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v4',
  send: 'M12 20V4M5 11l7-7 7 7',
  plus: 'M12 4v16M4 12h16',
  sort: 'M3 6h18M6 12h12M9 18h6',
  side: 'M2 4h20v16H2zM9 4v16',
  panel: 'M2 4h20v16H2zM15 4v16',
  activity: 'M3 6h1m4 0h13M3 12h1m4 0h13M3 18h1m4 0h13',
  pc: 'M3 5h18v12H3zM1 20h22',
  shield: 'M12 2l8 4v7q0 4-8 9-8-5-8-9V6z',
  back: 'M15 5l-7 7 7 7',
  user: 'M16 7a4 4 0 1 0-8 0 4 4 0 1 0 8 0M4 21a8 7 0 0 1 16 0',
  plug: 'M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5',
  book: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z',
  bell: 'M6 16V10a6 6 0 0 1 12 0v6l2 2H4zM10 21h4',
  face: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M8 14q4 4 8 0M9 9h.01M15 9h.01',
  gauge: 'M4 18a9 9 0 1 1 16 0M12 14l4-4',
  moon: 'M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z',
  phone: 'M7 2h10v20H7zM11 18h2',
  info: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M12 11v6M12 7h.01',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2',
  bot: 'M3 6h18v10h-3v3h-2v-3H8v3H6v-3H3zM8 10v2m8-2v2',
};
export function icon(name) {
  if (name === 'alfred') return div('face', el('span', 'eyes', div('left'), div('right')));
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'),
    p = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  p.setAttribute('d', paths[name] || paths.bot);
  svg.append(p);
  return svg;
}
export const tool = (name, caption, fn, active = false) => button(icon(name), fn, active ? 'on' : '', caption);
export const compact = (n) =>
  n == null ? '—' : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);

// Same pixel silhouettes as apple/Shared/Sprites.swift.
const sprites = {
  claude: [
    '..##############..',
    '..##############..',
    '..###o######o###..',
    '#####o######o#####',
    '##################',
    '..##############..',
    '..##############..',
    '..##############..',
    '..##############..',
    '...#.#......#.#...',
    '...#.#......#.#...',
  ],
  codex: [
    '....########....',
    '..############..',
    '.##############.',
    '################',
    '###o############',
    '####o###########',
    '###o###oooo#####',
    '################',
    '.##############.',
    '..############..',
    '...##......##...',
    '...##......##...',
  ],
  antigravity: [
    '.......##.......',
    '......####......',
    '.....######.....',
    '....########....',
    '....#o####o#....',
    '...##o####o##...',
    '..############..',
    '.##############.',
    '#####......#####',
    '###..........###',
    '......#..#......',
    '.......##.......',
  ],
  orca: [
    '....#.#........#.#',
    '.....#.........###',
    '..#########.....#.',
    '.############..##.',
    '##o#############..',
    '##o#############..',
    '################..',
    '.##############...',
    '..############....',
    '...##....##.......',
  ],
  other: [
    '..##########..',
    '..##########..',
    '..#oo####oo#..',
    '..#oo####oo#..',
    '..##########..',
    '..###oooo###..',
    '..##########..',
    '...##....##...',
  ],
};
export function creature(kind, color = '#f2f0eb') {
  const key = kind?.toLowerCase();
  const rows = Object.hasOwn(sprites, key) ? sprites[key] : sprites.other;
  const canvas = el('canvas', 'creature');
  canvas.width = rows[0].length;
  canvas.height = rows.length;
  const paint = canvas.getContext('2d');
  paint.fillStyle = color;
  rows.forEach((line, y) =>
    [...line].forEach((c, x) => {
      if (c === '#') paint.fillRect(x, y, 1, 1);
    }),
  );
  canvas.setAttribute('aria-hidden', 'true');
  return canvas;
}
