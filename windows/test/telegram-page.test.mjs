import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { telegram } from '../../web/telegram.mjs';
import { matching } from '../../web/settings.mjs';
import { routeFor, assets } from '../app.mjs';
import { copyServer } from '../install.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
function dom(t) {
  const element = tag => ({ tag, children: [], attrs: {}, append(...xs) { this.children.push(...xs); }, setAttribute(k, v) { this.attrs[k] = v; }, blur() {}, getContext: () => ({ fillRect() {} }) });
  globalThis.document = { createElement: element, querySelector: () => ({}) };
  t.after(() => delete globalThis.document);
  const all = xs => xs.flat(Infinity).flatMap(x => x?.children ? [x, ...all(x.children)] : []);
  const textOf = x => typeof x === 'string' ? x : x?.children ? x.children.map(textOf).join(' ') : '';
  return {
    all,
    text: xs => xs.map(textOf).join(' '),
    find: (xs, text) => all(xs).find(x => x.children.includes(text)),
    input: xs => all(xs).find(x => x.type === 'password'),
  };
}

test('settings, routes and Windows server package keep setup local', t => {
  for (const word of ['telegram', 'bot', 'alfred', 'botfather', 'phone']) assert.ok(matching(word).flat().includes('Telegram'));
  for (const method of ['GET', 'POST']) {
    assert.equal(routeFor(method, '/v1/telegram'), undefined);
    assert.equal(routeFor(method, '/v1/telegram', true), '/v1/telegram');
  }
  assert.ok(assets.includes('telegram.mjs'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-telegram-package-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  copyServer(path.resolve('windows'), out);
  assert.deepEqual(fs.readFileSync(path.join(out, 'server/web/alfred-telegram.jpg')), fs.readFileSync('web/alfred-telegram.jpg'));
});

test('page clears the code, steps through 1..4 with back, confirms locally, and polls only while open', async t => {
  const d = dom(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let visible = true, reads = 0, state = { step: 'token' }, posted;
  const ui = telegram({ visible: () => visible, redraw() {}, get: async () => { reads++; return state; }, post: async (_, body) => { posted = body; state = { step: 'start', username: 'a_bot', link: 'https://t.me/a_bot?start=abc', qr: ['1'] }; return state; } });
  ui.open(); await tick();

  // Step 1: BotFather + Copy /newbot + I have the code
  let page = ui.page();
  assert.ok(d.text(page).includes('Let’s get me into your Telegram.'));
  assert.ok(d.text(page).includes('The bot is only yours. Telegram can read what you write in this chat. Your computer has to be on.'));
  assert.ok(d.find(page, 'Open BotFather'));
  assert.ok(d.find(page, 'Copy /newbot'));
  assert.equal(d.input(page), undefined);
  await d.find(page, 'I have the code').onclick();

  // Step 2: 2 of 4, wide code field + Connect, Back works
  page = ui.page();
  assert.ok(d.text(page).includes('2 of 4'));
  await d.find(page, 'Back').onclick();
  page = ui.page();
  assert.ok(d.find(page, 'I have the code'));
  await d.find(page, 'I have the code').onclick();
  page = ui.page();
  const input = d.input(page);
  assert.equal(input.type, 'password');
  input.value = 'fake-code';
  await d.find(page, 'Connect').onclick();
  assert.equal(input.value, '');
  assert.equal(posted.token, 'fake-code');
  assert.equal(posted.look, true);

  // Step 3: Press Start (and Back returns to step 2 without losing step 3)
  page = ui.page();
  assert.ok(d.text(page).includes('Now press Start in your bot.'));
  assert.ok(d.text(page).includes('3 of 4'));
  assert.ok(d.find(page, 'Open your bot'));
  await d.find(page, 'Back').onclick();
  page = ui.page();
  assert.ok(d.text(page).includes('2 of 4'));
  await d.find(page, 'Back to your bot').onclick();
  page = ui.page();
  assert.ok(d.text(page).includes('3 of 4'));

  // Poll ticks while open -> Step 4 confirm
  t.mock.timers.tick(2000); await tick(); assert.equal(reads, 2);
  state = { step: 'confirm', username: 'a_bot', person: 'Ada', look: 'done' };
  t.mock.timers.tick(2000); await tick();
  page = ui.page();
  assert.ok(d.text(page).includes('Is that you?'));
  assert.ok(d.text(page).includes('Ada'));
  assert.ok(d.find(page, 'Yes'));
  assert.ok(d.find(page, 'No'));

  // Connected state
  state = { step: 'done', username: 'a_bot', person: 'Ada', look: 'done' };
  t.mock.timers.tick(2000); await tick();
  page = ui.page();
  assert.ok(d.text(page).includes('Done. Say hi to me.'));
  assert.ok(d.text(page).includes('@a_bot'));
  assert.ok(d.find(page, 'Open Telegram'));
  assert.ok(d.text(page).includes('/working'));
  assert.ok(d.text(page).includes('/brief'));
  assert.ok(d.text(page).includes('/usage'));
  assert.ok(d.find(page, 'Disconnect'));

  visible = false; ui.close(); t.mock.timers.tick(8000); await tick(); assert.equal(reads, 4);
});

test('page shows warm error next to the field when Connect fails', async t => {
  const d = dom(t);
  const ui = telegram({
    visible: () => true,
    redraw() {},
    get: async () => ({ step: 'token' }),
    post: async () => {
      const err = new Error('Telegram does not know this code. Copy it again from BotFather.');
      err.status = 400;
      throw err;
    },
  });
  ui.open(); await tick();
  await d.find(ui.page(), 'I have the code').onclick();
  const page = ui.page();
  const input = d.input(page);
  input.value = 'bad-code';
  await d.find(page, 'Connect').onclick();
  const after = ui.page();
  assert.ok(d.text(after).includes('Telegram does not know this code. Copy it again from BotFather.'));
  assert.ok(d.all(after).some(x => x.className?.includes('warnText')));
  const afterInput = d.input(after);
  assert.equal(afterInput.attrs['aria-invalid'], 'true');
  assert.equal(afterInput.attrs['aria-describedby'], 'tg-code-error');
  ui.close();
});
