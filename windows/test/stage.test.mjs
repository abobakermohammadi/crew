import test from 'node:test';
import assert from 'node:assert/strict';
import { links, updateTasks, speech, tint } from '../../web/stage.mjs';

const members = [{id:'a'}, {id:'owner', role:'owner'}];
test('only recorded crew tasks on active cards survive incremental reads', () => {
  const first = updateTasks(null, [{id:1, member:'a'}, {id:2, member:'owner'}]);
  const tasks = updateTasks(first, [{id:3, member:'a'}, {id:4, member:'gone'}]);
  const cards = ['next','now','check','done','parked'].map(column =>
    ({column, id:column, taskIds:[1,2,3,4,5]}));
  assert.deepEqual(links(cards,tasks,members), [['a','now'],['a','check']]);
  assert.deepEqual(links([{column:'now',taskIds:[1]}],updateTasks(tasks,[{id:1, member:'gone'}]),members),[]);
});
test('crew speech expires after six seconds', () => {
  const messages = [{from:'a',at:1},{from:'owner',at:2},{from:'a',at:3,kind:'system'}];
  assert.equal(speech(messages,members,6000),messages[0]);
  assert.equal(speech(messages,members,6001),undefined);
  assert.deepEqual(['claude','antigravity','other'].map(tint),['#D97757','#5B9BF0','#F2F0EB']);
});

test('FLIP restores scroll, compensates for zoom and skips motion when requested', async (t) => {
  const { mount } = await import('../../web/stage.mjs');
  let reduced = false;
  const animations = [];
  const svg = { setAttribute() {} };
  const card = {
    dataset: { wish: 'w' },
    getBoundingClientRect: () => ({ left: 240, top: 120 }),
    animate: (frames, timing) => {
      animations.push({ frames, timing });
      return { playState: 'finished' };
    },
  };
  const stage = {
    offsetWidth: 600,
    getBoundingClientRect: () => ({ width: 720, height: 480 }),
    prepend() {},
    querySelector: () => null,
    querySelectorAll: selector => selector === '[data-wish]' ? [card] : [],
  };
  const pane = { querySelector: () => stage };
  const before = { top: 18, left: 7, cards: new Map([['w', { left: 120, top: 180 }]]) };
  const mocks = {
    document: { createElementNS: () => svg },
    ResizeObserver: class { observe() {} },
    matchMedia: query => ({ matches: reduced && query.includes('prefers-reduced-motion') }),
  };
  for (const [name, mock] of Object.entries(mocks)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
    globalThis[name] = mock;
  }
  mount(pane, before, []);
  assert.equal(pane.scrollTop, 18);
  assert.equal(pane.scrollLeft, 7);
  assert.equal(animations[0].frames[0].transform, 'translate(-100px,50px)');
  assert.equal(animations[0].timing.duration, 500);
  reduced = true;
  mount(pane, before, []);
  assert.equal(animations.length, 1);
});
