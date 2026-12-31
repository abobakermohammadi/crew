import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProjectNames } from '../names.mjs';
import { createJobs } from '../projects/jobs.mjs';
import { createLauncher } from '../projects/launch.mjs';
import { createRuns } from '../projects/runs.mjs';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crew-start-'));

test('codex and opencode name their session before the start returns, with the request id kept', async () => {
  const dir = temp();
  try {
    const cli = path.join(dir, 'tool');
    fs.writeFileSync(cli, '#!/bin/sh\nsleep 1\necho \'{"type":"step_start","sessionID":"ses_abcdefgh123"}\'\nsleep 2\n', { mode: 0o755 });
    const runs = createRuns(path.join(dir, 'runs'));
    const launcher = createLauncher({ env: { PATH: '/usr/bin:/bin' }, home: dir, runs, earlyMs: 100, resolveCli: () => ({ cmd: cli, pre: [] }) });
    const out = await launcher.plain({ dir, harness: 'opencode', prompt: 'hello', requestId: 'request-1234' });
    assert.equal(out.sessionId, 'ses_abcdefgh123');
    assert.equal(runs.list()[0].requestId, 'request-1234');
    const jobs = createJobs(path.join(dir, 'jobs.json'));
    const job = jobs.post('request-1234', { a: 1 }, async () => {});
    assert.equal((await jobs.settled(job.id)).requestId, 'request-1234');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('work copies of rooms and of Crew are never projects of their own', () => {
  const home = temp();
  try {
    const dir = path.join(home, '.config', 'crew');
    const copy = path.join(dir, 'rooms', 'abc123', 'wt', 'r1-t1');
    fs.mkdirSync(copy, { recursive: true });
    fs.writeFileSync(path.join(copy, '.git'), `gitdir: ${path.join(home, 'code', 'sundial')}/.git/worktrees/r1-t1\n`);
    const of = createProjectNames({ home, dir });
    assert.equal(of(copy, 'r1-t1'), 'sundial');
    assert.equal(of(path.join(copy, 'src'), 'src'), 'sundial');
    assert.equal(of(path.join(dir, 'rooms', 'gone00', 'wt', 'r3-t1'), 'r3-t1'), 'Rooms');
    assert.equal(of(undefined, 'r1-t3'), 'Rooms');
    assert.equal(of(path.join(home, '.crew', 'worktrees', 'x'), 'x'), 'no folder');
    assert.equal(of(path.join(home, 'code', 'shop'), 'shop'), undefined);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
