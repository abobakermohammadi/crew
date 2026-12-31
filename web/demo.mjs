const now = Date.now();
const members = ['Opus', 'Astra', 'Neon', 'Haiku', 'Sonnet', 'Terra'].map((name, i) => ({
  name,
  id: name,
  harness: ['claude', 'codex', 'antigravity', 'claude', 'claude', 'codex'][i],
  role: ['lead', 'advisor', 'advisor', 'scout', 'worker', 'worker'][i],
  state: i >= 4 ? 'working' : 'idle',
  doing: i === 4 ? 'Editing Home.swift' : '',
}));
const messages = (...texts) => texts.map((text, i) => ({ role: i % 2 ? 'agent' : 'you', text }));
const agents = [
  'Offline reading',
  'Share a notebook',
  'Import bookmarks',
  'Map transitions',
  'A smaller sidebar',
  'Welcome page',
].map((title, i) => ({
  id: String(i),
  title,
  project: ['Fieldnotes', 'Fieldnotes', 'Fieldnotes', 'Atlas', 'Sundial', 'Kindred'][i],
  state: ['working', 'waiting', 'done', 'working', 'idle', 'idle'][i],
  kind: 'claude',
  modelName: 'Opus, high',
  machine: 'MacBook',
  tool: 'Claude Code',
  canSend: true,
  canStop: i === 0 || i === 3,
  at: now - (i + 1) * 220000,
  doing: [
    'Checking saved articles in airplane mode',
    'Waiting for permission',
    'Imported 12 bookmarks',
    'Smoothing the zoom into street view',
  ][i],
}));
const projects = [...new Set(agents.map((a) => a.project))].map((name) => ({ name, id: name }));
const roomList = [
  'Make Crew look amazing',
  'Harbor on a phone',
  'Fieldnotes bugs',
  'Bakery landing page',
  'Watch icons',
].map((title, i) => ({
  title,
  id: 'r' + i,
  members,
  state: ['running', 'resting', 'asking', 'done', 'done'][i],
  project: 'Fieldnotes',
  round: 4,
  restingWhy: i === 1 ? 'Every account is at its limit. Work resumes at 20:57.' : '',
  updatedAt: now - i * 86400000,
}));
const chat = messages(
  'Can we make saved stories work on the train, even without a signal?',
  'The article text is already on disk. Photos still need a connection, so I’ll save them alongside each story.',
  'Does that cover older saves too?',
  'Yes. I added a one-time check for older saves. I’m testing it with a library that’s only partly downloaded.',
);
chat.splice(
  2,
  0,
  { role: 'tool', name: 'Read', text: 'Library.swift' },
  { role: 'tool', name: 'Edit', text: 'OfflineTests.swift', images: [{ name: 'Crew icon', id: 'preview' }] },
  {
    role: 'agent',
    text: 'New saves now include photos. If a download gets interrupted, the text stays readable and the missing photos resume when you reconnect.',
  },
);
const tools = ['Claude', 'Codex', 'Antigravity'].map((id, i) => ({
  id,
  windows: [
    { name: '5 hours', used: [66, 27, 43][i], resetsAt: now + 3900000 },
    { name: 'Week', used: 42 + i * 11, resetsAt: now + 86400000 },
  ],
}));
const machines = ['MacBook', 'Windows PC'].map((name, i) => ({
  name,
  platform: i ? 'windows' : 'mac',
  heat: i ? 59 : 54,
  cpu: i ? 12 : 23,
  memUsed: i ? 9e9 : 5.8e9,
  memTotal: i ? 16e9 : 8e9,
  diskFree: i ? 240e9 : 3.9e9,
  diskTotal: 500e9,
  apps: (i
    ? ['Microsoft Edge', 'Code', 'Claude', 'Notepad']
    : ['Google Chrome', 'Xcode', 'Claude', 'Preview']
  ).map((name, j) => ({ name, id: j, agent: j === 2, mem: [1980, 1320, 742, 210][j] * 1e6 })),
}));
export const demo = {
  state: {
    agents: [
      ...agents,
      { id: 'chief', kind: 'claude', title: 'Alfred', machine: 'MacBook', canSend: true, modelName: 'Opus, high' },
    ],
    approvals: [
      {
        id: 'a',
        agentId: '1',
        project: 'Fieldnotes',
        title: 'Run the notebook sharing tests?',
        detail: 'swift test --filter SharingTests',
        truncated: false,
      },
    ],
    away: true,
  },
  projects,
  rooms: roomList,
  machines,
  tools,
  accounts: tools.slice(0, 2).map((t) => ({ ...t, name: t.id + ' personal', tool: t.id, signedIn: true })),
  stats: {
    sessions: 189,
    messages: 244000,
    tokens: 58200000,
    activeDays: 71,
    streak: 12,
    longestStreak: 31,
    peakHour: 18,
    favorite: 'Opus',
    days: Array.from({ length: 182 }, (_, i) => ({
      count: i < 56 ? 0 : Math.round(100 * Math.sin(i * i * 1.133) ** 6),
    })),
    models: [
      { name: 'Opus', tokens: 41400000 },
      { name: 'Sonnet', tokens: 16800000 },
    ],
  },
  harnesses: [
    {
      name: 'Claude Code',
      id: 'claude',
      ready: true,
      models: [
        { name: 'Opus', id: 'opus', efforts: ['low', 'medium', 'high'] },
        { id: 'sonnet', name: 'Sonnet' },
      ],
      modes: [
        { id: 'ask', name: 'Ask me' },
        { id: 'edits', name: 'Edits are fine' },
      ],
    },
  ],
  memory: { items: [{ body: 'Keep the design simple and easy to read.' }] },
  chat,
  chief: messages(
    'What needs attention?',
    'Two things.\n- **Fieldnotes** wants to run the sharing tests\n- **Atlas** is still smoothing the zoom\n\nI would allow the tests first.',
    'What can I try while they finish?',
    'Open a saved article in airplane mode. Its photos should be there, and reopening it should take you back to the same paragraph.',
  ),
  space: {
    total: 531000,
    max: 1000000,
    estimated: true,
    parts: ['Tools and setup', 'Files and commands', 'Answers', 'Your messages'].map((name, i) => ({
      name,
      tokens: [141000, 266000, 38000, 86000][i],
    })),
  },
  tasks: ['Fix the flaky photo test', 'Check older saves'].map((title, i) => ({
    title,
    state: 'working',
    at: now - (i + 1) * 60000,
    agentId: '3',
  })),
  todos: ['Save photos with each story', 'Check older saves once', 'Test in airplane mode'].map((text, i) => ({
    text,
    state: ['done', 'doing', 'todo'][i],
  })),
  changes: [
    { path: 'Library.swift', added: 39, removed: 17 },
    { path: 'OfflineTests.swift', added: 10, removed: 7 },
  ],
  entries: ['Sources', 'Tests', 'Library.swift', 'Package.swift', 'README.md'].map((name, i) => ({
    name,
    path: name,
    kind: i < 2 ? 'folder' : 'file',
  })),
  cards: ['Calmer navigation', 'Quieter top bar', 'Accounts view', 'A lighter sidebar', 'Rounded buttons'].map(
    (title, i) => ({ title, column: ['done', 'now', 'next', 'next', 'check'][i] }),
  ),
  roomMessages: [
    'This round, calmer home, curved lines in the room, one accent only.',
    'Way cooler if the line lights up only while someone talks.',
    'Check this. The graph must fold away, or chat gets no room.',
    'Yes, simple and elegant. Keep the boxes too.',
    'Home is in. Projects fold open and nothing jumps.',
    '42 tests pass. Screenshots attached.',
    'Better than round 3. One thing left, the top bar is busy.',
  ].map((text, i) => ({ from: ['Opus', 'Astra', 'Neon', 'owner', 'Sonnet', 'Terra', 'Opus'][i], text })),
};
