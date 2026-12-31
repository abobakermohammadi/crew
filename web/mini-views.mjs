// All views for the Crew Telegram Mini App, matching iPhone Clean look and words (android-kit/SPEC.md).
import { accountsInOrder, windowLine } from './mini-usage.mjs';
import { el, div, row, gap, creature } from './ui.mjs';
import { markdown } from './markdown.mjs';
import { answersOf, mayAllow, planTitle } from './asks.mjs';
import { MARKS, markKey, status as pluginStatus, sorted as sortPlugins } from './plugins.mjs';
import { tint } from './stage.mjs';
import { canUseVoice } from './mini-api.mjs';
import { topicPreviewCard } from './welcome.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs = {}, ...kids) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  for (const k of kids) if (k) n.append(k);
  return n;
}

const ICONS = {
  plus: 'M12 5v14M5 12h14',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2',
  back: 'M15 5l-7 7 7 7',
  home: 'M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  send: 'M12 19V5M6 11l6-6 6 6',
  stop: 'M7 7h10v10H7z',
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 1 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v4',
  clip: 'M21 11.5l-9.2 9.2a5.5 5.5 0 0 1-7.8-7.8l9.2-9.2a3.5 3.5 0 0 1 5 5l-9.2 9.2a1.5 1.5 0 0 1-2.1-2.1l8.5-8.5',
  shield: 'M12 2l8 4v7q0 4-8 9-8-5-8-9V6z',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 1 1 0 12h-2',
  close: 'M6 6l12 12M18 6L6 18',
};

export function miniIcon(name) {
  return svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svgEl('path', { d: ICONS[name] || ICONS.plus }));
}

export function alfredFace(large = false) {
  return div(large ? 'mini-face lg' : 'mini-face', div('mini-face-eye left'), div('mini-face-eye right'));
}

function btn(cls, label, onClick, aria = '') {
  const b = el('button', cls, label);
  b.type = 'button';
  if (aria) {
    b.title = aria;
    b.setAttribute('aria-label', aria);
  }
  b.onclick = onClick;
  return b;
}

function topBar({ title, left, right, sticky = false } = {}) {
  return div(
    sticky ? 'mini-top sticky' : 'mini-top',
    left || null,
    el('h1', 'mini-title mini-grow mini-clip', title || ''),
    right || null,
  );
}

function greeting() {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return 'Morning, bro.';
  if (h >= 12 && h < 18) return 'Afternoon, bro.';
  return 'Evening, bro.';
}

function toolColor(kind = '') {
  const k = String(kind).toLowerCase();
  if (k.includes('claude')) return '#D97757';
  if (k.includes('anti') || k.includes('google') || k.includes('gemini')) return '#5B9BF0';
  return '#F2F0EB';
}

function toolClass(kind = '') {
  const k = String(kind).toLowerCase();
  if (k.includes('claude')) return 'claude';
  if (k.includes('anti') || k.includes('google') || k.includes('gemini')) return 'google';
  return '';
}

function formatBytes(n) {
  if (n == null || !Number.isFinite(n)) return '';
  return n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`;
}

function toolVerb(name = '') {
  const n = String(name).toLowerCase();
  if (n === 'read') return 'Read a file';
  if (n === 'edit' || n === 'write' || n === 'update') return 'Changed a file';
  if (n === 'bash' || n === 'shell') return 'Ran a command';
  return '1 step';
}

function parseUserMessage(text = '') {
  const marker = '\n\nAttached files (open them):';
  const idx = text.indexOf(marker);
  if (idx < 0) return { body: text, fileCount: 0 };
  const body = text.slice(0, idx).trim();
  const rest = text.slice(idx + marker.length).trim();
  const files = rest ? rest.split(/\n+/).filter(Boolean).length : 1;
  return { body, fileCount: files };
}

/** Shared loading / error / empty state box required on every page. */
export function pageStateView({ loading, error, onRetry, emptyText }) {
  if (loading) {
    return div('mini-state-box', el('span', 'mini-small', 'Asking your computer…'));
  }
  if (error) {
    return div(
      'mini-state-box',
      el('div', 'mini-error-text', error),
      btn('mini-pill primary', 'Try again', () => onRetry?.()),
    );
  }
  if (emptyText) {
    return div('mini-state-box', el('span', 'mini-small', emptyText));
  }
  return null;
}

/** SVG tick dial matching Dial.swift: 60 ticks, lit fraction, ExtraLight count or "All quiet". */
export function dialRing({ fraction = 0, big, sub, quiet = false, small = false, ticks = 60 }) {
  const size = small ? 184 : 290;
  const cx = size / 2;
  const cy = size / 2;
  const outer = small ? 84 : 134;
  const innerBase = small ? 72 : 118;
  const lit = Math.round(Math.min(1, Math.max(0, fraction)) * ticks);
  const svg = svgEl('svg', { class: 'mini-dial-svg', viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true' });

  for (let i = 0; i < ticks; i++) {
    const angle = ((i / ticks) * 2 * Math.PI) - Math.PI / 2;
    const gapIdx = lit - 1 - i;
    const grow = lit > 0 && gapIdx >= 0 && gapIdx < 4 ? 1 - gapIdx * 0.25 : 0;
    const inner = innerBase - grow * (small ? 5 : 9);
    const x1 = cx + Math.cos(angle) * inner;
    const y1 = cy + Math.sin(angle) * inner;
    const x2 = cx + Math.cos(angle) * outer;
    const y2 = cy + Math.sin(angle) * outer;
    svg.append(
      svgEl('line', {
        x1: x1.toFixed(2),
        y1: y1.toFixed(2),
        x2: x2.toFixed(2),
        y2: y2.toFixed(2),
        stroke: i < lit ? '#F2F0EB' : 'rgba(242,240,235,0.24)',
        'stroke-width': i < lit ? (small ? '2.2' : '2.8') : (small ? '1.6' : '2'),
        'stroke-linecap': 'round',
      }),
    );
  }

  return div(
    small ? 'mini-dial-wrap mini-dial-sm' : 'mini-dial-wrap',
    svg,
    div(
      'mini-dial-center',
      el('div', quiet ? 'mini-dial-quiet' : 'mini-dial-num', String(big)),
      sub ? el('div', 'mini-dial-sub', sub) : null,
    ),
  );
}

/** Pairing screen shown while the relay lock waits for owner confirmation on the computer. */
export function pairingView({ code = '', state = 'connecting', error = '', onRetry } = {}) {
  const spaced = /^\d{6}$/.test(code) ? `${code.slice(0, 3)} ${code.slice(3)}` : '';
  return div(
    'mini-state-box',
    alfredFace(false),
    el('h2', 'mini-headline', state === 'waiting' ? 'Confirm this phone' : state === 'revoked' ? 'Phone disconnected' : 'Connecting to your computer'),
    state === 'waiting' && spaced ? div('mini-card', el('div', 'mini-dial-num', spaced)) : null,
    state === 'waiting'
      ? el('p', 'mini-small', 'Check these 6 digits match Crew on your computer (Settings > Telegram), then press Yes there.')
      : error
        ? el('div', 'mini-error-text', error)
        : el('span', 'mini-small', 'Locking the connection between your phone and your computer…'),
    el('p', 'mini-small', 'The app inside Telegram is locked between your phone and your computer. Your computer has to be on.'),
    (error || state === 'revoked' || state === 'denied' || state === 'offline')
      ? btn('mini-pill primary', 'Try again', () => onRetry?.())
      : null,
  );
}

/** Shared Safety-checked Request / Question card (never allows truncated, bidi, risky, or unscrolled text, or while offline). */
export function requestCard(a, { app, onSheet = false, onOpenChat }) {
  const rs = app.reqState(a.id);
  const questions = a.questions || [];
  const detailText = String(a.detail || '');
  const safe = !a.risky && mayAllow(a);
  const needsScroll = !questions.length && detailText.length > 0 && (detailText.length > 260 || detailText.split('\n').length > 6);
  const seenAll = !needsScroll || rs.seenAll;
  const offline = Boolean(app.offline);

  const pre = detailText
    ? el('pre', onSheet ? 'mini-req-detail' : 'mini-req-detail dark', detailText)
    : null;
  if (pre && needsScroll) {
    pre.addEventListener('scroll', () => {
      if (pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 4 && !rs.seenAll) {
        rs.seenAll = true;
        app.render();
      }
    });
  }

  const questionNodes = questions.map((q, qi) => {
    const picks = rs.picks[qi] || [];
    const ownActive = rs.own[qi] != null;
    const opts = (q.options || []).map((o) => {
      const active = picks.includes(o.label);
      const b = btn(
        active ? 'mini-opt on' : 'mini-opt',
        div(
          'mini-grow',
          el('div', '', o.label),
          o.description ? el('div', 'mini-small', o.description) : null,
        ),
        () => {
          app.haptic('select');
          if (q.multiSelect) {
            rs.picks[qi] = active ? picks.filter((x) => x !== o.label) : [...picks, o.label];
          } else {
            rs.picks[qi] = [o.label];
            delete rs.own[qi];
          }
          app.render();
        },
      );
      b.setAttribute('aria-pressed', String(active));
      return b;
    });
    const ownBtn = btn(
      ownActive ? 'mini-opt on' : 'mini-opt',
      el('span', '', 'Something else…'),
      () => {
        if (ownActive) delete rs.own[qi];
        else {
          rs.own[qi] = '';
          if (!q.multiSelect) rs.picks[qi] = [];
        }
        app.render();
      },
    );
    let ownField = null;
    if (ownActive) {
      ownField = el('textarea', 'mini-field');
      ownField.rows = 2;
      ownField.placeholder = 'Your own words';
      ownField.value = rs.own[qi] || '';
      ownField.oninput = () => (rs.own[qi] = ownField.value);
    }
    return div('mini-stack', el('h3', 'mini-headline', q.question), ...opts, ownBtn, ownField);
  });

  const sendAllow = async () => {
    if (offline) return app.toast('Offline — cannot allow until your computer answers.');
    if (questions.length) {
      const answers = answersOf(questions, rs.picks, rs.own);
      if (!answers) return app.toast('Choose an answer first.');
      app.haptic('success');
      await app.answerRequest(a, 'allow', answers);
      return;
    }
    if (!safe) return app.toast('Answer this one on your computer.');
    if (needsScroll && !rs.seenAll) return app.toast('Scroll to the end of the request first.');
    app.haptic('success');
    await app.answerRequest(a, 'allow', {});
  };

  const allowBtn = questions.length
    ? btn('mini-pill primary', 'Send answer', sendAllow)
    : safe
      ? btn('mini-pill primary', a.plan ? 'Build it' : 'Allow', sendAllow)
      : null;
  if (allowBtn && (offline || rs.answered || (!questions.length && needsScroll && !seenAll))) {
    allowBtn.disabled = true;
  }

  const eyebrow = [a.kind || 'Claude', a.project, a.agentTitle && a.agentTitle !== a.title ? a.agentTitle : '']
    .filter(Boolean)
    .join(', ');
  return div(
    onSheet ? 'mini-sheet-card' : 'mini-card',
    row(
      el('span', 'mini-small mini-grow mini-clip', eyebrow),
      onOpenChat && a.agentId ? btn('mini-pill ghost', 'Open', () => onOpenChat(a.agentId)) : null,
    ),
    !questions.length ? el('h3', 'mini-headline', a.plan ? planTitle(detailText) : a.title || 'Let Claude run this command?') : null,
    a.note ? el('span', 'mini-small', a.note) : null,
    pre,
    !questions.length && !safe
      ? el('div', 'mini-error-text', a.risky ? 'Allow this on your computer.' : 'Answer this one on your computer.')
      : null,
    !questions.length && safe && needsScroll && !seenAll
      ? el('span', 'mini-small', 'Scroll to the end to turn on Allow.')
      : null,
    ...questionNodes,
    div(
      'mini-row-wrap',
      btn('mini-pill ghost', 'Not now', () => {
        app.haptic('light');
        rs.hidden = true;
        app.render();
      }),
      gap(),
      btn('mini-pill', a.plan ? 'Change it' : 'Decline', () => {
        app.haptic('warning');
        app.answerRequest(a, 'deny', {});
      }),
      allowBtn,
    ),
  );
}

/** 1. Home with dial + cream sheet */
export function homeView(app) {
  const ps = app.pageState('state');
  const data = app.data.state;
  const header = topBar({
    title: greeting(),
    right: div(
      'mini-row',
      btn('mini-round', miniIcon('gear'), () => app.go('settings'), 'Settings'),
      btn('mini-round', miniIcon('plus'), () => app.go('new'), 'New chat'),
    ),
  });

  if (!data) {
    return div('mini-scroll', header, pageStateView({ loading: ps.loading, error: ps.error, onRetry: () => app.loadState() }));
  }

  const leads = (data.agents || []).filter((a) => a.id !== 'chief' && !a.parentId && !a.archived);
  const running = leads.filter((a) => a.state === 'working');
  const share = leads.length ? running.length / leads.length : 0;
  const visibleReqs = (data.approvals || []).filter((a) => !app.reqState(a.id).hidden);
  const firstReq = visibleReqs[0];
  const rooms = app.data.rooms || [];

  const sheet = div(
    'mini-sheet',
    firstReq ? requestCard(firstReq, { app, onSheet: true, onOpenChat: (aid) => app.go('chat', { id: aid }) }) : null,
    visibleReqs.length > 1
      ? btn('mini-pill', `${visibleReqs.length} requests waiting ›`, () => app.go('requests'))
      : null,
    btn(
      'mini-sheet-head',
      [el('span', '', 'Working now'), el('span', 'mini-chev', '›')],
      () => app.go('chats'),
    ),
    running.length
      ? running.map((a) =>
          btn(
            'mini-sheet-row',
            [
              creature(a.kind || 'claude', toolColor(a.kind)),
              div(
                'mini-grow',
                el('div', 'mini-clip', a.title || 'Chat'),
                el('div', 'mini-small mini-clip', [a.project, a.doing || 'Working'].filter(Boolean).join(', ')),
              ),
              el('span', 'mini-small', '›'),
            ],
            () => app.go('chat', { id: a.id }),
          ),
        )
      : el('div', 'mini-small mini-pad', 'Nobody is running. A new chat wakes them.'),
    div('mini-sheet-divider'),
    btn(
      'mini-sheet-head',
      [el('span', '', rooms.length ? `Rooms (${rooms.length})` : 'Rooms'), el('span', 'mini-chev', '›')],
      () => app.go('rooms'),
    ),
    rooms[0]
      ? btn(
          'mini-sheet-row',
          [
            div('mini-dot claude'),
            div(
              'mini-grow',
              el('div', 'mini-clip', rooms[0].title),
              el('div', 'mini-small mini-clip', `${rooms[0].project || 'Room'} · Round ${rooms[0].round || 1}`),
            ),
            el('span', 'mini-small', '›'),
          ],
          () => app.go('room', { id: rooms[0].id }),
        )
      : el('div', 'mini-small', 'No rooms yet.'),
  );

  const w = app.data.welcome;
  const quietTour = w?.status === 'existing'
    ? div(
        'mini-quiet-tour',
        el('span', 'mini-small mini-grow', w.quietLine || "I'm Alfred — I look after your crew. Say /tour anytime."),
        btn('mini-pill', 'Show me around', () => app.openWelcome({ replay: true })),
        btn('mini-pill ghost', 'Dismiss', () => app.dismissWelcome()),
      )
    : null;

  return div(
    'mini-scroll',
    header,
    quietTour,
    dialRing({
      fraction: share,
      big: running.length ? running.length : 'All quiet',
      sub: running.length ? 'working for you' : `${leads.length} chats resting`,
      quiet: !running.length,
    }),
    sheet,
  );
}

/** 2. All chats */
export function chatsView(app) {
  const ps = app.pageState('state');
  const data = app.data.state;
  const header = topBar({
    title: 'All chats',
    sticky: true,
    left: btn('mini-round', miniIcon('back'), () => app.back(), 'Back'),
    right: btn('mini-round', miniIcon('plus'), () => app.go('new'), 'New chat'),
  });
  if (!data) {
    return div('mini-scroll no-tabs', header, pageStateView({ loading: ps.loading, error: ps.error, onRetry: () => app.loadState() }));
  }
  const all = (data.agents || []).filter((a) => a.id !== 'chief' && !a.archived);
  const leads = all.filter((a) => !a.parentId);
  const helpersOf = (pid) => all.filter((a) => a.parentId === pid);
  const workingCount = leads.filter((a) => a.state === 'working').length;

  const groups = [
    ['Needs you', leads.filter((a) => a.state === 'waiting' || a.state === 'failed')],
    ['Working', leads.filter((a) => a.state === 'working')],
    ['Done', leads.filter((a) => a.state === 'done')],
    ['Quiet', leads.filter((a) => !['waiting', 'failed', 'working', 'done'].includes(a.state))],
  ];

  return div(
    'mini-scroll no-tabs',
    header,
    div(
      'mini-pad mini-stack',
      row(el('span', 'mini-dial-quiet', String(workingCount)), el('span', 'mini-small', 'working on it')),
      !leads.length
        ? pageStateView({ emptyText: 'No chats yet.' })
        : groups
            .filter(([, list]) => list.length > 0)
            .map(([label, list]) =>
              div(
                'mini-stack',
                div('mini-section-head', el('span', '', label), el('span', '', String(list.length))),
                ...list.flatMap((a) => [
                  btn(
                    'mini-list-row',
                    [
                      a.state === 'failed' ? div('mini-dot red') : creature(a.kind || 'claude', toolColor(a.kind)),
                      div(
                        'mini-grow',
                        el('div', 'mini-clip', a.title || 'Chat'),
                        el('div', 'mini-small mini-clip', [a.project, a.doing || a.state].filter(Boolean).join(', ')),
                      ),
                      el('span', 'mini-small', '›'),
                    ],
                    () => app.go('chat', { id: a.id }),
                  ),
                  ...helpersOf(a.id).map((h) =>
                    btn(
                      'mini-list-row indent',
                      [
                        creature(h.kind || 'codex', toolColor(h.kind)),
                        div(
                          'mini-grow',
                          el('div', 'mini-small mini-clip', h.title || 'Helper'),
                          el('div', 'mini-small mini-clip', h.doing || h.state),
                        ),
                      ],
                      () => app.go('chat', { id: h.id }),
                    ),
                  ),
                ]),
              ),
            ),
    ),
  );
}

/** 3. Requests & questions page */
export function requestsView(app) {
  const ps = app.pageState('state');
  const data = app.data.state;
  const header = topBar({
    title: 'Requests',
    sticky: true,
    left: btn('mini-round', miniIcon('back'), () => app.back(), 'Back'),
  });
  if (!data) {
    return div('mini-scroll no-tabs', header, pageStateView({ loading: ps.loading, error: ps.error, onRetry: () => app.loadState() }));
  }
  const list = (data.approvals || []).filter((a) => !app.reqState(a.id).hidden);
  return div(
    'mini-scroll no-tabs',
    header,
    div(
      'mini-pad mini-stack',
      list.length
        ? list.map((a) => requestCard(a, { app, onOpenChat: (aid) => app.go('chat', { id: aid }) }))
        : pageStateView({ emptyText: 'Nothing needs your yes right now.' }),
    ),
  );
}

/** 4. Chat reading + composer + queue + stop + undo + attachments + voice + model sheet */
export function chatView(app, agentId, { isAlfred = false } = {}) {
  const agent = isAlfred
    ? (app.data.state?.agents || []).find((a) => a.id === 'chief') || { id: 'chief', title: 'Alfred', kind: 'claude', canSend: true, modelName: 'Opus, high' }
    : (app.data.state?.agents || []).find((a) => a.id === agentId);
  const ps = app.pageState(isAlfred ? 'chief' : `chat:${agentId}`);
  const msgs = isAlfred ? app.data.chief : app.data.chats[agentId];
  const draft = app.draftOf(agentId);
  const voiceOk = canUseVoice();

  const header = topBar({
    title: isAlfred ? 'Alfred' : agent?.title || 'Chat',
    sticky: true,
    left: isAlfred ? alfredFace(false) : btn('mini-round', miniIcon('back'), () => app.back(), 'Back'),
    right: isAlfred
      ? btn('mini-pill ghost', 'Memory', () => app.openMemorySheet())
      : btn('mini-round', miniIcon('undo'), () => app.openUndoSheet(agentId), 'Undo'),
  });

  if (!msgs) {
    return div(
      'mini-chat-shell',
      header,
      pageStateView({
        loading: ps.loading,
        error: ps.error,
        onRetry: () => (isAlfred ? app.loadChief() : app.loadChat(agentId)),
      }) || div('mini-state-box', el('span', 'mini-small', 'Fetching the chat…')),
    );
  }

  const listNode = div('mini-chat-scroll');
  if (!msgs.length) {
    listNode.append(el('span', 'mini-small', isAlfred ? 'Ask Alfred anything about your projects.' : 'Nothing here yet. Say what to do.'));
  }
  msgs.forEach((m, idx) => {
    if (m.role === 'you') {
      const parsed = parseUserMessage(m.text || '');
      const bubble = div(
        m.pending ? 'mini-turn-you pending' : 'mini-turn-you',
        parsed.body ? el('div', '', parsed.body) : null,
        parsed.fileCount
          ? el('div', 'mini-small', `${parsed.fileCount} ${parsed.fileCount === 1 ? 'file' : 'files'}`)
          : null,
        m.pending ? el('div', 'mini-small', 'Sending…') : null,
      );
      bubble.onclick = () => app.openMessageActions(agentId, m, idx);
      listNode.append(bubble);
    } else if (m.role === 'tool' && m.card === 'met') {
      listNode.append(div('mini-met mini-small', m.text));
    } else if (m.role === 'tool') {
      const open = app.expandedTools.has(`${agentId}:${idx}`);
      const toolRow = btn(
        'mini-tool-btn',
        [
          el('span', '', `› ${toolVerb(m.name)}`),
          m.status === 'error' ? el('span', 'mini-bang', '!') : null,
          m.text ? el('span', 'mini-small mini-clip', m.text) : null,
        ],
        () => {
          const key = `${agentId}:${idx}`;
          if (app.expandedTools.has(key)) app.expandedTools.delete(key);
          else app.expandedTools.add(key);
          app.render();
        },
      );
      let body = null;
      if (open) {
        const lines = String(m.output || m.diff || m.text || '').split('\n');
        body = div(
          'mini-tool-body',
          lines.map((line) => {
            const cls = line.startsWith('-') || line.startsWith('!') ? 'mini-diff-del' : line.startsWith('+') ? 'mini-diff-add' : '';
            return div(cls, line);
          }),
        );
      }
      listNode.append(div('mini-tool', toolRow, body));
    } else {
      const node = div('mini-turn-agent');
      node.append(markdown(m.text || ''));
      node.onclick = () => app.openMessageActions(agentId, m, idx);
      listNode.append(node);
    }
  });

  if (agent?.live?.verb) {
    listNode.append(div('mini-row', creature(agent.kind || 'claude', toolColor(agent.kind)), el('span', 'mini-small', `${agent.live.verb}…`)));
  }

  for (const q of agent?.queued || []) {
    listNode.append(
      div(
        'mini-turn-you pending',
        el('div', '', q.text),
        div(
          'mini-row',
          el('span', 'mini-small mini-grow', 'Waiting its turn'),
          btn('mini-pill ghost', 'Send now', () => app.queueAction(agentId, q.id, 'now')),
          btn('mini-pill ghost', 'Remove', () => app.queueAction(agentId, q.id, 'remove')),
        ),
      ),
    );
  }

  const chips = !isAlfred
    ? div(
        'mini-chips',
        btn('mini-chip', `± Changes ${(app.data.changes || []).length}`, () => app.openWorkSheet('changes', agentId)),
        btn('mini-chip', `Tasks ${(app.data.tasks || []).length}`, () => app.openWorkSheet('tasks', agentId)),
        btn('mini-chip', `Artifacts ${(app.data.artifacts || []).length}`, () => app.openWorkSheet('artifacts', agentId)),
      )
    : null;

  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.multiple = true;
  fileInput.accept = 'image/*,.txt,.md,.json,.pdf';
  fileInput.hidden = true;
  fileInput.onchange = () => app.addAttachments(agentId, fileInput.files);

  const area = el('textarea');
  area.rows = 1;
  area.placeholder = isAlfred ? 'Message Alfred' : `Message ${(agent?.kind || 'Claude').replace(/^./, (c) => c.toUpperCase())}`;
  area.value = draft.text || '';
  area.oninput = () => {
    draft.text = area.value;
    app.updateSendButton(agentId);
  };

  const hasText = Boolean(draft.text.trim() || draft.files.length);
  const showStop = !hasText && Boolean(agent?.canStop);
  const primaryBtn = showStop
    ? btn('mini-composer-btn stop', miniIcon('stop'), () => app.stopAgent(agentId), 'Stop')
    : btn('mini-composer-btn send', miniIcon('send'), () => app.sendMessage(agentId, isAlfred), 'Send');
  if (!showStop && !hasText) primaryBtn.disabled = true;
  primaryBtn.dataset.sendBtn = agentId;

  const micBtn = voiceOk
    ? btn(
        app.recording === agentId ? 'mini-composer-btn rec' : 'mini-composer-btn',
        miniIcon('mic'),
        () => app.toggleVoice(agentId, isAlfred),
        app.recording === agentId ? 'Stop recording' : 'Voice message',
      )
    : null;

  const composer = agent?.openOnMac
    ? div('mini-composer-wrap', div('mini-small', 'This chat is open on your computer. Type there.'))
    : div(
        'mini-composer-wrap',
        draft.files.length
          ? div(
              'mini-attach-strip',
              draft.files.map((f, fi) =>
                div(
                  'mini-attach-tag',
                  el('span', 'mini-clip', f.name),
                  btn('', '×', () => {
                    draft.files.splice(fi, 1);
                    app.render();
                  }, 'Remove attachment'),
                ),
              ),
            )
          : null,
        draft.error
          ? div('mini-row', el('span', 'mini-error-text mini-grow', draft.error), btn('mini-pill ghost', 'Try again', () => app.sendMessage(agentId, isAlfred)))
          : null,
        div(
          'mini-composer',
          fileInput,
          btn('mini-composer-btn', miniIcon('clip'), () => fileInput.click(), 'Attach file'),
          area,
          micBtn,
          primaryBtn,
        ),
        div(
          'mini-meta-line',
          btn('mini-small', `${agent?.modelName || 'Opus, high'}`, () => app.openModelSheet(agentId)),
          btn('mini-small', miniIcon('shield'), () => app.openModelSheet(agentId), 'Permissions'),
        ),
      );

  const shell = div(isAlfred ? 'mini-chat-shell mini-pad-bottom-tabs' : 'mini-chat-shell', header, listNode, chips, composer);
  requestAnimationFrame(() => {
    listNode.scrollTop = listNode.scrollHeight;
  });
  return shell;
}

/** 5. New chat */
export function newChatView(app) {
  const ps = app.pageState('projects');
  const projects = app.data.projects;
  const header = topBar({
    title: 'New chat',
    sticky: true,
    left: btn('mini-round', miniIcon('back'), () => app.back(), 'Back'),
  });
  if (!projects) {
    return div('mini-scroll no-tabs', header, pageStateView({ loading: ps.loading, error: ps.error, onRetry: () => app.loadProjects() }));
  }
  const nc = app.newChat;
  if (!nc.projectId && projects[0]) nc.projectId = projects[0].id;
  const places = (app.data.projectOptions?.places || [{ place: 'mac', ok: true, agents: ['claude', 'codex', 'antigravity'] }])
    .filter((p) => p.place !== 'cloud'); // Cloud excluded per SPEC.md

  const taskBox = el('textarea', 'mini-field');
  taskBox.placeholder = 'Describe a task or ask a question';
  taskBox.value = nc.task;
  taskBox.oninput = () => (nc.task = taskBox.value);

  return div(
    'mini-scroll no-tabs',
    header,
    !projects.length
      ? pageStateView({ emptyText: 'Open a project on your computer first.' })
      : div(
          'mini-pad mini-stack-lg',
          div(
            'mini-stack',
            el('div', 'mini-section-head', 'Project'),
            div(
              'mini-row-wrap',
              projects.map((p) =>
                btn(nc.projectId === p.id ? 'mini-pill primary' : 'mini-pill', p.name, () => {
                  nc.projectId = p.id;
                  app.render();
                }),
              ),
            ),
          ),
          div(
            'mini-stack',
            el('div', 'mini-section-head', 'Where'),
            div(
              'mini-row-wrap',
              places.map((p) => {
                const label = p.place === 'windows' ? 'Windows PC' : 'This Mac';
                const b = btn(nc.place === p.place ? 'mini-pill primary' : 'mini-pill', label, () => {
                  if (!p.ok) return;
                  nc.place = p.place;
                  app.render();
                });
                b.disabled = !p.ok;
                return b;
              }),
            ),
          ),
          div(
            'mini-stack',
            el('div', 'mini-section-head', 'Tool'),
            div(
              'mini-row-wrap',
              [['claude', 'Claude'], ['codex', 'Codex'], ['antigravity', 'Antigravity']].map(([id, label]) =>
                btn(nc.harness === id ? 'mini-pill primary' : 'mini-pill', label, () => {
                  nc.harness = id;
                  app.render();
                }),
              ),
            ),
          ),
          taskBox,
          nc.error ? el('div', 'mini-error-text', nc.error) : null,
          nc.jobLine ? el('div', 'mini-small', nc.jobLine) : null,
          btn('mini-pill primary', nc.starting ? 'Starting…' : 'Start', () => app.startNewChat()),
        ),
  );
}

/** 6. Rooms list */
export function roomsView(app) {
  const ps = app.pageState('rooms');
  const rooms = app.data.rooms;
  const header = topBar({
    title: 'Rooms',
    sticky: true,
    left: btn('mini-round', miniIcon('back'), () => app.back(), 'Back'),
  });
  if (!rooms) {
    return div('mini-scroll no-tabs', header, pageStateView({ loading: ps.loading, error: ps.error, onRetry: () => app.loadRooms() }));
  }
  return div(
    'mini-scroll no-tabs',
    header,
    div(
      'mini-pad mini-stack',
      rooms.length
        ? rooms.map((r) =>
            btn(
              'mini-list-row',
              [
                div(r.state === 'asking' ? 'mini-dot amber' : r.state === 'running' ? 'mini-dot claude' : 'mini-dot'),
                div(
                  'mini-grow',
                  el('div', 'mini-clip', r.title),
                  el('div', 'mini-small mini-clip', r.restingWhy || `${r.project || 'Room'} · Round ${r.round || 1} · ${r.state}`),
                ),
                el('span', 'mini-small', '›'),
              ],
              () => app.go('room', { id: r.id }),
            ),
          )
        : pageStateView({ emptyText: 'No rooms yet.' }),
    ),
  );
}

/** 7. Room detail: Chat | Board | Plan canvas */
export function roomView(app, roomId) {
  const ps = app.pageState(`room:${roomId}`);
  const detail = app.data.roomDetail;
  const header = topBar({
    title: detail?.room?.title || 'Room',
    sticky: true,
    left: btn('mini-round', miniIcon('back'), () => app.back(), 'Back'),
  });
  if (!detail) {
    return div('mini-scroll no-tabs', header, pageStateView({ loading: ps.loading, error: ps.error, onRetry: () => app.loadRoom(roomId) }));
  }
  const mode = app.roomTab || 'chat';
  const seg = div(
    'mini-seg',
    ['chat', 'board', 'plan'].map((tab) =>
      btn(mode === tab ? 'on' : '', tab === 'chat' ? 'Chat' : tab === 'board' ? 'Board' : 'Plan', () => {
        app.haptic('select');
        app.roomTab = tab;
        app.render();
      }),
    ),
  );

  let body = null;
  const members = (detail.room?.members || []).filter((m) => m.role !== 'owner');
  if (mode === 'chat') {
    const input = el('input', 'mini-field');
    input.placeholder = 'Say to everyone';
    input.value = app.roomDraft || '';
    input.oninput = () => (app.roomDraft = input.value);
    body = div(
      'mini-stack',
      dialRing({
        fraction: Math.min(1, ((detail.room?.round || 1) % 10) / 10 || 0.4),
        big: detail.room?.round || 1,
        sub: detail.room?.state || 'round',
        small: true,
      }),
      detail.sinceYouLeft ? div('mini-card', el('span', 'mini-small', 'Since you left'), el('div', '', detail.sinceYouLeft)) : null,
      div(
        'mini-row-wrap',
        members.map((m) => {
          const dot = div('mini-dot');
          dot.style.background = tint(m.harness);
          return div('mini-chip', dot, m.name);
        }),
      ),
      div(
        'mini-stack',
        (detail.messages || []).map((m) =>
          div(
            m.from === 'owner' ? 'mini-turn-you' : 'mini-card',
            m.from !== 'owner' ? el('span', 'mini-small', m.from) : null,
            el('div', '', m.text),
          ),
        ),
      ),
      div('mini-row', input, btn('mini-pill primary', 'Send', () => app.sayInRoom(roomId))),
    );
  } else if (mode === 'board') {
    const tasksMap = new Map((detail.tasks || []).map((t) => [t.id, t.member]));
    const cards = detail.cards || [];
    const latest = (detail.messages || []).findLast((m) => m.from !== 'owner');
    const colOrder = [
      ['now', 'Now'],
      ['check', 'Being checked'],
      ['next', 'Next'],
      ['done', 'Done'],
      ['parked', 'Parked wishes'],
    ];
    const boardSvg = svgEl('svg', { class: 'mini-board-svg', 'aria-hidden': 'true' });
    const stage = div(
      'mini-board-stage',
      boardSvg,
      div(
        'mini-crew-strip',
        latest ? div('mini-said', `${latest.from}: ${latest.text}`) : null,
        members.map((m) => {
          const dot = div('mini-dot');
          dot.style.background = tint(m.harness);
          const p = div('mini-crew-person', dot, el('span', 'mini-clip', m.name));
          p.dataset.person = m.id;
          return p;
        }),
      ),
      colOrder
        .filter(([col]) => cards.some((c) => c.column === col))
        .map(([col, label]) =>
          div(
            'mini-board-col',
            div('mini-section-head', label),
            ...cards
              .filter((c) => c.column === col)
              .map((c) => {
                const who = (c.taskIds || []).map((tid) => tasksMap.get(tid)).filter(Boolean);
                const node = div(
                  'mini-board-card',
                  el('div', '', c.title),
                  who.length ? el('div', 'mini-small', who.join(', ')) : null,
                );
                node.dataset.wish = c.id;
                node.dataset.col = col;
                return node;
              }),
          ),
        ),
    );
    requestAnimationFrame(() => {
      const box = stage.getBoundingClientRect();
      if (!box.width || !box.height) return;
      boardSvg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
      for (const c of cards) {
        if (!['now', 'check'].includes(c.column)) continue;
        const cardEl = stage.querySelector(`[data-wish="${c.id}"]`);
        if (!cardEl) continue;
        const cb = cardEl.getBoundingClientRect();
        for (const tid of c.taskIds || []) {
          const mid = tasksMap.get(tid);
          const personEl = mid ? stage.querySelector(`[data-person="${mid}"]`) : null;
          const m = members.find((x) => x.id === mid);
          if (!personEl || !m) continue;
          const pb = personEl.getBoundingClientRect();
          const x1 = pb.left + pb.width / 2 - box.left;
          const y1 = pb.bottom + 2 - box.top;
          const x2 = cb.left + 8 - box.left;
          const y2 = cb.top + cb.height / 2 - box.top;
          const edge = 3;
          boardSvg.append(
            svgEl('path', {
              d: `M${x1.toFixed(1)} ${y1.toFixed(1)} C${x1.toFixed(1)} ${(y1 + 26).toFixed(1)} ${edge} ${(y1 + 14).toFixed(1)} ${edge} ${(y1 + 38).toFixed(1)} L${edge} ${(y2 - 8).toFixed(1)} Q${edge} ${y2.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`,
              fill: 'none',
              stroke: tint(m.harness),
              'stroke-width': '1.6',
              'stroke-opacity': '0.72',
            }),
          );
        }
      }
    });
    body = stage;
  } else {
    const plan = detail.plan;
    if (!plan) {
      body = pageStateView({ emptyText: 'This room has no plan canvas yet.' });
    } else {
      const nodes = Object.values(plan.nodes || {});
      const edges = Object.values(plan.edges || {});
      const zoom = app.planZoom || 1;
      const svg = svgEl('svg', { class: 'mini-plan-svg', viewBox: '0 0 680 440' });
      for (const e of edges) {
        const a = plan.nodes[e.from];
        const b = plan.nodes[e.to];
        if (!a || !b) continue;
        const x1 = (a.x ?? 40) + 148;
        const y1 = (a.y ?? 40) + 32;
        const x2 = b.x ?? 260;
        const y2 = (b.y ?? 40) + 32;
        const mid = (x1 + x2) / 2;
        svg.append(
          svgEl('path', {
            d: `M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`,
            fill: 'none',
            stroke: 'rgba(242,240,235,0.32)',
            'stroke-width': '1.6',
          }),
        );
      }
      const inner = div('mini-plan-inner', svg);
      inner.style.transform = `scale(${zoom})`;
      for (const n of nodes) {
        const box = btn(
          `mini-plan-node ${n.state || ''}`,
          [el('span', 'mini-plan-node-kind', n.kind), el('span', 'mini-plan-node-title', n.title)],
          () => app.openPlanNode(n),
        );
        box.style.left = `${n.x ?? 40}px`;
        box.style.top = `${n.y ?? 40}px`;
        inner.append(box);
      }
      const qs = Object.values(plan.questions || {});
      body = div(
        'mini-stack',
        div(
          'mini-banner',
          el('span', '', `Read-only · ${plan.days || 2} days. Start or edit this plan on your computer.`),
        ),
        div(
          'mini-row',
          btn('mini-pill', '−', () => {
            app.planZoom = Math.max(0.5, Number(((app.planZoom || 1) - 0.15).toFixed(2)));
            app.render();
          }, 'Zoom out'),
          btn('mini-pill', 'Fit', () => {
            app.planZoom = 0.55;
            app.render();
          }),
          btn('mini-pill', '+', () => {
            app.planZoom = Math.min(1.4, Number(((app.planZoom || 1) + 0.15).toFixed(2)));
            app.render();
          }, 'Zoom in'),
        ),
        div('mini-plan-box', inner),
        qs.length
          ? div(
              'mini-card',
              el('span', 'mini-section-head', 'Questions'),
              ...qs.map((q) => div('mini-stack', el('div', '', q.text), el('span', 'mini-small', `Suggested: ${q.suggest}`))),
            )
          : null,
      );
    }
  }

  return div('mini-scroll no-tabs', header, div('mini-pad mini-stack', seg, body));
}

/** 8. Everything widget board (no screen tile!) */
export function everythingView(app) {
  const ps = app.pageState('state');
  const data = app.data.state;
  const header = topBar({
    title: 'Everything',
    right: div(
      'mini-row',
      btn('mini-round', miniIcon('plus'), () => app.go('new'), 'New chat'),
      btn('mini-round', miniIcon('gear'), () => app.go('settings'), 'Settings'),
    ),
  });
  if (!data) {
    return div('mini-scroll', header, pageStateView({ loading: ps.loading, error: ps.error, onRetry: () => app.loadState() }));
  }
  const m = (app.data.machines || [])[0];
  const tools = app.data.tools || [];
  const stats = app.data.stats;
  const feed = app.data.feed || [];
  const rooms = app.data.rooms || [];

  const rings = div(
    'mini-rings',
    tools.slice(0, 3).map((t) => {
      const pct = t.windows?.[0]?.used || 0;
      const r = 17;
      const c = 2 * Math.PI * r;
      const dash = (pct / 100) * c;
      return svgEl(
        'svg',
        { class: 'mini-ring', viewBox: '0 0 44 44' },
        svgEl('circle', { cx: 22, cy: 22, r, fill: 'none', stroke: 'rgba(255,255,255,0.12)', 'stroke-width': 4 }),
        svgEl('circle', {
          cx: 22,
          cy: 22,
          r,
          fill: 'none',
          stroke: pct >= 95 ? '#F06A6A' : toolColor(t.id),
          'stroke-width': 4,
          'stroke-linecap': 'round',
          'stroke-dasharray': `${dash.toFixed(1)} ${c.toFixed(1)}`,
          transform: 'rotate(-90 22 22)',
        }),
      );
    }),
  );

  const days = (stats?.days || []).slice(-18);
  const maxDay = Math.max(1, ...days.map((d) => d.count || 0));
  const spark = div(
    'mini-spark',
    days.map((d) => {
      const b = div(d.count > 0 ? 'mini-spark-bar on' : 'mini-spark-bar');
      b.style.height = `${Math.max(8, Math.round(((d.count || 0) / maxDay) * 100))}%`;
      return b;
    }),
  );

  return div(
    'mini-scroll',
    header,
    div(
      'mini-grid',
      btn(
        'mini-tile',
        [
          el('span', 'mini-small', m?.name || 'This computer'),
          el('div', 'mini-tile-num', m?.heat != null ? `${Math.round(m.heat)}°` : '—'),
          el('span', 'mini-small', m?.cpu != null ? `CPU ${Math.round(m.cpu)}%` : 'Health'),
        ],
        () => app.go('computer'),
      ),
      btn(
        'mini-tile',
        [el('span', 'mini-small', 'AI limits'), rings, el('span', 'mini-small', 'Usage & accounts ›')],
        () => app.go('usage'),
      ),
      btn(
        'mini-tile wide cream',
        [
          row(el('span', 'mini-headline', 'Rooms'), el('span', 'mini-small', `${rooms.length} active`)),
          el('span', 'mini-small', rooms[0]?.title || 'No rooms yet.'),
        ],
        () => app.go('rooms'),
      ),
      btn(
        'mini-tile',
        [el('span', 'mini-small', 'Your days'), spark, el('span', 'mini-small', stats?.streak ? `${stats.streak} day streak` : 'Activity')],
        () => app.go('usage'),
      ),
      btn(
        'mini-tile',
        [el('span', 'mini-small', 'Brief me'), el('div', 'mini-headline', 'What matters'), el('span', 'mini-small', 'Read summary')],
        () => app.loadBrief(),
      ),
      btn(
        'mini-tile wide',
        [
          row(el('span', 'mini-headline', 'Shared'), el('span', 'mini-small', `${feed.length} items`)),
          el('span', 'mini-small', feed[0]?.title || 'Nothing shared yet.'),
        ],
        () => app.go('connectors'),
      ),
    ),
  );
}

/** 9. Usage and accounts */
export function usageView(app) {
  const ps = app.pageState('limits');
  const tools = app.data.tools;
  const header = topBar({
    title: 'Usage and accounts',
    sticky: true,
    left: btn('mini-round', miniIcon('back'), () => app.back(), 'Back'),
  });
  if (!tools) {
    return div('mini-scroll no-tabs', header, pageStateView({ loading: ps.loading, error: ps.error, onRetry: () => app.loadLimits() }));
  }
  const logins = app.data.logins?.accounts || [];
  return div(
    'mini-scroll no-tabs',
    header,
    div(
      'mini-pad mini-stack-lg',
      tools.map((t) => {
        const key = t.id.toLowerCase();
        const matched = accountsInOrder(logins.filter((a) => a.tool === key));
        const rows = matched.length ? matched : [{ label: t.id, signedIn: true, windows: t.windows || [] }];
        return div(
          'mini-stack',
          div('mini-section-head', t.id),
          ...rows.map((a) =>
            div(
              'mini-card',
              row(el('strong', 'mini-grow', a.label || t.id), a.signedIn === false ? el('span', 'mini-error-text', 'Signed out') : a.freeNow ? el('span', 'mini-small', 'free now') : null),
              a.windows?.length
                ? a.windows.map((w) => {
                    const line = windowLine(w);
                    const fill = div(`mini-bar-fill ${line.left <= 5 ? 'red' : toolClass(t.id)}`);
                    fill.style.width = `${line.left}%`; // the bar is what is left
                    return div(
                      'mini-stack',
                      row(el('span', 'mini-small mini-grow', `${line.name}: ${line.words}`), el('span', 'mini-small', line.back)),
                      div('mini-bar-track', fill),
                    );
                  })
                : el('span', 'mini-small', a.why || (a.signedIn === false ? 'Signed out' : key === 'claude' ? 'Claude tells its limits after the next answer.' : 'Not read yet.')),
            ),
          ),
        );
      }),
      el('div', 'mini-small', 'Add accounts on your computer.'),
    ),
  );
}

/** 10. Connectors */
function markBadge(name) {
  const m = MARKS[markKey(name)];
  const tile = div('mini-mark');
  if (m) {
    tile.style.background = m.dark ? '#161618' : '#ffffff';
    tile.style.color = m.hex;
  }
  if (m?.path) {
    tile.append(svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svgEl('path', { d: m.path, fill: m.hex })));
  } else {
    tile.textContent = (String(name || '?').trim().charAt(0) || '?').toUpperCase();
  }
  return tile;
}

export function connectorsView(app) {
  const ps = app.pageState('plugins');
  const list = app.data.plugins;
  const header = topBar({
    title: 'Connectors',
    sticky: true,
    left: btn('mini-round', miniIcon('back'), () => app.back(), 'Back'),
  });
  if (!list) {
    return div('mini-scroll no-tabs', header, pageStateView({ loading: ps.loading, error: ps.error, onRetry: () => app.loadPlugins() }));
  }
  const { needs, active, available } = sortPlugins(list, '');
  const sections = [
    ['Needs you', needs],
    ['Connected', active],
    ['Available', available],
  ].filter(([, items]) => items.length > 0);
  return div(
    'mini-scroll no-tabs',
    header,
    div(
      'mini-pad mini-stack-lg',
      sections.length
        ? sections.map(([label, items]) =>
            div(
              'mini-stack',
              div('mini-section-head', label),
              ...items.map((p) =>
                div(
                  'mini-list-row',
                  markBadge(p.name),
                  div('mini-grow', el('div', 'mini-clip', p.name), el('div', 'mini-small mini-clip', p.linked && !p.failed ? 'Connected' : pluginStatus(p))),
                  btn(p.linked && !p.failed ? 'mini-pill ghost' : 'mini-pill', p.linked && !p.failed ? 'Manage' : 'Connect', () =>
                    app.togglePlugin(p),
                  ),
                ),
              ),
            ),
          )
        : pageStateView({ emptyText: 'No connectors yet.' }),
    ),
  );
}

/** 11. Struggles */
export function strugglesView(app) {
  const ps = app.pageState('struggles');
  const data = app.data.struggles;
  const header = topBar({
    title: 'Struggles',
    sticky: true,
    left: btn('mini-round', miniIcon('back'), () => app.back(), 'Back'),
  });
  if (!data) {
    return div(
      'mini-scroll no-tabs',
      header,
      pageStateView({
        loading: ps.loading,
        error: ps.error,
        onRetry: () => app.loadStruggles(),
      }),
    );
  }
  const input = el('input', 'mini-field');
  input.placeholder = 'Write what went wrong…';
  input.value = app.struggleDraft || '';
  input.oninput = () => (app.struggleDraft = input.value);
  return div(
    'mini-scroll no-tabs',
    header,
    div(
      'mini-pad mini-stack',
      el('p', 'mini-small', 'A small list of what went wrong, to show whoever set up Crew for you. Never chats, prompts, paths, names or files. Nothing is sent unless you send it.'),
      ...(data.lines || []).map((l) =>
        div('mini-list-row', el('span', 'mini-grow', l.text), btn('mini-pill ghost', 'Remove', () => app.changeStruggle({ do: 'remove', id: l.id }))),
      ),
      div('mini-row', input, btn('mini-pill primary', 'Add', () => app.changeStruggle({ do: 'add', text: app.struggleDraft || '' }))),
      data.count > 0
        ? div(
            'mini-row',
            gap(),
            btn('mini-pill ghost', 'Clear all', () => app.changeStruggle({ do: 'clear' })),
            btn('mini-pill primary', 'Copy notes', () => app.copyText(data.text, 'Copied.')),
          )
        : null,
    ),
  );
}

/** 12. This computer health */
export function computerView(app) {
  const ps = app.pageState('health');
  const machines = app.data.machines;
  const header = topBar({
    title: 'This computer',
    sticky: true,
    left: btn('mini-round', miniIcon('back'), () => app.back(), 'Back'),
  });
  if (!machines) {
    return div('mini-scroll no-tabs', header, pageStateView({ loading: ps.loading, error: ps.error, onRetry: () => app.loadHealth() }));
  }
  return div(
    'mini-scroll no-tabs',
    header,
    div(
      'mini-pad mini-stack',
      machines.length
        ? machines.map((m) =>
            div(
              'mini-card',
              el('h3', 'mini-headline', m.name),
              m.heat != null ? row(el('span', 'mini-small mini-grow', 'Temperature'), el('span', '', `${Math.round(m.heat)}°`)) : null,
              m.cpu != null ? row(el('span', 'mini-small mini-grow', 'Processor'), el('span', '', `${Math.round(m.cpu)}%`)) : null,
              m.memUsed != null && m.memTotal != null
                ? row(el('span', 'mini-small mini-grow', 'Memory'), el('span', '', `${formatBytes(m.memUsed)} of ${formatBytes(m.memTotal)}`))
                : null,
              m.diskFree != null && m.diskTotal != null
                ? row(el('span', 'mini-small mini-grow', 'Disk'), el('span', '', `${formatBytes(m.diskFree)} free`))
                : null,
              m.battery != null ? row(el('span', 'mini-small mini-grow', 'Battery'), el('span', '', `${Math.round(m.battery)}%`)) : null,
            ),
          )
        : pageStateView({ emptyText: 'Your computer does not report its health yet.' }),
    ),
  );
}

/** 13. Settings */
export function settingsView(app) {
  const ps = app.pageState('settings');
  const state = app.data.state;
  const ts = app.data.tailscale;
  const header = topBar({
    title: 'Settings',
    sticky: true,
    left: btn('mini-round', miniIcon('back'), () => app.back(), 'Back'),
  });
  if (!state && ps.loading) {
    return div('mini-scroll no-tabs', header, pageStateView({ loading: true }));
  }
  if (!state && ps.error) {
    return div('mini-scroll no-tabs', header, pageStateView({ error: ps.error, onRetry: () => app.loadState() }));
  }
  const away = Boolean(state?.away);
  const sw = btn(away ? 'mini-switch on' : 'mini-switch', '', () => app.toggleAway(), 'Ask me here');
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-checked', String(away));

  const linkRow = (label, target, detail = '') =>
    btn(
      'mini-list-row',
      [div('mini-grow', el('div', '', label), detail ? el('div', 'mini-small', detail) : null), el('span', 'mini-small', '›')],
      () => app.go(target),
    );

  return div(
    'mini-scroll no-tabs',
    header,
    div(
      'mini-pad mini-stack-lg',
      div(
        'mini-stack',
        linkRow('Usage and accounts', 'usage'),
        linkRow('Connectors', 'connectors'),
        linkRow('Struggles', 'struggles', 'Only on your computer'),
        linkRow('This computer', 'computer'),
      ),
      div(
        'mini-card',
        row(el('div', 'mini-grow', el('div', '', 'Ask me here')), sw),
        el('span', 'mini-small', away ? 'On: Claude asks here instead of on your computer.' : 'Off: Claude asks on your computer.'),
      ),
      app.api.mode === 'relay' ? null : div(
        'mini-card',
        el('div', 'mini-headline', 'Telegram mini app'),
        ts?.ok
          ? el('span', 'mini-small', `Tailscale Serve ready: ${ts.host}`)
          : div(
              'mini-stack',
              el('span', 'mini-error-text', ts?.error || 'Tailscale Serve is needed for https.'),
              ts?.command ? el('pre', 'mini-req-detail dark', ts.command) : null,
              ts?.command ? btn('mini-pill', 'Copy command', () => app.copyText(ts.command, 'Command copied.')) : null,
            ),
        btn('mini-pill ghost', 'Check Tailscale', () => app.loadTailscale()),
      ),
      div(
        'mini-card',
        el('div', 'mini-headline', 'Devices'),
        ...((state?.devices || [{ name: 'This computer', state: 'Connected' }]).map((d) =>
          row(el('span', 'mini-grow', d.name), el('span', 'mini-small', d.state || d.note || 'Connected')),
        )),
      ),
      div(
        'mini-card',
        el('div', 'mini-headline', 'Alfred'),
        el('span', 'mini-small', 'Take Alfred’s welcome tour again anytime.'),
        btn('mini-pill', 'Show me around again', () => app.openWelcome({ replay: true })),
      ),
      div(
        'mini-card',
        row(el('span', 'mini-grow', 'About'), el('span', 'mini-small', 'Crew Mini App · 1.0')),
        btn('mini-pill ghost', 'Sign out', () => app.signOut()),
      ),
    ),
  );
}

/** 14. Alfred's welcome talk */
export function welcomeView(app) {
  const ps = app.pageState('welcome');
  const data = app.data.welcome;
  const header = topBar({
    title: 'Alfred',
    sticky: true,
    left: alfredFace(false),
    right: btn('mini-pill ghost', 'Skip', () => app.finishWelcome({ skip: true })),
  });
  if (!data) {
    return div(
      'mini-scroll no-tabs',
      header,
      pageStateView({
        loading: ps.loading,
        error: ps.error,
        onRetry: () => app.loadWelcome({ replay: app.welcomeReplay }),
      }),
    );
  }

  const st = app.welcomeTalk.state;
  const ctx = {
    alone: false,
    tools: data.tools || [],
    accounts: app.data.logins?.accounts || [],
    rooms: app.data.rooms || [],
    plugins: app.data.plugins || [],
    agents: app.data.state?.agents || [],
    machines: app.data.machines || [],
  };

  const targetPage = (target) => {
    if (target === 'new') return 'new';
    if (target === 'rooms') return 'rooms';
    if (target === 'work') return 'requests';
    if (target === 'accounts') return 'usage';
    if (target === 'plugins') return 'connectors';
    if (target === 'devices') return 'settings';
    return 'home';
  };

  const toolsCard = () =>
    div(
      'mini-stack',
      ...(data.tools || []).map((t) =>
        div(
          'mini-card',
          row(
            creature(t.id === 'agy' || t.id === 'antigravity' ? 'antigravity' : t.id, toolColor(t.id)),
            div(
              'mini-grow',
              el('div', '', t.name),
              el('div', 'mini-small', !t.installed ? 'Not installed on your computer' : t.signedIn === false ? 'Not signed in yet' : 'Ready'),
            ),
            t.installed && t.signedIn === false && ['codex', 'claude'].includes(t.id)
              ? btn('mini-pill primary', 'Sign in', () => app.signInTool(t.id))
              : null,
          ),
        ),
      ),
    );

  const thread = div(
    'mini-hello-thread',
    ...st.entries.map((entry) => {
      if (entry.role === 'you') return div('mini-turn-you', el('div', '', entry.text));
      if (entry.role === 'alfred') return div('mini-hello-msg', entry.text);
      if (entry.role === 'tools') return toolsCard();
      if (entry.role === 'preview') {
        const preview = topicPreviewCard(entry.topic, ctx);
        const show = entry.topic?.showLabel && entry.topic?.target
          ? btn('mini-pill', entry.topic.showLabel, () => app.finishWelcome({ skip: false, target: targetPage(entry.topic.target) }))
          : null;
        return div('mini-stack', preview, show);
      }
      return null;
    }),
    st.typing ? div('mini-hello-typing', el('span', '', '•'), el('span', '', '•'), el('span', '', '•')) : null,
  );
  thread.setAttribute('aria-live', 'polite');
  thread.onclick = (e) => {
    if (e.target.closest('button, input, a')) return;
    app.welcomeTalk.revealNow();
  };

  const controls = div('mini-stack');
  if (!st.typing) {
    if (st.stage === 'intro') {
      const input = el('input', 'mini-field');
      input.placeholder = data.askName || 'Your name (optional)';
      input.maxLength = 60;
      input.value = app.welcomeName || '';
      input.setAttribute('aria-label', 'Your name, optional');
      const submit = () => app.submitWelcomeName(input.value);
      input.oninput = () => (app.welcomeName = input.value);
      input.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submit();
        }
      };
      controls.append(input, btn('mini-pill primary', 'Keep going', submit));
    } else if (st.stage === 'tools') {
      controls.append(
        div(
          'mini-row-wrap',
          btn('mini-pill primary', 'What can Crew do?', () => app.welcomeTalk.goTopics(data.promptTopic)),
          btn('mini-pill', data.doneChoice || "That's enough, let's start", () => app.welcomeTalk.finishPrompt(data.doneChoice)),
        ),
      );
    } else if (st.stage === 'topics') {
      controls.append(
        div(
          'mini-row-wrap',
          ...(data.topics || []).map((t) =>
            btn(st.askedTopics.includes(t.id) ? 'mini-pill ghost' : 'mini-pill', t.label, () => app.welcomeTalk.pickTopic(t)),
          ),
          btn('mini-pill primary', data.doneChoice || "That's enough, let's start", () => app.welcomeTalk.finishPrompt(data.doneChoice)),
        ),
      );
    } else if (st.stage === 'closing') {
      const firstStep = data.firstStep || 'Tell me what you want to make';
      controls.append(
        div(
          'mini-row-wrap',
          btn('mini-pill primary', firstStep, () => app.finishWelcome({ skip: false, prefill: firstStep })),
          btn('mini-pill', 'Just open Crew', () => app.finishWelcome({ skip: false })),
        ),
      );
    }
  }

  const screen = div('mini-scroll no-tabs', header, div('mini-pad mini-stack-lg mini-hello-talk', thread, controls));
  requestAnimationFrame(() => {
    screen.scrollTop = screen.scrollHeight;
  });
  return screen;
}
