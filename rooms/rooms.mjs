// Rooms: a crew that keeps going until the owner says "done". One operation per call in docs/ROOM.md.
import { draft, amend, linkCards, report } from './plan.mjs';
import { createKeepAwake } from './awake.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mask } from '../chief/safety.mjs';
import { Failure } from '../gateway/errors.mjs';
import { readFile as readRoomFile } from './files.mjs';
import { boardText, COLUMNS, MAX_OPEN, newCard, openCards, orderBefore, sameWish, takenBack } from './board.mjs';
import { expired, createBudget, NAMES, STOP_AT } from './budget.mjs';
import { detectCheck, validCheck } from './proof.mjs';
import { createSkills } from './skills.mjs';
import { createRemote, createSeats, PLACE_CAPS, PLACES } from './places.mjs';
import { createRounds, Stopped } from './rounds.mjs';
import { createRoomStore, maskDeep, readJson, writePrivate } from './store.mjs';

const GIB = 1024 ** 3;
const HARNESSES = ['claude', 'codex', 'antigravity'];
const NO_AGY_WORK = 'Antigravity has no way to switch its tools off, so in a room it only advises and scouts.';
const PUSH_YES = /^\s*(yes,? ?push|push,? ?yes)\s*[.!]?\s*$/i;
const TAKE = /^\s*take it anyway\s*[.!]?\s*$/i;
const LEAVE = /^\s*leave it\s*[.!]?\s*$/i;
const ADD_AGAIN = /^\s*add it again\s*[.!]?\s*$/i;
const READING = 'Reading what you wrote';
const TESTS_YES = /^\s*accept (the )?tests\s*[.!]?\s*$/i;
const TESTS_NO = /^\s*keep my tests\s*[.!]?\s*$/i;
export const CODEX_READS = 'Codex can read other files on this Mac.';
const USE_IT = /^\s*(yes,? )?use it\s*[.!]?\s*$/i;
const DROP_CHECK = /^\s*drop the check\s*[.!]?\s*$/i;
const DELETE_YES = /^\s*delete them\s*[.!]?\s*$/i;
const DELETE_NO = /^\s*keep them\s*[.!]?\s*$/i;
const PUSH_NO = /^\s*(no,? ?push|push,? ?no)\s*[.!]?\s*$/i;
const ROLES = ['lead', 'advisor', 'scout', 'worker', 'customer'];
const COLLECTIONS = ['tasks', 'ideas', 'results', 'reused'];
const SAYS_NOW = /\b(now|first|stop)\b/i;
const JOBS = { customer: 'Try the result', lead: 'Plan and judge', advisor: 'Check it and make it cooler', scout: 'Look for code and ideas', worker: 'Build' };

const hash = (s, n = 16) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, n);
const no = (message, status = 400) => {
  throw new Failure(status, message);
};
const textOf = (v, max, what, optional) => {
  if (optional && (v === undefined || v === '')) return '';
  if (typeof v !== 'string' || !v.trim() || v.length > max) no(`${what} is missing or longer than ${max} characters.`);
  return v.trim();
};
const requestIdOf = (v) => (typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v) ? v : no('The requestId is missing or not usable.'));
const lines = (v, max, len, what) => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > max) no(`${what} takes at most ${max} lines.`);
  return v.map((x) => textOf(x, len, what));
};

function rulesOf(v = {}, saved = {}) {
  if (typeof v !== 'object' || !v) no('The rules are not usable.');
  const newFeatures = v.newFeatures ?? saved.newFeatures ?? 'ask';
  if (!['ask', 'allow'].includes(newFeatures)) no('newFeatures is ask or allow.');
  // The cap for each place (Mac 2, Windows 3, cloud 4) holds as well.
  const maxWorkers = v.maxWorkers ?? saved.maxWorkers ?? 4;
  if (!Number.isInteger(maxWorkers) || maxWorkers < 1 || maxWorkers > 8) no('maxWorkers is 1 to 8.');
  return { skills: lines(v.skills ?? saved.skills, 20, 80, 'Skills'), always: lines(v.always ?? saved.always, 20, 300, 'Always rules'), maxWorkers, newFeatures };
}

/** Models the owner allows to step in when this member's own tool has no account with room. */
function standInOf(m, harnesses, word) {
  if (m.standIn === undefined) return {};
  if (!Array.isArray(m.standIn) || m.standIn.length > 3) no('At most three stand-ins.');
  const list = m.standIn.map((s) => {
    if (!harnesses.includes(s?.harness) || (s.harness === 'antigravity' && !['advisor', 'scout', 'customer'].includes(m.role))) no('That stand-in cannot do this job.');
    return { harness: s.harness, model: word(s.model, /^(?!-)[A-Za-z0-9._:/\[\]-]{1,80}$/, 'model') ?? '' };
  });
  return { standIn: list };
}

function membersOf(list, harnesses) {
  if (!Array.isArray(list) || list.length > 16) no('Say who is in the room.');
  const ids = new Set(['owner', 'system']);
  const out = list.filter((m) => m?.role !== 'owner').map((m, n) => {
    if (!ROLES.includes(m?.role)) no('A member is a lead, advisor, scout, customer or worker.');
    if (m.harness === 'antigravity' && !['advisor', 'scout', 'customer'].includes(m.role)) no(NO_AGY_WORK);
    if (!harnesses.includes(m.harness)) no(`${String(m.harness).slice(0, 20)} cannot run in a room yet. Use ${harnesses.join(' or ')}.`);
    let id = typeof m.id === 'string' && /^[a-z0-9-]{1,24}$/.test(m.id) ? m.id : `${m.role}-${n + 1}`;
    while (ids.has(id)) id = `${id}-${n}`.slice(-40);
    ids.add(id);
    const word = (v, re, what) => (v === undefined || v === '' ? undefined : typeof v === 'string' && re.test(v) ? v : no(`That ${what} is not usable.`));
    const model = word(m.model, /^(?!-)[A-Za-z0-9._:/\[\]-]{1,80}$/, 'model');
    const effort = word(m.effort, /^[a-z]{2,16}$/, 'effort');
    const account = word(m.account, /^[A-Za-z0-9_-]{1,64}$/, 'account');
    const where = m.where ?? 'mac';
    if (![...PLACES, 'auto'].includes(where)) no('Where is mac, windows, cloud or auto.');
    if (m.role !== 'worker' && !['mac', 'auto'].includes(where)) no('The lead, advisors and scout run on the Mac for now.');
    return { id, role: m.role, name: textOf(m.name || id, 60, 'A name'), harness: m.harness, model: model ?? '', ...(effort ? { effort } : {}), ...(account ? { account } : {}), job: textOf(m.job, 300, 'A job', true) || JOBS[m.role], where, ...standInOf(m, harnesses, word) };
  });
  const count = (r) => out.filter((m) => m.role === r).length;
  if (count('lead') !== 1) no('A room has exactly one lead.');
  if (!count('worker')) no('A room needs a worker.');
  if (count('advisor') > 3 || count('scout') > 1) no('At most three advisors and one scout.');
  return out;
}

/**
 * runner: see runner.mjs. git: createRoomGit(). limits / health: the gateway's (get()).
 * projects: {get(projectId) -> {name, path, check?: argv} | null}.
 * places: for workers on the Windows PC or in a cloud; see places.mjs. Without it everything runs on the Mac.
 */
export function createRooms({
  planning = true, dir, runner, git, limits, health, projects, places, accounts, paused, allowCloud = false, notify = () => {}, now = Date.now, log = () => {}, onTrouble = () => {},
  skillsDir, restMs = 10 * 60_000, graceMs = 5 * 60_000, settleMs = 5000, timeouts = {}, caps, snapshotEvery,
  pollMs = 30_000, monitorMs = 60_000, awayMs = 10 * 60_000, remoteMs = 3 * 3600_000, keepAwake, browser, customerMaxMs,
  atOnce = os.totalmem() <= 9 * GIB ? 2 : 3,
}) {
  const root = path.join(dir, 'rooms');
  const rulesFile = path.join(root, 'rules.json');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.chmodSync(root, 0o700);
  const rooms = new Map();
  let closed = false;
  const awake = createKeepAwake({ now, ...(keepAwake || {}) });

  const seats = createSeats({ ...PLACE_CAPS, ...caps });
  const skills = createSkills(skillsDir);
  const remote = createRemote({ places, git, seats, skills, depShas, allowCloud, mayStart, now, log, message, pollMs, awayMs, remoteMs, Stopped });

  const budget = createBudget({ accounts, limits, paused, now });
  const rounds = createRounds({
    runner, git, now, log, settleMs, skills, lane: remote.lane, budget, seats, pollMs, monitorMs, browser, customerMaxMs,
    sleepRoom, restForLimit, askForAccount, broken, intake, parked, depShas, onTrouble,
    timeouts: { thinkMs: 5 * 60_000, workMs: 30 * 60_000, ...timeouts },
    gate, message, project, worktree, roomWorktree, roomTip, tidy,
  });

  // ---- one room ----

  function room(id) {
    const store = createRoomStore(path.join(root, id), { snapshotEvery });
    const R = { id, dir: path.join(root, id), store, busy: new Map(), taskCtl: {}, live: 0, blocked: 0, waiters: [], think: new AbortController(), work: new AbortController(), drive: null, replying: null };
    R.commit = (ops) => {
      if (store.state?.plan) linkCards(store.state, ops, now());
      store.commit(ops, now());
      awake.sync(rooms.values());
      for (const wake of R.waiters.splice(0)) wake();
    };
    return R;
  }

  for (const id of fs.readdirSync(root)) {
    if (!/^[a-f0-9]{10}$/.test(id)) continue;
    try {
      const R = room(id);
      if (!R.store.state) continue;
      rooms.set(id, R);
      // Nobody is busy after a restart.
      R.commit(R.store.state.members.flatMap((m, i) => (m.state === 'idle' ? [] : [['set', ['members', i, 'state'], 'idle'], ['set', ['members', i, 'doing'], null]])));
    } catch (e) {
      log(`room ${id} could not be read (${e.code || e.message})`);
    }
  }
  // Leftover processes are stopped before anything starts again.
  const recovered = Promise.resolve(runner.recover?.()).catch(() => {});
  awake.sync(rooms.values());

  const find = (id) => rooms.get(id) || no('That room is not there.', 404);

  function message(R, from, kind, text, more = {}) {
    const id = `m-${crypto.randomBytes(6).toString('hex')}`;
    return ['msg', { id, at: now(), round: R.store.state.round, from, kind, text: String(text).slice(0, 4000), ...more }];
  }

  // ---- projects and worktrees ----

  async function project(R) {
    const p = await projects.get(R.store.state.projectId);
    if (!p?.path || path.resolve(p.path) !== R.store.state.projectDir) throw new Error('The project is not where it was.');
    return p;
  }

  async function roomTip(R) {
    const { projectDir, startSha } = R.store.state;
    await project(R);
    return git.ensureBranch(projectDir, rounds.branchOf(R), startSha);
  }

  async function worktree(R, name, from) {
    return git.addWorktree(R.store.state.projectDir, rounds.wtDir(R, name), `${rounds.branchOf(R)}-${name}`, from);
  }

  /** Where the lead reads the code: the round's starting point, in a folder of its own. */
  async function roomWorktree(R) {
    const { round, cycle } = R.store.state;
    const wt = await worktree(R, `r${round}-read`, cycle.base);
    R.commit([['set', ['cycle', 'wt', 'read'], wt]]);
    return wt;
  }

  async function tidy(R) {
    const { cycle, projectDir } = R.store.state;
    for (const wt of Object.values(cycle?.wt || {})) {
      // Half-done work is kept on its own branch, so the folder can go without losing anything.
      await git.commitAll(wt, `room ${R.id}: kept for later`).catch(() => {});
      await git.removeWorktree(projectDir, wt).catch(() => {});
    }
  }

  /** The finished results a task builds on. One that failed is skipped for what it built on itself. */
  async function depShas(R, id) {
    const { tasks, cycle } = R.store.state;
    const out = [];
    for (const dep of tasks[id]?.after || []) {
      // Work the owner has taken back is not built on: what it stood on is used instead.
      const card = R.store.state.cards[tasks[dep].card];
      const taken = tasks[dep].card && !['now', 'check', 'next'].includes(card?.column);
      if (taken || !cycle.out[`work:${dep}`]?.value) out.push(...(await depShas(R, dep)));
      else {
        const sha = cycle.win?.[dep]?.sha || (cycle.wt[dep] && (await git.commitAll(cycle.wt[dep], `room ${R.id}: ${tasks[dep].title}`)));
        if (!sha) continue;
        out.push(sha);
        const built = cycle.built?.[id] || [];
        if (!built.includes(dep)) R.commit([['set', ['cycle', 'built', id], [...built, dep]]]);
      }
    }
    return [...new Set(out)];
  }

  // ---- resting ----

  async function strain() {
    const h = (await Promise.resolve(health.get()).catch(() => null)) || {};
    return Number.isFinite(h.diskFree) && h.diskFree < 2 * GIB ? 'Less than 2 GB of disk is free.'
      : Number.isFinite(h.battery) && h.battery < 30 && h.charging !== true ? 'Battery is below 30%.'
        : ['serious', 'critical'].includes(String(h.thermal).toLowerCase()) || h.heat >= 95 ? 'The Mac is hot.'
          : h.memTotal && h.memUsed / h.memTotal >= 0.95 && h.swapUsed >= 4 * GIB ? 'The Mac is nearly out of memory.' : null;
  }

  function sendReport(R) {
    const s = R.store.state;
    const text = report(s);
    R.commit([message(R,'system','report',text),['set',['reportSlot'],Math.floor((now()-s.plan.goAt)/43200000)]]);
    notify({room:R.id,title:s.title,text});
  }

  function sleepRoom(R, why, until, resumeAt, withReport = false) {
    if (R.store.state.state !== 'running') return;
    R.commit([['set', ['state'], 'resting'], ['set', ['restingAt'], now()], ['set', ['restingWhy'], why], ['set', ['restingUntil'], until], ['set', ['resumeAt'], resumeAt ?? null], message(R, 'system', 'system', `Resting: ${why}`)]);
    if (withReport) return sendReport(R);
    notify({ room: R.id, title: R.store.state.title, text: why, ...(resumeAt ? { resumeAt } : {}) });
  }
  function restForLimit(R, seat) {
    sleepRoom(R, `Waiting for a usage limit to reset: ${seat.what}.`, seat.until, seat.until);
  }

  /** Something on this Mac is in the way: stop at once and say what, instead of burning rounds. */
  function broken(R, e) {
    if (R.store.state.state !== 'running') return;
    const what = e.tool ? `${NAMES[e.tool]} can't start on this Mac` : "I can't go on, something on this Mac is in the way";
    const text = `${what}: ${String(e.message).replace(/\s+/g, ' ').slice(0, 200)}. The room is paused; tap resume once it is fixed.`;
    R.commit([['set', ['state'], 'paused'], message(R, 'system', 'question', text)]);
    notify({ room: R.id, title: R.store.state.title, text: what });
  }
  const isMachine = (e) => e.code === 'broken' || /^E[A-Z]{3,}$/.test(e.code || '');

  /** No account can do it and no timer will help. Said once; the round waits as it is. */
  function askForAccount(R, seat) {
    const { tool, label, why } = seat.blocked[0];
    const who = label === 'default login' ? 'the default login' : label;
    // (a chosen or bound account is already named that way)
    const text = why === 'has unknown usage'
      ? `${NAMES[tool]}: I cannot read the usage of ${who}. Reply "use it" to run on it anyway, or add an account.`
      : `${NAMES[tool]} can't work: ${who} ${why}. Add an account or choose who takes over.`;
    const known = R.store.state.messages.some((m) => m.text === text);
    R.commit([['set', ['state'], 'asking'], ['set', ['unknown'], why === 'has unknown usage' ? seat.blocked[0].key : null], ...(known ? [] : [message(R, 'system', 'question', text)])]);
    if (!known) notify({ room: R.id, title: R.store.state.title, text });
  }

  /** Before anything new starts. */
  function endOfDays(R) {
    const s = R.store.state;
    if (!expired(s,now()) || ['finishing','done'].includes(s.state)) return false;
    R.commit([['set',['state'],'finishing'],message(R,'system','system','The planned days are over.')]);
    return true;
  }

  async function gate(R) {
    if (endOfDays(R)) throw new Stopped();
    const why = await strain();
    if (why) {
      sleepRoom(R, why, now() + restMs);
      throw new Stopped();
    }
  }

  /** Why a task must not be started elsewhere just now, or null. The Mac's turns are gated the same way. */
  async function mayStart(R, id) {
    const s = R.store.state;
    const task = s.tasks[id];
    const member = s.members.find((m) => m.id === task.member);
    if (paused?.(member.harness)) return `${NAMES[member.harness]} is paused by you.`;
    if (task.card && !['now', 'check'].includes(s.cards[task.card]?.column)) return 'its card was taken off the table.';
    return strain();
  }

  // ---- the board ----

  /** Running work that has to make room: it is saved, and stays a card. */
  function park(R, keep, why) {
    const s = R.store.state;
    if (s.cycle?.phase !== 'build') return;
    for (const id of s.cycle.tasks) {
      const task = s.tasks[id];
      if (s.cycle.out[`work:${id}`] || (keep && task.card === keep)) continue;
      let card = task.card;
      const ops = [];
      if (!card) {
        const [made, op] = newCard(s, { words: `${task.title}\n${task.brief || ''}`, title: task.title, from: task.member, at: now() });
        card = made;
        ops.push(op, ['set', ['tasks', id, 'card'], card]);
      }
      R.commit([...ops, ['set', ['cycle', 'parked', id], true], ['set', ['cards', card, 'column'], 'parked'], ['set', ['cards', card, 'why'], why], ['set', ['cards', card, 'parkedFor'], keep ?? null]]);
      R.taskCtl[id]?.abort();
    }
  }
  function parked(R, taskId, sha) {
    const task = R.store.state.tasks[taskId];
    R.commit([['set', ['tasks', taskId, 'state'], 'undone'], ['set', ['tasks', taskId, 'doneAt'], now()], ...(task.card && sha ? [['set', ['cards', task.card, 'wip'], sha]] : [])]);
  }

  /** Puts a card in front; what is running is saved and follows it. */
  function doNow(R, id) {
    const s = R.store.state;
    R.commit([['set', ['cards', id, 'order'], Math.min(0, ...Object.values(s.cards).map((c) => c.order)) - 1],
      ...(['now', 'check'].includes(s.cards[id].column) ? [] : [['set', ['cards', id, 'column'], 'next'], ['set', ['cards', id, 'why'], null], ['set', ['cards', id, 'parkedFor'], null]])]);
    if (s.cards[id].column === 'next') park(R, id, `Parked for "${s.cards[id].title}"; it goes on right after.`);
  }

  /**
   * The lead turns what the owner wrote into cards. Returns false when the lead cannot run now; the words
   * stay waiting. If the lead fails, the whole message becomes a card: a wish is never lost.
   */
  async function intake(R) {
    const boss = R.store.state.members.find((m) => m.role === 'lead');
    let done = true;
    while (!closed && R.store.state.state === 'running' && unanswered(R.store.state).length) {
      await rounds.exclusive(R, boss.id, async () => {
        const waiting = unanswered(R.store.state);
        if (!waiting.length) return;
        const upTo = R.store.state.rev;
        const seat = await budget.pick(R, boss);
        if (!seat.ok) return void (done = false);
        await gate(R);
        const signal = R.think.signal;
        let v = null;
        try {
          v = await rounds.ask(R, boss, 'reply', { signal, doing: 'Reading what you wrote', as: seat });
        } catch (e) {
          if (e.code === 'limit') return void (budget.spend(R, seat.account, e.until), (done = false));
          if (e.code === 'unusable') return void budget.block(R, seat.account, e.message); // the next account, on the next go
          if (isMachine(e)) {
            broken(R, e);
            throw new Stopped();
          }
          if (e.code === 'stopped') throw new Stopped();
        }
        const text = waiting.map((m) => m.text).join('\n');
        // Their own words: what the lead made up is replaced by the message itself.
        // Words the lead took from elsewhere never bring back what the owner took off the table.
        const gone = Object.values(R.store.state.cards).filter(takenBack);
        let wishes = v ? v.cards.filter((c) => text.includes(c.words) || !gone.some((g) => sameWish(c.words, g))).map((c) => ({ ...c, words: text.includes(c.words) ? c.words : text })) : [{ words: text }];
        // Whatever the lead makes of it, the goal itself is always on the board.
        if (!wishes.length && !Object.keys(R.store.state.cards).length && waiting.some((m) => m.text === R.store.state.goal)) wishes = [{ words: R.store.state.goal }];
        let board = R.store.state.cards;
        const ops = [];
        const made = [];
        for (const wish of openCards({ cards: board }).length < MAX_OPEN ? wishes : []) {
          const [id, op] = newCard({ cards: board }, { ...wish, at: now(), source: (waiting.find((m) => m.text.includes(wish.words)) || waiting.at(-1)).id });
          board = { ...board, [id]: op[2] };
          made.push(op[2]);
          ops.push(op);
        }
        const added = made.length ? `Added ${made.length} to the board: ${made.map((c) => c.title).join(', ')}. ` : '';
        R.commit([...ops, message(R, boss.id, 'say', `${added}${v?.say || ''}`.trim(), { to: ['owner'], ...(made.length ? { cards: made.map((c) => c.id) } : {}) }), ['set', ['answered'], upTo]]);
        if (v && SAYS_NOW.test(text) && (v.first || (v.now && made.length))) {
          const id = v.first && R.store.state.cards[v.first] ? v.first : made[0]?.id;
          if (id) doNow(R, id);
        }
      });
      if (!done) break;
    }
    return done;
  }

  // ---- driving ----

  async function drive(R) {
    await recovered;
    while (!closed && R.store.state.state === 'running') {
      try {
        if (endOfDays(R)) break;
        await rounds.advance(R);
      } catch (e) {
        if (R.think.signal.aborted) break; // paused, done or shutting down
        if (e instanceof Stopped) continue;
        log(`room ${R.id} stopped: ${e.message}`);
        try {
          if (isMachine(e)) {
            broken(R, e);
            break;
          }
          R.commit([['set', ['state'], 'asking'], message(R, 'system', 'question', `I could not go on: ${mask(e.message).slice(0, 200)}. Write to me or tap resume to try again.`)]);
        } catch {
          R.broken = true; // nothing can be written (disk full): wait for the next tick
        }
        break;
      }
    }
    if (!closed && R.store.state.state === 'finishing') await finish(R);
  }

  function kick(R) {
    if (closed || R.broken) return;
    if (!R.drive && ['running', 'finishing'].includes(R.store.state.state)) {
      R.drive = drive(R).catch((e) => log(`room ${R.id}: ${e.message}`)).finally(() => {
        R.drive = null;
        // Paused and resumed while the old loop was still winding down.
        if (R.store.state.state === 'running' && !R.think.signal.aborted) setImmediate(() => kick(R));
      });
    }
    reply(R);
  }

  // The exact words that answer a question are not wishes.
  const unanswered = (s) => s.messages.filter((m) => m.from === 'owner' && m.rev > s.answered && ![PUSH_YES, PUSH_NO, USE_IT, DROP_CHECK, DELETE_YES, DELETE_NO, TESTS_YES, TESTS_NO, ADD_AGAIN].some((re) => re.test(m.text)) && (!m.to || m.to.includes(s.members.find((x) => x.role === 'lead').id)));

  /** So nobody looks asleep while the lead is still getting to it. */
  function reading(R) {
    const s = R.store.state;
    const i = s.members.findIndex((m) => m.role === 'lead');
    if (s.state === 'running' && s.members[i].state === 'idle' && unanswered(s).length) R.commit([['set', ['members', i, 'state'], 'thinking'], ['set', ['members', i, 'doing'], READING]]);
  }
  function doneReading(R) {
    const s = R.store.state;
    const i = s.members.findIndex((m) => m.role === 'lead');
    if (s.members[i].doing === READING) R.commit([['set', ['members', i, 'state'], 'idle'], ['set', ['members', i, 'doing'], null]]);
  }

  /** The lead hears the owner at once, or as soon as its own turn is over. */
  function reply(R) {
    if (R.store.state.phase === 'planning' || R.replying || R.store.state.state !== 'running' || !unanswered(R.store.state).length) return;
    reading(R);
    R.replying = (async () => {
      await recovered;
      await intake(R);
    })().catch((e) => e instanceof Stopped || log(`room ${R.id}: ${e.message}`)).finally(() => {
      R.replying = null;
      try {
        doneReading(R); // could not get to it after all
      } catch {} // a full disk is reported by the round itself
    });
  }

  /** "We are done": running workers may finish, then the summary. Unchecked work is never merged. */
  async function finish(R) {
    const lead = R.store.state.members.find((m) => m.role === 'lead');
    const ctl = (R.summing = new AbortController());
    let text = null;
    await rounds.exclusive(R, lead.id, async () => {
      try {
        if (expired(R.store.state,now())) return;
        const seat = await budget.pick(R, lead);
        if (!seat.ok) return;
        text = (await rounds.ask(R, lead, 'summary', { signal: ctl.signal, doing: 'Writing the summary', as: seat })).say;
      } catch (e) {
        if (e.code === 'stopped') throw new Stopped();
      }
    }).catch((e) => {
      if (!(e instanceof Stopped)) throw e;
    });
    if (closed) return;
    const s = R.store.state;
    const kept = Object.values(s.results);
    const elsewhere = remote.abandon(R);
    text ||= kept.length ? `Done. Kept: ${kept.map((r) => r.title).join('; ')}` : 'Done. Nothing was kept.';
    const left = openCards(s);
    if (left.length) text += `\nStill open on the board: ${left.map((c) => c.title).join('; ')}.`;
    const unchecked = Object.values(s.tasks).filter((t) => ['checking', 'running'].includes(t.state));
    // Finished but never checked: it is not merged by itself, and the owner is told where it is.
    const waiting = [];
    for (const t of unchecked.filter((x) => x.state === 'checking')) {
      const win = s.cycle?.win?.[t.id];
      const wt = s.cycle?.wt?.[t.id];
      const sha = win?.sha || (wt && (await git.commitAll(wt, `room ${R.id}: ${t.title}`).catch(() => null)));
      if (sha) waiting.push({ id: t.id, title: t.title, card: t.card ?? null, sha, branch: win?.branch || wt.branch });
    }
    await tidy(R);
    R.commit([
      ...unchecked.map((t) => ['set', ['tasks', t.id, 'state'], 'undone']),
      message(R, lead.id, 'result', `${text}\nThe checked work is on ${rounds.branchOf(R)}.${unchecked.length > waiting.length ? ' Unfinished work was not merged.' : ''}${elsewhere.length ? ` Still elsewhere: ${elsewhere.join(', ')}.` : ''}`),
      ...(waiting.length ? [message(R, 'system', 'question', `Finished but not checked, so not in ${rounds.branchOf(R)}: ${waiting.map((w) => `"${w.title}" on ${w.branch}`).join('; ')}. Reply "take it anyway" or "leave it".`)] : []),
      ...waiting.filter((w) => s.cards[w.card]).map((w) => ['set', ['cards', w.card, 'why'], `Finished but not checked, on ${w.branch}.`]),
      ['set', ['unchecked'], waiting.length ? waiting : null],
      ['set', ['cycle'], null], ['set', ['state'], 'done'],
    ]);
  }

  /** The owner's word on finished, unchecked work. The task branches stay either way. */
  async function settle(R, take) {
    const s = R.store.state;
    const waiting = s.unchecked || [];
    if (!waiting.length) no('Nothing is waiting to be taken.', 409);
    if (!take) return R.commit([['set', ['unchecked'], null], message(R, 'system', 'system', `Left as it is: ${waiting.map((w) => w.branch).join(', ')}.`)]);
    await project(R);
    const branch = rounds.branchOf(R);
    const from = await git.tip(s.projectDir, branch);
    const wt = await worktree(R, `taken-${waiting.length}-${from.slice(0, 6)}`, from);
    const taken = [];
    for (const w of waiting) if (await git.merge(wt, w.sha)) taken.push(w);
    const sha = await git.headOf(wt);
    const moved = await git.advance(s.projectDir, branch, sha, from);
    await git.removeWorktree(s.projectDir, wt).catch(() => {});
    if (!moved) no(`${branch} is checked out or was changed, so nothing was moved.`, 409);
    const left = waiting.filter((w) => !taken.includes(w));
    R.commit([
      ...taken.flatMap((w) => [['set', ['tasks', w.id, 'state'], 'done'], ...(s.cards[w.card] ? [['set', ['cards', w.card, 'column'], 'done'], ['set', ['cards', w.card, 'proof'], 'Taken unchecked, on your word.'], ['set', ['cards', w.card, 'why'], null], ['set', ['cards', w.card, 'doneAt'], now()]] : [])]),
      ['set', ['unchecked'], left.length ? left : null],
      message(R, 'system', 'result', `Taken, unchecked: ${taken.map((w) => w.title).join(', ') || 'nothing'} is now on ${branch}.${left.length ? ` These clash and stay on their own branch: ${left.map((w) => w.branch).join(', ')}.` : ''}`),
    ]);
  }

  function stop(R) {
    R.think.abort();
    R.work.abort();
    R.summing?.abort();
  }
  const fresh = (R) => {
    R.think = new AbortController();
    R.work = new AbortController();
  };

  // ---- what the apps see ----

  const readFile = (R) => path.join(R.dir, 'read.json');
  function view(R) {
    const s = R.store.state;
    const seen = readJson(readFile(R))?.rev || 0;
    return {
      id: s.id, title: s.title, goal: s.goal, style: s.style, project: s.project, projectId: s.projectId,
      state: s.state === 'running' ? s.phase || 'running' : s.state, round: s.round, startedAt: s.startedAt, updatedAt: s.updatedAt,
      ...(s.state === 'resting' && s.restingWhy ? { restingWhy: s.restingWhy } : {}),
      ...(s.state === 'resting' && s.resumeAt ? { resumeAt: s.resumeAt } : {}),
      keepAwake: awake.statusFor(s),
      budget: {
        usedPercent: Math.max(0, ...(s.accounts || []).flatMap((a) => a.windows.map((w) => w.used))),
        stopAt: s.stopAt, accounts: s.accounts || [],
      },
      members: s.members.map(({ doing, asked, ...m }) => ({ ...(asked === 'auto' ? { auto: true } : {}), ...m, ...(doing ? { doing } : {}) })),
      rules: s.rules,
      push: !!s.push,
      useAllAccounts: !!s.useAllAccounts,
      allowCodexWorkers: !!s.allowCodexWorkers,
      check: s.check?.command ?? null,
      ...(s.unchecked ? { unchecked: s.unchecked.map(({ title, branch }) => ({ title, branch })) } : {}),
      counts: {
        ideas: Object.values(s.ideas).filter((i) => i.state === 'new').length,
        results: Object.keys(s.results).length,
        unread: s.messages.filter((m) => m.rev > seen && m.from !== 'owner').length,
      },
    };
  }
  const item = ({ rev, brief, ...x }) => x;

  const api = {
    async list() {
      return { rooms: [...rooms.values()].sort((a, b) => b.store.state.startedAt - a.store.state.startedAt).map(view) };
    },

    async create(body = {}) {
      const requestId = requestIdOf(body.requestId);
      const id = hash(requestId, 10);
      const digest = hash(JSON.stringify([body.title, body.goal, body.style, body.projectId, body.members, body.rules, body.push, body.pushRepo, body.stopAt, body.check, body.allowUnknown, body.useAllAccounts, body.allowCodexWorkers, ...(body.days === undefined ? [] : [body.days])]), 32);
      const again = () => {
        const R = rooms.get(id);
        if (!R) return null;
        if (R.store.state.digest !== digest) no('That requestId was used for something else.', 409);
        return { room: view(R) };
      };
      if (again()) return again();
      const saved = readJson(rulesFile) || {};
      const rules = rulesOf(body.rules, saved.rules);
      // "Always" rules hold in every room.
      rules.always = [...new Set([...(saved.rules?.always || []), ...rules.always])].slice(0, 20);
      rules.skills = [...new Set([...(saved.rules?.skills || []), ...rules.skills])].slice(0, 20);
      const members = membersOf(body.members ?? saved.members, runner.harnesses || HARNESSES);
      const configured = [...members];
      if (planning && !members.some(m=>m.role==='customer')) {
        const boss = members.find(m=>m.role==='lead');
        let id = 'customer';
        while (members.some(m=>m.id===id)) id += '-1';
        members.push({id, role:'customer', name:'Customer', job:JOBS.customer, harness:boss.harness, model:boss.model, where:'mac', ...(boss.account ? {account:boss.account} : {})});
      }
      if (members.some((m) => m.role === 'worker' && [m, ...(m.standIn || [])].some((x) => x.harness === 'codex'))) {
        if (body.allowCodexWorkers !== true) no(`${CODEX_READS} Allow it for this room to use a Codex worker.`, 409);
        if (body.push) no(`${CODEX_READS} So a room with a Codex worker cannot push.`, 409);
      }
      const title = textOf(body.title, 100, 'The title');
      const goal = textOf(body.goal, 4000, 'The goal');
      const style = textOf(body.style, 1000, 'The style', true);
      const p = await projects.get(String(body.projectId ?? ''));
      if (!p?.path) no('That project is not on this Mac.', 404);
      let startSha;
      try {
        startSha = await git.head(p.path);
      } catch {
        no('That project needs a git repository with at least one commit.', 409);
      }
      // `push: true` or `push: {repo}` is the owner's yes. A remote not known to be private, and not
      // named, is asked about in the chat; until then everybody works on the Mac.
      const repoNamed = body.pushRepo ?? body.push?.repo;
      const wanted = !body.push ? null : typeof repoNamed === 'string' && repoNamed ? { repo: repoNamed } : body.push === true ? {} : null;
      const consent = planning ? null : await remote.consent(String(body.projectId), wanted);
      const push = consent?.repo ? consent : null;
      const pushAsk = consent?.ask || null;
      const elsewhere = members.filter((m) => ['windows', 'cloud'].includes(m.where));
      const spots = members.some((m) => m.where !== 'mac') ? await remote.survey(String(body.projectId)) : [];
      for (const m of elsewhere) {
        const spot = spots.find((x) => x.place === m.where);
        if (!spot.agents.includes(m.harness)) no(spot.notes?.[m.harness] || spot.why || `${m.harness} is not ready on ${m.where}.`, 409);
        if (!push && !pushAsk) no(consent?.why || `${m.name} works on ${m.where}, so this room must be allowed to push its own branches.`, 409);
      }
      // "auto" is answered with the place chosen now; each task may still be placed again.
      const placeOf = (m) => {
        if (m.where !== 'auto') return m.where;
        if (m.role !== 'worker' || !push) return 'mac';
        return ['cloud', 'windows'].find((p) => spots.find((x) => x.place === p).agents.includes(m.harness)) || 'mac';
      };
      if (body.check !== undefined && body.check !== null && !validCheck(body.check)) no('The check is a test command, one word per item.');
      const own = body.check === null ? null : body.check || p.check;
      const found = own === undefined ? detectCheck(p.path) : null;
      const check = own ? { command: own, source: body.check ? 'owner' : 'project' } : found ? { command: found, source: 'detected' } : null;
      const stopAt = body.stopAt ?? STOP_AT;
      if (!Number.isInteger(stopAt) || stopAt < 90 || stopAt > 99) no('stopAt is 90 to 99.');
      if (again()) return again(); // two taps at once
      const R = room(id);
      const at = now();
      R.store.init({
        ...(planning ? { plan: draft(goal, members.find(m => m.role === 'lead').id, at, body.days) } : {}),
        id, title, goal, style, projectId: String(body.projectId), project: String(p.name).slice(0, 60), projectDir: path.resolve(p.path), startSha,
        digest, push, pushAsk, check, state: 'setup', round: 0, startedAt: at, updatedAt: at, stopAt, spent: {}, accounts: [], cards: {}, noGain: 0, answered: 0, cycle: null, rules, blocked: {}, bound: {}, heldTests: {}, okTests: {},
        // Asked once at setup: "Use all my accounts for this room". Off unless the owner says so.
        useAllAccounts: body.useAllAccounts === true,
        // The owner's yes to: Codex can read other files on this Mac.
        allowCodexWorkers: body.allowCodexWorkers === true,
        // Accounts whose usage may be unreadable and still be used, by "tool:label" or "tool:id".
        allowed: Object.fromEntries(lines(body.allowUnknown, 12, 80, 'allowUnknown').map((k) => [k, true])),
        members: [...members.map((m) => ({ ...m, asked: m.where, where: placeOf(m), state: 'idle' })), { id: 'owner', role: 'owner', name: 'You', harness: '', model: '', job: 'Says when we are done', state: 'idle' }],
        messages: [], tasks: {}, ideas: {}, results: {}, reused: {}, seen: {}, files: {},
      }, at);
      rooms.set(id, R);
      const missing = skills.missing(rules.skills);
      R.commit([
        message(R, 'system', 'system', check ? `Each round is checked with "${check.command.join(' ')}". Change it or turn it off if that is wrong.`
          : 'This project has no test I can run, so rounds are judged by opinion only.'),
        ...(missing.length ? [message(R, 'system', 'system', `No such skill here, so it is left out: ${missing.join(', ')}.`)] : []),
        ...(pushAsk ? [message(R, 'system', 'question', `May this room push its own crew/room-… branches to ${pushAsk}? It is not known to be private. Reply "yes push" or "no push". Until then everybody works on the Mac.`)] : []),
      ]);
      writePrivate(rulesFile, JSON.stringify(maskDeep({ rules: saved.rules || rulesOf(), members: configured })));
      return { room: view(R) };
    },

    /** For setup: where members can run for this project, with the reason where they cannot. */
    async places(projectId) {
      const info = await remote.remoteOf(String(projectId));
      return { places: await remote.survey(String(projectId)), push: info ? { repo: info.repo, private: info.private === true } : null };
    },

    /** {add:{words}} | {id, move:{column, before?}} | {id, now:true} | {id, words} | {id, remove:true}, each with requestId. */
    async card(id, body = {}) {
      const R = find(id);
      const requestId = requestIdOf(body.requestId);
      const s = R.store.state;
      const digest = hash(JSON.stringify([body.add, body.id, body.move, body.now, body.words, body.remove]), 32);
      if (Object.hasOwn(s.seen, requestId)) return s.seen[requestId] === digest ? { ok: true } : no('That requestId was used for something else.', 409);
      if (s.state === 'done') no('This room is done.', 409);
      const note = ['set', ['seen', requestId], digest];
      if (body.add) {
        if (openCards(s).length >= MAX_OPEN) no('The board is full.', 409);
        const [made, op] = newCard(s, { words: textOf(body.add.words, 2000, 'The card'), at: now() });
        R.commit([op, note, ...(s.state === 'asking' ? [['set', ['state'], 'running'], ['set', ['noGain'], 0]] : [])]);
        kick(R);
        return { ok: true, id: made };
      }
      const card = typeof body.id === 'string' && Object.hasOwn(s.cards, body.id) && s.cards[body.id].column !== 'removed' ? s.cards[body.id] : no('That card is not there.', 404);
      const running = ['now', 'check'].includes(card.column);
      const stopWork = () => card.taskIds.forEach((t) => {
        if (s.cycle?.phase !== 'build' || !s.cycle.tasks?.includes(t) || s.cycle.out[`work:${t}`]) return;
        R.commit([['set', ['cycle', 'parked', t], true]]);
        R.taskCtl[t]?.abort();
      });
      if (body.remove === true) {
        stopWork();
        R.commit([['set', ['cards', card.id, 'column'], 'removed'], ['set', ['cards', card.id, 'wip'], null], note]);
      } else if (body.now === true) {
        R.commit([note]);
        doNow(R, card.id);
      } else if (body.words !== undefined) {
        const words = textOf(body.words, 2000, 'The card');
        R.commit([['set', ['cards', card.id, 'words'], words], ['set', ['cards', card.id, 'title'], words.replace(/\s+/g, ' ').slice(0, 120)], note]);
      } else if (body.move) {
        const { column, before } = body.move;
        if (!COLUMNS.includes(column)) no('There is no such column.');
        if (column === 'check' || (column === 'now' && !running)) {
          if (column === 'check') no('Cards get to Check by being worked on.', 409);
          R.commit([note]);
          doNow(R, card.id);
          return { ok: true };
        }
        const ops = [['set', ['cards', card.id, 'order'], orderBefore(s, card.id, before)], note];
        if (column !== card.column && !(column === 'now' && running)) {
          if (running) stopWork();
          ops.push(['set', ['cards', card.id, 'column'], column], ['set', ['cards', card.id, 'parkedFor'], null], ['set', ['cards', card.id, 'tries'], 0],
            ['set', ['cards', card.id, 'why'], column === 'parked' ? 'You parked it.' : null],
            ['set', ['cards', card.id, 'proof'], column === 'done' ? 'You marked it done.' : null], ['set', ['cards', card.id, 'doneAt'], column === 'done' ? now() : null]);
        }
        R.commit(ops);
      } else no('Say what to do with the card.');
      kick(R);
      return { ok: true };
    },

    /** The owner changes what proves a round, or turns it off with null. */
    async setCheck(id, body = {}) {
      const R = find(id);
      if (body.check !== null && !validCheck(body.check)) no('The check is a test command, one word per item, or null.');
      R.commit([['set', ['check'], body.check ? { command: body.check, source: 'owner' } : null]]);
      return { room: view(R) };
    },

    /** A file the room itself made, by the ref it handed out: {body, type, name}. */
    async file(id, ref) {
      const R = find(id);
      const file = typeof ref === 'string' && Object.hasOwn(R.store.state.files, ref) ? readRoomFile(R.dir, ref) : null;
      return file || no('That file is not there.', 404);
    },

    async read(id, { since, wait = 0, signal } = {}) {
      const R = find(id);
      const from = Number(since) || 0;
      // A number from a newer state than ours (after a restore) means: send everything.
      const known = from > R.store.state.rev ? 0 : from;
      const ms = Math.min(25, Math.max(0, Number(wait) || 0)) * 1000;
      if (ms && known && R.store.state.rev === known && !signal?.aborted && !closed) {
        await new Promise((resolve) => {
          const done = () => (clearTimeout(timer), signal?.removeEventListener('abort', done), resolve());
          const timer = setTimeout(done, ms);
          R.waiters.push(done);
          signal?.addEventListener('abort', done);
        });
      }
      const s = R.store.state;
      const newer = (list) => list.filter((x) => x.rev > known);
      const out = {
        ...(s.plan ? { plan: structuredClone(s.plan), sinceYouLeft: {
          text: report(s), reports: s.messages.filter(m => m.kind === 'report').map(item),
        } } : {}),
        rev: String(s.rev), room: view(R), messages: newer(s.messages).map(item),
        ...Object.fromEntries(COLLECTIONS.map((k) => [k, newer(Object.values(s[k])).map(item)])),
        // Always the whole board; a removed card is told once to whoever asks "since".
        cards: openCards(s).concat(Object.values(s.cards).filter((c) => c.column === 'done').sort((a, b) => a.doneAt - b.doneAt),
          known ? Object.values(s.cards).filter((c) => c.column === 'removed' && c.rev > known) : [])
          .map(({ rev, wip, tries, parkedFor, idea, ...c }) => c),
      };
      if (!signal?.aborted && (readJson(readFile(R))?.rev || 0) < s.rev) writePrivate(readFile(R), JSON.stringify({ rev: s.rev }));
      return out;
    },

    async say(id, body = {}) {
      const R = find(id);
      const requestId = requestIdOf(body.requestId);
      const text = textOf(body.text, 4000, 'What you say');
      const s = R.store.state;
      const to = body.to === undefined ? undefined : Array.isArray(body.to) && body.to.every((t) => s.members.some((m) => m.id === t)) ? body.to : no('There is no such member.');
      const digest = hash(JSON.stringify([text, to]), 32);
      if (Object.hasOwn(s.seen, requestId)) return s.seen[requestId] === digest ? { ok: true } : no('That requestId was used for something else.', 409);
      if (s.state === 'done' && s.unchecked && (TAKE.test(text) || LEAVE.test(text))) {
        R.commit([message(R, 'owner', 'say', text), ['set', ['seen', requestId], digest]]);
        await settle(R, TAKE.test(text));
        return { ok: true };
      }
      if (s.state === 'done') no('This room is done.', 409);
      const ops = [message(R, 'owner', 'say', text, to ? { to } : {}), ['set', ['seen', requestId], digest]];
      const keys = Object.keys(s.seen);
      if (keys.length >= 500) ops.push(['set', ['seen', keys[0]], null]);
      // Only these exact words answer the question about pushing.
      if (s.pushAsk && PUSH_YES.test(text)) ops.push(['set', ['push'], { repo: s.pushAsk, named: true }], ['set', ['pushAsk'], null], message(R, 'system', 'system', `Agreed: this room may push its own branches to ${s.pushAsk}.`));
      else if (s.pushAsk && PUSH_NO.test(text)) ops.push(['set', ['pushAsk'], null], message(R, 'system', 'system', 'Nothing will be pushed. Everybody works on the Mac.'));
      if (s.state === 'resting' && s.polishRest) {
        fresh(R);
        ops.push(['set',['state'],'running'],['set',['phase'],null],['set',['polishRest'],null],['set',['restingAt'],null],['set',['restingUntil'],null]);
      }
      if (s.state === 'ready') {
        const plan = draft(s.goal, s.plan.nodes.goal.owner, now(), s.plan.days);
        plan.nodes = Object.fromEntries(Object.entries(s.plan.nodes).filter(([id,n])=>id==='goal' || n.kind==='skill' || n.by==='owner'));
        ops.push(['set',['priorPlan'],s.plan]);
        ops.push(['set', ['plan'], plan], ['set', ['state'], 'running']);
      }
      if (s.state === 'asking') ops.push(['set', ['state'], 'running'], ['set', ['noGain'], 0]);
      // An account that could not work may be swapped now that the owner has had a say.
      for (const [slot, key] of Object.entries(s.bound || {})) if (s.blocked?.[key]) ops.push(['set', ['bound', slot], null]);
      ops.push(['set', ['blocked'], {}]); // the owner may have fixed an account
      // Exact words only: each of these allows something.
      if (s.unknown && USE_IT.test(text)) ops.push(['set', ['allowed', s.unknown], true], ['set', ['unknown'], null]);
      if (DROP_CHECK.test(text) && s.check) ops.push(['set', ['check'], null]);
      if (s.cycle?.check?.removed?.length && (DELETE_YES.test(text) || DELETE_NO.test(text))) ops.push(['set', ['cycle', 'deletes'], DELETE_YES.test(text)]);
      // The answer for what was held back: take it up again with those tests, or leave it.
      if (TESTS_YES.test(text) || TESTS_NO.test(text)) {
        const front = Math.min(0, ...Object.values(s.cards).map((c) => c.order));
        Object.entries(s.heldTests || {}).forEach(([card, held], n) => {
          ops.push(['set', ['heldTests', card], null]);
          if (s.cards[card]?.column !== 'parked') return;
          if (TESTS_YES.test(text)) ops.push(['set', ['okTests', card], { card, sha: held.sha, files: held.files }], ['set', ['cards', card, 'column'], 'next'], ['set', ['cards', card, 'order'], front - 9 + n], ['set', ['cards', card, 'why'], null]);
          else ops.push(['set', ['cards', card, 'why'], 'You kept your tests.'], ['set', ['cards', card, 'wip'], null]);
        });
      }
      if (s.askAgain && ADD_AGAIN.test(text)) ops.push(newCard(s, { ...s.askAgain, title: s.askAgain.title ?? undefined, at: now() })[1], ['set', ['askAgain'], null]);
      R.commit(ops);
      kick(R);
      return { ok: true };
    },

    async idea(id, body = {}) {
      const R = find(id);
      const { idea, answer } = body;
      const s = R.store.state;
      if (typeof idea !== 'string' || !Object.hasOwn(s.ideas, idea)) no('That idea is not there.', 404);
      if (!['yes', 'later', 'no'].includes(answer)) no('The answer is yes, later or no.');
      if (s.state === 'done') no('This room is done.', 409);
      if (s.ideas[idea].state === answer) return { ok: true };
      // A yes is a wish like any other: it goes on the board.
      const card = answer === 'yes' && !Object.values(s.cards).some((c) => c.idea === idea && c.column !== 'removed')
        ? newCard(s, { words: `${s.ideas[idea].title}: ${s.ideas[idea].why}`, title: s.ideas[idea].title, from: s.ideas[idea].from, at: now() })[1] : null;
      if (card) card[2].idea = idea;
      // A yes taken back parks its card, and stops what runs for it.
      const withdrawn = answer !== 'yes' && Object.values(s.cards).find((c) => c.idea === idea && !['done', 'removed', 'parked'].includes(c.column));
      if (withdrawn) {
        for (const t of withdrawn.taskIds) if (s.cycle?.tasks?.includes(t) && !s.cycle.out[`work:${t}`]) (R.commit([['set', ['cycle', 'parked', t], true]]), R.taskCtl[t]?.abort());
        R.commit([['set', ['cards', withdrawn.id, 'column'], 'parked'], ['set', ['cards', withdrawn.id, 'why'], 'You took your yes back.']]);
      }
      R.commit([['set', ['ideas', idea, 'state'], answer], ...(card ? [card] : []), ...(answer === 'yes' && s.state === 'asking' ? [['set', ['state'], 'running'], ['set', ['noGain'], 0]] : [])]);
      kick(R);
      return { ok: true };
    },

    async plan(id, body = {}) {
      const R = find(id);
      const s = R.store.state;
      if (!s.plan || ['finishing','done'].includes(s.state)) no('No editable plan.', 409);
      R.commit([['set', ['plan'], amend(s.plan, body)]]);
      return api.read(id);
    },

    async go(id, { rev } = {}) {
      const R = find(id);
      const s = R.store.state;
      if (s.state !== 'ready' || s.plan?.state !== 'ready' || rev !== s.plan.rev) no('Read the current plan first.', 409);
      if ([...rooms.values()].filter(o => ['running','finishing'].includes(o.store.state.state)).length >= atOnce) no('Pause another room first.', 409);
      const plan = { ...structuredClone(s.plan), state: 'go', goAt: now(), goRev: rev };
      for (const q of Object.values(plan.questions)) q.answer ??= q.suggest;
      const [, card] = newCard(s, { words: s.goal, at: now() });
      card[2].node = 'goal';
      fresh(R);
      R.commit([['set', ['plan'], plan], card, ['set', ['answered'], s.rev], ['set', ['phase'], null], ['set', ['state'], 'running']]);
      kick(R);
      return { room: view(R), plan: structuredClone(s.plan) };
    },

    async control(id, body = {}) {
      const R = find(id);
      const { state } = R.store.state;
      const cannot = () => no(`The room is ${state}, so that does nothing.`, 409);
      if (body.do === 'take' || body.do === 'leave') {
        if (state !== 'done') cannot();
        await settle(R, body.do === 'take');
        return { room: view(R) };
      }
      if (body.do === 'start' || body.do === 'resume') {
        if (state === 'running') return { room: view(R) };
        if (body.do === 'start' ? state !== 'setup' : !['paused', 'resting', 'asking', 'failed'].includes(state)) cannot();
        // Every agent is a program of its own: more rooms than this and the Mac swaps.
        const busy = [...rooms.values()].filter((o) => o !== R && ['running', 'finishing'].includes(o.store.state.state));
        if (busy.length >= atOnce) no(`${busy.map((o) => `"${o.store.state.title}"`).join(' and ')} ${busy.length > 1 ? 'are' : 'is'} already running. This Mac can run ${atOnce} room${atOnce > 1 ? 's' : ''} at once, so pause one first.`, 409);
        fresh(R);
        // The goal is the owner's first wish: it goes on the board like anything else they say.
        const first = state === 'setup' ? [message(R, 'owner', 'say', R.store.state.goal)] : [];
        R.commit([...first, ...(R.store.state.polishRest ? [['set',['polishRest'],null]] : []), ...(state === 'setup' && R.store.state.plan ? [['set', ['phase'], 'planning']] : []), ['set', ['state'], 'running'], ['set', ['restingAt'], null], ['set', ['restingWhy'], null], ['set', ['noGain'], 0], ['set', ['blocked'], {}]]); // resting is checked again before anything starts
      } else if (body.do === 'pause') {
        if (state === 'paused') return { room: view(R) };
        if (!['running', 'resting', 'asking'].includes(state)) cannot();
        R.commit([['set', ['state'], 'paused']]);
        stop(R);
      } else if (body.do === 'done') {
        if (state === 'done' || state === 'finishing') return { room: view(R) };
        R.commit([['set', ['state'], 'finishing'], message(R, 'system', 'system', 'The owner says we are done.')]);
        R.think.abort();
        const work = R.work;
        const timer = setTimeout(() => work.abort(), graceMs);
        timer.unref?.();
      } else no('That is start, pause, resume or done.');
      kick(R);
      return { room: view(R) };
    },

    async rules() {
      const saved = readJson(rulesFile) || {};
      return { rules: saved.rules || rulesOf(), members: saved.members || [] };
    },

    async saveRules(body = {}) {
      const saved = await api.rules();
      const next = {
        rules: body.rules === undefined ? saved.rules : rulesOf(body.rules, saved.rules),
        members: !body.members?.length ? saved.members : membersOf(body.members, runner.harnesses || HARNESSES),
      };
      writePrivate(rulesFile, JSON.stringify(maskDeep(next)));
      return maskDeep(next);
    },

    /** Call this every minute or so, and once after start: it wakes resting rooms and carries on after a restart. */
    async tick() {
      for (const R of rooms.values()) {
        const s = R.store.state;
        if (s.plan?.state === 'go' && !['done','finishing'].includes(s.state) &&
            Math.floor((now()-s.plan.goAt)/43200000) > (s.reportSlot || 0)) sendReport(R);
        endOfDays(R);
        if (s.state === 'resting' && now() >= s.restingUntil) {
          let why = await strain();
          let until = now() + restMs;
          let resumeAt = null;
          if (!why && s.resumeAt) {
            // Read the limits again. Still nothing with room: the timer moves on.
            await budget.refresh(R);
            const waiting = Object.values(budget.spentOf(R));
            const stuck = R.store.state.members.filter((m) => m.waitingUntil);
            const seats = await Promise.all(stuck.map((m) => budget.pick(R, m)));
            if (waiting.length && seats.length && seats.every((x) => !x.ok)) {
              resumeAt = until = Math.min(...seats.map((x) => x.until));
              why = `Waiting for a usage limit to reset: ${seats[0].what}.`;
            }
          }
          if (R.store.state.state !== 'resting') continue;
          if (why) R.commit([['set', ['restingWhy'], why], ['set', ['restingUntil'], until], ['set', ['resumeAt'], resumeAt]]);
          else {
            fresh(R);
            R.commit([['set', ['state'], 'running'], ['set', ['restingAt'], null], ['set', ['restingWhy'], null], ['set', ['resumeAt'], null], message(R, 'system', 'system', 'Going on again.')]);
            notify({ room: R.id, title: s.title, text: 'Going on again.' });
          }
        }
        awake.sync(rooms.values());
        R.broken = false;
        kick(R);
      }
    },

    /** Shutting down: stops every run without changing what the rooms are doing. */
    async close() {
      closed = true;
      awake.close();
      for (const R of rooms.values()) {
        stop(R);
        for (const wake of R.waiters.splice(0)) wake();
      }
      await Promise.all([...rooms.values()].flatMap((R) => [R.drive, R.replying]));
    },
  };
  return api;
}
