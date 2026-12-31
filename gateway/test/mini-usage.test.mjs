import assert from 'node:assert/strict';
import test from 'node:test';
import { accountsInOrder, backAt, windowLine, windowName } from '../../web/mini-usage.mjs';
const now = new Date(2026, 11, 31, 15, 24).getTime();
test('it says what is left, and when it is back, with the day when that is not today', () => {
  assert.deepEqual(windowLine({ name: '5h', used: 85, resetsAt: new Date(2026, 11, 31, 18, 26).getTime() }, now), { name: '5 hours', left: 15, words: '15% left', back: 'new at 18:26' });
  assert.equal(windowLine({ name: 'week', used: 100, resetsAt: new Date(2027, 0, 4, 8, 0).getTime() }, now).back, 'back at Monday 08:00');
  assert.equal(windowLine({ name: 'week', used: 140 }, now).words, 'Empty');
  assert.equal(backAt(now - 1, now), '');
  assert.equal(windowName('week fable'), 'Week, only Fable');
});
test('each account once, free ones first', () => {
  const full = (h) => [{ name: '5h', used: 100, resetsAt: now + h * 3_600_000 }];
  const list = [{ id: 'a', windows: full(4) }, { id: 'b', windows: [{ name: '5h', used: 85 }] }, { id: 'c', windows: full(3) }, { id: 'a', windows: full(4) }, { id: 'd', signedIn: false }];
  assert.deepEqual(accountsInOrder(list, now).map((a) => [a.id, a.freeNow]), [['b', true], ['c', false], ['a', false], ['d', false]]);
});
