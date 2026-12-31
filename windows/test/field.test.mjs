import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commandsFor, ctrlWay, fileAsk, filesFor, needsWords, recall, slashAsk, withFile } from '../../web/field.mjs';

test('the field: slash, at, arrows and Ctrl+Return', () => {
  assert.equal(slashAsk('/com'), 'com');
  assert.equal(slashAsk('/com pact'), null);
  assert.deepEqual(fileAsk('look at @src/a'), { query: 'src/a', length: 6 });
  assert.equal(fileAsk('me@mail'), null);
  assert.equal(commandsFor([{ name: 'goal', about: '' }, { name: 'compact', about: '' }], 'co')[0].name, 'compact');
  assert.equal(filesFor([{ path: 'a/readme.md' }, { path: 'read/x' }], 'read')[0].path, 'a/readme.md');
  assert.equal(withFile({ path: 'my docs', kind: 'folder' }, 'see @my'), 'see @"my docs/" ');
  assert.equal(needsWords({ hint: '<goal>' }), true);
  assert.equal(needsWords({ hint: '[tag]' }), false);
  assert.deepEqual(recall(['a', 'b'], null, '', true), { at: 0, text: 'b' });
  assert.deepEqual(recall(['a', 'b'], 0, 'b', true), { at: 1, text: 'a' });
  assert.deepEqual(recall(['a', 'b'], 0, 'b', false), { at: null, text: '' });
  assert.equal(recall(['a'], null, 'typed', true), null);
  assert.deepEqual(ctrlWay({ state: 'working', canSteer: true }), { steer: true });
  assert.deepEqual(ctrlWay({ state: 'working', canStop: true }), { interrupt: true });
  assert.deepEqual(ctrlWay({ state: 'working', canStop: true }, true), {});
  assert.deepEqual(ctrlWay({ state: 'idle', canStop: true }), {});
});

test('on a PC of its own no word speaks of a Mac, and its routes are only open there', async () => {
  const { hereText } = await import('../../web/ui.mjs');
  const { routeFor } = await import('../app.mjs');
  assert.equal(hereText('Finish it on your Mac. The Mac’s own login, This Mac, MacBook, App on Mac'), 'Finish it on this PC. This PC’s own login, This PC, This PC, App on this PC');
  assert.equal(routeFor('GET', '/v1/setup'), undefined);
  assert.equal(routeFor('POST', '/v1/logins/adopt'), undefined);
  assert.equal(routeFor('GET', '/v1/setup', true), '/v1/setup');
  assert.equal(routeFor('POST', '/v1/logins/adopt', true), '/v1/logins/adopt');
});

test('multi-byte drafts fit the preference request and keep the newest text', async () => {
  const { savedDrafts } = await import('../../web/field.mjs');
  const text = '語'.repeat(8000);
  const saved = savedDrafts(new Map(['one', 'two', 'three'].map(id => [id, { text }])));
  assert.ok(Buffer.byteLength(JSON.stringify(saved)) <= 40000);
  assert.equal(saved.three, text);
});
