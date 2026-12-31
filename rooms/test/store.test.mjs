import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createRoomStore } from '../store.mjs';

test('truncate a torn tail but preserve complete records after corruption', t => {
  const dir = fs.mkdtempSync(path.join(import.meta.dirname, 'room-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'journal.jsonl');
  createRoomStore(dir).init({ name: 'test' }, 1);
  fs.appendFileSync(file, '{"seq":');
  assert.equal(createRoomStore(dir).state.name, 'test');
  fs.appendFileSync(file, 'broken\n{"seq":3,"ops":[]}\n');
  const before = fs.readFileSync(file);
  assert.throws(() => createRoomStore(dir));
  assert.deepEqual(fs.readFileSync(file), before);
});
