import test from 'node:test';
import assert from 'node:assert/strict';
import { createTelegram } from '../telegram.mjs';
import { html, parts } from '../telegram-text.mjs';

test('Telegram formatting escapes markup and splits long answers without losing words', () => {
  assert.equal(html('# Hello\n- **bold** & <script>\n`a*b`'), '<b>Hello</b>\n• <b>bold</b> &amp; &lt;script&gt;\n<code>a*b</code>');
  assert.equal(html('[Crew](https://example.org/?a=1&b=2)'), '<a href="https://example.org/?a=1&amp;b=2">Crew</a>');
  const source = Array(2000).fill('word').join(' '), chunks = parts(source, 100);
  assert.ok(chunks.every((x) => x.length <= 100));
  assert.equal(chunks.join(' '), source);
});

test('mirror is silent, commands reach Alfred, strangers are ignored, and stop interrupts an answer', async () => {
  const calls = [], inputs = []; let stopped = 0, release;
  const pending = new Promise((r) => { release = r; });
  const chief = { send: async (m) => inputs.push(m), idle: () => pending, stop: () => { stopped++; release(); } };
  const bot = createTelegram({ config: { telegram: { token: 'fake', ownerChatId: 7 } }, chief,
    fetchImpl: async (url, init) => { calls.push({ method: url.split('/').at(-1), body: JSON.parse(init.body) }); return { json: async () => ({ ok: true, result: {} }) }; } });
  const msg = (id, text, sender = 7) => ({ update_id: id, message: { message_id: id, from: { id: sender }, chat: { id: sender, type: 'private' }, text } });
  await bot.mirror('hello');
  assert.equal(calls[0].body.disable_notification, true);
  assert.match(calls[0].body.text, /You, in Crew: hello/);
  for (const [i, command] of ['/chats', '/working', '/usage', '/help'].entries()) await bot.handle(msg(i + 1, command));
  assert.deepEqual(inputs.map((m) => m.text), ['who is working?', 'who is working?', 'usage', 'help']);
  await bot.handle(msg(10, 'stranger', 8));
  assert.equal(inputs.length, 4);
  await bot.handle(msg(11, '/stop'));
  assert.equal(stopped, 1);
  assert.ok(calls.some((c) => c.method === 'sendMessage' && c.body.text === 'Stopped.'));
  bot.stop();
});


test('Telegram network and server errors never expose the token', async () => {
  const token = 'fake-private-token';
  const network = createTelegram({ config: { telegram: { token, ownerChatId: 7 } }, chief: {}, fetchImpl: async url => { throw new Error('fetch failed: ' + url); } });
  await assert.rejects(network.send({ text: 'hello' }), e => !String(e.stack).includes(token) && /did not answer/.test(e.message));
  await assert.rejects(network.poll(), e => !String(e.stack).includes(token));
  const media = createTelegram({ config: { telegram: { token, ownerChatId: 7 } }, chief: {}, fetchImpl: async url => { if (url.endsWith('/getFile')) return { json: async () => ({ ok: true, result: { file_path: 'test' } }) }; throw new Error(url); } });
  await assert.rejects(media.handle({ message: { from: { id: 7 }, chat: { id: 7, type: 'private' }, voice: { file_id: 'x' } } }), e => !String(e.stack).includes(token));
  const rejected = createTelegram({ config: { telegram: { token, ownerChatId: 7 } }, chief: {}, fetchImpl: async () => ({ status: 400, json: async () => ({ ok: false, error_code: token }) }) });
  await assert.rejects(rejected.send({ text: 'hello' }), e => !String(e.stack).includes(token));
});
