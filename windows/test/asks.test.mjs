import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answersOf, isLong, mayAllow, planTitle } from '../../web/asks.mjs';

test('never allow cut or hidden text; every question needs an answer', () => {
  assert.equal(mayAllow({ truncated: false, detail: 'ls' }), true);
  assert.equal(mayAllow({ truncated: true, detail: 'ls' }), false);
  assert.equal(mayAllow({ detail: 'ls' }), false);
  assert.equal(mayAllow({ truncated: false, detail: 'ls \u202e' }), false);
  assert.equal(isLong('a\n'.repeat(7)), true);
  assert.equal(planTitle('# Offline\ntext'), 'Offline');
  const q = [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }];
  assert.equal(answersOf(q, {}, {}), null);
  assert.deepEqual(answersOf(q, { 0: ['B'] }, { 0: 'and C ' }), { 'Which?': 'B, and C' });
});

import { asks } from '../../web/asks.mjs';

test('opening a long request does not approve an unseen tail', async t => {
  const nodes = [];
  globalThis.document = {
    createElement(tag) {
      const node = { tag, classList: { add() {} }, append(...kids) { this.kids = kids; },
        clientHeight: 200, scrollHeight: 500, scrollTop: 0 };
      nodes.push(node);
      return node;
    },
    querySelector: () => ({}),
  };
  t.after(() => { delete globalThis.document; });
  let allowed = 0, time = 1000;
  t.mock.method(Date, 'now', () => time);
  t.mock.method(globalThis, 'setTimeout', () => 0);
  const request = { id: 'long', title: 'Run', detail: 'x'.repeat(600), truncated: false };
  const render = () => { nodes.length = 0; asks([request], { redraw: render, answer: () => allowed++ }); };
  render();
  const tap = label => nodes.find(n => n.tag === 'button' && n.kids[0] === label).onclick();
  await tap('Show all');
  time += 500;
  await tap('Allow');
  assert.equal(allowed, 0);
  nodes.find(n => n.tag === 'pre').scrollTop = 300;
  await tap('Allow');
  assert.equal(allowed, 1);
});
