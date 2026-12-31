// Under a message: Copy, Edit, Try again, Fork, Undo. Copy on code blocks. The words Ctrl+F marks.
import { el, div, small, row, gap, button, modal, notice } from './ui.mjs';

const copy = (text) => navigator.clipboard.writeText(text).then(() => notice('Copied.'));

/** A message with its own row of actions; `acts` leaves out what this chat cannot do. */
export function withActions(message, body, acts) {
  for (const pre of body.querySelectorAll?.('pre') || []) {
    const box = div('code');
    pre.replaceWith(box);
    box.append(pre, button('Copy', () => copy(pre.textContent), 'copy'));
  }
  return div(
    'msg ' + message.role,
    body,
    div(
      'actions',
      button('Copy', () => copy(message.text)),
      acts.map(([label, run]) => button(label, run)),
    ),
  );
}

/** "Undo from here": the files listed first, put back on a yes, and that can be taken back too. */
export async function undo(message, look, apply) {
  const found = await look(message);
  if (!found.available) return notice('Nothing to undo from here.');
  const names = (title, list) => (list?.length ? [small(title), ...list.slice(0, 8).map((p) => div('clip', p))] : []);
  const body = div('');
  const dialog = modal('Undo from here?', body);
  const show = (turn, done) =>
    body.replaceChildren(
      ...(done
        ? [el('p', '', done.restored.length + (done.restored.length === 1 ? ' file put back' : ' files put back')), ...names('Left as they are, changed since:', done.kept)]
        : [...found.files.map((f) => row(div('clip', f.path), gap(), small(f.action))), ...names('Stay as they are, changed since:', found.kept)]),
      row(
        gap(),
        button(done ? 'Put back' : 'Undo', async () => {
          const result = await apply(turn);
          if (done) return dialog.close();
          show(result.undo, result);
        }, 'pill'),
      ),
    );
  show(found.turn);
}

export const hits = (word, messages) => {
  const w = word.trim().toLowerCase();
  return w.length < 2 ? [] : messages.filter((m) => m.role !== 'tool' && m.text?.toLowerCase().includes(w));
};

/** Marks the word wherever it stands in the messages, without touching the page's own nodes. */
export function mark(root, word) {
  globalThis.CSS?.highlights?.delete('found');
  const w = word.trim().toLowerCase();
  if (w.length < 2 || !globalThis.Highlight) return;
  const ranges = [];
  for (const message of root.querySelectorAll('.msg')) {
    const walk = document.createTreeWalker(message.firstChild, NodeFilter.SHOW_TEXT);
    for (let n = message.firstChild.nodeType === 3 ? message.firstChild : walk.nextNode(); n; n = walk.nextNode()) {
      const text = n.data.toLowerCase();
      for (let i = text.indexOf(w); i >= 0; i = text.indexOf(w, i + w.length)) {
        const range = new Range();
        range.setStart(n, i);
        range.setEnd(n, i + w.length);
        ranges.push(range);
      }
    }
  }
  CSS.highlights.set('found', new Highlight(...ranges));
}
