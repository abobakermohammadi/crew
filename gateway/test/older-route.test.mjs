import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createOwnDeck } from '../own.mjs';

test('older chats: the deck answers on demand, and an empty home gives none', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-older-'));
  try {
    const home = path.join(dir, 'home');
    fs.mkdirSync(home);
    const deck = createOwnDeck({ home, env: {}, dir }, { machine: 'Test' });
    assert.deepEqual(await deck.older(), { sessions: [] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
