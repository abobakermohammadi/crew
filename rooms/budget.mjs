// Usage limits: every account the owner added is used, the one that resets soonest first; none is
// pushed past `stopAt` percent; and who has to wait, waits until a real reset, by the wall clock.
export const STOP_AT = 95;
const MIN = 60_000;
export const DAY = 1440 * MIN;
export const expired = (s, at) => s.plan?.state === 'go' && at >= s.plan.goAt + s.plan.days * DAY;

// One baseline per account and weekly window. Carry unused allowance forward.
// A new weekly window starts a new schedule for the remaining days.
export function paced(R, account, window, at) {
  const s = R.store.state;
  const p = s.plan;
  if (p?.state !== 'go' || !/^(week|weekly|7d)\b/i.test(window.name)) return false;
  const day = Math.max(0,Math.floor((at-p.goAt)/DAY));
  const key = JSON.stringify([keyOf(account),window.name]);
  let base = s.pace?.[key];
  if (!base || (base.reset && at >= base.reset && window.resetsAt > at) || window.used < base.used) {
    base = { day, used:window.used, reset:window.resetsAt || 0 };
    R.commit([['set',['pace',key],base]]);
  }
  const ceiling = base.used + (s.stopAt-base.used)*(day+1-base.day)/(p.days-base.day);
  if (day+1 >= p.days || window.used < ceiling) return false;
  const next = p.goAt + (day+1)*DAY;
  return Math.min(next,window.resetsAt > at ? window.resetsAt : next);
}
const FRESH = 30 * MIN; // an older reading says nothing about now
export const NAMES = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
// A label may show which account it is, never a whole e-mail address.
const safeLabel = (s) => String(s).replace(/([^@\s]{1,3})[^@\s]*@/g, '$1…@').slice(0, 60);
// Crew's own accounts have ids that stay; Orca's change at every start, so those go by label.
export const keyOf = (a) => `${a.tool}:${a.own ? a.id : a.label}${a.family ? `:${a.family}` : ''}`;
// Antigravity counts Gemini models and the other makers' separately ("5h" and "5h other").
const familyOf = (model) => (/claude|gpt|sonnet|opus|haiku/i.test(model || '') ? 'other' : 'gemini');
function families(a) {
  if (a.tool !== 'antigravity') return [a];
  return ['gemini', 'other'].map((family) => ({ ...a, family, windows: a.windows.filter((w) => /\bother\b/.test(w.name) === (family === 'other')) }));
}

export const DEFAULT_LOGIN = 'default login';
const SIGN_IN = 'Sign in once in Crew to use it here.';

/**
 * A room can run as two kinds of login: Crew's own accounts (through the environment) and the Mac's
 * default one. Orca's accounts only work for agents Orca starts itself, so they are shown, never used,
 * and their numbers are nobody else's. accounts: {list()}; limits: get() -> the default logins' windows.
 */
export function createBudget({ accounts, limits, paused = () => null, now }) {
  /** `spent`: a used-up account that is not listed just now counts as "no reading", not as gone. */
  async function read(spent = {}) {
    const listed = await Promise.resolve(accounts?.list()).catch(() => null);
    const known = (listed?.accounts || listed || []).filter((a) => a?.tool && a.label);
    const all = known.filter((a) => a.own && a.signedIn !== false).map((a) => {
      const windows = a.windows || [];
      const credit = a.state === 'out of credits';
      // Refused by the tool although no window says full: counts as full until it says otherwise.
      const refused = !credit && a.state === 'out' && !windows.some((w) => w.used >= STOP_AT);
      if (a.asOf && now() - a.asOf > FRESH && !credit) return { id: a.id, tool: a.tool, label: safeLabel(a.label), own: true, windows: [] };
      return { id: a.id, tool: a.tool, label: safeLabel(a.label), own: true, ...(credit ? { why: 'has no credits' } : {}), windows: refused ? [...windows, { name: 'limit', used: 100, ...(a.resumeAt ? { resetsAt: a.resumeAt } : {}) }] : windows };
    });
    const general = await Promise.resolve(limits?.get()).catch(() => null);
    for (const tool of Object.keys(NAMES)) {
      // The Mac's own login is already in the list (beside Orca's accounts): once is enough.
      if (known.some((a) => a.tool === tool && a.source === 'mac')) continue;
      const t = general?.tools?.find((x) => x.id === tool);
      const credit = t?.state === 'out of credits' || /credit|billing/i.test(t?.why || t?.refused || '');
      const windows = t?.asOf && now() - t.asOf > FRESH ? [] : t?.windows || [];
      all.push(...families({ id: tool, tool, label: DEFAULT_LOGIN, windows: (t?.refused || t?.state === 'out') && !credit && !windows.some((w) => w.used >= STOP_AT) ? [...windows, { name: 'limit', used: 100 }] : windows, ...(credit ? { why: 'has no credits' } : {}) }));
    }
    for (const s of Object.values(spent)) {
      if (!all.some((a) => keyOf(a) === keyOf(s))) all.push({ id: s.id, tool: s.tool, label: s.label, ...(s.own ? { own: true } : {}), ...(s.family ? { family: s.family } : {}), windows: [] });
    }
    all.listed = !!listed;
    all.signedOut = new Set(known.filter((a) => a.own && a.signedIn === false).map((a) => a.id));
    all.shownOnly = known.filter((a) => !a.own).map((a) => ({ id: a.id, tool: a.tool, label: safeLabel(a.label), windows: [], state: 'unavailable', why: SIGN_IN }));
    return all;
  }

  const stopAt = (R) => R.store.state.stopAt || STOP_AT;
  const full = (R, a) => a.windows.flatMap(w => {
    if (w.used >= stopAt(R)) return [w];
    const until = paced(R,a,w,now());
    return until ? [{...w,resetsAt:until}] : [];
  });
  const spentOf = (R) => R.store.state.spent || {};

  const blockedOf = (R) => R.store.state.blocked || {};
  const allowed = (R, key) => !!R.store.state.allowed?.[key];
  /** No credits, not signed in: no timer helps, so it is left out until the owner does something. */
  function block(R, account, why) {
    R.commit([['set', ['blocked', keyOf(account)], { tool: account.tool, label: account.label, why, at: now() }]]);
    if (why === 'has no credits' && account.own) accounts?.markOutOfCredits?.(account.id);
  }

  /** Writes down that an account is used up, until its reset plus a minute. */
  function spend(R, account, until) {
    const resets = Math.max(0, ...full(R, account).map((w) => w.resetsAt || 0), until || 0);
    R.commit([['set', ['spent', keyOf(account)], { tool: account.tool, label: account.label, id: account.id, ...(account.own ? { own: true } : {}), ...(account.family ? { family: account.family } : {}), resumeAt: resets > now() ? resets + MIN : now() + 5 * MIN, tries: 0 }]]);
  }

  /** Reads again the accounts whose time has come. Still full or unknown: in 5 minutes, then every 15. */
  async function refresh(R, all) {
    const due = Object.entries(spentOf(R)).filter(([, s]) => s.resumeAt <= now());
    if (!due.length) return;
    all ??= await read(spentOf(R));
    for (const [key, s] of due) {
      const a = all.find((x) => keyOf(x) === key);
      const known = !!a?.windows.length;
      // With no reading it only goes on if the owner allowed this account to run blind.
      if ((known && !full(R, a).length) || (!known && allowed(R, key) && s.tries >= 1)) R.commit([['set', ['spent', key], null]]);
      else {
        const later = known ? Math.max(0, ...full(R, a).map((w) => w.resetsAt || 0)) : 0;
        R.commit([['set', ['spent', key, 'tries'], s.tries + 1], ['set', ['spent', key, 'resumeAt'], later > now() ? later + MIN : now() + (s.tries ? 15 : 5) * MIN]]);
      }
    }
  }

  function publish(R, all) {
    const spent = spentOf(R);
    const used = new Set(R.store.state.members.flatMap((m) => [m.harness, ...(m.standIn || []).map((s) => s.harness)]));
    const wanted = new Set(R.store.state.members.flatMap((m) => [m, ...(m.standIn || [])]).filter((m) => m.harness === 'antigravity').map((m) => familyOf(m.model)));
    const view = all.filter((a) => used.has(a.tool) && (!a.family || wanted.has(a.family))).map((a) => {
      const s = spent[keyOf(a)];
      const why = paused(a.tool) && 'is paused by you' || blockedOf(R)[keyOf(a)]?.why || a.why || (!a.windows.length && !s && !allowed(R, keyOf(a)) && 'has unknown usage');
      return { id: a.family === 'other' ? `${a.id}-other` : a.id, tool: a.tool, label: a.family === 'other' ? `${a.label}, other models` : a.label, windows: a.windows.map(({ name, used, resetsAt }) => ({ name, used, ...(resetsAt ? { resetsAt } : {}) })), state: why ? 'unavailable' : s ? 'resting' : 'free', ...(why ? { why: `It ${why}.` } : {}), ...(!why && s ? { resumeAt: s.resumeAt } : {}) };
    }).concat((all.shownOnly || []).filter((a) => used.has(a.tool)));
    if (JSON.stringify(view) !== JSON.stringify(R.store.state.accounts)) R.commit([['set', ['accounts'], view]]);
  }

  /**
   * Who does this member's next turn run as: {ok, harness, model, account}, or {ok:false, until, what}.
   * Its own tool first, then the stand-ins the owner allowed.
   */
  /** `keep`: the account a session in progress ran as; it stays on it while that has room. */
  async function pick(R, member, keep) {
    const all = await read(spentOf(R));
    for (const [k, b] of Object.entries(blockedOf(R))) {
      if (b?.why === 'has no credits' && b.at && now() - b.at >= 60 * MIN) {
        const a = all.find((x) => keyOf(x) === k);
        if (a && a.why !== 'has no credits') R.commit([['set', ['blocked', k], null]]);
      }
    }
    await refresh(R, all);
    let found = null;
    const waiting = [];
    const unusable = [];
    const useAll = !!R.store.state.useAllAccounts;
    for (const [n, choice] of [{ harness: member.harness, model: member.model }, ...(member.standIn || [])].entries()) {
      let mine = all.filter((a) => a.tool === choice.harness && (!a.family || a.family === familyOf(choice.model)));
      // An account the owner named for this member is that one, or the room stops and says why.
      const chosen = n === 0 && member.account ? member.account : null;
      const slot = `${member.id}:${choice.harness}`;
      const bound = !chosen && !useAll && R.store.state.bound?.[slot];
      if (chosen) {
        const own = mine.find((a) => a.id === chosen);
        if (!own) {
          const why = !all.listed ? 'cannot be read right now' : all.signedOut.has(chosen) ? 'is signed out' : 'was removed';
          publish(R, all);
          return { ok: false, blocked: [{ tool: choice.harness, label: 'the chosen account', key: chosen, why }], until: now() + 5 * MIN, what: choice.harness };
        }
        mine = useAll ? [own, ...mine.filter((a) => a !== own)] : [own];
        keep ||= keyOf(own);
      } else if (bound) {
        // Without "use all my accounts" a member stays on the one it started on, and waits for it.
        mine = mine.filter((a) => keyOf(a) === bound);
        if (!mine.length) unusable.push({ tool: choice.harness, label: 'its account', key: bound, why: 'is not there any more' });
      }
      for (const a of mine) if (!spentOf(R)[keyOf(a)] && full(R, a).length) spend(R, a);
      const soonest = (a) => Math.min(Infinity, ...a.windows.map((w) => w.resetsAt).filter((t) => t > now()));
      const why = (a) => member.role === 'worker' && choice.harness === 'codex' && !R.store.state.allowCodexWorkers && 'is not allowed to work here (it can read other files on this Mac)' ||
        paused(choice.harness) && 'is paused by you' || blockedOf(R)[keyOf(a)]?.why || a.why ||
        (!a.windows.length && !spentOf(R)[keyOf(a)] && !allowed(R, keyOf(a)) && 'has unknown usage');
      unusable.push(...mine.filter(why).map((a) => ({ tool: a.tool, label: a.label, key: keyOf(a), why: why(a) })));
      const free = mine.filter((a) => !spentOf(R)[keyOf(a)] && !why(a)).sort((a, b) => (keyOf(b) === keep) - (keyOf(a) === keep) || soonest(a) - soonest(b) || !!b.own - !!a.own);
      if (free.length && !found && !useAll && !chosen && !bound) R.commit([['set', ['bound', slot], keyOf(free[0])]]);
      if (free.length && !found) found = { ok: true, harness: choice.harness, model: choice.model, account: { ...free[0], key: keyOf(free[0]) }, standIn: choice.harness !== member.harness || choice.model !== member.model };
      waiting.push(...mine.filter((a) => !why(a)).map((a) => spentOf(R)[keyOf(a)]).filter(Boolean));
    }
    publish(R, all);
    if (found) return found;
    const first = waiting.sort((a, b) => a.resumeAt - b.resumeAt)[0];
    // Nothing is coming back by itself: only the owner can help.
    if (!first && unusable.length) return { ok: false, blocked: unusable, until: now() + 5 * MIN, what: member.harness };
    return { ok: false, until: first?.resumeAt || now() + 5 * MIN, what: first ? `${NAMES[first.tool] || first.tool}, ${first.label}` : member.harness };
  }

  /** Has the account a running turn uses reached the line? */
  async function over(R, account) {
    const a = (await read(spentOf(R))).find((x) => keyOf(x) === keyOf(account));
    return !!a && full(R, a).length > 0;
  }

  return { pick, spend, block, over, refresh, spentOf };
}
