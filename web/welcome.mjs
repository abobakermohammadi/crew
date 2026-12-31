import { el, div, small, row, gap, button, notice, creature } from './ui.mjs';
import { fetched } from './fetched.mjs';

export const reducedMotion = (w = globalThis.window) => { try { return Boolean(w?.matchMedia?.('(prefers-reduced-motion: reduce)').matches); } catch { return false; } };
const SN = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', antigravity: 'Antigravity', opencode: 'OpenCode' };
export const shortToolName = (t) => SN[String(t?.id || '').toLowerCase()] || String(t?.name || t?.id || 'Tool');
const listNames = (a) => { const n = a.map(shortToolName); return n.length < 2 ? (n[0] || '') : n.length === 2 ? `${n[0]} and ${n[1]}` : `${n.slice(0, -1).join(', ')}, and ${n[n.length - 1]}`; };

export function summarizeToolsLocal(tools = []) {
  const list = Array.isArray(tools) ? tools : [];
  if (!list.length) return 'Checking which tools are on this computer.';
  const ord = { codex: 0, claude: 1, agy: 2, antigravity: 2, opencode: 3 };
  const s = [...list].sort((a, b) => (ord[String(a.id).toLowerCase()] ?? 9) - (ord[String(b.id).toLowerCase()] ?? 9));
  const inst = s.filter((t) => t.installed), out = inst.filter((t) => t.signedIn === false), miss = s.filter((t) => !t.installed && String(t.id).toLowerCase() !== 'opencode');
  const p = [inst.length ? `I found ${listNames(inst)}.` : `I didn't find ${listNames(miss)} on this computer yet.`];
  if (out.length) p.push(`${listNames(out)} ${out.length === 1 ? "isn't" : "aren't"} signed in yet.`);
  if (inst.length && miss.length) p.push(`${listNames(miss)} ${miss.length === 1 ? 'is' : 'are'} missing, want ${miss.length === 1 ? 'it' : 'them'}?`);
  else if (!inst.length) p.push('Want to install one?');
  else if (!out.length) p.push('Everything found is ready.');
  return p.join(' ');
}

export const filterTopicsLocal = (d, dev = 'pc') => (d?.topics || []).filter((t) => t.devices?.includes(dev)).map((t) => {
  const o = t.byDevice?.[dev] || {};
  return { id: t.id, label: o.label ?? t.label, preview: t.preview || t.id, sentences: o.sentences ?? t.sentences ?? [], showLabel: 'showLabel' in o ? o.showLabel : (t.showLabel ?? null), target: 'target' in o ? o.target : (t.target ?? null) };
});

export function createTalk({ onChange, isReduced = () => reducedMotion(), delayMs = 420 } = {}) {
  let state = { stage: 'intro', name: '', entries: [], pending: [], typing: false, askedTopics: [] }, timer = null, seq = 0;
  const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };
  const add = (role, extra) => state.entries.push({ id: `w-${++seq}`, role, ...extra });
  const pushA = (arr) => arr.map((text) => ({ role: 'alfred', text }));
  function flushAll() {
    clear();
    if (!state.pending.length && !state.typing) return false;
    state.entries.push(...state.pending); state.pending = []; state.typing = false; onChange?.(); return true;
  }
  function pump() {
    clear();
    if (!state.pending.length) { state.typing = false; onChange?.(); return; }
    if (isReduced()) return flushAll();
    state.typing = true; onChange?.();
    timer = setTimeout(() => { timer = null; const n = state.pending.shift(); if (n) state.entries.push(n); pump(); }, delayMs);
  }
  const enqueue = (items) => {
    const w = items.map((x) => ({ id: `w-${++seq}`, ...x }));
    if (isReduced()) { state.entries.push(...w); state.typing = false; onChange?.(); return; }
    state.pending.push(...w); if (!state.typing && !timer) pump();
  };
  return {
    get state() { return state; },
    start(p) { clear(); state = { stage: 'intro', name: p?.name || '', entries: [], pending: [], typing: false, askedTopics: [] }; add('alfred', { text: p?.greeting || "Hi, I'm Alfred. I look after your crew." }); enqueue(pushA(p?.intro || ['I track your coding tools and when they need your yes.', 'Before we start, what should I call you?'])); },
    submitName(raw, sum) { flushAll(); const c = String(raw || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 60); state.name = c; state.stage = 'tools'; add('you', { text: c ? `Call me ${c}` : "Let's see what's here" }); enqueue([...pushA([c ? `Good to meet you, ${c}.` : "Let's look at what is here.", sum || 'Checking tools…']), { role: 'tools' }]); },
    goTopics(q) { flushAll(); state.stage = 'topics'; add('you', { text: 'What can Crew do?' }); enqueue(pushA([q || 'What do you want to know?'])); },
    pickTopic(t) { if (!t) return; flushAll(); if (!state.askedTopics.includes(t.id)) state.askedTopics.push(t.id); state.stage = 'topics'; add('you', { text: t.label }); enqueue([...pushA(t.sentences || []), { role: 'preview', topic: t }]); },
    finishPrompt(d) { flushAll(); state.stage = 'closing'; add('you', { text: d || "That's enough, let's start" }); enqueue(pushA(["Whenever you're ready, start right there.", 'Bring me back anytime with /tour or Settings > Alfred.'])); },
    revealNow: flushAll,
    destroy: clear,
  };
}

export function topicPreviewCard(topic, { alone = false, tools = [], accounts = [], rooms = [], plugins = [], agents = [], machines = [] } = {}) {
  const card = (t, b) => div('helloPreview card', el('div', 'helloPreviewTitle muted', t), b);
  const rows = (t, list, ic) => card(t, div('helloPreviewBody', list.map(([a, b, c]) => ic ? row(creature(a), el('span', 'clip', b), gap(), small(c)) : row(el('span', '', a), gap(), small(b)))));
  const chips = (t, list) => card(t, div('helloChipRow', list.map((n) => el('span', 'helloMiniChip', n))));
const p = {
  chats: () => { const a = agents.filter((x) => x.id !== 'chief' && !x.archived).slice(0, 2); return rows('Chats', a.length ? a.map((x) => [x.kind || 'claude', x.title || x.tool, x.state || 'idle']) : [['claude', 'Claude Code', 'Ready'], ['codex', 'Codex', 'Ready']], 1); },
  rooms: () => alone ? null : card(rooms[0]?.title || 'Living board', div('helloBoardMini', [['Now', rooms[0]?.members?.[0]?.name || 'Lead', 'Planning'], ['Check', 'Reviewer', 'Tests'], ['Done', 'Builder', 'Saved']].map(([l, m, s]) => div('helloLane', small(l), div('helloMiniCard', m, small(s)))))),
  safety: () => card('Ask before running', div('helloPreviewBody', el('div', '', 'Run unit tests in this project?'), el('pre', 'helloMiniCode', 'swift test --filter OfflineTests'), row(small('Full command shown'), gap(), el('span', 'helloMiniBtn', 'Decline'), el('span', 'helloMiniBtn on', 'Allow')))),
  accounts: () => { const s = (accounts.length ? accounts : tools).slice(0, 2); return rows('Accounts & limits', s.length ? s.map((a) => [a.tool || a.id, a.label || a.name || a.id, a.windows?.[0] ? `${Math.round(a.windows[0].used)}%` : 'Ready']) : [['codex', 'Codex', '5h · 27%'], ['claude', 'Claude', '5h · 66%']], 1); },
  connectors: () => chips('Shared across agents', plugins.length ? plugins.slice(0, 4).map((x) => x.name) : ['GitHub', 'Notion', 'Linear', 'Slack']),
  devices: () => chips('Your devices', machines.length ? machines.map((m) => m.name) : [alone ? 'This PC' : 'MacBook', 'iPhone', 'Watch', 'Tailscale']),
  telegram: () => rows('Alfred in Telegram', [['Your own bot', 'Talk to Alfred'], ['Computer', 'Needs to be on']]),
  sharing: () => rows('Private notes & updates', [['Struggles', 'Secrets hidden locally'], ['Updates', 'GitHub Releases on request']]),
};
return p[topic.preview] ? p[topic.preview]() : rows('Boundaries', [['Passwords & logins', 'Never read or stored'], ['Missing tools', 'Never guessed']]);
}

export function welcome({ get, post, redraw, done, openTarget, onName, state, alone = false, demo = false }) {
  const isAlone = () => (typeof alone === 'function' ? alone() : alone);
  let timer, data = null, loading = false, error = '', nameDraft = '', active = false, replayMode = false;
  const alF = (route) => fetched(() => (isAlone() ? get(route) : Promise.resolve(null)), redraw);
  const setup = alF('setup'), moving = alF('logins/adopt'), logins = fetched(() => get('logins'), redraw), talk = createTalk({ onChange: redraw });
  const watch = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const [s, l] = await Promise.all([isAlone() ? get('setup').catch(() => null) : null, get('logins').catch(() => null)]);
      if (s) setup.set(s);
      if (l) logins.set(l);
      if ((isAlone() && (!s || s.job?.state === 'installing')) || !l || l?.pending?.some((p) => p.state === 'waiting')) watch();
    }, 3000);
  };
  const act = async (r, b, to) => { to.set(await post(r, b)); watch(); };

  async function load({ replay = false } = {}) {
    replayMode = replay; loading = true; error = ''; active = true; redraw();
    try {
      const dev = isAlone() ? 'pc' : 'windows';
      if (demo) {
        const res = await fetch('/hello.json'), raw = res.ok ? await res.json() : {};
        const tools = [{ id: 'codex', name: 'Codex', installed: 1, signedIn: 1 }, { id: 'claude', name: 'Claude Code', installed: 1, signedIn: 1 }, { id: 'agy', name: 'Antigravity', installed: 0, signedIn: 0 }];
        data = { ...raw, status: 'welcome', name: state?.()?.name || '', device: dev, tools, toolsSummary: summarizeToolsLocal(tools), topics: filterTopicsLocal(raw, dev) };
      } else {
        data = await get('welcome', { device: dev, ...(replay ? { replay: '1' } : {}) });
        if (isAlone()) { setup.again(); moving.again(); } logins.again();
      }
      nameDraft = data.name || ''; talk.start(data);
    } catch (e) { error = e?.message || 'Could not load welcome.'; }
    finally { loading = false; redraw(); }
  }

  async function finish({ skip = false, prefill = '', target = null } = {}) {
    talk.destroy(); clearTimeout(timer);
    const n = nameDraft.trim();
    if (!demo) await post('welcome', { do: skip ? 'skip' : 'complete', ...(n ? { name: n } : {}) }).catch(() => {});
    if (n) onName?.(n); done?.({ skip, prefill, target });
  }

  const B = button, R = row, S = small, D = div, E = el;
const c = (t, fn) => confirm(t) && fn();
const toolRow = (t, job, al) => {
  const mine = job?.tool === t.id ? job : null, agy = t.id === 'agy' || t.id === 'antigravity';
  const st = !t.installed ? 'Not installed' : t.signedIn === true ? 'Signed in' : t.signedIn === false ? 'Not signed in' : 'Installed';
  const b = !t.installed ? (al && t.command ? B('Install it', () => c('Run ' + t.name + '?\n\n' + t.command, () => act('setup', { do: 'install', tool: t.id }, setup)), 'on') : S('Install here'))
    : agy ? (al ? B('Open to sign in', () => act('setup', { do: 'open', tool: 'agy' }, setup), 'on') : S('Ready'))
    : [B('Sign in', () => (notice('Sign-in opens in your browser.'), act('logins', { do: 'add', tool: t.id }, logins)), t.signedIn ? 'muted' : 'on'), t.id === 'codex' && al ? B('With a code', () => act('logins', { do: 'add', tool: 'codex', device: true }, logins), 'muted') : null];
  return D('card', R(creature(agy ? 'antigravity' : t.id), E('strong', '', t.name), S(st), gap(), b),
    mine ? E('div', mine.state === 'failed' ? 'warnText' : 'muted', mine.state === 'installing' ? 'Installing… ' + mine.line : mine.state === 'done' ? 'Installed.' : mine.line) : null);
};
const pendingCard = (p) => D('card', R(E('strong', '', p.tool === 'codex' ? 'Codex' : 'Claude'), S(p.state === 'waiting' ? 'Finish in browser.' : p.why || p.state), gap(),
  p.url ? B('Copy link', async () => (await navigator.clipboard.writeText(p.url), notice('Copied.'))) : null,
  p.state === 'confirm' ? B('Use it', () => act('logins', { do: 'confirm', id: p.id }, logins), 'pill') : null,
  ['waiting', 'confirm'].includes(p.state) ? B('Cancel', () => act('logins', { do: 'cancel', id: p.id }, logins), 'muted') : null), p.code ? E('div', '', 'Code: ', E('strong', '', p.code)) : null);
function toolsCard(al) {
  if (demo) return D('helloTools', (data?.tools || []).map((t) => toolRow(t, null, al)));
  if (!al) return D('helloTools', (data?.tools || []).map((t) => toolRow(t, null, al)), logins.view((l) => (l.pending || []).map(pendingCard)));
  return D('helloTools',
    setup.view((s) => [s.tools.map((t) => toolRow(t, s.job, al)), s.git === false ? D('card', R(E('strong', '', 'Git'), S('Not installed'), gap(), B('Get Git', () => window.open('https://git-scm.com/downloads/win', '_blank', 'noopener'), 'on')), E('div', 'muted', 'Projects need it.')) : null]),
    logins.view((l) => [...(l.pending || []).map(pendingCard), l.accounts?.length ? D('helloAccountList', l.accounts.map((a) => R(E('span', 'clip', a.label), gap(), S(a.source === 'orca' ? 'From Orca' : a.tool === 'codex' ? 'Codex' : 'Claude')))) : null]),
    moving.view((m) => { const can = (m.accounts || []).filter((a) => !a.moved); return can.length ? D('card', E('strong', '', 'Move into Crew'), E('p', 'muted', m.orcaOpen ? 'Quit Orca, then Look again.' : m.note),
      ...can.map((a) => R(E('span', 'clip', a.label), S(a.why || Math.ceil(a.bytes / 1e6) + ' MB'), gap(), a.can ? B('Move', async () => { if (confirm(m.note + '\n\nMove ' + a.label + '?')) { await post('logins/adopt', { account: a.id, confirm: true }); moving.again(); logins.again(); } }, 'on') : null)),
      m.orcaOpen ? B('Look again', () => moving.again(), 'on') : null) : null; }));
}

  function view() {
    if (!active && !loading && !data) load({ replay: false });
    const al = isAlone(), top = R(D('helloHeaderId', D('face helloFace', D('left'), D('right')), E('strong', '', 'Alfred')), gap(), B('Skip', () => finish({ skip: true }), 'muted'));
    if (loading && !data) return D('helloTalk', top, S('Waking Alfred…'));
    if (error && !data) return D('helloTalk', top, E('p', 'warnText', error), R(B('Try again', () => load({ replay: replayMode }), 'on'), B('Skip', () => finish({ skip: true }), 'pill')));
const st = talk.state, ctx = { alone: al, ...(state?.() || {}), tools: data?.tools || [] };
const thread = D('helloThread', st.entries.map((e) => e.role === 'you' ? D('bubble', e.text) : e.role === 'alfred' ? D('helloMsg', e.text) : e.role === 'tools' ? toolsCard(al)
  : D('helloTopicExtra', topicPreviewCard(e.topic, ctx), e.topic?.showLabel && e.topic?.target ? R(B(e.topic.showLabel, async () => { await finish({}); openTarget?.(e.topic.target); }, 'on')) : null)), st.typing ? D('helloTyping', E('span', '', '•'), E('span', '', '•'), E('span', '', '•')) : null);
thread.setAttribute('aria-live', 'polite');
thread.onclick = (e) => !e.target.closest('button,input,select,a') && talk.revealNow();
const controls = D('helloControls'), doneLbl = data?.doneChoice || "That's enough, let's start";
if (!st.typing) {
  if (st.stage === 'intro') {
    const inp = E('input', 'search helloNameInput');
    inp.placeholder = data?.askName || 'Your name (optional)'; inp.maxLength = 60; inp.value = nameDraft; inp.setAttribute('aria-label', 'Your name, optional');
    const sub = async () => { const c = inp.value.trim(); nameDraft = c; if (c && !demo) await post('welcome', { do: 'name', name: c }).catch(() => {}); if (c) onName?.(c); talk.submitName(c, data?.toolsSummary); };
    inp.oninput = () => (nameDraft = inp.value); inp.onkeydown = (e) => e.key === 'Enter' && (e.preventDefault(), sub());
    controls.append(D('helloNameRow row', inp, B('Keep going', sub, 'pill')));
  } else if (st.stage === 'tools') controls.append(D('helloChoices', B('What can Crew do?', () => talk.goTopics(data?.promptTopic), 'pill'), B(doneLbl, () => talk.finishPrompt(data?.doneChoice), 'helloChoice')));
  else if (st.stage === 'topics') controls.append(D('helloChoices', (data?.topics || []).map((t) => B(t.label, () => talk.pickTopic(t), st.askedTopics.includes(t.id) ? 'helloChoice asked' : 'helloChoice')), B(doneLbl, () => talk.finishPrompt(data?.doneChoice), 'pill')));
  else { const first = data?.firstStep || 'Tell me what you want to make'; controls.append(D('helloChoices', B(first, () => finish({ prefill: first }), 'pill'), B('Just open Crew', () => finish({}), 'helloChoice'))); }
}
return D('helloTalk', top, thread, controls);
  }
  view.start = load;
  return view;
}
