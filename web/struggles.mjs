// What went wrong: counted things and the person's own words. Nothing is sent unless they send it.
import { el, div, small, row, gap, button, notice, here } from './ui.mjs';

const copied = 'Copied. Paste it to whoever set up Crew for you, on WhatsApp for example.';
const empty = { count: 0, header: '', text: '', lines: [], weekly: { count: 0, show: false, text: '' } };

export function struggles({ get, post, redraw }) {
  let revision = 0,
    data = empty,
    draft = '',
    loaded = false,
    error = '',
    saving = false,
    loading = false,
    sentOnce = false;

  const load = async () => {
    if (loading) return;
    loading = true;
    error = '';
    const before = revision;
    try {
      const result = await get('struggles');
      if (revision !== before) return;
      data = result;
      loaded = true;
    } catch (e) {
      if (revision !== before) return;
      error = e?.message || 'Could not load the list.';
    } finally {
      loading = false;
    }
  };
  const ensure = () => {
    if (!loaded && !loading && !error) load().then(redraw);
  };
  const change = async (body) => {
    try {
      data = await post('struggles', body);
      revision++;
      error = '';
      if (body.do === 'add' && draft.trim() === body.text) draft = '';
      loaded = true;
    } catch (e) {
      notice(e?.message || here('Could not save that. Try again.'));
    }
    redraw();
  };
  const send = async () => {
    const text = data.text;
    if (!text || !data.count) return;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ text });
        return change({ do: 'sent' });
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const box = el('textarea', '');
      box.value = text;
      document.body.append(box);
      box.select();
      try {
        if (!document.execCommand('copy')) throw Error('Could not copy. Try again.');
      } finally {
        box.remove();
      }
    }
    notice(copied);
    await change({ do: 'sent' });
  };

  const add = async () => {
    const text = draft.trim();
    if (!text || saving) return;
    saving = true;
    try { await change({ do: 'add', text }); }
    finally { saving = false; }
  };

  const field = () => {
    const input = el('input', 'search strugglesText');
    input.type = 'text';
    input.maxLength = 500;
    input.placeholder = 'Something annoying? Write it here.';
    input.setAttribute('aria-label', 'Something annoying?');
    input.value = draft;
    input.oninput = () => (draft = input.value);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') add();
    };
    return input;
  };

  const page = () => {
    ensure();
    return [
      el('p', '', 'A small list of what went wrong, to show whoever set up Crew for you. It keeps counts of failures and whatever you write here. Never chats, prompts, paths, names or files. Nothing is sent unless you send it.'),
      error && row(small(error), button('Try again', () => load().then(redraw), 'on')),
      ...(data.lines.length
        ? data.lines.map((l) => row(el('span', 'clip', l.text), gap(), button('Remove', () => change({ do: 'remove', id: l.id }), 'muted')))
        : error ? [] : [small(loaded ? 'Nothing recorded.' : 'Loading…')]),
      row(field(), button('Add', add, 'on')),
      small('Your words are kept on this PC only. Mail addresses, links, paths and secrets are hidden as you type.'),
      row(gap(), data.count > 0 ? button('Clear all', () => change({ do: 'clear' }), 'muted') : null, data.count > 0 ? button('Send', send, 'pill') : null),
    ];
  };

  const weekly = () => {
    ensure();
    if (!data.weekly?.show) return null;
    return div(
      'row strugglesWeek',
      small(data.weekly.text),
      gap(),
      button('Send', async () => {
        if (sentOnce) return;
        sentOnce = true;
        try { await send(); } finally { sentOnce = false; }
      }, 'on'),
      button('Later', () => change({ do: 'later' }), 'muted'),
    );
  };

  return { page, weekly, load, ensure };
}
