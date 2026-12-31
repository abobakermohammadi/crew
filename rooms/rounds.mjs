// The round: scout -> plan -> advice -> build -> check -> judge -> keep or undo -> next round.
// Every step writes its outcome before the next one starts, so a restart repeats only the step that was cut off.
import { roomSkill, SKILLS_LIMIT } from './skills.mjs';
import { outline, addNode, revise, requiresOwner, need, licensed } from './plan.mjs';
import path from 'node:path';
import fs from 'node:fs';
import { keepFile, keepText } from './files.mjs';
import { secretIn } from '../gateway/projects/scan.mjs';
import { isTest, sortChanges, testChanges } from './proof.mjs';
import { mayAdd, newCard, nextCards, openCards, sameWish, takenBack } from './board.mjs';
import { formatCustomerReport, runCustomerSession } from './customer.mjs';
import { build, parseAnswer, SHAPE_OF } from './prompts.mjs';

export class Stopped extends Error {}
export const NO_GAIN_LIMIT = 2;
const readFile = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};
const TRIES = 3; // a step that was cut off this often is given up, so a crashing step cannot repeat for ever

export function createRounds(ctx) {
  const { runner, git, now, log, timeouts, settleMs, skills, budget, seats, pollMs, monitorMs, onTrouble = () => {} } = ctx;
  const toolId = (h) => (h === 'agy' ? 'antigravity' : h === 'claude' || h === 'codex' ? h : undefined);

  const alive = (R) => {
    if (R.store.state.state !== 'running' || R.think.signal.aborted) throw new Stopped();
  };

  /** One call to the runner. It is given up after its time even when the runner itself never answers. */
  async function call(args, signal, timeoutMs) {
    const ctl = new AbortController();
    let timer, onAbort, running;
    const gone = new Promise((_, reject) => {
      const stop = (code) => {
        ctl.abort();
        reject(Object.assign(new Error(code === 'timeout' ? 'It took too long' : 'Stopped'), { code }));
      };
      timer = setTimeout(() => stop('timeout'), timeoutMs);
      onAbort = () => stop('stopped');
      signal.addEventListener('abort', onAbort);
      if (signal.aborted) onAbort();
    });
    try {
      running = Promise.resolve().then(() => (ctl.signal.aborted ? gone : runner.run({ ...args, signal: ctl.signal, timeoutMs })));
      return await Promise.race([gone, running]);
    } catch (e) {
      // Give its processes a moment to be gone before anything else starts in the same folder.
      if (ctl.signal.aborted && running) {
        let wait;
        await Promise.race([running.catch(() => {}), new Promise((r) => (wait = setTimeout(r, settleMs)))]);
        clearTimeout(wait);
      }
      throw e;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  /** One turn per member at a time. */
  async function exclusive(R, id, fn) {
    const before = R.busy.get(id) || Promise.resolve();
    let free;
    const mine = new Promise((r) => (free = r));
    R.busy.set(id, before.then(() => mine));
    await before;
    try {
      return await fn();
    } finally {
      free();
    }
  }

  const setMember = (R, id, state, doing) => {
    const i = R.store.state.members.findIndex((m) => m.id === id);
    R.commit([['set', ['members', i, 'state'], state], ['set', ['members', i, 'doing'], doing ?? null]]);
  };

  /** Asks and reads the JSON answer, once more when it was not usable. `as` is the account and tool picked. */
  async function ask(R, member, task, { extra, access = 'none', cwd, signal, doing, card, as, resume, onSession, images, timeoutMs }) {
    const work = task === 'work';
    setMember(R, member.id, work ? 'working' : 'thinking', doing);
    const who = { ...member, harness: as.harness, model: as.model, ...(as.account.id.startsWith('a-') ? { account: as.account.id } : { account: undefined }) };
    const soft = new AbortController();
    const watch = work && setInterval(() => budget.over(R, as.account).then((yes) => yes && soft.abort(), () => {}), monitorMs);
    try {
      for (const retry of [false, true]) {
        const uses = ['worker', 'advisor'].includes(member.role) ? skills.text(R.store.state.rules.skills) : '';
        const { system, prompt } = build(task, { room: R.store.state, member: who, extra, retry, skills: uses, card });
        const reply = await call({ role: member.role, task, member: who, system, prompt, access, cwd, tmp: path.join(R.dir, 'tmp'), ...(images?.length ? { images } : {}), ...(work ? { resume, onSession, soft: soft.signal } : {}) }, signal, timeoutMs || (work ? timeouts.workMs : timeouts.thinkMs));
        const value = parseAnswer(SHAPE_OF[task], reply?.text);
        if (value) {
          if (R.store.state.plan && member.role !== 'customer') remember(R, member, value);
          setMember(R, member.id, 'idle');
          return value;
        }
      }
      throw Object.assign(new Error('The answer was not usable'), { code: 'failed' });
    } catch (e) {
      setMember(R, member.id, ['stopped', 'limit', 'limit_stop', 'unusable'].includes(e.code) ? 'idle' : 'failed');
      if (e.code === 'broken') e.tool = as.harness;
      throw e;
    } finally {
      clearInterval(watch);
    }
  }

  function remember(R, member, value) {
    const s = R.store.state;
    const i = s.members.findIndex(m=>m.id===member.id);
    const ops = [];
    if (value.diary) ops.push(['set',['members',i,'diary'],value.diary]);
    if (value.disagree) ops.push(say(R,member.id,'advice',value.disagree+'.'));
    const own = value.own;
    if (own && s.plan.state==='go' && s.plan.nodes[own.node]?.owner===member.id && member.ideaRound!==s.round && own.title.trim()) {
      ops.push(['set',['members',i,'ideaRound'],s.round],['set',['members',i,'proposal'],own]);
    }
    if (value.skills) {
      const p = structuredClone(s.plan);
      const saved = {...s.textSkills};
      let size = Object.values(saved).reduce((sum,x)=>sum+Buffer.byteLength(x.text),0);
      for (const input of value.skills) {
        try {
          const skill = roomSkill(input);
          const id = 'skill-'+skill.name;
          if (saved[id] || size+Buffer.byteLength(skill.text)>SKILLS_LIMIT) continue;
          addNode(p,{id,kind:'skill',title:skill.name,items:[{k:'Source',v:skill.commit,link:skill.source},{k:'Licence',v:skill.licence}]},member.id,now());
          saved[id] = skill;
          size += Buffer.byteLength(skill.text);
        } catch { /* Untrusted or oversized text is discarded. */ }
      }
      delete value.skills;
      ops.push(['set',['plan'],p],['set',['textSkills'],saved]);
    }
    if (ops.length) R.commit(ops);
  }

  const waitingOn = (R, id, until) => {
    const i = R.store.state.members.findIndex((m) => m.id === id);
    if (R.store.state.members[i].waitingUntil !== (until ?? undefined)) R.commit([['set', ['members', i, 'waitingUntil'], until]]);
  };

  /** This member cannot go on. The room rests only when nobody else in it can either. */
  async function hold(R, member, seat) {
    waitingOn(R, member.id, seat.blocked ? null : seat.until);
    R.blocked++;
    try {
      await new Promise((r) => setTimeout(r, Math.min(pollMs, 50)));
      if (R.blocked >= R.live) {
        seat.blocked ? ctx.askForAccount(R, seat) : ctx.restForLimit(R, seat);
        throw new Stopped();
      }
      await new Promise((r) => setTimeout(r, pollMs));
    } finally {
      R.blocked--;
    }
  }

  /** Work that was cut off is committed on its own branch before anything else happens. */
  async function keepWork(R, taskId) {
    const wt = R.store.state.cycle?.wt?.[taskId];
    return wt ? git.commitAll(wt, `room ${R.id}: paused`).catch(() => null) : null;
  }

  /**
   * A step that happens once ever in this round. `done(value)` gives the ops written together with it.
   * A failed step is remembered as null (`done(null)`) and the round goes on without it.
   */
  async function step(R, key, member, task, opts, done = () => [], { taskId, optional } = {}) {
    return exclusive(R, member.id, async () => {
      const had = () => R.store.state.cycle?.out[key];
      if (had()) return had().value;
      const own = taskId && (R.taskCtl[taskId] = new AbortController());
      const stage = task === 'work' ? R.work.signal : R.think.signal;
      const signal = own ? AbortSignal.any([stage, own.signal]) : stage;
      const parked = () => !!taskId && !!R.store.state.cycle?.parked?.[taskId];
      const write = (value) => R.commit([['set', ['cycle', 'out', key], { value }], ...done(value)]);
      R.live++;
      try {
        for (;;) {
          alive(R);
          await ctx.gate(R);
          alive(R);
          if (parked()) return await keepWork(R, taskId).then((sha) => (ctx.parked(R, taskId, sha), write(null), null));
          // Nothing is started for a card that is no longer wanted.
          const card = taskId && R.store.state.cards[R.store.state.tasks[taskId].card];
          if (card && !['now', 'check'].includes(card.column)) return write(null), null;
          const seat = await budget.pick(R, member, R.store.state.cycle.session?.[key]?.last);
          alive(R);
          if (!seat.ok) {
            // A look or an opinion is not a task: the round does not wait for it.
            if (optional) {
              const what = seat.blocked ? `cannot work (${seat.blocked[0].label} ${seat.blocked[0].why})` : 'is waiting for a usage limit';
              R.commit([['set', ['cycle', 'out', key], { value: null }], say(R, 'system', 'system', `${member.name} ${what}, so we go on without this one.`)]);
              return null;
            }
            await hold(R, member, seat);
            continue;
          }
          waitingOn(R, member.id, null);
          const tries = R.store.state.cycle.tries[key] || 0;
          if (tries >= TRIES) {
            write(null);
            return null;
          }
          R.commit([['set', ['cycle', 'tries', key], tries + 1]]);
          const before = typeof opts === 'function' ? await opts() : opts;
          // A session is only carried on by the very account that had it.
          const sessions = R.store.state.cycle.session?.[key];
          const slot = `${seat.harness}:${seat.account.key}`;
          const resume = sessions?.ids[slot];
          const onSession = (id) => {
            const now_ = R.store.state.cycle?.session?.[key];
            if (now_?.ids[slot] !== id) R.commit([['set', ['cycle', 'session', key], { last: seat.account.key, ids: { ...now_?.ids, [slot]: id } }]]);
          };
          const extra = sessions ? [...(before.extra || []), 'You were stopped part way. What you did is still in this folder; carry on from there.'] : before.extra;
          const run = () => ask(R, member, task, { ...before, extra, signal, as: seat, resume, onSession });
          try {
            const value = await (task === 'work' ? seats.sit(R, 'mac', () => (alive(R), run())) : run());
            write(value);
            return value;
          } catch (e) {
            if (e instanceof Stopped) throw e;
            const giveBack = () => R.commit([['set', ['cycle', 'tries', key], tries]]); // not the step's fault
            const runTool = toolId(seat.harness) || toolId(member.harness);
            if (parked()) {
              giveBack();
              continue;
            }
            if (e.code === 'stopped') {
              giveBack();
              throw new Stopped();
            }
            if (e.code === 'broken') {
              giveBack(); // nothing was tried
              ctx.broken(R, e);
              throw new Stopped();
            }
            if (e.code === 'unusable') {
              // Not the task's fault: the next account, a stand-in, or the owner.
              giveBack();
              if (/credit/i.test(String(e.message))) onTrouble({ kind: 'room', where: 'room', code: 'out_of_credits', ...(runTool ? { tool: runTool } : {}) });
              else if (/signed|logged/i.test(String(e.message))) onTrouble({ kind: 'room', where: 'room', code: 'signed_out', ...(runTool ? { tool: runTool } : {}) });
              budget.block(R, seat.account, e.message);
              if (taskId) await keepWork(R, taskId);
              continue;
            }
            if (e.code === 'limit' || e.code === 'limit_stop') {
              giveBack();
              onTrouble({ kind: 'room', where: 'room', code: 'limit', ...(runTool ? { tool: runTool } : {}) });
              budget.spend(R, seat.account, e.until);
              if (taskId) await keepWork(R, taskId);
              R.commit([say(R, 'system', 'system', `${member.name} reached the limit of ${seat.account.label}. What was done is saved.`)]);
              continue;
            }
            if (resume) {
              R.commit([['set', ['cycle', 'session', key], null]]); // the session would not continue: start it afresh
              continue;
            }
            log(`room ${R.id}: ${member.id} ${task} did not work (${e.code || 'error'})`);
            onTrouble({ kind: 'room', where: 'room', code: 'run_failed', ...(runTool ? { tool: runTool } : {}) });
            R.commit([say(R, 'system', 'system', `${member.name} did not finish: ${e.message}`)]);
            write(null);
            return null;
          }
        }
      } finally {
        R.live--;
        if (own) delete R.taskCtl[taskId];
      }
    });
  }

  const say = (R, from, kind, text, more) => ctx.message(R, from, kind, text, more);
  const lead = (room) => room.members.find((m) => m.role === 'lead');
  const of = (room, role) => room.members.filter((m) => m.role === role);
  const wtDir = (R, name) => path.join(R.dir, 'wt', name);
  const branchOf = (R) => `crew/room-${R.id}`;

  const ideaOps = (R, from, ideas) => {
    const have = new Set(Object.values(R.store.state.ideas).map((i) => i.title.toLowerCase()));
    return ideas.filter((i) => !have.has(i.title.toLowerCase())).map((i, n) => {
      const id = `i${R.store.state.round}-${from}-${n + 1}`;
      return ['set', ['ideas', id], { id, at: now(), from, ...i, state: 'new' }];
    });
  };

  /** The tasks of a round: the cards in board order first, whatever the lead wrote; polish only after them. */
  function planned(R, boss, v) {
    const state = R.store.state;
    const workers = of(state, 'worker');
    const ops = [];
    const added = [];
    let board = state.cards;
    for (const m of v?.missed || []) {
      // Their words, from the last message that has them.
      const said = state.messages.findLast((x) => x.from === 'owner' && x.text.includes(m.words));
      if (!said) continue;
      if (state.plan && said.rev <= Number(state.plan.goRev)) continue;
      const may = mayAdd({ cards: board }, m.words, said);
      if (!state.plan && may === 'ask' && !state.messages.some((x) => x.text.includes(`"${m.words}"`))) {
        ops.push(['set', ['askAgain'], { words: m.words, title: m.title ?? null, source: said.id }],
          say(R, boss.id, 'question', `You took something like this back: "${m.words}". Add it again? Reply "add it again".`));
      }
      if (may !== 'yes') continue;
      const [id, op] = newCard({ cards: board }, { ...m, at: now(), source: said.id });
      board = { ...board, [id]: op[2] };
      added.push(op[2].title);
      ops.push(op);
    }
    if (v) ops.unshift(say(R, boss.id, 'plan', v.say), ...ideaOps(R, boss.id, v.ideas));
    if (added.length) ops.push(say(R, boss.id, 'plan', `Added ${added.length} to the board: ${added.join(', ')}.`));
    const wanted = v?.tasks || [];
    const plan = state.plan && structuredClone(state.plan);
    if (plan) {
      ops.push(['set',['plan'],plan]);
      for (const text of v?.needsYou || []) need(plan,text,boss.id,now());
      for (const change of v?.changes || []) {
        try {
          const node = revise(plan,change,boss.id,now(),state.members);
          ops.push(say(R,boss.id,'plan',node.title + ' — ' + node.why));
        } catch { ops.push(say(R,boss.id,'system','Skipped an invalid plan change.')); }
      }
    }
    const serves = (t) => (Object.hasOwn(board, t.card || '') ? t.card : t.idea && Object.values(board).find((c) => c.idea === t.idea)?.id);
    const picked = [];
    for (const card of nextCards({ cards: board })) {
      if (picked.length >= 4) break;
      const t = wanted.find((x) => serves(x) === card.id);
      const blocked = plan && (
        v?.needsYou?.some(title => sameWish(title, card)) ||
        [t?.node, card.node].some(id => plan.nodes[id]?.state === 'needs-you') ||
        requiresOwner({ ...card, package: t?.package, reuse: t?.reuse }) ||
        (t && requiresOwner(t))
      );
      if (blocked) {
        const node = need(plan,t?.title || card.title,boss.id,now());
        ops.push(['set',['cards',card.id,'column'],'parked'],['set',['cards',card.id,'why'],'Needs you.']);
        if (node) ops.push(['set',['cards',card.id,'node'],node]);
        continue;
      }
      if (plan && t && Object.hasOwn(plan.nodes,t.node) && plan.nodes[t.node].state === 'planned') {
        if (card.node !== t.node) ops.push(['set',['cards',card.id,'node'],t.node]);
      }
      picked.push({ ...(t || { title: card.title, brief: card.words }), card: card.id, source: t });
    }
    if (plan) for (const m of state.members) {
      if (!m.proposal || picked.length>=4) continue;
      const {node,title} = m.proposal;
      ops.push(['set',['members',state.members.indexOf(m),'proposal'],null]);
      if (plan.nodes[node]?.owner !== m.id || plan.nodes[node].state === 'needs-you' || Object.values(board).some(c=>sameWish(title,c))) continue;
      if (requiresOwner({title})) { need(plan,title,m.id,now()); continue; }
      const [id,op] = newCard({cards:board},{words:title,from:m.id,at:now()});
      op[2].node = node;
      board = {...board,[id]:op[2]};
      ops.push(op,say(R,m.id,'plan','My idea: '+title));
      picked.push({title,brief:title,card:id,own:true,member:m.id});
    }
    const held = [];
    for (const t of wanted) {
      if (serves(t)) continue;
      // Nor does it come back dressed as the lead's own idea.
      if (Object.values(board).some((c) => takenBack(c) && sameWish(t.title, c))) continue;
      // A new feature needs the owner's yes.
      if (plan) {
        if (requiresOwner(t) || plan.nodes[t.node]?.state === 'needs-you') { need(plan,t.title,boss.id,now()); continue; }
        if (picked.length >= 4 || picked.some(x=>x.own) || Object.values(board).some(c=>sameWish(t.title,c))) continue;
        const [id, op] = newCard({cards:board},{words:t.brief,title:t.title,from:boss.id,at:now()});
        if (Object.hasOwn(plan.nodes,t.node) && plan.nodes[t.node].owner === boss.id) op[2].node = t.node;
        board = {...board,[id]:op[2]};
        ops.push(op);
        picked.push({...t,card:id,source:t,own:true});
      } else if (t.kind === 'feature' && state.rules.newFeatures !== 'allow') held.push({ title: t.title, why: t.brief.slice(0, 300) });
      // One small thing of the lead's own per round, said openly.
      else if (picked.length < 4 && !picked.some((x) => !x.card)) picked.push({ ...t, card: undefined, source: t });
    }
    const made = [];
    const ids = picked.map((t, n) => {
      const id = `t${state.round}-${n + 1}`;
      const member = workers.some((w) => w.id === t.member) ? t.member : workers[n % workers.length].id;
      // It builds on the same worker's task before it, and on the one the lead named (an earlier one).
      const named = t.after && wanted[t.after - 1];
      const after = [...new Set([made.findLast((m) => m.member === member)?.id, made.find((m) => named && m.source === named)?.id].filter(Boolean))];
      made.push({ id, member, source: t.source });
      ops.push(['set', ['tasks', id], { id, round: state.round, title: t.title, brief: t.brief, needs: t.needs, ...(plan && t.package ? {registry:t.package.registry} : {}), ...(plan && t.reuse ? {reuse:t.reuse} : {}), card: t.card, ...(t.card ? {} : { by: boss.id }), member, state: 'next', ...(after.length ? { after } : {}) }]);
      if (t.card) ops.push(['set', ['cards', t.card, 'column'], 'now'], ['set', ['cards', t.card, 'why'], null], ['set', ['cards', t.card, 'taskIds'], [...(board[t.card].taskIds || []), id].slice(-10)]);
      return id;
    });
    // Nothing to do only because new things need the owner's yes: that is waiting, not a failed round.
    const refused = new Set(Object.values(state.ideas).filter((i) => ['no', 'later'].includes(i.state)).map((i) => i.title.toLowerCase()));
    const waiting = ids.length ? [] : held.map((h) => h.title).filter((t) => !refused.has(t.toLowerCase()));
    const own = picked.find((x) => !x.card);
    if (own && picked.length > 1) ops.push(say(R, boss.id, 'plan', `One idea of my own this round: ${own.title}.`));
    ops.push(...ideaOps(R, `${boss.id}-new`, held), ['set', ['cycle', 'waiting'], waiting.length ? waiting : null], ['set', ['cycle', 'tasks'], ids], ['set', ['cycle', 'question'], v?.question ?? null]);
    return ops;
  }

  const PHASES = {
    async outline(R) {
      const s = R.store.state;
      const boss = lead(s);
      for (const a of of(s, 'advisor')) {
        await step(R, 'hole:' + a.id, a, 'advice', { doing: 'Looking for gaps' },
          v => v ? [say(R, a.id, 'advice', v.say)] : [], { optional: true });
      }
      const latest = s.messages.findLast(m=>m.from==='owner')?.id;
      const v = await step(R, 'outline', boss, 'outline', { doing: 'Writing the plan', extra: [{ source: 'research', text: JSON.stringify(s.cycle.out.scout?.value) }] });
      alive(R);
      try {
        if (s.messages.findLast(m=>m.from==='owner')?.id !== latest) {
          R.commit([['set',['cycle'],null]]);
          return;
        }
        if (!v) throw new Error();
        const plan = outline(s.plan, v, s.members, now());
        for (const n of Object.values(plan.nodes)) {
          const old = s.priorPlan?.nodes[n.id];
          if (old?.x !== undefined) Object.assign(n,{x:old.x,y:old.y});
        }
        R.commit([['set', ['plan'], plan], ['set',['priorPlan'],null], ['set', ['state'], 'ready'], ['set', ['cycle'], null], say(R, boss.id, 'plan', v.say)]);
      } catch {
        R.commit([['set', ['state'], 'paused'], ['set', ['cycle'], null], say(R, 'system', 'system', 'Invalid plan. Resume to try again.')]);
      }
    },
    async customer(R) {
      const s = R.store.state;
      const customer = of(s, 'customer')[0];
      if (!s.cycle?.out?.customer && customer) {
        await exclusive(R, customer.id, async () => {
          if (R.store.state.cycle?.out?.customer) return;
          R.live++;
          try {
            const wt = await ctx.roomWorktree(R);
            const askStep = async (R_, m, task, opts) => {
              for (let tries = 0; tries < TRIES; tries++) {
                alive(R_);
                await ctx.gate(R_);
                alive(R_);
                const seat = await budget.pick(R_, m);
                alive(R_);
                if (!seat.ok) {
                  await hold(R_, m, seat);
                  continue;
                }
                waitingOn(R_, m.id, null);
                try {
                  return await ask(R_, m, task, { ...opts, signal: R_.think.signal, as: seat });
                } catch (e) {
                  if (e instanceof Stopped) throw e;
                  if (e.code === 'stopped') throw new Stopped();
                  if (e.code === 'broken') { ctx.broken(R_, e); throw new Stopped(); }
                  if (e.code === 'unusable') { budget.block(R_, seat.account, e.message); continue; }
                  if (e.code === 'limit' || e.code === 'limit_stop') { budget.spend(R_, seat.account, e.until); continue; }
                  log(`room ${R_.id}: ${m.id} customer did not work (${e.code || 'error'})`);
                  return null;
                }
              }
              return null;
            };
            const outcome = await runCustomerSession({
              R, customer, dir: wt.dir, runner, browserFactory: ctx.browser,
              ask: askStep, now, signal: R.think.signal,
              ...(ctx.customerMaxMs ? { maxMs: ctx.customerMaxMs } : {}),
            });
            alive(R);
            const ops = [['set', ['cycle', 'out', 'customer'], { value: outcome.value }], ['set', ['customerMode'], outcome.mode]];
            if (outcome.rule) {
              ops.push(say(R, 'system', 'system', `Customer check is read only (${outcome.rule}). Safe proposal: ${outcome.proposal}`));
            }
            if (outcome.value) {
              ops.push(say(R, customer.id, 'advice', formatCustomerReport(outcome.value, outcome.mode)));
              const cur = R.store.state;
              let board = cur.cards;
              for (const cid of outcome.value.resolved || []) {
                if (board[cid]?.complaint) ops.push(['set', ['cards', cid, 'verifiedByCustomer'], true]);
              }
              for (const cid of outcome.value.stillBroken || []) {
                if (board[cid]?.complaint) {
                  ops.push(['set', ['cards', cid, 'column'], 'next'], ['set', ['cards', cid, 'why'], 'Customer checked and it is still there.'], ['set', ['cards', cid, 'doneAt'], null]);
                }
              }
              for (const c of outcome.value.complaints || []) {
                if (openCards({ cards: board }).length >= 200 || Object.values(board).some((x) => x.column !== 'done' && sameWish(c.title, x))) continue;
                const stepsText = c.steps?.length ? `\nSteps to see it again:\n${c.steps.map((st, i) => `${i + 1}. ${st}`).join('\n')}` : '';
                const [id, op] = newCard({ cards: board }, { title: c.title, words: `${c.what || c.title}${stepsText}`, from: customer.id, at: now() });
                op[2].complaint = true;
                if (c.steps?.length) op[2].steps = c.steps;
                board = { ...board, [id]: op[2] };
                ops.push(op);
              }
            }
            R.commit(ops);
          } finally {
            R.live--;
          }
        });
      }
      alive(R);
      R.commit([['set', ['cycle', 'phase'], 'scout']]);
    },

    async scout(R) {
      const scout = of(R.store.state, 'scout')[0];
      if (scout) {
        await step(R, 'scout', scout, 'scout', { access: 'web', doing: 'Looking around' }, (v) => !v ? [] : [
          say(R, scout.id, 'find', v.say, { attachments: v.finds.map((f) => ({ kind: 'link', title: `${f.name} (${f.licence})${scout.harness === 'antigravity' ? ', not checked' : ''}`, ref: f.url })) }),
          ...ideaOps(R, scout.id, v.ideas),
        ], { optional: true });
      } else if (R.store.state.plan && R.store.state.phase) {
        // No web-capable scout was selected. Ask for an offline comparison only.
        const boss = lead(R.store.state);
        await step(R, 'scout', boss, 'scout', { doing: 'Comparing alternatives', extra: ['Offline only. Say what is uncertain.'] },
          v => v ? [say(R, boss.id, 'find', v.say)] : [], {optional:true});
      }
      alive(R);
      R.commit([['set', ['cycle', 'phase'], R.store.state.phase === 'planning' ? 'outline' : 'plan']]);
    },

    async plan(R) {
      const boss = lead(R.store.state);
      // Anything the owner just wrote is on the board before the round is planned.
      await ctx.intake(R);
      alive(R);
      const room = R.store.state;
      const found = room.cycle.out.scout?.value?.finds;
      const extra = [`Workers: ${of(room, 'worker').map((w) => w.id).join(', ')}`, ...(found?.length ? [{ source: 'scout', text: JSON.stringify(found) }] : [])];
      await step(R, 'plan', boss, 'plan', async () => ({ extra, access: 'read', cwd: (await ctx.roomWorktree(R)).dir, doing: 'Planning the round' }), (v) => planned(R, boss, v));
      alive(R);
      const cycle = R.store.state.cycle;
      if (cycle.tasks?.length) R.commit([['set', ['cycle', 'phase'], 'advice']]);
      else R.commit([['set', ['cycle', 'phase'], 'next'], ...(cycle.waiting ? [] : [['set', ['noGain'], R.store.state.noGain + 1]])]);
    },

    async advice(R) {
      const plan = R.store.state.cycle.tasks.map((id) => R.store.state.tasks[id]).map((t) => `${t.member}: ${t.title}. ${t.brief}`).join('\n');
      await all(of(R.store.state, 'advisor').map((a) => step(R, `advice:${a.id}`, a, 'advice', { extra: [{ source: 'plan', text: plan }], doing: 'Looking at the plan' },
        (v) => (v ? [say(R, a.id, 'advice', v.say)] : []), { optional: true })));
      alive(R);
      R.commit([['set', ['cycle', 'phase'], 'build']]);
    },

    async build(R) {
      const ids = R.store.state.cycle.tasks;
      const advice = of(R.store.state, 'advisor').map((x) => R.store.state.cycle.out[`advice:${x.id}`]?.value?.say).filter(Boolean).join('\n');
      // A task run on this Mac, in its own worktree.
      const local = async (R, id, attempt) => {
        alive(R);
        const task = () => R.store.state.tasks[id];
        const member = R.store.state.members.find((m) => m.id === task().member);
        await step(R, `work:${id}`, member, 'work', async () => {
          const wt = await ctx.worktree(R, attempt.name, attempt.from);
          for (const sha of await ctx.depShas(R, id)) {
            if (sha !== attempt.from && !(await git.merge(wt, sha))) R.commit([say(R, 'system', 'system', `"${task().title}" could not take over all of the work it builds on.`)]);
          }
          // A parked card carries on from what was saved.
          const earlier = R.store.state.cards[task().card]?.wip;
          if (earlier && !(await git.merge(wt, earlier))) R.commit([say(R, 'system', 'system', `The saved half of "${task().title}" clashes with newer work, so it is done again.`)]);
          R.commit([['set', ['cycle', 'wt', id], wt], ['set', ['tasks', id, 'state'], 'running'], ['set', ['tasks', id, 'startedAt'], now()]]);
          return {
            extra: [{ source: 'task', text: `${task().title}\n${task().brief}` }, ...(advice ? [{ source: 'advice', text: advice }] : [])],
            access: 'write', cwd: wt.dir, doing: task().title, card: task().card,
          };
        }, (v) => (v ? [say(R, member.id, 'say', v.say), ['set', ['tasks', id, 'state'], 'checking']]
          : [['set', ['tasks', id, 'state'], 'undone'], ['set', ['tasks', id, 'doneAt'], now()]]), { taskId: id });
      };
      // Only tasks that do not build on each other run side by side.
      const runs = {};
      for (const id of ids) {
        runs[id] = (async () => {
          await Promise.allSettled((R.store.state.tasks[id].after || []).map((d) => runs[d]));
          alive(R);
          if (R.store.state.tasks[id].state === 'next') R.commit([['set', ['tasks', id, 'startedAt'], now()]]);
          await ctx.lane(R, id, { alive, local });
        })();
      }
      await all(Object.values(runs));
      alive(R);
      R.commit([['set', ['cycle', 'phase'], 'check']]);
    },

    async check(R) {
      await ctx.gate(R);
      alive(R);
      const { cycle, round } = R.store.state;
      const candidate = await ctx.worktree(R, cycle.version ? `r${round}-v${cycle.version}` : `r${round}`, cycle.base);
      R.commit([['set', ['cycle', 'wt', 'candidate'], candidate]]);
      leaveOut(R, dropped(R.store.state));
      for (const id of cycle.tasks) {
        const task = R.store.state.tasks[id];
        if (task.state !== 'checking') continue;
        const sha = cycle.win?.[id]?.sha || (await git.commitAll(cycle.wt[id], `room ${R.id}: ${task.title}`));
        alive(R);
        // Built on something that has just been held back: it waits for the next round.
        if ((cycle.built?.[id] || []).some((d) => R.store.state.tasks[d].state === 'undone')) {
          leaveOut(R, new Map([[id, false]]));
          continue;
        }
        if (R.store.state.plan && sha !== cycle.base) {
          const s = R.store.state;
          const changes = await git.changes(s.projectDir, cycle.base, sha);
          const files = changes.map(([,file])=>file);
          const reused = cycle.out['work:'+id]?.value?.reused || [];
          const manifests = { 'package.json':'npm', 'Cargo.toml':'crates.io', 'pyproject.toml':'pypi', Gemfile:'rubygems' };
          const locks = { npm:['package-lock.json','yarn.lock','pnpm-lock.yaml'], 'crates.io':['Cargo.lock'], pypi:['poetry.lock','uv.lock'], rubygems:['Gemfile.lock'] };
          const unlocked = files.some(f=>{
            const registry = manifests[path.basename(f)];
            if (typeof registry !== 'string') return false;
            return registry !== task.registry || !changes.some(([status,name])=>status !== 'D' &&
              path.dirname(name) === path.dirname(f) && locks[registry].includes(path.basename(name)));
          });
          const missing = task.reuse && !reused.some(r=>r.name===task.reuse.name && r.licence===task.reuse.licence);
          const why = unlocked ? 'Check registry and lock file' : missing || reused.some(r=>!licensed(r.licence)) ? 'Check licence' :
            changes.some(([status])=>status==='D') ? 'Review deletion' : null;
          if (why) {
            const p = structuredClone(s.plan);
            need(p,why + ': ' + task.title,task.member,now());
            R.commit([['set',['plan'],p],['set',['tasks',id,'state'],'undone'],['set',['cards',task.card,'column'],'parked'],['set',['cards',task.card,'why'],why]]);
            continue;
          }
        }
        if ((R.store.state.check?.command || R.store.state.plan) && sha !== cycle.base) {
          const touched = await testsOf(R, await ctx.roomWorktree(R), sha, task.card);
          const review = R.store.state.check?.command ? touched.ask : [...touched.ask,...touched.changed.restore];
          if (review.length) {
            await holdBack(R, id, sha, review);
            continue;
          }
        }
        if (!(await git.merge(candidate, sha))) {
          R.commit([['set', ['tasks', id, 'state'], 'undone'], ['set', ['tasks', id, 'doneAt'], now()], say(R, 'system', 'system', `"${task.title}" clashed with other work and was left out.`)]);
        }
      }
      const sha = await git.headOf(candidate);
      R.commit(cycle.tasks.map((id) => R.store.state.tasks[id]).filter((t) => t.state === 'checking' && R.store.state.cards[t.card]?.column === 'now').map((t) => ['set', ['cards', t.card, 'column'], 'check']));
      let result = { sha, ok: false, text: 'Nothing changed.' };
      if (sha !== cycle.base) {
        const diff = await git.diff(R.store.state.projectDir, cycle.base, sha);
        const proved = await proofOf(R, candidate);
        if (proved.ask) {
          if (R.store.state.plan) {
            const s = R.store.state;
            const p = structuredClone(s.plan);
            need(p,proved.ask,'system',now());
            R.commit([['set',['plan'],p],['set',['cycle','check'],{sha,ok:false,status:'unavailable',text:proved.ask}],
              ['set',['cycle','phase'],'land'],say(R,'system','question',proved.ask)]);
            return;
          }
          // Dropping or changing a check is the owner's call; the round waits as it is.
          R.commit([['set', ['state'], 'asking'], say(R, 'system', 'question', proved.ask)]);
          throw new Stopped();
        }
        if (proved.held) {
          // Only the combination showed it: whoever touched those files steps aside, and the round is rebuilt.
          let found = false;
          for (const id of R.store.state.cycle.tasks) {
            const task = R.store.state.tasks[id];
            if (task.state !== 'checking') continue;
            const taskSha = cycle.win?.[id]?.sha || (await git.commitAll(cycle.wt[id], `room ${R.id}: ${task.title}`));
            const files = (await git.changes(R.store.state.projectDir, cycle.base, taskSha)).map(([, f]) => f).filter((f) => proved.held.includes(f));
            if (files.length) (found = true), await holdBack(R, id, taskSha, files, proved.note);
          }
          if (found) {
            R.commit([['set', ['cycle', 'version'], (R.store.state.cycle.version || 1) + 1]]);
            return; // the check runs again, without them
          }
          if (R.store.state.plan) {
            const p = structuredClone(R.store.state.plan);
            need(p, 'Review changed tests: ' + proved.held.join(', '), 'system', now());
            R.commit([['set', ['plan'], p], ['set', ['cycle', 'check'], {sha,ok:false,status:'changed'}],
              ['set', ['cycle','phase'], 'land']]);
            return;
          }
          R.commit([['set', ['state'], 'asking'], say(R, 'system', 'question', `The tests changed in a way I cannot sort out: ${proved.held.slice(0, 5).join(', ')}. Tell me what to do.`)]);
          throw new Stopped();
        }
        const { checked, note, status, quiet } = proved;
        if (quiet) R.commit([say(R, 'system', 'system', quiet)]);
        const removed = await git.deletedFiles(R.store.state.projectDir, cycle.base, sha);
        // Codex can read beyond its folder, so what it adds is looked through for secrets.
        const blind = !!R.store.state.plan || cycle.tasks.some((id) => R.store.state.members.find((m) => m.id === R.store.state.tasks[id].member)?.harness === 'codex');
        const secret = blind && (await git.diff(R.store.state.projectDir, cycle.base, sha, 8 << 20)).patch.split('\n').some((l) => l.startsWith('+') && secretIn(l));
        // Copied out now: the folder they were made in goes away after the round.
        const shown = (f) => keepFile(R.dir, candidate.dir, f);
        const open = checked?.open?.startsWith?.('https://') ? checked.open : shown(checked?.open);
        result = { sha, status, removed, secret, ...(checked ? { command: R.store.state.check?.command.join(' '), why: checked.why } : {}), stat: diff.stat, diff: diff.patch, patch: keepText(R.dir, 'diff', diff.patch), ...(checked ? { ok: status === 'passed', tested: true, note, text: checked.text, image: shown(checked.image), before: shown(checked.before), open } : { ok: status === 'none', text: `No test ran${note ? ` (${note})` : ''}. ${diff.stat}`, note }) };
      }
      alive(R);
      if (result.secret) result = { ...result, ok: false, status: 'secret' };
      const refs = [result.patch, result.image, result.before, result.open].filter((ref) => ref && !ref.startsWith('https://'));
      R.commit([...refs.map((ref) => ['set', ['files', ref], true]), ['set', ['cycle', 'check'], result], ['set', ['cycle', 'phase'], 'judge']]);
    },

    async judge(R) {
      if (recombine(R)) return;
      const { check, base } = R.store.state.cycle;
      // Nothing to judge when nothing changed or the test failed: it is undone without asking anyone.
      if (check.sha !== base && check.ok) {
        const cards = R.store.state.cycle.tasks.map((id) => R.store.state.cards[R.store.state.tasks[id].card]).filter(Boolean);
        const extra = [...(cards.length ? [`Cards of this round:\n${cards.map((c) => `[${c.id}] ${c.words}`).join('\n')}`] : []), { source: 'check', text: check.text, max: 2000 }, { source: 'diff', text: check.diff, max: 12_000 }];
        const views = [];
        await all(of(R.store.state, 'advisor').map(async (a) => {
          const v = await step(R, `verdict:${a.id}`, a, 'verdict', { extra, doing: 'Judging the result' }, (x) => (x ? [say(R, a.id, 'advice', x.say)] : []), { optional: true });
          if (v) views.push(`${a.id}: ${v.say}`);
        }));
        const boss = lead(R.store.state);
        await step(R, 'judge', boss, 'judge', async () => ({ extra: [...extra, ...(views.length ? [{ source: 'advisors', text: views.join('\n') }] : [])], access: 'read', cwd: R.store.state.cycle.wt.candidate.dir, doing: 'Judging the round' }),
          (v) => (v ? [say(R, boss.id, 'result', v.say)] : []));
      }
      alive(R);
      R.commit([['set', ['cycle', 'phase'], 'land']]);
    },

    async land(R) {
      // Looked at again right before the branch moves.
      if (recombine(R)) return;
      const room = R.store.state;
      const { check, base, out, tasks, wt, question } = room.cycle;
      const verdict = out.judge?.value;
      let keep = check.sha !== base && check.ok && verdict?.verdict === 'keep';
      // Deleting is the owner's call.
      if (keep && check.removed?.length && room.cycle.deletes === undefined) {
        const names = check.removed.slice(0, 5).join(', ');
        R.commit([['set', ['state'], 'asking'], say(R, 'system', 'question', `This round deletes ${check.removed.length} file(s): ${names}. Reply "delete them" or "keep them".`)]);
        throw new Stopped();
      }
      if (room.cycle.deletes === false) keep = false;
      const ops = [];
      if (keep && !(await git.advance(room.projectDir, branchOf(R), check.sha, base))) {
        keep = false;
        ops.push(say(R, 'system', 'question', `${branchOf(R)} is checked out or was changed by someone else, so I left it alone. The work is on ${wt.candidate.branch}.`));
      }
      // From here the branch may have moved, so it is written down even if the owner just stopped us.
      for (const id of tasks) {
        if (room.tasks[id].state === 'checking') ops.push(['set', ['tasks', id, 'state'], keep ? 'done' : 'undone'], ['set', ['tasks', id, 'doneAt'], now()]);
      }
      if (keep) {
        const id = `r${room.round}`;
        const proof = check.tested ? `${verdict.proof}\n${check.text.split('\n')[0]}`
          : `Only the judge's opinion, no test ran${check.note ? ` (${check.note})` : ''}: ${verdict.proof} (${check.stat})`;
        ops.push(['set', ['results', id], { id, at: now(), round: room.round, title: verdict.title, ...(room.plan && verdict.preview ? {preview:verdict.preview}:{}), note: verdict.say, proof, image: check.image, before: check.before, open: check.open }]);
        tasks.filter((t) => room.tasks[t].state === 'checking').forEach((t) => (out[`work:${t}`]?.value?.reused || []).forEach((r, n) => ops.push(['set', ['reused', `${t}-${n}`], r])));
        ops.push(say(R, 'system', 'result', `Kept: ${verdict.title}`, { attachments: [{ kind: 'diff', title: check.stat, ref: check.patch }] }));
      } else {
        const why = check.sha === base ? 'nothing changed' : check.status === 'fewer' ? `fewer tests passed (${check.note})` : check.status === 'secret' ? 'it added something that looks like a secret' : !check.ok ? 'the check failed' : room.cycle.deletes === false ? 'you kept the files' : verdict ? 'it was not clearly better' : 'it could not be judged';
        ops.push(say(R, 'system', 'system', `Round ${room.round} was undone: ${why}.`));
      }
      // A card is done only when the judge shows how its own words are met.
      for (const id of tasks) {
        const card = room.cards[room.tasks[id].card];
        if (!card || !['now', 'check'].includes(card.column)) continue;
        const said = verdict?.cards?.find((c) => c.id === card.id);
        if (keep && said?.met && said.proof) {
          const proof = check.tested ? `${said.proof} (${check.text.split('\n')[0]})` : `Only the judge's opinion, no test ran: ${said.proof}`;
          ops.push(['set', ['cards', card.id, 'column'], 'done'], ['set', ['cards', card.id, 'proof'], proof], ['set', ['cards', card.id, 'doneAt'], now()], ['set', ['cards', card.id, 'wip'], null]);
          continue;
        }
        const tries = (card.tries || 0) + 1;
        ops.push(['set', ['cards', card.id, 'tries'], tries], ['set', ['cards', card.id, 'column'], tries >= 3 ? 'parked' : 'next'],
          ['set', ['cards', card.id, 'why'], tries >= 3 ? 'Tried three times without meeting it. Put it back in Next to try again.' : 'Not met yet.']);
      }
      // What the lead says is left becomes a card: a repair goes in line, anything new waits for the owner.
      let board = room.cards;
      for (const left of verdict?.leftovers || []) {
        if (openCards({ cards: board }).length >= 200 || Object.values(board).some((c) => sameWish(left.title, c))) continue;
        const [id, op] = newCard({ cards: board }, { title: left.title, words: left.words, from: lead(room).id, at: now() });
        if (!room.plan) Object.assign(op[2], { column: 'parked', why: 'Suggested by the lead. Move it to Next if you want it.' });
        board = { ...board, [id]: op[2] };
        ops.push(op);
      }
      // A round that stood aside for the owner's answer is not a round without gain.
      const held = tasks.some((id) => R.store.state.cards[room.tasks[id].card]?.column === 'parked' && R.store.state.heldTests?.[room.tasks[id].card]);
      ops.push(['set', ['noGain'], keep && (room.phase !== 'polishing' || check.tested) ? 0 : room.noGain + (held && !room.plan ? 0 : 1)], ['set', ['cycle', 'question'], verdict?.question ?? question ?? null], ['set', ['cycle', 'phase'], 'next']);
      R.commit(ops);
    },

    async next(R) {
      await ctx.tidy(R);
      alive(R);
      const { noGain, cycle, cards } = R.store.state;
      // What was parked for another card comes back to the front once that one is off the table.
      const front = Math.min(0, ...Object.values(cards).map((c) => c.order));
      const back = openCards(R.store.state).filter((c) => c.column === 'parked' && c.parkedFor && ['done', 'parked', 'removed', undefined].includes(cards[c.parkedFor]?.column));
      const held = Object.entries(cycle.kept || {}).flatMap(([id, why]) => (cards[id] && cards[id].column !== 'done' ? [['set', ['cards', id, 'column'], 'parked'], ['set', ['cards', id, 'why'], why]] : []));
      // Nothing left on the board and nothing new planned: another round would only cost.
      const finished = !cycle.tasks?.length && !openCards(R.store.state).length && Object.values(cards).some((c) => c.column === 'done');
      const ops = [['set', ['cycle'], null], ...held, ...back.flatMap((c, i) => [['set', ['cards', c.id, 'column'], 'next'], ['set', ['cards', c.id, 'order'], front - back.length + i], ['set', ['cards', c.id, 'parkedFor'], null], ['set', ['cards', c.id, 'why'], null]])];
      const stuck = Object.keys(R.store.state.heldTests || {}).length && !openCards(R.store.state).some((c) => c.column === 'next') && !back.length;
      if (R.store.state.plan) {
        const s = R.store.state;
        const polishing = s.phase === 'polishing';
        const empty = !back.length && !nextCards(s).length;
        if (polishing && s.wider && noGain > 0 && !nextCards(s).some(c=>c.from==='owner')) {
          R.commit([...ops,['set',['polishRest'],true],['set',['wider'],null],['set',['noGain'],0]]);
          ctx.sleepRoom(R,'No proven gain after looking wider.',s.plan.goAt + s.plan.days * 86400000, null, true);
          return;
        }
        if (polishing && noGain >= 3) ops.push(['set',['wider'],true]);
        else if (polishing && !noGain) ops.push(['set',['wider'],null]);
        if (!polishing && empty) ops.push(['set',['phase'],'polishing'],['set',['noGain'],0]);
      } else if (stuck && !(cycle.tasks || []).some((id) => R.store.state.tasks[id].state === 'done')) {
        ops.push(['set', ['state'], 'asking']); // the question is already in the chat
      } else if (cycle.waiting) {
        ops.push(say(R, lead(R.store.state).id, 'question', `Waiting for your yes: ${cycle.waiting.join(', ')}.`), ['set', ['state'], 'asking']);
      } else if (noGain >= NO_GAIN_LIMIT || cycle.question || finished) {
        const text = cycle.question || (finished ? 'Everything on the board is done. Say what comes next, or close the room.' : `${noGain} rounds without a real gain. Which way should we go?`);
        ops.push(say(R, lead(R.store.state).id, 'question', text), ['set', ['state'], 'asking']);
      }
      R.commit(ops);
    },
  };

  /**
   * Runs the room's test command on the round's result. status: 'passed', 'failed', 'fewer' (less passed
   * than before), 'changed' (the owner keeps their tests), 'unavailable' or 'none' (the room never had
   * one). Only 'passed' and 'none' may be kept, and 'none' is only ever an opinion.
   */
  async function proofOf(R, candidate) {
    const check = R.store.state.check;
    if (!check?.command) return { status: 'none' };
    const shown = check.command.join(' ');
    const drop = `Fix it, or reply "drop the check" to go on by opinion only.`;
    if (!runner.check) return { ask: `I cannot run "${shown}" here. ${drop}` };
    const run = (cwd, overlay) => runner.check({ cwd, command: check.command, scratch: path.join(R.dir, 'check'), overlay, signal: R.think.signal });
    const { projectDir, cycle } = R.store.state;
    const base = await ctx.roomWorktree(R);
    const touched = await testsOf(R, base, await git.headOf(candidate));
    // Changed or weakened tests were held back task by task; this is what only adding leaves to prove.
    if (touched.ask.length) return { held: touched.ask };
    // What passed before this round, once per starting point.
    let before = check.before;
    if (before?.sha !== cycle.base) {
      const r = await run(base.dir);
      if (!r || r.unavailable) return { ask: `"${shown}" was not run: ${r?.why || 'it cannot run here'}. ${drop}` };
      if (r.ok !== true) return { ask: `"${shown}" fails even before any change. It said: ${r.why || 'nothing'}. ${drop}` };
      before = { sha: cycle.base, passed: r.passed ?? null };
      R.commit([['set', ['check', 'before'], before]]);
    }
    // The owner's own tests, untouched, against the new code.
    let quiet = null;
    if (touched.changed.restore.length || touched.newTests) {
      const old = await run(candidate.dir, { from: base.dir, restore: touched.changed.restore, remove: touched.changed.remove.concat(touched.newFiles) });
      if (!old || old.unavailable) return { ask: `"${shown}" was not run: ${old?.why || 'it cannot run here'}. ${drop}` };
      if (old.ok !== true || (before.passed !== null && !(old.passed >= before.passed))) {
        if (touched.changed.restore.length) return { held: touched.changed.restore, note: 'your old tests do not pass against the new code' };
      } else if (touched.added) quiet = `Added ${touched.added} test${touched.added === 1 ? '' : 's'}, your old ones still pass.`;
    }
    const checked = await run(candidate.dir);
    if (!checked || checked.unavailable) return { ask: `"${shown}" was not run: ${checked?.why || 'it cannot run here'}. ${drop}` };
    if (checked.ok === false) return { checked, status: 'failed' };
    if (before.passed !== null && !(checked.passed >= before.passed)) {
      return { checked, status: 'fewer', note: `${checked.passed ?? 'no countable'} tests passed, ${before.passed} before` };
    }
    return { checked, status: 'passed', quiet };
  }

  /** What a commit did to the tests since the round began, judged from the code alone. */
  async function testsOf(R, base, sha, card) {
    const { projectDir, cycle, check, okTests } = R.store.state;
    const changes = await git.changes(projectDir, cycle.base, sha);
    const now = new Map();
    for (const [status, file] of changes) now.set(file, status === 'D' ? null : await git.show(projectDir, sha, file));
    const changed = testChanges(changes, check?.command || ['npm','test'], base.dir, (file) => now.get(file));
    // What the owner already said yes to, if it is still exactly that.
    const okay = new Set();
    for (const yes of Object.values(okTests || {})) {
      if (card && yes.card !== card) continue;
      for (const file of yes.files) if ((await git.show(projectDir, yes.sha, file)) === (await git.show(projectDir, sha, file))) okay.add(file);
    }
    for (const side of ['restore', 'remove']) changed[side] = changed[side].filter((f) => !okay.has(f));
    const sorted = sortChanges(changed, (file) => readFile(path.join(base.dir, file)), (file) => now.get(file));
    const newFiles = changes.filter(([status, file]) => status === 'A' && isTest(file)).map(([, file]) => file);
    let added = sorted.added;
    for (const file of newFiles) added += (now.get(file)?.match(/(^|\n)\s*(await\s+)?(test|it)\s*\(/g) || []).length;
    return { ...sorted, added, changed, newFiles, newTests: newFiles.length > 0 };
  }

  /** A task that needs the owner's word about the tests steps aside; the rest of the round goes on. */
  async function holdBack(R, id, sha, files, note) {
    const s = R.store.state;
    const task = s.tasks[id];
    let card = task.card;
    const ops = [];
    if (!card) {
      const [made, op] = newCard(s, { words: `${task.title}\n${task.brief || ''}`, title: task.title, from: task.member, at: now() });
      card = made;
      ops.push(op, ['set', ['tasks', id, 'card'], card]);
    }
    const names = files.slice(0, 5).join(', ');
    if (s.plan) {
      const p = structuredClone(s.plan);
      need(p, 'Review test changes: ' + names, task.member, now());
      ops.push(['set',['plan'],p]);
    }
    R.commit([...ops,
      ['set', ['cards', card, 'column'], 'parked'], ['set', ['cards', card, 'why'], `Waiting for your answer: it changes the tests (${names}).`], ['set', ['cards', card, 'wip'], sha],
      ['set', ['tasks', id, 'state'], 'undone'], ['set', ['tasks', id, 'doneAt'], now()],
      ['set', ['heldTests', card], { sha, files }],
      say(R, 'system', 'question', `"${task.title}" changes the tests: ${names}${note ? ` (${note})` : ''}. Reply "accept tests" or "keep my tests". The rest goes on meanwhile.`),
    ]);
  }

  /**
   * A card taken off the table takes its work with it, even when the work is already done, and so does
   * any task that was built on top of that work: it is done again from clean code.
   */
  function dropped(s) {
    const gone = new Map(); // task id -> true when its own card was taken away
    for (const id of s.cycle.tasks) {
      const task = s.tasks[id];
      const card = s.cards[task.card];
      if (task.card && !['now', 'check', 'next'].includes(card?.column)) gone.set(id, true);
      else if ((s.cycle.built?.[id] || []).some((d) => gone.has(d))) gone.set(id, false);
    }
    return gone;
  }
  /** Leaves them out, and puts what only stood on them back in line. */
  function leaveOut(R, gone) {
    const s = R.store.state;
    const ops = [];
    const lines = [];
    for (const [id, own] of gone) {
      const task = s.tasks[id];
      if (task.state !== 'checking') continue;
      ops.push(['set', ['tasks', id, 'state'], 'undone'], ['set', ['tasks', id, 'doneAt'], now()]);
      lines.push(own ? `"${task.title}" is left out: you took its card off the table.` : `"${task.title}" was built on work you took back, so it is done again without it.`);
      const card = s.cards[task.card];
      if (!own && card && ['now', 'check'].includes(card.column)) ops.push(['set', ['cards', card.id, 'column'], 'next'], ['set', ['cards', card.id, 'wip'], null], ['set', ['cards', card.id, 'why'], 'Done again without the work you took back.']);
    }
    if (ops.length) R.commit([...ops, say(R, 'system', 'system', `Taken out again. ${lines.join(' ')}`)]);
    return ops.length > 0;
  }
  /** Already combined with the rest: the round is put together again without it. */
  function recombine(R) {
    const s = R.store.state;
    if (!leaveOut(R, dropped(s))) return false;
    R.commit([
      ...Object.keys(s.cycle.out).filter((k) => k === 'judge' || k.startsWith('verdict:')).map((k) => ['set', ['cycle', 'out', k], null]),
      ['set', ['cycle', 'version'], (s.cycle.version || 1) + 1], ['set', ['cycle', 'check'], null], ['set', ['cycle', 'deletes'], null],
      ['set', ['cycle', 'phase'], 'check'],
    ]);
    return true;
  }

  /** Runs one step of the round. */
  async function advance(R) {
    alive(R);
    const room = R.store.state;
    if (!room.cycle) {
      await ctx.gate(R);
      alive(R);
      if (room.phase === 'planning') {
        R.commit([['set', ['cycle'], { phase: 'scout', out: {}, tries: {}, wt: {}, session: {} }]]);
        return;
      }
      const base = await ctx.roomTip(R);
      alive(R);
      R.commit([['set', ['round'], room.round + 1], ['set', ['cycle'], { phase: room.phase === 'polishing' ? 'customer' : 'scout', base, out: {}, tries: {}, wt: {}, session: {} }]]);
      return;
    }
    await PHASES[room.cycle.phase](R);
  }

  return { advance, call, exclusive, ask, wtDir, branchOf, ideaOps };
}

/** Waits for every one, even when one stops early, so nothing keeps writing behind our back. */
async function all(promises) {
  const results = await Promise.allSettled(promises);
  const failed = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
  if (failed.length) throw failed.find((e) => !(e instanceof Stopped)) || failed[0];
}
