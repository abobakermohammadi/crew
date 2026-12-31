import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findConnectors } from '../mcp-found.mjs';

test('plugin:marketing:amplitude is shown as Amplitude, once; amplitude-eu as Amplitude EU', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-names-'));
  try {
    const list = await findConnectors({ home, env: {} }, {
      run: async () => [
        'Checking MCP server health…',
        'plugin:marketing:amplitude: https://mcp.amplitude.com/mcp (HTTP) - ✓ Connected',
        'plugin:marketing:amplitude: https://mcp.amplitude.com/mcp (HTTP) - ✓ Connected',
        'plugin:marketing:amplitude-eu: https://mcp.eu.amplitude.com/mcp (HTTP) - ✓ Connected',
        'notion: https://mcp.notion.com/mcp (HTTP) - ✓ Connected',
      ].join('\n'),
    });
    const names = list.map((c) => c.name);
    assert.equal(names.filter((n) => n === 'Amplitude').length, 1);
    assert.ok(names.includes('Amplitude EU'), `got ${JSON.stringify(names)}`);
    assert.ok(names.includes('Notion'), 'a catalog match keeps the catalog name, as before');
    assert.ok(!names.some((n) => n.startsWith('plugin:')));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
