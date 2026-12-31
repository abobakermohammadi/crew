// Seeing projects and starting sessions.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { createProjects } from '../index.mjs';
import { crew, crewRefs, says, scenario as it, world, worktrees } from './helpers.mjs';

const main = (w) => w.refs().split('\n').find((l) => l.startsWith('refs/heads/main'));
/** Everything about the owner's checkout that a move must leave alone. */
const snapshot = (w, repo) => [w.git(repo, 'rev-parse', 'HEAD'), w.git(repo, 'branch', '--show-current'), w.git(repo, 'status', '--porcelain'),
  w.git(repo, 'diff', '--cached'), fs.readFileSync(path.join(repo, 'app.js'), 'utf8')].join('\n--\n');

describe('start', { concurrency: 3 }, () => {
  it('only accepts an explicit folder from the local app, not a phone or proxy', async (w, c) => {
    const route = c.projects.routes({ json: async () => ({ folder: c.mac.home, id: '', place: 'mac', harness: 'claude', task: 'hi' }), seconds: () => 0 })['POST /v1/projects/start'];
    for (const req of [
      { tgSession: true, headers: {}, socket: { remoteAddress: '127.0.0.1' } },
      { headers: { 'x-forwarded-for': '192.0.2.1' }, socket: { remoteAddress: '127.0.0.1' } },
      { headers: { origin: 'https://example.test' }, socket: { remoteAddress: '127.0.0.1' } },
    ]) await assert.rejects(route(req), /Crew on the Mac/);
  });

  it('starts in an explicitly chosen folder without changing a repo', async (w, c) => {
    const folder = path.join(c.mac.home, 'chosen-folder');
    fs.mkdirSync(folder);
    const before = snapshot(w, c.mac.repo);
    const job = await c.done(c.projects.start({ id: '', folder, place: 'mac', harness: 'claude', task: 'Start a file', requestId: 'folder-chat-1' }));
    assert.equal(job.state, 'done', says(job));
    assert.equal(snapshot(w, c.mac.repo), before);
    assert.equal(worktrees(w, c.mac).length, 0);
    const wide = await c.done(c.projects.start({ id: '', folder: c.mac.home, place: 'mac', harness: 'claude', task: 'Hi', requestId: 'folder-chat-2' }));
    assert.equal(wide.state, 'failed');
    assert.match(says(wide), /specific folder/);
  });

  it('starts a chat without a project in Crew’s private chat folder', async (w, c) => {
    const before = snapshot(w, c.mac.repo);
    const job = await c.done(c.projects.start({ id: '', place: 'mac', harness: 'claude', task: 'Hello there', requestId: 'loose-chat-1' }));
    assert.equal(job.state, 'done', says(job));
    assert.ok(w.calls('claude').some((x) => x.args.includes('Hello there')));
    assert.equal(snapshot(w, c.mac.repo), before);
    assert.equal(worktrees(w, c.mac).length, 0);
    await assert.rejects(c.projects.start({ id: '', place: 'windows', harness: 'claude', task: 'Hello', requestId: 'loose-chat-2' }), /without a project/);
  });

  it('one repo on two machines is one project, worktrees included, and no path leaks', async (w, c) => {
    w.git(c.mac.repo, 'worktree', 'add', '-q', '-b', 'side', path.join(c.mac.home, 'Work', 'Active', 'app-side'));
    w.write(c.mac.repo, 'new.txt', 'x');
    c.mac.sessions.push({ id: 'm1', cwd: c.mac.repo, at: Date.now(), tool: 'Claude Code', state: 'done' });
    let res = await c.projects.list();
    assert.equal(res.projects.length, 1);
    for (let i = 0; i < 100 && res.looking; i++) {
      await new Promise((r) => setTimeout(r, 25));
      res = await c.projects.list();
    }
    assert.equal(res.looking, undefined);
    const { machines, projects } = res;
    assert.equal(projects.length, 1);
    const [p] = projects;
    assert.deepEqual(p.places.map((x) => x.machine), ['MacBook', 'Desk PC']);
    assert.deepEqual([p.places[0].branch, p.places[0].dirty, p.places[0].sessions], ['main', 1, ['m1']]);
    assert.equal(p.places[1].dirty, 0);
    assert.equal(machines.length, 2);
    assert.ok(machines[0].diskFree > 0);
    assert.ok(!JSON.stringify({ machines, projects: projects.map(({ remote, ...x }) => x) }).includes(w.root));
  });

  it('git status runs at most once per repo per 30 seconds', async (w, c) => {
    const calls = [];
    const p = createProjects({ ...c.mac.options, gitOptions: { onCall: (cwd, args) => calls.push(args[0]) } });
    let res;
    for (let i = 0; i < 3; i++) res = await p.list();
    for (let i = 0; i < 100 && res.looking; i++) {
      await new Promise((r) => setTimeout(r, 25));
      res = await p.list();
    }
    await p.list();
    assert.equal(res.looking, undefined);
    assert.equal(res.projects[0].places[0].dirty, 0);
    assert.deepEqual(calls, ['status']);
  });

  it('a new session gets its own branch and worktree; evil task text stays one argument', async (w, c) => {
    const task = '--force; $(touch pwned) `id`\n"; git push origin main #';
    const before = snapshot(w, c.mac.repo);
    const body = { id: await c.projectId(), place: 'mac', harness: 'claude', model: 'opus', effort: 'high', task, requestId: 'start-evil-1' };
    const job = await c.done(c.projects.start(body));
    assert.equal(job.state, 'done', says(job));
    const [dir] = worktrees(w, c.mac);
    assert.match(w.git(dir, 'branch', '--show-current'), /^crew\/force-touch-pwned-id-[a-z0-9-]+$/);
    const run = w.calls('claude').find((x) => x.args[0] === '-p');
    assert.ok(run.args[1].startsWith('\u200B--force; $(touch pwned)'));
    assert.ok(run.args.includes('--model=opus') && run.args.includes('--effort=high'));
    assert.equal(run.cwd, dir);
    assert.ok(!fs.existsSync(path.join(dir, 'pwned')));
    assert.equal(snapshot(w, c.mac.repo), before);
    assert.equal(crewRefs(w).length, 0); // a local start pushes nothing
    assert.deepEqual((await c.projects.options(body.id)).last, { place: 'mac', harness: 'claude', model: 'opus', effort: 'high' });
  });

  it('a double tap starts one agent', async (w, c) => {
    const body = { id: await c.projectId(), place: 'windows', harness: 'codex', task: 'tidy up', requestId: 'start-twice-1' };
    const [a, b] = await Promise.all([c.projects.start(body), c.projects.start(body)]);
    assert.equal(a.job, b.job);
    await c.done(a);
    await c.done(c.projects.start(body));
    assert.equal(w.calls('codex').filter((x) => x.args[0] === 'exec').length, 1);
    assert.equal(worktrees(w, c.win).length, 1);
    await assert.rejects(c.projects.start({ ...body, task: 'other' }), /used for something else/);
  });

  it('offline, no PC and a full disk are refused with the reason', async (w, c) => {
    const id = await c.projectId();
    c.pc.connected = false;
    assert.deepEqual((await c.projects.options(id)).places[1], { place: 'windows', ok: false, why: 'Desk PC is offline.', agents: [] });
    const full = createProjects({ ...c.mac.options, minFree: Number.MAX_SAFE_INTEGER });
    const [p] = (await full.list()).projects;
    const places = (await full.options(p.id)).places;
    assert.match(places[0].why, /1 GB/);
    assert.equal(places[1].why, 'No Windows PC is paired.');
    const job = await full.settled((await full.start({ id: p.id, place: 'mac', harness: 'claude', task: 't', requestId: 'full-disk-1' })).job);
    assert.match(job.error, /1 GB/);
    assert.equal(worktrees(w, c.mac).length, 0);
  });

  it('a job cut off by a restart says so', async (w, c) => {
    const file = path.join(c.mac.dir, 'projects', 'jobs.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ 'j-old': { id: 'j-old', digest: 'x', state: 'running', rev: 1, done: {}, lines: [{ text: 'Saving', status: 'running' }] } }));
    const job = await createProjects(c.mac.options).job({ id: 'j-old' });
    assert.equal(job.state, 'failed');
    assert.match(job.error, /restarted/);
  });
});
