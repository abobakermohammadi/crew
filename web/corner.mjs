// Bottom left: the person, with a small ring for the tightest limit (docs/SIMPLE.md 22).
import { el, div, gap, button, icon } from './ui.mjs';

/** The fullest window of all accounts and tools, 0 to 100, or null while nothing is read. */
export function tightest(accounts, tools) {
  const used = [...(accounts || []), ...(tools || [])].flatMap((a) => a.windows || []).map((w) => w.used).filter(Number.isFinite);
  return used.length ? Math.min(100, Math.max(...used)) : null;
}

export function ring(used) {
  const c = el('canvas', 'ring');
  c.width = c.height = 36;
  const g = c.getContext('2d');
  g.lineWidth = 5;
  const arc = (share, color) => {
    g.strokeStyle = color;
    g.beginPath();
    g.arc(18, 18, 14, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * share);
    g.stroke();
  };
  arc(1, '#ffffff22');
  if (used != null) arc(used / 100, used >= 75 ? '#d6910a' : '#f2f0eb');
  c.setAttribute('role', 'img');
  c.setAttribute('aria-label', used == null ? 'Limits not read yet' : 'Tightest limit ' + Math.round(used) + '% used');
  return c;
}

export function person(name, used, open) {
  return button(
    [el('span', 'initial', (name || 'You').trim().charAt(0).toUpperCase()), el('span', 'clip', name || 'You'), gap(), ring(used)],
    open,
    'person',
    'You and settings',
  );
}

/** The small menu above the corner; a click elsewhere or Escape closes it. `items`: [icon, label, right, run]. */
export function corner(items) {
  const menu = div('cornerMenu');
  menu.popover = 'auto';
  menu.append(
    ...items.map(([mark, label, right, run]) =>
      button([icon(mark), label, gap(), el('span', 'muted', right || '')], () => {
        menu.hidePopover();
        run();
      }),
    ),
  );
  document.querySelector('.cornerMenu')?.remove();
  document.body.append(menu);
  menu.showPopover();
}
