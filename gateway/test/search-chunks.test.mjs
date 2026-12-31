import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSearch } from '../search.mjs';

test('words over the edge of a read block, in capitals and with accents are still found', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-search-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const line = (text) => JSON.stringify({ type: 'user', timestamp: '2026-12-31T00:00:00Z', message: { content: text } });
  const file = path.join(dir, 'a.jsonl');
  const said = line('Where is the LANTERN now');
  // Blocks are read from the end: this puts the edge in the middle of the word.
  const tail = `${line('ÉCLAIR please')}\n`;
  const after = said.length - said.indexOf('TERN') + 1;
  const base = JSON.stringify({ type: 'other', pad: '' }).length + 1;
  const fill = JSON.stringify({ type: 'other', pad: 'x'.repeat((1 << 20) - Buffer.byteLength(tail) - after - base) });
  const huge = JSON.stringify({ type: 'other', pad: 'lantern '.repeat(700_000) });
  fs.writeFileSync(file, `${line('first of all')}\n${huge}\n${said}\n${fill}\n${tail}`);
  const search = createSearch({ sources: async () => [{ file, agentId: 'a', title: 't', project: 'p' }] });
  assert.equal((await search({ q: 'lantern' })).hits.length, 1);
  assert.equal((await search({ q: 'éclair' })).hits.length, 1);
  assert.equal((await search({ q: 'nowhere' })).hits.length, 0);
  assert.equal((await search({ q: 'first of' })).hits.length, 1, 'before a line that is too long to read');
  assert.equal((await search({ q: 'a.b(c' })).hits.length, 0, 'signs are words, not a pattern');
});

test('the latest three of a chat, newest first', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-search-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.jsonl');
  fs.writeFileSync(file, [1, 2, 3, 4, 5].map((n) => JSON.stringify({ type: 'user', timestamp: `2026-12-31T00:00:0${n}Z`, message: { content: `pear ${n}` } })).join('\n'));
  const { hits } = await createSearch({ sources: async () => [{ file, agentId: 'a' }] })({ q: 'Pear' });
  assert.deepEqual(hits.map((h) => h.line), ['pear 5', 'pear 4', 'pear 3']);
});
