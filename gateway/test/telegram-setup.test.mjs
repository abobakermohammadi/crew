import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTelegramSetup } from '../telegram.mjs';

const token = '123456789:' + 'A'.repeat(35);
function fixture(fetchImpl, now = Date.now, relay = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-tg-test-'));
  const secret = { value: null, async put(v) { this.value = v; }, async get() { return this.value; }, async remove() { this.value = null; } };
  const uses = [];
  const picture = path.join(dir, 'picture.jpg');
  fs.writeFileSync(picture, 'fake image');
  const setup = createTelegramSetup({ dir, vault: secret, picture, use: async (x) => uses.push(x), relay, fetchImpl, pause: async () => {}, now });
  return { dir, secret, uses, setup, clean: () => { setup.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('rejects a wrong token and a bot already using a webhook without saving either', async () => {
  let hook = '';
  const f = fixture(async (url) => ({ json: async () => url.endsWith('/getMe') ? { ok: true, result: { id: 55, username: 'alfred_bot' } } : { ok: true, result: { url: hook } } }));
  try {
    const invalid = fixture(async () => ({ json: async () => ({ ok: false }) }));
    try { await assert.rejects(invalid.setup.change({ do: 'token', token }), /does not know/); }
    finally { invalid.clean(); }
    hook = 'https://example.invalid';
    await assert.rejects(f.setup.change({ do: 'token', token }), /another app/);
    assert.equal(f.secret.value, null);
  } finally { f.clean(); }
});

test('accepts a bot token, exposes no token in its view, and a no answer rotates the link', async () => {
  const f = fixture(async (url) => ({ json: async () => url.endsWith('/getMe') ? { ok: true, result: { id: 55, username: 'alfred_bot' } } : url.endsWith('/getWebhookInfo') ? { ok: true, result: { url: '' } } : { ok: true, result: [] } }));
  try {
    const view = await f.setup.change({ do: 'token', token });
    assert.equal(view.step, 'start');
    assert.equal(JSON.stringify(view).includes(token), false);
    const first = view.link;
    assert.notEqual(first, token);
    assert.equal(f.secret.value, token);
    await assert.rejects(f.setup.change({ do: 'no' }), /Nobody is waiting/);
    assert.equal(JSON.stringify(f.setup.view()).includes(token), false);
  } finally { f.clean(); }
});

const tick = () => new Promise((r) => setTimeout(r, 5));
async function until(fn) { for (let i = 0; i < 100; i++) { if (fn()) return; await tick(); } assert.fail('timed out'); }
function telegramFake({ photo = 0, fail = '' } = {}) {
  const calls = [], waiting = [];
  const fetchImpl = async (url, init) => {
    const method = url.split('/').at(-1);
    calls.push(method);
    if (method === 'getUpdates') {
      const body = JSON.parse(init.body);
      if (!body.timeout) return { json: async () => ({ ok: true, result: [] }) };
      return new Promise((resolve, reject) => {
        const receive = (updates) => resolve({ json: async () => ({ ok: true, result: updates }) });
        waiting.push(receive);
        init.signal.addEventListener('abort', () => { const i = waiting.indexOf(receive); if (i >= 0) waiting.splice(i, 1); reject(new Error('aborted')); }, { once: true });
      });
    }
    const result = method === 'getMe' ? { id: 55, username: 'alfred_bot' } : method === 'getWebhookInfo' ? { url: '' } : method === 'getMyDescription' ? { description: '' } : method === 'getUserProfilePhotos' ? { total_count: photo } : {};
    return { json: async () => method === fail ? { ok: false, error_code: 500 } : { ok: true, result } };
  };
  return { calls, fetchImpl, async deliver(updates) { await until(() => waiting.length); waiting.shift()(updates); await tick(); } };
}
const update = (id, code, from = 7, type = 'private', bot = false) => ({ update_id: id, message: { text: '/start ' + code, from: { id: from, first_name: 'Ada', is_bot: bot }, chat: { id: from, type } } });
const codeOf = (view) => new URL(view.link).searchParams.get('start');

test('linking is private, single-use, confirmed locally, survives restart and disconnect forgets', async () => {
  const api = telegramFake();
  const f = fixture(api.fetchImpl);
  let restarted;
  try {
    let view = await f.setup.change({ do: 'token', token });
    const first = codeOf(view);
    await api.deliver([update(1, 'wrongwrongwrong'), update(2, first, 7, 'group'), update(3, first, 7, 'private', true)]);
    assert.equal(f.setup.view().step, 'start');
    await api.deliver([update(4, first)]);
    assert.equal(f.setup.view().step, 'confirm');
    assert.equal(f.uses.length, 0);
    view = await f.setup.change({ do: 'no' });
    const second = codeOf(view);
    assert.notEqual(first, second);
    await api.deliver([update(5, first)]);
    assert.equal(f.setup.view().step, 'start');
    // A bearer link can be forwarded, so confirmation names the Telegram user before linking.
    await api.deliver([update(6, second, 8)]);
    assert.equal(f.setup.view().person, 'Ada');
    await f.setup.change({ do: 'yes' });
    assert.deepEqual(f.uses.at(-1), { token, ownerChatId: 8 });
    await assert.rejects(f.setup.change({ do: 'yes' }), /Open your bot/);
    const persisted = fs.readFileSync(path.join(f.dir, 'telegram.json'), 'utf8');
    assert.ok(!persisted.includes(token));
    assert.equal(JSON.stringify(f.setup.view()).includes(token), false);
    f.setup.close();
    restarted = createTelegramSetup({ dir: f.dir, vault: f.secret, use: async (x) => f.uses.push(x), fetchImpl: api.fetchImpl });
    assert.equal(await restarted.start(), true);
    assert.deepEqual(f.uses.at(-1), { token, ownerChatId: 8 });
    await restarted.change({ do: 'disconnect' });
    assert.equal(f.uses.at(-1), null);
    assert.equal(f.secret.value, null);
    assert.equal(fs.existsSync(path.join(f.dir, 'telegram.json')), false);
  } finally { restarted?.close(); f.clean(); }
});

test('old, wrong, group, bot and second starts cannot replace the one confirmed person', async () => {
  const api = telegramFake();
  const f = fixture(api.fetchImpl);
  try {
    let view = await f.setup.change({ do: 'token', token });
    const old = codeOf(view);
    view = await f.setup.change({ do: 'again' });
    const current = codeOf(view);
    assert.notEqual(old, current);
    await api.deliver([
      update(1, old, 7),
      update(2, 'wrong-link-value', 7),
      update(3, current, 7, 'group'),
      update(4, current, 7, 'private', true),
      update(5, current, 8),
      update(6, current, 9),
    ]);
    assert.equal(f.setup.view().step, 'confirm');
    assert.equal(f.setup.view().person, 'Ada');
    await f.setup.change({ do: 'yes' });
    assert.deepEqual(f.uses.at(-1), { token, ownerChatId: 8 });
    assert.equal(f.setup.view().step, 'done');
  } finally { f.clean(); }
});

test('expired codes are refused; offline errors never expose a token', async () => {
  const offline = fixture(async () => { throw new Error(token); });
  try {
    await assert.rejects(offline.setup.change({ do: 'token', token }), (e) => !e.message.includes(token) && /online/.test(e.message));
    assert.equal(JSON.stringify(offline.setup.view()).includes(token), false);
    assert.equal(fs.existsSync(path.join(offline.dir, 'telegram.json')), false);
  } finally { offline.clean(); }
  const api = telegramFake(); let time = 1000; const f = fixture(api.fetchImpl, () => time);
  try {
    const view = await f.setup.change({ do: 'token', token });
    const code = codeOf(view);
    time += 10 * 60_000;
    await api.deliver([update(1, code)]);
    assert.equal(f.setup.view().step, 'start');
    assert.equal(f.setup.view().link, null);
  } finally { f.clean(); }
});

test('keeps an existing picture and reports a dressing failure without blocking setup', async () => {
  for (const opts of [{ photo: 1 }, { fail: 'setMyName' }]) {
    const api = telegramFake(opts); const f = fixture(api.fetchImpl);
    try {
      await f.setup.change({ do: 'token', token });
      await until(() => f.setup.view().look !== 'working');
      assert.equal(f.setup.view().look, opts.photo ? 'own' : 'failed');
      if (opts.photo) assert.equal(api.calls.includes('setMyProfilePhoto'), false);
      assert.equal(f.setup.view().step, 'start');
      assert.equal(JSON.stringify(f.setup.view()).includes(token), false);
    } finally { f.clean(); }
  }
});

test('QR represents the private link and appearance can be left untouched', async () => {
  const api = telegramFake(); const f = fixture(api.fetchImpl);
  try {
    const view = await f.setup.change({ do: 'token', token, look: false });
    const { createRequire } = await import('node:module');
    const QR = createRequire(import.meta.url)('../vendor/qrcode-terminal/vendor/QRCode');
    const expected = new QR(-1, 1); expected.addData(view.link); expected.make();
    assert.deepEqual(view.qr, expected.modules.map(row => row.map(cell => cell ? '1' : '0').join('')));
    assert.ok(!api.calls.includes('setMyName'));
    assert.ok(!api.calls.includes('setMyProfilePhoto'));
    await until(() => f.setup.view().look !== 'working');
    assert.equal(f.setup.view().look, 'off');
    assert.ok(api.calls.includes('setMyCommands'));
  } finally { f.clean(); }
});


test('relay choice is applied before it starts and missing consent stays off', async () => {
  for (const [choice, expected] of [[undefined, false], [false, false], [true, true]]) {
    const api = telegramFake(), calls = [];
    const relay = { status: () => ({}), setConfig: async (v) => calls.push(['config', v.enabled]), start: async () => calls.push(['start']), menuUrl: () => null };
    const f = fixture(api.fetchImpl, Date.now, relay);
    try {
      const view = await f.setup.change({ do: 'token', token });
      await api.deliver([update(1, codeOf(view))]);
      await f.setup.change({ do: 'yes', enabled: choice });
      assert.deepEqual(calls, [['config', expected], ['start']]);
    } finally { f.clean(); }
  }
});


test('relay configuration failure does not start a connection', async () => {
  const api = telegramFake(), calls = [];
  const relay = { status: () => ({}), setConfig: async () => { throw new Error('failure'); }, start: async () => calls.push('start'), stop: () => calls.push('stop') };
  const f = fixture(api.fetchImpl, Date.now, relay);
  try {
    const view = await f.setup.change({ do: 'token', token });
    await api.deliver([update(1, codeOf(view))]);
    assert.equal((await f.setup.change({ do: 'yes', enabled: false })).step, 'done');
    assert.deepEqual(calls, ['stop']);
  } finally { f.clean(); }
});
