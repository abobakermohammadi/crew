// The cloud.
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

describe('cloud', () => {
  test('the official command, else the page with the task to paste', async () => {
    const w = world();
    try {
      const c = crew(w, { url: 'https://github.com/o/app.git' });
      const id = await c.projectId();
      assert.equal((await c.projects.list()).projects[0].remote, 'https://github.com/o/app');
      const spot = (await c.projects.options(id)).places[2];
      assert.equal(spot.confirm, 'confirmCloud');
      assert.match(spot.note, /history/);
      await assert.rejects(c.projects.start({ id, place: 'cloud', harness: 'claude', task: 'x', requestId: 'cloud-nope-1' }), /Confirm it/);
      c.mac.sessions.push({ id: 'm1', cwd: c.mac.repo, at: 1, tool: 'Claude Code', state: 'idle' });
      await assert.rejects(c.projects.move({ agent: 'm1', place: 'cloud', requestId: 'cloud-nope-2' }), /Confirm it/);
      assert.equal(crewRefs(w).length, 0);
      const job = await c.done(c.projects.start({ id, place: 'cloud', harness: 'claude', task: 'write docs', requestId: 'cloud-start-1', confirmCloud: true }));
      assert.equal(job.state, 'done', says(job));
      assert.equal(job.open, 'https://claude.ai/code/session_01ABCdef');
      assert.equal(job.copy, undefined);
      assert.equal(w.refs().split('\n').filter((l) => l.startsWith('refs/heads/crew/')).length, 1);
      assert.ok((await c.projects.list()).projects[0].places.some((p) => p.machine === 'cloud'));
      const manual = await c.done(c.projects.start({ id, place: 'cloud', harness: 'codex', task: 'write docs', requestId: 'cloud-start-2', confirmCloud: true }));
      assert.equal(manual.open, 'https://chatgpt.com/codex');
      assert.match(manual.copy, /^write docs/);
    } finally {
      w.clean();
    }
  });
});
