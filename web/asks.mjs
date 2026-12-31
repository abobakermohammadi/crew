// Requests, questions and plans (as on the Mac: Ask.swift). One click allows, and only with the whole text
// on screen; a text that arrived cut can never be allowed.
import { el, div, small, row, gap, button, notice, here } from './ui.mjs';
import { markdown } from './markdown.mjs';

export const isLong = (text) => text.length > 400 || text.split('\n').length > 6;
export const mayAllow = (a) => a.truncated === false && !!a.detail && !/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(a.detail);
export const planTitle = (plan) => plan.split('\n').find((l) => l.startsWith('#'))?.replace(/^#+/, '').trim() || 'The plan';
/** One answer per question, or null while any is still open. */
export function answersOf(questions, picks, own) {
  const all = {};
  for (const [i, q] of questions.entries()) {
    const chosen = q.options.map((o) => o.label).filter((label) => picks[i]?.includes(label));
    if (own[i]?.trim()) chosen.push(own[i].trim());
    if (!chosen.length) return null;
    all[q.question] = chosen.join(', ');
  }
  return all;
}

// What the owner has opened, picked and put aside: the page is drawn again on every read.
const state = new Map();
const stateOf = (id) => state.get(id) || state.set(id, { full: false, aside: false, picks: {}, own: {}, since: Date.now() }).get(id);

/** `answer(a, behavior, answers)` sends; `redraw()` draws the page again. */
export function asks(list, { answer, redraw, open }) {
  const shown = list.filter((a) => !stateOf(a.id).aside),
    aside = list.length - shown.length;
  return [
    ...shown.map((a) => card(a, { answer, redraw, open })),
    aside
      ? button(aside + (aside === 1 ? ' request' : ' requests') + ' put aside · Show', () => {
          for (const a of list) stateOf(a.id).aside = false;
          redraw();
        }, 'muted aside')
      : null,
  ].filter(Boolean);
}

function choose(a, s, i, n) {
  const q = a.questions[i];
  if (n === q.options.length + 1) {
    if (s.own[i] != null) delete s.own[i];
    else {
      s.own[i] = '';
      if (!q.multiSelect) s.picks[i] = [];
    }
  } else if (n >= 1 && n <= q.options.length) {
    const label = q.options[n - 1].label,
      had = s.picks[i] || [];
    s.picks[i] = q.multiSelect ? (had.includes(label) ? had.filter((x) => x !== label) : [...had, label]) : [label];
    if (!q.multiSelect) delete s.own[i];
  }
}

/** A number key answers the first open question of the first card. True when it did. */
export function digit(list, n, redraw) {
  const a = list.find((x) => x.questions?.length && !stateOf(x.id).aside);
  if (!a) return false;
  const s = stateOf(a.id);
  let i = a.questions.findIndex((q, i) => !s.picks[i]?.length && !s.own[i]?.trim());
  if (i < 0) i = a.questions.length - 1;
  if (n > a.questions[i].options.length + 1) return false;
  choose(a, s, i, n);
  redraw();
  return true;
}

function card(a, { answer, redraw, open }) {
  const s = stateOf(a.id),
    questions = a.questions || [],
    long = a.truncated !== false || isLong(a.detail || ''),
    unread = !questions.length && long && !s.full;
  const fields = questions.map((q, i) => {
    const option = (n, text, more, on) => {
      const b = button([small(String(n)), el('span', '', on ? '●' : '○'), el('span', '', text), more && small(more)], () => (choose(a, s, i, n), redraw()), 'option' + (on ? ' on' : ''));
      b.setAttribute('aria-pressed', on);
      return b;
    };
    let words;
    if (s.own[i] != null) {
      words = el('textarea', 'own');
      words.value = s.own[i];
      words.rows = 1;
      words.placeholder = 'Your own words';
      words.dataset.key = a.id + i;
      words.oninput = () => (s.own[i] = words.value);
    }
    return div(
      'question',
      el('p', '', q.question),
      q.options.map((o, n) => option(n + 1, o.label, o.description, !!s.picks[i]?.includes(o.label))),
      option(q.options.length + 1, 'Something else…', '', s.own[i] != null),
      words,
    );
  });
  const allow = () => {
    if (unread) {
      s.full = true;
      s.since = Date.now();
      return redraw();
    }
    // A card that has only just appeared under the pointer is not allowed by the same click.
    if (Date.now() - s.since < 400) return;
    if (a.truncated !== false) return;
    if (detail && (!detail.clientHeight || detail.scrollTop + detail.clientHeight < detail.scrollHeight - 1))
      return notice('Scroll to the end of the request first.');
    const answers = answersOf(questions, s.picks, s.own);
    if (!answers) return notice('Choose an answer first.');
    return answer(a, 'allow', answers);
  };
  const detail = a.detail && (a.plan ? markdown(a.detail.replace(/^#+ .*\n+/, '')) : el('pre', '', a.detail));
  if (detail) detail.classList.add('detail', unread ? 'short' : 'whole');
  return div(
    'card request' + (a.plan ? ' plan' : ''),
    row(
      small(a.plan ? 'Plan' : questions.length ? 'Question' : 'Permission'),
      open && a.agentId ? button(a.project, () => open(a.agentId), 'muted') : small(a.project),
    ),
    questions.length ? null : el('h3', '', a.plan ? planTitle(a.detail || '') : a.title),
    a.note && small(a.note),
    detail,
    long && !unread && !questions.length && a.detail ? button('Show less', () => ((s.full = false), redraw()), 'muted') : null,
    !questions.length && !mayAllow(a) && !unread ? el('p', 'warn', here('It cannot be shown whole here, so it cannot be allowed. Review it on your Mac, or decline and ask for smaller steps.')) : null,
    fields,
    row(
      button('Not now', () => ((s.aside = true), redraw()), 'muted'),
      gap(),
      button(a.plan ? 'Change it' : 'Decline', () => answer(a, 'deny', {})),
      unread
        ? button('Show all', allow, 'pill')
        : questions.length || mayAllow(a)
          ? button(questions.length ? 'Answer' : a.plan ? 'Build it' : 'Allow', allow, 'pill')
          : null,
    ),
  );
}
