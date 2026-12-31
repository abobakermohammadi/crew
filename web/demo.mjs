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
const yesterday1953 = (() => {
  const d = new Date(now);
  d.setDate(d.getDate() - 1);
  d.setHours(19, 53, 0, 0);
  return d.getTime();
})();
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
  chief: [
    { role: 'you', text: 'What needs attention?', at: yesterday1953 },
    {
      role: 'agent',
      at: yesterday1953 + 25000,
      steps: [
        { name: '', text: 'Checked Fieldnotes and Atlas', status: 'ok', durationMs: 420 },
        { name: '', text: 'Read 1 open approval', status: 'ok', durationMs: 180 },
      ],
      text: 'Two things.\n- **Fieldnotes** wants to run the sharing tests\n- **Atlas** is still smoothing the zoom\n\nI would allow the tests first.',
    },
    { role: 'you', text: 'What can I try while they finish?', at: now - 120000 },
    {
      role: 'agent',
      at: now - 115000,
      steps: [
        { name: '', text: 'Checked OfflineTests.swift', status: 'ok', durationMs: 1400 },
        { name: '', text: 'Verified saved article cache', status: 'ok', durationMs: 1500 },
      ],
      text: 'Open a saved article in airplane mode. Its photos should be there, and reopening it should take you back to the same paragraph.',
    },
  ],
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

const demoSkillCatalog = [
  ['test-driven-development', 'Test-driven development', 'Write a failing test before writing the code that makes it pass.', 'Jesse Vincent', 'MIT', 'obra/superpowers', '522986dabe61efd8bee711a6ffe30df679cf6195'],
  ['writing-plans', 'Writing plans', 'Turn a goal into small, step-by-step tasks before editing files.', 'Jesse Vincent', 'MIT', 'obra/superpowers', '522986dabe61efd8bee711a6ffe30df679cf6195'],
  ['verification-before-completion', 'Verify before finishing', 'Run the real checks and read their output before saying work is done.', 'Jesse Vincent', 'MIT', 'obra/superpowers', '522986dabe61efd8bee711a6ffe30df679cf6195'],
  ['requesting-code-review', 'Code review checklist', 'Check your own changes for bugs and missing tests before sharing them.', 'Jesse Vincent', 'MIT', 'obra/superpowers', '522986dabe61efd8bee711a6ffe30df679cf6195'],
  ['frontend-design', 'Frontend design', 'Design web pages with clear layout and type instead of generic templates.', 'Anthropic', 'Apache-2.0', 'anthropics/skills', '719bc4d770751e89b8937629f83a2f87bcdef070'],
  ['brand-guidelines', 'Brand guidelines', 'Keep colours, fonts and visual style consistent across pages and documents.', 'Anthropic', 'Apache-2.0', 'anthropics/skills', '719bc4d770751e89b8937629f83a2f87bcdef070'],
  ['internal-comms', 'Team updates', 'Draft short status updates, newsletters and clear team answers.', 'Anthropic', 'Apache-2.0', 'anthropics/skills', '719bc4d770751e89b8937629f83a2f87bcdef070'],
  ['security-threat-model', 'Safety check for apps', 'List what could go wrong in a system and how each risk is blocked.', 'OpenAI', 'Apache-2.0', 'openai/skills', '49f948faa9258a0c61caceaf225e179651397431'],
  ['define-goal', 'Define a clear goal', 'Turn a rough idea into a clear target before starting work.', 'OpenAI', 'Apache-2.0', 'openai/skills', '49f948faa9258a0c61caceaf225e179651397431'],
  ['agent-browser', 'Browser control', 'Let an agent open web pages, click buttons and check how they look.', 'Vercel Labs', 'Apache-2.0', 'vercel-labs/agent-browser', 'e8d8cd2531f4b945c2d442b23cdadad7f80d3b80'],
].map(([id, title, summary, author, license, repository, commit]) => ({
  id, name: id, title, summary, author, license, repository, commit, fileCount: 1,
  installedTools: id === 'writing-plans' ? ['claude', 'codex'] : [],
  crewTools: id === 'writing-plans' ? ['claude', 'codex'] : [],
}));

const demoSkillTools = [
  {
    id: 'claude', name: 'Claude', folder: '~/.claude/skills', exists: true,
    skills: [
      { id: 'writing-plans', name: 'writing-plans', summary: 'Turn a goal into small, step-by-step tasks before editing files.', addedByCrew: true, removable: true },
      { id: 'fieldnotes-style', name: 'fieldnotes-style', summary: 'Keep story headings short and plain.', addedByCrew: false, removable: false },
    ],
  },
  {
    id: 'codex', name: 'Codex', folder: '~/.codex/skills', exists: true,
    skills: [
      { id: 'writing-plans', name: 'writing-plans', summary: 'Turn a goal into small, step-by-step tasks before editing files.', addedByCrew: true, removable: true },
    ],
  },
  { id: 'opencode', name: 'OpenCode', folder: '~/.agents/skills', exists: true, skills: [] },
  { id: 'antigravity', name: 'Antigravity', folder: '~/.gemini/skills', exists: false, skills: [] },
];

const demoSkillLinks = [
  ['docx', 'Word documents (docx)', 'Create and edit Word documents — open on GitHub.'],
  ['pdf', 'PDF files (pdf)', 'Read, fill and create PDF files — open on GitHub.'],
  ['pptx', 'Slide decks (pptx)', 'Build and edit PowerPoint presentations — open on GitHub.'],
  ['xlsx', 'Spreadsheets (xlsx)', 'Read, clean and build spreadsheets — open on GitHub.'],
].map(([id, name, summary]) => ({
  id, name, summary, author: 'Anthropic', repository: 'anthropics/skills',
  url: `https://github.com/anthropics/skills/tree/719bc4d770751e89b8937629f83a2f87bcdef070/skills/${id}`,
}));

// Not part of the made-up state: it has functions, and the state is copied.
Object.defineProperty(demo, 'skillsDemo', { value: {
  data: { tools: demoSkillTools, catalog: demoSkillCatalog, links: demoSkillLinks },
  preview(item) {
    const text = `---\nname: ${item.name}\ndescription: ${item.summary}\n---\n\n# ${item.title}\n\n${item.summary}\n\n1. Check the goal first.\n2. Work in small steps.\n3. Verify before finishing.`;
    return {
      ...item,
      files: [{ path: 'SKILL.md', sha256: 'demo-' + item.id, size: text.length, script: false, text }],
      destinations: demoSkillTools.map((t) => ({
        id: t.id, name: t.name, folder: t.folder, target: `${t.folder}/${item.name}`,
        exists: t.skills.some((s) => s.name === item.name),
      })),
    };
  },
  add(preview, tools) {
    for (const tid of tools) {
      const t = demoSkillTools.find((x) => x.id === tid);
      if (t && !t.skills.some((s) => s.name === preview.name)) {
        t.exists = true;
        t.skills.push({ id: preview.id, name: preview.name, summary: preview.summary, addedByCrew: true, removable: true });
      }
    }
    const c = demoSkillCatalog.find((x) => x.id === preview.id);
    if (c) c.installedTools = demoSkillTools.filter((t) => t.skills.some((s) => s.name === c.name)).map((t) => t.id);
    return demo.skillsDemo.data;
  },
  remove(name, toolId) {
    const t = demoSkillTools.find((x) => x.id === toolId);
    if (t) t.skills = t.skills.filter((s) => s.name !== name);
    const c = demoSkillCatalog.find((x) => x.name === name);
    if (c) c.installedTools = demoSkillTools.filter((x) => x.skills.some((s) => s.name === name)).map((x) => x.id);
    return demo.skillsDemo.data;
  },
} });
