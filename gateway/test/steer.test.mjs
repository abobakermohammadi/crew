import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as running from '../projects/running.mjs';
import { createLauncher } from '../projects/launch.mjs';
import { createRuns } from '../projects/runs.mjs';
import { until, world } from './helpers.mjs';

test('a run Crew started can be stopped, a first one too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-stop-'));
  try {
    const cli = path.join(dir, 'tool');
    fs.writeFileSync(cli, '#!/bin/sh\necho \'{"sessionID":"ses_stopme123456"}\'\nexec sleep 30\n', { mode: 0o755 });
    const runs = createRuns(path.join(dir, 'runs'));
    const launcher = createLauncher({ env: { PATH: '/usr/bin:/bin' }, home: dir, runs, earlyMs: 100, startMs: 200, resolveCli: () => ({ cmd: cli, pre: [] }) });
    const { sessionId } = await launcher.plain({ dir, harness: 'opencode', prompt: 'long' });
    assert.ok(running.has(sessionId) && launcher.busy(sessionId));
    assert.equal(running.stop(sessionId), true);
    await until(() => !running.has(sessionId));
    assert.equal(running.stop(sessionId), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stop and send now goes ahead of the line; without interrupt it waits', async () => {
  const w = await world({ brain: false, orca: false, extra: { queue: { everyMs: 60_000 } } });
  try {
    w.deck.data.sessions[0].state = 'idle';
    const agent = await until(async () => (await w.state()).agents.find((a) => a.title === 'Fix the login page' && a.state === 'idle' && a.canQueue));
    const send = (text, requestId, more = {}) => w.call('POST', '/v1/send', { body: { agent: agent.id, text, requestId, ...more } });
    // Only a run Crew started can be interrupted.
    assert.equal((await send('first', 'request-first-1')).status, 200);
    Object.assign(w.deck.data.sessions[0], { run: 'run1', state: 'working' });
    await until(async () => (await w.state()).agents.find(a => a.id === agent.id)?.canStop);
    assert.deepEqual((await send('later', 'request-later-1', { steer: true })).body, { ok: true, queued: true }, 'it cannot be steered: it waits');
    assert.deepEqual((await send('now', 'request-now-001', { interrupt: true })).body, { ok: true, interrupted: true });
    const calls = w.deck.calls.filter((c) => /send|stop/.test(c.path)).map((c) => [c.path.split('/').pop(), c.body.text ?? c.body.run]);
    assert.deepEqual(calls, [['send', 'first'], ['stop', 'run1'], ['send', 'now']]);
    assert.equal((await w.call('GET', `/v1/chat?agent=${agent.id}`)).body.queued.length, 1);
  } finally {
    await w.close();
  }
});
