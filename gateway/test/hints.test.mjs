import test from 'node:test';
import assert from 'node:assert/strict';
import { speechHints } from '../thinking.mjs';

test('speech hints are short names, never sentences or cut-off titles', () => {
  const hints = speechHints([
    { project: 'tqw-SEO', title: 'Read this brief completely and carry it out: do the' },
    { project: 'crew', title: 'Design pass…' },
    { project: 'crew', title: 'Phone Deck' },
    { project: undefined, title: null },
  ]);
  assert.deepEqual(hints, ['tqw-SEO', 'crew', 'Design pass', 'Phone Deck']);
  assert.ok(!hints.join(', ').includes('…'));
});
