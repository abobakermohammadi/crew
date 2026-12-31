import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slowRun } from '../slow.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('slowRun: helpers from different places share one queue, one at a time', async () => {
  let running = 0;
  let most = 0;
  const job = (v, ms) => slowRun(async () => {
    running++;
    most = Math.max(most, running);
    await sleep(ms);
    running--;
    return v;
  });
  const out = await Promise.all([job('plugins', 30), job('harnesses', 10), job('git', 5)]);
  assert.deepEqual(out, ['plugins', 'harnesses', 'git']);
  assert.equal(most, 1);
});

test('slowRun: past its limit it resolves to null and its signal is aborted; the next job still runs', async () => {
  let aborted = false;
  const stuck = slowRun(({ signal }) => new Promise(() => signal.addEventListener('abort', () => (aborted = true))), { limit: 40 });
  assert.equal(await stuck, null);
  assert.equal(aborted, true, 'the stuck job was told to stop');
  assert.equal(await slowRun(async () => 'fine'), 'fine');
});

test('slowRun: a failure rejects only its own caller, and the queue goes on', async () => {
  const broke = slowRun(async () => { throw new Error('boom'); });
  const after = slowRun(async () => 'fine');
  await assert.rejects(broke, /boom/);
  assert.equal(await after, 'fine');
});
