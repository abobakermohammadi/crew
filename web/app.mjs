import * as stage from './stage.mjs';
import { el, div, small, row, gap, button, pick, modal, icon, tool, compact, notice, creature, here, alone, setAlone } from './ui.mjs';
import { markdown } from './markdown.mjs';
import { savedDrafts, ctrlWay, recall, suggestions } from './field.mjs';
import { asks, digit } from './asks.mjs';
import { plugins, proposals } from './plugins.mjs';
import { skills } from './skills.mjs';
import { accounts as accountsPage, memory, chatAccount } from './accounts.mjs';
import { news, tell } from './alerts.mjs';
import { notes } from './notes.mjs';
import { welcome } from './welcome.mjs';
import { phone, away, cleaning, clicks, fromOthers } from './pc.mjs';
import { today, madeFiles, projectAccount } from './today.mjs';
import { struggles as strugglesPage } from './struggles.mjs';
import { telegram as telegramPage } from './telegram.mjs';
import { settings, settingsPage, redraw, limitLine, bypass, MODES, setRepoOwner } from './settings.mjs';
import { person, corner, tightest } from './corner.mjs';
import { column, edge, NORMAL, clampWidth } from './cards.mjs';
import { diff, commitForm } from './changes.mjs';
import { withActions, undo, hits, mark } from './messages.mjs';
import { snapOrb, orbCentres, createReactionQueue, reactionChanges, startCards, messageBlocks, stepLine, quietTime } from './alfred-orb.mjs';

const demo = new URLSearchParams(location.search).has('demo');
const showDemoUpdates = demo && new URLSearchParams(location.search).has('updates');
const d = demo
  ? (await import('./demo.mjs')).demo
  : { state: { agents: [], approvals: [] }, projects: [], rooms: [], machines: [], harnesses: [] };
const nav = document.querySelector('nav'),
  main = document.querySelector('main');
const drafts = new Map(),
  expanded = new Set(),
  sorted = new Set();
const dismissedTools = new Set();
let prefs = {},
  page = 'new',
  id = '',
  path = '',
  query = '',
  range = 'all',
  models = false,
  sort = false,
  board = false,
  which = 0,
  // How far Up has gone, the quiet line a key leaves, the queued row being changed, the last Escape.
  back = null,
  note = '',
  noteTimer,
  editing = null,
  escaped = 0,
  draftTimer,
  // The words of the last failed read while the Mac cannot be reached.
  lost = '',
  // Ctrl+F: {word, index} while the bar is open.
  find = null,
  updateInfo = null,
  toolUpdateInfo = null,
  updateNote = '',
  updateBusy = false;
let alfredOpen = false, alfredBubble = null, alfredBubbleTimer, alfredMenu = false, lastTypedAt = 0, orbMoved = false, orbDragging = false, chiefRev = null, rendering = false, alfredHopUntil = 0, alfredHopTimer = null, alfredSending = false, lastChiefState = null;
document.documentElement.dataset.hidden = String(document.hidden);
const reactions = createReactionQueue();
let reactionBaseline = null;
function triggerAlfredHop() {
  alfredHopUntil = Date.now() + 700;
  clearTimeout(alfredHopTimer);
  alfredHopTimer = setTimeout(() => {
    alfredHopUntil = 0;
    document.querySelectorAll('.alfred-orb[data-done="true"], .floatingFace[data-done="true"]').forEach((n) => delete n.dataset.done);
  }, 700);
}
if (showDemoUpdates) {
  updateInfo = { currentVersion: '0.1.3', showLine: true, available: { version: '0.1.4', changes: ['Quieter notifications', 'Faster model picker', 'Clearer approvals'] } };
  toolUpdateInfo = { updates: [
    { id: 'codex', name: 'Codex', version: '0.177.4', newest: '0.178.0' },
    { id: 'claude', name: 'Claude Code', version: '2.1.16', newest: '2.1.17' },
  ], tools: [
    { id: 'codex', name: 'Codex', version: '0.177.4', newest: '0.178.0', available: true, status: 'Update' },
    { id: 'claude', name: 'Claude Code', version: '2.1.16', newest: '2.1.17', available: true, status: 'Update' },
    { id: 'antigravity', name: 'Antigravity', version: '1.8.0', available: false, status: 'Newest version not known' },
    { id: 'opencode', name: 'OpenCode', version: '1.2.0', available: false, status: 'Up to date' },
  ] };
}
async function loadUpdate() {
  if (demo || !alone) return;
  try {
    updateInfo = await get('update');
    toolUpdateInfo = await get('tool-updates');
    render();
  } catch {}
}
async function updateTool(toolId, wait = false) {
  if (demo || !alone || updateBusy) return;
  updateBusy = true;
  let updated = false;
  try {
    if (!wait) {
      const result = await post('tool-updates', { do: 'apply', tool: toolId });
      updated = result.ok === true;
      if (result.status === 'busy') {
        const name = toolUpdateInfo?.tools?.find((x) => x.id === toolId)?.name || toolId;
        const dlg = modal('Update ' + name, div('', el('p', '', result.message), row(gap(), button('Later', () => dlg.close(), 'on'), button('Update when done', () => { dlg.close(); updateTool(toolId, true); }, 'pill'))));
      } else if (!result.ok && result.command) manualToolCommand(result.message, result.command);
      else notice(result.message || 'Update finished.');
    } else {
      let cancelled = false;
      const name = toolUpdateInfo?.tools?.find((x) => x.id === toolId)?.name || toolId;
      const dlg = modal('Update ' + name, div('', el('p', '', `Waiting for ${name} to finish its chats.`), row(gap(), button('Cancel', async () => {
        cancelled = true;
        await post('tool-updates', { do: 'cancel', tool: toolId }).catch(() => {});
        dlg.close();
      }, 'on'))));
      const result = await post('tool-updates', { do: 'apply', tool: toolId, wait: true });
      updated = result.ok === true;
      if (!cancelled) {
        dlg.close();
        if (!result.ok && result.command) manualToolCommand(result.message, result.command);
        else notice(result.message || 'Update finished.');
      }
    }
    toolUpdateInfo = await get('tool-updates');
    if (updated) await loadModels();
  } catch (e) { notice(e.message); }
  updateBusy = false;
  render();
}
function manualToolCommand(message, command) {
  const box = el('code', '', command);
  modal('Update result', div('', el('p', '', message || 'Run this command by hand.'), box, row(gap(), button('Copy', async () => {
    await navigator.clipboard?.writeText(command).catch(() => {});
    notice('Command copied.');
  }, 'pill'))));
}
async function checkUpdateNow() {
  if (demo || !alone || updateBusy) return;
  updateBusy = true;
  updateNote = 'Checking…';
  redraw(settingViews, needs);
  try {
    [updateInfo, toolUpdateInfo] = await Promise.all([
      post('update', { do: 'check' }),
      post('tool-updates', { do: 'check' }),
    ]);
    updateNote = updateInfo.available ? updateInfo.available.line : updateInfo.message || 'You have the latest version.';
  } catch (e) {
    updateNote = e.message;
  }
  updateBusy = false;
  render();
}
async function dismissUpdate() {
  if (demo || !alone) return;
  try {
    updateInfo = await post('update', { do: 'later' });
    render();
  } catch (e) {
    notice(e.message);
  }
}
async function applyUpdate(wait = false) {
  if (demo || !alone || updateBusy) return;
  updateBusy = true;
  try {
    const res = await post('update', { do: 'apply', ...(wait ? { wait: true } : {}) });
    if (res.mode === 'prompt' && res.prompt) {
      const box = el('textarea', 'search');
      box.readOnly = true;
      box.rows = 6;
      box.value = res.prompt;
      modal('Update Crew', div('', el('p', 'muted', 'Give this prompt to your agent. Nothing builds silently.'), box, row(gap(), button('Copy prompt', async () => {
        await navigator.clipboard?.writeText(res.prompt).catch(() => {});
        notice('Prompt copied.');
      }, 'pill'))));
    } else if (res.status === 'busy') {
      const dlg = modal('Update Crew', div('', el('p', '', res.message || 'An agent is still working. Wait until it finishes before updating.'), row(gap(), button('Later', () => dlg.close(), 'on'), button('Wait until idle', () => { dlg.close(); applyUpdate(true); }, 'pill'))));
    } else if (res.message) {
      notice(res.message);
    }
    await loadUpdate();
  } catch (e) {
    notice(e.message);
  }
  updateBusy = false;
}
function say(words) {
  note = words;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => {
    note = '';
    render();
  }, 4000);
  render();
}
/** Half-written messages survive closing the window: the newest few, small enough for the view file. */
function keepDrafts() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    save({ drafts: savedDrafts(drafts) });
  }, 600);
}
const agents = () => d.state.agents.filter((a) => a.id !== 'chief' && !a.archived && !a.parentId);
const agent = () => d.state.agents.find((a) => a.id === id);
/** A new chat in an ordinary folder: chosen, or there is no project (no git on this PC, or no repository yet). */
const plainFolder = () => prefs.project === '__folder' || !d.projects.length;
const project = () => d.projects.find((p) => p.id === prefs.project) || d.projects[0];
const room = () => d.rooms.find((r) => r.id === id);
const active = () => d.rooms.filter((r) => !['failed', 'done'].includes(r.state));
const working = () => agents().filter((a) => a.state === 'working');
// The picture is still being looked at (the server says so until its first look is done): say so, never "nothing".
const looking = () => !!d.state?.looking;
const title = (a) => {
  const s = a.title || a.tool || 'Chat';
  const file = s.match(/read (?:[\w./-]*\/)?([\w-]+)\.md/i);
  return file
    ? file[1]
        .replace(/-task$/i, '')
        .toLowerCase()
        .replaceAll('-', ' ')
        .replace(/^./, (x) => x.toUpperCase())
    : s.length > 54
      ? s.split(/\s+/).slice(0, 6).join(' ').slice(0, 54) + '…'
      : s;
};
const bytes = (n) =>
  n >= 1e9
    ? +(n / 1e9).toFixed(2) + ' GB'
    : n >= 1e6
      ? Math.round(n / 1e6) + ' MB'
      : n >= 1000
        ? Math.round(n / 1000) + ' KB'
        : n + ' B';
const age = (at) => (at ? Math.max(0, Math.floor((Date.now() - at) / 60000)) + ' min' : '');
const openChat = (a) => go('chat', a.id);
const pane = () => !!prefs[page + 'Panel'];
function togglePanel() {
  set({ [page + 'Panel']: !pane() });
}
function shell(...nodes) {
  return div('scroll', div('page', nodes));
}
function sidebar() {
  const link = (key, label, extra) =>
    button(
      [icon(key), label, gap(), extra],
      () => go(key, key === 'alfred' ? 'chief' : ''),
      page === key ? 'on' : '',
    );
  const projects = div('projects', small('Projects'));
  const groups = new Map(d.projects.map((p) => [p.id, { p, chats: [] }]));
  const bySession = new Map(),
    byName = new Map();
  for (const p of d.projects) {
    byName.set(p.name, byName.has(p.name) ? null : p.id);
    for (const place of p.places || []) for (const session of place.sessions || []) bySession.set(session, p.id);
  }
  for (const a of agents()) {
    const key = bySession.get(a.id) || byName.get(a.project) || 'other:' + a.project;
    if (!groups.has(key)) groups.set(key, { chats: [] });
    groups.get(key).chats.push(a);
  }
  for (const [name, { p, chats }] of groups) {
    const label = p?.name || chats[0]?.project || 'Other';
    const on = expanded.has(name);
    const toggle = (s) => {
      s.has(name) ? s.delete(name) : s.add(name);
      sidebar();
    };
    const folder = button(
      [icon(on ? 'open' : 'folder'), el('span', 'clip', label)],
      () => toggle(expanded),
      'grow',
    );
    folder.setAttribute('aria-expanded', on);
    projects.append(
      div(
        'folder row',
        folder,
        div(
          'hover row',
          tool('sort', 'Sort chats', () => toggle(sorted), sorted.has(name)),
          p &&
            tool('plus', 'New chat here', () => {
              save({ project: p.id });
              go('new');
            }),
        ),
      ),
    );
    if (!on) continue;
    if (sorted.has(name)) chats.sort((a, b) => title(a).localeCompare(title(b)));
    for (const a of chats)
      projects.append(
        button(
          [el('span', 'clip', title(a)), gap(), status(a)],
          () => openChat(a),
          'nested ' + (a.id === id && page === 'chat' ? 'on' : ''),
        ),
      );
    if (p) projects.append(button('All files', () => go('files', p.id), 'nested muted'));
  }
  const m = d.machines[0];
  const y = nav.querySelector('.projects')?.scrollTop || 0;
  nav.replaceChildren(
    row(tool('side', 'Hide sidebar', () => set({ closed: true }))),
    link('new', 'New chat'),
    link('alfred', 'Alfred'),
    link('search', 'Search'),
    link('today', 'Today'),
    link('work', 'Working now', d.state.approvals.length ? div('dot') : small(working().length || '')),
    link('rooms', 'Rooms', alone ? '' : small(active().length || '')),
    projects,
    person(prefs.name, tightest(d.accounts, d.tools), () => {
      const used = tightest(d.accounts, d.tools);
      corner([
        ...(alone ? [['plug', 'Tools and sign-in', '', () => openWelcome({ replay: true })]] : []),
        ['gear', 'Settings', 'Ctrl+,', () => openSettings('Profile')],
        ['user', 'Accounts', d.accounts?.length || '', () => openSettings('Accounts')],
        ['gauge', 'Usage', used == null ? '' : Math.round(used) + '%', () => openSettings('Usage')],
        ['phone', 'Devices', '', () => openSettings('Devices')],
        ['activity', 'Health', '', () => go('health')],
        ['info', 'About', '', () => openSettings('About')],
      ]);
    }),
  );
  projects.scrollTop = y;
}
const settingViews = {
  Profile: () => {
    const name = el('input', 'search');
    name.value = prefs.name || '';
    name.placeholder = 'Your name';
    name.maxLength = 60;
    name.setAttribute('aria-label', 'Name');
    name.oninput = () => save({ name: name.value });
    return [name, small('Kept on this PC. There is no account and nothing is sent anywhere.')];
  },
  Usage: () => {
    // Every account with both windows; a tool without accounts of its own with what it says itself.
    const own = d.accounts || [],
      rest = (d.tools || []).filter((t) => !own.some((a) => a.tool === t.id));
    return [own.length || rest.length ? limits([...own, ...rest]) : small('No reading yet'), widget()];
  },
  Appearance: () => [
    row(
      'Size',
      gap(),
      button('−', () => zoom(-5), 'on', 'Smaller'),
      small((prefs.zoom || 100) + '%'),
      button('+', () => zoom(5), 'on', 'Bigger'),
    ),
    row('Sidebar', gap(), button(prefs.closed ? 'Show' : 'Hide', () => set({ closed: !prefs.closed }), 'on')),
    row('Cards beside a chat', gap(), button(prefs.activity === false ? 'Show' : 'Hide', () => set({ activity: prefs.activity === false }), 'on')),
  ],
  Notifications: () => {
    const flip = (key, label) =>
      row(
        label,
        gap(),
        button(prefs[key] ? 'On' : 'Off', async () => {
          if (!prefs[key] && globalThis.Notification?.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted')
            return notice('Allow notifications for Crew in Windows Settings, then switch this on again.');
          set({ [key]: !prefs[key] });
          restart();
        }, 'on'),
      );
    return globalThis.Notification ? [flip('tellDone', 'When a chat finishes'), flip('tellNeeds', 'When a chat needs me')] : small('This browser has no notifications. Edge and Chrome do.');
  },
  Devices: () => alone && !demo ? [phonePart(), awayPart(), clickPart()] : [
    el('p', '', 'This PC is paired with your Mac. The iPhone is connected from the Mac.'),
    d.machines.map((m) => row(m.name, gap(), small(m.platform === 'mac' ? 'Mac' : 'Windows'))),
    small('To pair with another Mac, run node install.mjs --pair in the Crew folder.'),
  ],
  'This PC': () => {
    const m = alone ? d.machines[0] : d.machines.find((x) => x.platform !== 'mac');
    if (!m) return el('p', '', 'This PC does not report yet. Run Install Crew again and add the crew-machine:// line from your Mac.');
    return [
      row(m.name, gap(), small(m.cpu == null ? '' : 'Processor ' + Math.round(m.cpu) + '%')),
      row('Memory', gap(), small(m.memTotal ? bytes(m.memUsed) + ' of ' + bytes(m.memTotal) : '—')),
      row('Free storage', gap(), small(m.diskFree ? bytes(m.diskFree) : '—')),
      ...(alone && !demo ? cleanPart() : []),
      button('Open apps and health', () => (document.querySelector('dialog.settings').close(), (which = d.machines.indexOf(m)), go('health')), 'on'),
    ];
  },
  About: () => [
    el('p', '', 'Crew for Windows' + (updateInfo?.currentVersion ? ' ' + updateInfo.currentVersion : '')),
    el('p', '', 'Crew runs Claude Code, Codex and your other coding tools as they are, each with its own sign-in. It is not made by their makers.'),
    (alone && !demo || showDemoUpdates) && row(
      button(updateBusy ? 'Checking…' : 'Check now', () => checkUpdateNow(), 'on'),
      updateInfo?.available && button('Update', () => applyUpdate(), 'pill'),
    ),
    (alone && !demo || showDemoUpdates) && (updateNote || updateInfo?.error) && el('p', updateInfo?.error && !updateNote ? 'warnText' : 'muted', updateNote || updateInfo.error),
    (alone && !demo || showDemoUpdates) && small('Updates come only from published GitHub Releases. Nothing about you is sent.'),
    (alone && !demo || showDemoUpdates) && el('h2', '', 'Your tools'),
    (alone && !demo || showDemoUpdates) && (toolUpdateInfo?.tools || []).map((t) => row(t.name, gap(), small(t.version || 'Version not known'), t.available ? button('Update', () => updateTool(t.id), 'pill') : t.status === 'Newest version not known' ? row(small(t.status), button('Update', () => updateTool(t.id), 'pill')) : small(t.status))),
    small('Licences of what Crew builds on are in the THIRD_PARTY files.'),
  ],
};
const needs = (name) => {
  if (name === 'Telegram') telegram.open();
  else telegram.close();
  if (name === null) return;
  d.limitsAt = lastHealth = 0;
  struggles.load().then(() => redraw(settingViews, needs));
  if (alone && !demo) {
    post('share', { do: 'fromOthers' }).then((r) => (setRepoOwner(r?.owner === true), redraw(settingViews, needs))).catch(() => {});
  }
  restart();
};
const openSettings = (name) => settings(name, settingViews, needs);
const io = { get: (name, q) => get(name, q), post: (name, body) => post(name, body), redraw: () => redraw(settingViews, needs) };
const telegram = telegramPage({ ...io, visible: () => settingsPage() === 'Telegram' });
settingViews.Telegram = () => telegram.page();
settingViews.Plugins = plugins(io);
settingViews.Skills = skills({ ...io, demo, demoState: d.skillsDemo });
const alfredMemory = memory({
  ...io,
  onTour: () => {
    document.querySelector('dialog.settings')?.close();
    openWelcome({ replay: true });
  },
});
settingViews.Alfred = () => [
  row(el('span', '', 'Show Alfred on screen'), gap(), (() => { const b = button(prefs.showAlfred === false ? 'Off' : 'On', () => set({ showAlfred: prefs.showAlfred === false }), 'pill', 'Show Alfred on screen'); b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(prefs.showAlfred !== false)); return b; })()),
  ...alfredMemory(),
];
settingViews.Struggles = () => struggles.page();
settingViews['From others'] = fromOthers(io);
const phonePart = phone(io),
  awayPart = away(io),
  cleanPart = cleaning(io),
  clickPart = clicks({
    ...io,
    visible: () => settingsPage() === 'Devices',
    projects: () => d.projects,
    open: (chat) => (document.querySelectorAll('dialog').forEach((x) => x.close()), go('chat', chat)),
  });
const manage = accountsPage({ ...io, limits: (list) => limits(list) });
settingViews.Accounts = () => (demo ? [limits(d.accounts)] : manage());
function zoom(by) {
  set({ zoom: by ? Math.min(130, Math.max(80, (prefs.zoom || 100) + by)) : 100 });
}
function status(a) {
  return a.state === 'waiting' ? div('dot') : a.state === 'working' ? div('spinner') : null;
}
function meter(value, cls = '') {
  const m = el('progress', cls);
  m.max = 100;
  m.value = value || 0;
  return m;
}
function widget() {
  const s = d.stats;
  if (!s) return small('Loading overview…');
  const tab = (label, fn, on) => button(label, fn, on ? 'on' : '');
  const box = div(
    'widget card',
    row(
      tab(
        'Overview',
        () => {
          models = false;
          render();
        },
        !models,
      ),
      tab(
        'Models',
        () => {
          models = true;
          render();
        },
        models,
      ),
      gap(),
      ['all', '30d', '7d'].map((k) =>
        tab(
          k === 'all' ? 'All' : k,
          () => {
            range = k;
            refreshStats();
          },
          k === range,
        ),
      ),
    ),
  );
  if (!s.sessions) {
    box.append(small('No chats yet. Start one below and your work will show here.'));
    return box;
  }
  if (models)
    box.append(
      div(
        'modelList',
        s.models.map((x) => row(x.name, gap(), compact(x.tokens))),
      ),
    );
  else {
    const tiles = [
      ['Chats', compact(s.sessions)],
      ['Messages', compact(s.messages)],
      ['Total tokens', compact(s.tokens)],
      ['Active days', s.activeDays],
      ['Current streak', s.streak + 'd'],
      ['Longest streak', s.longestStreak + 'd'],
      ['Peak hour', s.peakHour == null ? '—' : s.peakHour + ':00'],
      ['Favorite model', s.favorite || '—'],
    ];
    const levels = s.days
      .map((x) => x.count)
      .filter(Boolean)
      .sort((a, b) => a - b);
    box.append(
      div(
        'tiles',
        tiles.map(([k, v]) => div('tile', small(k), div('clip', v))),
      ),
      div(
        'days',
        s.days.map((x) => {
          const t = div('day d' + (x.count ? 1 + Math.floor((4 * levels.indexOf(x.count)) / levels.length) : 0));
          t.title = [x.date, x.count + ' messages'].filter(Boolean).join(' · ');
          return t;
        }),
      ),
    );
  }
  if (s.building) box.append(small('Counting…'));
  return box;
}
function header(back, name, ...right) {
  return div('header row', back && tool('back', 'Back', () => go(back)), name, gap(), right);
}
function rooms() {
  if (alone)
    return shell(el('h1', '', 'Rooms'), el('p', '', 'Rooms are not available on this PC yet. You can still start chats with your coding tools here.'));
  const list = div();
  const search = searchBox('Find a room', draw);
  function draw() {
    const filter = (rs) =>
      rs
        .filter((r) => r.title.toLowerCase().includes(query.toLowerCase()))
        .sort((a, b) => (sort ? a.title.localeCompare(b.title) : 0));
    const running = filter(active()),
      done = filter(d.rooms.filter((r) => !active().includes(r)));
    list.replaceChildren(
      ...(d.rooms.length ? [] : [small('No rooms yet. New room puts several agents on one goal.')]),
      small('Running, ' + running.length),
      div(
        'grid',
        running.map((r) => {
          const who = r.members.find((m) => m.doing);
          const line =
            r.state === 'asking'
              ? 'They want your direction.'
              : r.restingWhy || (who ? who.name + ' · ' + who.doing : r.goal);
          const cards = demo ? d.cards : d.counts?.[r.id];
          return button(
            [
              row(
                el('h3', '', r.title),
                gap(),
                r.state === 'asking'
                  ? el('b', 'pill', 'Needs you')
                  : small(r.state === 'running' ? 'Round ' + r.round : r.state),
              ),
              div('muted excerpt', line),
              gap(),
              row(
                div(
                  'crew',
                  r.members.map((m) => {
                    const n = el('span', '', creature(m.harness));
                    n.title = m.name;
                    return n;
                  }),
                ),
                gap(),
                cards &&
                  small(cards.filter((c) => c.column === 'done').length + ' of ' + cards.length + ' wishes'),
              ),
            ],
            () => go('room', r.id),
            'card roomCard',
          );
        }),
      ),
      ...(done.length
        ? [
            small('Done, ' + done.length),
            ...done.map((r) =>
              button(
                [r.title, gap(), small(r.updatedAt ? new Date(r.updatedAt).toLocaleDateString() : r.state)],
                () => go('room', r.id),
                'line',
              ),
            ),
          ]
        : []),
    );
  }
  draw();
  return shell(
    row(
      el('h1', '', 'Rooms'),
      gap(),
      search,
      tool(
        'sort',
        'Sort by name',
        () => {
          sort = !sort;
          render();
        },
        sort,
      ),
      button('New room', () => go('setup'), 'pill'),
    ),
    list,
  );
}
function searchBox(label, oninput) {
  const input = el('input', 'search');
  input.type = 'search';
  input.placeholder = label;
  input.value = query;
  input.oninput = () => {
    query = input.value;
    oninput();
  };
  return input;
}
const waiting = (forAgent) => d.state.approvals.filter((a) => !forAgent || a.agentId === id);
function requests(forAgent) {
  const nodes = asks(waiting(forAgent), {
    redraw: render,
    open: forAgent ? null : (chat) => go('chat', chat),
    answer: async (a, behavior, answers) => {
  if (demo) return notice('Preview only. No changes were sent.');
      await post('answer', { approval: a.id, behavior, answers });
      // Built: the next message must not start in plan mode again.
      if (behavior === 'allow' && a.plan && agent()?.mode === 'plan') await post('session/config', { agent: a.agentId, scope: 'chat', mode: 'ask' });
      restart();
    },
  });
  return nodes.length ? div('asks', nodes) : null;
}
function transcript(messages, { alfred = false } = {}) {
  const nodes = [],
    pics = messages.flatMap((m) => m.images || []);
  let previousAt = null;
  for (const block of messageBlocks(messages, { alfred })) {
    if (block.type === 'met') {
      nodes.push(div('metLine muted', block.message.text));
    } else if (block.type === 'steps') {
      const firstAt = block.steps[0]?.at || block.steps[0]?.timestamp || block.steps[0]?.createdAt || block.steps[0]?.time;
      const quiet = quietTime(firstAt, previousAt);
      if (quiet) nodes.push(div('quiet-time', quiet));
      const lastAt = block.steps.at(-1)?.at || block.steps.at(-1)?.timestamp || block.steps.at(-1)?.createdAt || block.steps.at(-1)?.time;
      if (lastAt) previousAt = lastAt;
      const active = block.busy ? block.steps.findLast((s) => s.status === 'running' || s.state === 'active') : null;
      const text = alfred
        ? block.busy
          ? active?.label || active?.text || stepLine(block.steps) || 'Working…'
          : stepLine(block.steps) || block.summary || '1 step'
        : block.summary || '1 step';
      const orb = alfred ? el('span', 'alfred-step-orb') : null;
      if (orb) {
        orb.setAttribute('aria-hidden', 'true');
        if (block.busy) orb.dataset.busy = 'true';
        if (block.failed) orb.dataset.failed = 'true';
      }
      const details = el(
        'details',
        'grow',
        el('summary', '', orb, el('span', '', text)),
        block.steps.map((t) =>
          el(
            'pre',
            t.status === 'error' || t.status === 'failed' || t.state === 'failed' ? 'warnText' : '',
            [t.name, t.label || t.text, t.durationMs != null ? `(${(t.durationMs / 1000).toFixed(1)}s)` : '']
              .filter(Boolean)
              .join(' '),
            t.output ? '\n' + t.output : '',
          ),
        ),
      );
      nodes.push(
        div(
          'steps row',
          details,
          block.steps
            .flatMap((t) => t.images || [])
            .map((p) => button(picture(p, true), () => lightbox(pics, p), 'thumb', p.name)),
        ),
      );
    } else {
      const m = block.message,
        i = block.index;
      const at = m.at || m.timestamp || m.createdAt || m.time;
      const quiet = quietTime(at, previousAt);
      if (quiet) nodes.push(div('quiet-time', quiet));
      if (at) previousAt = at;
      const last = messages.slice(0, i).findLast((x) => x.role === 'you');
      const node = withActions(
        m,
        m.role === 'you' ? div('bubble', m.text) : markdown(m.text),
        actionsFor(m, i === messages.length - 1 && last),
      );
      if (m === findHit()) node.classList.add('now');
      nodes.push(node);
    }
  }
  return nodes;
}
function alfredWorkingRow(messages) {
  const chief = (d.state.agents || []).find((x) => x.id === 'chief');
  if (!alfredSending && chief?.state !== 'working') return null;
  const blocks = messageBlocks(messages || [], { alfred: true });
  if (blocks.at(-1)?.type === 'steps' && blocks.at(-1)?.busy) return null;
  const orb = el('span', 'alfred-step-orb');
  orb.setAttribute('aria-hidden', 'true');
  orb.dataset.busy = 'true';
  return div('steps row', orb, small(chief?.doing || 'Working…'));
}
function syncJump(conversation) {
  const jump = conversation?.querySelector('.jump-latest');
  if (jump) jump.hidden = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 45;
}
function actionsFor(m, asked) {
  const a = page === 'chat' && agent();
  const mine = m.role === 'you';
  const write = (text) => {
    drafts.set(page + id, { text, files: [] });
    keepDrafts();
    render();
    main.querySelector('textarea.words')?.focus();
  };
  const takes = a ? a.canSend : page === 'alfred';
  return [
    mine && takes && ['Edit', () => write(m.text)],
    !mine && takes && asked && a?.state !== 'working' && ['Try again', () => submit({ text: asked.text, files: [] }, page + id)],
    a?.canFork && (a.canFork === 'any' || !mine) && ['Fork', () => fork(a, m)],
    a && mine && ['Undo', () =>
      demo
        ? notice('Preview only. No changes were sent.')
        : undo(
            m,
            () => get('chat/undo', { agent: a.id, text: m.text.slice(0, 300), ...(m.at ? { at: m.at } : {}) }),
            (turn) => post('chat/undo', { agent: a.id, turn }),
          )],
  ].filter(Boolean);
}
async function fork(a, m) {
  if (job) return notice('A chat is starting.');
  const result = await post('chat/fork', { agent: a.id, messageId: m.id, requestId: crypto.randomUUID() });
  job = result.job;
  forking = true;
  notice('Forking…');
  restart();
}
const findHit = () => {
  if (!find) return;
  const found = hits(find.word, (page === 'alfred' ? d.chief : d.chat) || []);
  return found[found.length - 1 - (((find.index % found.length) + found.length) % found.length)];
};
/** Command-F of the Mac: next, previous, how many. */
function findBar() {
  if (!find) return;
  const found = hits(find.word, (page === 'alfred' ? d.chief : d.chat) || []);
  const input = el('input', 'findbox');
  input.value = find.word;
  input.placeholder = 'Find in chat';
  input.setAttribute('aria-label', 'Find in chat');
  const step = (by) => {
    find.index += by;
    render();
    main.querySelector('.msg.now')?.scrollIntoView({ block: 'center' });
  };
  input.oninput = () => {
    find.word = input.value;
    find.index = 0;
    step(0);
  };
  input.onkeydown = (e) => {
    if (e.key === 'Enter') step(e.shiftKey ? -1 : 1);
  };
  const at = found.length ? (((find.index % found.length) + found.length) % found.length) + 1 : 0;
  return div(
    'find row',
    input,
    small(found.length ? at + ' of ' + found.length : find.word.trim().length > 1 ? 'Nothing' : ''),
    button('↑', () => step(1), '', 'Previous match'),
    button('↓', () => step(-1), '', 'Next match'),
    button('×', () => ((find = null), render()), '', 'Close find'),
  );
}
function picture(p, small) {
  const img = el('img');
  img.alt = p.name;
  img.loading = small ? 'lazy' : 'eager';
  img.src = demo
    ? '/Crew.ico'
    : '/v1/artifact?' + new URLSearchParams({ id: p.id, ...(small ? { size: 'small' } : {}) });
  return img;
}
/** The marked picture and the numbered lines go into this chat's field. */
function annotate(source, name, replace) {
  const key = page + id;
  notes(source, name, (data, text) => {
    const draft = drafts.get(key) || { text: '', files: [] };
    const file = { name: 'notes-' + name.replace(/\.[^.]+$/, '') + '.png', data };
    if (replace != null) draft.files[replace] = file;
    else if (draft.files.length < 4) draft.files.push(file);
    else return notice('A message holds four files.');
    draft.text = [draft.text, text].filter(Boolean).join('\n');
    draft.fingerprint = null;
    drafts.set(key, draft);
    render();
  });
}
function lightbox(list, p) {
  let i = list.indexOf(p);
  const box = div('', picture(p)),
    dialog = modal(p.name, box);
  dialog.classList.add('photo');
  if (page === 'chat' && agent()?.canSend)
    dialog.append(row(gap(), button('Add notes', () => {
      const shown = list[i];
      dialog.close();
      annotate(picture(shown).src, shown.name);
    }, 'on')));
  dialog.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    i = (i + (e.key === 'ArrowLeft' ? -1 : 1) + list.length) % list.length;
    box.replaceChildren(picture(list[i]));
    dialog.querySelector('h2').textContent = list[i].name;
  };
}
// One turn's changes instead of all of them, while picked.
let turn = null;
function changes() {
  const files = turn?.files || d.changes || [];
  if (!files.length && !d.turns?.length) return;
  const sum = (k) => files.reduce((s, f) => s + (f[k] || 0), 0);
  const a = agent();
  const which = d.turns?.length
    ? pick(
        'Which changes',
        [['', 'All changes'], ...d.turns.map((t) => [t.id, t.text.slice(0, 40) + ' · ' + t.files + (t.files === 1 ? ' file' : ' files')])],
        turn?.id || '',
        async (v) => {
          turn = v ? { id: v, files: (await get('chat/turn', { agent: a.id, turn: v })).files } : null;
          render();
        },
      )
    : null;
  const commit = () => {
  if (demo) return notice('Preview only. No changes were sent.');
    return commitForm(
      () => get('chat/commit', { agent: a.id }),
      async (message, chosen) => {
        const result = await post('chat/commit', { agent: a.id, message, files: chosen });
        lastDetails = 0;
        restart();
        return result;
      },
    );
  };
  return div(
    'card changes',
    row(
      files.length + (files.length === 1 ? ' file changed' : ' files changed'),
      el('span', 'add', '+' + sum('added')),
      el('span', 'del', '−' + sum('removed')),
      gap(),
      which,
      !turn && files.length ? button('Commit…', commit, 'on') : null,
    ),
    files.map((f) =>
      button(
        [f.path, gap(), el('span', 'add', '+' + (f.added || 0)), el('span', 'del', '−' + (f.removed || 0)), meter((100 * f.added) / (f.added + f.removed), 'diff')],
        () => diff(f),
        'line',
      ),
    ),
  );
}
function activity(panel) {
  const s = d.space,
    tasks = (d.tasks || []).filter((t) => ['working', 'waiting'].includes(t.state)),
    todos = d.todos || [];
  const side = () => !panel && togglePanel();
  const cards = [];
  if (s?.total != null) {
    const pct = (n) => (s.max ? ((n * 100) / s.max).toFixed(1) + '%' : '');
    const parts = s.parts || [];
    // The Mac's colours (Space.swift), one for each part.
    const color = (name) =>
      /tool|setup|plugin/i.test(name) ? 'orange' : /file|command/i.test(name) ? 'blue' : /answer/i.test(name) ? 'green' : /message/i.test(name) ? 'amber' : 'gray';
    const bar = el('canvas', 'bar');
    bar.width = 560;
    bar.height = 8;
    const ctx = bar.getContext('2d');
    let x = 0;
    for (const p of parts.length ? parts : [{ name: 'Files', tokens: s.total }]) {
      const w = (560 * p.tokens) / (s.max || s.total || 1);
      ctx.fillStyle = colors[color(p.name)];
      ctx.fillRect(x, 0, w, 8);
      x += w;
    }
    cards.push({
      key: 'space',
      name: 'Chat space',
      open: side,
      value: s.max ? pct(s.total) : compact(s.total),
      share: s.max ? s.total / s.max : null,
      body: (big) => [
        row((s.estimated ? 'About ' : '') + (s.max ? pct(s.total) + ' used' : 'Total'), gap(), small(compact(s.total) + (s.max ? ' of ' + compact(s.max) : ' tokens'))),
        bar,
        parts.map((p) => row(div('key ' + color(p.name)), p.name, gap(), small(compact(p.tokens)), pct(p.tokens))),
        s.max ? row(div('key gray'), 'Free', gap(), small(compact(s.max - s.total)), pct(s.max - s.total)) : null,
        big && s.estimated ? small('The parts are estimated.') : null,
      ],
    });
  }
  const accounts = (d.accounts?.length ? d.accounts : d.tools || []).filter((a) => a.windows?.length);
  const worst = (a) => Math.max(...a.windows.map((w) => w.used));
  const bar = (label, used) => div('limit', row(el('span', 'clip', label), gap(), Math.round(used) + '%'), meter(used, used >= 75 ? 'warn' : ''));
  const who = (a) => a.label || a.name || a.id;
  const top = accounts.length ? Math.max(...accounts.map(worst)) : null;
  cards.push({
    key: 'limits',
    name: 'Limits',
    open: () => openSettings('Usage'),
    value: top == null ? '' : Math.round(top) + '%',
    share: top == null ? null : top / 100,
    body: (big) =>
      accounts.length
        ? accounts.map((a) => (big ? a.windows.map((w) => bar(who(a) + ', ' + w.name, w.used)) : bar(who(a), worst(a))))
        : small('No reading yet'),
  });
  const m = alone ? d.machines[0] : d.machines.find((x) => x.platform === 'mac');
  cards.push({
    key: 'mac',
    name: here('This Mac'),
    open: () => go('health'),
    value: m && mem(m) != null ? Math.round(mem(m)) + '% memory' : '',
    body: (big) =>
      m
        ? [
            row('Free space', gap(), m.diskFree != null ? bytes(m.diskFree) : '—'),
            row('Memory used', gap(), m.memUsed != null ? bytes(m.memUsed) : '—'),
            big ? row('Processor', gap(), m.cpu != null ? Math.round(m.cpu) + '%' : '—') : null,
            big ? row('Heat', gap(), m.heat != null ? Math.round(m.heat) + '°' : '—') : null,
          ]
        : small('No reading yet'),
  });
  if (tasks.length)
    cards.push({
      key: 'working',
      name: 'Working',
      open: side,
      value: String(tasks.length),
      body: (big) =>
        tasks.map((t) =>
          t.agentId
            ? button([status(t), t.title, gap(), small(age(t.at))], () => go('chat', t.agentId), 'line')
            : [row(status(t), t.title), big && t.doing ? small(t.doing) : null],
        ),
    });
  if (todos.length) {
    const done = todos.filter((t) => t.state === 'done').length;
    cards.push({
      key: 'todo',
      name: 'To do',
      open: side,
      value: done + ' of ' + todos.length,
      share: done / todos.length,
      body: (big) => [
        (big ? todos : todos.slice(0, 8)).map((t) => div('todo', el('span', '', t.state === 'done' ? '●' : t.state === 'doing' ? '◉' : '○'), el('span', '', t.text))),
        !big && todos.length > 8 ? small(todos.length - 8 + ' more') : null,
      ],
    });
  }
  const nodes = column(cards, { prefs, set, panel });
  if (panel) return div('panel', nodes, changes(), !nodes.length && !d.changes?.length && small('Nothing running here.'));
  if (!nodes.length) return null;
  const col = div('float', nodes);
  col.style.width = clampWidth(prefs.cardWidth || NORMAL) + 'px';
  return div('floatWrap', edge(prefs, set), col);
}
const colors = { orange: '#e86624', blue: '#338ced', green: '#08a887', amber: '#d6910a', gray: '#aaa' };
function conversationBox(...threadNodes) {
  const box = div('scroll conversation', div('thread', ...threadNodes));
  const jump = button('↓', () => { box.scrollTop = box.scrollHeight; syncJump(box); }, 'jump-latest', 'Jump to newest message');
  jump.hidden = true;
  box.append(jump);
  box.onscroll = () => syncJump(box);
  return box;
}
function chatView(alfred) {
  const a = agent(),
    panel = pane();
  const messages = alfred ? d.chief : demo && id !== '0' ? [] : d.chat;
  const conversation = conversationBox(
    transcript(messages || [], { alfred }),
    !demo && !(alfred ? d.chief : d.chat)
      ? small(lost ? 'The messages could not be read.' : 'Loading messages…')
      : !messages?.length
        ? alfred ? alfredStartCards() : !demo ? small('No messages yet.') : null
        : null,
    alfred && alfredWorkingRow(messages),
    !alfred && (!demo || id === '0') && changes(),
    !alfred && a?.state === 'working' && row(small(a.doing), div('spinner')),
    !alfred && (!demo || id === '0') && d.tasks?.some((t) => t.state === 'working')
      ? small(d.tasks.filter((t) => t.state === 'working').length + ' helpers are working')
      : null,
  );
  const face = alfred ? div('floatingFace', el('span', 'alfred-rig', icon('alfred')), div('badge', 'Alfred')) : null;
  if (face) {
    const chief = (d.state.agents || []).find((x) => x.id === 'chief');
    if (alfredSending || chief?.state === 'working') face.dataset.thinking = 'true';
    if (Date.now() < alfredHopUntil) face.dataset.done = 'true';
  }
  return [
    header(
      alfred ? '' : 'new',
      alfred ? '' : [title(a || {}), small(a?.project), button('•••', chatMenu, '', 'Chat options')],
      !alfred &&
        tool(
          'activity',
          'Activity',
          () => set({ activity: prefs.activity === false }),
          !panel && prefs.activity !== false,
        ),
      tool('panel', 'Side panel', togglePanel, panel),
    ),
    div(
      'split',
      div(
        'column',
        face,
        findBar(),
        conversation,
        requests(true),
        alone && !demo && !alfred ? div('asks', proposed(id)) : null,
        !alfred && a && a.state !== 'working' && limitLine(d.limit, async (what, account) => {
  if (demo) return notice('Preview only. No changes were sent.');
          await post('chat/limit', { agent: id, do: what, ...(account ? { account } : {}) });
          lastDetails = 0;
          restart();
        }),
        composer(),
      ),
      alfred
        ? panel &&
            div(
              'panel',
              el('h2', '', 'While you were out'),
              agents()
                .filter((a) => ['done', 'waiting'].includes(a.state))
                .map((a) => chatRow(a)),
              el('h2', '', 'What Alfred knows'),
              d.memory?.items?.map((m) => el('p', '', m.body)),
            )
        : (panel || prefs.activity !== false) && (!demo || id === '0') && activity(panel),
    ),
  ];
}
function stop(a) {
  return (
    a.canStop &&
    button(
      'Stop work',
      async (e) => {
        e.stopPropagation();
        await stopNow(a);
      },
      'muted',
    )
  );
}
function chatRow(a) {
  return row(
    button(
      [
        creature(a.kind),
        div('grow', title(a), div('muted clip', [a.project, a.machine, a.doing].filter(Boolean).join(' · '))),
        small(a.modelName),
        status(a),
      ],
      () => openChat(a),
      'line grow',
    ),
    stop(a),
  );
}
function composer() {
  const fresh = page === 'new',
    a = agent(),
    key = page + id;
  if (!fresh && page !== 'room' && a && !a.canSend && (!a.canStop || a.state !== 'working'))
    return div(
      'locked row',
      small(a.parentId ? 'Talk to this helper’s lead.' : 'This chat can’t take messages here.'),
      button(a.parentId ? 'Open lead' : 'New chat', () => (a.parentId ? go('chat', a.parentId) : go('new')), 'on'),
    );
  const input = el('textarea');
  input.rows = 1;
  input.maxLength = fresh || page === 'room' ? 4000 : 8000;
  input.placeholder =
    { new: 'What are we building?', alfred: 'Message Alfred', room: 'Say to everyone' }[page] ||
    'Message ' + (a?.tool || 'the agent');
  const draft = drafts.get(key) || { text: '', files: [] };
  input.value = draft.text;
  const running = page === 'chat' && a?.state === 'working' && a.canStop;
  const go_ = async (way) => {
    try {
      await submit(draft, key, way);
    } finally {
      if (input.isConnected) resize();
    }
  };
  // The arrow turns into Stop while an answer runs and nothing is written.
  const send = tool('send', 'Send', () => {
    if (running && !input.value.trim()) return stopNow(a);
    if (!send.disabled) return go_();
  });
  send.className = 'send';
  input.className = 'words';
  function resize() {
    draft.text = input.value;
    drafts.set(key, draft);
    input.style.height = 'auto';
    input.style.height = Math.min(168, input.scrollHeight) + 'px';
    const stops = running && !input.value.trim();
    send.disabled = !stops && (!input.value.trim() || !!(fresh && (job || draft.sending)));
    send.replaceChildren(stops ? '■' : icon('send'));
    send.title = stops ? 'Stop (Esc twice)' : 'Send (Enter)';
    send.setAttribute('aria-label', send.title);
  }
  const write = (text) => {
    input.value = text;
    resize();
    keepDrafts();
    list.draw();
    input.focus();
    input.setSelectionRange(text.length, text.length);
  };
  const list = suggestions({
    input,
    key,
    write,
    send: () => go_(),
    load: async (kind) => {
      if (demo) return d[kind] || [];
      const h = d.harnesses.find((x) => x.id === prefs.harness && x.ready) || d.harnesses.find((x) => x.ready);
      const q = a && !fresh ? { agent: id } : { project: project()?.id, ...(kind === 'commands' ? { harness: h?.id } : {}) };
      const got = await get('chat/' + kind, q);
      return kind === 'commands' ? got.commands : got.names;
    },
  });
  input.oninput = () => {
    back = null;
    resize();
    keepDrafts();
    list.draw();
  };
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (list.key(e)) {
      e.preventDefault();
      e.stopPropagation();
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!input.value.trim()) return;
      if (e.ctrlKey && page === 'chat') {
        const way = ctrlWay(a, draft.files.length > 0);
        if (way.steer) say('Put into the running answer.');
        else if (way.interrupt) say('Stopped the answer to send this now.');
        else if (a?.state === 'working') say('Lined up for after this answer.');
        go_(way);
      } else send.click();
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.ctrlKey && !e.altKey) {
      const up = e.key === 'ArrowUp',
        at = input.selectionStart;
      // Inside several lines the arrows move the cursor until it is on the outer line.
      if ((up ? input.value.slice(0, at) : input.value.slice(at)).includes('\n')) return;
      const said = ((page === 'alfred' ? d.chief : page === 'chat' ? d.chat : null) || []).filter((m) => m.role === 'you').map((m) => m.text);
      const step = recall(said, back, input.value, up);
      if (!step) return;
      e.preventDefault();
      back = step.at;
      write(step.text);
    }
  };
  requestAnimationFrame(() => {
    if (input.isConnected) {
      resize();
      list.draw();
      if (document.activeElement === document.body && !document.querySelector('dialog')) input.focus();
    }
  });
  const attach = tool('plus', 'Add a file', () => {
    const file = el('input');
    file.type = 'file';
    file.onchange = async () => {
      const f = file.files[0];
      if (!f) return;
      if (page === 'chat' && a && a.machine === d.machines[0]?.name && a?.kind !== 'antigravity') {
        if (draft.files.length >= 4 || f.size > 4e6) return notice('Choose up to four files under 4 MB each.');
        const reader = new FileReader();
        reader.onload = () => {
          draft.fingerprint = null;
          draft.files.push({ name: f.name, data: reader.result.split(',')[1] });
          render();
        };
        reader.readAsDataURL(f);
      } else {
        if (
          f.size > 8000 ||
          !(/^(text\/|application\/json)/.test(f.type) || /\.(md|js|swift|txt|py)$/.test(f.name))
        )
          return notice('Choose a small text file to insert in the message.');
        const text = input.value + '\n' + f.name + '\n' + (await f.text());
        if (text.length > input.maxLength) return notice('The file is too long for this message.');
        write(text);
      }
    };
    file.click();
  });
  const mic =
    recording?.key === key
      ? button('■', () => recording.stop(), 'recording', 'Stop dictation')
      : tool('mic', 'Dictate', () => dictate(key, draft, input));
  const footer = div('footer row');
  if (fresh) {
    const place = prefs.place || 'mac';
    const h = d.harnesses.find((x) => x.id === prefs.harness && x.ready) || d.harnesses.find((x) => x.ready);
    footer.append(
      icon('folder'),
      pick(
        'Project',
        [...d.projects.map((p) => [p.id, p.name]), ...(alone ? [['__folder', prefs.folder ? prefs.folder.split(/[\\/]/).pop() + ' (folder)' : 'A plain folder']] : [])],
        plainFolder() && alone ? '__folder' : project()?.id,
        (v) => {
          if (v !== '__folder') return set({ project: v });
          const folder = prompt('Folder for this chat (empty: Documents\\Crew)', prefs.folder || '');
          if (folder != null) set({ project: v, folder: folder.trim() });
        },
      ),
      ...(alone ? [] : [icon('pc'), pick(
        'Machine',
        [
          ['mac', here('MacBook')],
          ['windows', 'Windows PC'],
        ],
        place,
        async (v) => {
          if (!demo) d.harnesses = [];
          set({ place: v, mode: prefs.mode === 'full' ? 'ask' : prefs.mode });
          await loadModels();
          render();
        },
      )]),
    );
    if (h?.modes?.length)
      footer.append(
        icon('shield'),
        pick(
          'Permission',
          h.modes.map((m) => [m.id, m.name]),
          prefs.mode || 'ask',
          (v) => set({ mode: v }),
        ),
      );
    footer.append(
      gap(),
      button([creature(h?.id), modelLabel(h)], () => chooseModel(h), 'clip'),
    );
  } else if (page === 'room') footer.append(icon('folder'), room()?.project || '');
  else {
    if (a?.project && page === 'chat')
      footer.append(
        icon('folder'),
        a.project,
        icon('pc'),
        a.machine || '',
        icon('shield'),
        button(MODES[a.mode] || 'Permissions', () => changeMode(a)),
      );
    footer.append(
      gap(),
      button([creature(a?.kind), a?.modelName || 'Model'], () => chooseModel(null, a)),
    );
  }
  return div(
    'composer',
    draft.files.map((f, i) =>
      div(
        'attached row',
        el('span', 'clip', f.name),
        /\.(png|jpe?g|webp|gif)$/i.test(f.name)
          ? button('Notes', () => annotate('data:image/' + (/\.jpe?g$/i.test(f.name) ? 'jpeg' : f.name.split('.').pop().toLowerCase()) + ';base64,' + f.data, f.name, i))
          : null,
        button('×', () => {
          draft.files.splice(i, 1);
          render();
        }, '', 'Remove ' + f.name),
      ),
    ),
    page === 'chat' && queued(a),
    note && div('note muted', note),
    div('fieldBox', list.node, div('field row', attach, input, mic, send)),
    footer,
  );
}
/** At once, without a question. */
async function stopNow(a) {
  if (demo) return notice('Preview only. No changes were sent.');
  say('Stopping…');
  await post('stop', { agent: a.id });
  restart();
}
/** What waits for this answer to end: change it, send it now or take it back. */
function queued(a) {
  const change = async (q, what) => {
  if (demo) return notice('Preview only. No changes were sent.');
    await post('queue', { agent: a.id, id: q.id, ...what });
    editing = null;
    restart();
  };
  return (d.queued || []).map((q) => {
    if (editing?.id === q.id) {
      const box = el('textarea', 'qedit', '');
      box.value = editing.text;
      box.oninput = () => (editing.text = box.value);
      return div('queued row', box, button('Save', () => change(q, { text: box.value }), 'on'), button('Cancel', () => ((editing = null), render())));
    }
    const words = q.sending ? 'Sending…' : q.failed || 'Goes out after this answer';
    return div(
      'queued row',
      div('grow', div('clip', q.text || (q.names || []).join(', ')), small(words)),
      !q.sending && !q.uncertain && (a.canSteer || a.canStop) &&
        button('Send now', () => change(q, { now: true, interrupt: !a.canSteer }), '', a.canSteer ? 'Put into the running answer' : 'Stop the answer and send this'),
      !q.sending && !q.uncertain && button('Change', () => ((editing = { id: q.id, text: q.text }), render())),
      !q.sending && button('Remove', () => change(q, { remove: true })),
    );
  });
}
let recording;
async function dictate(key, draft, input) {
  if (demo) return notice('Dictation is off in the preview.');
  input.focus();
  if (!window.MediaRecorder?.isTypeSupported('audio/mp4') || !navigator.mediaDevices) {
    draft.voice = true;
    return notice('Press Windows + H for voice typing.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const release = () => stream.getTracks().forEach((t) => t.stop());
  if (key !== page + id || document.hidden || recording) return release();
  try {
    const recorder = new MediaRecorder(stream, { mimeType: 'audio/mp4', audioBitsPerSecond: 64000 });
    const chunks = [];
    let discard = false;
    const stop = (cancel = false) => {
      discard = cancel;
      if (recorder.state !== 'inactive') recorder.stop();
      release();
    };
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.onerror = () => {
      stop(true);
      notice('Recording failed. Try Windows + H.');
    };
    recorder.onstop = async () => {
      release();
      clearTimeout(timer);
      recording = null;
      if (discard || document.hidden || key !== page + id) return;
      render();
      notice(here('Transcribing on your Mac…'));
      try {
        const response = await fetch('/v1/voice', {
          method: 'POST',
          body: new Blob(chunks, { type: 'audio/mp4' }),
        });
        const result = await response.json();
        if (!result.transcript) throw Error(result.error || 'No speech detected.');
        draft.text = [draft.text, result.transcript].filter(Boolean).join(' ');
        draft.voice = true;
        if (key === page + id) render();
        notice('');
      } catch (e) {
        notice(e.message);
      }
    };
    recorder.start();
    const timer = setTimeout(() => stop(), 60000);
    recording = { key, stop };
    render();
  } catch (e) {
    release();
    throw e;
  }
}
function go(next, key = '') {
  recording?.stop(true);
  page = next;
  id = key;
  back = null;
  editing = null;
  note = '';
  find = null;
  turn = null;
  if (!demo) {
    d.queued = [];
    d.turns = null;
  }
  path = query = '';
  board = page === 'room';
  if (!demo) {
    d.chat = d.chief = d.roomMessages = d.limit = d.space = d.changes = d.tasks = d.todos = d.cards = d.entries = null;
  }
  if (page === 'chat')
    expanded.add(
      d.projects.find((p) => p.places?.some((place) => place.sessions?.includes(id)))?.id ||
        d.projects.find((p) => p.name === agent()?.project)?.id ||
        'other:' + agent()?.project,
    );
  render(true);
  restart();
}
function render(reset = false) {
  rendering = true;
  try {
  const openSteps = [...main.querySelectorAll('details')].map((x) => x.open);
  const asksTop = main.querySelector('.asks')?.scrollTop || 0;
  const old = main.querySelector('.scroll'),
    top = old?.scrollTop || 0;
  const bottom = !old || old.scrollHeight - top - old.clientHeight < 38;
  const focused = document.activeElement,
    typing = focused.matches('textarea,input.search,input.findbox'),
    own = focused.dataset?.key,
    where = typing && (focused.matches('.own') ? '.own' : focused.matches('.findbox') ? '.findbox' : focused.matches('.qedit') ? '.qedit' : focused.matches('.search') ? 'input.search' : 'textarea.words');
  const cursor = typing ? [focused.selectionStart, focused.selectionEnd] : [];
  document.body.classList.toggle('closed', !!prefs.closed);
  document.documentElement.style.zoom = (prefs.zoom || 100) / 100;
  sidebar();
  const views = {
    welcome: () => shell(hello()),
    today: () => shell(...(demo ? [el('h1', '', 'Today'), small('Preview')] : [...feed.view(), struggles.weekly()])),
    new: () => [
      welcomeState?.status === 'existing'
        ? div('quietTour row', small(welcomeState.quietLine || 'Alfred here. Say /tour anytime.'), gap(), button('Show me around', () => openWelcome({ replay: true }), 'on'), button('Dismiss', dismissExisting, 'muted'))
        : null,
      div('center', widget()),
      composer(),
    ],
    chat: () => chatView(false),
    alfred: () => chatView(true),
    rooms,
    setup,
    room: roomView,
    work,
    health,
    accounts,
    files,
    search: searchPage,
  };
  main.className = page;
  const before = stage.capture(main);
  main.replaceChildren(...[views[page]()].flat().filter((x) => x != null && x !== false));
  if (lost)
    main.prepend(
      div('lost banner', el('span', '', here('Can’t reach your Mac. Trying again…')), small(lost), button(page === 'room' ? 'Try again' : 'Try now', () => restart(), 'on')),
    );
  document.querySelector('.updatePopup')?.remove();
  const foundToolUpdates = (toolUpdateInfo?.updates || []).filter((x) => !dismissedTools.has(x.id));
  if ((alone && !demo || showDemoUpdates) && !typing && !document.querySelector('dialog') && !(main.querySelector('.asks')?.children.length) && (updateInfo?.showLine || foundToolUpdates.length)) {
    const pop = div('updatePopup');
    if (updateInfo?.showLine) {
      const version = updateInfo.available?.version || '';
      const changes = (updateInfo.available?.changes || []).filter(Boolean).slice(0, 3);
      pop.append(div('updateHeading', `Crew ${version} is here`), changes.length ? small(changes.join(' · ')) : null,
        row(gap(), button('Update', () => applyUpdate(), 'on'), button('Later', () => dismissUpdate(), '')));
    }
    for (const item of foundToolUpdates) pop.append(div('updateToolRow', div('', `${item.name} ${item.newest} is here. You have ${item.version}.`), row(gap(), button('Update', () => updateTool(item.id), 'on'), button('Later', async () => { dismissedTools.add(item.id); await post('tool-updates', { do: 'later', tool: item.id }).catch(() => {}); toolUpdateInfo = await get('tool-updates').catch(() => toolUpdateInfo); render(); }, ''))));
    document.body.append(pop);
    const popupRect = pop.getBoundingClientRect();
    const overlaps = [...main.querySelectorAll('textarea,input')].some((field) => {
      const r = field.getBoundingClientRect();
      return r.width && r.height && r.left < popupRect.right && r.right > popupRect.left && r.top < popupRect.bottom && r.bottom > popupRect.top;
    });
    if (overlaps) pop.remove();
  }
  if (prefs.closed)
    main.prepend(
      div(
        'reopen',
        tool('side', 'Show sidebar', () => set({ closed: false })),
      ),
    );
  drawAlfred();
  if (!reset) main.querySelectorAll('details').forEach((x, i) => (x.open = !!openSteps[i]));
  redraw(settingViews, needs);
  mark(main, find?.word || '');
  if (!reset && main.querySelector('.asks')) main.querySelector('.asks').scrollTop = asksTop;
  if (page === 'room' && board && room() && d.cards)
    stage.mount(main.querySelector('.board'), reset ? null : before,
      stage.links(d.cards, d.roomTasks, room().members), d.said);
  const sc = main.querySelector('.scroll');
  if (sc) {
    sc.scrollTop = (sc.matches('.conversation') || page === 'welcome') && (bottom || reset) ? sc.scrollHeight : reset ? 0 : top;
    syncJump(sc);
  }
  if (typing && !reset) {
    const input = [...document.querySelectorAll(where)].find((x) => x.dataset.key === own);
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(...cursor);
  }
  } finally {
    rendering = false;
  }
}
function currentReactionState() {
  const healthByName = new Map((d.machines || []).map((m) => [m.name, m]));
  return {
    ...d.state,
    machines: (d.state.machines || []).map((m) => ({ ...m, ...healthByName.get(m.name) })),
    tools: d.tools || [],
    accounts: d.accounts || [],
    projects: d.projects || [],
    limit: d.limit,
  };
}
function openAlfredWin() {
  alfredOpen = true;
  alfredMenu = false;
  alfredBubble = null;
  clearTimeout(alfredBubbleTimer);
  render();
  if (!demo && !d.chief) restart();
  document.querySelector('.alfred-window textarea.words')?.focus();
}
function menuTrigger(cls) {
  const b = button('⋯', () => { alfredMenu = !alfredMenu; render(); }, cls, 'Alfred options');
  b.setAttribute('aria-haspopup', 'menu');
  b.setAttribute('aria-expanded', String(alfredMenu));
  return b;
}
function alfredStartCards() {
  const cards = startCards(currentReactionState());
  return cards.length
    ? div('alfred-starts', small('Start here'), div('alfred-start-grid', cards.map((c) => button([small(c.kicker), el('strong', '', c.title)], () => sendAlfredText(c.prompt), 'card alfred-start-card', c.prompt))))
    : null;
}
function alfredInset() {
  const rail = !prefs.closed && nav?.getBoundingClientRect();
  return { left: rail && rail.width > 0 && rail.right < innerWidth - 120 ? Math.round(rail.right) + 14 : 18, right: 18, top: 18, bottom: 18 };
}
function alfredBlocked() {
  return [...document.querySelectorAll('textarea, .words, .send, .field, .footer, .composer, .asks .request, dialog[open], .approval, .requestCard')]
    .filter((n) => !n.closest('.alfred-orb-layer'))
    .map((n) => n.getBoundingClientRect())
    .filter((r) => r.right > r.left && r.bottom > r.top);
}
function positionAlfred(layer, orb, bubble, win, menu, menuButton, corner, inset) {
  const top = corner[0] === 't', left = corner[1] === 'l', ex = left ? inset.left : inset.right, ey = top ? inset.top : inset.bottom;
  const pin = (n, dx = 0, dy = 0) => {
    if (!n) return;
    n.style.left = left ? `${ex + dx}px` : 'auto';
    n.style.right = left ? 'auto' : `${ex + dx}px`;
    n.style.top = top ? `${ey + dy}px` : 'auto';
    n.style.bottom = top ? 'auto' : `${ey + dy}px`;
  };
  orb.dataset.corner = layer.dataset.corner = corner;
  pin(orb);
  pin(bubble, 0, 58);
  if (win) {
    if (innerWidth < 640) { win.style.left = win.style.right = '14px'; win.style.width = 'auto'; }
    else { win.style.left = left ? `${Math.min(ex, Math.max(18, innerWidth - 388))}px` : 'auto'; win.style.right = left ? 'auto' : `${ex}px`; win.style.width = ''; }
    const fr = document.querySelector('main .composer, main .field')?.getBoundingClientRect();
    const wt = ey + 60;
    win.style.top = top ? `${wt}px` : 'auto';
    win.style.bottom = top ? 'auto' : `${ey + 88}px`;
    win.style.maxHeight = top && fr && fr.top > wt + 200 ? `${Math.min(490, Math.floor(fr.top - wt - 12))}px` : '';
  }
  if (!win) pin(menu, 0, 56);
  pin(menuButton, 10, 54);
}
function drawAlfred() {
  if (orbDragging) return;
  const winOld = document.querySelector('.alfred-window .conversation');
  const winTop = winOld?.scrollTop || 0;
  const winBottom = !winOld || winOld.scrollHeight - winTop - winOld.clientHeight < 38;
  const winOpenSteps = [...document.querySelectorAll('.alfred-window details')].map((x) => x.open);
  document.querySelector('.alfred-orb-layer')?.remove();
  if (prefs.showAlfred === false || page === 'alfred') return;
  const layer = div('alfred-orb-layer');
  layer.dataset.hidden = String(document.hidden);
  const needsCount = (d.state.approvals || []).length;
  const orb = button(
    [el('span', 'alfred-rig', icon('alfred')), needsCount ? el('span', 'alfred-orb-dot') : null],
    () => {
      if (orbMoved) return;
      if (alfredOpen) { alfredOpen = alfredMenu = false; render(); }
      else openAlfredWin();
    },
    'alfred-orb',
    needsCount ? `Open Alfred chat, ${needsCount} waiting` : 'Open Alfred chat',
  );
  orb.setAttribute('aria-expanded', String(alfredOpen));
  orb.setAttribute('aria-controls', 'alfred-floating-window');
  const chief = (d.state.agents || []).find((x) => x.id === 'chief');
  if (alfredSending || chief?.state === 'working') orb.dataset.thinking = 'true';
  if (Date.now() < alfredHopUntil) orb.dataset.done = 'true';
  orb.oncontextmenu = (e) => { e.preventDefault(); alfredMenu = !alfredMenu; render(); };
  const savedCorner = prefs.alfredCorner || 'br', inset = alfredInset(), vp = { w: innerWidth, h: innerHeight };
  const centres = orbCentres(vp, inset, 48);
  const displayCorner = snapOrb(centres[savedCorner] || centres.br, { x: 0, y: 0 }, vp, inset, 48, alfredBlocked());
  let drag = null;
  orb.onpointerdown = (e) => {
    if (e.button !== 0) return;
    drag = { x0: e.clientX, y0: e.clientY, moved: false, pts: [{ x: e.clientX, y: e.clientY, t: e.timeStamp }] };
    orb.setPointerCapture(e.pointerId);
  };
  orb.onpointermove = (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (!drag.moved && Math.hypot(dx, dy) > 5) { drag.moved = orbDragging = true; orb.dataset.dragging = 'true'; }
    drag.pts = [...drag.pts.slice(-4), { x: e.clientX, y: e.clientY, t: e.timeStamp }];
    if (drag.moved) orb.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
  };
  orb.onpointerup = (e) => {
    if (!drag) return;
    const moved = drag.moved, endT = e.timeStamp, recent = drag.pts.filter((p) => endT - p.t <= 120);
    const p0 = recent[0] || drag.pts.at(-1), p1 = recent.at(-1) || p0, dt = Math.max(1, p1.t - p0.t);
    const velocity = p1 !== p0 && endT - p1.t < 80 ? { x: ((p1.x - p0.x) / dt) * 1000, y: ((p1.y - p0.y) / dt) * 1000 } : { x: 0, y: 0 };
    // Measure where the orb was released before resetting its drag transform.
    const rect = orb.getBoundingClientRect();
    orb.style.transform = '';
    delete orb.dataset.dragging;
    orbDragging = false;
    drag = null;
    if (moved) {
      orbMoved = true;
      save({ alfredCorner: snapOrb({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, velocity, { w: innerWidth, h: innerHeight }, alfredInset(), rect.width || 48, alfredBlocked()) });
      setTimeout(() => { orbMoved = false; }, 0);
      render();
    }
  };
  orb.onpointercancel = () => { drag = null; orbDragging = false; orb.style.transform = ''; delete orb.dataset.dragging; };
  layer.append(orb);

  let bubble = null;
  if (alfredBubble) {
    bubble = button(
      [alfredBubble.kind === 'needs' ? el('span', 'alfred-bubble-dot') : null, el('span', '', alfredBubble.text)],
      () => {
        const chat = alfredBubble?.chat;
        alfredBubble = null;
        clearTimeout(alfredBubbleTimer);
        if (chat) go('chat', chat);
        else openAlfredWin();
      },
      'alfred-bubble',
      'Open chat: ' + alfredBubble.text,
    );
    bubble.setAttribute('role', 'status');
    bubble.setAttribute('aria-live', 'polite');
    bubble.dataset.kind = alfredBubble.kind || '';
    bubble.onmouseenter = () => clearTimeout(alfredBubbleTimer);
    bubble.onmouseleave = () => { clearTimeout(alfredBubbleTimer); alfredBubbleTimer = setTimeout(() => { alfredBubble = null; render(); }, 6000); };
    layer.append(bubble);
  }

  let win = null;
  if (alfredOpen) {
    const draft = drafts.get('alfredchief') || { text: '', files: [] };
    const input = el('textarea', 'words');
    input.rows = 1;
    input.dataset.key = 'alfredchief';
    input.placeholder = 'Message Alfred';
    input.setAttribute('aria-label', 'Message Alfred');
    input.value = draft.text;
    input.oninput = () => { draft.text = input.value; drafts.set('alfredchief', draft); keepDrafts(); input.style.height = 'auto'; input.style.height = Math.min(120, input.scrollHeight) + 'px'; };
    input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAlfred(input); } };
    const sendBtn = tool('send', 'Send message to Alfred', () => sendAlfred(input));
    sendBtn.className = 'send';
    const winConversation = conversationBox(
      transcript(d.chief || [], { alfred: true }),
      !demo && !d.chief
        ? small(lost ? 'The messages could not be read.' : 'Loading messages…')
        : !d.chief?.length
          ? alfredStartCards()
          : null,
      alfredWorkingRow(d.chief),
    );
    win = div(
      'alfred-window',
      el(
        'header',
        'alfred-window-head',
        icon('alfred'),
        el('strong', '', 'Alfred'),
        gap(),
        menuTrigger('alfred-head-menu'),
        button('Open big', () => { alfredOpen = alfredMenu = false; go('alfred', 'chief'); }, 'alfred-head-btn', 'Open Alfred chat full screen'),
        button('Close', () => { alfredOpen = false; render(); document.querySelector('.alfred-orb')?.focus(); }, 'alfred-head-btn', 'Close Alfred chat'),
      ),
      winConversation,
      div('field row', input, sendBtn),
    );
    win.id = 'alfred-floating-window';
    win.setAttribute('role', 'dialog');
    win.setAttribute('aria-label', 'Alfred chat');
    layer.append(win);
  }

  let menu = null;
  if (alfredMenu) {
    const quietNow = Number(prefs.alfredQuietUntil || 0) > Date.now();
    const quietBtn = button(quietNow ? 'Resume Alfred' : 'Quiet for today', () => {
      if (quietNow) save({ alfredQuietUntil: 0 });
      else {
        const until = new Date();
        until.setHours(24, 0, 0, 0);
        save({ alfredQuietUntil: until.getTime() });
        reactions.quietToday();
        alfredBubble = null;
        clearTimeout(alfredBubbleTimer);
      }
      alfredMenu = false;
      render();
      document.querySelector('.alfred-orb')?.focus();
    });
    quietBtn.setAttribute('role', 'menuitem');
    const openBtn = button('Open Alfred chat', openAlfredWin, '', 'Open Alfred chat');
    openBtn.setAttribute('role', 'menuitem');
    menu = div('alfred-menu', openBtn, quietBtn);
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Alfred options');
    (win || layer).append(menu);
  }

  const menuButton = alfredOpen ? null : menuTrigger('alfred-menu-button');
  if (menuButton) {
    if (alfredMenu) menuButton.dataset.open = 'true';
    layer.append(menuButton);
  }

  positionAlfred(layer, orb, bubble, win, menu, menuButton, displayCorner, inset);
  document.body.append(layer);
  if (win) {
    win.querySelectorAll('details').forEach((x, i) => (x.open = !!winOpenSteps[i]));
    const conv = win.querySelector('.conversation');
    if (conv) { conv.scrollTop = winBottom ? conv.scrollHeight : winTop; syncJump(conv); }
  }
  if (!drag) {
    requestAnimationFrame(() => {
      if (!layer.isConnected || orb.dataset.dragging) return;
      const boxSize = orb.getBoundingClientRect().width || 48, ci = alfredInset(), vpNow = { w: innerWidth, h: innerHeight };
      const cNow = orbCentres(vpNow, ci, boxSize);
      const next = snapOrb(cNow[savedCorner] || cNow.br, { x: 0, y: 0 }, vpNow, ci, boxSize, alfredBlocked());
      if (next !== layer.dataset.corner) positionAlfred(layer, orb, bubble, win, menu, menuButton, next, ci);
    });
  }
}
async function sendAlfredText(raw) {
  const text = String(raw || '').trim();
  if (!text) return;
  if (demo) {
    notice('Preview only. No changes were sent.');
    return false;
  }
  const mine = { role: 'you', text, at: Date.now() };
  (d.chief ||= []).push(mine);
  alfredSending = true;
  render();
  try {
    await post('send', { agent: 'chief', text, requestId: crypto.randomUUID() });
    alfredSending = false;
    triggerAlfredHop();
    restart();
    return true;
  } catch (e) {
    alfredSending = false;
    const at = d.chief.indexOf(mine);
    if (at >= 0) d.chief.splice(at, 1);
    notice(e.message);
    render();
    return false;
  }
}
async function sendAlfred(input) {
  const text = input.value.trim();
  if (!text) return;
  if (demo) return notice('Preview only. No changes were sent.');
  input.value = '';
  drafts.delete('alfredchief');
  keepDrafts();
  const ok = await sendAlfredText(text);
  if (!ok) {
    drafts.set('alfredchief', { text, files: [] });
    const field = document.querySelector('.alfred-window textarea.words');
    if (field) {
      field.value = text;
      field.focus();
    }
  }
}
function visibleReactionCards() {
  const visible = [];
  if (main.querySelector('.asks .request')) {
    const reqs = waiting(page === 'chat');
    if (!reqs.length) visible.push({ kind: 'needs' });
    else for (const r of reqs) visible.push({ kind: 'needs', chat: r.agentId || r.id || '' });
  }
  if (main.querySelector('.limitLine') || page === 'accounts' || settingsPage() === 'Usage') visible.push({ kind: 'limit' });
  if (main.querySelector('.lost.banner') || page === 'health') visible.push({ kind: 'offline' });
  if (page === 'chat' && id && !document.hidden) visible.push({ kind: 'finished', chat: id });
  return visible;
}
function checkAlfredReactions() {
  const reactionState = currentReactionState();
  const quiet = Number(prefs.alfredQuietUntil || 0) > Date.now();
  const chiefState = (reactionState.agents || []).find((x) => x.id === 'chief')?.state || null;
  if (lastChiefState === 'working' && chiefState && chiefState !== 'working') triggerAlfredHop();
  lastChiefState = chiefState;
  if (reactionBaseline && !quiet) {
    const events = reactionChanges(reactionBaseline, reactionState);
    if (events.some((e) => e.kind === 'finished')) triggerAlfredHop();
    reactions.add(events);
  }
  reactionBaseline = reactionState;
  maybeAlfredReaction();
}
function maybeAlfredReaction() {
  const quietUntil = Number(prefs.alfredQuietUntil || 0);
  const typing = Date.now() - lastTypedAt < 4000;
  const item = reactions.take(Date.now(), {
    typing,
    quiet: quietUntil > Date.now(),
    visibleCards: visibleReactionCards(),
  });
  if (!item) return;
  alfredBubble = item;
  clearTimeout(alfredBubbleTimer);
  render();
  alfredBubbleTimer = setTimeout(() => {
    alfredBubble = null;
    render();
  }, 6000);
}
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key === 'f' && (page === 'chat' || page === 'alfred')) {
    e.preventDefault();
    find ??= { word: '', index: 0 };
    render();
    main.querySelector('.findbox').focus();
  }
  // Number keys answer a waiting question, unless a field with words in it has the cursor.
  if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey && !document.querySelector('dialog') && !(e.target.matches?.('textarea,input') && e.target.value)) {
    if ((page === 'chat' && digit(waiting(true), Number(e.key), render)) || (page === 'work' && digit(waiting(false), Number(e.key), render))) e.preventDefault();
  }
  if (e.ctrlKey && e.key === 'k') {
    e.preventDefault();
    go('search');
  }
  if (e.key === 'Escape' && find && !document.querySelector('dialog')) {
    find = null;
    return render();
  }
  if (e.ctrlKey && ['+', '=', '-', '0'].includes(e.key)) {
    e.preventDefault();
    zoom(e.key === '0' ? 0 : e.key === '-' ? -5 : 5);
  }
  if (e.ctrlKey && e.key === ',') {
    e.preventDefault();
    openSettings(settingsPage() || 'Profile');
  }
  if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
    if (alfredMenu) {
      alfredMenu = false;
      render();
      document.querySelector(alfredOpen ? '.alfred-head-menu' : '.alfred-orb')?.focus();
    } else if (alfredOpen) {
      alfredOpen = false;
      render();
      document.querySelector('.alfred-orb')?.focus();
    } else if (board) {
      board = false;
      render();
    } else if (pane()) togglePanel();
    else {
      // Twice within a second stops the running answer.
      const a = page === 'chat' && agent();
      if (!a || a.state !== 'working' || !a.canStop) return;
      if (Date.now() - escaped < 1000) {
        escaped = 0;
        stopNow(a).catch((x) => notice(x.message));
      } else {
        escaped = Date.now();
        say('Press Esc again to stop.');
      }
    }
  }
});
document.addEventListener('focusin', (e) => {
  if (!rendering && alfredBubble && e.target?.matches?.('textarea,input,[contenteditable="true"]')) {
    alfredBubble = null;
    clearTimeout(alfredBubbleTimer);
    render();
  }
});
document.addEventListener('input', () => {
  lastTypedAt = Date.now();
  if (alfredBubble) {
    alfredBubble = null;
    clearTimeout(alfredBubbleTimer);
    render();
  }
}, true);

import { polling } from './poll.mjs';
async function api(url, body, signal) {
  if (demo) throw Error('Preview only. No changes were sent.');
  if (url !== '/preferences' && document.hidden && !prefs.tellDone && !prefs.tellNeeds) throw new DOMException('Window hidden', 'AbortError');
  const res = await fetch(url, {
    signal,
    ...(body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
  if (!res.ok) throw Error((await res.json().catch(() => null))?.error || 'Open Crew again from Start.');
  return res.json();
}
const get = (name, q = {}, signal) =>
  api('/v1/' + name + (Object.keys(q).length ? '?' + new URLSearchParams(q) : ''), null, signal);
const post = (name, body) => api('/v1/' + name, body);
let saving = Promise.resolve();
function save(changes) {
  Object.assign(prefs, changes);
  if (!demo) {
    const sticky = { ...prefs, mode: prefs.mode === 'full' ? 'ask' : prefs.mode };
    saving = saving.then(() => api('/preferences', sticky)).catch(() => notice('Could not save the view.'));
  }
}
function set(changes) {
  save(changes);
  render();
}
async function refreshStats(signal) {
  const selected = range;
  const stats = demo ? d.stats : await get('stats', { range }, signal);
  if (selected === range && !signal?.aborted) {
    d.stats = stats;
    render();
  }
}
async function loadModels(signal) {
  if (demo) return;
  const place = prefs.place || 'mac';
  const { harnesses, looking: stillLooking } = await get('harnesses', { place }, signal);
  if (!signal?.aborted && place === (prefs.place || 'mac')) {
    d.harnesses = harnesses.filter((h) => h.id !== 'api');
    d.harnessesLooking = !!stillLooking;
    // Still looking: the list comes in a moment; asked again instead of showing nothing.
    if (stillLooking) setTimeout(() => loadModels(), 2000);
  }
}
function modelOf(h) {
  return h?.models.find((m) => m.id === prefs.model) || h?.models[0];
}
function modelLabel(h) {
  const m = modelOf(h);
  return [m?.name || h?.name || 'Choose model', m?.efforts?.includes(prefs.effort) ? prefs.effort : m?.effort]
    .filter(Boolean)
    .join(', ');
}
async function chooseModel(h, a) {
  if (!a && !demo) await loadModels();
  const list =
    a && !demo
      ? (await get('harnesses', { place: a.machine === d.machines[0]?.name ? 'mac' : 'windows' })).harnesses
      : d.harnesses;
  const dialog = modal('Model');
  if (!list.length) {
    dialog.append(small(d.harnessesLooking ? 'Looking for tools…' : 'No tools are ready yet. Sign in or set one up, then choose a model.'));
    return;
  }
  let choices = 0;
  for (const item of list) {
    if (a && a.id !== 'chief' && a.kind !== item.id) continue;
    dialog.append(el('h2', '', item.name));
    if (!item.ready) {
      dialog.append(small(item.why || 'Unavailable'));
      continue;
    }
    for (const m of item.models) {
      choices++;
      const choose = async (effort) => {
        const selection = { harness: item.id, model: m.id, effort };
        if (a) await post('session/config', { agent: a.id, ...selection, scope: 'chat' });
        else set({ ...selection, mode: h?.id === item.id ? prefs.mode : 'ask' });
        dialog.close();
        if (a) restart();
      };
      dialog.append(
        row(
          button(m.name, () => choose(m.effort), 'grow'),
          (m.efforts || []).map((v) =>
            button(v, () => choose(v), h === item && modelOf(h) === m && prefs.effort === v ? 'on' : ''),
          ),
        ),
      );
    }
  }
  if (!choices) dialog.append(small('No models are available here yet.'));
}
async function changeMode(a) {
  const list = demo
    ? d.harnesses
    : (await get('harnesses', { place: a.machine === d.machines[0]?.name ? 'mac' : 'windows' })).harnesses;
  const modes = list.find((h) => h.id === a.kind)?.modes;
  if (!modes?.length) return notice('This tool has no permission settings here.');
  const dialog = modal(
    'Permissions',
    modes.map((m) =>
      button(
        [m.name, small(m.says)],
        async () => {
          if (m.id === 'full' && !confirm(bypass(m))) return;
          await post('session/config', { agent: a.id, scope: 'chat', mode: m.id, confirmFull: m.id === 'full' });
          dialog.close();
          restart();
        },
        'line',
      ),
    ),
  );
}
async function chatMenu() {
  const a = agent();
  if (!a) return;
  const ways = demo ? {} : await get('chat/ways', { agent: id }).catch(() => ({}));
  const dialog = modal(title(a));
  if (!demo && a.machine === d.machines[0]?.name && a.machine && ['claude', 'codex'].includes(a.kind))
    dialog.append(chatAccount(io, a));
  for (const [k, label] of [
    ['app', 'App'],
    ['terminal', 'Terminal'],
    ['remote', 'Remote control'],
    ['cloud', 'Cloud'],
  ]) {
    const way = ways[k];
    if (!way) continue;
    dialog.append(
      button(
        here(label + ' on Mac'),
        () => {
          if (ways.running) return notice('Stop the chat first so it doesn’t run twice.');
          const quote = (value) => "'" + String(value).replaceAll("'", "'\\''") + "'";
          const env = Object.entries(way.env || {})
            .filter(([name]) => ['CODEX_HOME', 'CLAUDE_CONFIG_DIR'].includes(name))
            .map(([name, val]) => name + '=' + quote(val));
          const command = way.url || [...env, quote(way.command), ...way.args.map(quote)].join(' ');
          modal(
            here(label + ' on Mac'),
            small(here('Use this on the Mac in the original account.')),
            el('pre', '', way.cwd, way.cwd ? '\n' : '', command),
            button('Copy', () => navigator.clipboard.writeText(command), 'pill'),
          );
        },
        'line',
      ),
    );
  }
  if (!alone && (a.where === 'mac' || a.where === 'pc')) {
    const to = a.where === 'mac' ? 'windows' : 'mac';
    dialog.append(
      button('Move to ' + (to === 'mac' ? 'the Mac' : 'the PC'), async () => {
        if (job) return notice('A chat is starting.');
        const result = await post('projects/move', { agent: a.id, place: to, requestId: crypto.randomUUID(), includeUnsaved: false });
        dialog.close();
        job = result.job;
        forking = true;
        notice('Moving…');
        restart();
      }, 'line'),
    );
  }
  if (!demo)
    dialog.append(
      button('Files it made', () => {
        dialog.close();
        return madeFiles({ get: (n, q) => get(n, q) }, a.id);
      }, 'line'),
    );
  const mark = async (body) => {
    await post('chat/mark', { agent: a.id, ...body });
    dialog.close();
    go(body.archived ? 'new' : 'chat', body.archived ? '' : a.id);
  };
  dialog.append(
    button(
      'Rename',
      () => {
        const name = prompt('Chat name', title(a));
        if (name != null) return mark({ name });
      },
      'line',
    ),
    button('Archive', () => mark({ archived: true }), 'line'),
  );
}
let job, submittedText;
async function submit(draft, key, way = {}) {
  const text = draft.text.trim();
  if (!text || (draft.sending && page === 'new')) return;
  if (recording) return notice('Stop dictation before sending.');
  const fingerprint = JSON.stringify([
    text,
    draft.files.map((f) => f.name),
    prefs.project,
    prefs.harness,
    prefs.model,
    prefs.mode,
    prefs.place,
    prefs.effort,
  ]);
  if (draft.fingerprint !== fingerprint) {
    draft.fingerprint = fingerprint;
    draft.requestId = crypto.randomUUID();
  }
  const requestId = draft.requestId;
  if (text.toLowerCase() === '/tour') {
    drafts.delete(key);
    keepDrafts();
    openWelcome({ replay: true });
    return;
  }
  if (demo) return notice('Preview only. No changes were sent.');
  draft.sending = true;
  try {
    if (page === 'new') {
      if (job) return notice('A chat is starting.');
      const h = d.harnesses.find((x) => x.id === prefs.harness && x.ready) || d.harnesses.find((x) => x.ready);
      if (alone && plainFolder()) {
        if (!h) throw Error('Install and sign in to Claude or Codex first: Tools and sign-in, bottom left.');
        const m = modelOf(h),
          mode = h.modes?.find((x) => x.id === prefs.mode)?.id || h.modes?.[0]?.id;
        if (mode === 'full' && !confirm(bypass(h.modes.find((x) => x.id === mode)))) return;
        notice('Starting chat…');
        await post('pc/chat', { folder: prefs.folder || '', harness: h.id, model: m?.id, effort: m?.efforts?.includes(prefs.effort) ? prefs.effort : m?.effort, mode, confirmFull: mode === 'full', task: text });
        if (draft.text.trim() === text && drafts.delete(key)) keepDrafts();
        render();
        return restart();
      }
      if (!project() || !h) throw Error('Choose an available project and model.');
      if (!demo && project().places?.length) {
        const destination = d.projectMachines?.find((x) => (prefs.alone && (prefs.place || 'mac') === 'mac' ? x === d.projectMachines[0] : x.platform === (prefs.place || 'mac')) && x.connected);
        if (!destination || !project().places.some((p) => p.machine === destination.name))
          throw Error('This project is unavailable on the selected machine.');
      }
      const m = modelOf(h),
        mode = h.modes?.find((x) => x.id === prefs.mode)?.id || h.modes?.[0]?.id;
      if (mode === 'full' && !confirm(bypass(h.modes.find((x) => x.id === mode)))) return;
      const payload = {
        id: project().id,
        place: prefs.place || 'mac',
        harness: h.id,
        model: m?.id,
        effort: m?.efforts?.includes(prefs.effort) ? prefs.effort : m?.effort,
        mode,
        confirmFull: mode === 'full',
        task: text,
        requestId,
      };
      const result = await post('projects/start', payload);
      job = result.job;
      submittedText = text;
      notice('Starting chat…');
    } else {
      // The field is empty at once and the next words can be written; a failed send brings these back.
      const chat = page === 'chat' ? d.chat : page === 'alfred' ? d.chief : null;
      const mine = { role: 'you', text };
      drafts.delete(key);
      keepDrafts();
      if (chat && !(way.interrupt === undefined && way.steer === undefined && agent()?.state === 'working')) chat.push(mine);
      back = null;
      render();
      try {
        const result =
          page === 'room'
            ? await post('rooms/' + id + '/say', { text, requestId })
            : await post('send', { agent: id, text, requestId, attachments: draft.files, voice: !!draft.voice, ...way });
        if (result?.queued && chat?.includes(mine)) chat.splice(chat.indexOf(mine), 1);
      } catch (e) {
        if (chat?.includes(mine)) chat.splice(chat.indexOf(mine), 1);
        const since = drafts.get(key);
        drafts.set(key, since?.text ? { ...draft, fingerprint: null, text: draft.text + '\n' + since.text } : draft);
        keepDrafts();
        render();
        throw e;
      }
    }
    render();
    restart();
  } catch (e) {
    notice(e.message);
  } finally {
    draft.sending = false;
    if (page + id === key && drafts.get(key) === draft) render();
  }
}
const historyByMachine = new Map();
let forking = false,
  lastMeta = 0,
  lastHealth = 0,
  lastDetails = 0,
  chatRev,
  roomRev,
  jobRev;
let welcomeState = null;
const doneW = () => { welcomeState = { ...welcomeState, status: 'done', seen: true }; save({ welcomed: true }); };
function openWelcome({ replay = true } = {}) { go('welcome'); hello.start({ replay }); }
async function dismissExisting() { doneW(); render(); if (!demo) await post('welcome', { do: 'dismiss', device: alone ? 'pc' : 'windows' }).catch(() => {}); }
const WTARGETS = { rooms: ['go', 'rooms'], work: ['go', 'work'], accounts: ['set', 'Accounts'], plugins: ['set', 'Plugins'], devices: ['set', 'Devices'], telegram: ['set', 'Telegram'], struggles: ['set', 'Struggles'] };
function openWelcomeTarget(t) { const x = WTARGETS[t]; return x?.[0] === 'set' ? openSettings(x[1]) : go(x?.[1] || 'new'); }
const hello = welcome({
  get: (n, q) => get(n, q),
  post: (n, b) => post(n, b),
  redraw: () => render(),
  alone: () => alone,
  demo,
  state: () => ({ name: prefs.name || '', tools: d.tools || [], accounts: d.accounts || [], rooms: d.rooms || [], agents: d.state?.agents || [], machines: d.machines || [] }),
  onName: (name) => save({ name }),
  openTarget: openWelcomeTarget,
  done: ({ prefill, target } = {}) => {
    doneW();
    if (prefill) drafts.set('new', { text: prefill, files: [] });
    if (target) return openWelcomeTarget(target);
    go('new'); requestAnimationFrame(() => main.querySelector('textarea.words')?.focus());
  },
});
const feed = today({ get: (n, q) => get(n, q), post: (n, b) => post(n, b), redraw: () => render(), open: (chat) => go('chat', chat) });
const struggles = strugglesPage({ get: (n, q) => get(n, q), post: (n, b) => post(n, b), redraw: () => render() });
const accountFor = projectAccount({ get: (n, q) => get(n, q), post: (n, b) => post(n, b), redraw: () => render() });
const proposed = proposals({ get: (n, q) => get(n, q), post: (n, b) => post(n, b), redraw: () => render() });
const poll = polling(
  async (signal, first) => {
    const target = page === 'alfred' ? 'chief' : id,
      now = Date.now();
    if (document.hidden) {
      // Minimised: only the list of chats, for the notifications.
      const state = await get('state', d.state.rev ? { since: d.state.rev, wait: 25 } : {}, signal);
      tell(news(d.state, state), prefs, '', (chat) => go('chat', chat));
      d.state = state;
      return;
    }
    const read = (route, q) => get(route, q, signal);
    const optional = (route, q) =>
      read(route, q).catch((e) => {
        signal.throwIfAborted();
        return {};
      });
    const wait = (rev) =>
      first || !rev
        ? {}
        : { since: rev, wait: page === 'health' ? 5 : page === 'rooms' || page === 'chat' ? 8 : 25 };
    if (job) {
      const j = await read('jobs', { id: job, ...wait(jobRev) });
      signal.throwIfAborted();
      jobRev = j.rev;
      if (j.state === 'running') return;
      job = jobRev = null;
      if (j.state === 'done' && !forking && drafts.get('new')?.text.trim() === submittedText && drafts.delete('new')) keepDrafts();
      submittedText = undefined;
      if (j.state !== 'done') forking = false;
      if (j.agentId && (page === 'new' || forking)) {
        forking = false;
        return go('chat', j.agentId);
      }
      if (j.state !== 'done' && drafts.has('new')) drafts.get('new').fingerprint = null;
      render();
      notice(j.error || 'Check the project for the new chat.');
    }
    const inChat = page === 'chat' || page === 'alfred';
    let updated = first;
    if (alfredOpen && !demo && page !== 'alfred') {
      const chat = await read('chat', { agent: 'chief', limit: 100 });
      signal.throwIfAborted();
      updated ||= chat.rev !== chiefRev;
      chiefRev = chat.rev;
      d.chief = chat.messages;
      if (updated) render();
    }
    if (inChat) {
      const chat = await read('chat', { agent: target, limit: 100, ...wait(chatRev) });
      signal.throwIfAborted();
      updated ||= chat.rev !== chatRev;
      chatRev = chat.rev;
      if (page === 'alfred') chiefRev = chat.rev;
      d[page === 'chat' ? 'chat' : 'chief'] = chat.messages;
      if (page === 'chat') d.queued = chat.queued || [];
    }
    if (page === 'room') {
      const r = await read('rooms/' + target, wait(roomRev));
      signal.throwIfAborted();
      updated ||= r.rev !== roomRev;
      roomRev = r.rev;
      d.roomMessages = first ? r.messages : [...d.roomMessages, ...r.messages].slice(-300);
      d.roomTasks = stage.updateTasks(first ? null : d.roomTasks, r.tasks);
      d.said = stage.speech(d.roomMessages, r.room.members, Date.now());
      d.cards = r.cards.filter((c) => c.column !== 'removed');
      d.rooms = [r.room, ...d.rooms.filter((x) => x.id !== r.room.id)];
    }
    const state = await read('state', inChat || page === 'room' ? {} : wait(d.state.rev));
    signal.throwIfAborted();
    if (lost) {
      lost = '';
      updated = true;
      notice('Connected again.');
    }
    tell(news(d.state, state), prefs, page === 'chat' ? id : '', (chat) => go('chat', chat));
    updated ||= state.rev !== d.state.rev;
    d.state = state;
    if (!first && page === 'new' && !alfredOpen && !d.stats?.building && Date.now() - lastMeta <= 90000) {
      checkAlfredReactions();
      if (updated) sidebar();
      return;
    }
    if (first && inChat) render();
    if ((first && page === 'new') || Date.now() - lastMeta > 90000) {
      const [ps, rs] = await Promise.all([optional('projects'), optional('rooms')]);
      signal.throwIfAborted();
      d.projectMachines = ps.machines || d.projectMachines;
      d.projects = ps.projects || d.projects;
      d.rooms = rs.rooms || d.rooms;
      lastMeta = Date.now();
      updated = true;
    }
    if (first && page === 'new') {
      await Promise.all([loadModels(signal), refreshStats(signal)]);
    } else if (page === 'new' && d.stats?.building) await refreshStats(signal);
    if (page === 'rooms') {
      const rs = await read('rooms');
      signal.throwIfAborted();
      d.rooms = rs.rooms;
      updated = true;
      if (first || active().some((r) => r.updatedAt !== d.roomTimes?.[r.id])) {
        d.counts ??= {};
        d.roomTimes ??= {};
        for (const r of active()) {
          if (d.counts[r.id] && d.roomTimes[r.id] === r.updatedAt) continue;
          const details = await optional('rooms/' + r.id);
          signal.throwIfAborted();
          d.counts[r.id] = details.cards;
          d.roomTimes[r.id] = r.updatedAt;
        }
      }
    }
    if (
      page === 'chat' &&
      (first || (updated && Date.now() - lastDetails >= 4000) || Date.now() - lastDetails >= 30000)
    ) {
      const [space, todos, tasks, changes, limit, turns] = await Promise.all(
        ['chat/space', 'todos', 'tasks', 'changes', 'chat/limit', 'chat/turns'].map((route) => optional(route, { agent: target })),
      );
      signal.throwIfAborted();
      lastDetails = Date.now();
      updated = true;
      Object.assign(d, { limit, turns: turns.turns, space, todos: todos.items, tasks: tasks.tasks, changes: changes.files });
    }
    if ((page === 'alfred' || alfredOpen) && first) d.memory = await optional('chief/memory');
    if (page === 'files' && first) {
      const result = await read('files', { project: target, path });
      signal.throwIfAborted();
      d.entries = result.entries;
      d.truncated = result.truncated;
    }
    if (page === 'health' || settingsPage() || !lastHealth || (page === 'chat' && now - lastHealth > 30000)) {
      const health = await optional('health');
      signal.throwIfAborted();
      d.machines = health.machines || [];
      lastHealth = Date.now();
      updated = true;
      for (const m of d.machines) {
        const past = historyByMachine.get(m.name) || [];
        if (!past.length || past.at(-1).at !== m.at) past.push({ ...m, apps: [], stuck: [] });
        historyByMachine.set(m.name, past.filter((x) => x.at > now - 600000).slice(-120));
      }
    }
    const wantsLimits = page === 'accounts' || page === 'health' || ['Accounts', 'Usage'].includes(settingsPage());
    if ((first && wantsLimits) || now - (d.limitsAt || 0) > 60000) {
      d.tools = (await optional('limits')).tools || [];
      d.accounts = (await optional('logins')).accounts || d.accounts;
      d.limitsAt = now;
      updated = true;
    }
    checkAlfredReactions();
    signal.throwIfAborted();
    if (updated) render();
  },
  (e) => {
    notice(e.message);
    if (!lost) {
      lost = e.message;
      render();
    }
  },
);
function restart() {
  if (!demo) poll(!document.hidden || !!prefs.tellDone || !!prefs.tellNeeds);
}
document.addEventListener('visibilitychange', () => {
  document.documentElement.dataset.hidden = String(document.hidden);
  const layer = document.querySelector('.alfred-orb-layer');
  if (layer) layer.dataset.hidden = String(document.hidden);
  if (document.hidden) recording?.stop(true);
  restart();
});

function searchPage() {
  const result = div(),
    inside = div();
  let timer, asked;
  /** Words inside chats, under the names. */
  function deeper() {
    clearTimeout(timer);
    const q = (asked = query);
    if (demo || q.trim().length < 2) return inside.replaceChildren();
    timer = setTimeout(async () => {
      const got = await get('search', { q }).catch(() => null);
      if (!got || q !== asked) return;
      inside.replaceChildren(
        ...(got.hits.length ? [small('In chats')] : []),
        ...got.hits.map((h) =>
          button(
            [el('div', 'clip', h.title), el('div', 'muted clip', h.line)],
            () => {
              go('chat', h.agent);
              find = { word: q, index: 0 };
            },
            'line hitRow',
          ),
        ),
      );
    }, 300);
  }
  function draw() {
    if (!query.trim()) {
      result.replaceChildren(small('Search chats and projects by name.'));
      inside.replaceChildren();
      return;
    }
    const found = agents().filter((a) =>
      [a.title, a.doing, a.project].join(' ').toLowerCase().includes(query.toLowerCase()),
    );
    result.replaceChildren(...(found.length ? found.map(chatRow) : [small('No matching chats or projects. Try another search.')]));
    deeper();
  }
  draw();
  const input = searchBox('Search chats and projects', draw);
  requestAnimationFrame(() => input.focus());
  return shell(el('h1', '', 'Search'), input, result, inside);
}
function work() {
  const waiting = agents().filter((a) => a.state === 'waiting');
  const date = new Date().toDateString();
  const recent = agents()
    .filter((a) => new Date(a.at).toDateString() === date)
    .sort((a, b) => b.at - a.at);
  return shell(
    row(
      el('h1', '', 'Working now'),
      gap(),
      button(
        d.state.away ? 'Away mode on' : 'Away mode off',
        async () => {
          if (
            confirm(
              d.state.away
                ? 'Stop receiving requests here?'
                : here('Receive permission requests while away from your Mac?'),
            )
          ) {
            await post('away', { on: !d.state.away });
            restart();
          }
        },
        'on',
      ),
    ),
    requests(false),
    waiting.length ? el('h2', '', 'Needs you', small('  ' + waiting.length)) : null,
    waiting.map(chatRow),
    el('h2', '', 'Working', small('  ' + working().length)),
    working().map(chatRow),
    !working().length && small(looking() ? 'Still looking…' : 'Nothing running.'),
    el('h2', '', 'Today'),
    !recent.length && looking() ? small('Still looking…') : null,
    recent.map((a) =>
      button(
        [
          small(new Date(a.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
          div('dot'),
          a.project,
          small(title(a)),
          gap(),
          small(a.state),
        ],
        () => openChat(a),
        'line',
      ),
    ),
  );
}
const form = { style: 'Simple', workers: 2, goal: '', title: '' };
function setup() {
  const field = (key, placeholder, max) => {
    const input = el(key === 'goal' ? 'textarea' : 'input');
    input.value = form[key];
    input.placeholder = placeholder;
    input.maxLength = max;
    input.oninput = () => (form[key] = input.value);
    return input;
  };
  const members = ['lead', 'advisor', ...Array(form.workers).fill('worker')].map((role, i) => ({
    role,
    name: i === 0 ? 'Lead' : i === 1 ? 'Reviewer' : 'Builder ' + (i - 1),
    harness: 'claude',
    where: 'mac',
  }));
  async function create() {
    if (!form.title.trim() || !form.goal.trim() || !project())
      return notice('Choose a project, name the room and write its goal.');
    const body = {
      title: form.title,
      goal: form.goal,
      style: form.style,
      projectId: form.project || project().id,
      members,
      rules: { maxWorkers: form.workers, newFeatures: 'ask' },
      push: false,
      requestId: crypto.randomUUID(),
    };
    const result = await post('rooms', body);
    d.rooms.unshift(result.room);
    form.goal = form.title = '';
    go('room', result.room.id);
  }
  return [
    header('rooms', 'Rooms'),
    shell(
      el('h1', '', 'New room'),
      field('title', 'Name your room', 100),
      field('goal', 'What should the team achieve?', 4000),
      row(
        icon('folder'),
        pick(
          'Project',
          d.projects.map((p) => [p.id, p.name]),
          form.project || project()?.id,
          (v) => (form.project = v),
        ),
        gap(),
        small('Look'),
        pick(
          'Look',
          ['Simple', 'Cool', 'Show off'].map((v) => [v, v]),
          form.style,
          (v) => (form.style = v),
        ),
      ),
      row(
        el('h2', '', 'Crew'),
        gap(),
        pick(
          'Workers',
          [
            ['1', '1 worker'],
            ['2', '2 workers'],
          ],
          String(form.workers),
          (v) => {
            form.workers = +v;
            render();
          },
        ),
      ),
      div(
        'card',
        members.map((m) => row(creature(m.harness), m.name, gap(), small(here('Claude Code · MacBook')))),
      ),
      row(small('Push is off. Review the changes before merging.'), gap(), button('Create room', create, 'pill')),
    ),
  ];
}
function roomView() {
  const r = room();
  if (!r || !d.cards) return shell('Loading room…');
  const ended = ['done', 'failed', 'finishing'].includes(r.state);
  const action = r.state === 'setup' ? 'start' : r.state === 'paused' ? 'resume' : 'pause';
  async function change(route, body) {
    await post('rooms/' + r.id + '/' + route, { ...body, requestId: crypto.randomUUID() });
    restart();
  }
  const pane = div(
    'panel board',
    row(
      el('h2', '', 'Board'),
      gap(),
      !ended &&
        tool('plus', 'Add a wish', () => {
          const words = prompt('What would you like?');
          if (words) return change('card', { add: { words } });
        }),
    ),
    div('stage',
      div('crewRow', r.members.filter(m => m.role !== 'owner').map(m => {
        const tile = button([creature(m.harness, stage.tint(m.harness)), m.name, status(m)],
          () => m.agentId ? go('chat', m.agentId) : modal(m.name, m.doing || m.job || m.role), 'crewTile');
        tile.dataset.person = m.id;
        tile.style.color = stage.tint(m.harness);
        if (d.said?.from === m.id && Date.now() < d.said.at + 6000)
          tile.append(div('said', d.said.text));
        return tile;
      })),
      div('lanes', Object.entries({ now: 'Now', check: 'Being checked', next: 'Next', done: 'Done', parked: 'Parked' })
        .map(([k, title]) => {
          const cards = d.cards.filter(c => c.column === k);
          if (k === 'parked' && !cards.length) return null;
          return div('lane ' + k, el('h3', '', title), cards.map(c => {
            const card = div('card', c.title, div('muted', c.proof || c.why),
              !ended && pick('Move wish', [...new Set([k, 'next', 'now', 'done', 'parked'])].map(v => [v, v]),
                k, v => change('card', { id: c.id, move: { column: v } })));
            card.dataset.wish = c.id;
            return card;
          }));
        })),
    ),
  );
  return [
    header(
      'rooms',
      [r.title, small('Round ' + r.round)],
      !ended && button(action[0].toUpperCase() + action.slice(1), () => change('control', { do: action })),
      !ended &&
        button('Finish', () => {
          if (confirm('Finish this room?')) return change('control', { do: 'done' });
        }),
      tool(
        'panel',
        'Board',
        () => {
          board = !board;
          render();
        },
        board,
      ),
    ),
    div(
      'split',
      board && pane,
      div(
        'column',
        div(
          'scroll conversation',
          div(
            'thread',
            (d.roomMessages || []).map((m) => {
              const from = r.members.find((x) => x.id === m.from);
              return m.from === 'owner'
                ? div('bubble', m.text)
                : m.from === 'system'
                  ? div('muted', m.text)
                  : div(
                      'speech',
                      row(creature(from?.harness), el('strong', '', from?.name || m.from), small(m.kind)),
                      markdown(m.text),
                    );
            }),
          ),
        ),
        !ended && composer(),
      ),
    ),
  ];
}
function files() {
  const p = d.projects.find((p) => p.id === id);
  const browse = (next) => {
    path = next;
    if (!demo) d.entries = null;
    render(true);
    restart();
  };
  async function open(f) {
    if (f.kind === 'folder') return browse(f.path);
    if (demo) return modal(f.name, el('pre', '', '# Fieldnotes\n\nRead your saved stories anywhere.'));
    const response = await fetch('/v1/file?' + new URLSearchParams({ project: id, path: f.path }));
    if (!response.ok) throw Error((await response.json()).error);
    const blob = await response.blob();
    if (blob.type.startsWith('text/')) return modal(f.name, el('pre', '', await blob.text()));
    const url = URL.createObjectURL(blob);
    const node = el(blob.type.startsWith('image/') ? 'img' : 'a');
    if (node.localName === 'a') {
      node.href = url;
      node.download = f.name;
      node.textContent = 'Save a copy';
    } else node.src = url;
    modal(f.name, node).addEventListener('close', () => URL.revokeObjectURL(url));
  }
  return shell(
    row(el('h1', '', 'All files'), small(p?.name), gap(), small('Read only')),
    path && button([icon('back'), path], () => browse(path.split('/').slice(0, -1).join('/'))),
    d.entries
      ? d.entries.map((f) =>
          button(
            [
              icon(f.kind === 'folder' ? 'folder' : 'activity'),
              f.name,
              gap(),
              small(f.changed ? 'Changed' : f.size ? bytes(f.size) : ''),
            ],
            () => open(f),
            'line',
          ),
        )
      : lost
        ? row(small('The files could not be read.'), button('Try again', () => restart(), 'on'))
        : small('Opening…'),
    d.entries && !d.entries.length ? small('This folder is empty.') : null,
    p && !path ? row(button('Clean up finished work', () => cleanUp(p), 'on'), small('Removes Crew’s own pushed worktrees. Your folders stay.')) : null,
    ...(p && !path && !demo ? accountFor(p.id) : []),
    ...(p && !path && !demo && alone ? [row(button('Open a terminal here', () => post('pc/terminal', { project: p.id }), 'on'))] : []),
    d.truncated && small('Showing the first 500 entries.'),
  );
}
/** Removes only Crew's own finished, pushed worktrees; says what stayed and why. */
async function cleanUp(p) {
  if (demo) return notice('Preview only. No changes were sent.');
  if (!confirm('Clean up finished work in ' + p.name + '?')) return;
  const result = await post('projects/cleanup', { id: p.id });
  const lines = result.machines.map((m) =>
    div(
      '',
      el('p', '', m.machine + ': ' + m.removed + (m.removed === 1 ? ' worktree removed' : ' worktrees removed') + (m.freed ? ', ' + bytes(m.freed) + ' freed' : '')),
      (m.kept || []).map((k) => small((k.branch ? k.branch + ': ' : '') + k.why)),
    ),
  );
  modal('Clean up', ...(lines.length ? lines : [small('Nothing to clean on a connected computer.')]));
}
const mem = (m) => (m?.memTotal ? (m.memUsed / m.memTotal) * 100 : null);
function limits(tools) {
  return div(
    'limits',
    tools?.map((t) =>
      div(
        'card',
        row(
          creature(t.tool || t.id),
          el('strong', '', t.name || t.label || t.id),
          gap(),
          small(t.signedIn == null ? '' : t.signedIn ? 'Signed in' : 'Signed out'),
        ),
        t.windows?.length
          ? t.windows.map((w) => {
              const mins = Math.max(0, Math.ceil((w.resetsAt - Date.now()) / 60000));
              const duration =
                mins > 1440
                  ? Math.ceil(mins / 1440) + ' days'
                  : mins > 60
                    ? Math.ceil(mins / 60) + ' hr'
                    : mins + ' min';
              return div(
                'limit',
                row(w.name, gap(), Math.round(w.used) + '%', small(w.resetsAt ? duration : '')),
                meter(w.used, w.used >= 80 ? 'warn' : ''),
              );
            })
          : small(t.why || 'Usage unknown'),
      ),
    ),
  );
}
function accounts() {
  return shell(
    row(el('h1', '', 'Accounts'), gap(), small('View only')),
    limits(d.accounts),
    d.accounts?.length === 0 && small('No Crew accounts.'),
    el('h2', '', 'AI limits'),
    limits(d.tools),
  );
}
function health() {
  const m = d.machines[which] || d.machines[0];
  if (!m) return shell(el('h1', '', 'Health'), small(here('Waiting for your Mac…')));
  const label = m.platform === 'windows' ? 'Windows PC' : 'Mac';
  const free = m.diskFree / 1e9;
  const heat = m.heat >= 85 || ['serious', 'critical'].includes(m.thermal);
  const top = [...(m.apps || [])].sort((a, b) => b.cpu - a.cpu)[0];
  const problem =
    m.cpu == null && m.heat == null && m.memTotal == null
      ? 'has no readings yet'
      : heat
        ? 'is hot'
        : m.cpu >= 90
          ? 'is busy'
          : mem(m) >= 90
            ? 'is low on memory'
            : free < 10
              ? 'is low on space'
              : 'is fine';
  function tile(name, value, unit, fn, warn, note) {
    const chart = el('canvas');
    chart.width = 190;
    chart.height = 92;
    const ctx = chart.getContext('2d');
    ctx.strokeStyle = warn ? '#e6b960' : '#ccc';
    ctx.lineWidth = 2;
    for (const x of historyByMachine.get(m.name) || []) {
      const v = fn(x);
      if (v != null) ctx.lineTo(190 - ((Date.now() - x.at) * 190) / 600000, 90 - v * 0.88);
    }
    ctx.stroke();
    if (fn && value != null) {
      ctx.beginPath();
      ctx.arc(185, Math.max(4, 90 - value * 0.88), 4, 0, 2 * Math.PI);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.fill();
    }
    return div(
      'card',
      small(name),
      row(
        div('number' + (warn ? ' warn' : ''), value == null ? '—' : value + unit),
        fn ? chart : meter(100 - (100 * free) / (m.diskTotal / 1e9), warn ? 'warn' : ''),
      ),
      small(note),
    );
  }
  async function close(a) {
    if (!confirm('Close ' + a.name + ' on ' + m.name + '? Save your work first.')) return;
    const body = { machine: m.name, id: a.id };
    const result = await post('health/close', body);
    if (result.closed === false && confirm('Force quit ' + a.name + '? Unsaved changes may be lost.'))
      await post('health/close', { ...body, force: true });
    restart();
  }
  const app = (a) =>
    row(
      a.name,
      a.agent && small('Agent'),
      gap(),
      a.mem ? small(bytes(a.mem)) : small(a.minutes + ' min'),
      button('Close', () => close(a), 'on'),
    );
  return shell(
    row(
      el('h1', '', 'Your ' + label + ' ' + problem),
      gap(),
      d.machines.map((x, i) =>
        button(
          x.platform === 'mac' ? here('MacBook') : x.name,
          () => {
            which = i;
            render();
          },
          m === x ? 'on' : '',
        ),
      ),
      d.machines.length === 1 &&
        button('Connect your Windows PC', () =>
          modal(
            'Connect your Windows PC',
            'Run Install Crew again and add the crew-machine:// line from your Mac.',
          ),
        ),
    ),
    div(
      'metrics',
      tile('Heat', m.heat == null ? null : Math.round(m.heat), '°', (x) => x.heat, heat, m.thermal),
      tile(
        'Processor',
        m.cpu == null ? null : Math.round(m.cpu),
        '%',
        (x) => x.cpu,
        m.cpu >= 90,
        top && top.name + ' uses most',
      ),
      tile(
        'Memory',
        mem(m) == null ? null : Math.round(mem(m)),
        '%',
        mem,
        mem(m) >= 90,
        m.memTotal ? bytes(m.memTotal) + ' total' : '',
      ),
      tile('Storage', Number.isFinite(free) ? +free.toFixed(1) : null, '', null, free < 10, 'GB free'),
    ),
    m.stuck?.length ? el('h2', '', 'Stuck programs') : null,
    m.stuck?.map(app),
    el('h2', '', 'Open apps'),
    div('apps', [...(m.apps || [])].sort((a, b) => b.mem - a.mem).map(app)),
    el('h2', '', 'AI limits'),
    button(limits(d.tools), () => go('accounts'), 'allLimits', 'Accounts and limits'),
  );
}
if (!demo) {
  // Edge may still report a hidden window during its first navigation.
  const initial = await fetch('/preferences');
  if (!initial.ok) throw Error('Could not load Crew preferences.');
  prefs = await initial.json();
  setAlone(prefs.alone);
  try {
    welcomeState = await get('welcome', { device: prefs.alone ? 'pc' : 'windows' });
    if (welcomeState?.name && !prefs.name) save({ name: welcomeState.name });
  } catch {}
  if (welcomeState?.status === 'welcome' || (prefs.alone && !prefs.welcomed && !welcomeState)) {
    page = 'welcome';
    hello.start({ replay: false });
  }
  for (const [k, text] of Object.entries(prefs.drafts || {})) drafts.set(k, { text: String(text), files: [] });
} else {
  prefs.effort = 'medium';
  prefs.model = 'opus';
  expanded.add('Fieldnotes');
  if (new URLSearchParams(location.search).has('welcome')) {
    page = 'welcome';
    hello.start({ replay: false });
  }
}
render();
loadUpdate();
restart();
