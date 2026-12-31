// What is left of every tool and account, in words: "5 hours: 67% left, new at 23:20". No AI, no tokens spent.
const TOOL = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode' };
const DAY = 86_400_000;

function when(at, now) {
  const d = new Date(at), clock = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date(now).toDateString()) return clock;
  return at - now < 7 * DAY ? `${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${clock}` : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
function windowName(name, tool) {
  const [kind, ...rest] = String(name || '').replace(/·/g, ' ').trim().split(/\s+/);
  const span = kind === '5h' ? '5 hours' : /^week/i.test(kind) ? 'Week' : kind, extra = rest.join(' ');
  const only = extra === 'other' ? 'other models' : extra ? extra[0].toUpperCase() + extra.slice(1) : tool === 'antigravity' ? 'Gemini' : '';
  return only ? `${span}, ${only}` : span;
}
function line(w, tool, now) {
  const fresh = w.resetsAt && w.resetsAt <= now; // that window is over: a new one has begun
  const left = fresh ? 100 : Math.max(0, Math.min(100, 100 - Math.round(Number(w.used) || 0)));
  const back = !fresh && w.resetsAt ? `, ${left ? 'new' : 'back'} ${when(w.resetsAt, now)}` : '';
  return `- ${windowName(w.name, tool)}: ${left ? `**${left}% left**` : '**empty**'}${back}`;
}

/** `tools` from the limits, `accounts` from the sign-ins. A tool with its own accounts is shown by account only. */
export function usageWords({ tools = [], accounts = [] } = {}, now = Date.now()) {
  const block = (title, windows, tool, asOf, signedOut) => {
    const rows = (windows || []).filter((w) => Number.isFinite(Number(w?.used)));
    const age = asOf && now - asOf > 30 * 60_000 ? ` (seen ${when(asOf, now)})` : '';
    return `**${title}**${age}\n${signedOut ? '- signed out' : rows.length ? rows.map((w) => line(w, tool, now)).join('\n') : '- not known yet'}`;
  };
  const out = [];
  for (const id of [...new Set([...Object.keys(TOOL), ...tools.map((t) => t.id), ...accounts.map((a) => a.tool)])]) {
    const mine = accounts.filter((a) => a.tool === id), t = tools.find((x) => x.id === id), name = TOOL[id] || id;
    if (mine.length) mine.forEach((a) => out.push(block(`${name}, ${a.name || a.label || 'account'}`, a.windows, id, a.asOf, a.signedIn === false)));
    else if (t && (t.windows?.length || id !== 'opencode')) out.push(block(name, t.windows, id, t.asOf));
  }
  return out.length ? out.join('\n\n') : 'I cannot see any account yet. Sign in under Settings, Accounts.';
}
