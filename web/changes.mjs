// A diff in colours, and the Commit form (as on the Mac: DiffColors.swift, ChangesBar.swift). Committing only
// ever happens on the owner's click, with the listed files; nothing is pushed.
import { el, div, small, row, gap, button, modal } from './ui.mjs';

export const lineClass = (line) => (line.sign === '+' ? 'add' : line.sign === '-' ? 'del' : 'same');

export function diff(file) {
  modal(
    file.path,
    file.diff?.length
      ? el('pre', 'diffView', file.diff.map((l) => el('span', lineClass(l), (l.sign === '-' ? '−' : l.sign) + ' ' + l.text)))
      : el('p', '', file.why || file.status || 'No preview available.'),
    ...(file.truncated ? [small('Only some changes are shown.')] : []),
  );
}

/** `load()` reads {files:[{path,status,why}], message}; `send(message, files)` commits. */
export async function commitForm(load, send) {
  const body = div('', small('Reading the changes…'));
  modal('Commit', body).classList.add('commit');
  let plan;
  try {
    plan = await load();
  } catch (e) {
    return body.replaceChildren(small(e.message));
  }
  const message = el('textarea', 'message');
  message.value = plan.message || '';
  message.rows = 3;
  message.maxLength = 4000;
  message.placeholder = 'What the commit is for';
  const left = new Set();
  const chosen = () => plan.files.filter((f) => !f.why && !left.has(f.path)).map((f) => f.path);
  const go = button('', async () => {
    const result = await send(message.value, chosen());
    body.replaceChildren(el('p', '', 'Committed ' + result.commit), small('Nothing was pushed.'));
  }, 'pill');
  const count = () => {
    const n = chosen().length;
    go.textContent = 'Commit ' + n + (n === 1 ? ' file' : ' files');
    go.disabled = !n || !message.value.trim();
  };
  message.oninput = count;
  body.replaceChildren(
    message,
    div(
      'commitFiles',
      plan.files.map((f) => {
        const box = el('input');
        box.type = 'checkbox';
        box.checked = !f.why;
        box.disabled = !!f.why;
        box.onchange = () => {
          box.checked ? left.delete(f.path) : left.add(f.path);
          count();
        };
        return el('label', 'row', box, div('grow', div('clip', f.path), f.why ? div('warn', f.why) : null));
      }),
    ),
    ...(plan.files.length ? [] : [small('Nothing to commit.')]),
    row(gap(), go),
  );
  count();
}
