import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world } from './helpers.mjs';

test('plugin routes answer the owner on this Mac only', async () => {
  const w = await world({ brain: false, orca: false });
  try {
    assert.equal((await w.call('GET', '/v1/plugins', { token: null })).status, 401);
    assert.equal((await w.call('POST', '/v1/plugins', { token: 'wrong', body: { action: 'connect' } })).status, 401);
    assert.equal((await w.call('GET', '/v1/plugins', { headers: { Origin: 'https://example.com' } })).status, 403);
  } finally {
    await w.close();
  }
});

test('plugins/found returns cached list immediately and refreshes behind it', async (t) => {
  let calls = 0;
  let release;
  const w = await world({
    brain: false,
    orca: false,
    extra: {
      modules: {
        plugins: {
          found: () => {
            calls++;
            if (calls === 1) return Promise.resolve([{ id: 'n1', name: 'Notion', from: 'Claude', url: 'https://mcp.notion.com/mcp', state: 'Connected' }]);
            return new Promise((r) => { release = () => r([{ id: 'n2', name: 'Figma', from: 'Claude', url: 'https://mcp.figma.com/mcp', state: 'Connected' }]); });
          },
        },
      },
    },
  });
  t.after(() => w.close());
  // The first answer does not wait for the look: nothing found yet, and it says so.
  const first = await w.call('GET', '/v1/plugins/found');
  assert.equal(first.status, 200);
  assert.equal(first.body.refreshing, true);
  let got = first;
  for (let i = 0; i < 100 && !got.body.found.length; i++) {
    await new Promise((r) => setTimeout(r, 20));
    got = await w.call('GET', '/v1/plugins/found');
  }
  assert.equal(got.body.found[0].name, 'Notion');
  assert.equal(calls, 1);
  // Cached within 60s returns immediately without re-invoking slow finder.
  const second = await w.call('GET', '/v1/plugins/found');
  assert.equal(second.body.found[0].name, 'Notion');
  assert.equal(calls, 1);
});

test('codexRender runs only codex mcp add and login on Mac and rejects remote devices', async (t) => {
  const ran = [];
  const w = await world({
    brain: false,
    orca: false,
    extra: {
      modules: {
        plugins: {
          runCodex: async (args) => { ran.push(args); return ''; },
        },
      },
    },
  });
  t.after(() => w.close());
  const res = await w.call('POST', '/v1/plugins', { body: { action: 'codexRender' } });
  assert.equal(res.status, 200);
  assert.deepEqual(ran, [
    ['mcp', 'add', 'render', '--url', 'https://mcp.render.com/mcp', '--oauth-client-id', 'codex'],
    ['mcp', 'login', 'render'],
  ]);
  const { allowed } = await import('../plugin-hooks.mjs');
  assert.throws(() => allowed({ headers: {}, socket: { remoteAddress: '10.0.0.5' } }, 'codexRender'), { status: 403 });
});
