// The field's rules (as on the Mac: Keys.swift, SlashList.swift, MentionList.swift) and its two lists.
import { el, div, small, button, icon } from './ui.mjs';

/** "/name" being typed at the start of the field, else null. */
export const slashAsk = (text) => (/^\/\S*$/.test(text) ? text.slice(1) : null);
/** "@words" being typed at the end of the field: {query, length}, else null. */
export function fileAsk(text) {
  const m = /(?:^|[^\p{L}\p{N}_])(@(?:"([^"]*)|([^\s"]*)))$/u.exec(text);
  return m ? { query: m[2] ?? m[3], length: m[1].length } : null;
}
/** By name, the start first; the help text only when no name matches. */
export function commandsFor(all, query) {
  const q = query.toLowerCase();
  if (!q) return all;
  const name = (c) => c.name.toLowerCase();
  const named = [...all.filter((c) => name(c).startsWith(q)), ...all.filter((c) => !name(c).startsWith(q) && name(c).includes(q))];
  return named.length ? named : all.filter((c) => (c.about + ' ' + (c.hint || '')).toLowerCase().includes(q));
}
export function filesFor(all, query) {
  const q = query.trim().toLowerCase();
  const rank = (f) => {
    const path = f.path.toLowerCase(),
      name = path.split('/').pop();
    return name.startsWith(q) ? 3 : name.includes(q) ? 2 : path.includes(q) ? 1 : 0;
  };
  return (q ? all.filter(rank).sort((a, b) => rank(b) - rank(a)) : all).slice(0, 8);
}
export const needsWords = (c) => !!c.hint && (c.hint.includes('<') || !c.hint.trim().startsWith('['));
export function withFile(file, text) {
  const path = file.path + (file.kind === 'folder' ? '/' : '');
  const word = /\s/.test(path) ? '@"' + path + '"' : '@' + path;
  return text.slice(0, text.length - (fileAsk(text)?.length || 0)) + word + ' ';
}
/** Up and Down through what was said before. null: the arrow is not ours. */
export function recall(history, at, field, up) {
  const said = history.filter((t, i) => t !== history[i - 1]);
  const here = at != null && said[said.length - 1 - at] === field ? at : null;
  if (here == null && field) return null;
  if (up) {
    const next = (here ?? -1) + 1;
    return next < said.length ? { at: next, text: said[said.length - 1 - next] } : null;
  }
  if (here == null) return null;
  return here === 0 ? { at: null, text: '' } : { at: here - 1, text: said[said.length - here] };
}
/** Where Ctrl+Return sends the words. */
export function ctrlWay(a, hasFiles) {
  if (a?.state !== 'working') return {};
  // Files cannot go into a running turn, and stopping it would lose them.
  if (hasFiles) return {};
  return a.canSteer ? { steer: true } : a.canStop ? { interrupt: true } : {};
}

const loaded = new Map();
let shown = { key: '', sel: 0, closed: '' };

/**
 * The "/" or "@" list above the field. `load(kind)` asks the server, `write(text)` puts words in the field,
 * `send()` sends them. Returns {node, draw, key}: `key` is true when the press was the list's.
 */
export function suggestions({ input, key, load, write, send }) {
  const node = div('suggest');
  let items = [],
    kind = '';
  function choose(item) {
    shown.closed = input.value;
    if (kind === 'commands') {
      write('/' + item.name + (needsWords(item) ? ' ' : ''));
      if (!needsWords(item)) send();
    } else write(withFile(item, input.value));
  }
  function draw() {
    const slash = slashAsk(input.value),
      file = slash == null ? fileAsk(input.value) : null;
    kind = slash != null ? 'commands' : file ? 'files' : '';
    const id = key + ' ' + kind;
    if (shown.key !== id) shown = { key: id, sel: 0, closed: '' };
    if (!kind) {
      loaded.delete(key + ' commands');
      loaded.delete(key + ' files');
    } else if (!loaded.has(id)) {
      loaded.set(id, []);
      load(kind).then(
        (all) => {
          loaded.set(id, all);
          if (node.isConnected) draw();
        },
        () => loaded.delete(id),
      );
    }
    const rawAll = loaded.get(id) || [];
    const all = kind === 'commands' && !rawAll.some((c) => c.name === 'tour')
      ? [...rawAll, { name: 'tour', about: "Show Alfred's welcome tour", source: 'built in' }]
      : rawAll;
    items = !kind || shown.closed === input.value ? [] : slash != null ? commandsFor(all, slash).slice(0, 50) : filesFor(all, file.query);
    shown.sel = Math.min(shown.sel, Math.max(0, items.length - 1));
    node.setAttribute('aria-label', kind === 'commands' ? 'Slash commands' : 'Files and folders');
    node.hidden = !items.length;
    node.replaceChildren(
      ...items.map((item, i) => {
        const b = button(
          kind === 'commands'
            ? [el('span', '', '/' + item.name), item.hint && small(item.hint), el('span', 'clip muted about', item.about)]
            : [icon(item.kind === 'folder' ? 'folder' : 'changes'), el('span', 'clip', item.path)],
          () => choose(item),
          i === shown.sel ? 'on' : '',
        );
        // The field keeps the cursor.
        b.onmousedown = (e) => e.preventDefault();
        return b;
      }),
    );
    node.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }
  function press(e) {
    if (node.hidden || !items.length || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') shown.sel = (shown.sel + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
    else if (e.key === 'Escape') shown.closed = input.value;
    else if (e.key === 'Enter' || e.key === 'Tab') return (choose(items[shown.sel]), true);
    else return false;
    draw();
    return true;
  }
  node.hidden = true;
  return { node, draw, key: press };
}

// The preferences request is limited in bytes, including non-ASCII text.
export function savedDrafts(drafts) {
  const kept = [...drafts].filter(([, v]) => v.text?.trim()).slice(-20).map(([k, v]) => [k, v.text]);
  const encoder = new TextEncoder();
  while (encoder.encode(JSON.stringify(kept)).length > 40000) kept.shift();
  return Object.fromEntries(kept);
}
