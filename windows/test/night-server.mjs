// A stand-in Mac for night.py: example data only, nothing leaves this process.
import { serveApp } from '../app.mjs';
import { demo } from '../../web/demo.mjs';

const chat = {
  messages: [
    { id: 'm1', role: 'you', at: 1, text: 'Make saved stories readable without a connection' },
    { id: 'm2', role: 'agent', text: 'Saved for reading offline. The list now keeps a copy of each story.\n\n```swift\nfunc save(_ story: Story) throws {\n  try store.write(story)\n}\n```\n\nTwo tests cover older saves.' },
  ],
  queued: [{ id: 'q1', text: 'Also check airplane mode', at: 1 }],
};
export const approvals = [
  { id: 'p1', agentId: '0', project: 'Fieldnotes', title: 'Run a command', detail: 'swift test --filter Library', truncated: false },
  { id: 'q1', agentId: '0', project: 'Fieldnotes', title: 'A question', detail: '', truncated: false, questions: [{ question: 'Where should saved stories live?', multiSelect: false, options: [{ label: 'On this device' }, { label: 'In the cloud', description: 'needs an account' }] }] },
  { id: 'pl', agentId: '0', project: 'Fieldnotes', title: 'Plan', plan: true, truncated: false, detail: '# Offline reading\n\n1. Keep a copy of each story\n2. Load from the copy first\n3. Refresh when online\n4. Test older saves\n5. Remove stale copies\n6. Show a quiet note\n7. Ship' },
  { id: 'cut', agentId: '0', project: 'Fieldnotes', title: 'Run a long command', detail: 'echo …', truncated: true },
];
const rooms = demo.rooms.map((r, i) => ({ ...r, id: 'abcdef012' + i }));
const first = () => ({ ...demo.state, approvals: process.env.ASKS ? approvals : [], idle: !!process.env.LIMIT, agents: demo.state.agents.map((a) => (a.id === '0' ? { ...a, canFork: 'any', state: process.env.LIMIT ? 'idle' : 'working', mode: 'ask', doing: 'Running the tests', canStop: true, canSend: true, canSteer: true, canQueue: true } : a)) });
export const fixtures = {
  state: first(), chat, send: { ok: true, steered: true }, queue: { ok: true }, stop: { ok: true },
  'chat/commands': { commands: [{ name: 'compact', about: 'Shorten the chat so far', source: 'built in' }, { name: 'goal', about: 'Keep working until the goal is met', hint: '<what must be true>', source: 'built in' }, { name: 'review', about: 'Review the changes', hint: '[pr]', source: 'built in' }] },
  'chat/undo': { available: true, turn: 't1', files: [{ path: 'Sources/Library.swift', action: 'restore' }, { path: 'Art/Cover.png', action: 'remove' }], kept: ['Tests/LibraryTests.swift'] },
  search: { hits: [{ agent: '0', title: 'Offline reading', role: 'agent', line: '…keeps a copy of each story. Two tests cover older saves.' }] },
  'chat/fork': { job: 'j1' }, jobs: { state: 'done', agentId: '0' },
  'chat/limit': process.env.LIMIT ? { limited: true, resumeAt: Date.now() + 3600000, account: { id: 'a-3', label: 'Team Berlin', left: 62 } } : { limited: false },
  logins: { accounts: ['Personal', 'Work', 'Team Berlin'].map((label, i) => ({ id: 'a-' + i, tool: i ? 'codex' : 'claude', label, signedIn: true, windows: [{ name: '5h', used: 20 + i * 30, resetsAt: Date.now() + 5400000 }, { name: 'week', used: 10 + i * 20, resetsAt: Date.now() + 200000000 }] })) },
  limits: { tools: [{ id: 'claude', windows: [{ name: '5h', used: 35, resetsAt: Date.now() + 3600000 }] }] },
  'chat/turns': { turns: [{ id: 't1', at: 2, text: 'Save photos with each story', files: 2 }] },
  'chat/turn': { files: [{ path: 'Sources/Library.swift', status: 'modified', added: 2, removed: 1, diff: [{ sign: ' ', text: 'func save(_ story: Story) throws {' }, { sign: '-', text: '  store.write(story)' }, { sign: '+', text: '  try store.write(story)' }, { sign: '+', text: '  try photos.write(story)' }, { sign: ' ', text: '}' }] }] },
  'chat/commit': { files: [{ path: 'Sources/Library.swift', status: 'modified' }, { path: 'Art/Cover.png', status: 'added' }, { path: '.env', status: 'added', why: 'looks like a secrets file' }], message: 'Save photos with each story', commit: 'a1b2c3d', ok: true },
  plugins: { agents: ['Claude', 'Codex', 'OpenCode', 'Antigravity'], approvals: [], grants: [], skills: [{ id: 'skill-design', name: 'apple-design', agents: ['Claude', 'Codex'] }], plugins: [
    { id: 'custom-1', name: 'Acme Books', url: 'https://mcp.acme.example/mcp', summary: 'The owner asked to read his orders.' },
    { id: 'notion', name: 'Notion', url: 'https://mcp.notion.com/mcp', source: 'x', summary: 'Search pages and update your workspace.', linked: true, agents: ['Claude', 'Codex'] },
    { id: 'figma', name: 'Figma', url: 'https://mcp.figma.com/mcp', source: 'x', summary: 'Read designs and inspect components.' },
    { id: 'linear', name: 'Linear', url: 'https://mcp.linear.app/mcp', source: 'x', summary: 'Find issues and track project progress.', linked: true, failed: true, agents: ['Claude'] }] },
  'plugins/found': { found: [{ id: 'f1', name: 'sentry', url: 'https://mcp.sentry.dev/mcp', from: 'Claude' }] },
  'chief/memory': { paused: false, profile: 'Builds apps. Likes calm, dark screens.', pending: [{ id: 'p', kind: 'preference', body: 'Ship on Fridays only.' }], items: [{ id: 'm1', kind: 'fact', body: 'The website is called Fieldnotes.', date: '2026-12-30' }] },
  files: { entries: demo.entries }, 'projects/cleanup': { machines: [{ machine: 'MacBook', removed: 2, freed: 340000000, kept: [{ branch: 'try-photos', why: 'not pushed yet' }] }] },
  feed: { items: [{ id: 'i1', at: 1, kind: 'note', title: 'Offline saving is done', text: 'Two tests cover older saves.', hasImage: false, project: 'Fieldnotes', by: 'Claude Code', agentId: '0' }] }, 'feed/save': { ok: true },
  artifacts: { artifacts: [{ id: 'f1', name: 'summary.md', kind: 'text' }] },
  'chat/files': { names: [{ path: 'Sources/Library.swift', kind: 'file' }, { path: 'Tests/LibraryTests.swift', kind: 'file' }, { path: 'Library', kind: 'folder' }] },
  health: { machines: demo.machines }, projects: { projects: demo.projects }, rooms: { rooms: rooms }, harnesses: { harnesses: demo.harnesses }, stats: demo.stats,
  'chat/space': demo.space, changes: { files: demo.changes }, tasks: { tasks: demo.tasks }, todos: { items: demo.todos },
};
for (const r of rooms) fixtures['rooms/' + r.id] = { room: r, messages: [], cards: [] };
const client = {
  close() {},
  async request(method, path, body, timeout, signal) {
    const route = path.split('?')[0].slice(4);
    if (path.includes('since=')) await new Promise((r) => signal.addEventListener('abort', r));
    return { type: 'application/json', status: 200, data: Buffer.from(JSON.stringify({ rev: '1', ...fixtures[route] })) };
  },
};
if (process.env.ALONE) {
  fixtures['plugins/proposals'] = { proposals: [{ id: 'custom-1', name: 'Acme Books', url: 'https://mcp.acme.example/mcp', summary: 'The owner asked to read his orders.', chat: '0' }] };
  Object.assign(fixtures.plugins, { agy: false, agyOccupied: false, agyFile: '~/.gemini/config/mcp_config.json', agyChange: '{ "mcpServers": {} }' });
  fixtures['pc/network'] = { on: true, squares: Array.from({ length: 29 }, (_, y) => Array.from({ length: 29 }, (_, x) => ((x * 7 + y * 3 + x * y) % 3 ? '0' : '1')).join('')) };
  fixtures['pc/clean'] = { items: [{ id: 'npm', name: 'npm downloads', bytes: 840000000 }, { id: 'temp', name: 'Temporary files older than a week', bytes: 120000000 }] };
  fixtures.setup = { tools: [{ id: 'claude', name: 'Claude Code', installed: true, signedIn: true }, { id: 'codex', name: 'Codex', installed: true, signedIn: false }, { id: 'agy', name: 'Antigravity', installed: false, command: 'irm https://example' }] };
  fixtures.logins = { accounts: ['Personal', 'Work'].map((label, i) => ({ id: 'a-' + i, tool: 'codex', label, source: 'orca', signedIn: true, windows: [] })) };
  fixtures['logins/adopt'] = { note: 'This copies the account into Crew. Do not use it in Orca afterwards.', orcaOpen: false, accounts: [{ id: 'a-0', label: 'Personal', bytes: 4200000, moved: false, can: true }] };
  for (const m of fixtures.health.machines) m.platform = 'windows';
}
const app = await serveApp({ dir: process.argv[2], client, alone: !!process.env.ALONE });
console.log(app.address());
