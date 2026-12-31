import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { browserSpawn } from '../browser/bridge.mjs';
import { childEnv } from '../projects/cli.mjs';

// OpenCode wrote a chat's file into the folder the server was started in: it reads PWD, not its own folder.
test('a tool is told the folder of its chat, never the one the server was started in', async () => {
  const cwd = fs.realpathSync(os.tmpdir());
  const child = browserSpawn('none', process.execPath, ['-e', 'console.log(process.env.PWD + "|" + process.cwd())'], { cwd, env: { ...process.env, PWD: '/somewhere/else' } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  await new Promise((done) => child.on('close', done));
  assert.equal(out.trim(), `${cwd}|${cwd}`);
  assert.equal(childEnv({ PWD: '/a', OLDPWD: '/b', HOME: '/h' }).PWD, undefined);
  assert.equal(path.isAbsolute(cwd), true);
});
