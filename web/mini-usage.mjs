// What is left, in words nobody has to ask about: "15% left, new at 18:26".
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const two = (n) => String(n).padStart(2, '0');

/** A time today, a weekday within a week, else the date. */
export function backAt(ms, now = Date.now()) {
  if (!ms || ms <= now) return '';
  const d = new Date(ms), t = new Date(now), clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.toDateString() === t.toDateString()) return clock;
  return ms - now < 6 * 86_400_000 ? `${DAYS[d.getDay()]} ${clock}` : `${d.getDate()}.${d.getMonth() + 1}. ${clock}`;
}

const NAMES = { '5h': '5 hours', week: 'Week' };
/** "week fable" is the week's own limit of one model. */
export const windowName = (name) => NAMES[name] || String(name).replace(/^(5h|week) (.+)$/, (_, w, m) => `${NAMES[w]}, only ${m[0].toUpperCase()}${m.slice(1)}`);

export function windowLine(w, now = Date.now()) {
  const left = 100 - Math.min(100, Math.max(0, Math.round(w.used || 0))), at = backAt(w.resetsAt, now);
  return { name: windowName(w.name), left, words: left ? `${left}% left` : 'Empty', back: at ? (left ? `new at ${at}` : `back at ${at}`) : '' };
}

/** Each account once; those that can work now first, then by when they are back. */
export function accountsInOrder(list, now = Date.now()) {
  const once = [...new Map(list.map((a) => [a.id ?? a.label, a])).values()];
  const wait = (a) => {
    if (a.signedIn === false) return Infinity;
    // Full means 95% used, as the gateway sets the account to 'out' there. A full window with a reset time
    // is waited for, even when the account says out of credits: that wait is what the owner sees.
    const full = (a.windows || []).filter((w) => (w.used || 0) >= 95 && (w.resetsAt || 0) > now).map((w) => w.resetsAt);
    return full.length ? Math.max(...full) : /credit/i.test(a.state || '') ? Number.MAX_SAFE_INTEGER : 0;
  };
  return once.map((a) => ({ a, wait: wait(a) })).sort((x, y) => (x.wait === y.wait ? 0 : x.wait - y.wait)).map(({ a, wait: w }) => ({ ...a, freeNow: w === 0 }));
}
