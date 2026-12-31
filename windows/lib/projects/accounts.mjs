import { randomBytes, createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Failure } from '../errors.mjs';

const key = randomBytes(32);
const opaque = id => 'a-' + createHmac('sha256', key).update(id).digest('hex').slice(0, 16);
export const validAccount = id => typeof id === 'string' && /^a-[a-f0-9]{16}$/.test(id);

// Selection is host-wide. Readers and ordinary Codex launches must also wait.
let tail = Promise.resolve();
function locked(work) {
  const result = tail.then(work);
  tail = result.catch(() => {});
  return result;
}

export function masked(email) {
  const match = typeof email === 'string' && /^([a-z0-9]{1,3})[^@\s]*@([a-z0-9.-]{1,80}\.[a-z]{2,16})$/i.exec(email);
  return match ? match[1] + '…@' + match[2] : 'Codex';
}

function snapshot(result) {
  const c = result?.codex;
  if (!Array.isArray(c?.accounts) || !(c.activeAccountId === null || typeof c.activeAccountId === 'string')) return null;
  const active = c.activeAccountId ?? 'system';
  const rows = [...c.accounts];
  if (c.systemDefault?.hasAuth) rows.push({ id: 'system', email: c.systemDefault.email });
  const rates = result.rateLimits;
  const inactive = new Map((Array.isArray(rates?.inactiveCodexAccounts) ? rates.inactiveCodexAccounts : [])
    .map(row => [row?.accountId ?? 'system', row?.rateLimits]));
  const labels = new Map(), ids = new Map(), accounts = [];
  for (const row of rows) {
    const raw = row?.id;
    if (typeof raw !== 'string' || !/^[\w.:-]{1,160}$/.test(raw)) continue;
    const id = opaque(raw);
    if (ids.has(id)) continue;
    ids.set(id, raw);
    const base = masked(row.email);
    const n = (labels.get(base) || 0) + 1;
    labels.set(base, n);
    const limits = raw === active ? rates?.codex : inactive.get(raw);
    const windows = [];
    const reading = limits?.usageMetadata?.readingAccount?.accountId;
    if (!limits?.error && (!reading || reading === raw)) {
      for (const [field, name] of [['session','5h'], ['weekly','week'], ['monthly','month']]) {
        const w = limits?.[field];
        if (!Number.isFinite(w?.usedPercent) || w.usedPercent < 0) continue;
        const reset = Number.isSafeInteger(w.resetsAt) && w.resetsAt > 0 ? w.resetsAt : undefined;
        const resetsAt = reset && reset < 1e11 ? reset * 1000 : reset;
        if (resetsAt && resetsAt <= Date.now()) continue;
        windows.push({ name, used: Math.min(100, w.usedPercent), ...(resetsAt ? { resetsAt } : {}) });
      }
    }
    const used = Math.max(-1, ...windows.map(w => w.used));
    accounts.push({ id, tool: 'codex', label: n === 1 ? base : base + ' ' + n, active: raw === active,
      windows, state: used === 100 ? 'out' : used >= 80 ? 'low' : used >= 0 ? 'ok' : 'unknown' });
  }
  if (active !== 'system' && !ids.has(opaque(active))) return null;
  return { active, ids, accounts };
}

export function createAccounts(orca, { file } = {}) {
  let cache, pendingRestore;
  // Written before the switch, so a gateway that dies half way still puts the account back.
  const note = (value) => {
    if (!file) return;
    if (!value) return fs.rmSync(file, { force: true });
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  };
  async function recover() {
    let left;
    try { left = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return; }
    const now = await read();
    if (!now) return; // Orca is closed: keep the note for next time
    // Only undo our own switch: if the person has since picked another account, leave theirs.
    if (now.active === left.target) {
      await select(left.original);
      if ((await read())?.active !== left.original) return;
    }
    note(null);
    pendingRestore = undefined;
    cache = null;
  }
  async function read() {
    return snapshot((await orca.json(['account', 'list'], 25000)).result);
  }
  async function list() {
    if (cache && Date.now() < cache.until) return cache.value;
    const running = await orca.running();
    const data = running && await read();
    const value = data ? { accounts: data.accounts } : { accounts: [], why: running ? 'Orca could not list accounts.' : 'Orca is not running.' };
    cache = { value, until: Date.now() + 60000 };
    return value;
  }
  const select = raw => orca.json(['account', 'select', '--agent=codex', '--account=' + raw], 25000);
  const unavailable = () => new Failure(409, 'That Codex account is unavailable. Check Orca and try again.');
  const restoreError = () => new Failure(409, 'Check Orca before retrying. The session may have started and Crew could not verify the original account.', { ambiguous: true });
  async function check(account) {
    if (file && fs.existsSync(file)) await recover();
    if (pendingRestore) {
      if ((await read())?.active !== pendingRestore) throw restoreError();
      pendingRestore = undefined;
      cache = null;
    }
    const { accounts } = await list();
    if (account !== undefined) {
      if (!accounts.some(a => a.id === account && a.state !== 'out')) throw unavailable();
      return;
    }
    const current = accounts.find(a => a.active);
    if (current?.state !== 'out') return;
    const reset = Math.max(...current.windows.filter(w => w.used === 100).map(w => w.resetsAt || 0));
    const until = reset ? ' until ' + new Date(reset).toLocaleTimeString('en-US', { hour:'numeric', minute:'2-digit', hourCycle:'h12' }).replace(/ [AP]M$/, '') : '';
    const error = new Failure(409, 'This Codex account is out' + until + '.', { code:'account_out' });
    for (const a of accounts) {
      if (a.active || !['ok','low'].includes(a.state)) continue;
      const left = Math.floor(100 - Math.max(...a.windows.map(w => w.used)));
      if (left > (error.better?.left ?? 0)) error.better = { id:a.id, label:a.label, left };
    }
    throw error;
  }
  return {
    list: () => locked(list),
    check: account => locked(() => check(account)),
    launch: (account, launch) => locked(async () => {
      await check(account);
      if (!account) return launch();
      cache = null;
      const before = await read();
      const target = before?.ids.get(account);
      if (!target || before.accounts.find(a => a.id === account).state === 'out') throw unavailable();
      if (target === before.active) return launch();
      note({ original: before.active, target });
      try {
        if (!(await select(target)).result || (await read())?.active !== target) throw unavailable();
        return await launch();
      } finally {
        pendingRestore = before.active;
        try {
          await select(before.active);
          if ((await read())?.active !== before.active) throw restoreError();
          pendingRestore = undefined;
          note(null);
        } catch { throw restoreError(); }
      }
    }),
  };
}
