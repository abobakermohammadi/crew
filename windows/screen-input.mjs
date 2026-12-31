// ScreenWire names -> a fixed numeric vocabulary on the child's private stdin.
// Text is UTF-16LE for KEYEVENTF_UNICODE, never a command line or clipboard item.
const codes = {
  return: 13, enter: 13, tab: 9, space: 32, delete: 8, backspace: 8, esc: 27, forwarddelete: 46,
  left: 37, up: 38, right: 39, down: 40, home: 36, end: 35, pageup: 33, pagedown: 34, win: 91,
  ';': 186, '=': 187, ',': 188, '-': 189, '.': 190, '/': 191, '`': 192, '[': 219, '\\': 220, ']': 221, "'": 222,
};
const modifiers = { shift: 1, ctrl: 2, alt: 4, win: 8, cmd: 8 };
const shifted = '~!@#$%^&*()_+{}|:"<>?';
const base = "`1234567890-=[]\\;',./";
const unit = (n) => Number.isFinite(n) && n >= 0 && n <= 1;

export function inputLine(m) {
  if (m.t === 'release') return 'release';
  if (m.t === 'text' || m.t === 'paste') {
    if (typeof m.text !== 'string' || !m.text.length || m.text.length > 8192 || m.text.includes('\0')) return;
    return 'text ' + Buffer.from(m.text, 'utf16le').toString('base64');
  }
  const mods = m.mods ?? [];
  if (!Array.isArray(mods) || mods.length > 4 || !mods.every((k) => typeof k === 'string' && Object.hasOwn(modifiers, k))) return;
  let mask = mods.reduce((v, k) => v | modifiers[k], 0);
  if (m.t === 'key') {
    let k = m.key;
    if (typeof k !== 'string') return;
    if (k.length === 1 && shifted.includes(k)) mask |= 1, k = base[shifted.indexOf(k)];
    if (/^[A-Z]$/.test(k)) mask |= 1;
    k = k.toLowerCase();
    const vk = /^[a-z0-9]$/.test(k) ? k.toUpperCase().charCodeAt(0)
      : /^f([1-9]|1[0-2])$/.test(k) ? 111 + Number(k.slice(1)) : Object.hasOwn(codes, k) && codes[k];
    if (!vk || (vk === 46 && (mask & 6) === 6)) return;
    return `key ${mask} ${vk}`;
  }
  if (!unit(m.x) || !unit(m.y)) return;
  const point = `${Math.round(m.x * 1000000)} ${Math.round(m.y * 1000000)}`;
  if (m.t === 'move') return 'move ' + point;
  if (m.t === 'scroll') {
    const { dx = 0, dy = 0 } = m;
    if (![dx, dy].every((v) => Number.isFinite(v) && Math.abs(v) <= 1)) return;
    return `scroll ${point} ${mask} ${Math.round(dx * 1200)} ${Math.round(dy * 1200)}`;
  }
  if (['down', 'up', 'click'].includes(m.t) && ['left', 'right'].includes(m.b)) {
    return `${m.t} ${point} ${mask} ${m.b === 'right' ? 1 : 0} ${[2, 3].includes(m.n) ? m.n : 1}`;
  }
}
