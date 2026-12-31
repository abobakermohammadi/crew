import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGate, createScan, readTail } from '../own-scan.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const line = (o) => `${JSON.stringify(o)}\n`;
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crew-scan-'));

test('at most two files are read at a time', async () => {
  const gate = createGate(2);
  let running = 0;
  let most = 0;
  await Promise.all([1, 2, 3, 4, 5, 6].map((n) => gate(async () => {
    running++;
    most = Math.max(most, running);
    await sleep(15);
    running--;
    return n;
  })));
  assert.equal(most, 2);
});

test('only the last 64 KB of a file is read, and a cut first line is left out', async () => {
  const dir = temp();
  try {
    const file = path.join(dir, 'big.jsonl');
    const fd = fs.openSync(file, 'w');
    fs.ftruncateSync(fd, 8 * 1024 * 1024); // sparse: no disk used for the middle
    // Several real lines at the end, the last one saying the last words.
    const tailLines = [1, 2, 3, 4].map((n) => line({ type: 'assistant', message: { content: `step ${n}` } })).join('');
    const end = Buffer.from(tailLines + line({ type: 'user', message: { content: 'last words' } }));
    fs.writeSync(fd, end, 0, end.length, 8 * 1024 * 1024 - end.length);
    fs.closeSync(fd);
    const text = await readTail(file, 8 * 1024 * 1024);
    assert.ok(text.length <= 64 * 1024, `read ${text.length} bytes`);
    assert.ok(text.trimEnd().endsWith('"last words"}}'));
    assert.ok(text.startsWith('{'), 'starts at a whole line');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('newest first; 14 days; older files only on demand', async () => {
  const home = temp();
  try {
    const projects = path.join(home, '.claude', 'projects', '-work-app');
    fs.mkdirSync(projects, { recursive: true });
    const now = Date.now();
    const write = (name, ageMs, title) => {
      const file = path.join(projects, `${name}.jsonl`);
      fs.writeFileSync(file, line({ type: 'user', cwd: '/work/app', message: { content: title } }));
      fs.utimesSync(file, (now - ageMs) / 1000, (now - ageMs) / 1000);
    };
    write('new', 60_000, 'newest task');
    write('mid', 3 * 24 * 3600_000, 'three days');
    write('old', 20 * 24 * 3600_000, 'twenty days');
    const scan = createScan({ home, env: {}, now: () => now });
    const list = await scan();
    assert.deepEqual(list.map((s) => s.title), ['newest task', 'three days']);
    const older = await scan.older();
    assert.deepEqual(older.map((s) => s.title), ['twenty days']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('what was read is kept on disk: a restart shows it without reading the file again', async () => {
  const home = temp();
  const state = path.join(home, 'state');
  try {
    const projects = path.join(home, '.claude', 'projects', '-work-app');
    fs.mkdirSync(projects, { recursive: true });
    const file = path.join(projects, 'c1.jsonl');
    fs.writeFileSync(file, line({ type: 'user', cwd: '/work/app', message: { content: 'remember me' } }));
    const first = await createScan({ home, env: {}, dir: state })();
    assert.equal(first[0].title, 'remember me');
    await sleep(2300); // the index is saved after a short wait
    assert.equal(fs.statSync(path.join(state, 'index', 'sessions.json')).mode & 0o777, 0o600);

    // A file nobody may read any more: the saved reading still answers, so nothing was read again.
    fs.chmodSync(file, 0o000);
    try {
      const second = await createScan({ home, env: {}, dir: state })();
      assert.equal(second[0].title, 'remember me');
    } finally {
      fs.chmodSync(file, 0o600);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
