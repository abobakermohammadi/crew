// Generates desktop/Tests/Fixtures/room-plan.json from the real rooms engine + gateway routes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRoomsGateway } from '../../gateway/rooms.mjs';
import { fakeRunner, gate, met, until } from './helpers.mjs';

const OUT = path.resolve(import.meta.dirname, '../../desktop/Tests/Fixtures/room-plan.json');
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'room-plan-fixture-')));
let gateway;
try {
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, env });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'hello\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');

  let clock = 1_767_200_000_000;
  let round = 0;
  const workGate = gate();
  let holdSecondRound = false;

  const runner = fakeRunner({
    outline: () => ({
      say: 'Full plan ready for review.',
      nodes: [
        { id: 'home', kind: 'screen', title: 'Home screen', text: 'Main canvas view', owner: 'w1', items: [{ k: 'Route', v: '/' }] },
        { id: 'api', kind: 'service', title: 'Local API', text: 'Gateway endpoints', owner: 'w2', items: [{ k: 'Docs', v: 'Local', link: 'https://example.org/docs' }] },
        { id: 'store', kind: 'data', title: 'Journal store', text: 'Append-only log', owner: 'w2' },
        { id: 'sync', kind: 'flow', title: 'Round flow', text: 'Build and check', owner: 'w1' },
        { id: 'cost', kind: 'money', title: 'Budget cap', text: '$0 local only', owner: 'lead' },
        { id: 'lib', kind: 'reuse', title: 'Tiny router', text: 'MIT licensed helper', owner: 'w1', items: [{ k: 'Licence', v: 'MIT', link: 'https://example.org/router' }] },
        { id: 'sec', kind: 'risk', title: 'Sandbox isolation', text: 'No external network', owner: 'lead' },
        { id: 'deploy', kind: 'needs-you', title: 'Publish app', text: 'Owner approval required', owner: 'owner' },
      ],
      edges: [
        { id: 'e1', from: 'goal', to: 'home', label: 'shows' },
        { id: 'e2', from: 'home', to: 'api', label: 'calls' },
        { id: 'e3', from: 'api', to: 'store', label: 'writes' },
        { id: 'e4', from: 'sync', to: 'lib', label: 'uses' },
        { id: 'e5', from: 'sec', to: 'deploy', label: 'gates' },
      ],
      questions: [
        { id: 'q1', text: 'Which theme?', suggest: 'Dark' },
        { id: 'q2', text: 'Keep local?', suggest: 'Yes' },
      ],
      skills: [
        { name: 'clarity', source: 'https://example.org/skills', commit: 'a'.repeat(40), licence: 'MIT', files: { 'SKILL.md': 'Keep UI simple and plain.' } },
      ],
    }),
    plan: () => {
      round++;
      if (round === 1) {
        return {
          say: 'Building goal and adding cache node.',
          tasks: [{ title: 'Implement goal', member: 'w1', brief: 'build', kind: 'feature', card: 'c1' }],
          changes: [{ id: 'cache', kind: 'data', title: 'In-memory cache', text: 'Fast lookup', owner: 'w2', why: 'Avoid repeated reads' }],
        };
      }
      return {
        say: 'Building screen node.',
        tasks: [{ title: 'Build home screen', member: 'w1', brief: 'screen', kind: 'feature', card: 'c2', node: 'home' }],
      };
    },
    work: async (a, good) => {
      if (holdSecondRound) await workGate.wait(a.signal);
      return good(a);
    },
    judge: (a) => ({ say: 'Works well', verdict: 'keep', title: 'Goal works', proof: 'checked', cards: met(a) }),
    customer: () => ({ step: 'done', say: 'Looks clean' }),
  });

  gateway = createRoomsGateway({
    config: { dir: path.join(tmp, 'config'), home: tmp, env },
    limits: async () => ({ tools: [] }),
    health: async () => ({ diskFree: 50 * 1024 ** 3 }),
    overrides: {
      findProject: async (id) => (id === 'p1' ? { name: 'repo', path: repo, key: 'local:p1' } : null),
      accounts: { list: async () => ({ accounts: [] }), launch: async (id, start) => start() },
      runner,
      meters: {},
      engine: {
        now: () => (clock += 100), settleMs: 10, pollMs: 10, monitorMs: 10,
        limits: { get: () => ({ tools: [{ id: 'claude', windows: [{ name: '5h', used: 10 }] }] }) },
      },
    },
  });

  const bodies = new Map();
  const match = gateway.routes({ json: async (req) => bodies.get(req), seconds: () => 0, ownApp: async () => {} });
  const call = async (name, body) => {
    const req = {};
    bodies.set(req, body);
    const fn = match(name);
    assert.ok(fn, name);
    return fn(req, new URLSearchParams(), undefined);
  };

  const members = [
    { id: 'lead', role: 'lead', name: 'Opus', harness: 'claude', model: 'opus', job: 'Plan and judge' },
    { id: 'scout', role: 'scout', name: 'Haiku', harness: 'claude', model: 'haiku', job: 'Scout repos' },
    { id: 'w1', role: 'worker', name: 'Sonnet', harness: 'claude', model: 'sonnet', job: 'Build UI' },
    { id: 'w2', role: 'worker', name: 'Luna', harness: 'claude', model: 'sonnet', job: 'Build API' },
  ];
  const { room } = await call('POST /v1/rooms', { title: 'Contract Room', goal: 'Build a full room plan', projectId: 'p1', members, push: false, requestId: 'req-fixture-1' });
  await call(`POST /v1/rooms/${room.id}/control`, { do: 'start' });
  await until(async () => (await call(`GET /v1/rooms/${room.id}`)).room.state === 'ready');

  await call(`POST /v1/rooms/${room.id}/plan`, { do: 'answer', id: 'q1', answer: 'Midnight' });
  await call(`POST /v1/rooms/${room.id}/plan`, { do: 'move', id: 'home', x: 320, y: 120 });
  await call(`POST /v1/rooms/${room.id}/plan`, { do: 'note', id: 'api', text: 'Local gateway API endpoints' });
  const ready = await call(`POST /v1/rooms/${room.id}/plan`, { do: 'days', days: 3 });

  await call(`POST /v1/rooms/${room.id}/go`, { rev: ready.rev });
  await until(() => runner.of('judge').length === 1);
  // Add a card to drop, and a card that enters building in round 2
  holdSecondRound = true;
  await call(`POST /v1/rooms/${room.id}/card`, { add: { words: 'Screen work' }, requestId: 'req-card-build' });
  const dropCard = await call(`POST /v1/rooms/${room.id}/card`, { add: { words: 'Dropped idea' }, requestId: 'req-card-drop' });
  await call(`POST /v1/rooms/${room.id}/card`, { id: dropCard.id, remove: true, requestId: 'req-card-rm' });
  await until(async () => (await call(`GET /v1/rooms/${room.id}`)).plan.nodes.home.state === 'building');

  const payload = await call(`GET /v1/rooms/${room.id}`);
  await call(`POST /v1/rooms/${room.id}/control`, { do: 'pause' });
  workGate.open();

  const states = new Set(Object.values(payload.plan.nodes).map((n) => n.state));
  for (const s of ['planned', 'building', 'works', 'needs-you', 'dropped']) {
    assert.ok(states.has(s), `Missing node state ${s}`);
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 2) + '\n');
  console.log(`Wrote ${OUT} (${Object.keys(payload.plan.nodes).length} nodes, ${Object.keys(payload.plan.edges).length} edges, ${Object.keys(payload.plan.questions).length} questions)`);
} finally {
  await gateway?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
