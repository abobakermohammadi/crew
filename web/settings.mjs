// Settings as a window over the app, the corner's menu and the line at an account's limit.
import { el, div, small, row, gap, button, modal, icon } from './ui.mjs';

// In their groups, with the words that find them.
const GROUPS = [['Profile', 'Accounts', 'Usage', 'Struggles', 'Plugins', 'Skills'], ['Appearance', 'Notifications'], ['Devices', 'This PC'], ['Alfred', 'Telegram', 'About']];
const ICONS = { Struggles: 'bell', Plugins: 'plug', Skills: 'book', Notifications: 'bell', Alfred: 'bot', Telegram: 'phone', Profile: 'face', Accounts: 'user', Usage: 'gauge', Appearance: 'moon', Devices: 'phone', 'This PC': 'pc', 'From others': 'folder', About: 'info' };
const WORDS = { Struggles: 'problems wrong failures errors report send bug', Plugins: 'connectors connect', Skills: 'skills claude codex opencode antigravity add remove', Notifications: 'notify alerts', Alfred: 'memory knows forget', Telegram: 'telegram bot alfred botfather phone', Profile: 'name you', Accounts: 'codex claude sign in login', Usage: 'limits reset week hours', Appearance: 'zoom size look sidebar cards', Devices: 'iphone watch mac pair connect away home tailscale android github share send', 'This PC': 'windows health memory storage apps', 'From others': 'pull requests contributions github pr others', About: 'version licences' };
let repoOwner = false;
export const setRepoOwner = (value) => (repoOwner = !!value);
export const matching = (query, { owner = repoOwner } = {}) => {
  const groups = owner ? [GROUPS[0], GROUPS[1], [...GROUPS[2], 'From others'], GROUPS[3]] : GROUPS;
  return groups.map((g) => g.filter((p) => (p + ' ' + WORDS[p]).toLowerCase().includes(query.trim().toLowerCase()))).filter((g) => g.length);
};
export const MODES = { ask: 'Ask me', edits: 'Edits are fine', plan: 'Plan first', full: 'Bypass permissions' };
/** The question before a chat may run without asking, as on the Mac. */
export const bypass = (mode) => 'Bypass permissions?\n' + (mode?.says || 'This tool can run commands and change files without asking again.');

let box, body, list, page, search;
/** `views[name]()` draws one page; `opened(name)` lets the app read what the page needs. */
export function settings(name, views, opened) {
  if (page !== name && body?.contains(document.activeElement)) document.activeElement.blur();
  page = name;
  if (!box?.isConnected || !box.open) {
    list = div('pageList');
    body = div('pageBody');
    search = el('input', 'pageSearch');
    search.type = 'search';
    search.placeholder = 'Search';
    search.setAttribute('aria-label', 'Search settings');
    search.oninput = () => drawList(views, opened);
    search.onkeydown = (e) => {
      const first = matching(search.value)[0]?.[0];
      if (e.key === 'Enter' && first) settings(first, views, opened);
    };
    box = modal('Settings', div('settingsSplit', div('pages', search, list), body));
    box.classList.add('settings');
    box.addEventListener('close', () => opened(null));
  }
  redraw(views, opened);
  opened(page);
}
export const settingsPage = () => (box?.open ? page : null);
export function redraw(views, opened) {
  if (!box?.open) return;
  // Words being typed are not taken away by the next read, unless the list is being filtered by them.
  const busy = document.activeElement;
  if (body.contains(busy) && busy.matches('input') && !busy.matches('.filter')) return;
  drawList(views, opened);
  const at = document.activeElement,
    typed = body.contains(at) && at.matches('input') ? [at.getAttribute('aria-label'), at.selectionStart] : null;
  body.replaceChildren(el('h3', '', page), ...[views[page]()].flat(Infinity).filter(Boolean));
  if (typed) {
    const again = body.querySelector('[aria-label="' + CSS.escape(typed[0]) + '"]');
    again?.focus();
    if (typed[1] != null) again?.setSelectionRange(typed[1], typed[1]);
  }
}

function drawList(views, opened) {
  list.replaceChildren(
    ...matching(search.value).flatMap((g, i) => [
      ...(i ? [el('hr')] : []),
      ...g.map((p) => button([icon(ICONS[p]), p], () => settings(p, views, opened), p === page ? 'on' : '')),
    ]),
  );
}

const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
/** A turn stopped at its account's limit: go on with another, or when it resets. Nothing by itself. */
export function limitLine(stop, choose) {
  if (!stop?.limited) return null;
  return div(
    'limitLine',
    el('p', 'muted', stop.goingOnAt ? 'Stopped at the limit. Goes on at ' + clock(stop.goingOnAt) + '.' : 'Stopped at this account’s limit.'),
    row(
      stop.account && button('Go on with ' + stop.account.label, () => choose('switch', stop.account.id), 'on', stop.account.left + ' % left'),
      stop.goingOnAt
        ? button('Don’t go on', () => choose('cancel'), 'on')
        : stop.resumeAt && button('Go on at ' + clock(stop.resumeAt), () => choose('wait'), 'on'),
    ),
  );
}
