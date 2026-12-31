import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createIndex, allowedFiles } from '../store/index.mjs';
import { createMemory } from '../store/memory.mjs';
import { createPack } from '../pack.mjs';
import { createConversation } from '../store/conversation.mjs';
import { tokens } from '../util.mjs';
import { chief, config, tmp, vault, write } from './helpers.mjs';

const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';

test('the project map reads dossier style notes and says what is cancelled', () => {
  const v = vault();
  write(v, 'projects/drive.md', '# Project: Drive (Cancelled)\n\n**Name:** Drive  \n**What it was:** Exam prep app.  \n**Status:** **CANCELLED (cost)**  \n');
  const lines = Object.fromEntries(createIndex({ vault: v, dataDir: tmp() }).projects().map((p) => [p.name, p.line]));
  assert.equal(lines.drive, '(cancelled) Exam prep app.');
  assert.equal(lines.dojo, 'A martial arts class booking app.');
});

test('secrets and private places never reach the index', () => {
  const v = vault();
  const out = tmp();
  write(out, 'outside.md', 'zebra outside');
  write(v, 'projects/.env', 'zebra=1');
  write(v, 'projects/env.md', 'zebra env file');
  write(v, 'projects/secrets/notes.md', 'zebra secrets folder');
  write(v, 'owner/passwords.md', 'zebra passwords');
  write(v, 'people/customer.md', 'zebra private person');
  write(v, 'inbox/x.md', 'zebra inbox');
  write(v, 'projects/leaky.md', `# Leaky\n\nzebra deploy key ${KEY}\n`);
  write(v, 'projects/fine.md', '# Fine\n\nzebra is fine\n');
  fs.symlinkSync(path.join(out, 'outside.md'), path.join(v, 'projects', 'link.md'));
  const index = createIndex({ vault: v, dataDir: tmp() });
  index.refresh();
  assert.deepEqual(index.search('zebra').map((r) => r.path), ['projects/fine.md']);
  assert.ok(!allowedFiles(v).some((p) => /people|inbox|secrets|password|env|projects\/link/.test(p)));
  assert.ok(!JSON.stringify(index.projects()).includes('sk-ant'));
  assert.equal(index.refresh(), 0, 'unchanged files are not read again');
  write(v, 'projects/fine.md', '# Fine\n\nnow about giraffes and more\n');
  assert.equal(index.refresh(), 1);
  assert.equal(index.search('giraffes').length, 1);
  index.close();
});

test('a secret typed by the owner is not stored, shown or sent to a model', async () => {
  const { c, claude } = chief();
  const messages = await c.say(`here is my key ${KEY} what is it`);
  assert.ok(!JSON.stringify(messages).includes(KEY));
  assert.ok(!claude.calls[0].prompt.includes(KEY));
  assert.match((await c.say('remember my password is hunter2222')).at(-1).text, /secret|Saved/);
  assert.ok(!JSON.stringify(await c.chat({ limit: 100 })).includes('hunter2222'));
});

test('memory: saved, deduplicated, forget is permanent even after undo', () => {
  const m = createMemory({ dir: tmp() });
  const first = m.save({ kind: 'rule', body: 'No emojis, ever.', source: 'owner' });
  assert.equal(m.save({ kind: 'rule', body: 'no emojis ever', source: 'owner' }).result, 'duplicate');
  m.forget(first.memory.id);
  assert.equal(m.save({ kind: 'rule', body: 'No emojis, ever.', source: 'review' }).result, 'refused');
  m.undo();
  assert.equal(m.list().length, 0);
  assert.equal(m.save({ kind: 'rule', body: 'no emojis ever', source: 'owner' }).result, 'refused');
  assert.equal(m.save({ kind: 'rule', body: 'x', source: 'video' }).result, 'refused');
});

test('the context pack stays under its cap however much there is, and the fixed part stays the same', () => {
  const v = vault();
  for (let i = 0; i < 60; i++) write(v, `projects/p${i}.md`, `# P${i}\n\n${'booking payments and lots of words '.repeat(80)}\n`);
  const dir = tmp();
  write(dir, 'CLAUDE.md', '# Rules\n' + 'be short and warm. '.repeat(3000));
  const conf = config({ vault: v, rulesFile: path.join(dir, 'CLAUDE.md') });
  const index = createIndex({ vault: v, dataDir: conf.dataDir });
  index.refresh();
  const memory = createMemory({ dir: path.join(conf.dataDir, 'memory') });
  for (let i = 0; i < 80; i++) memory.save({ kind: 'fact', body: `fact number ${i} about booking ${'x'.repeat(200)}`, source: 'owner' });
  const conversation = createConversation(conf);
  for (let i = 0; i < 100; i++) conversation.add(i % 2 ? 'chief' : 'owner', 'booking talk '.repeat(100));
  const pack = createPack({ config: conf, index, memory, conversation });
  const built = pack.build({ message: 'booking payments? '.repeat(600), data: [{ source: 'video', text: 'ماښام '.repeat(9000) }], live: 'agent line\n'.repeat(900) });
  assert.ok(built.tokens <= 6000, `${built.tokens}`);
  assert.ok(tokens(built.system) <= 3000);
  assert.equal(pack.build({ message: 'something else' }).system, built.system);
  const opened = (built.prompt.match(/<data id=/g) || []).length;
  assert.equal((built.prompt.match(/<\/data id=/g) || []).length, opened, 'every fence is closed');
  assert.ok(opened >= 1);
  assert.ok(!built.bare.includes('<data'));
  index.close();
});
