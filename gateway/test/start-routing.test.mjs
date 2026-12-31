import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProjects } from '../projects/engine.mjs';
import { createJobs } from '../projects/jobs.mjs';
import { createStore } from '../projects/store.mjs';

test('a named start must not attach to another chat in the same worktree', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-route-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const requestId = 'request-local';
  const body = { id: 'project', place: 'mac', harness: 'opencode', task: 'hello' };
  const result = { via: 'cli', sessionId: 'new-session' };
  createStore(path.join(dir, 'projects', 'machine.json')).set(requestId, { result: { ...result, dir } });
  // Replay the completed start step after a restart, before the chat was located.
  const jobs = createJobs(path.join(dir, 'projects', 'jobs.json'));
  const job = jobs.post(requestId, { kind: 'start', ...body }, async ({ step }) => {
    await step('check', 'Checked', () => ({ repo: 'project' }));
    await step('start', 'Started', () => result);
    throw new Error('interrupted');
  });
  await jobs.settled(job.id);
  const projects = createProjects({ home: dir, dir, env: { HOME: dir }, roots: [], findMs: 0,
    resolveCli: () => null, ownLogins: () => null,
    sessions: async () => [
      { sessionId: 'other', agentId: 'wrong', cwd: dir },
      { sessionId: 'new-session', agentId: 'right', cwd: dir },
    ] });
  const started = await projects.start({ ...body, requestId });
  const done = await projects.settled(started.job);
  assert.equal(done.state, 'done', done.error);
  assert.equal(done.agentId, 'right');
});

test('failed jobs leave memory when their persisted history expires', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-jobs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const jobs = createJobs(path.join(dir, 'jobs.json'));
  let first;
  for (let i = 0; i < 61; i++) {
    const { id } = jobs.post('request-' + i, {}, async () => { throw new Error(); });
    first ??= id;
    assert.equal((await jobs.settled(id)).state, 'failed');
  }
  assert.equal(jobs.all().length, 60);
  await assert.rejects(jobs.get({ id: first }), { status: 404 });
});
