// A PC on its own: connect a phone, the Android app and GitHub, clean caches. (The terminal button sits with a project's files.)
import { el, div, small, row, gap, button, notice, modal, pick } from './ui.mjs';
import { fetched } from './fetched.mjs';

const size = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.ceil(n / 1e6) + ' MB');

export const AWAY_DISCLAIMER = 'Free for personal use. Tailscale is another company; it connects your own devices, it does not see your chats.';
export const AWAY_TITLE = 'Use it away from home';
export const AWAY_OFFER = 'Not at home? Set this up once, 2 minutes';
const TAILSCALE_DOWNLOAD = 'https://tailscale.com/download';
const APP_STORE_LINK = 'https://apps.apple.com/app/tailscale/id1470499037';
const PLAY_STORE_LINK = 'https://play.google.com/store/apps/details?id=com.tailscale.ipn';

const extLink = (label, href, cls = 'pill') => {
  if (!/^https:\/\//i.test(String(href || ''))) return null;
  const a = el('a', cls, label);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noreferrer';
  return a;
};

const awayOffered = () => {
  try {
    return globalThis.localStorage?.getItem('crew.awayOffered') === '1';
  } catch {
    return false;
  }
};
const markAwayOffered = () => {
  try {
    globalThis.localStorage?.setItem('crew.awayOffered', '1');
  } catch {}
};

function computerDetail(data) {
  switch (data.state) {
    case 'missing': return 'Not installed on this PC yet.';
    case 'signed_out': return 'Installed. Sign in to Tailscale on this PC.';
    case 'off': return 'Installed, but switched off. Open it and switch it on.';
    case 'starting': return 'Turning on now…';
    case 'on': return data.canLearn ? 'Installed, signed in, and on.' : 'Could not verify this PC’s address. Show a new code instead.';
    default: return 'Could not check Tailscale on this PC.';
  }
}

export function openAway({ get, post }) {
  const body = div('');
  const box = modal(AWAY_TITLE, body);
  let data, trouble = '', busy = false, timer;
  const load = async (silent = false) => {
    if (!silent) {
      busy = true;
      trouble = '';
      draw();
    }
    try {
      data = await get('away');
      trouble = '';
    } catch (e) {
      if (!silent) trouble = e.message || 'Could not check Tailscale.';
    }
    busy = false;
    if (box.open) draw();
  };
  const step = (num, done, title, detail, actions) =>
    div('card', row(el('strong', '', (done ? '✓ ' : num + '. ') + title)), el('p', done ? '' : 'muted', detail), row(...[actions].flat(Infinity).filter(Boolean)));
  const draw = () => {
    const computerDone = data?.state === 'on' && data?.canLearn;
    const phoneAction = data?.installed
      ? button('Open Tailscale', async () => {
          const r = await post('pc/away/open', {});
          if (r?.opened) notice('Opening Tailscale…');
          else notice('Open Tailscale from the Start menu or get it from tailscale.com/download.');
        }, 'pill')
      : extLink('Get Tailscale', data?.computerLink || TAILSCALE_DOWNLOAD, 'pill');
    const summary = data?.works ? 'Works away from home' : data?.message || 'Checking…';
    const items = [
      el('p', 'muted', 'At home Crew works on the same Wi-Fi without extra setup. Away from home your phone needs Tailscale.'),
      small(data?.disclaimer || AWAY_DISCLAIMER),
      trouble && el('p', 'warnText', trouble),
      data
        ? [
            step(1, computerDone, 'On this PC', computerDetail(data), phoneAction),
            step(2, !!data.works, 'On your phone', 'Sign in with the same account as on your computer', [
              extLink('App Store', data.phoneLinks?.ios || APP_STORE_LINK, 'on'),
              extLink('Play Store', data.phoneLinks?.android || PLAY_STORE_LINK, 'on'),
            ]),
            step(3, !!data.works, 'Check both sides', summary, [
              button(busy ? 'Checking…' : 'Check again', () => load(false), 'on'),
            ]),
            data.state === 'on' && !data.canLearn && el('p', 'warnText', 'Show a new pairing code above so your phone gets the right address.'),
          ]
        : !trouble && small('Checking Tailscale…'),
      small('A phone that is already paired learns the new address over the home connection with the same certificate — no need to scan again. If that is not possible, show the new code above.'),
      row(gap(), button('Done', () => box.close(), 'pill')),
    ];
    body.replaceChildren(...items.flat(Infinity).filter(Boolean));
  };
  const poll = () => {
    if (!box.open) return;
    timer = setTimeout(async () => {
      if (!box.open) return;
      if (!busy) await load(true);
      poll();
    }, 4000);
  };
  box.addEventListener('close', () => clearTimeout(timer));
  load(false).then(poll);
  return box;
}

export function away({ get, post, redraw }) {
  const page = fetched(() => get('away'), redraw);
  return () => [
    el('h4', '', AWAY_TITLE),
    ...page.view((data) => [
      el('p', data.works ? '' : 'muted', data.works ? '✓ Works away from home' : data.message || 'At home Crew works on the same Wi-Fi without it.'),
      row(button(data.works ? 'Open' : AWAY_TITLE, () => openAway({ get, post }), data.works ? 'on' : 'pill')),
    ]),
  ];
}

export function phone({ get, post, redraw }) {
  const net = fetched(() => get('pc/network'), redraw);
  const turn = async (on) => {
    await post('pc/network', { on });
    net.forget();
    notice(on ? 'Opening to your network…' : 'Closing…');
    // The server starts again: ask until it answers.
    const again = async (left) => {
      const now = await get('pc/network').catch(() => null);
      if (now && now.on === on) return net.set(now);
      if (left) setTimeout(() => again(left - 1), 1500);
    };
    setTimeout(() => again(20), 2000);
  };
  const square = (rows) => {
    const scale = 6,
      canvas = el('canvas', 'qr');
    canvas.width = canvas.height = (rows.length + 8) * scale;
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = '#000';
    rows.forEach((r, y) => [...r].forEach((v, x) => v === '1' && g.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale)));
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Pairing code for your phone');
    return canvas;
  };
  return () => [
    el('h4', '', 'Connect a phone'),
    ...net.view((data) =>
      !data.on
        ? [
            el('p', 'muted', 'Only this PC can reach Crew. To use it from your phone, let devices on the same Wi-Fi reach it. They still need the code. Windows may ask about its firewall: that is your choice.'),
            button('Connect a phone', () => turn(true), 'pill'),
          ]
        : [
            el('p', '', 'Crew can be reached from your network. Scan this with Crew on the iPhone or Android phone; the watch follows the iPhone.'),
            data.squares ? square(data.squares) : el('p', 'warnText', data.problem),
            el('p', 'warnText', 'The code is a password. Do not share a picture of it.'),
            !awayOffered() && button(AWAY_OFFER, () => (markAwayOffered(), openAway({ get, post })), 'on'),
            button('Close it again', () => turn(false), 'on'),
          ],
    ),
  ];
}

export function cleaning({ get, post, redraw }) {
  const page = fetched(() => get('pc/clean'), redraw);
  const chosen = new Set();
  return () => [
    el('h4', '', 'Free space'),
    ...page.view((data) => {
      const items = data.items.filter((i) => i.bytes > 0);
      if (!items.length) return small('Nothing to clean in the folders Crew knows.');
      return [
        ...items.map((i) => {
          const box = el('input');
          box.type = 'checkbox';
          box.checked = chosen.has(i.id);
          box.onchange = () => (box.checked ? chosen.add(i.id) : chosen.delete(i.id));
          return el('label', 'row', box, el('span', 'clip', i.name), gap(), small(size(i.bytes)));
        }),
        row(
          gap(),
          button('Clean the chosen', async () => {
            const ids = items.map((i) => i.id).filter((id) => chosen.has(id));
            if (!ids.length) return notice('Choose what to clean first.');
            if (!confirm('Delete the chosen caches? They are downloaded again when needed.')) return;
            const result = await post('pc/clean', { ids, confirm: true });
            chosen.clear();
            notice(size(result.freed) + ' freed.');
            page.again();
          }, 'on'),
        ),
      ];
    }),
  ];
}

/** The one place a push comes from: what goes where, then the button. `target`: {project} or {android: true}. */
export function sharing({ post }, target) {
  const body = div('');
  const box = modal('Share to my GitHub', body);
  const name = el('input', 'search');
  name.maxLength = 100;
  name.setAttribute('aria-label', 'Repository name');
  let look, done, apk, folder, trouble, working, timer;
  const ask = (what, more) => post('share', { do: what, ...target, ...more });
  const run = async (action) => {
    working = true;
    trouble = '';
    draw();
    try {
      await action();
    } catch (e) {
      trouble = e.message;
    }
    working = false;
    draw();
  };
  const load = () => run(async () => {
    look = await ask('look');
    name.value = look.name;
  });
  // The app is built on GitHub: look until it has an answer or the window closes.
  const watch = async () => {
    const next = await ask('apk').catch(() => null);
    if (!box.open) return;
    if (next) apk = next;
    draw();
    if (apk?.state !== 'green' && apk?.state !== 'failed') timer = setTimeout(watch, 15000);
  };
  const share = () => run(async () => {
    done = await ask('share', { name: name.value });
    if (target.android) watch();
  });
  const build = () =>
    apk?.state === 'green'
      ? [
          button(working ? 'Downloading…' : 'Download the app', () => !working && run(async () => (folder = (await ask('download')).folder)), 'pill'),
          folder && el('p', '', 'Saved on this PC in ' + folder),
        ]
      : apk?.state === 'building'
        ? small('GitHub is building the app…')
        : apk?.state === 'failed'
          ? el('p', 'warnText', 'The app build failed on GitHub. Ask the chat to fix it.')
          : small('No app build yet.');
  const facts = () => {
    const push = button(working ? 'Sharing…' : 'Share', share, 'pill');
    push.disabled = working || !name.value;
    name.oninput = () => (push.disabled = working || !name.value);
    return [
      row('Account', gap(), small(look.account)),
      look.exists ? row('Repository', gap(), small(look.name)) : row('Repository', gap(), name),
      row('Who sees it', gap(), small('Private')),
      el('p', '', look.files + (look.files === 1 ? ' file' : ' files') + ' from ' + look.branch + '.'),
      look.uncommitted > 0 && el('p', 'warnText', look.uncommitted + ' not committed yet, so not included.'),
      // After a refusal the facts are read again, so the next push is a fresh click on what is true now.
      row(gap(), button('Cancel', () => box.close(), 'on'), trouble ? button('Try again', load, 'pill') : push),
    ];
  };
  const draw = () => {
    let shown;
    if (done) {
      const link = el('a', 'clip', done.url);
      link.href = done.url;
      link.target = '_blank';
      link.rel = 'noreferrer';
      shown = [el('p', '', 'Shared'), link, target.android && build(), row(gap(), button('Close', () => box.close(), 'on'))];
    } else if (look) shown = facts();
    else if (working) shown = [small('Looking…')];
    else shown = [row(gap(), button('Cancel', () => box.close(), 'on'), button('Try again', load, 'pill'))];
    body.replaceChildren(...[trouble && el('p', 'warnText', trouble), shown].flat(Infinity).filter(Boolean));
  };
  box.addEventListener('close', () => clearTimeout(timer));
  load();
  return box;
}

/** Which tool and model builds the Android app, then Start. */
async function makeAndroid({ get, post }, where, made) {
  const body = div('', small('Looking for your tools…'));
  const box = modal('Make the Android app', body);
  let tools = [], trouble = '', working = false, harness, model, effort;
  const draw = () => {
    const h = tools.find((x) => x.id === harness);
    const m = h?.models.find((x) => x.id === model) || h?.models[0];
    const start = button(working ? 'Starting…' : trouble ? 'Try again' : 'Start', async () => {
      if (working) return;
      if (!tools.length) return load();
      working = true;
      trouble = '';
      draw();
      try {
        made(await post('android', { do: 'start', harness, model: m?.id, effort: m?.efforts?.includes(effort) ? effort : m?.effort }));
        box.close();
      } catch (e) {
        trouble = e.message;
        working = false;
        draw();
      }
    }, 'pill');
    start.disabled = working;
    body.replaceChildren(...[
      el('p', 'muted', 'Which agent and model builds it:'),
      h && row(
        pick('Tool', tools.map((x) => [x.id, x.name]), harness, (v) => ((harness = v), (model = effort = undefined), draw())),
        m && pick('Model', h.models.map((x) => [x.id, x.name]), m.id, (v) => ((model = v), (effort = undefined), draw())),
        m?.efforts?.length && pick('Effort', m.efforts.map((v) => [v, v]), effort || m.effort, (v) => (effort = v)),
      ),
      el('p', '', 'A new folder, ' + where + ' (another name if that one is taken).'),
      el('p', 'muted', 'It copies the kit there and starts one chat that builds the app.'),
      trouble && el('p', 'warnText', trouble),
      row(gap(), button('Cancel', () => box.close(), 'on'), start),
    ].filter(Boolean));
  };
  async function load() {
    trouble = '';
    try {
      tools = (await get('harnesses', { place: 'mac' })).harnesses.filter((h) => h.ready && h.id !== 'api');
      harness = tools[0]?.id;
      if (!tools.length) trouble = 'Install and sign in to Claude or Codex first: Tools and sign-in, bottom left.';
    } catch (e) {
      trouble = e.message;
    }
    draw();
  }
  await load();
}

/** Public contribution: look shows plain words and runs secret/privacy checks, then forks and opens a PR. */
export function sendingCrew({ post }, target) {
  const body = div('');
  const box = modal('Send it to Crew', body);
  const name = el('input', 'search');
  name.maxLength = 50;
  name.setAttribute('aria-label', 'Branch name');
  const title = el('input', 'search');
  title.maxLength = 120;
  title.setAttribute('aria-label', 'Pull request title');
  const note = el('textarea', 'search');
  note.rows = 5;
  note.maxLength = 8000;
  note.setAttribute('aria-label', 'Pull request note');
  let look, done, trouble, working;
  const ask = (what, more) => post('share', { do: what, ...target, ...more });
  const run = async (action) => {
    working = true;
    trouble = '';
    draw();
    try {
      await action();
    } catch (e) {
      trouble = e.message;
    }
    working = false;
    draw();
  };
  const load = () => run(async () => {
    look = await ask('sendLook', name.value ? { name: name.value } : undefined);
    name.value = look.name;
    title.value = look.title;
    note.value = look.note;
  });
  const send = () => run(async () => {
    done = await ask('send', { name: name.value, title: title.value, note: note.value });
  });
  const draw = () => {
    let shown;
    if (done) {
      const link = /^https:\/\//i.test(done.url) ? Object.assign(el('a', 'clip', done.url), { href: done.url, target: '_blank', rel: 'noreferrer' }) : el('p', 'clip', done.url);
      shown = [el('p', '', 'Sent'), link, small('Branch ' + done.branch + ' on ' + done.fork), row(gap(), button('Close', () => box.close(), 'on'))];
    } else if (look) {
      const go = button(working ? 'Sending…' : 'Send it to Crew', send, 'pill');
      const sync = () => (go.disabled = working || !name.value.trim() || !title.value.trim());
      sync();
      name.oninput = sync;
      title.oninput = sync;
      shown = [
        el('p', '', look.plain),
        row('GitHub account', gap(), small(look.account)),
        row('Who sees it', gap(), small('Public — everybody can see it')),
        row(look.kind + '/', name),
        row('Title', title),
        small('Note (what changed, which phone or computer, what does not work yet):'),
        note,
        look.uncommitted > 0 && el('p', 'warnText', look.uncommitted + ' not committed yet, so not included.'),
        row(gap(), button('Cancel', () => box.close(), 'on'), go),
      ];
    } else if (working) shown = [small('Looking…')];
    else shown = [row(gap(), button('Cancel', () => box.close(), 'on'), button('Try again', load, 'pill'))];
    body.replaceChildren(...[trouble && el('p', 'warnText', trouble), shown].flat(Infinity).filter(Boolean));
  };
  load();
  return box;
}

/** Owner-only read-only list of open pull requests on GitHub. Never merges or runs code. */
export function fromOthers({ post, redraw }) {
  const page = fetched(() => post('share', { do: 'fromOthers' }), redraw);
  return () => [
    el('p', 'muted', 'Open pull requests on GitHub (read only). Crew never merges or runs code from a pull request.'),
    ...page.view((data) => {
      if (!data.owner) return [el('p', 'muted', data.message || 'Sign in with the repository owner’s GitHub account to see open pull requests.')];
      if (!data.pulls?.length) return [small('No open pull requests right now.')];
      return [
        ...data.pulls.map((pr) => {
          const open = /^https:\/\/github\.com\//.test(pr.url)
            ? Object.assign(el('a', 'pill', 'Look at it'), { href: pr.url, target: '_blank', rel: 'noreferrer' })
            : null;
          const files = pr.fileCount + (pr.fileCount === 1 ? ' file' : ' files') + (pr.files?.length ? ': ' + pr.files.slice(0, 5).join(', ') : '');
          return div('card', row(el('strong', '', '#' + pr.number + ' ' + pr.title), gap(), small(pr.author)), small(files), open && row(gap(), open));
        }),
        row(gap(), button('Refresh', () => page.again(), 'on')),
      ];
    }),
  ];
}

/** Settings, Devices, for a PC on its own: the Android app, and each project to GitHub. */
export function clicks({ get, post, redraw, visible, projects, open }) {
  const status = fetched(() => get('android'), redraw);
  let timer;
  const card = (s) => {
    // Looked at again while this page is on screen.
    timer ??= setTimeout(() => {
      timer = undefined;
      if (visible()) status.again();
    }, 5000);
    if (s.state === 'none' || s.started === false)
      return [
        el('p', 'muted', 'An agent builds the same app for Android, in a folder of its own.'),
        button('Make the Android app', () => makeAndroid({ get, post }, s.where || 'crew-android', status.set), 'pill'),
      ];
    const done = s.state === 'done';
    const bar = el('progress');
    bar.max = s.of || 1;
    if (done || s.of) bar.value = done ? bar.max : s.step;
    return [
      row(done ? 'Done' : s.of ? 'Step ' + Math.min(s.step + 1, s.of) + ' of ' + s.of : 'Building…', gap(), small(s.name || '')),
      bar,
      row(
        s.agent && button('Open the chat', () => open(s.agent), 'on'),
        done && button('Share to my GitHub', () => sharing({ post }, { android: true }), 'on'),
        done && button('Send it to Crew', () => sendingCrew({ post }, { android: true }), 'on'),
      ),
    ];
  };
  return () => [
    el('h4', '', 'Android phone?'),
    ...status.view(card),
    projects().length ? el('h4', '', 'Share or send') : null,
    ...projects().map((p) =>
      row(
        el('span', 'clip', p.name),
        gap(),
        button('Share to my GitHub', () => sharing({ post }, { project: p.id }), 'on'),
        button('Send it to Crew', () => sendingCrew({ post }, { project: p.id }), 'on'),
      ),
    ),
  ];
}
