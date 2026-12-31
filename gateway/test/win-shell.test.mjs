import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createShell } from '../win-shell.mjs';

// A stand-in for PowerShell: reads one question per line, answers, and ends each answer with the marker it was given.
// After HANG it stays silent, as a stuck PowerShell does.
const FAKE = [
  "const readline = require('readline');",
  'let stuck = false;',
  "readline.createInterface({ input: process.stdin }).on('line', (line) => {",
  "  if (line === 'HANG') stuck = true;",
  "  const m = /Write-Output '(<<CREW-END-[0-9]+>>)'/.exec(line);",
  '  if (m) return stuck ? undefined : console.log(m[1]);',
  "  if (stuck) return;",
  "  if (line === 'PID') return console.log('pid ' + process.pid);",
  "  console.log('echo ' + line);",
  '});',
].join('\n');

function withShell(fn, limit = 2000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-shell-'));
  const fake = path.join(dir, 'fake-powershell.cjs');
  fs.writeFileSync(fake, FAKE);
  const shell = createShell({ exe: process.execPath, args: [fake], limit });
  return fn(shell).finally(() => {
    shell.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('a question gets its answer; the shell stays open for the next one', async () => {
  await withShell(async (shell) => {
    assert.equal(await shell.run('dir'), 'echo dir\n');
    const a = await shell.run('PID');
    const b = await shell.run('PID');
    assert.equal(a, b, 'the same PowerShell answered both');
  });
});

test('questions are answered one after another, in order', async () => {
  await withShell(async (shell) => {
    const got = await Promise.all(['one', 'two', 'three'].map((q) => shell.run(q)));
    assert.deepEqual(got, ['echo one\n', 'echo two\n', 'echo three\n']);
  });
});

test('a question past its limit gives nothing, and the next one starts a fresh shell', async () => {
  await withShell(async (shell) => {
    const before = await shell.run('PID');
    const hung = await shell.run('HANG', { timeout: 150 });
    assert.equal(hung, '');
    const after = await shell.run('PID');
    assert.notEqual(after, before, 'a new PowerShell was started');
  });
});
