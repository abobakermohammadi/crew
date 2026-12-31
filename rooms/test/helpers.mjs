// A throwaway repo and a fake runner. Nothing here starts claude or codex.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRoomGit } from '../git.mjs';
import { createRooms } from '../rooms.mjs';

export const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
export const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, env, encoding: 'utf8' }).trim();

export const MEMBERS = [
  { id: 'lead', role: 'lead', name: 'Opus', harness: 'claude', model: 'opus', job: 'Plan and judge' },
  { id: 'astra', role: 'advisor', name: 'Astra', harness: 'codex', model: 'astra', job: 'Make it cooler' },
  { id: 'scout', role: 'scout', name: 'Haiku', harness: 'claude', model: 'haiku', job: 'Look at GitHub' },
  { id: 'w1', role: 'worker', name: 'Sonnet', harness: 'claude', model: 'sonnet', job: 'Build' },
  { id: 'w2', role: 'worker', name: 'Luna', harness: 'codex', model: 'luna', job: 'Build' },
];

/** Says every card of the round is met. */
export const met = (a) => [...(a.prompt.split('Cards of this round:')[1]?.split('<data')[0].matchAll(/^\[(c\d+)\]/gm) || [])].map((m) => ({ id: m[1], met: true, proof: 'shown' }));

const answers = {
  scout: () => ({ say: 'Found one', finds: [{ name: 'lib', url: 'https://github.com/a/lib', licence: 'MIT', what: 'curves' }], ideas: [{ title: 'Dots', why: 'cool' }] }),
  // c1 is the card the goal becomes, which the first task serves.
  plan: () => ({ say: 'Polish it', tasks: [{ title: 'Softer lines', member: 'w1', brief: 'edit', kind: 'polish', card: 'c1' }, { title: 'Colours', member: 'w2', brief: 'edit', kind: 'polish' }] }),
  advice: () => ({ say: 'Check the curve' }),
  verdict: () => ({ say: 'Better' }),
  work: (a) => {
    fs.writeFileSync(path.join(a.cwd, `${a.member.id}.txt`), `work ${Math.random()}\n`);
    return { say: 'did it', reused: [{ name: 'lib', url: 'https://github.com/a/lib', licence: 'MIT', what: 'curve' }] };
  },
  judge: (a) => ({ say: 'Keep it', verdict: 'keep', title: 'Nicer lines', proof: 'screenshot', cards: met(a) }),
  reply: () => ({ say: 'On it' }),
  summary: () => ({ say: 'We made it nicer' }),
};

/** `on[task](args)` returns an object, a string, or a promise; anything missing answers well. */
export function fakeRunner(on = {}) {
  const calls = [];
  return {
    calls,
    harnesses: ['claude', 'codex'],
    of: (task) => calls.filter((c) => c.task === task),
    async run(args) {
      calls.push(args);
      const out = await (on[args.task] || answers[args.task])(args, answers[args.task]);
      return { text: typeof out === 'string' ? out : JSON.stringify(out) };
    },
  };
}

export function world(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rooms-test-')));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  sh(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'hello\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'first');
  const engines = [];
  fs.mkdirSync(path.join(tmp, 'skills', 'apple-design'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'skills', 'apple-design', 'SKILL.md'), 'Be gentle.');
  t.after(async () => {
    for (const e of engines) await e.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const w = {
    tmp, repo, dir: path.join(tmp, 'state'), clock: 1_000_000, used: 10, diskFree: 50 * 1024 ** 3, check: undefined, codex: { name: '5h', used: 10 },
    engine(runner, more = {}) {
      const rooms = createRooms({
        // Existing suites exercise the persisted pre-plan format. The new suite enables planning.
        planning: false, dir: w.dir, runner, git: createRoomGit({ env }), now: () => (w.clock += 1), settleMs: 20, pollMs: 20, monitorMs: 20,
        skillsDir: path.join(tmp, 'skills'),
        limits: { get: () => ({ tools: [{ id: 'claude', windows: [{ name: '5h', used: w.used }] }, { id: 'codex', windows: w.codex ? [w.codex] : [] }, { id: 'antigravity', windows: [{ name: '5h', used: 5 }] }] }) },
        health: { get: async () => ({ diskFree: w.diskFree }) },
        projects: { get: async (id) => (id === 'p1' ? { name: 'repo', path: repo, ...(w.check ? { check: w.check } : {}) } : null) },
        ...more,
      });
      engines.push(rooms);
      return rooms;
    },
  };
  return w;
}

export const body = (more = {}) => ({ title: 'Cool lines', goal: 'Make the app look cool', style: 'elegant', projectId: 'p1', members: MEMBERS, rules: { always: ['Name the licence'], skills: ['apple-design'] }, allowCodexWorkers: true, requestId: 'req-create-1', ...more });

export const later = () => new Promise((r) => setTimeout(r, 15));
export async function until(fn, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('never happened');
    await later();
  }
}
export const stateOf = async (rooms, id) => (await rooms.read(id)).room.state;
/** A promise the test opens by hand; it also gives way to abort. */
export function gate() {
  let open;
  const opened = new Promise((r) => (open = r));
  const wait = (signal) => new Promise((resolve, reject) => {
    opened.then(resolve);
    signal?.addEventListener('abort', () => reject(Object.assign(new Error('Stopped'), { code: 'stopped' })));
  });
  return { open, wait };
}
/** Stops the room by itself: one good round, then the lead asks for the owner. */
export const oneRound = (on = {}) => ({
  judge: (a) => ({ say: 'Keep it', verdict: 'keep', title: 'Nicer lines', proof: 'screenshot', question: 'Which next?', cards: met(a) }),
  ...on,
});
export async function start(rooms, more) {
  const { room } = await rooms.create(body(more));
  await rooms.control(room.id, { do: 'start' });
  return room.id;
}
