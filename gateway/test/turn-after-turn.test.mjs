import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCheckpoints } from '../checkpoints.mjs';

test('an answer followed at once by a waiting message can still be undone, alone and with the next', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-turns-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const file = path.join(repo, 'a');
  fs.writeFileSync(file, 'one\n');
  const points = createCheckpoints({ dir, everyMs: 20 });
  let over = false;
  await points.before({ agent: 'x', cwd: repo, text: 'first', done: async () => over });
  fs.writeFileSync(file, 'two\n');
  // The chat was never seen at rest in between.
  await points.before({ agent: 'x', cwd: repo, text: 'second', done: async () => over });
  let turns = await points.turns('x');
  assert.deepEqual(turns.map((x) => x.text), ['first']);
  fs.writeFileSync(file, 'three\n');
  over = true;
  for (let i = 0; i < 100 && turns.length < 2; i++) {
    await new Promise((r) => setTimeout(r, 100));
    turns = await points.turns('x');
  }
  assert.deepEqual(turns.map((x) => x.text), ['second', 'first']);
  await points.undo({ agent: 'x', turn: turns[0].id });
  assert.equal(fs.readFileSync(file, 'utf8'), 'two\n');
  points.close();
});

async function project(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-turns-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cwd = path.join(dir, 'repo');
  fs.mkdirSync(cwd);
  execFileSync('git', ['init', '-q'], { cwd });
  const points = createCheckpoints({ dir, everyMs: 10 });
  t.after(() => points.close());
  const write = (file, value) => fs.writeFileSync(path.join(cwd, file), value);
  const read = file => fs.readFileSync(path.join(cwd, file), 'utf8');
  const turn = async (text, work) => {
    const id = await points.before({ agent: 'x', cwd, text, done: async () => true });
    work();
    for (let i = 0; i < 100; i++) {
      await new Promise(resolve => setTimeout(resolve, 40));
      if ((await points.turns('x')).some(m => m.id === id)) return id;
    }
    assert.fail('turn did not finish');
  };
  return { write, read, turn, cwd, points, undo: turn => points.undo({ agent: 'x', turn }) };
}

test('Undo from here keeps owner work between two finished turns', async t => {
  const { write, read, turn, undo } = await project(t);
  const first = await turn('first', () => write('a', 'first'));
  write('notes', 'owner');
  write('a', 'first + owner');
  await turn('next', () => { write('notes', 'owner + agent'); write('a', 'first + owner + agent'); write('b', 'agent'); });
  const result = await undo(first);
  assert.deepEqual(result.kept.sort(), ['a', 'notes']);
  assert.equal(read('notes'), 'owner + agent');
  assert.equal(read('a'), 'first + owner + agent');
});

test('taking an undo back does not undo a newer turn', async t => {
  const { write, read, turn, undo } = await project(t);
  const back = await undo(await turn('first', () => write('a', 'first')));
  await turn('later', () => write('b', 'newer'));
  await undo(back.undo);
  assert.equal(read('a'), 'first');
  assert.equal(read('b'), 'newer');
});

test('a replacement ignored by git survives restoring a deletion', async t => {
  const { write, read, turn, cwd, undo } = await project(t);
  write('a', 'first');
  const id = await turn('delete', () => { fs.unlinkSync(path.join(cwd, 'a')); write('b', 'new'); });
  write('.gitignore', 'a\n');
  write('a', 'owner replacement');
  await undo(id);
  assert.equal(read('a'), 'owner replacement');
});

test('confirming an old preview cannot remove an unlisted file from a later turn', async t => {
  const { write, read, turn, undo, points } = await project(t);
  await turn('first', () => write('a', 'original'));
  const preview = await points.look({ agent: 'x', text: 'first' });
  assert.deepEqual(preview.files.map(f => f.path), ['a']);
  await turn('later', () => write('b', 'unseen'));
  await assert.rejects(undo(preview.turn), { status: 409 });
  assert.equal(read('a'), 'original');
  assert.equal(read('b'), 'unseen');
});
