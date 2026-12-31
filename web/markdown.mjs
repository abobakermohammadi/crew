import { el, div } from './ui.mjs';

// Deliberately no HTML, remote images or active links.
export function inline(text) {
  return text
    .split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g)
    .map((s, i) =>
      i % 2 ? (s.startsWith('*') ? el('strong', '', s.slice(2, -2)) : el('code', '', s.slice(1, -1))) : s,
    );
}
const cells = (s) =>
  s
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((x) => x.trim());
export function markdown(text = '') {
  const out = div('md'),
    lines = text.replaceAll('\r', '').split('\n');
  let list;
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i],
      item = s.match(/^\s*([-*+]|\d+\.)\s+(.+)$/);
    if (item) {
      const kind = item[1].length > 1 ? 'ol' : 'ul';
      if (list?.localName !== kind) out.append((list = el(kind)));
      list.append(el('li', '', inline(item[2])));
      continue;
    }
    list = null;
    if (s.startsWith('```')) {
      const code = [];
      while (++i < lines.length && !lines[i].startsWith('```')) code.push(lines[i]);
      out.append(el('pre', '', code.join('\n')));
    } else if (
      s.includes('|') &&
      lines[i + 1]?.includes('-') &&
      cells(lines[i + 1]).every((x) => /^:?-+:?$/.test(x))
    ) {
      const tr = (line, type) =>
        el(
          'tr',
          '',
          cells(line).map((c) => el(type, '', inline(c))),
        );
      const table = el('table', '', tr(s, 'th'));
      i++;
      while (lines[i + 1]?.includes('|')) table.append(tr(lines[++i], 'td'));
      out.append(div('wide', table));
    } else if (s.trim()) {
      const heading = /^#{1,6} +/.test(s) || /^\*\*[^*]+\*\*$/.test(s);
      out.append(el(heading ? 'h3' : 'p', '', inline(s.replace(/^#{1,6} +/, ''))));
    }
  }
  return out;
}
