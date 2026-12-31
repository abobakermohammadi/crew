// Moving a session there and back, and every way it can fail.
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

describe('move', { concurrency: 3 }, () => {
  it('a move there and back is conflict free and touches nothing of the owner', async (w, c) => {
    w.write(c.mac.repo, 'app.js', 'one\ntwo, unsaved\n');
    w.write(c.mac.repo, 'notes.md', 'untracked\n');
    w.git(c.mac.repo, 'add', 'app.js');
    c.mac.sessions.push({ id: 'm1', cwd: c.mac.repo, at: 1, title: 'Fix the login', tool: 'Claude Code', state: 'done' });
    const before = snapshot(w, c.mac.repo);
    const mainBefore = main(w);

    const job = await c.done(c.projects.move({ agent: 'm1', place: 'windows', requestId: 'move-there-1', includeUnsaved: true }));
    assert.equal(job.state, 'done', says(job));
    assert.equal(snapshot(w, c.mac.repo), before);
    assert.equal(main(w), mainBefore);
    assert.equal(crewRefs(w).length, 1);
    assert.deepEqual(c.paused, ['m1']);
    const [there] = worktrees(w, c.win);
    assert.equal(fs.readFileSync(path.join(there, 'app.js'), 'utf8'), 'one\ntwo, unsaved\n');
    assert.equal(fs.readFileSync(path.join(there, 'notes.md'), 'utf8'), 'untracked\n');
    const note = w.calls('claude').find((x) => x.args[0] === '-p').args[1];
    assert.match(note, /fix the login[\s\S]*hidden secret[\s\S]*half done/);
    assert.doesNotMatch(note, /ghp_/);

    // The agent on the PC works, leaves something unsaved, and comes back.
    w.commit(there, 'pc.txt', 'from the pc\n');
    w.write(there, 'app.js', 'three\n');
    c.win.sessions.push({ id: 'w1', cwd: there, at: 2, title: 'Fix the login', tool: 'Claude Code', state: 'done' });
    const back = await c.done(c.projects.move({ agent: 'w-w1', place: 'mac', requestId: 'move-back-1' }));
    assert.equal(back.state, 'done', says(back));
    const [here] = worktrees(w, c.mac);
    assert.equal(fs.readFileSync(path.join(here, 'app.js'), 'utf8'), 'three\n');
    assert.equal(w.git(here, 'status', '--porcelain'), '');
    assert.equal(snapshot(w, c.mac.repo), before);

    // And once more from that worktree: the PC's old copy just moves forward.
    w.commit(here, 'mac.txt', 'again\n');
    c.mac.sessions.push({ id: 'm2', cwd: here, at: 3, tool: 'Claude Code', state: 'done' });
    const again = await c.done(c.projects.move({ agent: 'm2', place: 'windows', requestId: 'move-again-1' }));
    assert.equal(again.state, 'done', says(again));
    assert.match(says(again), /up to date/);
    assert.ok(fs.existsSync(path.join(there, 'mac.txt')));
    assert.equal(worktrees(w, c.win).length, 1);
    assert.equal(crewRefs(w).length, 1);
    assert.equal(main(w), mainBefore);
  });

  it('moving from main pushes only a crew/ branch, never main', async (w, c) => {
    w.commit(c.mac.repo, 'local.txt', 'not on github yet\n');
    c.mac.sessions.push({ id: 'm1', cwd: c.mac.repo, at: 1, tool: 'Codex', state: 'idle' });
    const mainBefore = main(w);
    const job = await c.done(c.projects.move({ agent: 'm1', place: 'windows', requestId: 'from-main-1' }));
    assert.equal(job.state, 'done', says(job));
    assert.equal(main(w), mainBefore);
    assert.equal(crewRefs(w).length, 1);
  });

  it('unsaved work is not taken without the choice', async (w, c) => {
    w.write(c.mac.repo, 'app.js', 'mine\n');
    c.mac.sessions.push({ id: 'm1', cwd: c.mac.repo, at: 1, tool: 'Claude Code', state: 'idle' });
    const before = snapshot(w, c.mac.repo);
    const refs = w.refs();
    const job = await c.done(c.projects.move({ agent: 'm1', place: 'windows', requestId: 'no-choice-1' }));
    assert.equal(job.state, 'failed');
    assert.match(job.error, /1 unsaved file/);
    assert.equal(snapshot(w, c.mac.repo), before);
    assert.equal(w.refs(), refs);
    assert.equal(c.pc.sent.filter((x) => x.command === 'session-open').length, 0);
  });

  it('a secret in the unsaved files stops the move before any push', async (w, c) => {
    w.write(c.mac.repo, '.env', 'API=1\n');
    c.mac.sessions.push({ id: 'm1', cwd: c.mac.repo, at: 1, tool: 'Claude Code', state: 'idle' });
    const refs = w.refs();
    const job = await c.done(c.projects.move({ agent: 'm1', place: 'windows', requestId: 'secret-move-1', includeUnsaved: true }));
    assert.match(job.error, /secrets file/);
    assert.equal(w.refs(), refs);
  });

  it('a busy session is not moved, and a second tap with a new id is still one move', async (w, c) => {
    c.mac.sessions.push({ id: 'm1', cwd: c.mac.repo, at: 1, tool: 'Claude Code', state: 'working' });
    await assert.rejects(c.projects.move({ agent: 'm1', place: 'windows', requestId: 'busy-move-1' }), /still busy/);
    c.mac.sessions[0].state = 'idle';
    const [a, b] = await Promise.all([
      c.projects.move({ agent: 'm1', place: 'windows', requestId: 'tap-one-11' }),
      c.projects.move({ agent: 'm1', place: 'windows', requestId: 'tap-two-22' }),
    ]);
    assert.equal(a.job, b.job);
    await c.done(a);
    assert.equal(w.calls('claude').filter((x) => x.args[0] === '-p').length, 1);
  });

  it('each failing step says where it stopped, and the same requestId carries on', async (w, c) => {
    c.mac.sessions.push({ id: 'm1', cwd: c.mac.repo, at: 1, tool: 'Claude Code', state: 'idle' });
    const body = { agent: 'm1', place: 'windows', requestId: 'retry-move-1' };
    const move = () => c.done(c.projects.move(body));
    await c.projects.list();

    // Push fails.
    w.git(c.mac.repo, 'config', 'remote.origin.pushurl', path.join(w.root, 'nowhere'));
    let job = await move();
    assert.equal(job.state, 'failed');
    assert.match(job.error, /push did not go through/);
    assert.ok(job.lines.some((l) => l.status === 'error' && l.text === 'Saving and pushing the work'));
    w.git(c.mac.repo, 'config', '--unset', 'remote.origin.pushurl');

    // Fetch fails on the other side.
    const url = w.git(c.win.repo, 'config', 'remote.origin.url');
    w.git(c.win.repo, 'config', `url.${w.root}/gone.insteadOf`, url);
    job = await move();
    assert.match(job.error, /Could not fetch crew\//);
    assert.equal(crewRefs(w).length, 1);
    w.git(c.win.repo, 'config', '--unset', `url.${w.root}/gone.insteadOf`);

    // The agent does not start.
    w.flag('claude-fails');
    job = await move();
    assert.match(job.error, /stopped as soon as it started/);
    assert.deepEqual(c.paused, []);
    w.flag('claude-fails', false);

    const saves = w.calls('claude').length;
    job = await move();
    assert.equal(job.state, 'done', says(job));
    assert.ok(w.calls('claude').length > saves);
    assert.equal(crewRefs(w).length, 1);
    assert.equal(worktrees(w, c.win).length, 1);
  });
});
