// Sizes, and the clean-up that may only take what cannot be lost.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { isInside, onlyRebuildable } from '../worktrees.mjs';
import { says, scenario as it, worktrees } from './helpers.mjs';

describe('clean up', { concurrency: 3 }, () => {
  it('shows the size, and removes only what Crew made and nothing could miss', async (w, c) => {
    const id = await c.projectId();
    const names = ['finished', 'dirty', 'unpushed', 'live', 'secretfile', 'built'];
    for (const [n, name] of names.entries()) {
      const job = await c.done(c.projects.start({ id, place: 'mac', harness: 'claude', task: name, requestId: `cleanup-${n}-xx` }));
      assert.equal(job.state, 'done', says(job));
    }
    const dirs = Object.fromEntries(worktrees(w, c.mac).map((d) => [path.basename(d).replace(/-[0-9a-f]{6}$/, ''), d]));
    const mine = path.join(c.mac.home, 'Work', 'Active', 'app-mine');
    w.git(c.mac.repo, 'worktree', 'add', '-q', '-b', 'crew/by-hand', mine);
    const push = (dir) => w.git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${w.git(dir, 'branch', '--show-current')}`);
    for (const name of names) push(dirs[name]);
    push(mine);
    w.write(dirs.dirty, 'new.txt', 'not committed');
    w.commit(dirs.unpushed, 'u.txt', 'u');
    fs.mkdirSync(path.join(c.mac.repo, '.git', 'info'), { recursive: true });
    fs.appendFileSync(path.join(c.mac.repo, '.git', 'info', 'exclude'), 'local.db\nnode_modules/\n');
    w.write(dirs.secretfile, 'local.db', 'data');
    w.write(dirs.built, 'node_modules/x/index.js', 'x'.repeat(5000));
    c.mac.sessions.push({ id: 'm1', cwd: dirs.live, at: 1, tool: 'Claude Code', state: 'working' });

    const before = (await c.projects.list()).projects[0].places[0].worktrees;
    assert.equal(before.count, 6); // not the one made by hand
    assert.ok(before.bytes > 5000);

    const [mac] = (await c.projects.cleanup({ id, machine: 'MacBook' })).machines;
    assert.equal(mac.removed, 2);
    assert.ok(mac.freed > 5000);
    assert.deepEqual(mac.kept.map((k) => `${k.branch.slice(5, -7)}: ${k.why}`).sort(), [
      'dirty: it has unsaved work',
      'live: an agent is using it',
      'secretfile: it has ignored files that a build would not bring back',
      'unpushed: it has commits that are not pushed',
    ]);
    assert.ok(!fs.existsSync(dirs.finished) && !fs.existsSync(dirs.built));
    for (const d of [dirs.dirty, dirs.unpushed, dirs.live, dirs.secretfile, mine, c.mac.repo]) assert.ok(fs.existsSync(d), d);
    assert.match(w.git(c.mac.repo, 'branch', '--list', 'crew/*'), /finished/); // branches are never deleted
  });

  it('keeps a branch that was never pushed', async (w, c) => {
    const id = await c.projectId();
    await c.done(c.projects.start({ id, place: 'windows', harness: 'claude', task: 'quiet', requestId: 'never-pushed-1' }));
    const [, pc] = (await c.projects.cleanup({ id })).machines;
    assert.deepEqual([pc.removed, pc.kept[0].why], [0, 'its branch is not on the remote']);
  });

  test('which ignored files count as build output, and Windows paths', () => {
    assert.ok(onlyRebuildable('!! node_modules/\n!! web/.next/\n!! "a b/dist/"\n'));
    assert.ok(!onlyRebuildable('!! node_modules/\n!! .env\n'));
    assert.ok(!onlyRebuildable('!! data/\n'));
    assert.ok(isInside('C:\\Users\\A\\.crew\\worktrees\\x\\src', 'c:\\users\\a\\.crew\\worktrees\\x', path.win32));
    assert.ok(!isInside('C:\\Users\\A\\.crew\\worktrees\\xy', 'C:\\Users\\A\\.crew\\worktrees\\x', path.win32));
    assert.ok(!isInside('D:\\x', 'C:\\x', path.win32));
  });
});
