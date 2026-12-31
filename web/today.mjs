// Today's feed, the files a chat made, and which account a project uses (as on the Mac and iPhone).
import { el, div, small, row, gap, button, modal, pick, notice } from './ui.mjs';
import { fetched } from './fetched.mjs';

export function today({ get, post, redraw, open }) {
  let saved = false;
  const all = fetched(() => get('feed', { limit: 40 }), redraw);
  const kept = fetched(() => get('feed', { limit: 40, saved: '1' }), redraw);
  const card = (i, page) =>
    div(
      'card feedItem',
      row(el('strong', 'clip', i.title), gap(), small([i.by, i.project].filter(Boolean).join(' · '))),
      i.hasImage
        ? Object.assign(el('img', 'feedImage'), { alt: i.title, loading: 'lazy', src: '/v1/feed/image?' + new URLSearchParams({ id: i.id, size: 'small' }) })
        : null,
      i.text ? el('p', '', i.text) : null,
      row(
        i.agentId ? button('Open chat', () => open(i.agentId), 'on') : null,
        i.url ? button('Copy link', async () => (await navigator.clipboard.writeText(i.url), notice('Copied.')), 'muted') : null,
        gap(),
        button(i.saved ? 'Saved' : 'Save', async () => {
          await post('feed/save', { id: i.id, on: !i.saved });
          page.again();
          if (page !== kept) kept.forget();
        }, i.saved ? 'on' : 'muted'),
      ),
    );
  return {
    again: () => (saved ? kept : all).again(),
    view: () => {
      const page = saved ? kept : all;
      return [
        row(
          el('h1', '', 'Today'),
          gap(),
          button('All', () => ((saved = false), redraw()), saved ? '' : 'on'),
          button('Saved', () => ((saved = true), redraw()), saved ? 'on' : ''),
        ),
        ...page.view((data) => (data.items.length ? data.items.map((i) => card(i, page)) : small(saved ? 'Nothing saved yet.' : 'Nothing new yet. What your agents make shows here.'))),
      ];
    },
  };
}

/** The files a chat and its helpers made. */
export async function madeFiles({ get }, agent) {
  const list = div('', small('Loading…'));
  modal('Files it made', list);
  try {
    const { artifacts } = await get('artifacts', { agent });
    list.replaceChildren(
      ...(artifacts.length
        ? artifacts.map((f) =>
            button([el('span', 'clip', f.name), gap(), small(f.kind)], async () => {
              const res = await fetch('/v1/artifact?' + new URLSearchParams({ id: f.id }));
              if (!res.ok) return notice('That file could not be read.');
              const blob = await res.blob();
              if (blob.type.startsWith('image/')) return modal(f.name, Object.assign(el('img', 'feedImage'), { alt: f.name, src: URL.createObjectURL(blob) }));
              if (blob.type.startsWith('text/')) return modal(f.name, el('pre', '', await blob.text()));
              modal(f.name, small('This kind of file opens on the computer that runs Crew.'));
            }, 'line'),
          )
        : [small('No files yet.')]),
    );
  } catch (e) {
    list.replaceChildren(small(e.message));
  }
}

/** Which account new chats of a project use, per tool. */
export function projectAccount({ get, post, redraw }) {
  const logins = fetched(() => get('logins'), redraw);
  return (project) =>
    logins.view((data) =>
      ['codex', 'claude'].map((tool) => {
        const own = data.accounts.filter((a) => a.tool === tool);
        if (own.length < 2) return null;
        return row(
          (tool === 'codex' ? 'Codex' : 'Claude') + ' account for this project',
          gap(),
          pick(
            'Account',
            [['', 'Automatic'], ...own.map((a) => [a.id, a.label])],
            data.defaults?.projects?.[tool + ':' + project] || '',
            async (account) => logins.set(await post('logins', { do: 'default', tool, project, account: account || null })),
          ),
        );
      }),
    );
}
