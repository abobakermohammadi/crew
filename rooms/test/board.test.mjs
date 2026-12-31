// The owner's board and the limits timer: the two things the owner cares about most.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { body, fakeRunner, gate, MEMBERS, met, oneRound, sh, start, stateOf, until, world } from './helpers.mjs';

const cardIn = (a) => /YOUR CARD \[(c\d+)\]/.exec(a.prompt)?.[1];
const wishOf = (a) => a.prompt.match(/- Please add (\w+)/g)?.at(-1)?.slice(13);
const intake = (a) => {
  const said = a.prompt.match(/- (Please add [^\n]+)/g)?.at(-1)?.slice(2);
  return { say: 'Will do.', cards: said ? [{ words: said, title: said.slice(11) }] : [], now: /\bnow\b/.test(said || '') };
};
const noPolish = () => ({ say: 'the board', tasks: [] });
let n = 0;
const add = (rooms, id, words) => rooms.card(id, { add: { words }, requestId: `card-add-${++n}-${words.length}xxxx` });
const change = (rooms, id, what) => rooms.card(id, { ...what, requestId: `card-change-${++n}` });
const cards = async (rooms, id) => (await rooms.read(id)).cards;
const column = async (rooms, id, card) => (await cards(rooms, id)).find((c) => c.id === card)?.column;

describe('board', { concurrency: 3 }, () => {
  test('three wishes mid-round become cards and every earlier card still finishes, in order', async (t) => {
    const w = world(t);
    const hold = gate();
    let held = true;
    const runner = fakeRunner({ plan: noPolish, reply: intake, work: async (a, good) => (held && (await hold.wait(a.signal)), good(a)) });
    const rooms = w.engine(runner);
    const { room } = await rooms.create(body());
    await add(rooms, room.id, 'the first card');
    await rooms.control(room.id, { do: 'start' });
    await until(() => runner.of('work').length === 1);
    const running = runner.of('work')[0];
    for (const [i, x] of ['glow', 'dots', 'waves'].entries()) {
      await rooms.say(room.id, { text: `Please add ${x}`, requestId: `say-0000000${i}` });
      await until(async () => (await cards(rooms, room.id)).length === i + 2);
    }
    assert.equal(running.signal.aborted, false, 'a new wish never steers');
    assert.equal(await column(rooms, room.id, 'c1'), 'now');
    const said = (await rooms.read(room.id)).messages.filter((m) => m.cards);
    assert.equal(said.length, 3);
    assert.match(said[0].text, /^Added 1 to the board: glow\./);
    assert.deepEqual(said[0].cards, ['c2']);
    held = false;
    hold.open();
    await until(async () => (await cards(rooms, room.id)).every((c) => c.column === 'done'));
    const done = (await cards(rooms, room.id)).sort((a, b) => a.doneAt - b.doneAt);
    assert.deepEqual(done.map((c) => c.id), ['c1', 'c2', 'c3', 'c4']);
    assert.equal(done[1].words, 'Please add glow');
    assert.ok(done.every((c) => c.proof));
    await rooms.control(room.id, { do: 'pause' });
  });

  test('"now" saves and parks the running card, does the new one, then goes on with the parked one', async (t) => {
    const w = world(t);
    let firstTry = true;
    const runner = fakeRunner({
      plan: noPolish, reply: intake,
      work: (a, good) => {
        if (cardIn(a) !== 'c1') return good(a);
        if (firstTry) {
          firstTry = false;
          fs.writeFileSync(path.join(a.cwd, 'half.txt'), 'half done\n');
          return new Promise(() => {});
        }
        assert.equal(fs.readFileSync(path.join(a.cwd, 'half.txt'), 'utf8'), 'half done\n');
        return good(a);
      },
    });
    const rooms = w.engine(runner);
    const { room } = await rooms.create(body());
    await add(rooms, room.id, 'the slow one');
    await rooms.control(room.id, { do: 'start' });
    await until(() => !firstTry);
    await rooms.say(room.id, { text: 'Please add dark mode now', requestId: 'say-00000001' });
    await until(async () => (await column(rooms, room.id, 'c1')) === 'parked');
    assert.match((await cards(rooms, room.id)).find((c) => c.id === 'c1').why, /dark mode/);
    await until(async () => (await column(rooms, room.id, 'c1')) === 'done');
    assert.equal(await column(rooms, room.id, 'c2'), 'done');
    const order = runner.of('work').map(cardIn).filter(Boolean);
    assert.deepEqual(order.slice(0, 3), ['c1', 'c2', 'c1']);
    await rooms.control(room.id, { do: 'pause' });
  });

  test('under pressure every open card is still in every prompt; only the owner removes one', async (t) => {
    const w = world(t);
    const runner = fakeRunner({ plan: noPolish, work: () => new Promise(() => {}) });
    const rooms = w.engine(runner);
    const { room } = await rooms.create(body({ goal: 'g'.repeat(4000), style: 's'.repeat(1000) }));
    for (let i = 1; i <= 120; i++) await add(rooms, room.id, `wish number ${i} ${'very long '.repeat(40)}`);
    await rooms.control(room.id, { do: 'start' });
    await until(() => runner.of('work').length >= 1);
    for (const call of runner.calls) {
      for (let i = 1; i <= 120; i++) assert.ok(call.prompt.includes(`[c${i}]`), `${call.task} lost c${i}`);
      assert.ok(call.prompt.length < 36_000);
    }
    const before = await rooms.read(room.id);
    await change(rooms, room.id, { id: 'c7', remove: true });
    const since = await rooms.read(room.id, { since: before.rev });
    assert.equal(since.cards.find((c) => c.id === 'c7').column, 'removed');
    assert.ok(!(await cards(rooms, room.id)).some((c) => c.id === 'c7'));
    assert.ok(!(await rooms.read(room.id, { since: since.rev })).cards.some((c) => c.id === 'c7'));
    await change(rooms, room.id, { id: 'c9', move: { column: 'next', before: 'c8' } });
    const next = (await cards(rooms, room.id)).filter((c) => c.column === 'next').map((c) => c.id);
    assert.ok(next.indexOf('c9') < next.indexOf('c8'));
    await change(rooms, room.id, { id: 'c10', words: 'shorter' });
    assert.equal((await cards(rooms, room.id)).find((c) => c.id === 'c10').words, 'shorter');
    await rooms.control(room.id, { do: 'pause' });
  });

  test('a lead that makes no card of the goal does not lose it, and later talk makes none', async (t) => {
    const w = world(t);
    const runner = fakeRunner({ plan: noPolish, work: () => new Promise(() => {}) });
    const rooms = w.engine(runner);
    const id = await start(rooms);
    await until(() => runner.of('work').length === 1);
    assert.equal(cardIn(runner.of('work')[0]), 'c1');
    await rooms.say(id, { text: 'nice, thanks', requestId: 'say-00000001' });
    await until(() => runner.of('reply').length === 2);
    await until(async () => (await rooms.read(id)).messages.filter((m) => m.to?.[0] === 'owner').length === 2);
    assert.deepEqual((await cards(rooms, id)).map((c) => c.words), [body().goal]);
    assert.equal((await rooms.read(id)).room.round, 1);
    await rooms.control(id, { do: 'pause' });
  });

  test('a wish is never lost when the lead cannot read it, and an unmet card is not done', async (t) => {
    const w = world(t);
    const runner = fakeRunner({ plan: noPolish, reply: () => 'no idea', judge: () => ({ say: 'k', verdict: 'keep', title: 't', proof: 'p', cards: [] }) });
    const rooms = w.engine(runner);
    const id = await start(rooms);
    await rooms.say(id, { text: 'make it glow', requestId: 'say-00000001' });
    await until(async () => (await cards(rooms, id)).some((c) => c.words === 'make it glow'));
    await until(async () => (await column(rooms, id, 'c1')) === 'parked');
    assert.match((await cards(rooms, id))[0].why, /three times/);
    await rooms.control(id, { do: 'pause' });
  });
});

// ---- limits ----

const HOUR = 3600_000;
const solo = MEMBERS.filter((m) => ['lead', 'w1'].includes(m.id)).map((m) => ({ ...m, harness: 'codex', model: 'gpt' }));

/** Four Codex accounts. Each work turn runs its account dry until `dry` turns have done so. */
function limited(t, { dry = 4 } = {}) {
  const w = world(t);
  const acc = [3, 1, 4, 2].map((h) => ({ id: `a-${h}`, own: true, tool: 'codex', label: `me${h}@example.com`, windows: [{ name: '5h', used: 10, resetsAt: w.clock + h * HOUR }, { name: 'week', used: 20, resetsAt: w.clock + 100 * HOUR }] }));
  // The Mac's own Codex login is used up for a long time.
  w.codex = { name: 'week', used: 99, resetsAt: w.clock + 200 * HOUR };
  let used = 0;
  const runner = fakeRunner({
    // The lead's task serves the goal's card, so the room has this one task.
    plan: () => ({ say: 'go', tasks: [{ title: 'Softer', member: 'w1', brief: 'edit', kind: 'polish', card: 'c1' }] }),
    judge: () => ({ say: 'k', verdict: 'keep', title: 't', proof: 'p', question: 'next?' }),
    work: (a, good) => {
      a.onSession('session-abcdefgh');
      if (used >= dry) return good(a);
      used++;
      fs.appendFileSync(path.join(a.cwd, 'log.txt'), `${a.member.account}\n`);
      acc.find((x) => x.id === a.member.account).windows[0].used = 96;
      return new Promise((_, no) => a.soft.addEventListener('abort', () => no(Object.assign(new Error('limit'), { code: 'limit_stop' }))));
    },
  });
  const accounts = { list: async () => ({ accounts: acc }) };
  const notes = [];
  const engine = () => w.engine(runner, { accounts, notify: (x) => notes.push(x) });
  const resting = (rooms, id) => until(async () => (await stateOf(rooms, id)) === 'resting');
  const soonest = () => acc.find((a) => a.id === 'a-1');
  return { w, acc, runner, engine, notes, resting, soonest };
}

describe('limits', { concurrency: 3 }, () => {
  test('four accounts run dry one after another, the room rests, then goes on at the reset in the same task and session', async (t) => {
    const s = limited(t);
    const rooms = s.engine();
    const id = await start(rooms, { members: solo, useAllAccounts: true });
    await s.resting(rooms, id);
    const work = s.runner.of('work');
    assert.deepEqual(work.map((c) => c.member.account), ['a-1', 'a-2', 'a-3', 'a-4']); // soonest reset first
    assert.deepEqual(work.map((c) => c.resume), [undefined, undefined, undefined, undefined]); // a session never crosses accounts
    const r = await rooms.read(id);
    assert.equal(r.room.resumeAt, s.soonest().windows[0].resetsAt + 60_000);
    assert.match(r.room.restingWhy, /Codex, me1…@example\.com/);
    assert.ok(!JSON.stringify(r).includes('me1@example.com'));
    assert.deepEqual(r.room.budget.accounts.map((a) => a.state), ['resting', 'resting', 'resting', 'resting', 'resting']); // four and the default login
    assert.equal(r.room.members.find((m) => m.id === 'w1').waitingUntil, r.room.resumeAt);
    assert.equal(s.notes.length, 1);
    await rooms.tick();
    assert.equal(await stateOf(rooms, id), 'resting'); // not yet
    s.w.clock = r.room.resumeAt + 1000;
    s.soonest().windows[0] = { name: '5h', used: 0, resetsAt: s.w.clock + 5 * HOUR };
    await rooms.tick();
    await until(async () => (await stateOf(rooms, id)) === 'asking');
    const done = await rooms.read(id);
    assert.equal(done.room.round, 1);
    assert.equal(done.tasks.length, 1);
    assert.equal(done.tasks[0].state, 'done');
    assert.equal(s.runner.of('work')[4].member.account, 'a-1');
    assert.equal(s.runner.of('work')[4].resume, 'session-abcdefgh');
    assert.equal(s.runner.of('plan').length, 1);
    assert.equal(s.notes.at(-1).text, 'Going on again.');
  });

  test('closed while resting and started after the reset: it goes on by itself', async (t) => {
    const s = limited(t);
    const rooms = s.engine();
    const id = await start(rooms, { members: solo, useAllAccounts: true });
    await s.resting(rooms, id);
    await rooms.close();
    s.w.clock += 9 * HOUR; // the Mac slept through it
    for (const a of s.acc) a.windows[0] = { name: '5h', used: 0, resetsAt: s.w.clock + 5 * HOUR };
    const again = s.engine();
    await again.tick();
    await until(async () => (await stateOf(again, id)) === 'asking');
    assert.equal(s.runner.of('work').length, 5);
    assert.equal((await again.read(id)).tasks[0].state, 'done');
  });

  test('no reading at the reset: again in 5 minutes, then every 15', async (t) => {
    const s = limited(t);
    const rooms = s.engine();
    const id = await start(rooms, { members: solo, useAllAccounts: true });
    await s.resting(rooms, id);
    const first = (await rooms.read(id)).room.resumeAt;
    for (const a of s.acc) a.windows = [];
    s.w.clock = first + 5 * HOUR; // past every reset
    await rooms.tick();
    let r = (await rooms.read(id)).room;
    assert.equal(r.state, 'resting');
    assert.ok(Math.abs(r.resumeAt - s.w.clock - 5 * 60_000) < 1000);
    s.w.clock = r.resumeAt + 1;
    await rooms.tick();
    r = (await rooms.read(id)).room;
    assert.equal(r.state, 'resting');
    assert.ok(Math.abs(r.resumeAt - s.w.clock - 15 * 60_000) < 1000);
    for (const a of s.acc) a.windows = [{ name: '5h', used: 0, resetsAt: s.w.clock + 5 * HOUR }];
    s.w.clock = r.resumeAt + 1;
    await rooms.tick();
    await until(async () => (await stateOf(rooms, id)) === 'asking');
  });

  test('a stand-in takes over, and only who has to wait waits', async (t) => {
    const s = limited(t, { dry: 99 });
    const rooms = s.engine();
    const members = solo.map((m) => (m.id === 'w1' ? { ...m, standIn: [{ harness: 'claude', model: 'sonnet' }] } : m));
    s.runner.run = ((run) => (a) => (a.task === 'work' && a.member.harness === 'claude'
      ? (s.runner.calls.push(a), fs.appendFileSync(path.join(a.cwd, 'log.txt'), 'claude\n'), Promise.resolve({ text: '{"say":"did it"}' })) : run(a)))(s.runner.run.bind(s.runner));
    const id = await start(rooms, { members, useAllAccounts: true });
    await until(() => s.runner.of('work').some((c) => c.member.harness === 'claude'));
    // The lead's four accounts are used up by now, so the round rests at the judge, with the work kept.
    await s.resting(rooms, id);
    assert.equal((await rooms.read(id)).tasks[0].state, 'checking');
    assert.equal(s.runner.of('work').length, 5);
  });
});

describe('a round that reads well', { concurrency: 2 }, () => {
  test('tasks that build on each other run in turn on the result before them', async (t) => {
    const w = world(t);
    const seen = {};
    let open = 0;
    const runner = fakeRunner(oneRound({
      plan: () => ({
        say: 'go',
        tasks: [
          { title: 'base', member: 'w1', brief: 'b', kind: 'polish', card: 'c1' },
          { title: 'on top', member: 'w1', brief: 'b', kind: 'polish', card: 'c2' },
          { title: 'uses it', member: 'w2', brief: 'b', kind: 'polish', after: 2 },
        ],
      }),
      work: async (a) => {
        const title = ['base', 'on top', 'uses it'].find((x) => a.prompt.includes(`\n${x}\nb\n`));
        assert.equal(++open, 1, 'dependent tasks never run side by side');
        seen[title] = fs.existsSync(path.join(a.cwd, 'list.txt')) ? fs.readFileSync(path.join(a.cwd, 'list.txt'), 'utf8') : '';
        await new Promise((r) => setTimeout(r, 30));
        fs.appendFileSync(path.join(a.cwd, 'list.txt'), `${title}\n`);
        open--;
        return { say: 'done' };
      },
    }));
    const rooms = w.engine(runner);
    const { room } = await rooms.create(body());
    const id = room.id;
    await add(rooms, id, 'first');
    await add(rooms, id, 'second');
    await rooms.control(id, { do: 'start' });
    await until(async () => (await stateOf(rooms, id)) === 'asking');
    assert.deepEqual(seen, { base: '', 'on top': 'base\n', 'uses it': 'base\non top\n' });
    assert.ok((await rooms.read(id)).tasks.every((x) => x.state === 'done'));
  });

  test('the room tells them the check ran, asks for short chat, and a leftover becomes a card', async (t) => {
    const w = world(t);
    w.check = ['npm', 'test'];
    const runner = fakeRunner(oneRound({
      judge: (a) => ({
        say: 'Good.', verdict: 'keep', title: 't', proof: 'p', cards: met(a), question: 'next?',
        leftovers: [{ title: 'Fix toString', words: 'fix toString', fix: true }, { title: 'A chat bot', words: 'add a bot' }],
      }),
    }));
    runner.check = async () => ({ ok: true, text: 'ok' });
    const rooms = w.engine(runner);
    const id = await start(rooms);
    await until(async () => (await stateOf(rooms, id)) === 'asking');
    assert.ok(runner.calls.every((c) => /one or two short, plain sentences/.test(c.system)));
    assert.match(runner.of('work')[0].prompt, /The room runs the check for you/);
    for (const c of [...runner.of('verdict'), ...runner.of('judge')]) assert.match(c.prompt, /The room ran "npm test" on this round's result: it passed\./);
    const list = await cards(rooms, id);
    assert.equal(list.find((c) => c.title === 'Fix toString').column, 'parked'); // the lead suggests, the owner decides
    assert.equal(list.find((c) => c.title === 'A chat bot').column, 'parked');
    assert.equal(list.find((c) => c.title === 'Fix toString').from, 'lead');
  });
});

// ---- accounts that cannot work ----

const noCredits = () => Promise.reject(Object.assign(new Error('has no credits'), { code: 'unusable' }));

describe('accounts', { concurrency: 2 }, () => {
  test('an Orca account is shown but never used, and its numbers are not the default login\'s', async (t) => {
    const w = world(t);
    const accounts = { list: async () => ({ accounts: [{ id: 'a-orca', tool: 'codex', label: 'team@example.com', windows: [{ name: '5h', used: 99, resetsAt: w.clock + 1e7 }] }] }) };
    const runner = fakeRunner(oneRound());
    const rooms = w.engine(runner, { accounts });
    const id = await start(rooms, { members: solo });
    await until(async () => (await stateOf(rooms, id)) === 'asking');
    assert.ok(runner.calls.every((c) => c.member.account === undefined));
    const list = (await rooms.read(id)).room.budget.accounts;
    const orca = list.find((a) => a.id === 'a-orca');
    assert.deepEqual([orca.state, orca.why, orca.windows], ['unavailable', 'Sign in once in Crew to use it here.', []]);
    assert.deepEqual(list.find((a) => a.label === 'default login').windows, [{ name: '5h', used: 10 }]);
  });

  test('no credits: the next account takes the task; nothing is undone or counted', async (t) => {
    const w = world(t);
    const accounts = { list: async () => ({ accounts: [{ id: 'a-own', own: true, tool: 'codex', label: 'team 1', windows: [{ name: '5h', used: 1 }] }] }) };
    const runner = fakeRunner(oneRound({ work: (a, good) => (a.member.account === 'a-own' ? noCredits() : good(a)) }));
    const rooms = w.engine(runner, { accounts });
    const id = await start(rooms, { members: solo, useAllAccounts: true });
    await until(async () => (await stateOf(rooms, id)) === 'asking');
    assert.deepEqual(runner.of('work').map((c) => c.member.account), ['a-own', undefined, undefined]); // tried once, then both tasks on the next
    // and nothing was lost
    const r = await rooms.read(id);
    assert.equal(r.room.round, 1);
    assert.equal(r.tasks[0].state, 'done');
  });

  test('when nothing can work the owner is asked once, and the round carries on afterwards', async (t) => {
    const w = world(t);
    let fixed = false;
    const runner = fakeRunner(oneRound({ work: (a, good) => (fixed ? good(a) : noCredits()) }));
    const rooms = w.engine(runner);
    const id = await start(rooms, { members: solo });
    const ask = "Codex can't work: the default login has no credits. Add an account or choose who takes over.";
    const asked = async () => (await rooms.read(id)).messages.filter((m) => m.text === ask).length;
    await until(async () => (await stateOf(rooms, id)) === 'asking');
    assert.equal(await asked(), 1);
    await rooms.control(id, { do: 'resume' });
    await until(async () => runner.of('work').length === 2 && (await stateOf(rooms, id)) === 'asking');
    assert.equal(await asked(), 1);
    fixed = true;
    await rooms.say(id, { text: 'added credits', requestId: 'say-00000001' });
    await until(async () => (await rooms.read(id)).tasks[0].state === 'done');
    const r = await rooms.read(id);
    assert.equal(r.room.round, 1);
    assert.ok(!r.messages.some((m) => /undone|did not finish/.test(m.text)));
  });

  test('out of credits account with free windows is never picked; rooms with other accounts go on at once', async (t) => {
    const w = world(t);
    const marked = [];
    const list = [
      { id: 'a-nocred', own: true, tool: 'codex', label: 'empty', state: 'out of credits', windows: [{ name: '5h', used: 5 }] },
      { id: 'a-good', own: true, tool: 'codex', label: 'good', state: 'ok', windows: [{ name: '5h', used: 5 }] },
    ];
    const accounts = { list: async () => ({ accounts: list }), markOutOfCredits: (id) => marked.push(id) };
    const runner = fakeRunner(oneRound({
      work: (a, good) => (a.member.account === 'a-good' ? good(a) : noCredits()),
    }));
    const rooms = w.engine(runner, { accounts });
    const id1 = await start(rooms, { members: solo, requestId: 'req-cred-room-1' });
    await until(async () => (await stateOf(rooms, id1)) === 'asking');
    assert.ok(runner.calls.every((c) => c.member.account === 'a-good'));
    assert.equal(runner.of('work').length, 2);

    // Another room with a-good goes on even if another account fails with out of credits
    list[0].state = 'ok';
    const runner2 = fakeRunner(oneRound({
      work: (a, good) => (a.member.account === 'a-nocred' ? noCredits() : good(a)),
    }));
    const rooms2 = w.engine(runner2, { accounts });
    const id2 = await start(rooms2, { members: solo, useAllAccounts: true, requestId: 'req-cred-room-2' });
    await until(async () => (await stateOf(rooms2, id2)) === 'asking');
    assert.deepEqual(marked, ['a-nocred']);
    assert.equal(runner2.of('judge').length, 1);
  });
});

test('without "use all my accounts" a member stays on one account and waits for it', async (t) => {
  const s = limited(t);
  s.w.codex.used = 10; // the default login has room too
  const rooms = s.engine();
  const id = await start(rooms, { members: solo });
  await s.resting(rooms, id);
  assert.deepEqual(s.runner.of('work').map((c) => c.member.account), ['a-1']);
  const r = await rooms.read(id);
  assert.equal(r.room.useAllAccounts, false);
  assert.equal(r.room.resumeAt, s.soonest().windows[0].resetsAt + 60_000);
});

test('a named account that is gone or refuses stops the room with its plain message', async (t) => {
  const w = world(t);
  const list = [{ id: 'a-one', own: true, tool: 'codex', label: 'team 1', windows: [{ name: '5h', used: 1 }] }];
  const runner = fakeRunner();
  const rooms = w.engine(runner, { accounts: { list: async () => ({ accounts: list }) } });
  const members = solo.map((m) => ({ ...m, account: 'a-gone' }));
  const id = await start(rooms, { members, useAllAccounts: true });
  await until(async () => (await stateOf(rooms, id)) === 'asking');
  assert.equal(runner.calls.length, 0);
  assert.ok((await rooms.read(id)).messages.some((m) => m.text === "Codex can't work: the chosen account was removed. Add an account or choose who takes over."));
});

// ---- what only the owner may allow ----

describe('owner only', { concurrency: 2 }, () => {
  test('a pause is checked at every turn, not only when the room is made', async (t) => {
    const w = world(t);
    let paused = false;
    const runner = fakeRunner(oneRound({ work: async (a, good) => ((paused = true), good(a)) }));
    const rooms = w.engine(runner, { paused: (h) => (paused && h === 'codex' ? 'no' : null) });
    const id = await start(rooms, { members: solo });
    await until(async () => (await stateOf(rooms, id)) === 'asking');
    assert.equal(runner.of('work').length, 1);
    assert.equal(runner.of('judge').length, 0);
    assert.ok((await rooms.read(id)).messages.some((m) => /is paused by you/.test(m.text)));
  });

  test('unknown usage is not used until the owner says "use it"', async (t) => {
    const w = world(t);
    w.codex = undefined;
    const runner = fakeRunner(oneRound());
    const rooms = w.engine(runner);
    const id = await start(rooms, { members: solo });
    await until(async () => (await stateOf(rooms, id)) === 'asking');
    assert.equal(runner.calls.length, 0);
    assert.equal((await rooms.read(id)).room.budget.accounts[0].state, 'unavailable');
    await rooms.say(id, { text: 'use it', requestId: 'say-00000001' });
    await until(() => runner.of('judge').length === 1);
    assert.deepEqual((await rooms.read(id)).cards.map((c) => c.words), [body().goal]);
  });

  test('taking a yes back parks its card and stops its work; a lead card is not the owner\'s words', async (t) => {
    const w = world(t);
    const runner = fakeRunner({
      scout: () => ({ say: 'x', finds: [], ideas: [{ title: 'Dots', why: 'cool' }] }),
      plan: noPolish,
      work: (a, good) => (cardIn(a) === 'c1' ? good(a) : new Promise(() => {})),
    });
    const rooms = w.engine(runner);
    const id = await start(rooms);
    const idea = await until(async () => (await rooms.read(id)).ideas[0]);
    await rooms.idea(id, { idea: idea.id, answer: 'yes' });
    await until(() => runner.of('work').some((c) => cardIn(c) === 'c2'));
    const call = runner.of('work').find((c) => cardIn(c) === 'c2');
    assert.match(call.prompt, /suggested by scout and approved by the owner/);
    await rooms.idea(id, { idea: idea.id, answer: 'no' });
    await until(() => call.signal.aborted);
    assert.equal(await column(rooms, id, 'c2'), 'parked');
    await rooms.control(id, { do: 'pause' });
  });

  const OLD = "import test from 'node:test';\nimport { greet } from './greet.mjs';\ntest('greets', () => greet('Bo'));\n";
  const testRepo = (w) => {
    w.check = ['npm', 'test'];
    fs.writeFileSync(path.join(w.repo, 'package.json'), '{"scripts":{"test":"node --test"}}');
    fs.writeFileSync(path.join(w.repo, 'a.test.mjs'), OLD);
    sh(w.repo, 'add', '-A');
    sh(w.repo, 'commit', '-q', '-m', 'pkg');
  };

  test('tests that were only added to go on without asking, with one quiet line', async (t) => {
    const w = world(t);
    testRepo(w);
    const runner = fakeRunner(oneRound({ work: (a, good) => (fs.writeFileSync(path.join(a.cwd, 'a.test.mjs'), OLD.replace('{ greet }', '{ greet, bye }') + "test('says bye', () => bye('Bo'));\n"), good(a)) }));
    const overlays = [];
    runner.check = async ({ overlay }) => (overlay && overlays.push(overlay), { ok: true, passed: overlay ? 1 : 2, text: 'ok' });
    runner.check = ((check) => async (x) => (x.cwd.endsWith('-read') ? { ok: true, passed: 1, text: 'ok' } : check(x)))(runner.check);
    const rooms = w.engine(runner);
    const id = await start(rooms);
    await until(async () => (await stateOf(rooms, id)) === 'asking');
    const r = await rooms.read(id);
    assert.ok(r.messages.some((m) => m.text === 'Added 1 test, your old ones still pass.'), JSON.stringify(r.messages.map((m) => m.text)));
    assert.equal(r.results.length, 1);
    assert.deepEqual(overlays[0].restore, ['a.test.mjs']);
  });

  test('a weakened test waits for the owner while the other card goes on', async (t) => {
    const w = world(t);
    testRepo(w);
    const runner = fakeRunner({
      plan: noPolish,
      work: (a, good) => {
        if (cardIn(a) === 'c1') fs.writeFileSync(path.join(a.cwd, 'a.test.mjs'), OLD.replace("greet('Bo'));", "{ return; });") + "test('new', () => {});\n");
        fs.writeFileSync(path.join(a.cwd, `${cardIn(a)}.txt`), 'x\n');
        return { say: 'done' };
      },
    });
    runner.check = async () => ({ ok: true, passed: 2, text: 'ok' });
    const rooms = w.engine(runner);
    const { room } = await rooms.create(body());
    await add(rooms, room.id, 'first');
    await add(rooms, room.id, 'second');
    await rooms.control(room.id, { do: 'start' });
    await until(async () => (await column(rooms, room.id, 'c2')) === 'done' && (await stateOf(rooms, room.id)) === 'asking');
    const branch = `crew/room-${room.id}`;
    let files = sh(w.repo, 'ls-tree', '--name-only', branch);
    assert.ok(files.includes('c2.txt') && !files.includes('c1.txt'));
    const held = (await cards(rooms, room.id)).find((c) => c.id === 'c1');
    assert.equal(held.column, 'parked');
    assert.match(held.why, /Waiting for your answer: it changes the tests \(a\.test\.mjs\)/);
    assert.ok((await rooms.read(room.id)).messages.some((m) => /"accept tests" or "keep my tests"\. The rest goes on/.test(m.text)));
    await rooms.say(room.id, { text: 'accept tests', requestId: 'say-00000001' });
    await until(async () => (await column(rooms, room.id, 'c1')) === 'done');
    files = sh(w.repo, 'ls-tree', '--name-only', branch);
    assert.ok(files.includes('c1.txt'), files);
    await rooms.control(room.id, { do: 'pause' }).catch(() => {});
  });

  for (const answer of ['take it anyway', 'leave it']) {
    test(`done with finished, unchecked work says where it is: "${answer}"`, async (t) => {
      const w = world(t);
      const runner = fakeRunner({ plan: noPolish, work: (a, good) => (fs.writeFileSync(path.join(a.cwd, 'made.txt'), 'x\n'), good(a)), judge: () => new Promise(() => {}) });
      const rooms = w.engine(runner, { graceMs: 50 });
      const id = await start(rooms);
      await until(() => runner.of('judge').length === 1);
      await rooms.control(id, { do: 'done' });
      await until(async () => (await stateOf(rooms, id)) === 'done');
      const r = await rooms.read(id);
      const branch = `crew/room-${id}`;
      assert.equal(sh(w.repo, 'rev-parse', branch), sh(w.repo, 'rev-parse', 'main'));
      const [left] = r.room.unchecked;
      assert.equal(left.branch, `${branch}-r1-t1`);
      assert.ok(r.messages.some((m) => m.text.includes(`Finished but not checked, so not in ${branch}`) && m.text.includes(left.branch)));
      await rooms.say(id, { text: answer, requestId: 'say-00000001' });
      const after = await rooms.read(id);
      assert.equal(after.room.unchecked, undefined);
      const taken = answer === 'take it anyway';
      assert.equal(sh(w.repo, 'ls-tree', '--name-only', branch).includes('made.txt'), taken);
      assert.equal(after.cards[0].column === 'done', taken);
      sh(w.repo, 'rev-parse', '--verify', left.branch); // never deleted
    });
  }

  test('fewer passing tests than before is never a pass', async (t) => {
    const w = world(t);
    w.check = ['node', '--test'];
    const runner = fakeRunner();
    runner.check = async ({ cwd }) => ({ ok: true, passed: cwd.endsWith('-read') ? 5 : 4, text: 'ok' });
    const rooms = w.engine(runner);
    const id = await start(rooms);
    await until(async () => (await rooms.read(id)).messages.some((m) => /fewer tests passed \(4 tests passed, 5 before\)/.test(m.text)));
    assert.equal(sh(w.repo, 'rev-parse', `crew/room-${id}`), sh(w.repo, 'rev-parse', 'main'));
    await rooms.control(id, { do: 'pause' }).catch(() => {});
  });

  for (const how of ['removed', 'yes taken back']) {
    test(`a card ${how} after its worker finished does not land`, async (t) => {
      const w = world(t);
      const hold = gate();
      const runner = fakeRunner({
        scout: () => ({ say: 'x', finds: [], ideas: [{ title: 'Dots', why: 'cool' }] }),
        plan: noPolish,
        work: (a, good) => (cardIn(a) === 'c2' ? (fs.writeFileSync(path.join(a.cwd, 'unwanted.txt'), 'x\n'), { say: 'done' }) : good(a)),
        judge: async (a, good) => (await hold.wait(a.signal), good(a)),
      });
      const rooms = w.engine(runner);
      const id = await start(rooms);
      const idea = await until(async () => (await rooms.read(id)).ideas[0]);
      await rooms.idea(id, { idea: idea.id, answer: 'yes' });
      // Stop the round that built c2 at its judge, after the worker is done and the work is combined.
      hold.open();
      const late = gate();
      runner.run = ((run) => async (a) => (a.task === 'judge' && /Cards of this round:[^<]*\[c2\]/.test(a.prompt) && (await late.wait(a.signal)), run(a)))(runner.run.bind(runner));
      await until(async () => (await column(rooms, id, 'c2')) === 'check' && (await rooms.read(id)).room.members.some((m) => m.id === 'lead' && m.doing === 'Judging the round'));
      if (how === 'removed') await change(rooms, id, { id: 'c2', remove: true });
      else await rooms.idea(id, { idea: idea.id, answer: 'no' });
      late.open();
      await until(async () => (await rooms.read(id)).messages.some((m) => /Taken out again/.test(m.text)));
      await until(async () => (await rooms.read(id)).messages.some((m) => /^Round \d was undone|^Kept:/.test(m.text)));
      assert.ok(!sh(w.repo, 'ls-tree', '--name-only', `crew/room-${id}`).includes('unwanted.txt'));
      await rooms.control(id, { do: 'pause' }).catch(() => {});
    });
  }

  test('Codex works only with the owner\'s plain yes, never with push, and its secrets do not land', async (t) => {
    const w = world(t);
    const rooms = w.engine(fakeRunner(oneRound({ work: (a, good) => (fs.writeFileSync(path.join(a.cwd, 'k.txt'), `AKIA${'ABCDEFGHIJKLMNOP'}\n`), good(a)) })));
    await assert.rejects(rooms.create(body({ allowCodexWorkers: false })), /Codex can read other files on this Mac\. Allow it/);
    await assert.rejects(rooms.create(body({ push: true })), /cannot push/);
    const id = await start(rooms);
    await until(async () => (await rooms.read(id)).messages.some((m) => /looks like a secret/.test(m.text)));
    assert.ok(!sh(w.repo, 'ls-tree', '--name-only', `crew/room-${id}`).includes('k.txt'));
    await rooms.control(id, { do: 'pause' }).catch(() => {});
  });

  test('one idea of the lead\'s own per round, said openly', async (t) => {
    const w = world(t);
    const runner = fakeRunner(oneRound({ plan: () => ({ say: 'go', tasks: [{ title: 'goal', member: 'w1', brief: 'b', kind: 'polish', card: 'c1' }, { title: 'mine', member: 'w1', brief: 'b', kind: 'polish' }, { title: 'more of mine', member: 'w2', brief: 'b', kind: 'polish' }] }) }));
    const rooms = w.engine(runner);
    const id = await start(rooms);
    await until(async () => (await stateOf(rooms, id)) === 'asking');
    const r = await rooms.read(id);
    assert.deepEqual(r.tasks.map((x) => x.title), ['goal', 'mine']);
    assert.ok(r.messages.some((m) => m.text === 'One idea of my own this round: mine.'));
  });

  for (const [answer, kept] of [['delete them', true], ['keep them', false]]) {
    test(`a round that deletes files asks first: "${answer}"`, async (t) => {
      const w = world(t);
      const runner = fakeRunner(oneRound({ work: (a, good) => (fs.rmSync(path.join(a.cwd, 'app.txt'), { force: true }), good(a)) }));
      const rooms = w.engine(runner);
      const id = await start(rooms);
      await until(async () => (await stateOf(rooms, id)) === 'asking');
      const branch = `crew/room-${id}`;
      assert.match((await rooms.read(id)).messages.at(-1).text, /deletes 1 file\(s\): app\.txt/);
      assert.equal(sh(w.repo, 'rev-parse', branch), sh(w.repo, 'rev-parse', 'main'));
      await rooms.say(id, { text: answer, requestId: 'say-00000001' });
      await until(async () => (await rooms.read(id)).messages.some((m) => /^(Kept:|Round 1 was undone)/.test(m.text)));
      assert.equal(sh(w.repo, 'ls-tree', '--name-only', branch).includes('app.txt'), !kept);
      await rooms.control(id, { do: 'pause' }).catch(() => {});
    });
  }
});

describe('this Mac', { concurrency: 2 }, () => {
  test('an internal error pauses the room at once with a plain sentence; no round is spent', async (t) => {
    const w = world(t);
    let fixed = false;
    const broken = Object.assign(new Error('EEXIST: file already exists, mkdir /tmp/claude-501'), { code: 'broken' });
    const runner = fakeRunner(oneRound({ work: (a, good) => (fixed ? good(a) : Promise.reject(broken)) }));
    const rooms = w.engine(runner);
    const id = await start(rooms, { members: MEMBERS.filter((m) => m.harness === 'claude') });
    await until(async () => (await stateOf(rooms, id)) === 'paused');
    let r = await rooms.read(id);
    assert.match(r.messages.at(-1).text, /^Claude can't start on this Mac: EEXIST.*paused/);
    assert.equal(r.room.round, 1);
    assert.ok(!r.messages.some((m) => /undone|did not finish|without a real gain/.test(m.text)));
    fixed = true;
    await rooms.control(id, { do: 'resume' });
    await until(async () => (await stateOf(rooms, id)) === 'asking');
    r = await rooms.read(id);
    assert.equal(r.room.round, 1);
    assert.equal(r.results.length, 1);
  });

  test('Antigravity: only the windows of the member\'s own model family count', async (t) => {
    const w = world(t);
    const runner = fakeRunner(oneRound());
    runner.harnesses = ['claude', 'codex', 'antigravity'];
    const general = { get: () => ({ tools: [{ id: 'claude', windows: [{ name: '5h', used: 1 }] }, { id: 'antigravity', windows: [{ name: '5h', used: 10 }, { name: 'week', used: 20 }, { name: '5h other', used: 100 }, { name: 'week other', used: 100 }] }] }) };
    const rooms = w.engine(runner, { limits: general });
    const members = [...MEMBERS.filter((m) => m.harness === 'claude'), { id: 'neon', role: 'advisor', name: 'Neon', harness: 'antigravity', model: 'gemini-4-argon-high', job: 'Look' }];
    const id = await start(rooms, { members });
    await until(async () => (await stateOf(rooms, id)) === 'asking');
    assert.equal(runner.of('advice').length, 1);
    const listed = (await rooms.read(id)).room.budget.accounts.filter((a) => a.tool === 'antigravity');
    assert.deepEqual(listed.map((a) => [a.state, a.windows.map((x) => x.name)]), [['free', ['5h', 'week']]]);
    // a Claude model on Antigravity is in the other family, which is full
    const id2 = await start(rooms, { members: members.map((m) => (m.id === 'neon' ? { ...m, model: 'claude-opus-5-5-high' } : m)), requestId: 'req-create-2' });
    await until(async () => (await rooms.read(id2)).messages.some((m) => /Neon is waiting/.test(m.text)));
  });
});

test('work built on a card the owner took back is done again without it', async (t) => {
  const w = world(t);
  const late = gate();
  let held = true;
  const runner = fakeRunner(oneRound({
    plan: () => ({ say: 'go', tasks: [{ title: 'first', member: 'w1', brief: 'b', kind: 'polish', card: 'c1' }, { title: 'on top', member: 'w1', brief: 'b', kind: 'polish', card: 'c2' }] }),
    work: (a, good) => (fs.writeFileSync(path.join(a.cwd, `${cardIn(a)}.txt`), 'x\n'), { say: 'done' }),
    judge: async (a, good) => (held && (await late.wait(a.signal)), good(a)),
  }));
  const rooms = w.engine(runner);
  const { room } = await rooms.create(body());
  await add(rooms, room.id, 'first');
  await add(rooms, room.id, 'second');
  await rooms.control(room.id, { do: 'start' });
  await until(() => runner.of('judge').length === 1);
  held = false;
  await change(rooms, room.id, { id: 'c1', remove: true });
  late.open();
  await until(async () => (await column(rooms, room.id, 'c2')) === 'done');
  const files = sh(w.repo, 'ls-tree', '--name-only', `crew/room-${room.id}`);
  assert.ok(files.includes('c2.txt') && !files.includes('c1.txt'), files);
  assert.ok((await rooms.read(room.id)).messages.some((m) => /"on top" was built on work you took back/.test(m.text)));
  await rooms.control(room.id, { do: 'pause' }).catch(() => {});
});

// ---- what the owner took back stays taken back ----

const WISH = 'Add dance(name) funny line';
for (const when of ['planning', 'building', 'intake']) {
  test(`a card removed during ${when} never comes back by itself`, async (t) => {
    const w = world(t);
    const hold = gate();
    let held = true;
    // A lead that keeps insisting the removed wish is missing: as a missed wish, a task and a card.
    const missed = [{ words: WISH, title: 'Funny dance line' }];
    const runner = fakeRunner({
      plan: async (a) => (held && when === 'planning' && (await hold.wait(a.signal)), { say: 'go', missed, tasks: [{ title: 'dance(name) funny line', member: 'w1', brief: 'x', kind: 'polish' }] }),
      work: async (a, good) => (held && when === 'building' && (await hold.wait(a.signal)), good(a)),
      reply: async (a) => {
        if (!a.prompt.includes('- and tidy up')) return { say: 'ok', cards: [] };
        await hold.wait(a.signal);
        return { say: 'ok', cards: [{ words: 'and tidy up', title: 'Tidy' }, { words: 'dance(name) line that is funny', title: 'Funny dance' }] };
      },
    });
    const rooms = w.engine(runner);
    const { room } = await rooms.create(body({ goal: `${WISH}.` }));
    await rooms.control(room.id, { do: 'start' });
    assert.equal((await rooms.read(room.id)).room.members.find((m) => m.id === 'lead').doing, 'Reading what you wrote');
    await until(() => runner.of(when === 'building' ? 'work' : 'plan').length >= 1);
    if (when === 'intake') {
      await rooms.say(room.id, { text: 'and tidy up', requestId: 'say-00000001' });
      await until(() => runner.of('reply').length === 2);
    }
    await change(rooms, room.id, { id: 'c1', remove: true });
    held = false;
    hold.open();
    await until(async () => (await rooms.read(room.id)).room.round >= 3 || (await stateOf(rooms, room.id)) === 'asking');
    const list = await cards(rooms, room.id);
    assert.ok(!list.some((c) => /dance/i.test(c.title + c.words)), JSON.stringify(list.map((c) => c.words)));
    assert.match(runner.of('plan').at(-1).prompt, /Taken back by the owner \(never add, plan or build these again\): Add dance\(name\) funny line/);
    assert.ok(!(await rooms.read(room.id)).tasks.some((x) => x.round > 1 && /dance/i.test(x.title)));
    await rooms.control(room.id, { do: 'pause' }).catch(() => {});
  });
}

test('parked by hand stays parked; a near wish is asked about once', async (t) => {
  const w = world(t);
  const goal = 'Make the title glow and make the button bounce.';
  const runner = fakeRunner({
    plan: () => ({ say: 'go', tasks: [], missed: [{ words: 'the title glow and make the button', title: 'Glow button' }] }),
    reply: () => ({ say: 'ok', cards: [{ words: 'Make the title glow', title: 'Glow title' }] }),
  });
  const rooms = w.engine(runner);
  const { room } = await rooms.create(body({ goal }));
  const hold = gate();
  runner.run = ((run) => async (a) => (a.task === 'plan' && (await hold.wait(a.signal)), run(a)))(runner.run.bind(runner));
  await rooms.control(room.id, { do: 'start' });
  await until(async () => (await cards(rooms, room.id)).length === 1);
  await change(rooms, room.id, { id: 'c1', move: { column: 'parked' } });
  hold.open();
  await until(async () => (await rooms.read(room.id)).room.round >= 3 || (await stateOf(rooms, room.id)) === 'asking');
  assert.deepEqual((await cards(rooms, room.id)).map((c) => [c.title, c.column]), [['Glow title', 'parked']]);
  await rooms.control(room.id, { do: 'pause' }).catch(() => {});
});
