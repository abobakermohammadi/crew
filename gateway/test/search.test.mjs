import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSearch } from '../search.mjs';

test('words in what was said, newest chat first, few per chat, a newer search ends the old one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-find-'));
  const write = (name, records, age) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, records.map((r) => JSON.stringify(r) + '\n').join(''));
    fs.utimesSync(file, new Date(Date.now() - age), new Date(Date.now() - age));
    return { file, agentId: name, title: name, project: 'p' };
  };
  try {
    const you = (text) => ({ type: 'user', uuid: 'u', message: { content: text } });
    const list = [
      write('old', [you('the Apple build'), { type: 'user', message: { content: [{ type: 'tool_result', content: 'apple in output' }] } }], 50_000),
      write('new', [...Array.from({ length: 5 }, (_, i) => you(`apple number ${i}`)), { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `${'x '.repeat(100)}APPLE pie` }] } }], 1000),
    ];
    const search = createSearch({ sources: async () => list });
    const { hits } = await search({ q: 'apple' });
    assert.deepEqual(hits.map((h) => h.agent), ['new', 'new', 'new', 'old']);
    assert.ok(hits[0].line.startsWith('…') && hits[0].line.includes('APPLE pie') && hits[0].role === 'agent');
    assert.deepEqual((await search({ q: 'a' })).hits, []);
    const first = search({ q: 'apple' });
    await search({ q: 'pie' });
    assert.equal((await first).stopped, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
