// Workers elsewhere, with a fake `places` and a bare repo in the temp folder as the remote.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { remoteKey } from '../../gateway/projects/git.mjs';
import { body, fakeRunner, MEMBERS, oneRound, sh, until, world } from './helpers.mjs';

function setup(t, { private: isPrivate = true, plan } = {}) {
  const w = world(t);
  const bare = path.join(w.tmp, 'remote.git');
  fs.mkdirSync(bare);
  sh(bare, 'init', '-q', '--bare');
  sh(w.repo, 'remote', 'add', 'origin', bare);
  sh(w.repo, 'push', '-q', 'origin', 'main'); // the project is already on its remote
  const key = remoteKey(bare);
  const places = {
    up: { windows: true, cloud: true }, started: [], stopped: [], jobs: new Map(), isPrivate,
    list: async () => ['windows', 'cloud'].map((place) => ({ place, ok: places.up[place], ...(places.up[place] ? {} : { why: `${place} is offline.` }), agents: ['claude', 'codex'] })),
    remote: async () => ({ repo: key, private: places.isPrivate }),
    start: async (req) => {
      if (!places.jobs.has(req.requestId)) (places.started.push(req), places.jobs.set(req.requestId, { ...req, state: 'running' }));
      return { ref: req.requestId };
    },
    check: async (ref) => {
      const job = places.jobs.get(ref);
      if (!places.up[job.place]) throw new Error('offline');
      return { state: job.state, say: 'done there' };
    },
    stop: async (ref) => (places.stopped.push(ref), { stopped: places.canStop !== false }),
    /** The other machine does the work and pushes its branch. */
    finish(job, { mark = false, file = `${job.place}.txt`, only } = {}) {
      const dir = fs.mkdtempSync(path.join(w.tmp, 'other-'));
      sh(w.tmp, 'clone', '-q', '-b', job.branch, bare, dir);
      fs.writeFileSync(path.join(dir, file), 'made elsewhere\n');
      sh(dir, 'add', '-A');
      sh(dir, 'commit', '-q', '-m', `${mark ? 'crew-done: ' : ''}work`);
      sh(dir, 'push', '-q', 'origin', job.branch);
      if (!only) places.jobs.get(job.requestId).state = 'done';
    },
  };
  const tasks = plan || [{ title: 'Softer lines', member: 'w1', brief: 'edit', kind: 'polish', card: 'c1' }];
  const runner = fakeRunner(oneRound({ plan: () => ({ say: 'go', tasks }) }));
  // Both workers on Claude: Codex has no cloud to run in.
  const members = (where) => MEMBERS.map((m) => (m.role === 'worker' ? { ...m, harness: 'claude', where } : m));
  const remoteBranches = () => sh(bare, 'for-each-ref', '--format=%(refname:short)').split('\n').filter((b) => b.startsWith('crew/'));
  const run = async (rooms, more) => {
    const { room } = await rooms.create(body(more));
    await rooms.control(room.id, { do: 'start' });
    return room.id;
  };
  const asking = (rooms, id) => until(async () => (await rooms.read(id)).room.state === 'asking');
  return { w, bare, key, places, runner, members, remoteBranches, run, asking };
}

describe('places', { concurrency: 3 }, () => {
  test('without the owner\'s yes nothing is ever pushed', async (t) => {
    const s = setup(t);
    const rooms = s.w.engine(s.runner, { places: s.places, allowCloud: true });
    await assert.rejects(rooms.create(body({ members: s.members('windows') })), /allowed to push/);
    const id = await s.run(rooms, { members: s.members('auto') });
    assert.equal((await rooms.read(id)).room.push, false);
    await s.asking(rooms, id);
    assert.equal(s.places.started.length, 0);
    assert.deepEqual(s.remoteBranches(), []);
    assert.equal(s.runner.of('work').length, 1); // on the Mac instead
  });

  test('a public or unknown remote is asked about once; the Mac works until "yes push"', async (t) => {
    // A task of the lead's own beside the goal's card, so there is still work after the yes.
    const s = setup(t, { private: null, plan: [{ title: 'Softer lines', member: 'w1', brief: 'edit', kind: 'polish' }] });
    const rooms = s.w.engine(s.runner, { places: s.places, allowCloud: true });
    await assert.rejects(rooms.create(body({ members: s.members('windows'), push: { repo: 'github.com/x/other' } })), /not the one/);
    const id = await s.run(rooms, { members: s.members('windows'), push: true });
    await s.asking(rooms, id);
    let r = await rooms.read(id);
    assert.equal(r.room.push, false);
    assert.equal(r.messages.filter((m) => m.kind === 'question' && m.text.includes(s.key)).length, 1);
    assert.deepEqual(s.remoteBranches(), []);
    await rooms.say(id, { text: 'yes please do something', requestId: 'say-00000001' });
    assert.equal((await rooms.read(id)).room.push, false);
    await s.asking(rooms, id);
    await rooms.say(id, { text: 'yes push', requestId: 'say-00000002' });
    await until(() => s.places.started.length === 1);
    assert.equal((await rooms.read(id)).room.push, true);
    const named = await rooms.create(body({ members: s.members('windows'), push: { repo: s.key }, requestId: 'req-create-2' }));
    assert.equal(named.room.push, true);
  });

  test('commits of the owner that are not pushed never leave the Mac', async (t) => {
    const s = setup(t, { plan: [{ title: 'Softer lines', member: 'w1', brief: 'edit lines.css', kind: 'polish', card: 'c1' }, { title: 'Tidy', member: 'w2', brief: 'fix secretplan.txt', kind: 'polish' }] });
    const pushed = sh(s.w.repo, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(s.w.repo, 'secretplan.txt'), 'not for the remote\n');
    sh(s.w.repo, 'add', '-A');
    sh(s.w.repo, 'commit', '-q', '-m', 'mine');
    const mine = sh(s.w.repo, 'rev-parse', 'HEAD');
    const rooms = s.w.engine(s.runner, { places: s.places, allowCloud: true });
    const id = await s.run(rooms, { members: s.members('windows'), push: true });
    await until(() => s.places.started.length === 1);
    assert.equal(s.places.started[0].head, pushed);
    s.places.finish(s.places.started[0]);
    await s.asking(rooms, id);
    const r = await rooms.read(id);
    assert.ok(r.messages.some((m) => /"Tidy" stays on the Mac: it touches secretplan\.txt/.test(m.text)));
    assert.deepEqual(s.runner.of('work').map((c) => c.member.id), ['w2']);
    assert.throws(() => sh(s.bare, 'cat-file', '-e', `${mine}^{commit}`));
    assert.ok(r.tasks.every((x) => x.state === 'done'));
  });

  test('setup lists only what works, and Codex cloud says why not', async (t) => {
    const s = setup(t);
    s.places.up.windows = false;
    const rooms = s.w.engine(s.runner, { places: s.places, allowCloud: true });
    const { places } = await rooms.places('p1');
    assert.equal(places[1].why, 'windows is offline.');
    assert.deepEqual(places[2].agents, ['claude']);
    assert.match(places[2].notes.codex, /only offers a page/);
    const members = MEMBERS.map((m) => (m.id === 'w2' ? { ...m, where: 'cloud' } : m));
    await assert.rejects(rooms.create(body({ members })), /only offers a page/);
    await assert.rejects(rooms.create(body({ members: MEMBERS.map((m) => (m.role === 'lead' ? { ...m, where: 'cloud' } : m)) })), /on the Mac/);
  });

  test('a worker on Windows gets its branch pushed, hands it back, and it is merged here', async (t) => {
    const s = setup(t);
    const main = sh(s.w.repo, 'rev-parse', 'main');
    const rooms = s.w.engine(s.runner, { places: s.places, allowCloud: true });
    const id = await s.run(rooms, { members: s.members('windows'), push: true });
    await until(() => s.places.started.length === 1);
    const job = s.places.started[0];
    assert.equal(job.branch, `crew/room-${id}-r1-t1`);
    assert.match(job.note, /crew-done:/);
    assert.match(job.note, /Softer lines/);
    assert.deepEqual(s.remoteBranches(), [job.branch]);
    s.places.finish(job);
    await s.asking(rooms, id);
    const r = await rooms.read(id);
    assert.equal(r.tasks[0].state, 'done');
    assert.equal(r.room.members.find((m) => m.id === 'w1').where, 'windows');
    assert.equal(r.room.push, true);
    assert.match(sh(s.w.repo, 'ls-tree', '--name-only', `crew/room-${id}`), /windows\.txt/);
    assert.deepEqual(s.remoteBranches(), [job.branch]); // main was never pushed
    assert.equal(sh(s.w.repo, 'rev-parse', 'main'), main);
    assert.equal(s.runner.of('work').length, 0);
  });

  test('a cloud worker is seen as done by its last commit, and only after a restart starts nothing twice', async (t) => {
    const s = setup(t);
    const rooms = s.w.engine(s.runner, { places: s.places, allowCloud: true });
    const id = await s.run(rooms, { members: s.members('cloud'), push: true });
    await until(async () => (await rooms.read(id)).messages.some((m) => /in the cloud/.test(m.text)));
    await rooms.close();
    const again = s.w.engine(s.runner, { places: s.places, allowCloud: true });
    await again.tick();
    s.places.finish(s.places.started[0], { mark: true, only: true });
    await s.asking(again, id);
    assert.equal(s.places.started.length, 1);
    assert.match(sh(s.w.repo, 'ls-tree', '--name-only', `crew/room-${id}`), /cloud\.txt/);
  });

  test('auto: heavy work goes to the cloud first, what needs Xcode stays on the Mac', async (t) => {
    const s = setup(t, { plan: [{ title: 'Softer lines', member: 'w1', brief: 'edit', kind: 'polish', card: 'c1' }, { title: 'Watch face', member: 'w2', brief: 'build in Xcode', kind: 'polish' }] });
    const rooms = s.w.engine(s.runner, { places: s.places, allowCloud: true });
    const id = await s.run(rooms, { members: s.members('auto'), push: true });
    assert.equal((await rooms.read(id)).room.members.find((m) => m.id === 'w1').where, 'cloud');
    await until(() => s.places.started.length === 1);
    assert.equal(s.places.started[0].place, 'cloud');
    s.places.finish(s.places.started[0]);
    await s.asking(rooms, id);
    assert.deepEqual(s.runner.of('work').map((c) => c.member.id), ['w2']);
  });

  test('a place that goes away: ten minutes, then the task moves from the last pushed state; the first finished wins', async (t) => {
    const s = setup(t);
    const rooms = s.w.engine(s.runner, { places: s.places, allowCloud: true });
    const id = await s.run(rooms, { members: s.members('windows'), push: true });
    await until(() => s.places.started.length === 1);
    const first = s.places.started[0];
    s.places.finish(first, { file: 'half.txt', only: true }); // pushed half way, then the PC sleeps
    s.places.up.windows = false;
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(s.places.started.length, 1); // still waiting
    s.w.clock += 11 * 60_000;
    await until(() => s.places.started.length === 2);
    const second = s.places.started[1];
    assert.equal(second.place, 'cloud');
    assert.equal(second.branch, `${first.branch}-m2`);
    assert.notEqual(second.head, first.head); // from what Windows had pushed
    s.places.finish(second);
    await s.asking(rooms, id);
    const r = await rooms.read(id);
    assert.ok(r.messages.some((m) => m.text.includes('finished first') && m.text.includes(first.branch)));
    assert.ok(s.places.stopped.includes(first.requestId));
    assert.ok(s.remoteBranches().includes(first.branch));
    assert.equal(r.tasks.length, 1);
    assert.equal(r.tasks[0].state, 'done');
  });

  test('a cloud that only offers a page is not faked, and a secret is never pushed', async (t) => {
    const s = setup(t);
    s.places.start = async () => ({ manual: true, note: 'Open the page and paste the task.' });
    const rooms = s.w.engine(s.runner, { places: s.places, allowCloud: true });
    const id = await s.run(rooms, { members: s.members('cloud'), push: true });
    await s.asking(rooms, id);
    assert.ok((await rooms.read(id)).messages.some((m) => /cannot take/.test(m.text)));
    assert.equal(s.runner.of('work').length, 1); // neither place could take it, so the Mac did

    // A secret the owner committed and never pushed stays here: the branch starts below it.
    const s2 = setup(t);
    fs.writeFileSync(path.join(s2.w.repo, '.env'), 'X=1\n');
    sh(s2.w.repo, 'add', '-A');
    sh(s2.w.repo, 'commit', '-q', '-m', 'oops');
    const rooms2 = s2.w.engine(s2.runner, { places: s2.places });
    await s2.run(rooms2, { members: s2.members('windows'), push: true });
    await until(() => s2.places.started.length === 1);
    assert.throws(() => sh(s2.bare, 'cat-file', '-e', `${s2.places.started[0].head}:.env`));
  });

  test('cloud is off until what it pushes can be checked', async (t) => {
    const s = setup(t);
    const rooms = s.w.engine(s.runner, { places: s.places });
    assert.match((await rooms.places('p1')).places[2].why, /off until/);
    await assert.rejects(rooms.create(body({ members: s.members('cloud'), push: true })), /off until/);
    const id = await s.run(rooms, { members: s.members('auto'), push: true });
    await until(() => s.places.started.length === 1);
    assert.equal(s.places.started[0].place, 'windows');
    await rooms.control(id, { do: 'pause' });
  });

  test('nothing replaces a task elsewhere before it is confirmed stopped', async (t) => {
    const s = setup(t);
    s.places.canStop = false;
    const rooms = s.w.engine(s.runner, { places: s.places, allowCloud: true });
    const id = await s.run(rooms, { members: s.members('windows'), push: true });
    await until(() => s.places.started.length === 1);
    s.places.up.windows = false;
    await new Promise((r) => setTimeout(r, 150));
    s.w.clock += 11 * 60_000;
    await until(async () => (await rooms.read(id)).messages.some((m) => /cannot be stopped from here/.test(m.text)));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(s.places.started.length, 1);
    s.w.clock += 4 * 3600_000; // given up: the card waits for the owner, it is not done again
    await until(async () => (await rooms.read(id)).cards[0].column === 'parked');
    assert.equal(s.runner.of('work').length, 0);
    await rooms.control(id, { do: 'pause' });
  });

  test('a paused tool starts nothing on the other machine either', async (t) => {
    const s = setup(t);
    let paused = true;
    const rooms = s.w.engine(s.runner, { places: s.places, paused: (h) => (paused && h === 'claude' ? 'no' : null) });
    const members = s.members('windows').map((m) => (m.role === 'worker' ? m : { ...m, harness: 'codex' }));
    const id = await s.run(rooms, { members, push: true });
    await until(async () => (await rooms.read(id)).messages.some((m) => /waits: Claude is paused by you/.test(m.text)));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(s.places.started.length, 0);
    paused = false;
    await until(() => s.places.started.length === 1);
    await rooms.control(id, { do: 'pause' });
  });
});
