import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLauncher } from '../projects/launch.mjs';
import { createRuns } from '../projects/runs.mjs';

test('a failed CLI start releases its log descriptor', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-launch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runs = createRuns(path.join(dir, 'runs'));
  const launcher = createLauncher({ home: dir, env: {}, runs,
    resolveCli: () => ({ cmd: path.join(dir, 'missing'), pre: [] }) });
  const open = t.mock.method(fs, 'openSync');
  await assert.rejects(launcher.plain({ dir, harness: 'claude', prompt: 'hello' }));
  const fd = open.mock.calls.find(c => String(c.arguments[0]).endsWith('.jsonl')).result;
  assert.throws(() => fs.fstatSync(fd), { code: 'EBADF' });
});
