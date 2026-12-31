// The Mac's server copy must be complete: a file that imports something outside the copy stops every new install.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
test('the checker takes a copy of the server as it is now', () => {
  const to = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-copy-')));
  try {
    for (const part of ['gateway', 'rooms', 'chief', 'locker', 'windows', 'tools', 'web', 'plugins', 'relay'])
      fs.cpSync(path.join(repo, part), path.join(to, part), { recursive: true, filter: (f) => !/\/(test|node_modules|\.build)(\/|$)|\.zip$/.test(f.slice(repo.length)) });
    execFileSync(process.execPath, [path.join(repo, 'desktop', 'check-release.mjs'), to], { stdio: 'pipe' });
  } finally {
    fs.rmSync(to, { recursive: true, force: true });
  }
});
