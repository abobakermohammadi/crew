// Accounts: add one, name it, hide or remove it. The sign-in itself is the tool's own, in the browser on the Mac.
import { el, div, small, row, gap, button, notice, here, pick } from './ui.mjs';
import { fetched } from './fetched.mjs';

export function accounts({ get, post, redraw, limits }) {
  let poll;
  const page = fetched(() => get('logins'), redraw);
  const change = async (body) => {
    const next = await post('logins', body);
    page.set(next);
    clearTimeout(poll);
    const watch = () =>
      (poll = setTimeout(async () => {
        const now = await get('logins').catch(() => null);
        if (now) page.set(now);
        if (!now || now.pending?.some((p) => p.state === 'waiting')) watch();
      }, 3000));
    watch();
  };
  return () =>
    page.view((data) => [
      (data.pending || []).map((p) =>
        div(
          'card',
          row(
            el('strong', '', p.tool === 'codex' ? 'Codex' : 'Claude'),
            small(p.state === 'waiting' ? here('Finish the sign-in in the browser on your Mac.') : p.why || p.state),
            gap(),
            p.state === 'confirm' ? button('Use it', () => change({ do: 'confirm', id: p.id }), 'pill') : null,
            ['waiting', 'confirm'].includes(p.state) ? button('Cancel', () => change({ do: 'cancel', id: p.id }), 'muted') : null,
          ),
        ),
      ),
      data.accounts.length ? limits(data.accounts) : small('No accounts yet.'),
      data.accounts.map((a) =>
        row(
          el('span', 'clip', a.label),
          small(a.signedIn === false ? 'Signed out' : a.source === 'orca' ? 'From Orca' : a.source === 'mac' ? here("The Mac's own login") : ''),
          gap(),
          button('Rename', () => {
            const name = prompt('Account name', a.name || a.label);
            if (name != null) return change({ do: 'rename', id: a.id, name });
          }),
          a.source
            ? button('Hide', () => change({ do: 'hide', id: a.id }), 'muted')
            : button('Remove', () => confirm(here('Remove ' + a.label + ' and sign it out on your Mac?')) && change({ do: 'remove', id: a.id, confirm: true }), 'muted'),
        ),
      ),
      (data.hidden || []).map((h) => row(el('span', 'clip muted', h.label), gap(), button('Show', () => change({ do: 'show', id: h.id })))),
      el('h4', '', 'Add an account'),
      row(
        ...['codex', 'claude'].map((tool) =>
          button(tool === 'codex' ? 'Codex' : 'Claude', () => {
            notice(here('A sign-in opens on your Mac.'));
            return change({ do: 'add', tool });
          }, 'on'),
        ),
      ),
    ]);
}

/** What Alfred knows about the owner: kept on the Mac, changed from here. */
export function memory({ get, post, redraw, onTour }) {
  const page = fetched(() => get('chief/memory'), redraw);
  const change = async (body) => page.set(await post('chief/memory', body));
  const entry = (m, pending) =>
    div(
      'card',
      el('div', '', m.body),
      row(
        small([m.kind, m.date?.slice(0, 10)].filter(Boolean).join(' · ')),
        gap(),
        pending ? button('Keep', () => change({ action: 'accept', id: m.id }), 'on') : null,
        button('Correct', () => {
          const body = prompt('Correct what Alfred knows', m.body);
          if (body != null && body.trim()) return change({ action: 'correct', id: m.id, body });
        }),
        button('Forget', () => change({ action: 'forget', id: m.id }), 'muted'),
      ),
    );
  return () =>
    page.view((data) => [
      onTour ? row('Welcome tour', gap(), button('Show me around again', () => onTour(), 'on')) : null,
      row('Remember new things', gap(), button(data.paused ? 'Off' : 'On', () => change({ action: 'pause', paused: !data.paused }), 'on')),
      data.profile ? el('p', 'muted', data.profile) : null,
      data.pending?.length ? [el('h4', '', 'Waiting for your yes'), ...data.pending.map((m) => entry(m, true))] : null,
      data.items.length ? data.items.map((m) => entry(m)) : small('Alfred has not noted anything yet.'),
    ]);
}

export function chatChoices({ accounts, defaults }, { kind, id }) {
  const key = kind + ':' + id;
  const value = defaults?.byAgent?.[key] ?? defaults?.chats?.[key] ?? defaults?.chats?.[id] ?? '';
  const options = [['', 'Use the usual account'], ['auto', 'Automatic']];
  for (const a of accounts.filter(a => a.tool === kind))
    options.push([a.id, a.label + (a.signedIn === false ? ' (signed out)' : ''), a.signedIn === false ? 'Signed out' : '']);
  if (!options.some(([id]) => id === value)) options.push([value, 'Account unavailable', 'Choose another account']);
  return { options, value };
}

export const chatChoice = ({ kind, id }, value) => ({ do: 'default', tool: kind, chat: id, account: value || null, useAll: value === 'auto' });

export function chatAccount({ get, post }, agent) {
  const box = div('line');
  async function load(value) {
    box.replaceChildren(small(value === undefined ? 'Loading accounts…' : 'Saving…'));
    try {
      const data = value === undefined ? await get('logins') : await post('logins', chatChoice(agent, value));
      const { options, value: selected } = chatChoices(data, agent);
      box.replaceChildren(row('Account for this chat', gap(), pick('Account for this chat', options, selected, load)));
    } catch {
      box.replaceChildren(small(value === undefined ? 'Couldn’t load accounts.' : 'Couldn’t save this account.'),
        button('Try again', () => load(value)));
    }
  }
  load();
  return box;
}
