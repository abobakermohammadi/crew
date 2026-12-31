import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findFile, meansFile } from '../files.mjs';
import { intentOf } from '../intents.mjs';
import { createTelegram } from '../telegram.mjs';

test('only project files and own pictures, and nothing secret', (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'send-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const app = path.join(tmp, 'app');
  const crewDir = path.join(tmp, 'crew');
  const put = (file, text = 'hello') => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
  put(path.join(app, 'docs/plan.md'));
  put(path.join(app, '.env'));
  put(path.join(app, 'keys.txt'), 'password: hunter2hunter2');
  put(path.join(tmp, 'outside.txt'));
  fs.symlinkSync(path.join(tmp, 'outside.txt'), path.join(app, 'link.txt'));
  put(path.join(crewDir, 'attachments/abcdefgh/1-shot.png'), 'png');
  const look = (want) => findFile(want, { folders: [app], crewDir });
  assert.equal(look('app/docs/plan.md').name, 'plan.md');
  assert.equal(look('the last screenshot'.replace('the ', '')).photo, true);
  for (const no of ['.env', 'keys.txt', 'link.txt', path.join(tmp, 'outside.txt'), '../outside.txt', 'nothing.md']) assert.ok(look(no).why, no);
  assert.equal(meansFile('a summary'), false);
  assert.equal(intentOf('send me docs/plan.md please').m[1], 'docs/plan.md');
});

test('goes to the owner only (stand-in)', async (t) => {
  const file = path.join(os.tmpdir(), `send-${process.pid}.txt`);
  fs.writeFileSync(file, 'x');
  t.after(() => fs.rmSync(file, { force: true }));
  const calls = [];
  const bot = createTelegram({ config: { telegram: { token: 'T', ownerChatId: 7 } }, chief: {}, fetchImpl: async (url, o) => (calls.push([url, o.body]), { json: async () => ({ ok: true }) }) });
  await bot.sendFile({ file, name: 'a.txt', photo: false });
  assert.match(calls[0][0], /sendDocument$/);
  assert.equal(calls[0][1].get('chat_id'), '7');
});
