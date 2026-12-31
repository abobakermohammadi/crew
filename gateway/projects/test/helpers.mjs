// Two "machines" (a Mac and a Windows PC), a bare repo as GitHub, and fake claude / codex / orca commands.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createProjects } from '../index.mjs';
import { createMachine } from '../machine.mjs';

const FAKE = `
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const [name, ...args] = process.argv.slice(2);
const dir = process.env.FAKE_DIR;
const has = (f) => fs.existsSync(path.join(dir, f));
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ name, args, cwd: process.cwd(), codexHome: process.env.CODEX_HOME }) + '\\n');
const out = (x) => process.stdout.write(typeof x === 'string' ? x : JSON.stringify(x));
const val = (flag) => args.find((a) => a.startsWith(flag + '='))?.slice(flag.length + 1);
if (name === 'claude') {
  if (args[0] === 'auth') out({ loggedIn: !has('claude-logged-out') });
  else if (has('claude-fails')) process.exit(1);
  else if (args[0] === '--cloud') out('Sent to cloud session.\\nView: https://claude.ai/code/session_01ABCdef?from=cli\\n');
} else if (name === 'codex') {
  if (args[0] === 'login') process.exit(0);
  if (args[0] === 'debug') out({ models: [{ slug: 'gpt-x', display_name: 'GPT X', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }] }, { slug: 'secret-model', visibility: 'hide' }] });
} else if (name === 'orca') {
  const ok = (result) => out({ ok: true, result });
  if (!has('orca-on')) process.exit(1);
  const cmd = args.slice(0, 2).join(' ');
  if (args[0] === 'status') ok({ app: { running: true } });
  else if (cmd === 'account list') {
    const accounts = ['privateA','privateB','privateC'].map(id => ({id, email:'someone@example.com', token:'secret'}));
    const activeAccountId = has('selected') ? fs.readFileSync(path.join(dir,'selected'),'utf8') : 'privateA';
    const limits = id => ({session:{usedPercent:0},weekly:{usedPercent:id==='privateA'?100:id==='privateB'?81:0,resetsAt:Date.now()+600000}});
    ok({codex:{accounts,activeAccountId},rateLimits:{codex:limits(activeAccountId),inactiveCodexAccounts:
      accounts.filter(a=>a.id!==activeAccountId).map(a=>({accountId:a.id,rateLimits:limits(a.id)}))}});
  } else if (cmd === 'account select') {
    fs.writeFileSync(path.join(dir,'selected'),val('--account'));
    if (has('refuse-select') && val('--account')!=='privateA') out({ok:false}); else ok({});
  } else if (cmd === 'agent launch' && has('refuse-launch')) out({ok:false});
  else if (cmd === 'repo list') ok({ repos: [] });
  else if (cmd === 'agent installed') ok({ agents: [{ id: 'claude' }] });
  else if (cmd === 'agent models') ok({ models: [{ id: 'claude-opus-9', label: 'Opus 9', isDefault: true, defaultEffort: 'high', efforts: [{ value: 'high' }, { value: 'max' }] }] });
  else if (cmd === 'worktree create') {
    const repo = val('--repo').slice(5), at = path.join(dir, 'orca-wt-' + val('--name'));
    cp.execFileSync('git', ['worktree', 'add', '-q', '-b', val('--branch'), at, val('--base-branch')], { cwd: repo, stdio: 'ignore' });
    ok({});
  } else ok({});
}
`;

const run = (cwd, env, ...args) => execFileSync('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const gitEnv = (root) => ({ PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });

// One bare repo and one clone, made once per test file; every test copies them instead of running git.
let template;
function shared() {
  if (template) return template;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-projects-')));
  process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'gitconfig'), '[user]\n\tname = Tester\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n');
  const env = gitEnv(root);
  const origin = path.join(root, 'origin.git');
  run(root, env, 'init', '-q', '--bare', '--template=', origin);
  const clone = path.join(root, 'clone');
  run(root, env, 'clone', '-q', '--template=', origin, clone);
  fs.writeFileSync(path.join(clone, 'app.js'), 'one\n');
  run(clone, env, 'add', '-A');
  run(clone, env, 'commit', '-qm', 'app.js');
  run(clone, env, 'push', '-q', 'origin', 'main');
  run(clone, env, 'remote', 'set-head', 'origin', 'main');
  return (template = { root, origin, clone });
}

export function world() {
  const from = shared();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-projects-')));
  const fake = path.join(root, 'fake');
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, 'cli.cjs'), FAKE);
  fs.copyFileSync(path.join(from.root, 'gitconfig'), path.join(root, 'gitconfig'));
  const env = { ...gitEnv(root), FAKE_DIR: fake };
  const git = (cwd, ...args) => run(cwd, env, ...args);
  const write = (dir, file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const commit = (dir, file, text, message = file) => {
    write(dir, file, text);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', message);
  };
  const origin = path.join(root, 'origin.git');
  fs.cpSync(from.origin, origin, { recursive: true });

  const resolveCli = (name) => (['claude', 'codex', 'orca'].includes(name) ? { cmd: process.execPath, pre: [path.join(fake, 'cli.cjs'), name] } : null);

  function machine(who, { url } = {}) {
    const home = path.join(root, who);
    const repo = path.join(home, 'Work', 'Active', 'app');
    fs.mkdirSync(path.dirname(repo), { recursive: true });
    fs.cpSync(from.clone, repo, { recursive: true });
    const config = path.join(repo, '.git', 'config');
    fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace(from.origin, url || origin) + (url ? `[url "${origin}"]\n\tinsteadOf = ${url}\n` : ''));
    return { home, repo, dir: path.join(home, 'config'), sessions: [], options: { home, env, dir: path.join(home, 'config'), resolveCli, minFree: 1, launch: { earlyMs: 8000 } /* the fake exits at once, after it has logged its call */ } };
  }

  return {
    root, env, git, write, commit, origin, resolveCli, machine,
    calls: (name) => (fs.existsSync(path.join(fake, 'calls.jsonl')) ? fs.readFileSync(path.join(fake, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter((c) => c.name === name) : []),
    flag: (f, on = true) => (on ? fs.writeFileSync(path.join(fake, f), '') : fs.rmSync(path.join(fake, f), { force: true })),
    refs: () => git(origin, 'for-each-ref', '--format=%(refname) %(objectname)'),
    clean: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

/** The gateway as the tests see it: a Mac, and a Windows PC that answers the same fixed commands. */
export function crew(w, { url, extra = {} } = {}) {
  const mac = w.machine('mac', { url });
  const win = w.machine('win', { url });
  const winMachine = createMachine({ ...win.options, sessions: async () => win.sessions });
  const paused = [];
  const pc = { connected: true, sent: [] };
  const projects = createProjects({
    ...mac.options,
    machineName: () => 'MacBook',
    findMs: 0,
    sessions: async () => [
      ...mac.sessions.map((s) => ({ agentId: s.id, sessionId: s.id, machine: 'MacBook', ...s })),
      // The gateway has no folder for another machine's session.
      ...win.sessions.map(({ cwd, ...s }) => ({ agentId: `w-${s.id}`, sessionId: s.id, machine: 'Desk PC', ...s })),
    ],
    conversation: async () => [{ role: 'you', text: 'fix the login' }, { role: 'agent', text: `key is ghp_${'1234567890'.repeat(3)}123456\nhalf done` }],
    pause: async (id) => paused.push(id),
    remotes: {
      list: () => [{ name: 'Desk PC', platform: 'windows', connected: pc.connected }],
      run: async (name, command, fields) => {
        pc.sent.push({ command, fields });
        const lines = [];
        const result = await winMachine.run(command, fields, (text, status) => lines.push({ text, status }));
        return { ok: true, result, lines };
      },
    },
    ...extra,
  });
  const done = async (r) => projects.settled((await r).job);
  const projectId = async () => (await projects.list()).projects[0].id;
  return { mac, win, projects, paused, pc, done, projectId };
}

export const worktrees = (w, m) => w.git(m.repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).slice(1);
export const says = (job) => job.lines.map((l) => l.text).join(' | ');
export const crewRefs = (w) => w.refs().split('\n').filter((l) => l.startsWith('refs/heads/crew/'));

/** Each test gets its own two machines, so they can run side by side. */
export const scenario = (name, fn, options) => test(name, async () => {
  const w = world();
  try {
    await fn(w, crew(w, options));
  } finally {
    w.clean();
  }
});
