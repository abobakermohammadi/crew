import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampWidth, fullOrder, moved, sizeOf, sized } from '../../web/cards.mjs';
import { lineClass } from '../../web/changes.mjs';
import { tightest } from '../../web/corner.mjs';
import { matching } from '../../web/settings.mjs';

test('card sizes, order and width; tightest limit; settings search', () => {
  assert.equal(sizeOf({}, 'space'), 'normal');
  assert.equal(sizeOf({ cardSizes: { space: 'huge' } }, 'space'), 'normal');
  assert.equal(sized('normal', 1), 'big');
  assert.equal(sized('line', -1), 'line');
  assert.equal(clampWidth(100), 220);
  assert.deepEqual(fullOrder(['todo', 'gone'], ['space', 'todo']), ['todo', 'space']);
  assert.deepEqual(moved(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b']);
  assert.equal(lineClass({ sign: '-' }), 'del');
  assert.equal(tightest([{ windows: [{ used: 20 }, { used: 79 }] }], [{ windows: [{ used: 35 }] }]), 79);
  assert.equal(tightest([], undefined), null);
  assert.deepEqual(matching('login').flat(), ['Accounts']);
  assert.equal(matching('').flat().length, 11);
});
