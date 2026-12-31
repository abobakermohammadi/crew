import test from 'node:test';
import assert from 'node:assert/strict';
import {
  snapOrb,
  reactionChanges,
  createReactionQueue,
  startCards,
  summarizeSteps,
  messageBlocks,
  stepLine,
  quietTime,
} from '../../web/alfred-orb.mjs';

test('orb flick chooses nearest free corner and skips blocked controls', () => {
  const vp = { w: 1000, h: 700 },
    inset = { left: 10, right: 10, top: 10, bottom: 10 };
  // Bottom-right and top-right blocked -> nearest free is bottom-left.
  assert.equal(
    snapOrb({ x: 950, y: 650 }, { x: 0, y: 0 }, vp, inset, 48, [
      { left: 900, top: 600, right: 1000, bottom: 700 },
      { left: 900, top: 0, right: 1000, bottom: 100 },
    ]),
    'bl',
  );
  // Flick left-and-up lands in top-left when free.
  assert.equal(
    snapOrb({ x: 500, y: 500 }, { x: -1200, y: -1200 }, vp, inset, 48, [
      { left: 900, top: 600, right: 1000, bottom: 700 },
    ]),
    'tl',
  );
  // All four blocked falls back to nearest corner.
  assert.equal(
    snapOrb({ x: 50, y: 50 }, { x: 0, y: 0 }, vp, inset, 48, [{ left: 0, top: 0, right: 1000, bottom: 700 }]),
    'tl',
  );
  // Flick right-and-up from bottom-left lands in top-right even though release point is bottom-left.
  assert.equal(
    snapOrb({ x: 80, y: 650 }, { x: 2400, y: -1800 }, vp, inset, 48, []),
    'tr',
  );
});

test('state changes create ordered reactions and ignore initial state', () => {
  const before = {
    agents: [
      { id: 'a', title: 'Claude', state: 'working' },
      { id: 'b', title: 'Codex', state: 'working' },
    ],
    approvals: [],
    machines: [{ name: 'PC', online: true }],
    limit: { limited: true },
    tools: [{ id: 'x', windows: [{ name: '5h', used: 100 }] }],
  };
  const after = {
    agents: [
      { id: 'a', title: 'Claude', state: 'waiting' },
      { id: 'b', title: 'Codex', state: 'done' },
    ],
    approvals: [{ id: 'ask', agentId: 'a' }],
    machines: [{ name: 'PC', online: false }],
    limit: { limited: false },
    tools: [{ id: 'x', windows: [{ name: '5h', used: 9 }] }],
  };
  assert.deepEqual(reactionChanges(null, after), []);
  const changes = reactionChanges(before, after);
  assert.deepEqual(
    changes.map((x) => x.kind),
    ['needs', 'offline', 'finished', 'limit'],
  );
  assert.equal(changes[0].text, 'Claude needs a yes from you.');
});

test('reaction queue respects typing, card visibility, minute limit, repeats and quiet', () => {
  const q = createReactionQueue();
  q.add([
    { chat: 'x', kind: 'finished', text: 'done' },
    { chat: 'y', kind: 'needs', text: 'yes' },
  ]);
  assert.equal(q.take(100000, { typing: true }), null);
  assert.equal(q.take(100000, { cardVisible: true }), null);
  assert.equal(q.take(100000).kind, 'needs');
  q.add([{ chat: 'y', kind: 'needs', text: 'yes' }]);
  assert.equal(q.take(120000), null);
  assert.equal(q.take(160000).kind, 'finished');
  assert.equal(q.take(230000), null);
  q.add([{ chat: 'z', kind: 'offline', text: 'offline' }]);
  q.quietToday();
  assert.equal(q.take(300000), null);
});

test('a visible request card suppresses only its matching reaction', () => {
  const q = createReactionQueue();
  q.add([
    { chat: 'a', kind: 'needs', text: 'answer' },
    { chat: 'b', kind: 'finished', text: 'done' },
  ]);
  assert.equal(q.take(100000, { visibleKinds: ['needs'] }).kind, 'finished');

  const q2 = createReactionQueue();
  q2.add([
    { chat: 'a', kind: 'needs', text: 'a needs' },
    { chat: 'b', kind: 'needs', text: 'b needs' },
  ]);
  assert.equal(q2.take(100000, { visibleCards: [{ kind: 'needs', chat: 'a' }] }).chat, 'b');

  // Multiple limit windows recovering at once emit only one limit reaction.
  const limitChanges = reactionChanges(
    {
      agents: [],
      approvals: [],
      machines: [],
      tools: [
        { id: 'claude', windows: [{ name: '5h', used: 100 }, { name: 'week', used: 100 }] },
      ],
    },
    {
      agents: [],
      approvals: [],
      machines: [],
      tools: [
        { id: 'claude', windows: [{ name: '5h', used: 20 }, { name: 'week', used: 15 }] },
      ],
    },
  );
  assert.equal(limitChanges.length, 1);
  assert.equal(limitChanges[0].kind, 'limit');

  // Quiet suppresses reactions until disabled (e.g. next day).
  const q3 = createReactionQueue();
  q3.add([{ chat: 'a', kind: 'offline', text: 'PC went offline.' }]);
  assert.equal(q3.take(100000, { quiet: true }), null);
  assert.equal(q3.take(100000, { quiet: false }).kind, 'offline');
});

test('start cards reflect only things present in live state', () => {
  const busy = startCards({
    agents: [
      { id: '1', title: 'Offline reading', state: 'working' },
      { id: '2', title: 'Share a notebook', state: 'waiting' },
      { id: '3', title: 'Bookmarks', state: 'done' },
    ],
    approvals: [{ id: 'a1', agentId: '2', project: 'Fieldnotes' }],
    machines: [{ name: 'Windows PC', online: false }],
    tools: [{ id: 'claude', windows: [{ name: '5h', used: 92 }] }],
  });
  assert.deepEqual(
    busy.map((c) => c.id),
    ['needs', 'offline', 'working', 'done'],
  );
  assert.equal(busy[0].chat, '2');

  const calm = startCards({ agents: [], approvals: [], machines: [{ name: 'MacBook', online: true }], tools: [] });
  assert.deepEqual(calm, []);
  assert.deepEqual(startCards({ agents: [], approvals: [], tools: [{ windows: [{ used: 20 }] }], projects: [{}] }).map((c) => c.id), ['limits-check', 'new']);
});

test('steps line per message groups tool runs and per-message steps', () => {
  assert.equal(stepLine([{ durationMs: 1300 }, { durationMs: 1600 }]), 'Worked for 3s, 2 steps');
  assert.equal(summarizeSteps([{ name: 'Read', text: 'A.swift' }, { name: 'Edit', text: 'B.swift' }]), 'Read 1 file, Edit 1 file');
  assert.equal(summarizeSteps([{ name: '', text: 'Checked Fieldnotes' }]), 'Checked Fieldnotes');
  assert.equal(
    summarizeSteps([
      { name: '', text: 'Checked Fieldnotes', status: 'ok' },
      { name: '', text: 'Read 1 approval', status: 'running' },
    ]),
    'Read 1 approval',
  );

  const blocks = messageBlocks([
    { role: 'you', text: 'Hi' },
    { role: 'tool', name: 'Read', text: 'A.swift', status: 'ok' },
    { role: 'tool', name: 'Edit', text: 'B.swift', status: 'error' },
    {
      role: 'agent',
      text: 'Updated B.',
      steps: [
        { name: '', text: 'Checked Fieldnotes', status: 'ok' },
        { name: '', text: 'Read 1 approval', status: 'ok' },
      ],
    },
  ]);
  assert.equal(blocks.length, 4);
  assert.equal(blocks[0].type, 'message');
  assert.equal(blocks[1].type, 'steps');
  assert.equal(blocks[1].summary, 'Read 1 file, Edit 1 file');
  assert.equal(blocks[1].failed, true);
  assert.equal(blocks[2].type, 'steps');
  assert.equal(blocks[2].summary, '2 steps');
  assert.equal(blocks[3].type, 'message');
  const older = messageBlocks([
    { role: 'agent', text: 'Earlier', steps: [{ text: 'old' }] },
    { role: 'you', text: 'Next' },
    { role: 'agent', text: 'Newest', steps: [{ text: 'new' }] },
  ]);
  assert.deepEqual(older.map((x) => x.type), ['message', 'message', 'steps', 'message']);
  const alfredOlderTools = messageBlocks(
    [
      { role: 'you', text: 'Earlier Q' },
      { role: 'tool', name: 'Read', text: 'A.swift', status: 'ok', durationMs: 1200 },
      { role: 'agent', text: 'Earlier A' },
      { role: 'you', text: 'Latest Q' },
      { role: 'tool', name: 'Read', text: 'B.swift', status: 'ok', durationMs: 3000 },
      { role: 'agent', text: 'Latest A' },
    ],
    { alfred: true },
  );
  assert.deepEqual(alfredOlderTools.map((x) => x.type), ['message', 'message', 'message', 'steps', 'message']);
  assert.deepEqual(
    startCards({ agents: [], approvals: [], accounts: [{ windows: [{ used: 15 }] }] }).map((c) => c.id),
    ['limits-check'],
  );
});

test('quiet time appears only after an hour pause or day change', () => {
  const now = new Date(2026, 11, 31, 14, 0, 0).getTime();
  const yesterday1953 = new Date(2026, 11, 30, 19, 53, 0).getTime();
  const today1000 = new Date(2026, 11, 31, 10, 0, 0).getTime();
  assert.equal(quietTime(yesterday1953 + 59 * 60000, yesterday1953, 'en-GB', now), '');
  assert.equal(quietTime(yesterday1953, null, 'en-GB', now), 'Yesterday 19:53');
  assert.equal(quietTime(today1000, null, 'en-GB', now), '');
  assert.equal(quietTime(today1000, yesterday1953, 'en-GB', now), 'Today 10:00');
  assert.equal(quietTime(today1000 + 60 * 60000, today1000, 'en-GB', now), 'Today 11:00');
});
